<?php
/*
 * Phase 4 — seller cars (leads of type «seller») matched to PAID, open buyers. The seller's car lives in the lead's
 * own `own` object ({model, keys, year, km, price, body, status}); nothing new is stored on the lead except that.
 * The rules mirror src/leadmatch.js (priceBand, year/km/exclude of `fits`); tests/match4.test.js compares priceBand with the JS.
 * One row per (buyer, seller) in radyab_matches: created once; a price drop of the car re-opens it as «new» once.
 * A seller never pays: no price list, prepay or finance entry (finance.php already leaves seller leads out of every report).
 */
declare(strict_types=1);

if (!defined('RADYAB')) { http_response_code(403); exit('Forbidden'); }

const SM_STATUS = ['new', 'seen', 'offered', 'dismissed'];
const SM_CAR_STATUS = ['available', 'reserved', 'sold', 'withdrawn'];

function sm_table(): void
{
    static $done = false;
    if ($done) return;
    $sqlite = RADYAB_DB_DRIVER === 'sqlite';
    $text = $sqlite ? 'TEXT' : 'LONGTEXT';
    $engine = $sqlite ? '' : ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';
    db()->exec("CREATE TABLE IF NOT EXISTS radyab_matches (id VARCHAR(40) PRIMARY KEY, buyer_id VARCHAR(32) NOT NULL, seller_id VARCHAR(32) NOT NULL, status VARCHAR(12) NOT NULL DEFAULT 'new', rec $text NOT NULL)$engine");
    $done = true;
}

function sm_rows(string $where = '', array $args = []): array
{
    sm_table();
    $st = db()->prepare('SELECT rec FROM radyab_matches' . ($where !== '' ? ' WHERE ' . $where : ''));
    $st->execute($args);
    $out = [];
    foreach ($st->fetchAll() as $r) { $v = jdec($r['rec']); if (is_array($v)) $out[] = $v; }
    return $out;
}

function sm_save(array $m, bool $new): void
{
    sm_table();
    dash_cache_drop();
    if ($new) db()->prepare('INSERT INTO radyab_matches (id, buyer_id, seller_id, status, rec) VALUES (?, ?, ?, ?, ?)')->execute([$m['id'], $m['buyerId'], $m['sellerId'], $m['status'], jenc($m)]);
    else db()->prepare('UPDATE radyab_matches SET status = ?, rec = ? WHERE id = ?')->execute([$m['status'], jenc($m), $m['id']]);
}

/** The price band of a buyer (same rule as NojaLeadMatch.priceBand): 2% of the top as tolerance, between 10M and 100M. */
function sm_band(array $w): array
{
    $max = max((float) ($w['priceMax'] ?? 0), 0.0);
    $min = max((float) ($w['priceMin'] ?? 0), 0.0);
    if ($max && $min > $max) { $t = $min; $min = $max; $max = $t; }
    if (!$max) return ['lo' => $min, 'hi' => null, 'tol' => 0.0];
    $tol = min(max(0.02 * $max, 10e6), 100e6);
    return ['lo' => max(($min ?: $max) - $tol, 0), 'hi' => $max + $tol, 'tol' => $tol];
}

function sm_year($y): ?int
{
    $y = (int) $y;
    if ($y <= 0) return null;
    return $y > 1700 ? $y - 621 : $y;
}

function sm_norm(string $s): string { return preg_replace('/\s+/u', '', mb_strtolower(trim($s))) ?? ''; }

/** A car that can be offered: a seller lead with a model and an asking price, still available. */
function sm_car_ok(array $l): bool
{
    if (($l['type'] ?? '') !== 'seller') return false;
    $o = is_array($l['own'] ?? null) ? $l['own'] : [];
    if (trim((string) ($o['model'] ?? '')) === '' || (int) ($o['price'] ?? 0) <= 0) return false;
    if (!in_array((string) ($o['status'] ?? 'available'), ['available'], true)) return false;
    return ($l['sellStage'] ?? '') !== 'sold';
}

/** A buyer who gets seller matches: his work has started (prepay confirmed or contract signed), he is still open, and he said what he wants. */
function sm_buyer_ok(array $l): bool
{
    if (($l['type'] ?? 'buyer') !== 'buyer' || !is_array($l['want'] ?? null)) return false;
    if (in_array($l['stage'] ?? 'new', LEAD_CLOSED_STAGES, true)) return false;
    return lead_is_paid($l);
}

/** The match score 1..100 of a car for a buyer, or null when it does not fit. */
function sm_score(array $buyer, array $car): ?int
{
    $w = $buyer['want'];
    $o = $car['own'];
    $price = (float) ($o['price'] ?? 0);
    $models = array_values(array_filter((array) ($w['models'] ?? []), function ($m) { return is_array($m) && trim((string) ($m['label'] ?? '')) !== ''; }));
    if (!$models && !(float) ($w['priceMax'] ?? 0)) return null; // nothing to match on
    $band = sm_band($w);
    if ($price < $band['lo'] || ($band['hi'] !== null && $price > $band['hi'])) return null;
    $ownKeys = array_map('strval', (array) ($o['keys'] ?? []));
    $modelHit = false;
    if ($models) {
        foreach ($models as $m) {
            $keys = array_map('strval', (array) ($m['keys'] ?? []));
            if ($keys && $ownKeys) { if (array_intersect($keys, $ownKeys)) { $modelHit = true; break; } continue; }
            $a = sm_norm((string) $m['label']); $b = sm_norm((string) ($o['model'] ?? ''));
            if ($a !== '' && $b !== '' && (strpos($b, $a) !== false || strpos($a, $b) !== false)) { $modelHit = true; break; }
        }
        if (!$modelHit) return null;
    }
    foreach ((array) ($w['exclude'] ?? []) as $m) if (is_array($m) && $ownKeys && array_intersect(array_map('strval', (array) ($m['keys'] ?? [])), $ownKeys)) return null;
    $ys = sm_year($o['year'] ?? 0);
    if (!empty($w['yearMin']) && ($ys === null || $ys < sm_year($w['yearMin']))) return null;
    if (!empty($w['yearMax']) && ($ys === null || $ys > sm_year($w['yearMax']))) return null;
    if (!empty($w['kmMax']) && isset($o['km']) && $o['km'] !== null && (float) $o['km'] > (float) $w['kmMax']) return null;
    $bc = sm_norm((string) ($w['visitCity'] ?? '')); $sc = sm_norm((string) ($car['city'] ?? ''));
    if ($bc !== '' && $sc !== '' && $bc !== $sc) return null;
    $max = (float) ($w['priceMax'] ?? 0);
    $closeness = !$max || $price <= $max ? 30 : (int) round(30 * max(0, 1 - ($price - $max) / max($band['tol'], 1)));
    return min(100, ($models ? 50 : 30) + $closeness + (!empty($w['yearMin']) || !empty($w['yearMax']) ? 10 : 0) + (!empty($w['kmMax']) ? 10 : 0));
}

function sm_pair(array $buyer, array $car, int $now): void
{
    if (sm_score($buyer, $car) === null) return;
    $id = $buyer['id'] . '_' . $car['id'];
    $price = (int) $car['own']['price'];
    $row = sm_rows('id = ?', [$id])[0] ?? null;
    if (!$row) {
        $m = ['id' => $id, 'buyerId' => (string) $buyer['id'], 'sellerId' => (string) $car['id'], 'status' => 'new', 'price' => $price, 'at' => $now, 'notified' => false];
        try { sm_save($m, true); } catch (Throwable $e) { /* another request made it first */ }
        return;
    }
    if ($price < (int) ($row['price'] ?? 0) && empty($row['reopened'])) { // a price drop: «new» again, once
        $row['status'] = 'new'; $row['reopened'] = true; $row['price'] = $price; $row['at'] = $now; $row['notified'] = false;
        sm_save($row, false);
    } elseif ($price !== (int) ($row['price'] ?? 0)) { $row['price'] = $price; sm_save($row, false); }
}

/** Called after a lead is saved: a car that changed is matched with every open paid buyer; a buyer that changed with every car. Never breaks the save. */
function sm_on_lead(array $rec): void
{
    try {
        $isCar = ($rec['type'] ?? '') === 'seller';
        $isBuyer = ($rec['type'] ?? 'buyer') === 'buyer';
        if (!$isCar && !$isBuyer) return;
        if ($isCar && !sm_car_ok($rec)) return;
        if ($isBuyer && !sm_buyer_ok($rec)) return;
        $now = now_ms();
        foreach (leads_all() as $o) {
            if ($isCar && sm_buyer_ok($o)) sm_pair($o, $rec, $now);
            elseif ($isBuyer && sm_car_ok($o)) sm_pair($rec, $o, $now);
        }
    } catch (Throwable $e) { /* matching is extra; the lead is already saved */ }
}

/** What a match row looks like to the panel: the car without its owner's phone or name. */
function sm_view(array $row, array $buyer, array $car): array
{
    $o = $car['own'];
    return ['buyerId' => $row['buyerId'], 'sellerId' => $row['sellerId'], 'buyerName' => (string) (($buyer['name'] ?? '') ?: 'خریدار'), 'buyerOwner' => (string) ($buyer['assignedToName'] ?? ''),
        'status' => $row['status'], 'score' => sm_score($buyer, $car), 'at' => (int) $row['at'], 'reopened' => !empty($row['reopened']), 'visitId' => (string) ($row['visitId'] ?? ''),
        'car' => ['model' => (string) $o['model'], 'year' => $o['year'] ?? null, 'km' => $o['km'] ?? null, 'price' => (int) $o['price'], 'body' => (string) ($o['body'] ?? ''), 'city' => (string) ($car['city'] ?? ''), 'owner' => (string) ($car['assignedToName'] ?? '')]];
}

/** The live matches this user may see; filtered by buyer (his own leads for an expert) and optionally by one buyer or one car. */
function sm_list(string $buyerId = '', string $sellerId = ''): array
{
    $where = []; $args = [];
    if ($buyerId !== '') { $where[] = 'buyer_id = ?'; $args[] = $buyerId; }
    if ($sellerId !== '') { $where[] = 'seller_id = ?'; $args[] = $sellerId; }
    $out = []; $memo = [];
    $get = function (string $id) use (&$memo) { if (!array_key_exists($id, $memo)) $memo[$id] = lead_load($id); return $memo[$id]; };
    foreach (sm_rows(implode(' AND ', $where), $args) as $row) {
        $b = $get($row['buyerId']); $c = $get($row['sellerId']);
        if (!$b || !$c || !lead_can_see($b) || !sm_buyer_ok($b) || !sm_car_ok($c) || sm_score($b, $c) === null) continue;
        $out[] = sm_view($row, $b, $c);
    }
    usort($out, function ($a, $b) { return [$b['score'], $b['at']] <=> [$a['score'], $a['at']]; });
    return $out;
}

function sm_set_status(string $buyerId, string $sellerId, string $status): array
{
    if (!in_array($status, SM_STATUS, true)) throw new CrmError('وضعیت نامعتبر.');
    $b = lead_load($buyerId);
    if (!$b || !lead_can_see($b)) throw new CrmError('این لید پیدا نشد.');
    $row = sm_rows('id = ?', [$buyerId . '_' . $sellerId])[0] ?? null;
    if (!$row) throw new CrmError('این پیشنهاد پیدا نشد.');
    $row['status'] = $status;
    $row[$status . 'At'] = now_ms();
    $row['by'] = lead_actor_name();
    sm_save($row, false);
    act_log('seller_match', (string) (($b['name'] ?? '') ?: 'لید'), $status);
    return $row;
}

/** Numbers for the manager card: new today, offered today, visits made from a match today. */
function sm_summary(): array
{
    $today = jalali_date(now_ms());
    $new = 0; $offered = 0; $unseen = 0; $visits = 0;
    foreach (sm_rows() as $r) {
        if (jalali_date((int) ($r['at'] ?? 0)) === $today) $new++;
        if (!empty($r['offeredAt']) && jalali_date((int) $r['offeredAt']) === $today) $offered++;
        if (($r['status'] ?? '') === 'new') $unseen++;
    }
    foreach (visit_rows() as $v) if (($v['fromMatch'] ?? '') !== '' && jalali_date((int) ($v['createdAt'] ?? 0)) === $today) $visits++;
    return ['newToday' => $new, 'offeredToday' => $offered, 'unseen' => $unseen, 'visitsToday' => $visits];
}

/** One grouped message per expert per day for the matches nobody has been told about (the existing notify channel). */
function sm_tick(int $now): void
{
    try {
        $by = [];
        foreach (sm_rows() as $r) {
            if (!empty($r['notified']) || ($r['status'] ?? '') !== 'new') continue;
            $b = lead_load((string) $r['buyerId']); $c = lead_load((string) $r['sellerId']);
            if (!$b || !$c || !sm_buyer_ok($b) || !sm_car_ok($c) || sm_score($b, $c) === null || (string) ($b['assignedTo'] ?? '') === '') { $r['notified'] = true; sm_save($r, false); continue; }
            $by[(string) $b['assignedTo']][] = [$r, (string) (($b['name'] ?? '') ?: 'خریدار'), (string) $b['assignedToName']];
        }
        $day = jalali_date($now);
        foreach ($by as $uid => $list) {
            $names = array_values(array_unique(array_map(function ($x) { return $x[1]; }, $list)));
            $text = '🚗 ' . $list[0][2] . ': ' . fa_num(count($list)) . ' ماشین آمادهٔ فروش برای خریدارانت — ' . implode('، ', array_slice($names, 0, 5)) . (count($names) > 5 ? ' و…' : '');
            if (notify_send('match-' . $day . '-' . $uid, $text)) foreach ($list as $x) { $x[0]['notified'] = true; sm_save($x[0], false); }
        }
    } catch (Throwable $e) { /* the next minute tries again */ }
}

function sm_route(string $path, string $method): void
{
    if ($path === '/seller-matches' && $method === 'GET') {
        $b = (string) ($_GET['buyer'] ?? ''); $s = (string) ($_GET['seller'] ?? '');
        if ($s !== '') { $c = lead_load($s); if (!$c || !lead_can_see($c)) throw new CrmError('این لید پیدا نشد.'); }
        json_out(200, ['matches' => sm_list($b, $s)]);
    }
    if ($path === '/seller-matches/summary' && $method === 'GET') json_out(200, sm_summary());
    if (preg_match('#^/seller-matches/(L[a-f0-9]{14})/(L[a-f0-9]{14})$#', $path, $m) && $method === 'POST') {
        $b = body_json(2000);
        sm_set_status($m[1], $m[2], (string) ($b['status'] ?? ''));
        json_out(200, ['matches' => sm_list($m[1], $m[2])]);
    }
    json_out(404, ['error' => 'not found']);
}
