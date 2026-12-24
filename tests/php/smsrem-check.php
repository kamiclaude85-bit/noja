<?php
/* PHP side of tests/smsrem.test.js: message text in the log, the expert's reminders, the owner's daily cap, the credit check. php smsrem-check.php <site> */
define('RADYAB', true);
[, $site] = $argv;
require $site . '/lib/boot.php';
radyab_config();
foreach (['crm', 'notify', 'store', 'perm', 'activity', 'errors', 'jalali', 'contacts', 'leads', 'leadpay', 'leadvisit', 'finance', 'push', 'alerts'] as $f) if (is_file($site . "/lib/$f.php")) require_once $site . "/lib/$f.php";
$pdo = db();
radyab_schema($pdo, RADYAB_DB_DRIVER);
kv_set('auth', ['user' => 'boss', 'hash' => password_hash('x-test-pass-1', PASSWORD_DEFAULT)]);
perm_tables();
$mk = function ($id, $phone) use ($pdo) {
    $pdo->prepare('INSERT INTO radyab_users (id, username, name, phone, hash, role, active, must_change, created) VALUES (?, ?, ?, ?, ?, ?, 1, 0, 1)')->execute([$id, $id, $id, $phone, 'x', 'sales']);
};
$mk('s1', '09120000001'); $mk('s2', '09120000009'); // s2 has the owner's own number
$sms = [];
$GLOBALS['sms_http'] = function ($q) use (&$sms) { $sms[] = [$q['type'], $q['phone'], $q['bulk']['text'] ?? '']; return [200, ['status' => 1, 'message' => 'ok']]; };
$out = [];
$out['runsDefault'] = notify_settings()['events']['runs'];
$out['capDefault'] = notify_settings()['dailyCap'];
$out['lowDefault'] = sms_ctl()['lowCredit'];
kv_set('sms_ctl', ['testMode' => false, 'lowCredit' => 0.0]); // what the test-mode switch of the old build wrote
$out['lowOldZero'] = sms_ctl()['lowCredit'];
sms_ctl_save(['lowCredit' => '0']);
$out['lowChosenZero'] = sms_ctl()['lowCredit'];
sms_ctl_save(['lowCredit' => '']);
kv_set('sms_ctl', []);
kv_set('notify', ['channel' => 'sms', 'sms' => ['apiKey' => 'KEY-SECRET-1', 'line' => '3000', 'mobile' => '09120000009'], 'quiet' => ['enabled' => false, 'from' => 23, 'to' => 8]]);

// the log keeps the text, never a code or the key
sms_send(['type' => 'otp', 'exempt' => true, 'phone' => '09120000001', 'key' => 'KEY-SECRET-1', 'verify' => ['templateId' => 1, 'parameters' => [['name' => 'CODE', 'value' => '4821']]]]);
sms_send(['type' => 'bulk', 'phone' => '09120000001', 'key' => 'KEY-SECRET-1', 'bulk' => ['line' => 3000, 'text' => 'سلام KEY-SECRET-1 rk_' . str_repeat('a', 40)]]);
$out['bodies'] = array_column($pdo->query('SELECT type, body FROM radyab_sms_out ORDER BY id')->fetchAll(), 'body');

// reminders: the expert of the ad gets one, once; not twice for the owner's own number
$sms = [];
$now = now_ms();
foreach (['AdAAAA1' => 's1', 'AdAAAA2' => 's2', 'AdAAAA3' => ''] as $t => $by) {
    save_ad($t, ['post' => ['title' => "car $t", 'price' => 900000000], 'crm' => ['stage' => 'call', 'nextCallAt' => $now - 1000, 'byId' => $by, 'notes' => [], 'calls' => []]], next_seq(), true);
}
notify_tick(true); notify_tick(true);
$out['reminders'] = array_map(function ($x) { return [$x[0], $x[1]]; }, $sms);

// the daily cap: 3 go, the rest wait for one summary; «needsYou» is never held
$sms = [];
kv_set('notify_count', []); kv_set('notify_over', []);
notify_update(['dailyCap' => 3]);
for ($i = 1; $i <= 6; $i++) notify_send("cap$i", "پیام $i");
notify_bot_events([['kind' => 'needsYou', 'key' => 'ny1', 'text' => 'ربات منتظر شماست', 'urgent' => true]]);
$out['capSent'] = count($sms);
$o = kv_get('notify_over'); $out['held'] = $o['n'];
$sms = [];
$o['since'] = '2000-01-01'; kv_set('notify_over', $o);
notify_tick(true); notify_tick(true);
$out['summary'] = array_column($sms, 2);

// credit: once a day, one SMS when low
$asked = 0; $sms = [];
$GLOBALS['sms_http_get'] = function () use (&$asked) { $asked++; return json_encode(['status' => 1, 'data' => 500]); };
kv_set('sms_credit_day', ''); kv_set('notify_over', []);
notify_tick(true); notify_tick(true);
$out['asked'] = $asked;
$out['lowSms'] = count($sms);
$out['lowBell'] = (int) $pdo->query("SELECT COUNT(*) FROM radyab_alerts WHERE dedupe LIKE 'sms-low-%'")->fetchColumn();
echo json_encode($out, JSON_UNESCAPED_UNICODE);
