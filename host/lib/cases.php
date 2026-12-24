<?php
/**
 * «پرونده‌های فعال» (stage 2): a buyer who paid becomes a case of its own, and the lead is closed («تحویل پرونده»).
 *
 *   radyab_cases { id C+14 hex, lead_id UNIQUE, rec JSON, version, created, deleted (ms, 0 = alive) }
 *   rec { id, leadId, name, phone (key), source, stage active|visit|inspect|sale|transfer|settled, notes[], createdAt, createdBy,
 *         deletedAt, deletedBy, deleteReason, deleteNote }
 *
 * Only the name, the contact and the source are copied from the lead. The money stays on the lead (payments): a case only reads
 * it («دریافتی» = confirmed prepay and fee − confirmed refunds; «طلب نامشخص» = the lead has no final price). Nothing is deleted
 * for good: a case is hidden with a reason and a trace.
 * The handoff is one act (case_handoff): the case is made and the lead closed together, once; again ⇒ the same case.
 */
declare(strict_types=1);

if (!defined('RADYAB')) { http_response_code(403); exit('Forbidden'); }

const CASE_STAGES = ['active' => 'فعال', 'visit' => 'بازدید', 'inspect' => 'کارشناسی', 'sale' => 'مبایعه‌نامه', 'transfer' => 'انتقال سند و تحویل', 'settled' => 'تسویه شد'];
const CASE_DELETE_REASONS = ['درخواست مشتری', 'منصرف شد', 'ثبت اشتباه', 'پرونده تکراری', 'سایر'];

function cases_table(): void {
    static $done = false;
    if ($done) return;
    $sqlite = RADYAB_DB_DRIVER === 'sqlite';
    $text = $sqlite ? 'TEXT' : 'LONGTEXT';
    $engine = $sqlite ? '' : ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';
    db()->exec("CREATE TABLE IF NOT EXISTS radyab_cases (id VARCHAR(32) PRIMARY KEY, lead_id VARCHAR(32) NOT NULL UNIQUE, rec $text NOT NULL, version INT NOT NULL DEFAULT 1, created BIGINT NOT NULL DEFAULT 0, deleted BIGINT NOT NULL DEFAULT 0)$engine");
    $done = true;
}

function case_load(string $id): ?array {
    cases_table();
    $st = db()->prepare('SELECT rec, version, deleted FROM radyab_cases WHERE id = ?');
    $st->execute([$id]);
    return case_row($st->fetch());
}

function case_by_lead(string $leadId): ?array {
    cases_table();
    $st = db()->prepare('SELECT rec, version, deleted FROM radyab_cases WHERE lead_id = ?');
    $st->execute([$leadId]);
    return case_row($st->fetch());
}

function case_row($r): ?array {
    if (!$r) return null;
    $rec = jdec($r['rec']);
    if (!is_array($rec)) return null;
    $rec['version'] = (int) $r['version'];
    return $rec;
}

/** Save with the version the caller read: null when somebody saved first (the caller answers 409). */
function case_update(array $rec, int $expect): ?array {
    $rec['version'] = $expect + 1;
    $rec['updatedAt'] = now_ms();
    $store = $rec;
    unset($store['version']);
    $st = db()->prepare('UPDATE radyab_cases SET rec = ?, version = ?, deleted = ? WHERE id = ? AND version = ?');
    $st->execute([jenc($store), $expect + 1, (int) ($rec['deletedAt'] ?? 0), $rec['id'], $expect]);
    return $st->rowCount() === 1 ? $rec : null;
}

/** What a lead's payments say, read only: received = confirmed prepay and fee minus confirmed refunds; unknown = no final price. */
function case_money(?array $lead): array {
    $in = 0; $out = 0; $n = 0;
    foreach ((is_array($lead['payments'] ?? null) ? $lead['payments'] : []) as $p) {
        if (!is_array($p) || ($p['status'] ?? '') !== 'confirmed') continue;
        $a = (int) ($p['amount'] ?? 0);
        if (in_array($p['kind'] ?? '', ['prepay', 'fee'], true)) { $in += $a; $n++; }
        elseif (($p['kind'] ?? '') === 'refund') $out += $a;
    }
    return ['received' => max(0, $in - $out), 'payments' => $n, 'unknown' => !$lead || (int) ($lead['finalPrice'] ?? 0) <= 0];
}

function case_for_api(array $rec): array {
    $sc = lead_scope();
    if ($sc && !$sc['phone'] && !empty($rec['phone'])) { $rec['phone'] = lead_mask_phone((string) $rec['phone']); $rec['phoneMasked'] = true; }
    $ld = lead_load((string) ($rec['leadId'] ?? ''));
    $rec['money'] = case_money($ld);
    if (!empty($rec['ledgerOn'])) { $rec['money']['source'] = 'ledger'; $rec['ledger'] = case_ledger_summary(case_ledger_rows((string) $rec['id'])); } else { $rec['money']['source'] = 'lead'; }
    if (!empty($rec['deletedAt'])) {
        $rec['heldDeposit'] = case_held_deposit($rec);
        $rec['refundPending'] = false;
        foreach ((is_array($ld['payments'] ?? null) ? $ld['payments'] : []) as $p) if (is_array($p) && ($p['kind'] ?? '') === 'refund' && ($p['status'] ?? '') === 'pending') $rec['refundPending'] = true;
    }
    $rec['lead'] = $ld ? ['stage' => (string) ($ld['stage'] ?? ''), 'inCase' => !empty($ld['inCase']), 'fin' => !empty($ld['inCaseFin']), 'handedAt' => (int) ($ld['handedAt'] ?? 0)] : null;
    return $rec;
}

/** A lead that reached the deal (or has finance rows) keeps its money on the lead: it is not handed over. */
function case_handoff_block(array $lead): string {
    if (in_array($lead['stage'] ?? 'new', FIN_DEAL_STAGES, true) || (int) ($lead['finalPrice'] ?? 0) > 0 || (int) ($lead['reducedAmount'] ?? 0) > 0
        || !empty($lead['directCosts']) || !empty($lead['expertSplit']) || !empty($lead['saleAt']) || !empty($lead['manualSettledAt'])) {
        return 'این لید به مرحلهٔ معامله رسیده؛ مالی‌اش روی لید می‌ماند.';
    }
    return '';
}

/** Close the lead as «handed» (no sms, no alert, no activation) and tie it to its case. */
function case_close_lead(array &$lead, string $caseId, int $now): void {
    if (($lead['stage'] ?? '') !== 'handed') $lead['prevStage'] = $lead['stage'] ?? 'new';
    $lead['stage'] = 'handed';
    $lead['caseId'] = $caseId;
    $lead['handedAt'] = $lead['handedAt'] ?? $now;
    unset($lead['nextCall'], $lead['callRetryAt'], $lead['nextWhy'], $lead['nextLabel']);
    if (!isset($lead['handedNoted'])) { lead_note_add($lead, 'تحویل پرونده شد (پرداخت شد).', $now); $lead['handedNoted'] = true; }
}

/**
 * The «پرداخت شد» button. One act: the case is made and the lead closed together (one transaction). Again: the same case
 * comes back (and the lead is closed if an earlier try stopped half way). Returns ['case' => rec, 'lead' => rec, 'created' => bool].
 */
function case_handoff(string $leadId): array {
    cases_table();
    leads_table();
    case_ledger_table(); // DDL must not run inside the transaction below
    $now = now_ms();
    for ($try = 0; $try < 5; $try++) {
        $lead = lead_load($leadId);
        if (!$lead || !lead_can_see($lead)) throw new CrmError('این لید پیدا نشد (شاید حذف شده).');
        $existing = case_by_lead($leadId);
        // a case an undo had soft-closed comes back, through the same checks as a new one
        $reopen = $existing && !empty($existing['deletedAt']) && ($existing['deleteReason'] ?? '') === CASE_UNDO_REASON;
        if ($existing && !$reopen) {
            // already made: only finish closing the lead, if that is what is left
            if (empty($lead['inCase']) && (($lead['stage'] ?? '') !== 'handed' || ($lead['caseId'] ?? '') !== $existing['id'])) {
                $v = (int) $lead['version'];
                case_close_lead($lead, $existing['id'], $now);
                if (!lead_update($lead, $v)) continue;
                $lead = lead_load($leadId) ?? $lead;
            }
            return ['case' => $existing, 'lead' => $lead, 'created' => false];
        }
        if (in_array($lead['type'] ?? 'buyer', ['seller', 'partner'], true)) throw new CrmError('فقط لید خریدار به پرونده تحویل می‌شود.');
        if (in_array($lead['stage'] ?? 'new', LEAD_CLOSED_STAGES, true)) throw new CrmError('این لید بسته است.');
        if (!lead_is_paid($lead)) throw new CrmError('پیش‌پرداخت تأییدشده یا قرارداد حضوری امضاشده ثبت نشده است.');
        if (($msg = case_handoff_block($lead)) !== '') throw new CrmError($msg);
        $u = perm_user();
        $key = lead_phone_key($lead['phone'] ?? '');
        $case = [
            'id' => 'C' . rand_id(7), 'leadId' => $leadId, 'name' => (string) ($lead['name'] ?? ''),
            'phone' => $key !== '' ? $key : (string) ($lead['phone'] ?? ''), 'source' => (string) ($lead['source'] ?? ''),
            'stage' => 'active', 'want' => case_want_clean($lead['want'] ?? []), 'notes' => [], 'createdAt' => $now, 'createdBy' => $u ? (string) $u['name'] : '',
        ];
        if ($reopen) {
            $case = $existing;
            foreach (['deletedAt', 'deletedBy', 'deleteReason', 'deleteNote'] as $k) unset($case[$k]);
            $case['notes'][] = ['id' => 'n' . $now . rand_id(2), 't' => $now, 'text' => 'پرونده دوباره باز شد.', 'by' => lead_actor_name()];
        }
        $ledger = case_ledger_auto($case, $lead, $now);
        $pdo = db();
        $pdo->beginTransaction();
        try {
            if ($reopen) {
                $case = case_update($case, (int) $case['version']);
                if (!$case) { $pdo->rollBack(); continue; }
            } else {
                $pdo->prepare('INSERT INTO radyab_cases (id, lead_id, rec, version, created, deleted) VALUES (?, ?, ?, 1, ?, 0)')->execute([$case['id'], $leadId, jenc($case), $now]);
                $case['version'] = 1;
            }
            if ($ledger) case_ledger_import_confirmed((string) $case['id'], $lead);
            $v = (int) $lead['version'];
            case_close_lead($lead, $case['id'], $now);
            if (!lead_update($lead, $v)) { $pdo->rollBack(); continue; } // somebody changed the lead: read it again
            $pdo->commit();
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) $pdo->rollBack();
            if (!$reopen && case_by_lead($leadId)) continue; // a second click got there first: the next round returns its case
            throw $e;
        }
        act_log('case_handoff', (string) (($case['name'] ?: 'لید')), 'پرونده ' . $case['id']);
        return ['case' => $case, 'lead' => lead_load($leadId) ?? $lead, 'created' => true];
    }
    throw new CrmError('این لید هم‌زمان در حال تغییر است؛ چند لحظه بعد دوباره امتحان کن.');
}

/** True when a case has a confirmed ledger row (then its test flag is frozen). */
function case_has_confirmed_rows(string $caseId): bool {
    foreach (case_ledger_rows($caseId) as $q) if (($q['status'] ?? '') === 'confirmed') return true;
    return false;
}

/**
 * «پروندهٔ آزمایشی» (owner only): a case with its own hidden test lead. It uses the ledger like any case but is left out of every
 * report, total, share, dashboard count, alert and SMS (see leads_all(), case_ledger_on_cases(), cases_open()).
 */
function case_test_create(array $b): array {
    if (!perm_is_owner()) json_out(403, ['error' => 'فقط مالک پروندهٔ آزمایشی می‌سازد.']);
    cases_table();
    $now = now_ms();
    $name = mb_substr(trim(preg_replace('/[\x00-\x08\x0b\x0c\x0e-\x1f]/u', '', (string) ($b['name'] ?? '')) ?? ''), 0, 120);
    if ($name === '') $name = 'پروندهٔ آزمایشی';
    $u = perm_user();
    $lead = lead_insert(['id' => lead_new_id(), 'createdAt' => $now, 'stage' => 'handed', 'type' => 'buyer', 'notes' => [], 'name' => $name, 'phone' => '', 'source' => 'آزمایشی', 'isTest' => true, 'handedAt' => $now]);
    $case = ['id' => 'C' . rand_id(7), 'leadId' => $lead['id'], 'name' => $name, 'phone' => '', 'source' => 'آزمایشی', 'stage' => 'active', 'want' => [], 'notes' => [], 'createdAt' => $now, 'createdBy' => $u ? (string) $u['name'] : '', 'isTest' => true];
    db()->prepare('INSERT INTO radyab_cases (id, lead_id, rec, version, created, deleted) VALUES (?, ?, ?, 1, ?, 0)')->execute([$case['id'], $lead['id'], jenc($case), $now]);
    $lead['caseId'] = $case['id'];
    $l2 = lead_load($lead['id']);
    if ($l2) { $l2['caseId'] = $case['id']; lead_update($l2, (int) $l2['version']); }
    act_log('case_test_create', $name, 'پرونده ' . $case['id']);
    $case['version'] = 1;
    return case_for_api($case);
}

/** Owner only: mark / unmark a test case; refused once the case has a confirmed ledger row (the money would change report totals). */
function case_test_set(string $id, bool $on): array {
    if (!perm_is_owner()) json_out(403, ['error' => 'فقط مالک می‌تواند پروندهٔ آزمایشی را عوض کند.']);
    $rec = case_load($id);
    if (!$rec) throw new CrmError('پرونده پیدا نشد.');
    if (!empty($rec['deletedAt'])) throw new CrmError('این پرونده حذف شده است.');
    if ((bool) !empty($rec['isTest']) === $on) return case_for_api($rec);
    if (case_has_confirmed_rows($id)) throw new CrmError('این پرونده ردیف مالی تأییدشده دارد؛ حالت آزمایشی دیگر عوض نمی‌شود.');
    if ($on) $rec['isTest'] = true; else unset($rec['isTest']);
    $saved = case_update($rec, (int) $rec['version']);
    if (!$saved) throw new CrmError('این پرونده هم‌زمان تغییر کرد؛ دوباره امتحان کن.');
    $lead = !empty($rec['leadId']) ? lead_load((string) $rec['leadId']) : null;
    if ($lead) { if ($on) $lead['isTest'] = true; else unset($lead['isTest']); lead_update($lead, (int) $lead['version']); }
    act_log('case_test_set', (string) ($saved['name'] ?: 'پرونده'), ($on ? 'آزمایشی شد' : 'از آزمایشی درآمد') . ' — پرونده ' . $id);
    return case_for_api($saved);
}

function cases_list(bool $deleted): array {
    cases_table();
    $rows = db()->query('SELECT rec, version, deleted FROM radyab_cases WHERE deleted ' . ($deleted ? '> 0' : '= 0') . ' ORDER BY created DESC, id DESC')->fetchAll();
    $out = [];
    foreach ($rows as $r) { $rec = case_row($r); if ($rec && case_visible($rec)) $out[] = case_for_api($rec); }
    return $out;
}

/** Edit a case: name, source, stage, new notes. The saved version must be the one the caller read (409 otherwise). */
function case_patch(string $id, array $b): array {
    $rec = case_load($id);
    if (!$rec) throw new CrmError('پرونده پیدا نشد.');
    if (!empty($rec['deletedAt'])) throw new CrmError('این پرونده حذف شده است.');
    if (isset($b['version']) && (int) $b['version'] !== (int) $rec['version']) json_out(409, ['error' => 'هم‌زمان کس دیگری این پرونده را تغییر داده؛ نسخهٔ تازه را ببین.', 'case' => case_for_api($rec)]);
    $set = is_array($b['set'] ?? null) ? $b['set'] : [];
    $clean = function ($v, int $n): string { return mb_substr(trim(preg_replace('/[\x00-\x08\x0b\x0c\x0e-\x1f]/u', '', (string) $v) ?? ''), 0, $n); };
    if (array_key_exists('name', $set)) $rec['name'] = $clean($set['name'], 120);
    if (array_key_exists('source', $set)) $rec['source'] = $clean($set['source'], 60);
    if (array_key_exists('want', $set)) $rec['want'] = case_want_clean($set['want']);
    if (isset($set['stage'])) {
        if (!isset(CASE_STAGES[(string) $set['stage']])) throw new CrmError('مرحلهٔ نامعتبر.');
        $rec['stage'] = (string) $set['stage'];
    }
    $by = lead_actor_name();
    foreach (array_slice((array) ($b['notes'] ?? []), 0, 5) as $n) {
        $t = $clean(is_array($n) ? ($n['text'] ?? '') : $n, 2000);
        if ($t !== '') $rec['notes'][] = ['id' => 'n' . now_ms() . rand_id(2), 't' => now_ms(), 'text' => $t, 'by' => $by];
    }
    $saved = case_update($rec, (int) $rec['version']);
    if (!$saved) json_out(409, ['error' => 'هم‌زمان کس دیگری این پرونده را تغییر داده؛ نسخهٔ تازه را ببین.', 'case' => case_for_api(case_load($id) ?? $rec)]);
    act_log('case_edit', (string) ($saved['name'] ?: 'پرونده'), 'پرونده ' . $id);
    return case_for_api($saved);
}

/** The confirmed deposit of this case that was not given back (the case ledger's held service deposit, or the lead's confirmed prepay minus refunds). */
function case_held_deposit(array $rec): int {
    if (!empty($rec['ledgerOn'])) {
        $s = case_ledger_summary(case_ledger_rows((string) $rec['id']));
        return max(0, (int) $s['heldService'] + (int) $s['heldPurchase']);
    }
    $held = (int) case_money(lead_load((string) ($rec['leadId'] ?? '')))['received'];
    if (empty($rec['deletedAt'])) return $held;
    // an undone case holds nothing (the money is the lead's again); a «kept as income» cancel holds only what arrived after it
    if (($rec['deleteReason'] ?? '') === CASE_UNDO_REASON) return 0;
    if (isset($rec['depositKept'])) return max(0, $held - (int) $rec['depositKept']);
    return mb_strpos((string) ($rec['deleteNote'] ?? ''), 'بازپرداخت نشد و درآمد ثبت شد') !== false ? 0 : $held; // cancelled before depositKept was stored
}

/** A ledger case with money not settled yet: pending rows, or confirmed lead prepayments never offered to the ledger. '' when clear. */
function case_unsettled(array $rec): string {
    // a pending payment or refund on the lead would turn into income (or a refund) of a lost lead later: settle it first, ledger or not
    $l0 = lead_load((string) ($rec['leadId'] ?? ''));
    foreach ((is_array($l0['payments'] ?? null) ? $l0['payments'] : []) as $p) if (is_array($p) && ($p['status'] ?? '') === 'pending') return 'روی لید یک پرداخت یا بازپرداخت منتظر تأیید هست؛ اول تأییدش کن یا ردش کن، بعد پرونده را لغو کن.';
    if (empty($rec['ledgerOn'])) return '';
    $rows = case_ledger_rows((string) $rec['id']);
    foreach ($rows as $q) if (($q['status'] ?? '') === 'pending') return 'در دفتر مالی ردیف منتظر تأیید هست؛ اول تأییدش کن یا ردش کن، بعد پرونده را لغو کن.';
    $lead = lead_load((string) ($rec['leadId'] ?? ''));
    $have = array_values(array_filter(array_column($rows, 'source')));
    if ($lead && case_ledger_offer(is_array($lead['payments'] ?? null) ? $lead['payments'] : [], $have)['offer']) return 'پیش‌پرداخت لید هنوز وارد دفتر پرونده نشده؛ در تب «مسیر و مالی» دکمهٔ «واردکردن پرداخت‌های لید» را بزن، بعد لغو کن.';
    return '';
}

/** After a refund of a cancelled case's deposit is final and nothing is held any more, the lead is closed as lost with the case's reason (once). */
function case_after_refund(string $leadId): void {
    try {
        $c = case_by_lead($leadId);
        if (!$c || empty($c['deletedAt']) || ($c['deleteReason'] ?? '') === CASE_UNDO_REASON) return;
        if (case_held_deposit($c) > 0) return;
        case_close_lead_lost($c, (string) ($c['deleteReason'] ?? 'سایر'), (string) ($c['deleteNote'] ?? ''));
    } catch (Throwable $e) { err_record('php', $e->getMessage(), basename($e->getFile()), $e->getLine(), ''); }
}

/**
 * «پایان پرونده»: only a ledger case with one bought ad, no pending row and nothing held. Says exactly what is missing; otherwise the case is settled.
 */
function case_finish(string $id): array {
    $rec = case_load($id);
    if (!$rec || !empty($rec['deletedAt'])) throw new CrmError('پرونده پیدا نشد.');
    if (($rec['stage'] ?? '') === 'settled') return case_for_api($rec);
    if (empty($rec['ledgerOn'])) throw new CrmError('این پرونده دفتر مالی ندارد؛ از راه لید بسته می‌شود.');
    case_ads_table();
    $bought = 0;
    foreach (case_ads_of($id) as $a) if (($a['state'] ?? '') !== 'rejected' && !empty(((array) ($a['track'] ?? []))['bought'])) $bought++;
    $miss = [];
    if ($bought !== 1) $miss[] = 'یک آگهی باید «خریده شد» ثبت شود';
    $rows = case_ledger_rows($id);
    foreach ($rows as $q) if (($q['status'] ?? '') === 'pending') { $miss[] = 'ردیف منتظر تأیید در دفتر هست'; break; }
    $held = case_held_deposit($rec);
    if ($held > 0) $miss[] = 'بیعانهٔ ' . number_format($held) . ' تومان هنوز نزد ماست (بازپرداخت یا «بدون بازپرداخت»)';
    if ($miss) throw new CrmError('هنوز نمی‌شود پایان داد: ' . implode('؛ ', $miss) . '.');
    $rec['stage'] = 'settled';
    $rec['notes'][] = ['id' => 'n' . now_ms() . rand_id(2), 't' => now_ms(), 'text' => 'پایان پرونده ثبت شد.', 'by' => lead_actor_name()];
    $saved = case_update($rec, (int) $rec['version']);
    if (!$saved) throw new CrmError('این پرونده هم‌زمان تغییر کرد؛ دوباره امتحان کن.');
    act_log('case_finish', (string) ($saved['name'] ?: 'پرونده'), 'پایان پرونده');
    return case_for_api($saved);
}

/** After a cancel the lead is closed as lost with the same reason (no sms, no alert). A lead already closed as lost stays as it is. */
function case_close_lead_lost(array $case, string $reason, string $note): void {
    try {
        $lead = lead_load((string) ($case['leadId'] ?? ''));
        if (!$lead || ($lead['stage'] ?? '') === 'lost') return;
        $now = now_ms();
        $lead['prevStage'] = $lead['stage'] ?? 'new';
        $lead['stage'] = 'lost';
        $lead['lostAt'] = $now;
        $lead['lostReason'] = $reason;
        lead_note_add($lead, 'پرونده لغو شد: ' . $reason . ($note !== '' ? ' — ' . $note : ''), $now);
        lead_update($lead, (int) ($lead['version'] ?? 1));
    } catch (Throwable $e) { err_record('php', $e->getMessage(), basename($e->getFile()), $e->getLine(), ''); }
}

/** Soft delete: the case leaves the list with a reason, a date and who did it; it shows under «حذف‌شده‌ها». */
function case_delete(string $id, array $b): array {
    $rec = case_load($id);
    if (!$rec) throw new CrmError('پرونده پیدا نشد.');
    if (!empty($rec['deletedAt'])) return case_for_api($rec);
    $reason = (string) ($b['reason'] ?? '');
    if (!in_array($reason, CASE_DELETE_REASONS, true)) throw new CrmError('دلیل حذف را از فهرست انتخاب کن.');
    $note = mb_substr(trim((string) ($b['note'] ?? '')), 0, 300);
    if ($reason === 'سایر' && $note === '') throw new CrmError('برای «سایر» یک توضیح کوتاه بنویس.');
    if (($un = case_unsettled($rec)) !== '') throw new CrmError($un);
    // a confirmed deposit nobody has refunded: cancelling needs the owner's explicit «no refund, it becomes income» decision with the amount confirmed
    $held = case_held_deposit($rec);
    $keepIncome = 0;
    if ($held > 0) {
        if (($b['deposit'] ?? '') !== 'income') throw new CrmError('بیعانهٔ ' . number_format($held) . ' تومان هنوز بازپرداخت نشده؛ اول بازپرداخت را ثبت کن یا مالک «بیعانه برنمی‌گردد و درآمد ثبت می‌شود» را تأیید کند.');
        if (!perm_is_owner()) throw new CrmError('فقط مالک می‌تواند بیعانه را بدون بازپرداخت درآمد ثبت کند.');
        if ((int) ($b['confirmAmount'] ?? 0) !== $held) throw new CrmError('مبلغ تأییدشده با بیعانهٔ نگه‌داشته‌شده (' . number_format($held) . ' تومان) نمی‌خواند.');
        if (!empty($rec['ledgerOn'])) {
            $sum = case_ledger_summary(case_ledger_rows((string) $rec['id']));
            if ((int) $sum['heldPurchase'] > 0) throw new CrmError('بیعانهٔ خرید هنوز نزد ماست؛ اول بازپرداختش را ثبت کن.');
            case_service_kept((string) $rec['id'], ['reason' => 'سایر', 'note' => 'لغو پرونده: ' . $reason, 'amount' => (int) $sum['heldService']]);
        }
        $keepIncome = $held;
        if (empty($rec['ledgerOn'])) $rec['depositKept'] = $held;
        $note = trim($note . ' بیعانهٔ ' . number_format($held) . ' تومان بازپرداخت نشد و درآمد ثبت شد.');
    }
    $rec['deletedAt'] = now_ms();
    $rec['deletedBy'] = lead_actor_name();
    $rec['deleteReason'] = $reason;
    if ($note !== '') $rec['deleteNote'] = $note;
    $saved = case_update($rec, (int) $rec['version']);
    if (!$saved) throw new CrmError('این پرونده هم‌زمان تغییر کرد؛ دوباره امتحان کن.');
    act_log('case_delete', (string) ($saved['name'] ?: 'پرونده'), $reason . ($note !== '' ? ' — ' . $note : ''));
    case_close_lead_lost($saved, $reason, $note);
    return case_for_api($saved);
}

/** «only his own leads»: a case belongs to whoever its lead belongs to. Every case read and write goes through this for such a user. */
function case_visible(array $rec): bool {
    $sc = lead_scope();
    if (!$sc || !$sc['own']) return true;
    $lead = lead_load((string) ($rec['leadId'] ?? ''));
    return $lead !== null && lead_can_see($lead);
}

/** GET /dashboard: the open cases this user may see, with what the «next step» line needs. Nothing of another expert's cases. */
function dash_home(): array {
    cases_table();
    case_ledger_table();
    case_ads_table();
    $out = [];
    foreach (db()->query('SELECT rec, version, deleted FROM radyab_cases WHERE deleted = 0 ORDER BY created DESC')->fetchAll() as $r) {
        $c = case_row($r);
        if (!$c || !empty($c['isTest']) || ($c['stage'] ?? '') === 'settled' || !case_visible($c)) continue;
        $pending = 0;
        if (!empty($c['ledgerOn'])) foreach (case_ledger_rows((string) $c['id']) as $q) if ($q['status'] === 'pending') $pending++;
        $ads = [];
        foreach (case_ads_of((string) $c['id']) as $t => $a) $ads[$t] = ['state' => $a['state'] ?? 'new', 'stageIdx' => (int) ($a['stageIdx'] ?? 0)];
        $out[] = ['id' => $c['id'], 'leadId' => (string) ($c['leadId'] ?? ''), 'name' => (string) ($c['name'] ?? ''), 'stage' => (string) ($c['stage'] ?? 'active'),
            'want' => $c['want'] ?? new stdClass(), 'ads' => (object) $ads, 'pending' => $pending];
    }
    return ['cases' => $out, 'stages' => CASE_STAGES, 'now' => now_ms()];
}

function cases_route(string $path, string $method): void {
    if (preg_match('#^/cases/(C[a-f0-9]{14})(/|$)#', $path, $own)) {
        require_user();
        cases_table();
        $rec = case_load($own[1]);
        if ($rec && !case_visible($rec)) json_out(404, ['error' => 'پرونده پیدا نشد.']);
    }
    if (strpos($path, '/cases/match') === 0 || preg_match('#^/cases/C[a-f0-9]{14}/(ads|ad|run-now|undo|money|ledger|ledger-start|service-kept|refund)(/[a-f0-9]{12})?$#', $path) || $path === '/cases/pending-leads' || $path === '/cases/handoff-bulk') { if (strpos($path, '/cases/match') !== 0) require_user(); cases_table(); if (!casework_route($path, $method)) casemoney_route($path, $method); }
    require_user();
    cases_table();
    if ($path === '/cases' && $method === 'GET') {
        json_out(200, ['cases' => cases_list(!empty($_GET['deleted'])), 'stages' => CASE_STAGES, 'reasons' => CASE_DELETE_REASONS, 'now' => now_ms()]);
    }
    if (preg_match('#^/cases/(C[a-f0-9]{14})$#', $path, $m)) {
        if ($method === 'GET') { $c = case_load($m[1]); if (!$c) json_out(404, ['error' => 'پرونده پیدا نشد.']); json_out(200, ['case' => case_for_api($c)]); }
        if ($method === 'POST') json_out(200, ['case' => case_patch($m[1], body_json(100000))]);
    }
    if (preg_match('#^/cases/(C[a-f0-9]{14})/delete$#', $path, $m) && $method === 'POST') json_out(200, ['case' => case_delete($m[1], body_json(5000))]);
    if (preg_match('#^/cases/(C[a-f0-9]{14})/finish$#', $path, $m) && $method === 'POST') json_out(200, ['case' => case_finish($m[1])]);
    if ($path === '/cases/test' && $method === 'POST') json_out(200, ['case' => case_test_create(body_json(5000))]);
    if (preg_match('#^/cases/(C[a-f0-9]{14})/test$#', $path, $m) && $method === 'POST') json_out(200, ['case' => case_test_set($m[1], !empty(body_json(2000)['isTest']))]);
    json_out(404, ['error' => 'not found']);
}
