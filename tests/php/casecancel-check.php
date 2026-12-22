<?php
/* PHP side of tests/casecancel.test.js: cancelling a case that holds a deposit. php casecancel-check.php <site folder> <role> */
define('RADYAB', true);
[, $site, $role] = $argv;
require $site . '/lib/boot.php';
radyab_config();
foreach (['crm', 'notify', 'store', 'perm', 'activity', 'errors', 'contacts', 'leads', 'leadpay', 'leadvisit', 'finance', 'push', 'alerts', 'users', 'cases', 'casework', 'casemoney', 'jalali'] as $f) if (is_file($site . "/lib/$f.php")) require_once $site . "/lib/$f.php";
$pdo = db();
radyab_schema($pdo, RADYAB_DB_DRIVER);
kv_set('auth', ['user' => 'boss', 'hash' => password_hash('x-test-pass-1', PASSWORD_DEFAULT)]);
perm_tables();
$pdo->prepare('INSERT INTO radyab_users (id, username, name, phone, hash, role, active, must_change, created) VALUES (?, ?, ?, ?, ?, ?, 1, 0, 1)')->execute(['u1', 'u1', 'کاربر', '', 'x', $role]);
$_SESSION = ['radyab_user' => 'u1', 'radyab_uid' => 'u1'];
cases_table();
case_ledger_table();
$now = now_ms();
$cid = 'C' . rand_id(7);
$pdo->prepare('INSERT INTO radyab_cases (id, lead_id, rec, version, created, deleted) VALUES (?, ?, ?, 1, ?, 0)')->execute([$cid, '', jenc(['id' => $cid, 'leadId' => '', 'name' => 'مشتری', 'phone' => '', 'stage' => 'active', 'ledgerOn' => true, 'notes' => [], 'createdAt' => $now]), $now]);
case_ledger_insert($cid, ['kind' => 'service_deposit_in', 'amount' => 5000000, 'date' => '1405/10/01', 'status' => 'confirmed', 'confirmedBy' => 'x', 'confirmedAt' => $now]);
$try = function (array $b) use ($cid) { try { $r = case_delete($cid, $b); return !empty($r['deletedAt']) ? 'deleted' : 'open'; } catch (CrmError $e) { return 'blocked'; } };
$out = [];
$out['held'] = case_held_deposit(case_load($cid));
$out['noChoice'] = $try(['reason' => CASE_DELETE_REASONS[0]]);
$out['oldHeldChoice'] = $try(['reason' => CASE_DELETE_REASONS[0], 'deposit' => 'held']);
$out['incomeBefore'] = case_ledger_summary(case_ledger_rows($cid))['income'];
$out['wrongAmount'] = $try(['reason' => CASE_DELETE_REASONS[0], 'deposit' => 'income', 'confirmAmount' => 1]);
$out['stillOpen'] = empty(case_load($cid)['deletedAt']);
$out['incomeAfterBlocked'] = case_ledger_summary(case_ledger_rows($cid))['income'];
$out['explicit'] = $try(['reason' => CASE_DELETE_REASONS[0], 'deposit' => 'income', 'confirmAmount' => 5000000]);
$out['incomeAfter'] = case_ledger_summary(case_ledger_rows($cid))['income'];
$out['sum'] = case_ledger_summary(case_ledger_rows($cid)); // stage 3 (A1): a cancelled ledger case stays a ledger case; refunded = 0 income, kept = once; unsettled money blocks the cancel
$newCase = function (string $leadId = '') use ($pdo, $now) {
    $id = 'C' . rand_id(7);
    if ($leadId === '') $leadId = 'X' . $id;
    $pdo->prepare('INSERT INTO radyab_cases (id, lead_id, rec, version, created, deleted) VALUES (?, ?, ?, 1, ?, 0)')->execute([$id, $leadId, jenc(['id' => $id, 'leadId' => $leadId, 'name' => 'مشتری', 'phone' => '', 'stage' => 'active', 'ledgerOn' => true, 'notes' => [], 'createdAt' => $now]), $now]);
    return $id;
};
$row = function ($id, $kind, $amount, $status = 'confirmed') use ($now) { case_ledger_insert($id, ['kind' => $kind, 'amount' => $amount, 'date' => '1405/10/01', 'status' => $status, 'confirmedBy' => 'x', 'confirmedAt' => $now]); };
$inOn = function ($id) { foreach (case_ledger_on_cases() as $c) if ($c['id'] === $id) return true; return false; };
$cancel = function ($id) { try { case_delete($id, ['reason' => CASE_DELETE_REASONS[0]]); return 'deleted'; } catch (CrmError $e) { return 'blocked'; } };
$r = $newCase(''); $row($r, 'service_deposit_in', 10000000); $row($r, 'refund_out', 10000000);
$out['refundCancel'] = $cancel($r); $out['refundIncome'] = case_ledger_summary(case_ledger_rows($r))['income']; $out['refundStillLedger'] = $inOn($r);
$k = $newCase(''); $row($k, 'service_deposit_in', 10000000);
try { case_service_kept($k, ['reason' => 'سایر', 'note' => 'x']); } catch (Throwable $e) { $out['keptErr'] = $e->getMessage(); }
$out['keptCancel'] = $cancel($k); $out['keptIncome'] = case_ledger_summary(case_ledger_rows($k))['income']; $out['keptStillLedger'] = $inOn($k);
$p = $newCase(''); $row($p, 'service_deposit_in', 1000, 'pending');
$out['pendingCancel'] = $cancel($p);
lead_insert(['id' => 'L1', 'type' => 'buyer', 'name' => 'x', 'phone' => '09120000001', 'stage' => 'active', 'createdAt' => $now, 'payments' => [['id' => 'p1', 'kind' => 'prepay', 'amount' => 10000000, 'status' => 'confirmed', 'date' => '1405/10/01', 'method' => 'card']]]);
$n = $newCase('L1');
$out['notImportedCancel'] = $cancel($n);
// stage 3 (B2): «lost» needs a listed reason on the host
$lead = lead_load('L1');
$g = function (array $set) use ($lead) { try { lead_guard_patch($lead, ['set' => $set, 'unset' => [], 'notes' => []]); return 'ok'; } catch (CrmError $e) { return 'blocked'; } };
$out['lostNoReason'] = $g(['stage' => 'lost']);
$out['lostBadReason'] = $g(['stage' => 'lost', 'lostReason' => 'هرچی']);
$out['lostOtherNoNote'] = $g(['stage' => 'lost', 'lostReason' => 'سایر']);
$out['lostOk'] = $g(['stage' => 'lost', 'lostReason' => 'بودجه جور نیست']);
$out['lostOtherOk'] = $g(['stage' => 'lost', 'lostReason' => 'سایر', 'lostNote' => 'x']);
echo json_encode($out);
