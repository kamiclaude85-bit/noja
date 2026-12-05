<?php
/*
 * The rescue link of an update: if an update broke the panel, this puts the code back to the version
 * before that update.
 *
 * It deliberately includes NOTHING of the program (no lib/, no update_core.php, no config.php, no
 * database): it must work exactly when an update has broken those. No package can change this file
 * (update_core.php refuses it), so it can always be trusted.
 *
 * The link has a one-time token that update.php makes after each update and shows only to the person who
 * installed it. Only its hash is kept (data/update_rescue.json), for 2 hours, and it is used up by one
 * restore. GET shows only a confirmation page; the restore is a POST, so a chat app previewing the link
 * does not restore anything. Data (ads, leads, searches) is never touched: only code files.
 */
header('Content-Type: text/html; charset=utf-8');
header('X-Robots-Tag: noindex');
header('Cache-Control: no-store');

$root = __DIR__;
$rescueFile = $root . '/data/update_rescue.json';
$token = (string) ($_POST['t'] ?? $_GET['t'] ?? '');

function rescue_page(string $title, string $body): void {
    echo '<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>نجات آپدیت ردیاب</title>'
       . '<style>body{font-family:Tahoma,sans-serif;background:#f6f7f9;color:#1d2433;margin:0;padding:24px}.box{max-width:520px;margin:auto;background:#fff;border:1px solid #e3e6ec;border-radius:12px;padding:20px}'
       . 'button{background:#b3261e;color:#fff;border:0;border-radius:8px;padding:10px 18px;font:inherit;cursor:pointer}pre{white-space:pre-wrap;background:#f6f7f9;padding:10px;border-radius:8px;font-size:13px}</style></head>'
       . '<body><div class="box"><h2 style="margin-top:0">' . $title . '</h2>' . $body . '</div></body></html>';
    exit;
}

$rec = is_file($rescueFile) ? json_decode((string) file_get_contents($rescueFile), true) : null;
$valid = is_array($rec) && $token !== '' && isset($rec['hash'], $rec['backup_id'], $rec['expires'])
    && hash_equals((string) $rec['hash'], hash('sha256', $token)) && time() < (int) $rec['expires'];
if (!$valid) {
    http_response_code(403);
    rescue_page('لینک معتبر نیست', '<p>این لینک نجات منقضی شده، قبلاً استفاده شده یا درست کپی نشده. لینک نجات فقط تا ۲ ساعت بعد از آپدیت و فقط یک بار کار می‌کند.</p>');
}
$backupId = preg_replace('/[^a-zA-Z0-9_\-]/', '', (string) $rec['backup_id']);
$backupDir = $root . '/data/update_backups/' . $backupId;
if ($backupId === '' || !is_dir($backupDir)) rescue_page('پشتیبان پیدا نشد', '<p>پوشهٔ پشتیبان این آپدیت روی سرور نیست.</p>');

if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'POST') {
    $t = htmlspecialchars($token, ENT_QUOTES);
    rescue_page('برگرداندن آخرین آپدیت',
        '<p>با این دکمه فایل‌های کد به نسخهٔ پیش از آخرین آپدیت برمی‌گردند.</p><p><b>داده‌ها (آگهی‌ها، لیدها، جستجوها) هیچ تغییری نمی‌کنند</b>؛ فقط فایل‌های کد.</p>'
      . '<form method="post"><input type="hidden" name="t" value="' . $t . '"><button>برگردان</button></form>');
}

// used up at once: a second try with the same link is refused
@unlink($rescueFile);
$meta = is_file($backupDir . '/.meta.json') ? (json_decode((string) file_get_contents($backupDir . '/.meta.json'), true) ?: []) : [];
$restored = []; $failed = [];
$it = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($backupDir, FilesystemIterator::SKIP_DOTS));
foreach ($it as $file) {
    $rel = str_replace('\\', '/', substr($file->getPathname(), strlen($backupDir) + 1));
    if ($rel === '.meta.json') continue;
    $dest = $root . '/' . $rel;
    if (!is_dir(dirname($dest))) @mkdir(dirname($dest), 0755, true);
    if (@copy($file->getPathname(), $dest)) { if (function_exists('opcache_invalidate')) @opcache_invalidate($dest, true); $restored[] = $rel; } else $failed[] = $rel;
}
foreach ((array) ($meta['added'] ?? []) as $rel) {
    $rel = str_replace('\\', '/', (string) $rel);
    if ($rel === '' || strpos($rel, '..') !== false) continue;
    $p = $root . '/' . $rel;
    if (is_file($p)) { if (@unlink($p)) { if (function_exists('opcache_invalidate')) @opcache_invalidate($p, true); $restored[] = $rel . ' (حذف شد)'; } else $failed[] = $rel . ' (پاک نشد)'; }
}
if ($failed) rescue_page('بازگشت ناقص بود', '<p>این فایل‌ها برنگشتند؛ دسترسی نوشتن را بررسی کنید:</p><pre>' . htmlspecialchars(implode("\n", $failed)) . '</pre>');
rescue_page('برگشت', '<p>' . count($restored) . ' فایل به نسخهٔ پیش از آپدیت برگشت. صفحهٔ ردیاب را تازه کنید.</p>');
