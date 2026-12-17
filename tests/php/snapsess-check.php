<?php
/* PHP side of tests/snapsess.test.js: market_snap_check() and the session version. php snapsess-check.php <site folder> */
define('RADYAB', true);
[, $site] = $argv;
require $site . '/lib/boot.php';
radyab_config();
foreach (['crm', 'notify', 'store', 'perm', 'activity', 'leads', 'leadpay', 'leadvisit', 'finance', 'alerts', 'push', 'otp', 'users', 'archivecache'] as $f) if (is_file($site . "/lib/$f.php")) require_once $site . "/lib/$f.php";
$pdo = db();
radyab_schema($pdo, RADYAB_DB_DRIVER);
kv_set('auth', ['user' => 'boss', 'hash' => password_hash('x-test-pass-1', PASSWORD_DEFAULT)]);
perm_tables();
$now = now_ms();
$good = ['reports' => ['7' => ['overall' => ['n' => 1]], '30' => ['overall' => ['n' => 2]]], 'models' => [], 'series' => [], 'days' => [], 'generatedAt' => $now - 1000, 'archiveN' => 950];
$code = function (array $over, ?int $total = 1000, int $prev = 0, int $len = 500) use ($good, $now) {
    $j = array_merge($good, $over);
    foreach ($over as $k => $v) if ($v === '__drop') unset($j[$k]);
    $r = market_snap_check($j, $len, $total, $now, $prev);
    return $r ? $r[0] : 0;
};
$out = [];
$out['ok'] = $code([]);
$out['noTotalKnown'] = $code([], null);
$out['tooBig'] = $code([], 1000, 0, MARKET_SNAP_MAX + 1);
$out['badShape'] = $code(['series' => 'x']);
$out['noGenerated'] = $code(['generatedAt' => '__drop']);
$out['future'] = $code(['generatedAt' => $now + 600000]);
$out['old'] = $code(['generatedAt' => $now - 3700000]);
$out['olderThanKept'] = $code([], 1000, $now - 10);
$out['incomplete'] = $code(['archiveN' => 800]);
$out['exactly90'] = $code(['archiveN' => 900]);
$out['notJson'] = market_snap_check(null, 10, 1000, $now, 0)[0];
// session version
$pdo->prepare('INSERT INTO radyab_users (id, username, name, phone, hash, role, active, must_change, created) VALUES (?, ?, ?, ?, ?, ?, 1, 0, 1)')->execute(['ua', 'ua', 'علی', '', 'x', 'expert']);
$u = user_by_id('ua');
$sess = [];
$_SESSION = [];
session_login($u);
$sess = $_SESSION;
$out['freshSession'] = perm_session_current($u, $sess);
$out['oldSessionNoKey'] = perm_session_current($u, []); // made before the version existed: version 0 matches 0
$sv = perm_bump_sessions('ua');
$u2 = user_by_id('ua');
$out['bumped'] = $sv;
$out['oldSessionDead'] = perm_session_current($u2, $sess);
$_SESSION = [];
session_login($u2);
$out['reissuedLives'] = perm_session_current($u2, $_SESSION);
$out['legacyDeadAfterBump'] = perm_session_current($u2, []);
echo json_encode($out, JSON_UNESCAPED_UNICODE);
