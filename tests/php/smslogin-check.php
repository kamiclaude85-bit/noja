<?php
/* PHP side of tests/smslogin.test.js: SMS-first sign-in (host/lib/otp.php) with a stand-in sender. php smslogin-check.php <site> */
define('RADYAB', true);
[, $site] = $argv;
require $site . '/lib/boot.php';
radyab_config();
foreach (['crm', 'notify', 'store', 'perm', 'otp'] as $f) if (is_file($site . "/lib/$f.php")) require_once $site . "/lib/$f.php";
$pdo = db();
radyab_schema($pdo, RADYAB_DB_DRIVER);
kv_set('auth', ['user' => 'boss', 'hash' => password_hash('x-test-pass-1', PASSWORD_DEFAULT)]);
perm_tables();
$out = [];
// mobile normalization
$out['norm'] = array_map('otp_mobile', ['09121234567', '+98 912 123 4567', '۰۹۱۲۱۲۳۴۵۶۷', '9121234567', '00989121234567', '0912123', 'abc']);
$sent = [];
$GLOBALS['otp_sender'] = function ($m, $t, $c) use (&$sent) { $sent[] = [$m, $t, $c]; return [true, '']; };
$pdo->prepare("UPDATE radyab_users SET phone = '+98 912 000 1234' WHERE username = 'boss'")->execute();
kv_set('notify', ['sms' => ['apiKey' => 'test-key-not-real']]);
$T = 1800000000000;
// SMS off: nothing is sent, answer is the same
$out['offAvail'] = otp_sms_available();
$r = otp_sms_request('09120001234', '1.1.1.1', $T);
$out['offSent'] = [$r['ok'], count($sent)];
kv_set('smslogin', ['on' => true, 'loginTemplate' => '814468', 'alertTemplate' => '223091', 'line' => '', 'testOk' => 1]);
$out['onAvail'] = otp_sms_available();
// no enumeration: a known and an unknown number get the same answer
$a = otp_sms_request('09120001234', '1.1.1.2', $T + 100000);
$b = otp_sms_request('09999999999', '1.1.1.3', $T + 100000);
$out['sameAnswer'] = [$a, $b];
$out['sentOnlyKnown'] = array_map(fn($s) => $s[0], $sent);
$code = $sent[0][2];
// same limits for both: 60 s cooldown
$a2 = otp_sms_request('09120001234', '1.1.1.2', $T + 110000);
$b2 = otp_sms_request('09999999999', '1.1.1.3', $T + 110000);
$out['cooldownBoth'] = [$a2['ok'], $b2['ok']];
// wrong code fails, right code succeeds, code works once
$out['wrong'] = otp_sms_verify('09120001234', $code === '0000' ? '1111' : '0000', '1.1.1.2') === null;
$u = otp_sms_verify('09120001234', $code, '1.1.1.2');
$out['success'] = $u ? $u['username'] : null;
$out['reuse'] = otp_sms_verify('09120001234', $code, '1.1.1.2') === null;
$out['unknownVerify'] = otp_sms_verify('09999999999', '1234', '1.1.1.3') === null;
// 3 wrong tries kill the code
$sent = [];
otp_sms_request('09120001234', '1.1.1.4', $T + 500000);
$c2 = $sent[0][2]; $w = $c2 === '0000' ? '1111' : '0000';
for ($i = 0; $i < 3; $i++) otp_sms_verify('09120001234', $w, '1.1.1.4');
$out['deadAfter3'] = otp_sms_verify('09120001234', $c2, '1.1.1.4') === null;
// inactive user gets nothing
$pdo->prepare("UPDATE radyab_users SET active = 0 WHERE username = 'boss'")->execute();
$sent = [];
otp_sms_request('09120001234', '1.1.1.5', $T + 900000);
$out['inactiveSent'] = count($sent);
$pdo->prepare("UPDATE radyab_users SET active = 1 WHERE username = 'boss'")->execute();
// per-IP cap: 20 an hour across different numbers
$ok = 0;
for ($i = 0; $i < 25; $i++) { $r = otp_sms_request('0913000' . str_pad((string) $i, 4, '0', STR_PAD_LEFT), '9.9.9.9', $T + 2000000 + $i); if ($r['ok']) $ok++; }
$out['ipCap'] = $ok;
// password login does not look at SMS settings at all (api.php: no OTP step)
$out['pwNoOtp'] = strpos(file_get_contents(dirname(__DIR__, 2) . '/host/api.php'), 'otp_required') === false;
echo json_encode($out, JSON_UNESCAPED_UNICODE);
