<?php
/* PHP side of tests/stage1.test.js: cron loads, who hears what, the bell's own rows, hide keeps the once-only key. php stage1-check.php <site folder> */
define('RADYAB', true);
[, $site] = $argv;
require $site . '/lib/boot.php';
radyab_config();
foreach (['crm', 'notify', 'store', 'perm', 'activity', 'errors', 'contacts', 'leads', 'leadpay', 'leadvisit', 'finance', 'push', 'alerts', 'vardast', 'users'] as $f) if (is_file($site . "/lib/$f.php")) require_once $site . "/lib/$f.php";
$pdo = db();
radyab_schema($pdo, RADYAB_DB_DRIVER);
kv_set('auth', ['user' => 'boss', 'hash' => password_hash('x-test-pass-1', PASSWORD_DEFAULT)]);
perm_tables();
$mk = function ($id, $name, $role) use ($pdo) {
    $pdo->prepare('INSERT INTO radyab_users (id, username, name, phone, hash, role, active, must_change, created) VALUES (?, ?, ?, ?, ?, ?, 1, 0, 1)')->execute([$id, $id, $name, '', 'x', $role]);
};
$mk('mgr', 'مدیر', 'manager'); $mk('s1', 'parsa', 'sales'); $mk('s2', 'ghavami', 'sales');
$out = [];

// 1) cron.php: the cases libraries are loaded, so the dashboard cache builds without «undefined function»
$lines = [];
exec('"' . PHP_BINARY . '" ' . escapeshellarg($site . '/cron.php') . ' 2>&1', $lines, $code);
$out['cronCode'] = $code;
$out['cronOut'] = implode("\n", $lines);
$out['cronErrors'] = 0;
try { $out['cronErrors'] = (int) $pdo->query("SELECT COUNT(*) FROM radyab_errors WHERE message LIKE '%undefined function%'")->fetchColumn(); } catch (Throwable $e) { /* no table: no error */ }

// 2) the bell: own rows only, delete = hide, the once-only key survives
alerts_settings_save(['dryRun' => false]);
$u1 = user_by_id('s1'); $u2 = user_by_id('s2');
$r1 = alerts_emit($u1, 'sold', 'k:1', 'یک', 'ب', '#/x');
$r2 = alerts_emit($u2, 'sold', 'k:2', 'دو', 'ب', '#/x');
$out['made'] = [$r1 !== null, $r2 !== null];
$out['hideForeign'] = alerts_hide('s1', [$r2['id']]);
alerts_mark_read('s1', [$r2['id']]);
$out['foreignUnread'] = alerts_list('s2')['unread'];
alerts_mark_read('s1', [$r1['id']]);
$out['unreadAfterOwnRead'] = alerts_list('s1')['unread'];
alerts_mark_read('s1', [$r1['id']], false);
$out['unreadAgain'] = alerts_list('s1')['unread'];
alerts_mark_read('s2', 'all');
$out['hideReadOwnOnly'] = alerts_hide('s1', 'read'); // s1's row is unread: nothing; s2's read row is not his
$out['s2Rows'] = count(alerts_list('s2')['items']);
$out['hideOwn'] = alerts_hide('s1', [$r1['id']]);
$out['listAfterHide'] = alerts_list('s1')['total'];
$out['reEmit'] = alerts_emit($u1, 'sold', 'k:1', 'یک', 'ب', '#/x') === null; // the same key: not made again
$out['listStillEmpty'] = count(alerts_list('s1')['items']);
$out['kindFilter'] = [alerts_list('s2', 30, ['kind' => 'sold'])['total'], alerts_list('s2', 30, ['kind' => 'price_drop'])['total'], alerts_list('s2', 30, ['unread' => true])['total']];

// 3) 4 working hours: the assignee, one daily digest for owner + manager (updated, never a second row)
$now = now_ms();
foreach ([['LA', 's1', 'نیما'], ['LB', 's1', 'سارا']] as [$id, $a, $n]) {
    lead_insert(['id' => $id, 'createdAt' => $now - 2 * 86400000, 'stage' => 'new', 'type' => 'buyer', 'name' => $n, 'phone' => '0912' . rand(1000000, 9999999), 'notes' => [], 'assignedTo' => $a, 'assignedToName' => 'parsa', 'source' => 'اینستاگرام']);
}
$out['lateMade'] = leads_alert_tick(true);
$q = function (string $uid, string $kind) use ($pdo) { $st = $pdo->prepare("SELECT COUNT(*) FROM radyab_alerts WHERE user_id = ? AND kind = ? AND status = 'new'"); $st->execute([$uid, $kind]); return (int) $st->fetchColumn(); };
$out['uncalled'] = [$q('s1', 'uncalled'), $q('s2', 'uncalled'), $q(PERM_OWNER_USER, 'uncalled')];
$out['digest'] = [$q(PERM_OWNER_USER, 'digest'), $q('mgr', 'digest'), $q('s1', 'digest')];
$out['digestTitle'] = $pdo->query("SELECT title FROM radyab_alerts WHERE kind = 'digest' LIMIT 1")->fetchColumn();
// 4) an error that repeats: the owner's bell, once a day, no text message
err_alert('fp1', 'boom', 'php', 10, 10, 0, 1);
err_alert('fp1', 'boom', 'php', 11, 11, 0, 1);
err_alert('fp1', 'boom', 'php', 12, 12, $now - 3600000, 1); // told an hour ago: not again today
$out['errAlerts'] = $q(PERM_OWNER_USER, 'system');
$out['errPush'] = (int) $pdo->query("SELECT COUNT(*) FROM radyab_alerts WHERE kind = 'system' AND (push_state <> '' OR sms_state <> '')")->fetchColumn();
// 5) the text of a request
$out['reqLine'] = vardast_request_line("لید از وردست · اینستاگرام: @x\nاینستاگرام: @x comment: ۲۰۶ قیمتش چنده؟");
$out['regex'] = [preg_replace('/\s+/u', ' ', "a  b\n c"), preg_replace('/\d{6,}/', '#', 'err 1234567 x')];
echo json_encode($out, JSON_UNESCAPED_UNICODE);
