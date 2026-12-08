<?php
/* PHP side of tests/userdelete.test.js: user_delete() (host/lib/users.php). php userdelete-check.php <site folder> */
define('RADYAB', true);
[, $site] = $argv;
require $site . '/lib/boot.php';
radyab_config();
foreach (['crm', 'notify', 'store', 'perm', 'activity', 'leads', 'leadpay', 'leadvisit', 'finance', 'alerts', 'push', 'otp', 'users'] as $f) if (is_file($site . "/lib/$f.php")) require_once $site . "/lib/$f.php";
$pdo = db();
radyab_schema($pdo, RADYAB_DB_DRIVER);
kv_set('auth', ['user' => 'boss', 'hash' => password_hash('x-test-pass-1', PASSWORD_DEFAULT)]);
perm_tables();
$out = [];
$mk = function ($id, $name, $role, $active = 1) use ($pdo) {
    $pdo->prepare('INSERT INTO radyab_users (id, username, name, phone, hash, role, active, must_change, created) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 1)')->execute([$id, $id, $name, '', 'x', $role, $active]);
};
$mk('ua', 'علی', 'expert'); $mk('ub', 'بهنام', 'expert'); $mk('uc', 'سارا', 'expert', 0);
$boss = users_all()[0]; // the owner made from the old login
$now = now_ms();
foreach ([['L1', 'ua', 'active'], ['L2', 'ua', 'deal'], ['L3', 'ub', 'new']] as [$id, $o, $st]) {
    lead_insert(['id' => $id, 'createdAt' => $now, 'stage' => $st, 'type' => 'buyer', 'name' => $id, 'phone' => '0912' . rand(1000000, 9999999), 'notes' => [['id' => 'n1', 'kind' => 'note', 'text' => 'یادداشت', 'by' => 'علی', 'at' => $now]], 'assignedTo' => $o, 'assignedToName' => $o === 'ua' ? 'علی' : 'بهنام']);
}
visits_table();
$pdo->prepare('INSERT INTO radyab_visits (id, lead_id, at, status, rec) VALUES (?, ?, ?, ?, ?)')->execute(['V1', 'L1', $now, 'planned', jenc(['id' => 'V1', 'leadId' => 'L1', 'at' => $now, 'status' => 'planned', 'expertId' => 'ua', 'createdBy' => 'علی'])]);
fin_ledger_table();
$pdo->prepare('INSERT INTO radyab_ledger (id, month, rec) VALUES (?, ?, ?)')->execute(['F1', '1405-01', jenc(['id' => 'F1', 'type' => 'expert_payout', 'userId' => 'ua', 'amount' => 5, 'date' => '1405/01/01', 'by' => 'علی'])]);
act_log('lead_add', 'x', '', null, null, null, ['id' => 'ua', 'name' => 'علی']);
$err = function ($f) { try { $f(); return 'no error'; } catch (CrmError $e) { return 'refused'; } };
// guards
$out['self'] = $err(function () { user_delete('ua', 'ub', 'ua'); });
$out['sameTarget'] = $err(function () { user_delete('ua', 'ua', 'boss'); });
$out['inactiveTarget'] = $err(function () { user_delete('ua', 'uc', 'boss'); });
$out['missingTarget'] = $err(function () { user_delete('ua', 'nope', 'boss'); });
$out['emptyTarget'] = $err(function () { user_delete('ua', '', 'boss'); });
$out['lastOwner'] = $err(function () use ($boss) { user_delete($boss['id'], 'ub', 'ua'); });
$out['stillThere'] = user_by_id('ua') !== null && user_by_id($boss['id']) !== null && lead_load('L1')['assignedTo'] === 'ua';
// success with transfer
$r = user_delete('ua', 'ub', 'boss');
$out['moved'] = $r['moved'];
$out['gone'] = user_by_id('ua') === null;
$out['L1'] = [lead_load('L1')['assignedTo'], lead_load('L1')['assignedToName']];
$out['L2closed'] = lead_load('L2')['assignedTo'];
$out['L3'] = lead_load('L3')['assignedTo'];
$out['visit'] = jdec($pdo->query("SELECT rec FROM radyab_visits WHERE id = 'V1'")->fetchColumn())['expertId'];
$out['ledger'] = jdec($pdo->query("SELECT rec FROM radyab_ledger WHERE id = 'F1'")->fetchColumn())['userId'];
// history keeps the name
$notes = lead_load('L1')['notes'];
$out['noteBy'] = $notes[0]['by'];
$out['transferNote'] = strpos(json_encode($notes, JSON_UNESCAPED_UNICODE), 'علی') !== false;
$out['visitBy'] = jdec($pdo->query("SELECT rec FROM radyab_visits WHERE id = 'V1'")->fetchColumn())['createdBy'];
$out['logActor'] = $pdo->query("SELECT actor_name FROM radyab_log WHERE actor_id = 'ua' LIMIT 1")->fetchColumn();
$out['deletedName'] = [user_deleted_name('ua'), user_deleted_name('zzz'), lead_user_name('ua')];
$out['deleteLogged'] = (int) $pdo->query("SELECT COUNT(*) FROM radyab_log WHERE action = 'user_delete'")->fetchColumn();
echo json_encode($out, JSON_UNESCAPED_UNICODE);
