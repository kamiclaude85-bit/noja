<?php
/**
 * The money of an active case (step 2 of «مالی روی پرونده»). One ledger per case, kept apart from the lead's own payments:
 *
 *   radyab_case_ledger { id, case_id, kind, amount (toman, always > 0), date (Jalali), method, ref, note, cand (ad token), by_name,
 *                        status pending|confirmed|rejected, confirmed_by, confirmed_at, created, source (NULL | lead:<paymentId>) }
 *
 * Kinds (the sign comes from the kind): in: service_deposit_in, expert_fee_in, purchase_deposit_in; out: expert_fee_out,
 * purchase_deposit_out, refund_out; income straight away: commission_in, manual; service_deposit_kept = the owner's explicit
 * «no refund» decision, the one moment a service deposit turns into income. Only the first four of these can be recorded now;
 * the others are known to the math so later steps add no rule here.
 *
 * Rules (owner): the money in the ledger is OURS only while it is income. The service deposit, the expert fee and the purchase
 * deposit are held (امانی) — the purchase deposit is pass-through and NEVER income. Expert fee margin (in − out) is income only
 * once the payment to Karnameh is recorded. A case's money has ONE source: `ledgerOn` (false by default, even for new cases) is
 * turned on by the owner only; then the lead's confirmed prepayments are OFFERED as pending rows (never confirmed by themselves,
 * once each: the unique `source`), and the lead's payments stay untouched.
 * The math below is pure (rows in, numbers out): tests/casemoney.test.js runs it with PHP alone.
 */
declare(strict_types=1);

if (!defined('RADYAB')) { http_response_code(403); exit('Forbidden'); }

const CASE_LEDGER_KINDS = [
    'service_deposit_in' => 'بیعانهٔ خدمت', 'expert_fee_in' => 'حق کارشناسی (از مشتری)', 'expert_fee_out' => 'پرداخت به کارنامه',
    'purchase_deposit_in' => 'بیعانهٔ خرید (از مشتری)', 'purchase_deposit_out' => 'بیعانهٔ خرید (به فروشنده)', 'refund_out' => 'بازپرداخت',
    'commission_in' => 'کارمزد', 'manual' => 'ردیف دستی', 'service_deposit_kept' => 'بیعانهٔ خدمت بدون بازپرداخت (تصمیم مالک)',
];
const CASE_LEDGER_RECORDABLE = ['service_deposit_in', 'expert_fee_in', 'expert_fee_out', 'purchase_deposit_in', 'purchase_deposit_out'];
const CASE_COMMISSION_PCT = 1.5; // of the agreed purchase price (the price list's «پکیج خرید کامل»)
const CASE_KEPT_REASONS = ['انصراف مشتری بعد از کارشناسی بدون دلیل موجه', 'سایر'];

/**
 * { held, heldService, heldExpert, heldPurchase, in, out, income, incomeByKind{}, pending } of a case from its ledger rows.
 * Only confirmed rows count; `pending` is the number of rows waiting for the owner.
 */
function case_ledger_summary(array $rows): array {
    $s = array_fill_keys(array_keys(CASE_LEDGER_KINDS), 0);
    $pending = 0;
    foreach ($rows as $r) {
        if (!is_array($r)) continue;
        if (($r['status'] ?? '') === 'pending') { $pending++; continue; }
        if (($r['status'] ?? '') !== 'confirmed') continue;
        $k = (string) ($r['kind'] ?? '');
        if (isset($s[$k])) $s[$k] += max(0, (int) ($r['amount'] ?? 0));
    }
    // the service deposit: held until the owner keeps it (income) or it is given back
    $heldService = $s['service_deposit_in'] - $s['service_deposit_kept'] - $s['refund_out'];
    // the expert fee: held until Karnameh is paid; then the margin (in − out, normally 0) is income
    $feeOut = $s['expert_fee_out'] > 0;
    $heldExpert = $feeOut ? 0 : $s['expert_fee_in'];
    $margin = $feeOut ? $s['expert_fee_in'] - $s['expert_fee_out'] : 0;
    // the purchase deposit passes through: in − out, never income
    $heldPurchase = $s['purchase_deposit_in'] - $s['purchase_deposit_out'];
    $incomeBy = ['service_deposit_kept' => $s['service_deposit_kept'], 'expert_fee_margin' => $margin, 'commission_in' => $s['commission_in'], 'manual' => $s['manual']];
    return [
        'held' => $heldService + $heldExpert + $heldPurchase, 'heldService' => $heldService, 'heldExpert' => $heldExpert, 'heldPurchase' => $heldPurchase,
        'in' => $s['service_deposit_in'] + $s['expert_fee_in'] + $s['purchase_deposit_in'],
        'out' => $s['expert_fee_out'] + $s['purchase_deposit_out'] + $s['refund_out'],
        'income' => array_sum($incomeBy), 'incomeByKind' => $incomeBy, 'pending' => $pending,
    ];
}

/**
 * The lead's confirmed prepayments to OFFER as pending ledger rows when the ledger is started. Pure: $payments are the lead's
 * payments, $haveSources the `source` values already in the ledger (so a second start adds nothing). Fees and refunds of the lead
 * are not offered (commission and refund come with their own steps); `skipped` counts them.
 * Returns ['offer' => [{source, amount, date, method, ref}], 'skipped' => n].
 */
function case_ledger_offer(array $payments, array $haveSources): array {
    $offer = []; $skipped = 0;
    $have = array_flip($haveSources);
    foreach ($payments as $p) {
        if (!is_array($p) || ($p['status'] ?? '') !== 'confirmed') continue;
        if (($p['kind'] ?? '') !== 'prepay') { $skipped++; continue; }
        $src = 'lead:' . (string) ($p['id'] ?? '');
        if ($src === 'lead:' || isset($have[$src])) continue;
        $offer[] = ['source' => $src, 'amount' => (int) ($p['amount'] ?? 0), 'date' => (string) ($p['date'] ?? ''), 'method' => (string) ($p['method'] ?? 'card'), 'ref' => (string) ($p['ref'] ?? ''),
            'by' => (string) ($p['confirmedBy'] ?? ''), 'at' => (int) ($p['confirmedAt'] ?? 0)];
    }
    return ['offer' => $offer, 'skipped' => $skipped];
}

/** Imports the lead's confirmed prepays as CONFIRMED rows (source lead:<id>, who confirmed and when kept), once each. Returns how many. */
function case_ledger_import_confirmed(string $caseId, ?array $lead): int {
    $have = array_values(array_filter(array_column(case_ledger_rows($caseId), 'source')));
    $o = case_ledger_offer($lead && is_array($lead['payments'] ?? null) ? $lead['payments'] : [], $have);
    $n = 0;
    foreach ($o['offer'] as $x) {
        case_ledger_insert($caseId, ['kind' => 'service_deposit_in', 'amount' => $x['amount'], 'date' => $x['date'], 'method' => $x['method'], 'ref' => $x['ref'], 'note' => 'از پرداخت‌های لید',
            'by' => $x['by'], 'status' => 'confirmed', 'confirmedBy' => $x['by'], 'confirmedAt' => $x['at'] ?: now_ms(), 'source' => $x['source']]);
        $n++;
    }
    return $n;
}

/** The owner's «automatic ledger» setting on a new or reopened case. Never for a lead whose money must stay on the lead (at the deal). */
function case_ledger_auto(array &$case, array $lead, int $now): bool {
    if (!empty($case['ledgerOn']) || empty(pay_settings()['autoLedger']) || case_handoff_block($lead) !== '') return false;
    $case['ledgerOn'] = true;
    $case['ledgerOnAt'] = $now;
    $case['notes'][] = ['id' => 'n' . $now . rand_id(2), 't' => $now, 'text' => 'دفتر مالی پرونده خودکار روشن شد.', 'by' => ''];
    return true;
}

/**
 * «برگرداندن به لید» of a ledger case: the lead becomes the money source again. The rows that came from the lead are set aside
 * (rejected, kept as history, free to be imported again); money recorded only in the case blocks the undo. Call inside a transaction.
 */
function case_ledger_release(array &$case): void {
    $rows = case_ledger_rows((string) $case['id']);
    foreach ($rows as $q) if ($q['status'] !== 'rejected' && strpos($q['source'], 'lead:') !== 0) throw new CrmError('در دفتر این پرونده ردیفی ثبت شده که روی لید نیست؛ برگرداندن به لید ممکن نیست.');
    $st = db()->prepare("UPDATE radyab_case_ledger SET status = 'rejected', source = NULL, note = ? WHERE id = ? AND case_id = ?");
    foreach ($rows as $q) if (strpos($q['source'], 'lead:') === 0) $st->execute(['برگشت به لید', $q['id'], $case['id']]);
    unset($case['ledgerOn'], $case['ledgerOnAt']);
}

// ---------- storage ----------
function case_ledger_table(): void {
    static $done = false;
    if ($done) return;
    $sqlite = RADYAB_DB_DRIVER === 'sqlite';
    $engine = $sqlite ? '' : ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';
    db()->exec("CREATE TABLE IF NOT EXISTS radyab_case_ledger (id VARCHAR(16) PRIMARY KEY, case_id VARCHAR(32) NOT NULL, kind VARCHAR(24) NOT NULL, amount BIGINT NOT NULL DEFAULT 0, date VARCHAR(12) NOT NULL DEFAULT '', method VARCHAR(12) NOT NULL DEFAULT '', ref VARCHAR(60) NOT NULL DEFAULT '', note VARCHAR(400) NOT NULL DEFAULT '', cand VARCHAR(40) NOT NULL DEFAULT '', by_name VARCHAR(80) NOT NULL DEFAULT '', status VARCHAR(10) NOT NULL DEFAULT 'pending', confirmed_by VARCHAR(80) NOT NULL DEFAULT '', confirmed_at BIGINT NOT NULL DEFAULT 0, created BIGINT NOT NULL DEFAULT 0, source VARCHAR(40) DEFAULT NULL)$engine");
    try { db()->exec('CREATE UNIQUE INDEX radyab_case_ledger_src ON radyab_case_ledger (case_id, source)'); } catch (Throwable $e) { /* already there */ }
    try { db()->exec('CREATE INDEX radyab_case_ledger_case ON radyab_case_ledger (case_id)'); } catch (Throwable $e) { /* already there */ }
    $done = true;
}

function case_ledger_rows(string $caseId): array {
    case_ledger_table();
    $st = db()->prepare('SELECT id, kind, amount, date, method, ref, note, cand, by_name, status, confirmed_by, confirmed_at, created, source FROM radyab_case_ledger WHERE case_id = ? ORDER BY created ASC, id ASC');
    $st->execute([$caseId]);
    $out = [];
    foreach ($st->fetchAll() as $r) {
        $out[] = ['id' => $r['id'], 'kind' => $r['kind'], 'amount' => (int) $r['amount'], 'date' => $r['date'], 'method' => $r['method'], 'ref' => $r['ref'], 'note' => $r['note'],
            'cand' => $r['cand'], 'by' => $r['by_name'], 'status' => $r['status'], 'confirmedBy' => $r['confirmed_by'], 'confirmedAt' => (int) $r['confirmed_at'], 'created' => (int) $r['created'],
            'source' => $r['source'] !== null ? (string) $r['source'] : ''];
    }
    return $out;
}

function case_money_view(string $caseId): array {
    $c = case_load($caseId);
    if (!$c) throw new CrmError('پرونده پیدا نشد.');
    $rows = case_ledger_rows($caseId);
    return ['ledgerOn' => !empty($c['ledgerOn']), 'ledgerOnAt' => (int) ($c['ledgerOnAt'] ?? 0), 'entries' => $rows, 'summary' => case_ledger_summary($rows),
        'kinds' => CASE_LEDGER_KINDS, 'recordable' => CASE_LEDGER_RECORDABLE, 'keptReasons' => CASE_KEPT_REASONS];
}

function case_ledger_insert(string $caseId, array $e): array {
    case_ledger_table();
    $row = ['id' => rand_id(6), 'kind' => $e['kind'], 'amount' => (int) $e['amount'], 'date' => (string) ($e['date'] ?? ''), 'method' => (string) ($e['method'] ?? ''), 'ref' => (string) ($e['ref'] ?? ''),
        'note' => (string) ($e['note'] ?? ''), 'cand' => (string) ($e['cand'] ?? ''), 'by' => (string) ($e['by'] ?? ''), 'status' => (string) ($e['status'] ?? 'pending'),
        'confirmedBy' => (string) ($e['confirmedBy'] ?? ''), 'confirmedAt' => (int) ($e['confirmedAt'] ?? 0), 'created' => now_ms(), 'source' => $e['source'] ?? null];
    db()->prepare('INSERT INTO radyab_case_ledger (id, case_id, kind, amount, date, method, ref, note, cand, by_name, status, confirmed_by, confirmed_at, created, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        ->execute([$row['id'], $caseId, $row['kind'], $row['amount'], $row['date'], $row['method'], $row['ref'], $row['note'], $row['cand'], $row['by'], $row['status'], $row['confirmedBy'], $row['confirmedAt'], $row['created'], $row['source']]);
    return $row;
}

/** A new row, waiting for the owner/manager to confirm. The ledger must be on. */
function case_ledger_add(string $caseId, array $b): array {
    $c = case_load($caseId);
    if (!$c) throw new CrmError('پرونده پیدا نشد.');
    if (empty($c['ledgerOn'])) throw new CrmError('دفتر مالی این پرونده هنوز روشن نشده؛ مالی‌اش روی لید است.');
    $kind = (string) ($b['kind'] ?? '');
    if (!in_array($kind, CASE_LEDGER_RECORDABLE, true)) throw new CrmError('این نوع ردیف هنوز ثبت‌شدنی نیست.');
    $amount = fin_amount($b['amount'] ?? 0);
    if ($amount === null || $amount <= 0) throw new CrmError('مبلغ را فقط با رقم و بزرگ‌تر از صفر بنویس.');
    $date = trim((string) ($b['date'] ?? ''));
    if ($date !== '' && fin_date($date) === '') throw new CrmError('تاریخ باید مثل ۱۴۰۵/۰۹/۱۶ و واقعی باشد.');
    $method = in_array($b['method'] ?? 'card', ['card', 'cash', 'gateway'], true) ? (string) ($b['method'] ?? 'card') : 'card';
    $cand = (string) ($b['cand'] ?? '');
    if ($cand !== '' && !preg_match('/^[A-Za-z0-9_-]{4,40}$/', $cand)) throw new CrmError('آگهی نامعتبر.');
    if (in_array($kind, ['purchase_deposit_in', 'purchase_deposit_out'], true) && $cand === '') throw new CrmError('بیعانهٔ خرید را برای یک آگهی ثبت کن.');
    $now = now_ms();
    foreach (case_ledger_rows($caseId) as $q) { // the same row twice within seconds is a double click
        if ($q['kind'] === $kind && $q['amount'] === $amount && $q['date'] === fin_date($date) && $now - $q['created'] < 15000) throw new CrmError('همین ردیف چند لحظه پیش ثبت شد.');
    }
    $row = case_ledger_insert($caseId, ['kind' => $kind, 'amount' => $amount, 'date' => $date !== '' ? fin_date($date) : jalali_date($now), 'method' => $method,
        'ref' => mb_substr(trim((string) ($b['ref'] ?? '')), 0, 60), 'note' => mb_substr(trim((string) ($b['note'] ?? '')), 0, 300), 'cand' => $cand, 'by' => lead_actor_name(), 'status' => 'pending']);
    act_log('case_ledger', (string) ($c['name'] ?: 'پرونده'), 'ثبت ' . (CASE_LEDGER_KINDS[$kind] ?? $kind) . ' ' . fa_num($amount) . ' تومان');
    return $row;
}

/** Confirm (the amount, date and method may still be corrected) or reject one pending row. Needs leads.pay_confirm (the route). */
function case_ledger_decide(string $caseId, string $id, array $b): array {
    case_ledger_table();
    $action = (string) ($b['action'] ?? '');
    if (!in_array($action, ['confirm', 'reject'], true)) throw new CrmError('درخواست نامعتبر.');
    $c = case_load($caseId);
    if (!$c) throw new CrmError('پرونده پیدا نشد.');
    $st = db()->prepare('SELECT status, kind, amount FROM radyab_case_ledger WHERE id = ? AND case_id = ?');
    $st->execute([$id, $caseId]);
    $cur = $st->fetch();
    if (!$cur) throw new CrmError('این ردیف پیدا نشد.');
    if ($cur['status'] !== 'pending') throw new CrmError('این ردیف قبلاً بررسی شده.');
    $amount = (int) $cur['amount'];
    $sets = ['status = ?', 'confirmed_by = ?', 'confirmed_at = ?'];
    $args = [$action === 'confirm' ? 'confirmed' : 'rejected', lead_actor_name(), now_ms()];
    if ($action === 'confirm') {
        if (isset($b['amount'])) { $a = fin_amount($b['amount']); if ($a === null || $a <= 0) throw new CrmError('مبلغ را فقط با رقم و بزرگ‌تر از صفر بنویس.'); $amount = $a; $sets[] = 'amount = ?'; $args[] = $a; }
        if (isset($b['date']) && trim((string) $b['date']) !== '') { $d = fin_date((string) $b['date']); if ($d === '') throw new CrmError('تاریخ باید مثل ۱۴۰۵/۰۹/۱۶ و واقعی باشد.'); $sets[] = 'date = ?'; $args[] = $d; }
        if (isset($b['method']) && in_array($b['method'], ['card', 'cash', 'gateway'], true)) { $sets[] = 'method = ?'; $args[] = (string) $b['method']; }
    }
    $args[] = $id; $args[] = $caseId;
    $u = db()->prepare('UPDATE radyab_case_ledger SET ' . implode(', ', $sets) . " WHERE id = ? AND case_id = ? AND status = 'pending'");
    $u->execute($args);
    if ($u->rowCount() !== 1) throw new CrmError('این ردیف هم‌زمان بررسی شد.');
    act_log('case_ledger', (string) ($c['name'] ?: 'پرونده'), ($action === 'confirm' ? 'تأیید ' : 'رد ') . (CASE_LEDGER_KINDS[$cur['kind']] ?? $cur['kind']) . ' ' . fa_num($amount) . ' تومان');
    return case_money_view($caseId);
}

/**
 * «شروع دفتر پرونده» (owner only). Turns ledgerOn on and OFFERS the lead's confirmed prepayments as pending rows. Again: nothing is
 * added twice (the unique source) and nothing changes on the lead. Returns the money view plus { offered, skipped }.
 */
function case_ledger_start(string $caseId, array $b = []): array {
    case_ledger_table();
    if (!empty($b['preview'])) { // only LOOKS: what would be offered; nothing is turned on or written
        $c0 = case_load($caseId);
        if (!$c0) throw new CrmError('پرونده پیدا نشد.');
        $lead0 = lead_load((string) ($c0['leadId'] ?? ''));
        $have0 = array_values(array_filter(array_column(case_ledger_rows($caseId), 'source')));
        return ['ledgerOn' => !empty($c0['ledgerOn'])] + case_ledger_offer($lead0 && is_array($lead0['payments'] ?? null) ? $lead0['payments'] : [], $have0);
    }
    $chosen = is_array($b['sources'] ?? null) ? array_flip(array_map('strval', $b['sources'])) : []; // nothing is imported without a click
    for ($try = 0; $try < 5; $try++) {
        $c = case_load($caseId);
        if (!$c) throw new CrmError('پرونده پیدا نشد.');
        if (empty($c['ledgerOn'])) {
            $c['ledgerOn'] = true;
            $c['ledgerOnAt'] = now_ms();
            $c['notes'][] = ['id' => 'n' . now_ms() . rand_id(2), 't' => now_ms(), 'text' => 'دفتر مالی پرونده روشن شد.', 'by' => lead_actor_name()];
            if (!case_update($c, (int) $c['version'])) continue;
            act_log('case_ledger', (string) ($c['name'] ?: 'پرونده'), 'شروع دفتر پرونده');
        }
        $lead = lead_load((string) ($c['leadId'] ?? ''));
        $have = array_values(array_filter(array_column(case_ledger_rows($caseId), 'source')));
        $o = case_ledger_offer($lead && is_array($lead['payments'] ?? null) ? $lead['payments'] : [], $have);
        $made = 0;
        foreach ($o['offer'] as $x) {
            if (!isset($chosen[$x['source']])) continue;
            try {
                case_ledger_insert($caseId, ['kind' => 'service_deposit_in', 'amount' => $x['amount'], 'date' => $x['date'], 'method' => $x['method'], 'ref' => $x['ref'], 'note' => 'از پرداخت‌های لید', 'by' => 'سیستم', 'status' => 'pending', 'source' => $x['source']]);
                $made++;
            } catch (Throwable $e) { /* the same source got in first: once only */ }
        }
        return case_money_view($caseId) + ['offered' => $made, 'skipped' => $o['skipped']];
    }
    throw new CrmError('این پرونده هم‌زمان در حال تغییر است؛ دوباره امتحان کن.');
}

/** The owner's explicit «no refund» decision: that much of the held service deposit becomes income now. Reason and note are required. */
function case_service_kept(string $caseId, array $b): array {
    case_ledger_table();
    $c = case_load($caseId);
    if (!$c) throw new CrmError('پرونده پیدا نشد.');
    if (empty($c['ledgerOn'])) throw new CrmError('دفتر مالی این پرونده هنوز روشن نشده.');
    $reason = (string) ($b['reason'] ?? '');
    if (!in_array($reason, CASE_KEPT_REASONS, true)) throw new CrmError('دلیل را از فهرست انتخاب کن.');
    $note = mb_substr(trim((string) ($b['note'] ?? '')), 0, 300);
    if ($note === '') throw new CrmError('یک توضیح کوتاه برای این تصمیم بنویس.');
    $held = case_ledger_summary(case_ledger_rows($caseId))['heldService'];
    $amount = isset($b['amount']) ? fin_amount($b['amount']) : $held;
    if ($amount === null || $amount <= 0) throw new CrmError('مبلغ را فقط با رقم و بزرگ‌تر از صفر بنویس.');
    if ($amount > $held) throw new CrmError('بیش از بیعانهٔ خدمتِ نگه‌داشته‌شده (' . fa_num($held) . ' تومان) نمی‌شود.');
    $now = now_ms();
    $row = case_ledger_insert($caseId, ['kind' => 'service_deposit_kept', 'amount' => $amount, 'date' => jalali_date($now), 'method' => '', 'note' => $reason . ': ' . $note, 'by' => lead_actor_name(),
        'status' => 'confirmed', 'confirmedBy' => lead_actor_name(), 'confirmedAt' => $now]);
    act_log('case_ledger', (string) ($c['name'] ?: 'پرونده'), 'بیعانهٔ خدمت بدون بازپرداخت ' . fa_num($amount) . ' تومان — ' . $reason);
    return case_money_view($caseId) + ['entry' => $row];
}

/** The commission on the agreed price in whole toman (1.5%, rounded once; shares are cut from it cumulatively, see case_income_events). */
function case_commission(int $price, float $pct = CASE_COMMISSION_PCT): int { return (int) round($price * $pct / 100); }

/** «خریده شد»: the commission becomes ONE pending row for the owner to confirm (once per ad: the unique source). Nothing is confirmed by itself. */
function case_commission_offer(string $caseId, string $token, int $price): void {
    case_ledger_table();
    $amount = case_commission($price);
    if ($amount <= 0) return;
    foreach (case_ledger_rows($caseId) as $q) if ($q['source'] === 'bought:' . $token) return;
    try { case_ledger_insert($caseId, ['kind' => 'commission_in', 'amount' => $amount, 'date' => jalali_date(now_ms()), 'method' => '', 'note' => 'کارمزد ۱٫۵٪ از قیمت توافقی ' . fa_num($price) . ' تومان', 'cand' => $token, 'by' => 'سیستم', 'status' => 'pending', 'source' => 'bought:' . $token]); }
    catch (Throwable $e) { /* the same source got in first */ }
}

/** Undoing «خریده شد»: a pending commission row is rejected; a confirmed one stays (income was recognised) and blocks the undo. */
function case_commission_withdraw(string $caseId, string $token): void {
    foreach (case_ledger_rows($caseId) as $q) {
        if ($q['source'] !== 'bought:' . $token) continue;
        if ($q['status'] === 'confirmed') throw new CrmError('کارمزد این خرید تأیید شده؛ برگرداندن «خریده شد» از اینجا نمی‌شود.');
        if ($q['status'] === 'pending') db()->prepare("UPDATE radyab_case_ledger SET status = 'rejected', confirmed_by = ?, confirmed_at = ? WHERE id = ? AND case_id = ? AND status = 'pending'")->execute([lead_actor_name(), now_ms(), $q['id'], $caseId]);
    }
}

/** The refund rules (pure): a reason of at least 3 letters, a whole positive amount, never more than what is held. Returns [amount, reason]. */
function case_refund_check(int $held, array $b): array {
    $reason = mb_substr(trim((string) ($b['reason'] ?? '')), 0, 300);
    if (mb_strlen($reason) < 3) throw new CrmError('دلیل بازپرداخت را بنویس.');
    $amount = fin_amount($b['amount'] ?? 0);
    if ($amount === null || $amount <= 0) throw new CrmError('مبلغ را فقط با رقم و بزرگ‌تر از صفر بنویس.');
    if ($amount > $held) throw new CrmError('بیش از بیعانهٔ خدمتِ نگه‌داشته‌شده (' . fa_num($held) . ' تومان) نمی‌شود.');
    return [$amount, $reason];
}

/**
 * A refund of the held service deposit (owner only: cases.refund). The reason is mandatory; it is logged; nobody is texted. It is a confirmed row
 * straight away (the owner is the one deciding), and it cannot exceed what is still held.
 */
function case_refund(string $caseId, array $b): array {
    case_ledger_table();
    $c = case_load($caseId);
    if (!$c) throw new CrmError('پرونده پیدا نشد.');
    if (empty($c['ledgerOn'])) throw new CrmError('دفتر مالی این پرونده هنوز روشن نشده.');
    $held = case_ledger_summary(case_ledger_rows($caseId))['heldService'];
    [$amount, $reason] = case_refund_check($held, $b);
    $now = now_ms();
    $row = case_ledger_insert($caseId, ['kind' => 'refund_out', 'amount' => $amount, 'date' => jalali_date($now), 'method' => in_array($b['method'] ?? '', ['card', 'cash', 'gateway'], true) ? (string) $b['method'] : 'card', 'note' => $reason,
        'by' => lead_actor_name(), 'status' => 'confirmed', 'confirmedBy' => lead_actor_name(), 'confirmedAt' => $now]);
    act_log('case_ledger', (string) ($c['name'] ?: 'پرونده'), 'بازپرداخت ' . fa_num($amount) . ' تومان — ' . $reason);
    if (!empty($c['deletedAt'])) case_after_refund((string) ($c['leadId'] ?? ''));
    return case_money_view($caseId) + ['entry' => $row];
}

/**
 * The income events of ONE case from its confirmed ledger rows, in the shape of fin_deal's events. Income is only: the commission (shares are cut
 * from it: experts by $rates {uid: fraction}, the source by $srcRate, cumulatively so the rounding never drifts), a service deposit the owner kept,
 * the expert-fee margin once Karnameh is paid, and manual rows (these three carry NO shares). A purchase deposit and a held deposit are never income.
 * $rates: expert fractions of the commission; $srcRate: fraction (0.1 = 10%); $srcId: the source's id.
 */
function case_income_events(array $rows, array $rates, float $srcRate, string $srcId): array {
    $conf = array_values(array_filter($rows, function ($r) { return ($r['status'] ?? '') === 'confirmed'; }));
    usort($conf, function ($a, $b) { return strcmp((string) $a['date'], (string) $b['date']) ?: ((int) $a['created'] <=> (int) $b['created']); });
    $ev = []; $cum = 0; $feeIn = 0; $feeOut = 0; $feeDate = '';
    $mk = function (string $date, int $income, int $e, int $s, array $ex, array $src) {
        return ['month' => fin_month($date), 'date' => $date, 'income' => $income, 'expert' => $e, 'source' => $s, 'cost' => 0, 'profit' => $income - $e - $s, 'experts' => $ex, 'sources' => $src];
    };
    $sumRate = array_sum($rates);
    $expertOf = function (int $total) use ($rates, $sumRate) { // cumulative: the expert total of a running commission, split exactly
        $t = (int) round($total * $sumRate);
        return $t === 0 || $sumRate <= 0 ? [] : fin_split($t, array_map(function ($r) { return $r * 1e6; }, $rates));
    };
    foreach ($conf as $r) {
        $a = (int) $r['amount'];
        if ($r['kind'] === 'commission_in') {
            $before = $cum; $cum += $a;
            $e0 = $expertOf($before); $e1 = $expertOf($cum);
            $ex = [];
            foreach ($e1 as $u => $v) { $d = $v - ($e0[$u] ?? 0); if ($d !== 0) $ex[$u] = $d; }
            $e = array_sum($ex);
            $s = (int) round($cum * $srcRate) - (int) round($before * $srcRate);
            $ev[] = $mk((string) $r['date'], $a, $e, $s, $ex, $s !== 0 && $srcId !== '' ? [$srcId => $s] : []);
        } elseif ($r['kind'] === 'service_deposit_kept' || $r['kind'] === 'manual') {
            $ev[] = $mk((string) $r['date'], $a, 0, 0, [], []);
        } elseif ($r['kind'] === 'expert_fee_in') { $feeIn += $a; } elseif ($r['kind'] === 'expert_fee_out') { $feeOut += $a; $feeDate = (string) $r['date']; }
    }
    if ($feeOut > 0 && $feeIn - $feeOut !== 0) $ev[] = $mk($feeDate, $feeIn - $feeOut, 0, 0, [], []); // the margin (normally 0)
    return $ev;
}

/** The ids of the cases whose money is in their own ledger (never the lead's payments for these), cancelled ones too: a cancel must not hand the lead's payments back to the reports. [{ id, leadId, name }] */
function case_ledger_on_cases(): array {
    cases_table();
    $out = [];
    foreach (db()->query('SELECT rec, version, deleted FROM radyab_cases')->fetchAll() as $r) {
        $rec = case_row($r);
        if ($rec && !empty($rec['ledgerOn']) && empty($rec['isTest'])) $out[] = ['id' => (string) $rec['id'], 'leadId' => (string) ($rec['leadId'] ?? ''), 'name' => (string) ($rec['name'] ?? '')];
    }
    return $out;
}

function casemoney_route(string $path, string $method): bool {
    if (!preg_match('#^/cases/(C[a-f0-9]{14})/(money|ledger|ledger-start|service-kept|refund)(?:/([a-f0-9]{12}))?$#', $path, $m)) return false;
    [$all, $id, $what] = $m;
    $eid = $m[3] ?? '';
    if ($what === 'money' && $method === 'GET') json_out(200, case_money_view($id));
    if ($what === 'ledger' && $eid === '' && $method === 'POST') { case_ledger_add($id, body_json(10000)); json_out(200, case_money_view($id)); }
    if ($what === 'ledger' && $eid !== '' && $method === 'POST') json_out(200, case_ledger_decide($id, $eid, body_json(5000)));
    if ($what === 'ledger-start' && $method === 'POST') json_out(200, case_ledger_start($id, body_json(5000)));
    if ($what === 'refund' && $method === 'POST') json_out(200, case_refund($id, body_json(5000)));
    if ($what === 'service-kept' && $method === 'POST') json_out(200, case_service_kept($id, body_json(5000)));
    return false;
}
