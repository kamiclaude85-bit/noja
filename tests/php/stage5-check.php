<?php
/* PHP side of tests/stage5.test.js: undo of a ledger case, manual handoff with the automatic ledger, cancel «kept as income». php stage5-check.php <site> */
define('RADYAB', true);
[, $site] = $argv;
require $site . '/lib/boot.php';
radyab_config();
foreach (['crm', 'notify', 'store', 'perm', 'activity', 'errors', 'contacts', 'leads', 'leadpay', 'leadvisit', 'finance', 'push', 'alerts', 'users', 'cases', 'casework', 'casemoney', 'jalali'] as $f) if (is_file($site . "/lib/$f.php")) require_once $site . "/lib/$f.php";
$pdo = db();
radyab_schema($pdo, RADYAB_DB_DRIVER);
kv_set('auth', ['user' => 'boss', 'hash' => password_hash('x-test-pass-1', PASSWORD_DEFAULT)]);
perm_tables();
$pdo->prepare('INSERT INTO radyab_users (id, username, name, phone, hash, role, active, must_change, created) VALUES (?, ?, ?, ?, ?, ?, 1, 0, 1)')->execute(['u1', 'u1', 'مالک', '', 'x', 'owner']);
$_SESSION = ['radyab_user' => 'u1', 'radyab_uid' => 'u1'];
cases_table(); case_ledger_table(); case_ads_table();
$now = now_ms(); $today = jalali_date($now); $month = fin_month($today);
$out = [];
$mk = function (string $id, array $pay, string $stage = 'active') use ($now) {
    lead_insert(['id' => $id, 'type' => 'buyer', 'name' => 'مشتری ' . $id, 'phone' => '0912000' . substr(preg_replace('/\D/', '', $id) . '0000', 0, 4), 'stage' => $stage, 'createdAt' => $now, 'payments' => $pay]);
};
$pp = function (string $pid, int $amt, string $st = 'confirmed', string $kind = 'prepay') use ($now, $today) { return ['id' => $pid, 'kind' => $kind, 'amount' => $amt, 'status' => $st, 'date' => $today, 'method' => 'card', 'at' => $now, 'confirmedBy' => 'مدیر', 'confirmedAt' => $now]; };
$caseFor = function (string $leadId, bool $ledger) use ($pdo, $now) {
    $id = 'C' . rand_id(7);
    $pdo->prepare('INSERT INTO radyab_cases (id, lead_id, rec, version, created, deleted) VALUES (?, ?, ?, 1, ?, 0)')->execute([$id, $leadId, jenc(['id' => $id, 'leadId' => $leadId, 'name' => 'مشتری', 'phone' => '', 'stage' => 'active', 'want' => new stdClass(), 'notes' => [], 'createdAt' => $now, 'ledgerOn' => $ledger]), $now]);
    return $id;
};
$cancel = function ($id, array $extra = []) { try { case_delete($id, ['reason' => CASE_DELETE_REASONS[0]] + $extra); return 'deleted'; } catch (CrmError $e) { return $e->getMessage(); } };
pay_settings_save(['autoLedger' => true]);
// A2: the manual button turns the automatic ledger on and imports the confirmed prepay
$mk('L1', [$pp('p1', 10000000)]);
$r = case_handoff('L1'); $c1 = $r['case']['id'];
$out['manualLedger'] = !empty(case_load($c1)['ledgerOn']);
$out['manualRows'] = count(case_ledger_rows($c1));
$out['manualHeld'] = case_held_deposit(case_load($c1));
// A1: undo gives the money back to the lead; the case holds nothing and is out of the ledger reports
case_undo($c1);
$u = case_load($c1);
$out['undoLedger'] = !empty($u['ledgerOn']);
$out['undoHeld'] = case_held_deposit($u);
$out['undoRowsLive'] = count(array_filter(case_ledger_rows($c1), function ($q) { return $q['status'] !== 'rejected'; }));
$out['undoInReports'] = in_array($c1, array_column(case_ledger_on_cases(), 'id'), true);
lead_pay_add('L1', ['kind' => 'refund', 'amount' => 10000000, 'method' => 'card']);
$ref = null; foreach (lead_load('L1')['payments'] as $p) if ($p['kind'] === 'refund') $ref = $p['id'];
lead_pay_decide('L1', $ref, 'confirm');
$out['undoLeadNotLost'] = lead_load('L1')['stage'] !== 'lost';
// handed again after an undo: the same case comes back, its ledger on again with the payment once
$mk('L2', [$pp('p2', 5000000)]);
$c2 = case_handoff('L2')['case']['id']; case_undo($c2);
$again = case_handoff('L2')['case'];
$out['reopenSame'] = $again['id'] === $c2 && empty(case_load($c2)['deletedAt']);
$out['reopenHeld'] = case_held_deposit(case_load($c2));
// money recorded only in the case blocks the undo
$mk('L3', [$pp('p3', 5000000)]);
$c3 = case_handoff('L3')['case']['id'];
case_ledger_add($c3, ['kind' => 'service_deposit_in', 'amount' => 1000000]);
try { case_undo($c3); $out['ownRowsBlock'] = false; } catch (CrmError $e) { $out['ownRowsBlock'] = true; }
$out['ownRowsKept'] = !empty(case_load($c3)['ledgerOn']) && empty(case_load($c3)['deletedAt']);
// A3: ledger off, cancel with «not refundable, income»: nothing is held any more
pay_settings_save(['autoLedger' => false]);
$mk('L4', [$pp('p4', 7000000)]);
$c4 = case_handoff('L4')['case']['id'];
$d = case_delete($c4, ['reason' => CASE_DELETE_REASONS[0], 'deposit' => 'income', 'confirmAmount' => 7000000]);
$out['keptHeld'] = $d['heldDeposit'];
$old = case_load($c4); unset($old['depositKept']);
$out['keptHeldOld'] = case_held_deposit($old);
// two cases of two experts, checked by stage5-expert-check.php (a new process: perm_user is read once per request)
foreach (['e1', 'e2'] as $e) $pdo->prepare('INSERT INTO radyab_users (id, username, name, phone, hash, role, active, must_change, created) VALUES (?, ?, ?, ?, ?, ?, 1, 0, 1)')->execute([$e, $e, 'کارشناس ' . $e, '', 'x', 'sales']);
$case = function (string $leadId, string $uid) { $l = lead_load($leadId); $l['assignedTo'] = $uid; lead_update($l, (int) $l['version']); return case_handoff($leadId)['case']['id']; };
$mk('L8', [$pp('p8', 1000000)]); $out['mine'] = $case('L8', 'e1');
$mk('L9', [$pp('p9', 1000000)]); $out['other'] = $case('L9', 'e2');
echo json_encode($out);
