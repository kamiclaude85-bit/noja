<?php
/*
 * PHP side of tests/otp.test.js: the SMS sign-in code (host/lib/otp.php) with a stand-in sender and made-up numbers.
 *   php otp-check.php <site folder>
 */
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

// 1. generation: exactly four digits, zero-padded, never more
$bad = 0; $zero = 0;
for ($i = 0; $i < 3000; $i++) { $c = otp_generate(); if (!preg_match('/^\d{4}$/', $c)) $bad++; if ($c[0] === '0') $zero++; }
$out['genBad'] = $bad; $out['genZeroLead'] = $zero > 0;

$uid = 'u_test';
$T = 1800000000000;
// 2. stored hashed only
$i = otp_issue($uid, $T);
$row = $pdo->query("SELECT * FROM radyab_otp WHERE user_id = 'u_test'")->fetch(PDO::FETCH_ASSOC);
$out['issued'] = $i['ok'] && preg_match('/^\d{4}$/', $i['code']) === 1;
$out['hashed'] = $row['code_hash'] !== $i['code'] && strlen($row['code_hash']) === 64 && strpos(json_encode($row), $i['code']) === false;
$out['ttl'] = (int) $row['expires'] - $T;
// 3. expiry: valid just before 3 minutes, dead just after
$out['okBefore'] = otp_check($uid, $i['code'], $T + 179999)['status'];
$i2 = otp_issue($uid, $T + 61000);
$out['expired'] = otp_check($uid, $i2['code'], $T + 61000 + 180001)['status'];
$out['afterExpiry'] = otp_check($uid, $i2['code'], $T + 61000 + 180002)['status']; // already dropped
// 4. attempts: two wrong tries leave one, the third kills the code (even the right one fails after)
$i3 = otp_issue($uid, $T + 400000);
$wrong = $i3['code'] === '0000' ? '1111' : '0000';
$out['w1'] = otp_check($uid, $wrong, $T + 400001);
$out['w2'] = otp_check($uid, $wrong, $T + 400002);
$out['w3'] = otp_check($uid, $wrong, $T + 400003)['status'];
$out['rightAfterLock'] = otp_check($uid, $i3['code'], $T + 400004)['status'];
// the right code with Persian digits works, and works once
$i4 = otp_issue($uid, $T + 500000);
$fa = strtr($i4['code'], ['0' => '۰', '1' => '۱', '2' => '۲', '3' => '۳', '4' => '۴', '5' => '۵', '6' => '۶', '7' => '۷', '8' => '۸', '9' => '۹']);
$out['persian'] = otp_check($uid, $fa, $T + 500001)['status'];
$out['once'] = otp_check($uid, $i4['code'], $T + 500002)['status'];
// 5. resend cooldown (60 s) and 5 sends an hour
$u2 = 'u_cap'; $B = $T + 10000000;
$a = otp_issue($u2, $B);
$b = otp_issue($u2, $B + 59000);
$c = otp_issue($u2, $B + 60001);
$out['cooldown'] = [$a['ok'], $b['ok'] === false ? $b['error'] : 'sent', $c['ok']];
$ok = 2;
for ($k = 2; $k < 8; $k++) { $r = otp_issue($u2, $B + 60001 + ($k - 1) * 61000); if ($r['ok']) $ok++; else { $out['capError'] = $r['error']; break; } }
$out['sentInHour'] = $ok; // 5 allowed, the 6th refused
$d = otp_issue($u2, $B + 3600000 + 70000);
$out['afterHour'] = $d['ok'];

// 6. the whole login step with a stand-in sender
$sent = [];
$GLOBALS['otp_sender'] = function ($mobile, $tpl, $code) use (&$sent) { $sent[] = [$mobile, $tpl, $code]; return [true, '']; };
$pdo->prepare("UPDATE radyab_users SET phone = '+98 912 000 1234' WHERE username = 'boss'")->execute();
$u = user_by_name('boss');
kv_set('notify', ['sms' => ['apiKey' => 'test-key-not-real']]);
$out['offByDefault'] = otp_required($u);
try { otp_save(['on' => true]); $out['enableWithoutTest'] = 'allowed'; } catch (Throwable $e) { $out['enableWithoutTest'] = 'refused'; }
$t = otp_test_send($u);
$out['testSent'] = [$sent[0][0], $sent[0][1], preg_match('/^\d{4}$/', $sent[0][2]) === 1];
otp_save(['on' => true]);
$out['onNow'] = otp_required($u);
$r = otp_send_login($u, now_ms() + 120000);
$out['loginSend'] = [$r['ok'], count($sent), $sent[1][0], $sent[1][1], strlen($sent[1][2])];
$GLOBALS['otp_sender'] = function () { return [false, 'down']; };
$r = otp_send_login($u, now_ms() + 300000);
$out['sendFail'] = [$r['ok'], $r['error'], (int) $pdo->query("SELECT COUNT(*) FROM radyab_otp WHERE user_id = '" . $u['id'] . "'")->fetchColumn()];
$out['maskNoFull'] = strpos(json_encode(otp_public()), 'test-key-not-real') === false;
define('RADYAB_OTP_BYPASS', ['boss']);
$out['bypass'] = otp_required($u);
echo json_encode($out, JSON_UNESCAPED_UNICODE);
