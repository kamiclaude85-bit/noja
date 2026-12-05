<?php
/*
 * (E) of tests/update.e2e.js: upd_apply with a write that fails on the third file.
 *   php update-check.php <site folder>
 */
declare(strict_types=1);
require $argv[1] . '/update_core.php';

$work = sys_get_temp_dir() . '/radyab-upd-e-' . bin2hex(random_bytes(3));
@mkdir($work . '/lib', 0755, true);
file_put_contents($work . '/a.php', '<?php // old a');
file_put_contents($work . '/lib/b.php', '<?php // old b');
file_put_contents($work . '/c.js', '// old c');
$files = ['a.php' => '<?php // new a', 'lib/b.php' => '<?php // new b', 'new_file.js' => '// created by the update', 'c.js' => '// new c'];
$state = function () use ($work) { return [@file_get_contents($work . '/a.php'), @file_get_contents($work . '/lib/b.php'), @file_get_contents($work . '/c.js'), is_file($work . '/new_file.js')]; };
$before = $state();

// the third write fails (a file locked or read-only)
$n = 0;
$res = upd_apply($work, $work . '/data/update_backups', $files, [], function (string $dest, string $data) use (&$n): bool {
    if (++$n === 3) return false;
    return upd_write_file($dest, $data);
});
$out = ['ok' => $res['ok'], 'message' => $res['message'] ?? '', 'unchanged' => $state() === $before, 'createdRemoved' => !is_file($work . '/new_file.js')];

// the same files, nothing failing
$good = upd_apply($work, $work . '/data/update_backups', $files);
$out['good'] = $good['ok'] && file_get_contents($work . '/a.php') === '<?php // new a' && is_file($work . '/new_file.js');
// its rollback: the old files, and the file the update created is gone
$back = upd_restore_backup($work, $work . '/data/update_backups/' . $good['backup']);
$out['rollbackNew'] = !is_file($work . '/new_file.js') && file_get_contents($work . '/a.php') === '<?php // old a' && !$back['failed'];

echo json_encode($out, JSON_UNESCAPED_UNICODE);
