<?php
/* PHP side of tests/case-stage4.test.js: stage 4 money (dead end import, ledger-off cancel, cancelled-with-held refund, auto ledger, finish). php case-stage4-check.php <site> */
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
// 1: ledger started without import: blocked, then the import (same call as the button) unblocks it
$mk('L1', [$pp('p1', 10000000)]);
$c1 = $caseFor('L1', true);
$out['unimportedBlocked'] = $cancel($c1) !== 'deleted';
$out['unimportedText'] = mb_strpos($cancel($c1), 'واردکردن پرداخت‌های لید') !== false;
$pv = case_ledger_start($c1, ['preview' => true]);
$out['previewOffer'] = count($pv['offer']); $out['previewOn'] = $pv['ledgerOn'];
case_ledger_start($c1, ['sources' => array_column($pv['offer'], 'source')]);
$out['importedPending'] = count(array_filter(case_ledger_rows($c1), function ($q) { return $q['status'] === 'pending'; }));
$out['pendingStillBlocks'] = $cancel($c1) !== 'deleted';
foreach (case_ledger_rows($c1) as $q) case_ledger_decide($c1, $q['id'], ['action' => 'confirm']);
$out['afterImportHeld'] = case_held_deposit(case_load($c1));
// a payment confirmed AFTER the ledger started is offered again
$l = lead_load('L1'); $l['payments'][] = $pp('p2', 2000000); lead_update($l, (int) $l['version']);
$out['laterOffer'] = count(case_ledger_start($c1, ['preview' => true])['offer']);
// 2: ledger off, pending refund blocks the cancel
$mk('L2', [$pp('a', 10000000), $pp('r', 4000000, 'pending', 'refund')]);
$c2 = $caseFor('L2', false);
$out['offPendingBlocked'] = $cancel($c2) !== 'deleted';
// 3: a case cancelled before 0756 (lead never closed lost) with 10M still held: refund → lead lost, no income
$mk('L3', [$pp('a', 10000000)], 'handed');
$c3 = $caseFor('L3', false);
$rec = case_load($c3); $rec['deletedAt'] = $now; $rec['deleteReason'] = 'منصرف شد'; $rec['deleteNote'] = ''; $pdo->prepare('UPDATE radyab_cases SET rec = ?, version = 2, deleted = ? WHERE id = ?')->execute([jenc($rec), $now, $c3]);
$d = array_values(array_filter(cases_list(true), function ($x) use ($c3) { return $x['id'] === $c3; }))[0] ?? [];
$out['deletedHeld'] = $d['heldDeposit'] ?? -1;
lead_pay_add('L3', ['kind' => 'refund', 'amount' => 10000000, 'method' => 'card']);
$out['leadBeforeConfirm'] = lead_load('L3')['stage'];
$ref = null; foreach (lead_load('L3')['payments'] as $p) if ($p['kind'] === 'refund') $ref = $p['id'];
lead_pay_decide('L3', $ref, 'confirm');
$l3 = lead_load('L3'); $out['leadAfterRefund'] = $l3['stage']; $out['leadLostReason'] = $l3['lostReason'] ?? '';
$out['deletedHeldAfter'] = case_held_deposit(case_load($c3));
// 4+6: the full path with the automatic ledger
try { pay_settings_save(['autoLedger' => true]); } catch (Throwable $e) { $out['setErr'] = $e->getMessage(); }
$out['setting'] = pay_settings()['autoLedger'];
$mk('L4', [$pp('x1', 10000000, 'pending')], 'new');
lead_pay_decide('L4', 'x1', 'confirm');
$c = case_by_lead('L4'); $cid = $c['id'] ?? '';
$out['autoCase'] = $cid !== '' && !empty($c['ledgerOn']);
$rows = case_ledger_rows($cid);
$out['autoRows'] = count($rows); $out['autoRowStatus'] = $rows[0]['status'] ?? ''; $out['autoRowSource'] = $rows[0]['source'] ?? ''; $out['autoRowBy'] = $rows[0]['confirmedBy'] ?? '';
$out['heldStart'] = case_ledger_summary($rows)['heldService'];
// walking the ad
$tok = 'tok123456';
foreach (['visited', 'proposed', 'approved', 'inspection_booked'] as $s) case_ad_set($cid, ['token' => $tok, 'step' => $s]);
$out['finishEarly'] = (function () use ($cid) { try { case_finish($cid); return 'ok'; } catch (CrmError $e) { return $e->getMessage(); } })();
case_ad_set($cid, ['token' => $tok, 'step' => 'inspection_done', 'result' => 'pass']);
case_ad_set($cid, ['token' => $tok, 'step' => 'deposit_paid']);
case_ad_set($cid, ['token' => $tok, 'step' => 'bought', 'price' => 600000000]);
$rows = case_ledger_rows($cid); $com = null; foreach ($rows as $q) if ($q['kind'] === 'commission_in') $com = $q;
$out['commissionPending'] = $com ? $com['status'] : 'none'; $out['commission'] = $com ? $com['amount'] : 0;
$out['finishPending'] = (function () use ($cid) { try { case_finish($cid); return 'ok'; } catch (CrmError $e) { return $e->getMessage(); } })();
case_ledger_decide($cid, $com['id'], ['action' => 'confirm']);
$out['finishHeld'] = (function () use ($cid) { try { case_finish($cid); return 'ok'; } catch (CrmError $e) { return $e->getMessage(); } })();
case_service_kept($cid, ['reason' => 'سایر', 'note' => 'تست', 'amount' => 10000000]);
$out['heldEnd'] = case_held_deposit(case_load($cid));
$sum = case_ledger_summary(case_ledger_rows($cid)); $out['incomeEnd'] = $sum['income'];
$r = case_finish($cid); $out['stageEnd'] = $r['stage'];
$data = fin_data(); $rep = fin_report_data($data, $month);
$out['reportIncome'] = $rep['summary']['income'];
$out['reportExperts'] = $rep['summary']['expertShares'];
$out['reportLeadCounted'] = 0; foreach ($rep['deals'] ?? [] as $dl) { if (($dl['leadId'] ?? '') === 'L4') $out['reportLeadCounted']++; }
echo json_encode($out);
