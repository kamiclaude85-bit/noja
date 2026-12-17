<?php
/*
 * Radyab online panel — update from inside the panel (like Noja's self-update).
 *
 *   GET  update.php?action=info      current version, recent updates, backups, a form token
 *   POST update.php action=apply     upload radyab-update.zip: checked (paths, syntax of every PHP file,
 *                                    the preflight for html/json/update code), the files it replaces are
 *                                    backed up to data/update_backups/backup_…, then installed all or none;
 *                                    the answer has a one-time rescue link (update_rescue.php, 2 hours)
 *   POST update.php action=rollback  put back the files of one backup
 *
 * Deliberately self-contained (it loads update_core.php only, never lib/), so it keeps working even if an
 * update breaks the rest of the panel. Only a signed-in user with the permission «backup.manage» (put
 * in the session at sign-in) may apply or roll back; every POST needs the form token.
 * Never touches config.php, data/, uploads/, .htaccess or update_rescue.php (see update_core.php).
 */
declare(strict_types=1);

require __DIR__ . '/update_core.php';

const UPD_ROOT = __DIR__;
const UPD_BACKUPS = __DIR__ . '/data/update_backups';

function upd_out(int $code, array $body): void {
    http_response_code($code);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    echo json_encode($body, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

// ---- signed in, and allowed? (the same session as the panel; the permissions were put there at sign-in) ----
session_name('radyab_s');
session_set_cookie_params(['lifetime' => 60 * 60 * 24 * 90, 'path' => '/', 'httponly' => true, 'samesite' => 'Lax', 'secure' => !empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off']);
// the same session folder as the panel (boot.php), so both read the same files
if (is_dir(__DIR__ . '/data/sessions') && is_writable(__DIR__ . '/data/sessions')) session_save_path(__DIR__ . '/data/sessions');
ini_set('session.gc_maxlifetime', (string) (60 * 60 * 24 * 90));
session_start();
if (empty($_SESSION['radyab_user'])) upd_out(401, ['error' => 'وارد نشده‌اید']);
$perms = $_SESSION['radyab_perms'] ?? null;
if (empty($_SESSION['radyab_csrf'])) $_SESSION['radyab_csrf'] = bin2hex(random_bytes(16));
$token = $_SESSION['radyab_csrf'];
$user = (string) $_SESSION['radyab_user'];
$sessEpoch = (string) ($_SESSION['radyab_epoch'] ?? '');
$mustChange = !empty($_SESSION['radyab_must_change']);
session_write_close();
// a role or a user changed since this session was last refreshed by the panel (data/perm_epoch): the permissions in it may be old
$epoch = trim((string) @file_get_contents(UPD_ROOT . '/data/perm_epoch'));
if (($epoch !== '' && $sessEpoch !== $epoch) || $mustChange) {
    upd_out(403, ['error' => $mustChange ? 'اول رمز موقت را عوض کنید.' : 'نشست قدیمی است؛ پنل را یک بار تازه کنید و دوباره امتحان کنید.']);
}
if (!is_array($perms) || !(in_array('*', $perms, true) || in_array('backup.manage', $perms, true))) {
    upd_out(403, ['error' => 'برای به‌روزرسانی و بازگشت مجوز «پشتیبان و آپدیت» لازم است.']);
}

$action = (string) ($_REQUEST['action'] ?? 'info');
if ($_SERVER['REQUEST_METHOD'] === 'POST' && !hash_equals($token, (string) ($_POST['token'] ?? ''))) {
    upd_out(403, ['error' => 'صفحه را تازه کنید و دوباره امتحان کنید.']);
}

function upd_version(): array {
    $v = @json_decode((string) @file_get_contents(UPD_ROOT . '/version.json'), true);
    return is_array($v) ? $v : ['version' => 'نامشخص'];
}

function upd_log(): array {
    $l = @json_decode((string) @file_get_contents(UPD_BACKUPS . '/log.json'), true);
    return is_array($l) ? $l : [];
}

function upd_log_add(array $entry): void {
    $log = upd_log();
    $log[] = $entry;
    @file_put_contents(UPD_BACKUPS . '/log.json', json_encode(array_slice($log, -50), JSON_UNESCAPED_UNICODE));
}

function upd_backups(): array {
    $out = [];
    foreach (glob(UPD_BACKUPS . '/backup_*', GLOB_ONLYDIR) ?: [] as $d) {
        $meta = @json_decode((string) @file_get_contents($d . '/.meta.json'), true) ?: [];
        $out[] = ['id' => basename($d), 'at' => $meta['at'] ?? null, 'from' => $meta['from'] ?? null, 'to' => $meta['to'] ?? null, 'files' => $meta['files'] ?? null];
    }
    usort($out, function ($a, $b) { return strcmp($b['id'], $a['id']); });
    return $out;
}

if ($action === 'info') {
    upd_out(200, ['version' => upd_version(), 'token' => $token, 'backups' => upd_backups(), 'log' => array_slice(array_reverse(upd_log()), 0, 10), 'zip' => class_exists('ZipArchive'),
        'php' => PHP_VERSION, 'maxUpload' => ini_get('upload_max_filesize'), 'maxPackage' => UPD_MAX_ZIP_BYTES, 'opcache' => function_exists('opcache_invalidate')]);
}

if (!is_dir(UPD_BACKUPS)) @mkdir(UPD_BACKUPS, 0750, true);

// ---------- install an update ----------
if ($action === 'apply' && $_SERVER['REQUEST_METHOD'] === 'POST') {
    $f = $_FILES['pkg'] ?? null;
    if (!$f || ($f['error'] ?? 1) !== UPLOAD_ERR_OK || !is_uploaded_file($f['tmp_name'])) upd_out(400, ['error' => 'فایل به‌روزرسانی نرسید (شاید حجمش زیاد است).']);
    $pkg = upd_read_package($f['tmp_name']);
    if ($pkg['errors']) {
        upd_log_add(['type' => 'refused', 'at' => date('c'), 'errors' => array_slice($pkg['errors'], 0, 20), 'by' => $user]);
        upd_out(422, ['error' => 'بسته رد شد؛ هیچ فایلی عوض نشد.', 'errors' => $pkg['errors'], 'skipped' => $pkg['skipped']]);
    }
    $manifest = $pkg['manifest'] ?? [];
    $from = upd_version()['version'] ?? '';
    $res = upd_apply(UPD_ROOT, UPD_BACKUPS, $pkg['files'], ['from' => $from, 'to' => $manifest['version'] ?? '', 'by' => $user]);
    if (!$res['ok']) {
        upd_log_add(['type' => 'failed', 'at' => date('c'), 'message' => $res['message'] ?? '', 'by' => $user]);
        upd_out(500, ['error' => $res['message'] ?? 'نصب نشد.', 'failed' => $res['failed'] ?? [], 'restored' => count($res['restored'] ?? []), 'skipped' => $pkg['skipped']]);
    }
    // the one-time rescue link (update_rescue.php does not load any of the program)
    $rescue = null;
    if (is_file(UPD_ROOT . '/update_rescue.php')) $rescue = 'update_rescue.php?t=' . upd_rescue_create(UPD_ROOT, $res['backup']);
    upd_log_add(['type' => 'apply', 'at' => date('c'), 'from' => $from, 'to' => $manifest['version'] ?? '', 'applied' => $res['applied'], 'skipped' => count($pkg['skipped']), 'backup' => $res['backup'], 'by' => $user]);
    upd_out(200, ['ok' => true, 'applied' => $res['applied'], 'failed' => [], 'skipped' => count($pkg['skipped']), 'skippedFiles' => $pkg['skipped'], 'backup' => $res['backup'],
        'version' => $manifest['version'] ?? '', 'rescue' => $rescue, 'error' => null]);
}

// ---------- put an earlier version back ----------
if ($action === 'rollback' && $_SERVER['REQUEST_METHOD'] === 'POST') {
    $id = preg_replace('/[^a-zA-Z0-9_]/', '', (string) ($_POST['backup'] ?? ''));
    $dir = UPD_BACKUPS . '/' . $id;
    if ($id === '' || strpos($id, 'backup_') !== 0 || !is_dir($dir)) upd_out(404, ['error' => 'این پشتیبان پیدا نشد.']);
    $meta = @json_decode((string) @file_get_contents($dir . '/.meta.json'), true) ?: [];
    $back = upd_restore_backup(UPD_ROOT, $dir);
    upd_log_add(['type' => 'rollback', 'at' => date('c'), 'to' => $meta['from'] ?? '', 'backup' => $id, 'restored' => count($back['restored']), 'failed' => $back['failed'], 'by' => $user]);
    // a rollback that is not complete is never reported as done
    if ($back['failed']) upd_out(500, ['ok' => false, 'error' => 'بازگشت ناقص بود؛ این فایل‌ها برنگشتند: ' . implode('، ', $back['failed']), 'restored' => count($back['restored']), 'failed' => $back['failed']]);
    upd_out(200, ['ok' => true, 'restored' => count($back['restored']), 'version' => $meta['from'] ?? '']);
}

upd_out(404, ['error' => 'not found']);
