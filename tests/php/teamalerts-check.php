<?php
/* PHP side of tests/teamalerts.test.js: who is told about a lead event (assignee + team viewers, one entry each). php teamalerts-check.php <site> */
define('RADYAB', true);
[, $site] = $argv;
require $site . '/lib/boot.php';
radyab_config();
foreach (['crm', 'notify', 'store', 'perm', 'activity', 'errors', 'contacts', 'leads', 'leadpay', 'leadvisit', 'finance', 'push', 'alerts', 'vardast'] as $f) if (is_file($site . "/lib/$f.php")) require_once $site . "/lib/$f.php";
$pdo = db();
radyab_schema($pdo, RADYAB_DB_DRIVER);
kv_set('auth', ['user' => 'boss', 'hash' => password_hash('x-test-pass-1', PASSWORD_DEFAULT)]);
perm_tables();
$mk = function ($id, $name, $role) use ($pdo) {
    $pdo->prepare('INSERT INTO radyab_users (id, username, name, phone, hash, role, active, must_change, created) VALUES (?, ?, ?, ?, ?, ?, 1, 0, 1)')->execute([$id, $id, $name, '', 'x', $role]);
};
$mk('mgr', 'مدیر', 'manager'); $mk('s1', 'parsa', 'sales'); $mk('s2', 'ghavami', 'sales');
$boss = PERM_OWNER_USER;
$ids = function ($l) { $c = []; return array_map(function ($r) { return $r['user']['id'] . ($r['team'] ? '*' : ''); }, alerts_recipients($l, $c)); };
$out = [];
$lead = ['id' => 'L1', 'assignedTo' => 's1', 'assignedToName' => 'parsa', 'name' => 'x'];
$out['defaults'] = array_map(fn($u) => [$u['id'], alerts_prefs($u['id'])['team']], users_all());
$out['teamOn'] = $ids($lead);                       // s1 (assignee) + owner + manager as team
$out['dedupe'] = $ids(['id' => 'L2', 'assignedTo' => 'mgr', 'assignedToName' => 'مدیر']); // manager is assignee AND team: once, not as team
alerts_prefs_save($boss, ['team' => false]);
$out['bossOff'] = $ids($lead);
alerts_prefs_save('s2', ['team' => true]);          // a sales user cannot turn it on
$out['salesCannot'] = [alerts_prefs('s2')['team'], $ids($lead)];
alerts_prefs_save('mgr', ['team' => false]);
$out['allOff'] = $ids($lead);                        // only the assignee
alerts_prefs_save($boss, ['team' => true]); alerts_prefs_save('mgr', ['team' => true]);
// the prefix and the real send path (vardast alert) with a stand-in sender
$sent = [];
$GLOBALS['vardast_alert_sender'] = function ($u, $kind, $dedupe, $title) use (&$sent) { $sent[] = [$u['id'], $title]; return null; };
foreach (['L3' => ['s1', 'parsa'], 'L4' => ['mgr', 'مدیر']] as $id => [$a, $n]) vardast_alert_new_lead(['id' => $id, 'assignedTo' => $a, 'assignedToName' => $n, 'name' => 'n'], 'سلام');
$out['sent'] = $sent;
echo json_encode($out, JSON_UNESCAPED_UNICODE);
