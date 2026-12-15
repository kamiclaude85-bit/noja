<?php
/**
 * Phase 3A — the money of Cargozin (online panel only). ALL money math lives here; the browser only shows what
 * these functions return (no copy of the math in JS).
 *
 * Rules (from the owner):
 *  - Nothing before FIN_START (1405/09) is computed.
 *  - Billed amount of a buyer deal = sum of its services from the price list: fixed → value; pct_price → pct × finalPrice;
 *    pct_reduction → pct × reducedAmount. An item with passThrough (K1, Karnameh) is income but not an expert base.
 *  - Per deal: income − expert share − direct costs (inspections[].cost + directCosts[]) = profit → funds by their pct.
 *  - Expert share = expert pct × income of the non-passThrough items. The expert is the lead owner (or a manual split
 *    [{userId, pct}] = 100). The pct of a user is month-bound (history); the deal uses the pct of its sale month.
 *  - A lost lead with a kept (not refunded) prepay: no expert share; prepay − its direct costs goes to the funds.
 *  - Cash basis (like Noja): income, expert share and profit are recognised in proportion to each confirmed payment,
 *    in the month of its date; direct costs are taken from the first recognised money. A refund lowers income in its month.
 *  - A prepay is a held deposit (امانی) until the outcome is known: it becomes income in the month the lead enters «sale»
 *    (expert share and funds as usual) or is lost with the money kept (funds only); refunded before that, it never was
 *    income. Money after the sale counts in its own month. So a closed month never changes later.
 *  - Receivable = billed − confirmed payments + refunds (stage sale or later); late when more than 3 days after saleDate.
 *  - Funds: pct month-bound (pctHist [{from:'YYYY/MM', pct}]); a fund deactivated from a month gives its pct to the
 *    others in proportion (Noja's fundPctAt); a month's balance = opening + profit share + money in − spend − money out.
 *
 * The fin_* functions above «storage» are pure (arrays in, numbers out): tests/finance.test.js runs them with PHP alone.
 */
declare(strict_types=1);

if (!defined('RADYAB')) { http_response_code(403); exit('Forbidden'); }

const FIN_START = '1405/09';
const FIN_DEAL_STAGES = ['sale', 'transfer', 'settled'];
const FIN_LATE_DAYS = 3;
const FIN_LEDGER_TYPES = ['expense', 'draw', 'contribution', 'transfer', 'expert_payout', 'source_payout'];
const FIN_LEDGER_CATS = ['تبلیغات', 'اجاره', 'حقوق و دستمزد', 'پیامک و نرم‌افزار', 'رفت‌وآمد', 'کارشناسی', 'سایر'];

// ---------- dates ----------
function fin_digits($s): string
{
    if (!is_scalar($s)) return '';
    return strtr((string) $s, ['۰' => '0', '۱' => '1', '۲' => '2', '۳' => '3', '۴' => '4', '۵' => '5', '۶' => '6', '۷' => '7', '۸' => '8', '۹' => '9',
        '٠' => '0', '١' => '1', '٢' => '2', '٣' => '3', '٤' => '4', '٥' => '5', '٦' => '6', '٧' => '7', '٨' => '8', '٩' => '9']);
}

/** 'YYYY/MM/DD' (Latin digits) from a Jalali date typed in any digits, or ''. */
/** Days in a Jalali month (Esfand has 30 in a leap year). */
function fin_month_len(int $y, int $m): int
{
    if ($m < 7) return 31;
    if ($m < 12) return 30;
    return jalali_days($y + 1, 1, 1) - jalali_days($y, 1, 1) === 366 ? 30 : 29;
}

/** A money amount written with digits only (any digits; thousands separators allowed): int, or null for anything else (decimals, letters, an array, over 15 digits). '' = 0. */
function fin_amount($v): ?int
{
    if (!is_string($v) && !is_int($v)) return null;
    $s = (string) preg_replace('~[\s,،٬]~u', '', fin_digits((string) $v));
    if ($s === '') return 0;
    return preg_match('~^\d{1,15}$~', $s) ? (int) $s : null;
}

function fin_date($s): string
{
    if (!preg_match('~^\s*(1[34]\d\d)[/\-.](\d{1,2})[/\-.](\d{1,2})\s*$~', fin_digits($s), $m)) return '';
    $mo = (int) $m[2]; $d = (int) $m[3];
    if ($mo < 1 || $mo > 12 || $d < 1 || $d > fin_month_len((int) $m[1], $mo)) return '';
    return sprintf('%04d/%02d/%02d', (int) $m[1], $mo, $d);
}

function fin_month(string $date): string { return substr($date, 0, 7); }

function fin_days(string $date): int
{
    [$y, $m, $d] = array_map('intval', explode('/', $date));
    return jalali_days($y, $m, $d);
}

/** The date of a payment: its own (when it is a Jalali date), else the day it was confirmed (or recorded). */
function fin_pay_date(array $p): string
{
    $d = fin_date($p['date'] ?? '');
    if ($d !== '') return $d;
    $ms = (int) ($p['confirmedAt'] ?? 0) ?: (int) ($p['at'] ?? 0);
    return $ms > 0 ? jalali_date($ms) : '';
}

/** Split an integer total by percents so the parts are integers that add up exactly (largest remainder). */
function fin_split(int $total, array $pcts): array
{
    $sum = array_sum($pcts);
    if ($sum <= 0 || $total === 0) return array_map(function () { return 0; }, $pcts);
    $sign = $total < 0 ? -1 : 1;
    $abs = abs($total);
    $raw = []; $out = []; $used = 0;
    foreach ($pcts as $k => $p) { $x = $abs * $p / $sum; $out[$k] = (int) floor($x); $raw[$k] = $x - floor($x); $used += $out[$k]; }
    $left = $abs - $used;
    $order = array_keys($raw);
    usort($order, function ($a, $b) use ($raw, $order) { return $raw[$b] <=> $raw[$a] ?: array_search($a, $order, true) <=> array_search($b, $order, true); });
    foreach ($order as $k) { if ($left <= 0) break; $out[$k]++; $left--; }
    foreach ($out as $k => $v) $out[$k] = $v * $sign;
    return $out;
}

// ---------- one lead ----------
function fin_items(array $items): array
{
    $m = [];
    foreach ($items as $i) if (is_array($i) && isset($i['code'])) $m[(string) $i['code']] = $i;
    return $m;
}

/** { billed, base (not passThrough), pass, lines[], missing[] } of a lead from its services and the price list. */
function fin_billed(array $lead, array $items): array
{
    $map = fin_items($items);
    $sv = is_array($lead['services'] ?? null) && $lead['services'] ? $lead['services'] : [['code' => 'P1', 'qty' => 1]];
    $final = (int) ($lead['finalPrice'] ?? 0);
    $reduced = (int) ($lead['reducedAmount'] ?? 0);
    $billed = 0; $base = 0; $pass = 0; $lines = []; $missing = [];
    foreach ($sv as $s) {
        if (!is_array($s)) continue;
        $it = $map[(string) ($s['code'] ?? '')] ?? null;
        if (!$it) continue;
        $qty = max(1, (int) ($s['qty'] ?? 1));
        $v = (float) ($it['value'] ?? 0);
        $kind = (string) ($it['kind'] ?? 'fixed');
        if ($kind === 'pct_price') { $amt = (int) round($v / 100 * $final * $qty); if ($final <= 0) $missing[] = 'finalPrice'; }
        elseif ($kind === 'pct_reduction') { $amt = (int) round($v / 100 * $reduced * $qty); if ($reduced <= 0) $missing[] = 'reducedAmount'; }
        else $amt = (int) round($v * $qty);
        $isPass = !empty($it['passThrough']);
        $billed += $amt;
        if ($isPass) $pass += $amt; else $base += $amt;
        $lines[] = ['code' => (string) $it['code'], 'title' => (string) ($it['title'] ?? ''), 'qty' => $qty, 'amount' => $amt, 'passThrough' => $isPass];
    }
    return ['billed' => $billed, 'base' => $base, 'pass' => $pass, 'lines' => $lines, 'missing' => array_values(array_unique($missing))];
}

/** The confirmed money of a lead, oldest first: [{ date, month, amount }] (a refund is negative). */
function fin_cash(array $lead): array
{
    $out = [];
    foreach ((is_array($lead['payments'] ?? null) ? $lead['payments'] : []) as $p) {
        if (!is_array($p) || ($p['status'] ?? '') !== 'confirmed') continue;
        $amt = (int) ($p['amount'] ?? 0);
        if ($amt <= 0) continue;
        $d = fin_pay_date($p);
        if ($d === '') continue;
        $out[] = ['date' => $d, 'month' => fin_month($d), 'amount' => ($p['kind'] ?? '') === 'refund' ? -$amt : $amt, 'kind' => (string) ($p['kind'] ?? '')];
    }
    usort($out, function ($a, $b) { return strcmp($a['date'], $b['date']); });
    return $out;
}

function fin_direct_costs(array $lead): int
{
    $s = 0;
    foreach ((is_array($lead['inspections'] ?? null) ? $lead['inspections'] : []) as $i) if (is_array($i)) $s += max(0, (int) ($i['cost'] ?? 0));
    foreach ((is_array($lead['directCosts'] ?? null) ? $lead['directCosts'] : []) as $c) if (is_array($c)) $s += max(0, (int) ($c['amount'] ?? 0));
    return $s;
}

function fin_is_deal(array $lead): bool
{
    return in_array($lead['stage'] ?? 'new', FIN_DEAL_STAGES, true) && (int) ($lead['finalPrice'] ?? 0) > 0;
}

/**
 * The day the held money stops being held: the day the lead entered «sale» (saleAt, kept by the host; older leads:
 * saleDate), or the day it was lost (lostAt; older leads: the «منصرف» note, else the last change). '' = still held.
 */
function fin_outcome_date(array $lead): string
{
    if (fin_is_deal($lead)) {
        if ((int) ($lead['saleAt'] ?? 0) > 0) return jalali_date((int) $lead['saleAt']);
        $d = fin_date($lead['saleDate'] ?? '');
        if ($d !== '') return $d;
        $c = fin_cash($lead);
        return $c ? $c[0]['date'] : '';
    }
    if (($lead['stage'] ?? '') === 'lost') {
        $at = (int) ($lead['lostAt'] ?? 0);
        if ($at <= 0) foreach ((array) ($lead['notes'] ?? []) as $n) if (is_array($n) && strpos((string) ($n['text'] ?? ''), 'منصرف') === 0) $at = max($at, (int) ($n['t'] ?? 0));
        if ($at <= 0) $at = (int) ($lead['updatedAt'] ?? 0);
        return $at > 0 ? jalali_date($at) : '';
    }
    return '';
}

/** The sale month (the expert pct of this month is used). */
function fin_sale_month(array $lead): string
{
    $d = fin_outcome_date($lead);
    return $d !== '' ? fin_month($d) : FIN_START;
}

/** Money still held (امانی) at the end of a month: confirmed money up to then, while the outcome is not known by then. */
function fin_held(array $lead, string $month): int
{
    $out = fin_outcome_date($lead);
    if ($out !== '' && fin_month($out) <= $month) return 0;
    $s = 0;
    foreach (fin_cash($lead) as $c) if ($c['month'] >= FIN_START && $c['month'] <= $month) $s += $c['amount'];
    return max(0, $s);
}

/**
 * The experts of a deal: [userId => fraction of the deal's base income]. Default the owner; a manual split
 * [{userId, pct}] (summing to 100) shares it. $pctOf(userId, month) gives the user's pct (0..100).
 */
function fin_expert_rates(array $lead, string $month, callable $pctOf): array
{
    $split = is_array($lead['expertSplit'] ?? null) && $lead['expertSplit'] ? $lead['expertSplit'] : [['userId' => (string) ($lead['assignedTo'] ?? ''), 'pct' => 100]];
    $out = [];
    foreach ($split as $s) {
        $uid = (string) ($s['userId'] ?? '');
        if ($uid === '') continue;
        $r = ((float) ($s['pct'] ?? 0) / 100) * ((float) $pctOf($uid, $month) / 100);
        if ($r > 0) $out[$uid] = ($out[$uid] ?? 0) + $r;
    }
    return $out;
}

/**
 * The money events of one lead, cash basis: [{ month, date, income, expert, cost, profit, experts{uid: amount} }] plus a summary.
 * A buyer deal (sale or later, with a final price), or a lost lead with kept money; anything else has none yet.
 * Amounts are whole toman: each running total is rounded, so the months add up exactly to the deal.
 */
function fin_deal(array $lead, array $items, callable $pctOf, ?callable $srcPctOf = null): array
{
    $cash = fin_cash($lead);
    $costs = fin_direct_costs($lead);
    $kind = null; $income = 0; $base = 0; $rates = []; $srcRate = 0.0; $srcId = '';
    if (fin_is_deal($lead)) {
        $b = fin_billed($lead, $items);
        $kind = 'deal'; $income = $b['billed']; $base = $b['base'];
        $rates = fin_expert_rates($lead, fin_sale_month($lead), $pctOf);
        // phase 5: the external source of the lead gets its pct (of the sale month) of the same base as the expert (pass-through left out)
        $srcId = (string) ($lead['leadSource'] ?? '');
        if ($srcPctOf && $srcId !== '') $srcRate = max(0.0, (float) $srcPctOf($srcId, fin_sale_month($lead))) / 100;
    } elseif (($lead['stage'] ?? '') === 'lost') {
        $kept = array_sum(array_column($cash, 'amount'));
        if ($kept > 0) { $kind = 'lost'; $income = $kept; }
    }
    $sum = ['kind' => $kind, 'income' => $income, 'expert' => 0, 'source' => 0, 'sourceId' => '', 'cost' => $costs, 'profit' => 0, 'events' => []];
    if ($kind === null || $income <= 0) return $sum;
    $expertTotal = $base * array_sum($rates);
    $srcTotal = $base * $srcRate;
    $profitTotal = $income - $expertTotal - $srcTotal - $costs;
    $sum['expert'] = (int) round($expertTotal);
    $sum['source'] = (int) round($srcTotal);
    $sum['sourceId'] = $srcTotal > 0 ? $srcId : '';
    $sum['profit'] = (int) round($income - $sum['expert'] - $sum['source'] - $costs);
    $inc = function (float $x) use ($income) { return min(max($x, 0), $income); };
    $exp = function (float $x) use ($income, $expertTotal) { return $expertTotal * $x / $income; };
    $src = function (float $x) use ($income, $srcTotal) { return $srcTotal * $x / $income; };
    $prof = function (float $x) use ($income, $expertTotal, $srcTotal, $costs, $profitTotal) {
        if ($profitTotal < 0) return $x >= $income ? $profitTotal : 0.0; // a loss: in the month the deal is fully paid
        return min(max($x - $expertTotal * $x / $income - $srcTotal * $x / $income - $costs, 0), $profitTotal);
    };
    // money before the outcome is recognised on the outcome day, in the order it came
    $at = fin_outcome_date($lead);
    foreach ($cash as $k => $c) { if ($at !== '' && strcmp($c['date'], $at) < 0) { $cash[$k]['date'] = $at; $cash[$k]['month'] = fin_month($at); } $cash[$k]['n'] = $k; }
    usort($cash, function ($a, $b) { return strcmp($a['date'], $b['date']) ?: $a['n'] <=> $b['n']; });
    $cum = 0.0;
    foreach ($cash as $c) {
        $before = $inc($cum);
        $cum += $c['amount'];
        $after = $inc($cum);
        $i = (int) round($after) - (int) round($before);
        $e = (int) round($exp($after)) - (int) round($exp($before));
        $p = (int) round($prof($after)) - (int) round($prof($before));
        $s = (int) round($src($after)) - (int) round($src($before));
        if ($i === 0 && $e === 0 && $p === 0 && $s === 0) continue;
        $ex = [];
        if ($e !== 0 && $rates) { $parts = fin_split($e, array_map(function ($r) { return $r * 1e6; }, $rates)); foreach ($parts as $u => $v) if ($v !== 0) $ex[$u] = $v; }
        $sum['events'][] = ['month' => $c['month'], 'date' => $c['date'], 'income' => $i, 'expert' => $e, 'source' => $s, 'cost' => $i - $e - $s - $p, 'profit' => $p, 'experts' => $ex, 'sources' => $s !== 0 ? [$srcId => $s] : []];
    }
    // nothing before the start date is computed
    $sum['events'] = array_values(array_filter($sum['events'], function ($ev) { return $ev['month'] >= FIN_START; }));
    return $sum;
}

/** What is still owed by a buyer at sale or later: { billed, paid, refunds, remaining, late, saleDate } or null. */
function fin_receivable(array $lead, array $items, string $today): ?array
{
    if (!in_array($lead['stage'] ?? 'new', FIN_DEAL_STAGES, true)) return null;
    $b = fin_billed($lead, $items);
    $paid = 0; $refunds = 0;
    foreach (fin_cash($lead) as $c) { if ($c['amount'] > 0) $paid += $c['amount']; else $refunds += -$c['amount']; }
    $remaining = !empty($lead['manualSettled']) ? 0 : max(0, $b['billed'] - $paid + $refunds);
    $sd = fin_date($lead['saleDate'] ?? '');
    $late = $remaining > 0 && $sd !== '' && fin_date($today) !== '' && fin_days(fin_date($today)) - fin_days($sd) > FIN_LATE_DAYS;
    return ['billed' => $b['billed'], 'paid' => $paid, 'refunds' => $refunds, 'remaining' => $remaining, 'late' => $late, 'saleDate' => $sd];
}

// ---------- funds ----------
/** The pct a fund's own history gives for a month (0..100); no entry yet = 0. */
function fin_fund_pct_raw(array $f, string $m): float
{
    $best = null;
    foreach ((is_array($f['pctHist'] ?? null) ? $f['pctHist'] : []) as $h) {
        if (!is_array($h) || (string) ($h['from'] ?? '') > $m) continue;
        if ($best === null || strcmp((string) $h['from'], (string) $best['from']) >= 0) $best = $h;
    }
    return $best ? (float) $best['pct'] : 0.0;
}

function fin_fund_off(array $f, string $m): bool
{
    return !empty($f['retiredFrom']) && $m >= (string) $f['retiredFrom'];
}

/** The pct of a fund in a month; a deactivated fund's pct is spread over the others in proportion (Noja's fundPctAt). */
function fin_fund_pct(array $funds, string $id, string $m): float
{
    $f = null; $gone = 0.0;
    foreach ($funds as $x) {
        if ((string) $x['id'] === $id) $f = $x;
        if (fin_fund_off($x, $m)) $gone += fin_fund_pct_raw($x, $m);
    }
    if (!$f || fin_fund_off($f, $m)) return 0.0;
    $p = fin_fund_pct_raw($f, $m);
    return $gone > 0 && $gone < 100 ? $p * 100 / (100 - $gone) : $p;
}

/** One profit amount of a month split over the funds: [fundId => toman]. */
function fin_fund_shares(array $funds, int $profit, string $m): array
{
    $pcts = [];
    foreach ($funds as $f) $pcts[(string) $f['id']] = fin_fund_pct($funds, (string) $f['id'], $m);
    return fin_split($profit, $pcts);
}

/** What a ledger row does to one fund (+ in, − out); an expert payout touches no fund (the expert share was never profit). */
function fin_ledger_delta(array $r, string $fid): int
{
    $a = (int) ($r['amount'] ?? 0);
    $t = (string) ($r['type'] ?? '');
    $d = 0;
    if (($t === 'expense' || $t === 'draw') && ($r['fundId'] ?? '') === $fid) $d -= $a;
    if ($t === 'contribution' && ($r['fundId'] ?? '') === $fid) $d += $a;
    if ($t === 'transfer') { if (($r['fundId'] ?? '') === $fid) $d -= $a; if (($r['toFundId'] ?? '') === $fid) $d += $a; }
    return $d;
}

/** The Jalali months from FIN_START to $last. */
function fin_months(string $last): array
{
    $out = [];
    [$y, $m] = array_map('intval', explode('/', FIN_START));
    while (sprintf('%04d/%02d', $y, $m) <= $last) { $out[] = sprintf('%04d/%02d', $y, $m); if (++$m > 12) { $m = 1; $y++; } }
    return $out;
}

/**
 * The whole picture up to a month, from plain data. $data: { leads, items, funds, pctOf (callable), ledger, users: {id: name},
 * today }. Returns the report of $month (see fin_report_of below for the parts).
 */
function fin_report_data(array $data, string $month): array
{
    $funds = $data['funds']; $items = $data['items']; $ledger = $data['ledger']; $users = $data['users'] ?? [];
    $deals = []; $events = [];
    foreach ($data['leads'] as $l) {
        $d = fin_deal($l, $items, $data['pctOf'], $data['srcPctOf'] ?? null);
        if ($d['kind'] === null) continue;
        foreach ($d['events'] as $ev) $events[] = $ev + ['leadId' => (string) $l['id'], 'leadName' => (string) (($l['name'] ?? '') ?: 'لید'), 'kind' => $d['kind']];
        $deals[(string) $l['id']] = $d;
    }
    foreach ($data['caseEvents'] ?? [] as $ev) $events[] = $ev; // cases with their own ledger: income only as the ledger recognises it
    $fundIds = array_map(function ($f) { return (string) $f['id']; }, $funds);
    // the profit of a month is split over the funds as one total, so the shares add up exactly
    $byMonth = [];
    foreach ($events as $ev) $byMonth[$ev['month']] = ($byMonth[$ev['month']] ?? 0) + (int) $ev['profit'];
    $split = [];
    foreach ($byMonth as $m => $p) $split[$m] = fin_fund_shares($funds, $p, (string) $m);
    $share = function (string $fid, callable $pick) use ($split) { $s = 0; foreach ($split as $m => $sh) if ($pick((string) $m)) $s += (int) ($sh[$fid] ?? 0); return $s; };
    $ledgerSum = function (string $fid, callable $pick, ?string $part = null) use ($ledger) {
        $in = 0; $out = 0; $spend = 0;
        foreach ($ledger as $r) {
            if (!$pick(fin_month((string) $r['date']))) continue;
            $d = fin_ledger_delta($r, $fid);
            if ($d === 0) continue;
            if (in_array($r['type'], ['expense', 'draw'], true)) $spend += -$d;
            elseif ($d > 0) $in += $d; else $out += -$d;
        }
        return ['in' => $in, 'out' => $out, 'spend' => $spend];
    };
    $before = function ($m) use ($month) { return $m >= FIN_START && $m < $month; };
    $inMonth = function ($m) use ($month) { return $m === $month; };

    // summary
    $mine = array_values(array_filter($events, function ($ev) use ($month) { return $ev['month'] === $month; }));
    $sum = ['income' => 0, 'directCosts' => 0, 'expertShares' => 0, 'sourceShares' => 0, 'grossProfit' => 0, 'overhead' => 0];
    foreach ($mine as $ev) { $sum['income'] += $ev['income']; $sum['directCosts'] += $ev['cost']; $sum['expertShares'] += $ev['expert']; $sum['sourceShares'] += $ev['source']; $sum['grossProfit'] += $ev['profit']; }
    foreach ($ledger as $r) if ($r['type'] === 'expense' && fin_month((string) $r['date']) === $month) $sum['overhead'] += (int) $r['amount'];
    $sum['netProfit'] = $sum['grossProfit'] - $sum['overhead'];

    // funds
    $fundRows = [];
    foreach ($funds as $f) {
        $fid = (string) $f['id'];
        $lb = $ledgerSum($fid, $before);
        $opening = $share($fid, $before) + $lb['in'] - $lb['out'] - $lb['spend'];
        $lm = $ledgerSum($fid, $inMonth);
        $sh = $share($fid, $inMonth);
        $target = (int) ($f['target'] ?? 0);
        $fundRows[] = ['id' => $fid, 'name' => (string) $f['name'], 'partner' => (string) ($f['partner'] ?? ''), 'active' => !fin_fund_off($f, $month), 'pct' => round(fin_fund_pct($funds, $fid, $month), 2),
            'opening' => $opening, 'share' => $sh, 'in' => $lm['in'], 'spend' => $lm['spend'], 'out' => $lm['out'], 'balance' => $opening + $sh + $lm['in'] - $lm['spend'] - $lm['out'],
            'target' => $target, 'shortfall' => max(0, $target - $sh)];
    }

    // experts: earned (this month, with deals), paid (payout rows), balance (all months to the end of this one)
    $ex = [];
    $touch = function ($u) use (&$ex, $users) { if (!isset($ex[$u])) $ex[$u] = ['userId' => $u, 'name' => (string) ($users[$u] ?? $u), 'earned' => 0, 'paid' => 0, 'earnedAll' => 0, 'paidAll' => 0, 'deals' => []]; };
    foreach ($events as $ev) foreach ($ev['experts'] as $u => $v) {
        if ($ev['month'] > $month) continue;
        $touch($u);
        $ex[$u]['earnedAll'] += $v;
        if ($ev['month'] === $month) { $ex[$u]['earned'] += $v; $ex[$u]['deals'][] = ['leadId' => $ev['leadId'], 'leadName' => $ev['leadName'], 'date' => $ev['date'], 'income' => $ev['income'], 'share' => $v]; }
    }
    foreach ($ledger as $r) {
        if ($r['type'] !== 'expert_payout' || ($r['userId'] ?? '') === '') continue;
        $m = fin_month((string) $r['date']);
        if ($m < FIN_START || $m > $month) continue;
        $touch((string) $r['userId']);
        $ex[$r['userId']]['paidAll'] += (int) $r['amount'];
        if ($m === $month) $ex[$r['userId']]['paid'] += (int) $r['amount'];
    }
    foreach ($ex as $u => $x) $ex[$u]['balance'] = $x['earnedAll'] - $x['paidAll'];

    // external sources (phase 5): the share earned (this month with its deals, and all months to this one), paid (source_payout rows), still owed
    $sources = [];
    $stouch = function ($id) use (&$sources, $data) { if (!isset($sources[$id])) $sources[$id] = ['sourceId' => $id, 'name' => (string) (($data['sources'] ?? [])[$id] ?? $id), 'earned' => 0, 'paid' => 0, 'earnedAll' => 0, 'paidAll' => 0, 'deals' => []]; };
    foreach ($events as $ev) foreach ($ev['sources'] as $sid => $v) {
        if ($ev['month'] > $month) continue;
        $stouch($sid);
        $sources[$sid]['earnedAll'] += $v;
        if ($ev['month'] === $month) { $sources[$sid]['earned'] += $v; $sources[$sid]['deals'][] = ['leadId' => $ev['leadId'], 'leadName' => $ev['leadName'], 'date' => $ev['date'], 'income' => $ev['income'], 'share' => $v]; }
    }
    foreach ($ledger as $r) {
        if ($r['type'] !== 'source_payout' || ($r['sourceId'] ?? '') === '') continue;
        $m = fin_month((string) $r['date']);
        if ($m < FIN_START || $m > $month) continue;
        $stouch((string) $r['sourceId']);
        $sources[$r['sourceId']]['paidAll'] += (int) $r['amount'];
        if ($m === $month) $sources[$r['sourceId']]['paid'] += (int) $r['amount'];
    }
    foreach ($sources as $k => $x) $sources[$k]['balance'] = $x['earnedAll'] - $x['paidAll'];

    // partners: contributions, draws, net still owed (all months to the end of this one; no automatic repayment)
    $partners = [];
    foreach ($funds as $f) if (!empty($f['partner'])) $partners[(string) $f['partner']] = ['partner' => (string) $f['partner'], 'contributions' => 0, 'draws' => 0];
    foreach ($ledger as $r) {
        $p = (string) ($r['partner'] ?? '');
        $m = fin_month((string) $r['date']);
        $paidBy = $r['type'] === 'expense' ? trim((string) ($r['paidBy'] ?? '')) : ''; // a partner paid a company expense: the company owes him that
        if ($paidBy !== '' && $m >= FIN_START && $m <= $month) {
            if (!isset($partners[$paidBy])) $partners[$paidBy] = ['partner' => $paidBy, 'contributions' => 0, 'draws' => 0];
            $partners[$paidBy]['contributions'] += (int) $r['amount'];
            continue;
        }
        if ($p === '' || $m < FIN_START || $m > $month || !in_array($r['type'], ['contribution', 'draw'], true)) continue;
        if (!isset($partners[$p])) $partners[$p] = ['partner' => $p, 'contributions' => 0, 'draws' => 0];
        $partners[$p][$r['type'] === 'contribution' ? 'contributions' : 'draws'] += (int) $r['amount'];
    }
    foreach ($partners as $k => $p) $partners[$k]['owed'] = $p['contributions'] - $p['draws'];

    // receivables
    $recv = [];
    foreach ($data['leads'] as $l) {
        $r = fin_receivable($l, $items, (string) $data['today']);
        if ($r && $r['remaining'] > 0) $recv[] = $r + ['leadId' => (string) $l['id'], 'leadName' => (string) (($l['name'] ?? '') ?: 'لید'), 'owner' => (string) ($l['assignedToName'] ?? '')];
    }

    // deals of the month (one row per lead)
    $byLead = [];
    foreach ($mine as $ev) {
        $k = $ev['leadId'];
        if (!isset($byLead[$k])) $byLead[$k] = ['leadId' => $k, 'leadName' => $ev['leadName'], 'kind' => $ev['kind'], 'income' => 0, 'expert' => 0, 'source' => 0, 'cost' => 0, 'profit' => 0];
        foreach (['income', 'expert', 'source', 'cost', 'profit'] as $f) $byLead[$k][$f] += $ev[$f];
    }

    // held deposits (امانی) at the end of the month: apart from income and the funds
    $held = ['count' => 0, 'total' => 0, 'list' => []];
    foreach ($data['leads'] as $l) {
        $hv = fin_held($l, $month);
        if ($hv <= 0) continue;
        $held['count']++; $held['total'] += $hv;
        $held['list'][] = ['leadId' => (string) $l['id'], 'leadName' => (string) (($l['name'] ?? '') ?: 'لید'), 'amount' => $hv];
    }

    return ['month' => $month, 'summary' => $sum, 'held' => $held, 'funds' => $fundRows, 'experts' => array_values($ex), 'sources' => array_values($sources), 'partners' => array_values($partners),
        'receivables' => ['total' => array_sum(array_column($recv, 'remaining')), 'late' => count(array_filter($recv, function ($r) { return $r['late']; })), 'list' => $recv],
        'deals' => array_values($byLead)];
}

// ---------- storage (kv + one table) ----------
function fin_funds(): array
{
    $f = kv_get('fin_funds');
    if (is_array($f) && $f) return array_values($f);
    $seed = [['f1', 'تبلیغات', 15, ''], ['f2', 'اجاره دفتر', 10, ''], ['f3', 'رشد و توسعه', 15, ''], ['f4', 'کامران فضلی', 30, 'کامران فضلی'], ['f5', 'سعید نوری', 30, 'سعید نوری']];
    return array_map(function ($s) { return ['id' => $s[0], 'name' => $s[1], 'pct' => $s[2], 'pctHist' => [['from' => FIN_START, 'pct' => $s[2]]], 'target' => 0, 'partner' => $s[3], 'retiredFrom' => '']; }, $seed);
}

/** The expert pct history of each user: { userId: [{from, pct}] }; seed: parsa 30, ghavami 15, others 0. */
function fin_expert_pcts(): array
{
    $s = kv_get('expert_pct');
    if (is_array($s)) return $s;
    $out = [];
    foreach (users_all() as $u) {
        $un = mb_strtolower((string) $u['username']);
        if ($un === 'parsa') $out[$u['id']] = [['from' => FIN_START, 'pct' => 30]];
        if ($un === 'ghavami') $out[$u['id']] = [['from' => FIN_START, 'pct' => 15]];
    }
    return $out;
}

function fin_pct_of(array $hist): callable
{
    return function (string $uid, string $m) use ($hist): float {
        $best = null;
        foreach ((array) ($hist[$uid] ?? []) as $h) if (is_array($h) && (string) $h['from'] <= $m && ($best === null || strcmp((string) $h['from'], (string) $best['from']) >= 0)) $best = $h;
        return $best ? (float) $best['pct'] : 0.0;
    };
}

function fin_this_month(): string { return fin_month(jalali_date(now_ms())); }

function fin_ledger_table(): void
{
    static $done = false;
    if ($done) return;
    $text = RADYAB_DB_DRIVER === 'sqlite' ? 'TEXT' : 'LONGTEXT';
    $engine = RADYAB_DB_DRIVER === 'sqlite' ? '' : ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';
    db()->exec("CREATE TABLE IF NOT EXISTS radyab_ledger (id VARCHAR(16) PRIMARY KEY, month VARCHAR(7) NOT NULL, rec $text NOT NULL)$engine");
    $done = true;
}

function fin_ledger(): array
{
    fin_ledger_table();
    $out = [];
    foreach (db()->query('SELECT rec FROM radyab_ledger ORDER BY month ASC, id ASC')->fetchAll() as $r) { $v = jdec($r['rec']); if (is_array($v)) $out[] = $v; }
    usort($out, function ($a, $b) { return strcmp((string) $a['date'], (string) $b['date']) ?: ((int) ($a['at'] ?? 0) <=> (int) ($b['at'] ?? 0)); });
    return $out;
}

function fin_ledger_clean(array $b, array $base): array
{
    $r = $base;
    foreach (['type', 'fundId', 'toFundId', 'userId', 'sourceId', 'partner', 'paidBy', 'cat', 'desc'] as $k) if (array_key_exists($k, $b)) $r[$k] = mb_substr(trim((string) $b[$k]), 0, $k === 'desc' ? 300 : 60);
    if (array_key_exists('amount', $b)) {
        $r['amount'] = fin_amount($b['amount']);
        if ($r['amount'] === null) throw new CrmError('مبلغ را فقط با رقم بنویسید (بدون اعشار و حرف).');
    }
    if (array_key_exists('date', $b)) $r['date'] = fin_date($b['date']);
    if (!in_array($r['type'] ?? '', FIN_LEDGER_TYPES, true)) throw new CrmError('نوع ردیف را انتخاب کنید.');
    if ((int) ($r['amount'] ?? 0) <= 0) throw new CrmError('مبلغ را فقط با رقم بنویسید و بیشتر از صفر باشد.');
    if (($r['date'] ?? '') === '') throw new CrmError('تاریخ باید مثل ۱۴۰۵/۰۹/۱۶ باشد.');
    if (fin_month($r['date']) < FIN_START) throw new CrmError('این تاریخ قبل از شروع حساب‌هاست؛ از ۱۴۰۵/۰۹/۰۱ به بعد وارد کنید.');
    $ids = array_map(function ($f) { return (string) $f['id']; }, fin_funds());
    $t = $r['type'];
    if ($t !== 'expert_payout' && $t !== 'source_payout' && !in_array($r['fundId'] ?? '', $ids, true)) throw new CrmError('صندوق را انتخاب کنید.');
    if ($t === 'transfer' && (!in_array($r['toFundId'] ?? '', $ids, true) || $r['toFundId'] === $r['fundId'])) throw new CrmError('صندوق مقصد را انتخاب کنید؛ مقصد نباید با مبدأ یکی باشد.');
    if ($t === 'expert_payout' && (($r['userId'] ?? '') === '' || !user_by_id((string) $r['userId']))) throw new CrmError('کارشناس را انتخاب کنید.');
    if ($t === 'source_payout' && !in_array((string) ($r['sourceId'] ?? ''), array_column(fin_sources(), 'id'), true)) throw new CrmError('منبع را انتخاب کنید.');
    if (($t === 'draw' || $t === 'contribution') && trim((string) ($r['partner'] ?? '')) === '') throw new CrmError('شریک را انتخاب کنید.');
    if ($t !== 'draw' && $t !== 'contribution') unset($r['partner']); // only a draw / contribution belongs to a partner
    if ($t === 'expense') {
        $pb = trim((string) ($r['paidBy'] ?? ''));
        $known = array_map(function ($f) { return (string) ($f['partner'] ?? ''); }, fin_funds());
        $r['paidBy'] = in_array($pb, $known, true) ? $pb : ''; // '' = the company fund paid
    } else unset($r['paidBy']);
    if ($t !== 'transfer') unset($r['toFundId']);
    if ($t !== 'expert_payout') unset($r['userId']);
    if ($t === 'expert_payout' || $t === 'source_payout') $r['fundId'] = '';
    if ($t !== 'source_payout') unset($r['sourceId']);
    if (!in_array($r['cat'] ?? '', FIN_LEDGER_CATS, true)) $r['cat'] = $t === 'expense' ? 'سایر' : '';
    return $r;
}

function fin_ledger_save(array $r, bool $new): void
{
    fin_ledger_table();
    dash_cache_drop();
    if ($new) db()->prepare('INSERT INTO radyab_ledger (id, month, rec) VALUES (?, ?, ?)')->execute([$r['id'], fin_month($r['date']), jenc($r)]);
    else db()->prepare('UPDATE radyab_ledger SET month = ?, rec = ? WHERE id = ?')->execute([fin_month($r['date']), jenc($r), $r['id']]);
}

/** Everything the report needs, from the database. */
function fin_data(): array
{
    $users = [];
    foreach (users_all() as $u) $users[$u['id']] = $u['name'];
    $leads = array_values(array_filter(leads_all(), function ($l) { return !in_array($l['type'] ?? 'buyer', ['seller', 'partner'], true); }));
    // a case with its own ledger has ONE money source: its lead's payments are left out of every report (never counted twice)
    $pctOf = fin_pct_of(fin_expert_pcts()); $srcPctOf = fin_src_pct_of(); $caseEvents = []; $skip = [];
    foreach (case_ledger_on_cases() as $cs) {
        $lead = $cs['leadId'] !== '' ? lead_load($cs['leadId']) : null;
        if ($cs['leadId'] !== '') $skip[$cs['leadId']] = true;
        $rows = case_ledger_rows($cs['id']);
        $m = fin_this_month();
        foreach ($rows as $q) if ($q['kind'] === 'commission_in' && $q['status'] === 'confirmed') { $m = fin_month((string) $q['date']); break; }
        $srcId = $lead ? (string) ($lead['leadSource'] ?? '') : '';
        $rates = $lead ? fin_expert_rates($lead, $m, $pctOf) : [];
        $sr = $srcId !== '' ? max(0.0, (float) $srcPctOf($srcId, $m)) / 100 : 0.0;
        foreach (case_income_events($rows, $rates, $sr, $srcId) as $ev) if ($ev['month'] >= FIN_START) $caseEvents[] = $ev + ['leadId' => $cs['id'], 'leadName' => $cs['name'] !== '' ? $cs['name'] : 'پرونده', 'kind' => 'case'];
    }
    $leads = array_values(array_filter($leads, function ($l) use ($skip) { return !isset($skip[(string) $l['id']]); }));
    return ['caseEvents' => $caseEvents, 'leads' => $leads, 'items' => pay_settings()['items'], 'funds' => fin_funds(), 'pctOf' => fin_pct_of(fin_expert_pcts()), 'srcPctOf' => fin_src_pct_of(), 'sources' => array_column(fin_sources(), 'name', 'id'), 'ledger' => fin_ledger(), 'users' => $users, 'today' => jalali_date(now_ms())];
}

function fin_receivable_of(array $lead): ?array { return fin_receivable($lead, pay_settings()['items'], jalali_date(now_ms())); }

// ---------- external lead sources (phase 5): a name, an optional phone, an active flag and a month-bound pct history like the experts' ----------
/** [{id, name, phone, active, pctHist:[{from, pct}]}] */
function fin_sources(): array
{
    $s = kv_get('lead_sources');
    return is_array($s) ? array_values(array_filter($s, 'is_array')) : [];
}

/** The pct of a source in a month (0..100): the newest history entry that started by then; none = 0 (so nothing changes until a pct is set). */
function fin_src_pct_of(?array $list = null): callable
{
    $by = [];
    foreach ($list ?? fin_sources() as $x) $by[(string) $x['id']] = is_array($x['pctHist'] ?? null) ? $x['pctHist'] : [];
    return function (string $id, string $m) use ($by): float {
        $best = null;
        foreach ((array) ($by[$id] ?? []) as $h) if (is_array($h) && (string) $h['from'] <= $m && ($best === null || strcmp((string) $h['from'], (string) $best['from']) >= 0)) $best = $h;
        return $best ? (float) $best['pct'] : 0.0;
    };
}

/** Save the sources: a pct change is recorded from this month on (the history keeps the past); removing is «inactive» (a source with deals is never deleted). */
function fin_sources_save(array $list): array
{
    $now = fin_this_month();
    $old = [];
    foreach (fin_sources() as $x) $old[(string) $x['id']] = $x;
    $out = []; $names = [];
    foreach (array_slice($list, 0, 50) as $x) {
        if (!is_array($x)) continue;
        $id = preg_match('/^[a-z0-9]{1,12}$/', (string) ($x['id'] ?? '')) && isset($old[(string) $x['id']]) ? (string) $x['id'] : 's' . rand_id(4);
        $name = mb_substr(trim((string) ($x['name'] ?? '')), 0, 60);
        if ($name === '') throw new CrmError('نام منبع را بنویسید.');
        if (isset($names[mb_strtolower($name)])) throw new CrmError('نام منبع تکراری است: ' . $name);
        $names[mb_strtolower($name)] = true;
        $pct = (float) fin_digits((string) ($x['pct'] ?? 0));
        if ($pct < 0 || $pct > 100) throw new CrmError('درصد منبع باید بین ۰ و ۱۰۰ باشد.');
        $f = $old[$id] ?? ['id' => $id, 'pctHist' => []];
        $f['name'] = $name;
        $ph = trim((string) ($x['phone'] ?? ''));
        $f['phone'] = $ph === '' ? '' : lead_phone_key($ph);
        if ($ph !== '' && $f['phone'] === '') throw new CrmError('شمارهٔ منبع درست نیست.');
        $f['active'] = !array_key_exists('active', $x) || !empty($x['active']);
        if (abs(fin_src_pct_of([$f])($id, $now) - $pct) > 0.0001) {
            $hist = array_values(array_filter((array) $f['pctHist'], function ($h) use ($now) { return (string) $h['from'] !== $now; }));
            $hist[] = ['from' => $now, 'pct' => $pct];
            usort($hist, function ($a, $b) { return strcmp((string) $a['from'], (string) $b['from']); });
            $f['pctHist'] = $hist;
        }
        $out[] = $f;
    }
    foreach ($old as $id => $x) if (!in_array($id, array_column($out, 'id'), true)) { $x['active'] = false; $out[] = $x; } // left out of the list = switched off, never lost
    kv_set('lead_sources', $out);
    return $out;
}

function fin_sources_public(): array
{
    $now = fin_this_month();
    $pf = fin_src_pct_of();
    return array_map(function ($x) use ($now, $pf) { return ['id' => (string) $x['id'], 'name' => (string) $x['name'], 'phone' => (string) ($x['phone'] ?? ''), 'active' => !empty($x['active']), 'pct' => $pf((string) $x['id'], $now), 'hist' => $x['pctHist'] ?? []]; }, fin_sources());
}

/** id + name + active only (no pct): for the lead form of who may assign. */
function fin_sources_brief(): array
{
    return array_map(function ($x) { return ['id' => (string) $x['id'], 'name' => (string) $x['name'], 'active' => !empty($x['active'])]; }, fin_sources());
}

// ---------- trade data on a lead (finance.edit) ----------
function fin_trade_set(string $id, array $b): array
{
    $now = now_ms();
    [, $saved] = lead_mutate($id, function (&$rec) use ($b, $now) {
        if (($rec['type'] ?? '') === 'seller') return 'برای فروشنده پرداخت و معامله ثبت نمی‌شود.';
        foreach (['finalPrice', 'reducedAmount'] as $mk) if (array_key_exists($mk, $b)) {
            $v = fin_amount($b[$mk]);
            if ($v === null) return 'مبلغ را فقط با رقم بنویسید (بدون اعشار و حرف).';
            $rec[$mk] = $v;
        }
        if (array_key_exists('saleDate', $b)) { $d = fin_date($b['saleDate']); if ($d === '' && trim((string) $b['saleDate']) !== '') return 'تاریخ مبایعه‌نامه را به شکل ۱۴۰۵/۰۹/۱۶ بنویسید.'; $rec['saleDate'] = $d; }
        if (empty($rec['saleDate']) && !empty($rec['finalPrice'])) $rec['saleDate'] = jalali_date($now); // the sale date defaults to today
        if (array_key_exists('directCosts', $b)) {
            $list = [];
            foreach (array_slice(is_array($b['directCosts']) ? $b['directCosts'] : [], 0, 30) as $c) {
                if (!is_array($c)) continue;
                $amt = fin_amount($c['amount'] ?? 0);
                if ($amt === null) return 'مبلغ هزینه را فقط با رقم بنویسید.';
                if ($amt <= 0) continue;
                $list[] = ['title' => mb_substr(trim((string) ($c['title'] ?? '')), 0, 80), 'amount' => $amt, 'date' => fin_date($c['date'] ?? '') ?: jalali_date($now)];
            }
            $rec['directCosts'] = $list;
        }
        if (array_key_exists('expertSplit', $b)) {
            if (!is_array($b['expertSplit']) || !$b['expertSplit']) unset($rec['expertSplit']);
            else {
                $sp = []; $tot = 0;
                foreach (array_slice($b['expertSplit'], 0, 6) as $s) {
                    $uid = (string) ($s['userId'] ?? ''); $p = (float) fin_digits((string) ($s['pct'] ?? 0));
                    if ($uid === '' || $p <= 0) continue;
                    if (!user_by_id($uid)) return 'کارشناس پیدا نشد.';
                    $sp[] = ['userId' => $uid, 'pct' => $p]; $tot += $p;
                }
                if ($sp && abs($tot - 100) > 0.001) return 'جمع درصدهای تقسیم کارشناس باید ۱۰۰ باشد.';
                if ($sp) $rec['expertSplit'] = $sp; else unset($rec['expertSplit']);
            }
        }
        lead_note_add($rec, 'اطلاعات معامله ثبت شد', $now);
        return null;
    });
    act_log('lead_trade', (string) (($saved['name'] ?? '') ?: 'لید'), 'قیمت نهایی ' . fa_num((int) ($saved['finalPrice'] ?? 0)));
    return $saved;
}

/** «تسویه شد»: only with nothing owed, or as «تسویهٔ دستی» confirmed by a manager. */
function fin_settle(string $id, bool $manual): array
{
    $now = now_ms();
    [, $saved] = lead_mutate($id, function (&$rec) use ($manual, $now) {
        if (($rec['type'] ?? '') === 'seller') return 'برای فروشنده پرداخت و معامله ثبت نمی‌شود.';
        if (!fin_is_deal($rec)) return 'اول قیمت نهایی و مبایعه‌نامه را در بخش «معامله» ثبت کنید.';
        $r = fin_receivable_of($rec);
        if ($r && $r['remaining'] > 0 && !$manual) return 'هنوز ' . fa_num($r['remaining']) . ' تومان طلب مانده؛ برای بستن، «تسویهٔ دستی» را تأیید کنید.';
        if ($r && $r['remaining'] > 0) { $rec['manualSettled'] = true; $rec['manualSettledAt'] = $now; }
        $rec['stage'] = 'settled';
        lead_note_add($rec, $manual && $r && $r['remaining'] > 0 ? 'تسویهٔ دستی (' . fa_num($r['remaining']) . ' تومان بخشیده/جداگانه)' : 'تسویه شد', $now);
        return null;
    });
    act_log('lead_settle', (string) (($saved['name'] ?? '') ?: 'لید'), $manual ? 'دستی' : '');
    return $saved;
}

/** The stage gate of a patch (lead_guard_patch): sale needs the trade data; settled needs nothing owed. */
function fin_stage_gate(array $rec, string $to): void
{
    if (in_array($to, FIN_DEAL_STAGES, true) && !in_array($rec['stage'] ?? 'new', FIN_DEAL_STAGES, true)) {
        if ((int) ($rec['finalPrice'] ?? 0) <= 0) throw new CrmError('برای مرحلهٔ «مبایعه‌نامه» قیمت نهایی را در بخش «معامله» ثبت کنید.');
        if (in_array('reducedAmount', fin_billed($rec, pay_settings()['items'])['missing'], true)) throw new CrmError('یکی از خدمات درصدی از «مبلغ کاهش‌یافته» است؛ آن را در بخش «معامله» ثبت کنید.');
    }
    if ($to === 'settled' && ($rec['stage'] ?? '') !== 'settled') {
        $r = fin_receivable_of($rec);
        if ($r && $r['remaining'] > 0 && empty($rec['manualSettled'])) throw new CrmError('هنوز ' . fa_num($r['remaining']) . ' تومان طلب مانده؛ تسویه را از بخش «معامله» بزنید.');
    }
}

/** The finance numbers of one lead for its drawer (finance.view). */
function fin_lead_view(string $id): array
{
    $l = lead_load($id);
    if (!$l || !lead_can_see($l)) throw new CrmError('این لید پیدا نشد.');
    $items = pay_settings()['items'];
    $d = fin_deal($l, $items, fin_pct_of(fin_expert_pcts()), fin_src_pct_of());
    return ['billed' => fin_billed($l, $items), 'receivable' => fin_receivable_of($l), 'deal' => $d,
        'trade' => ['finalPrice' => (int) ($l['finalPrice'] ?? 0), 'reducedAmount' => (int) ($l['reducedAmount'] ?? 0), 'saleDate' => (string) ($l['saleDate'] ?? ''),
            'directCosts' => $l['directCosts'] ?? [], 'expertSplit' => $l['expertSplit'] ?? null, 'manualSettled' => !empty($l['manualSettled'])]];
}

// ---------- settings (finance.settings) ----------
function fin_settings_public(): array
{
    $hist = fin_expert_pcts();
    $now = fin_this_month();
    $pctOf = fin_pct_of($hist);
    $users = [];
    foreach (users_all() as $u) $users[] = ['id' => $u['id'], 'name' => $u['name'], 'username' => $u['username'], 'active' => $u['active'], 'pct' => $pctOf($u['id'], $now), 'hist' => $hist[$u['id']] ?? []];
    $funds = fin_funds();
    foreach ($funds as $i => $f) $funds[$i]['pctNow'] = round(fin_fund_pct($funds, (string) $f['id'], $now), 2);
    return ['funds' => $funds, 'experts' => $users, 'month' => $now, 'start' => FIN_START, 'cats' => FIN_LEDGER_CATS];
}

/**
 * Save funds: a pct change is recorded from this month on (past months stay as they were); a new fund starts this
 * month; a deactivated fund leaves from this month. The pcts of the funds active now must add up to 100.
 */
function fin_funds_save(array $list): array
{
    $now = fin_this_month();
    $old = [];
    foreach (fin_funds() as $f) $old[(string) $f['id']] = $f;
    $out = [];
    foreach (array_slice($list, 0, 20) as $x) {
        if (!is_array($x)) continue;
        $id = preg_match('/^[a-z0-9]{1,12}$/', (string) ($x['id'] ?? '')) ? (string) $x['id'] : 'f' . rand_id(3);
        $name = mb_substr(trim((string) ($x['name'] ?? '')), 0, 60);
        if ($name === '') throw new CrmError('نام صندوق را بنویسید.');
        $pct = (float) fin_digits((string) ($x['pct'] ?? 0));
        if ($pct < 0 || $pct > 100) throw new CrmError('درصد صندوق باید بین ۰ و ۱۰۰ باشد.');
        $f = $old[$id] ?? ['id' => $id, 'pctHist' => [], 'retiredFrom' => ''];
        $f['name'] = $name;
        $f['target'] = max(0, (int) fin_digits((string) ($x['target'] ?? 0)));
        $f['partner'] = mb_substr(trim((string) ($x['partner'] ?? '')), 0, 60);
        $active = !array_key_exists('active', $x) || !empty($x['active']);
        if (!$active && empty($f['retiredFrom'])) $f['retiredFrom'] = $now;
        if ($active) $f['retiredFrom'] = '';
        if (abs(fin_fund_pct_raw($f, $now) - $pct) > 0.0001) {
            $hist = array_values(array_filter((array) $f['pctHist'], function ($h) use ($now) { return (string) $h['from'] !== $now; }));
            $hist[] = ['from' => $now, 'pct' => $pct];
            usort($hist, function ($a, $b) { return strcmp((string) $a['from'], (string) $b['from']); });
            $f['pctHist'] = $hist;
        }
        $f['pct'] = $pct;
        $out[] = $f;
    }
    $tot = 0.0;
    foreach ($out as $f) if (!fin_fund_off($f, $now)) $tot += fin_fund_pct_raw($f, $now);
    if (abs($tot - 100) > 0.001) throw new CrmError('جمع درصد صندوق‌های فعال باید ۱۰۰ باشد (الان ' . fa_num($tot) . ').');
    kv_set('fin_funds', $out);
    return $out;
}

/** An expert's pct from this month on (history kept). */
function fin_expert_pct_set(string $uid, $pct): void
{
    if (!user_by_id($uid)) throw new CrmError('کاربر پیدا نشد.');
    $p = (float) fin_digits((string) $pct);
    if ($p < 0 || $p > 100) throw new CrmError('درصد باید بین ۰ و ۱۰۰ باشد.');
    $hist = fin_expert_pcts();
    $now = fin_this_month();
    $h = array_values(array_filter((array) ($hist[$uid] ?? []), function ($x) use ($now) { return (string) $x['from'] !== $now; }));
    $h[] = ['from' => $now, 'pct' => $p];
    usort($h, function ($a, $b) { return strcmp((string) $a['from'], (string) $b['from']); });
    $hist[$uid] = $h;
    kv_set('expert_pct', $hist);
}

// ---------- the manager dashboard and «حساب من» (phase 3B; every money number comes from fin_report_data) ----------
/** Cards for a manager/partner (dash.manager): this month's fee income, open deals, conversion per expert, today's visits, late receivables, calls today. */
function fin_dashboard(): array
{
    $month = fin_this_month();
    $today = jalali_date(now_ms());
    $data = fin_data();
    $rep = fin_report_data($data, $month);
    $open = 0;
    foreach ($data['leads'] as $l) if (in_array($l['stage'] ?? '', ['sale', 'transfer'], true) && (int) ($l['finalPrice'] ?? 0) > 0) $open++;
    $perExpert = [];
    $row = function (string $uid, string $name) use (&$perExpert) { if (!isset($perExpert[$uid])) $perExpert[$uid] = ['userId' => $uid, 'name' => $name, 'leads' => 0, 'deals' => 0, 'percent' => 0, 'calls' => 0]; };
    foreach ($data['leads'] as $l) {
        $created = (int) ($l['createdAt'] ?? 0);
        if ($created > 0 && fin_month(jalali_date($created)) === $month) {
            $u = (string) ($l['assignedTo'] ?? ''); $row($u, (string) (($l['assignedToName'] ?? '') ?: $u));
            $perExpert[$u]['leads']++;
            if (in_array($l['stage'] ?? '', FIN_DEAL_STAGES, true)) $perExpert[$u]['deals']++;
        }
        foreach ((array) ($l['notes'] ?? []) as $n) {
            if (!is_array($n) || ($n['kind'] ?? '') !== 'call' || (int) ($n['t'] ?? 0) <= 0 || jalali_date((int) $n['t']) !== $today) continue;
            $by = (string) ($n['by'] ?? '');
            if ($by === '') continue;
            $row('n:' . $by, $by);
            $perExpert['n:' . $by]['calls']++;
        }
    }
    // the calls are counted by the name that wrote the note, the leads by the owner: join them by name
    $byName = [];
    foreach ($perExpert as $x) {
        $k = $x['name'];
        if (!isset($byName[$k])) $byName[$k] = ['name' => $k, 'leads' => 0, 'deals' => 0, 'percent' => 0, 'calls' => 0];
        foreach (['leads', 'deals', 'calls'] as $f) $byName[$k][$f] += $x[$f];
    }
    foreach ($byName as $k => $x) $byName[$k]['percent'] = $x['leads'] > 0 ? (int) round($x['deals'] * 100 / $x['leads']) : 0;
    $visits = 0;
    foreach (visit_rows("status = 'planned'") as $v) if (jalali_date((int) $v['at']) === $today) $visits++;
    return ['month' => $month, 'income' => $rep['summary']['income'], 'openDeals' => $open, 'experts' => array_values($byName),
        'visitsToday' => $visits, 'lateReceivables' => ['count' => $rep['receivables']['late'], 'total' => array_sum(array_column(array_filter($rep['receivables']['list'], function ($r) { return $r['late']; }), 'remaining'))]];
}

/**
 * The manager dashboard from the cache (kv «dash_manager»): cron.php rebuilds it every minute, any change to
 * a lead / visit / match / ledger row drops it, and it never lives past the day or 5 minutes. Same numbers as
 * fin_dashboard() + sm_summary(), but built once instead of by every open panel.
 */
function dash_manager_cached(bool $force = false): array
{
    $today = jalali_date(now_ms());
    if (!$force) {
        $c = kv_get('dash_manager');
        if (is_array($c) && ($c['day'] ?? '') === $today && now_ms() - (int) ($c['at'] ?? 0) < 300000 && is_array($c['data'] ?? null)) return $c['data'];
    }
    $data = fin_dashboard() + ['sellMatch' => sm_summary()];
    kv_set('dash_manager', ['day' => $today, 'at' => now_ms(), 'data' => $data]);
    return $data;
}

/**
 * «حساب من»: the statement of the SIGNED-IN user only. It takes no user id (a changed id in the address changes nothing):
 * his leads, the deals he earned from, the fee income of those, his share (by his own pct history), paid and still owed.
 */
function fin_mine(string $month): array
{
    $me = perm_user();
    if (!$me) throw new CrmError('وارد شوید.');
    $uid = (string) $me['id'];
    $data = fin_data();
    $rep = fin_report_data($data, $month);
    $mine = null;
    foreach ($rep['experts'] as $x) if ($x['userId'] === $uid) $mine = $x;
    $mine = $mine ?: ['earned' => 0, 'paid' => 0, 'earnedAll' => 0, 'paidAll' => 0, 'balance' => 0, 'deals' => []];
    $leads = ['total' => 0, 'open' => 0, 'new' => 0];
    foreach ($data['leads'] as $l) {
        if ((string) ($l['assignedTo'] ?? '') !== $uid) continue;
        $leads['total']++;
        if (!in_array($l['stage'] ?? 'new', LEAD_CLOSED_STAGES, true)) $leads['open']++;
        if ((int) ($l['createdAt'] ?? 0) > 0 && fin_month(jalali_date((int) $l['createdAt'])) === $month) $leads['new']++;
    }
    $hist = fin_expert_pcts();
    $pctNow = fin_pct_of($hist)($uid, $month);
    $ledgerRows = [];
    foreach ($data['ledger'] as $r) if ($r['type'] === 'expert_payout' && ($r['userId'] ?? '') === $uid && fin_month((string) $r['date']) >= FIN_START) $ledgerRows[] = ['date' => $r['date'], 'amount' => (int) $r['amount'], 'desc' => (string) ($r['desc'] ?? '')];
    $feeIncome = array_sum(array_column($mine['deals'], 'income'));
    return ['month' => $month, 'months' => fin_months(max(fin_this_month(), FIN_START)), 'name' => (string) $me['name'], 'leads' => $leads, 'deals' => $mine['deals'], 'dealsCount' => count($mine['deals']),
        'feeIncome' => $feeIncome, 'earned' => $mine['earned'], 'paid' => $mine['paid'], 'balance' => $mine['balance'], 'earnedAll' => $mine['earnedAll'], 'paidAll' => $mine['paidAll'],
        'pct' => $pctNow, 'pctHistory' => $hist[$uid] ?? [], 'payouts' => $ledgerRows];
}

// ---------- routes (/finance/…; the rules are in routes.php) ----------
function finance_route(string $path, string $method): void
{
    $month = fin_date(($_GET['month'] ?? '') . '/01') !== '' ? fin_month(fin_date($_GET['month'] . '/01')) : fin_this_month();
    if ($month < FIN_START) $month = FIN_START;
    if ($path === '/finance/report' && $method === 'GET') json_out(200, fin_report_data(fin_data(), $month) + ['months' => fin_months(max(fin_this_month(), FIN_START)), 'company' => pay_settings()['company']]);
    if ($path === '/finance/mine' && $method === 'GET') json_out(200, fin_mine($month));
    if ($path === '/finance/receivables' && $method === 'GET') { $r = fin_report_data(fin_data(), fin_this_month()); json_out(200, $r['receivables']); }
    if ($path === '/finance/experts' && $method === 'GET') { $r = fin_report_data(fin_data(), $month); json_out(200, ['month' => $month, 'months' => fin_months(max(fin_this_month(), FIN_START)), 'experts' => $r['experts']]); }
    if (preg_match('#^/finance/lead/(L[a-f0-9]{14})$#', $path, $m) && $method === 'GET') json_out(200, fin_lead_view($m[1]));
    if ($path === '/finance/ledger' && $method === 'GET') {
        $funds = fin_funds();
        $users = [];
        foreach (users_all() as $u) $users[] = ['id' => $u['id'], 'name' => $u['name']];
        $partners = array_values(array_unique(array_filter(array_map(function ($f) { return (string) ($f['partner'] ?? ''); }, $funds))));
        json_out(200, ['rows' => fin_ledger(), 'funds' => $funds, 'users' => $users, 'partners' => $partners, 'cats' => FIN_LEDGER_CATS, 'sources' => fin_sources_brief(), 'today' => jalali_date(now_ms()),
            'myPartner' => ($me = perm_user()) ? user_partner_of((string) $me['id']) : '']);
    }
    if ($path === '/finance/ledger' && $method === 'POST') {
        $r = fin_ledger_clean(body_json(10000), ['id' => rand_id(4), 'at' => now_ms(), 'by' => lead_actor_name()]);
        // the same row sent twice within ~15 s (a double click, a retry) has the same id: the second insert is refused
        $fp = $r; unset($fp['id'], $fp['at'], $fp['by']);
        $r['id'] = substr(md5(jenc($fp) . '|' . intdiv(now_ms(), 15000)), 0, 8);
        try { fin_ledger_save($r, true); } catch (Throwable $e) { json_out(409, ['error' => 'همین ردیف چند لحظه پیش ثبت شد (ثبت دوباره نشد).']); }
        act_log('ledger_add', $r['type'], fa_num($r['amount']) . ' — ' . $r['date'] . (($r['desc'] ?? '') !== '' ? ' — ' . $r['desc'] : ''));
        json_out(200, ['row' => $r]);
    }
    if (preg_match('#^/finance/ledger/([a-f0-9]{8})$#', $path, $m)) {
        $old = null;
        foreach (fin_ledger() as $r) if ($r['id'] === $m[1]) $old = $r;
        if (!$old) json_out(404, ['error' => 'این ردیف پیدا نشد.']);
        if ($method === 'DELETE') {
            fin_ledger_table();
            db()->prepare('DELETE FROM radyab_ledger WHERE id = ?')->execute([$m[1]]);
            dash_cache_drop();
            act_log('ledger_delete', $old['type'], fa_num($old['amount']) . ' — ' . $old['date']);
            json_out(200, ['ok' => true]);
        }
        if ($method === 'POST') {
            $r = fin_ledger_clean(body_json(10000), $old);
            fin_ledger_save($r, false);
            act_log('ledger_edit', $r['type'], fa_num($old['amount']) . ' → ' . fa_num($r['amount']) . ' — ' . $r['date']);
            json_out(200, ['row' => $r]);
        }
    }
    if ($path === '/finance/sources' && $method === 'GET') json_out(200, ['sources' => fin_sources_public(), 'month' => fin_this_month()]);
    if ($path === '/finance/sources' && $method === 'POST') {
        $b = body_json(40000);
        fin_sources_save(is_array($b['sources'] ?? null) ? $b['sources'] : []);
        act_log('settings_change', 'منبع‌های لید', '');
        json_out(200, ['sources' => fin_sources_public(), 'month' => fin_this_month()]);
    }
    if ($path === '/finance/settings' && $method === 'GET') json_out(200, fin_settings_public());
    if ($path === '/finance/settings' && $method === 'POST') {
        $b = body_json(40000);
        if (isset($b['funds']) && is_array($b['funds'])) { fin_funds_save($b['funds']); act_log('settings_change', 'صندوق‌ها', ''); }
        if (isset($b['expert']) && is_array($b['expert'])) { fin_expert_pct_set((string) ($b['expert']['userId'] ?? ''), $b['expert']['pct'] ?? 0); act_log('settings_change', 'درصد کارشناس', (string) ($b['expert']['userId'] ?? '') . ' ' . (string) ($b['expert']['pct'] ?? '')); }
        json_out(200, fin_settings_public());
    }
    json_out(404, ['error' => 'not found']);
}
