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
// 7. the code still goes out when the SMS log cannot be written (sms.php: the log never blocks a login code)
unset($GLOBALS['otp_sender']);
$GLOBALS['sms_http'] = function ($q) { return [200, ['status' => 1, 'message' => 'ok']]; };
$GLOBALS['sms_log_throw'] = true;
$out['otpLogDown'] = otp_sms('09120001234', 5, '1234');
unset($GLOBALS['sms_log_throw']);
$out['otpLogUp'] = otp_sms('09120001234', 5, '1234');
$row = $pdo->query("SELECT type, status, phone, tpl FROM radyab_sms_out")->fetchAll(PDO::FETCH_ASSOC);
$out['otpLogRows'] = [count($row), $row[0]['type'] ?? '', $row[0]['status'] ?? '', strpos(json_encode($row), 'test-key-not-real') === false];
// 8. blacklist, test mode and the log for an ordinary message (not exempt): skipped / test / sent, one row each, no key and no text in the log
$pdo->prepare("INSERT INTO radyab_sms_black (phone, at) VALUES ('09120005555', 1)")->execute();
$hits = 0; $GLOBALS['sms_http'] = function ($q) use (&$hits) { $hits++; return [200, ['status' => 1]]; };
$mk = function ($p) { return ['type' => 'lead_msg', 'phone' => $p, 'key' => 'test-key-not-real', 'tpl' => 'x:1', 'bulk' => ['line' => 1, 'text' => 'SECRET-BODY'], 'ref' => ['lead' => 'L1']]; };
$a = sms_send($mk('+98 912 000 5555'));
kv_set('sms_ctl', ['testMode' => true]);
$b = sms_send($mk('09120006666'));
$o = sms_send(['type' => 'otp', 'exempt' => true, 'phone' => '09120006666', 'key' => 'k', 'verify' => ['templateId' => 1, 'parameters' => []]]);
kv_set('sms_ctl', ['testMode' => false]);
$c = sms_send($mk('09120006666'));
$rows = $pdo->query("SELECT status, type, lead_id FROM radyab_sms_out WHERE id > (SELECT MAX(id) - 4 FROM radyab_sms_out) ORDER BY id")->fetchAll(PDO::FETCH_ASSOC);
$out['smsGate'] = [$a['state'], $b['state'], $o['state'], $c['state'], $hits, array_column($rows, 'status'), $rows[0]['lead_id'] ?? '',
    strpos(json_encode($pdo->query('SELECT * FROM radyab_sms_out')->fetchAll(PDO::FETCH_ASSOC)), 'SECRET-BODY') === false];
// 9. the credit check (the owner's button): the number comes back and is kept; an answer with an error is told, the key is never in it
$GLOBALS['sms_http_get'] = function () { return json_encode(['status' => 1, 'message' => 'موفق', 'data' => 165.3]); };
$c1 = sms_credit_fetch();
$GLOBALS['sms_http_get'] = function () { return json_encode(['status' => 0, 'message' => 'کلید نامعتبر']); };
$c2 = sms_credit_fetch();
$pub = sms_ctl_public();
$out['credit'] = [$c1['ok'], $c1['value'], $c2['ok'], $c2['error'], $pub['credit']['value'], strpos(json_encode([$c1, $c2, $pub]), 'test-key-not-real') === false];
// 10. an older table (missing columns) gets them added; the bulk campaigns' own radyab_sms_log is left alone; the list works and old rows stay
$pdo->exec('DROP TABLE radyab_sms_out');
$pdo->exec("CREATE TABLE radyab_sms_out (id BIGINT PRIMARY KEY, at BIGINT NOT NULL, phone VARCHAR(24) NOT NULL DEFAULT '')");
$pdo->exec("INSERT INTO radyab_sms_out (id, at, phone) VALUES (1, 5, '09120007777')");
$pdo->exec("CREATE TABLE IF NOT EXISTS radyab_sms_log (id INTEGER PRIMARY KEY, camp VARCHAR(16) NOT NULL, contact VARCHAR(20) NOT NULL, phone VARCHAR(16) NOT NULL, st VARCHAR(10) NOT NULL, reason VARCHAR(200) NOT NULL DEFAULT '', at BIGINT NOT NULL DEFAULT 0)");
$pdo->exec("INSERT INTO radyab_sms_log (camp, contact, phone, st, at) VALUES ('c1', 'k1', '09120008888', 'queued', 1)");
sms_tables(true);
$cols = array_column($pdo->query('PRAGMA table_info(radyab_sms_out)')->fetchAll(), 'name');
sms_send(['type' => 'lead_msg', 'phone' => '09120006666', 'key' => 'k', 'bulk' => ['line' => 1, 'text' => 'x']]);
$lst = sms_log_list([]);
$out['oldTable'] = [in_array('type', $cols, true) && in_array('status', $cols, true), count($lst['rows']), $lst['rows'][1]['id'] ?? 0, (int) $pdo->query("SELECT COUNT(*) FROM radyab_sms_log WHERE st = 'queued'")->fetchColumn()];
define('RADYAB_OTP_BYPASS', ['boss']);
$out['bypass'] = otp_required($u);
echo json_encode($out, JSON_UNESCAPED_UNICODE);
