<?php
/*
 * The PHP half of tools/preflight-host.js: tries a built host folder the way update.php would install it.
 *   php preflight.php <built folder> <work folder>
 * It uses host/update_core.php itself (the folder's copy), so what is tried is the code that runs on the host.
 * Prints one JSON object: { ok, errors[], skipped[], applied, hashes{file: sha256} }.
 */
declare(strict_types=1);

[$self, $dir, $work] = $argv + [null, null, null];
$dir = rtrim(str_replace('\\', '/', (string) realpath((string) $dir)), '/');
$out = ['ok' => false, 'errors' => [], 'skipped' => [], 'applied' => 0, 'hashes' => new stdClass()];
$fail = function (string $m) use (&$out) { $out['errors'][] = $m; echo json_encode($out, JSON_UNESCAPED_UNICODE); exit(1); };
if ($dir === '' || !is_file($dir . '/update_core.php')) $fail('update_core.php is not in the built folder');
require $dir . '/update_core.php';

// every file of the folder (data/ is not part of an update)
$files = [];
$it = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($dir, FilesystemIterator::SKIP_DOTS));
foreach ($it as $f) {
    $rel = str_replace('\\', '/', substr($f->getPathname(), strlen($dir) + 1));
    if (strpos($rel, 'data/') === 0 || $rel === 'preflight.json') continue;
    $files[$rel] = $f->getPathname();
}
ksort($files);

// 1) the attestation the package will carry: the hash of the content of every file
$hashes = [];
foreach ($files as $rel => $p) $hashes[$rel] = hash_file('sha256', $p);
$out['hashes'] = $hashes;

// 2) the package as update.php receives it
@mkdir($work, 0755, true);
$zipPath = $work . '/pkg.zip';
@unlink($zipPath);
$zip = new ZipArchive();
if ($zip->open($zipPath, ZipArchive::CREATE) !== true) $fail('zip not made');
foreach ($files as $rel => $p) $zip->addFile($p, $rel);
$zip->addFromString('preflight.json', json_encode(['ok' => true, 'version' => 'preflight', 'files' => $hashes]));
$zip->close();

// 3) read it with the real rules: no error may remain; what is refused must be only what is meant to be
$pkg = upd_read_package($zipPath);
foreach ($pkg['errors'] as $e) $out['errors'][] = ($e['file'] !== '' ? $e['file'] . ': ' : '') . $e['reason'];
$out['skipped'] = array_map(fn ($s) => $s['file'], $pkg['skipped']);
if ($out['errors']) { echo json_encode($out, JSON_UNESCAPED_UNICODE); exit(1); }

// 4) install it on a copy of an older install (the same folder with every installable file changed), all or none
$site = $work . '/site';
@mkdir($site . '/data', 0755, true);
foreach ($pkg['files'] as $rel => $data) {
    @mkdir(dirname($site . '/' . $rel), 0755, true);
    file_put_contents($site . '/' . $rel, 'OLD ' . $rel);
}
file_put_contents($site . '/config.php', "<?php // this install's own\n");
$res = upd_apply($site, $site . '/data/update_backups', $pkg['files'], ['from' => 'old', 'to' => 'new']);
if (!$res['ok']) $fail('apply failed: ' . ($res['message'] ?? ''));
$out['applied'] = $res['applied'];
foreach ($pkg['files'] as $rel => $data) {
    if (file_get_contents($site . '/' . $rel) !== $data) $fail("{$rel} was not written as in the package");
}
if (file_get_contents($site . '/config.php') !== "<?php // this install's own\n") $fail('config.php was changed');

// 5) and back again: a rollback gives the old files and removes none that belonged to the install
$back = upd_restore_backup($site, $site . '/data/update_backups/' . $res['backup']);
if ($back['failed']) $fail('rollback failed: ' . implode(', ', $back['failed']));
foreach ($pkg['files'] as $rel => $data) {
    if (file_get_contents($site . '/' . $rel) !== 'OLD ' . $rel) $fail("{$rel} did not go back");
}
// put the new files on again: the folder tried by the smoke test is the installed one
upd_apply($site, $site . '/data/update_backups', $pkg['files']);
$out['site'] = $site;
$out['ok'] = true;
echo json_encode($out, JSON_UNESCAPED_UNICODE);
