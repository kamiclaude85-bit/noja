<?php
/*
 * The update logic of the online panel: pure, no session and no HTTP, so that update.php (inside the
 * panel) and the preflight tool (tools/preflight-host.js, which tries every package on a copy before
 * it is handed over) run exactly the same code. Modelled on Noja's updater_core.php.
 *
 * Guards:
 *   1. every PHP file of a package is syntax-checked before anything is written;
 *   2. writing is all or nothing: if one file cannot be written, all of them go back;
 *   3. the backup of an update lists the files it created, so a rollback removes them too;
 *   4. opcache is told about every file written or restored.
 * config.php, data/, uploads/, .htaccess, update_rescue.php and dotfiles are never touched by a package;
 * svg and every extension outside UPD_EXT are refused. html, json and the update code itself
 * (update.php, update_core.php) are installed only when the package carries a passed preflight
 * (preflight.json) that names exactly that content.
 */
declare(strict_types=1);

const UPD_EXT = ['php', 'js', 'css', 'html', 'json', 'png', 'ico', 'woff2', 'txt', 'md'];
const UPD_BLOCKED_NAMES = ['config.php', 'update_rescue.php', '.htaccess', 'preflight.json'];
const UPD_BLOCKED_DIRS = ['data', 'uploads', 'sql', 'uploads_seed'];
const UPD_NEEDS_PREFLIGHT_EXT = ['html', 'json'];
const UPD_NEEDS_PREFLIGHT_NAMES = ['update.php', 'update_core.php'];
const UPD_MAX_ZIP_BYTES = 8 * 1024 * 1024;
const UPD_MAX_UNPACKED_BYTES = 40 * 1024 * 1024;
const UPD_KEEP = 10;
const UPD_RESCUE_TTL = 7200;

/** Why a path of a package must not be installed, or null when it may be. */
function upd_path_error(string $rel): ?string {
    $rel = str_replace('\\', '/', $rel);
    $rel = preg_replace('#^\./#', '', $rel) ?? $rel;
    if ($rel === '' || $rel[0] === '/' || strpos($rel, '..') !== false || strpos($rel, ':') !== false || strpos($rel, "\0") !== false) return 'مسیر نامعتبر';
    $parts = explode('/', $rel);
    if (in_array($parts[0], UPD_BLOCKED_DIRS, true)) return "پوشهٔ «{$parts[0]}» مال همین نصب است و از راه آپدیت عوض نمی‌شود";
    $base = basename($rel);
    if (in_array(strtolower($base), UPD_BLOCKED_NAMES, true)) return "فایل «{$base}» مال همین نصب است و از راه آپدیت عوض نمی‌شود";
    if ($base !== '' && $base[0] === '.') return "فایل «{$base}» (پنهان) از راه آپدیت عوض نمی‌شود";
    $ext = strtolower((string) pathinfo($base, PATHINFO_EXTENSION));
    if (!in_array($ext, UPD_EXT, true)) return "پسوند «.{$ext}» مجاز نیست";
    return null;
}

function upd_needs_preflight(string $rel): bool {
    $ext = strtolower((string) pathinfo($rel, PATHINFO_EXTENSION));
    return in_array($ext, UPD_NEEDS_PREFLIGHT_EXT, true) || in_array(basename($rel), UPD_NEEDS_PREFLIGHT_NAMES, true);
}

/** PHP syntax without exec (most hosts close it). */
function upd_php_syntax_error(string $code): ?string {
    try {
        token_get_all($code, TOKEN_PARSE);
        return null;
    } catch (\ParseError $e) {
        return 'خط ' . $e->getLine() . ': ' . $e->getMessage();
    }
}

function upd_invalidate(string $path): void {
    // without this opcache may run the old PHP for minutes
    if (function_exists('opcache_invalidate')) @opcache_invalidate($path, true);
}

/**
 * Reads and checks a package; writes nothing.
 * @return array{files: array<string,string>, skipped: array, errors: array, manifest: ?array}
 */
function upd_read_package(string $zipPath): array {
    $out = ['files' => [], 'skipped' => [], 'errors' => [], 'manifest' => null];
    $err = function (string $file, string $reason) use (&$out) { $out['errors'][] = ['file' => $file, 'reason' => $reason]; };
    if (!class_exists('ZipArchive')) { $err('', 'افزونهٔ Zip روی این هاست فعال نیست'); return $out; }
    if (!is_file($zipPath)) { $err('', 'فایل آپدیت پیدا نشد'); return $out; }
    if (filesize($zipPath) > UPD_MAX_ZIP_BYTES) { $err('', 'حجم بسته بیشتر از ۸ مگابایت است'); return $out; }
    $zip = new ZipArchive();
    if ($zip->open($zipPath) !== true) { $err('', 'فایل zip سالم نیست'); return $out; }
    $manifest = json_decode((string) $zip->getFromName('version.json'), true);
    if (!is_array($manifest) || ($manifest['app'] ?? '') !== 'radyab') { $zip->close(); $err('version.json', 'این فایل بستهٔ به‌روزرسانی ردیاب نیست'); return $out; }
    $out['manifest'] = $manifest;
    foreach (['api.php', 'index.html', 'lib/boot.php'] as $must) {
        if ($zip->locateName($must) === false) $err($must, 'بسته ناقص است');
    }
    $attest = json_decode((string) $zip->getFromName('preflight.json'), true);
    $attested = is_array($attest) && ($attest['ok'] ?? false) === true && is_array($attest['files'] ?? null) ? $attest['files'] : null;
    $total = 0;
    for ($i = 0; $i < $zip->numFiles; $i++) {
        $name = str_replace('\\', '/', (string) $zip->getNameIndex($i));
        if (substr($name, -1) === '/') continue;
        $rel = preg_replace('#^\./#', '', $name) ?? $name;
        $why = upd_path_error($rel);
        if ($why !== null) { $out['skipped'][] = ['file' => $rel, 'reason' => $why]; continue; }
        $st = $zip->statIndex($i);
        $total += (int) ($st['size'] ?? 0);
        if ($total > UPD_MAX_UNPACKED_BYTES) { $err('', 'محتوای بسته بیش از حد بزرگ است'); break; }
        $content = $zip->getFromIndex($i);
        if ($content === false) { $err($rel, 'از داخل zip خوانده نشد'); continue; }
        if (strtolower((string) pathinfo($rel, PATHINFO_EXTENSION)) === 'php') {
            $syntax = upd_php_syntax_error($content);
            if ($syntax !== null) { $err($rel, 'خطای سینتکس — ' . $syntax); continue; }
        }
        if (upd_needs_preflight($rel)) {
            if ($attested === null) { $err($rel, 'بستهٔ بی‌پیش‌بررسی: این فایل فقط بعد از پیش‌بررسی موفق نصب می‌شود'); continue; }
            if (!isset($attested[$rel]) || !hash_equals((string) $attested[$rel], hash('sha256', $content))) { $err($rel, 'محتوای این فایل با پیش‌بررسی نمی‌خواند'); continue; }
        }
        $out['files'][$rel] = $content;
    }
    $zip->close();
    return $out;
}

/** Puts the files of a backup back and removes the ones that update created. @return array{restored: array, failed: array} */
function upd_restore_backup(string $appRoot, string $backupDir): array {
    $restored = []; $failed = [];
    $meta = [];
    if (is_file($backupDir . '/.meta.json')) $meta = json_decode((string) file_get_contents($backupDir . '/.meta.json'), true) ?: [];
    $it = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($backupDir, FilesystemIterator::SKIP_DOTS));
    foreach ($it as $file) {
        $rel = str_replace('\\', '/', substr($file->getPathname(), strlen($backupDir) + 1));
        if ($rel === '.meta.json') continue;
        $dest = $appRoot . '/' . $rel;
        if (!is_dir(dirname($dest))) @mkdir(dirname($dest), 0755, true);
        // the result of copy() is checked: a locked file must not be reported as put back
        if (@copy($file->getPathname(), $dest)) { upd_invalidate($dest); $restored[] = $rel; }
        else $failed[] = $rel;
    }
    foreach ((array) ($meta['added'] ?? []) as $rel) {
        $rel = str_replace('\\', '/', (string) $rel);
        if ($rel === '' || strpos($rel, '..') !== false) continue;
        $p = $appRoot . '/' . $rel;
        if (!is_file($p)) continue;
        if (@unlink($p)) { upd_invalidate($p); $restored[] = $rel . ' (حذف شد)'; } else $failed[] = $rel . ' (پاک نشد)';
    }
    return ['restored' => $restored, 'failed' => $failed];
}

/** Writes one file: a temp file, then renamed into place (copied over where the file is in use). */
function upd_write_file(string $dest, string $data): bool {
    if (!is_dir(dirname($dest))) @mkdir(dirname($dest), 0755, true);
    $tmp = $dest . '.upd-' . bin2hex(random_bytes(3));
    if (@file_put_contents($tmp, $data) === false) { @unlink($tmp); return false; }
    if (!@rename($tmp, $dest)) {
        $ok = @copy($tmp, $dest);
        @unlink($tmp);
        return $ok;
    }
    return true;
}

/**
 * Installs a checked package: backup (with the list of new files), write, and if anything fails put
 * everything back. $write: how a file is written (a test replaces it to make one fail).
 * @return array{ok: bool, applied?: int, backup?: string, message?: string, restored?: array, failed?: array}
 */
function upd_apply(string $appRoot, string $backupRoot, array $files, array $meta = [], ?callable $write = null): array {
    $write = $write ?? 'upd_write_file';
    if (!is_dir($backupRoot) && !@mkdir($backupRoot, 0750, true)) return ['ok' => false, 'message' => 'پوشهٔ پشتیبان ساخته نشد؛ هیچ فایلی عوض نشد.'];
    $id = 'backup_' . date('Ymd_His');
    $dir = $backupRoot . '/' . $id;
    for ($n = 2; is_dir($dir); $n++) $dir = $backupRoot . '/' . $id . '_' . $n;
    $id = basename($dir);
    if (!@mkdir($dir, 0750, true)) return ['ok' => false, 'message' => 'پوشهٔ پشتیبان ساخته نشد؛ هیچ فایلی عوض نشد.'];
    $added = [];
    foreach (array_keys($files) as $rel) {
        $cur = $appRoot . '/' . $rel;
        if (!is_file($cur)) { $added[] = $rel; continue; }
        $dest = $dir . '/' . $rel;
        if (!is_dir(dirname($dest))) @mkdir(dirname($dest), 0750, true);
        if (!@copy($cur, $dest)) return ['ok' => false, 'message' => "پشتیبان «{$rel}» گرفته نشد؛ هیچ فایلی عوض نشد."];
    }
    file_put_contents($dir . '/.meta.json', json_encode($meta + ['at' => date('c'), 'added' => $added, 'files' => count($files)], JSON_UNESCAPED_UNICODE));
    $applied = 0;
    foreach ($files as $rel => $data) {
        $dest = $appRoot . '/' . $rel;
        if (!$write($dest, $data)) {
            $back = upd_restore_backup($appRoot, $dir);
            return ['ok' => false, 'backup' => $id, 'applied' => 0, 'restored' => $back['restored'], 'failed' => array_merge([$rel], $back['failed']),
                'message' => "«{$rel}» نوشته نشد؛ همهٔ فایل‌ها به حالت قبل برگشتند" . ($back['failed'] ? ' (به‌جز: ' . implode('، ', $back['failed']) . ')' : '') . '.'];
        }
        upd_invalidate($dest);
        $applied++;
    }
    // the last UPD_KEEP backups stay
    $all = glob($backupRoot . '/backup_*', GLOB_ONLYDIR) ?: [];
    sort($all);
    while (count($all) > UPD_KEEP) {
        $old = array_shift($all);
        $it = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($old, FilesystemIterator::SKIP_DOTS), RecursiveIteratorIterator::CHILD_FIRST);
        foreach ($it as $x) $x->isDir() ? @rmdir($x->getPathname()) : @unlink($x->getPathname());
        @rmdir($old);
    }
    return ['ok' => true, 'applied' => $applied, 'backup' => $id];
}

/** The one-time rescue link after an update: only its hash is kept, 2 hours, used once (update_rescue.php). Returns the token. */
function upd_rescue_create(string $appRoot, string $backupId): string {
    $token = bin2hex(random_bytes(24));
    @mkdir($appRoot . '/data', 0750, true);
    file_put_contents($appRoot . '/data/update_rescue.json', json_encode(['hash' => hash('sha256', $token), 'backup_id' => $backupId, 'expires' => time() + UPD_RESCUE_TTL, 'at' => date('c')]));
    return $token;
}
