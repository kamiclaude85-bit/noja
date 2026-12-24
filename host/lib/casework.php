<?php
/**
 * «بخش مشتری» of an active case (پرونده فعال): what the customer wants (`want`, copied from the lead at «پرداخت شد»),
 * the state of every ad for this case, and the alerts for new ads. The matching itself is src/leadmatch.js (matchCase),
 * run by the bot (src/casebot.js) and by the panel: nothing of it is repeated here.
 *
 *   radyab_case_ads { case_id, token, state new|seen|ok|rejected, reason, checklist JSON, suggested, updated }  PK (case_id, token)
 * Ads are never deleted: a rejected ad stays here with its reason and can be restored (state back to «seen»).
 */
declare(strict_types=1);

if (!defined('RADYAB')) { http_response_code(403); exit('Forbidden'); }

const CASE_AD_STATES = ['new' => 'تازه', 'seen' => 'دیده‌شده', 'ok' => 'تأییدشده', 'rejected' => 'ردشده'];
const CASE_REJECT_REASONS = ['شاسی آسیب‌دیده', 'بیش از یک لکه رنگ', 'ضربهٔ صندوق', 'قیمت بالا', 'سایر'];
const CASE_WANT_KEYS = ['models', 'exclude', 'priceMin', 'priceMax', 'yearMin', 'yearMax', 'minYear', 'kmMax', 'trim', 'maxPaintedPanels', 'gearbox', 'colors', 'body', 'noBody', 'origin', 'noChinese', 'bodyCond', 'visitCity', 'cash'];
/** The steps of one ad's track, in order (the index is the stage index). 6 and 7 come with the purchase deposit (a later step). */
const CASE_TRACK = ['visited' => 1, 'proposed' => 2, 'approved' => 3, 'inspection_booked' => 4, 'inspection_done' => 5, 'deposit_paid' => 6, 'bought' => 7];
const CASE_TRACK_SETTABLE = ['visited', 'proposed', 'approved', 'inspection_booked', 'inspection_done', 'deposit_paid', 'bought'];
const CASE_TRACK_LABELS = ['visited' => 'بازدید شد', 'proposed' => 'به مشتری پیشنهاد شد', 'approved' => 'مشتری تأیید کرد', 'inspection_booked' => 'کارشناسی رزرو شد', 'inspection_done' => 'کارشناسی انجام شد', 'deposit_paid' => 'بیعانهٔ خرید پرداخت شد', 'bought' => 'خریده شد'];
const CASE_STAGE_ORDER = ['active', 'visit', 'inspect', 'sale', 'transfer'];
const CASE_SMS_GAP_MS = 3600000;      // at most one SMS an hour for a case
const CASE_HOURS = [8, 22];           // alerts by SMS only inside these hours (Tehran)

function case_ads_table(): void {
    static $done = false;
    if ($done) return;
    $sqlite = RADYAB_DB_DRIVER === 'sqlite';
    $text = $sqlite ? 'TEXT' : 'LONGTEXT';
    $engine = $sqlite ? '' : ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';
    $pdo0 = db();
    $pdo0->exec("CREATE TABLE IF NOT EXISTS radyab_case_ads (case_id VARCHAR(32) NOT NULL, token VARCHAR(40) NOT NULL, state VARCHAR(12) NOT NULL DEFAULT 'new', reason VARCHAR(60) NOT NULL DEFAULT '', checklist $text, suggested BIGINT NOT NULL DEFAULT 0, updated BIGINT NOT NULL DEFAULT 0, PRIMARY KEY (case_id, token))$engine");
    sms_columns($pdo0, $sqlite, 'radyab_case_ads', ['track' => $text, 'stage_idx' => 'INT NOT NULL DEFAULT 0']); // the track of each ad (step 1)
    $done = true;
}

/** Only the known keys, cleaned. maxPaintedPanels defaults to 1. */
function case_want_clean($w): array {
    $w = is_array($w) ? $w : [];
    $out = [];
    foreach (CASE_WANT_KEYS as $k) if (array_key_exists($k, $w)) $out[$k] = $w[$k];
    foreach (['priceMin', 'priceMax', 'yearMin', 'yearMax', 'minYear', 'kmMax'] as $k) if (isset($out[$k])) $out[$k] = max(0, (int) $out[$k]);
    foreach (['models', 'exclude'] as $k) if (isset($out[$k])) {
        $out[$k] = array_values(array_map(function ($m) { return ['label' => mb_substr((string) ($m['label'] ?? ''), 0, 80), 'keys' => array_values(array_map('strval', array_slice((array) ($m['keys'] ?? []), 0, 10)))]; }, array_slice(array_filter((array) $out[$k], 'is_array'), 0, 10)));
    }
    foreach (['trim', 'visitCity', 'gearbox', 'bodyCond'] as $k) if (isset($out[$k])) $out[$k] = mb_substr(trim((string) $out[$k]), 0, 80);
    $out['maxPaintedPanels'] = isset($out['maxPaintedPanels']) ? max(0, min(20, (int) $out['maxPaintedPanels'])) : 1;
    return $out;
}

/** Open cases the bot should look ads up for. A closed or deleted case is not here: its searches and alerts stop. */
function cases_open(): array {
    cases_table();
    $out = [];
    foreach (db()->query('SELECT rec, version, deleted FROM radyab_cases WHERE deleted = 0')->fetchAll() as $r) {
        $rec = case_row($r);
        if (!$rec || !empty($rec['isTest']) || ($rec['stage'] ?? 'active') === 'settled' || empty($rec['want']) || !is_array($rec['want'])) continue;
        $out[] = $rec;
    }
    return $out;
}

function case_feed(): array {
    $now = kv_get('case_runnow', []);
    $out = [];
    foreach (cases_open() as $c) {
        $out[] = ['id' => $c['id'], 'want' => case_want_clean($c['want']), 'runNow' => (int) ($now[$c['id']] ?? 0)];
    }
    return $out;
}

function case_ads_of(string $caseId): array {
    case_ads_table();
    $st = db()->prepare('SELECT token, state, reason, checklist, suggested, updated, track, stage_idx FROM radyab_case_ads WHERE case_id = ?');
    $st->execute([$caseId]);
    $out = [];
    foreach ($st->fetchAll() as $r) $out[$r['token']] = ['state' => $r['state'], 'reason' => $r['reason'], 'checklist' => jdec($r['checklist']) ?: new stdClass(), 'suggested' => (int) $r['suggested'], 'updated' => (int) $r['updated'], 'track' => jdec((string) ($r['track'] ?? '')) ?: new stdClass(), 'stageIdx' => (int) ($r['stage_idx'] ?? 0)];
    return $out;
}

/**
 * The inspection result of an ad's track. pass = approved; issues = has defects (the defects text is the note; the ad stays active, never shown as
 * approved); fail = rejected (the ad is rejected with a reason from the list, سایر when none). Old stored 'pass'/'fail' stay valid.
 * Pure: returns { entry, reject, reason }.
 */
function case_inspection_entry(array $b, array $e): array {
    $res = (string) ($b['result'] ?? '');
    if (!in_array($res, ['pass', 'issues', 'fail'], true)) throw new CrmError('نتیجهٔ کارشناسی را مشخص کن (تأیید، دارای ایراد یا رد).');
    $e['result'] = $res;
    $link = trim((string) ($b['link'] ?? ''));
    if ($link !== '' && !preg_match('#^https?://[^\s<>"\']{3,300}$#i', $link)) throw new CrmError('نشانی گزارش باید با http یا https شروع شود.');
    if ($link !== '') $e['link'] = $link;
    $reason = 'سایر';
    if ($res === 'fail') { $r = mb_substr(trim((string) ($b['reason'] ?? '')), 0, 60); if (in_array($r, CASE_REJECT_REASONS, true)) $reason = $r; }
    return ['entry' => $e, 'reject' => $res === 'fail', 'reason' => $reason];
}

/** One ad of one case: state, reason, checklist. Restoring a rejected ad = state «seen». */
function case_ad_set(string $caseId, array $b): array {
    case_ads_table();
    $rec = case_load($caseId);
    if (!$rec || !empty($rec['deletedAt'])) throw new CrmError('پرونده پیدا نشد.');
    $t = (string) ($b['token'] ?? '');
    if (!preg_match('/^[A-Za-z0-9_-]{4,40}$/', $t)) throw new CrmError('آگهی نامعتبر.');
    $cur = case_ads_of($caseId)[$t] ?? ['state' => 'new', 'reason' => '', 'checklist' => new stdClass(), 'suggested' => now_ms()];
    $state = isset($b['state']) ? (string) $b['state'] : $cur['state'];
    if (!isset(CASE_AD_STATES[$state])) throw new CrmError('وضعیت نامعتبر.');
    $reason = $state === 'rejected' ? mb_substr(trim((string) ($b['reason'] ?? $cur['reason'])), 0, 60) : '';
    if ($state === 'rejected' && !in_array($reason, CASE_REJECT_REASONS, true)) throw new CrmError('دلیل رد را از فهرست انتخاب کن.');
    $cl = (array) $cur['checklist'];
    if (is_array($b['checklist'] ?? null)) {
        $in = $b['checklist'];
        if (isset($in['painted'])) $cl['painted'] = max(0, min(20, (int) $in['painted']));
        foreach (['chassis', 'tray', 'trunk', 'impact'] as $k) if (isset($in[$k])) $cl[$k] = in_array($in[$k], ['ok', 'bad', ''], true) ? $in[$k] : '';
        if (isset($in['note'])) $cl['note'] = mb_substr(trim((string) $in['note']), 0, 500);
    }
    $now = now_ms();
    $track = (array) ($cur['track'] ?? []);
    if (isset($b['step'])) {
        $k = (string) $b['step'];
        if (!in_array($k, CASE_TRACK_SETTABLE, true)) throw new CrmError('این مرحله از مسیر آگهی هنوز ثبت‌شدنی نیست.');
        if ($state === 'rejected') throw new CrmError('این آگهی ردشده است؛ اول بازگردانی کن.');
        if (!empty($b['undo'])) {
            if ($k === 'bought') case_commission_withdraw($caseId, $t); // a confirmed commission cannot be taken back here
            unset($track[$k]);
        } else {
            $e = ['at' => $now, 'by' => lead_actor_name(), 'note' => mb_substr(trim((string) ($b['note'] ?? '')), 0, 300)];
            if ($k === 'inspection_done') {
                $ins = case_inspection_entry($b, $e);
                $e = $ins['entry'];
                if ($ins['reject']) { $state = 'rejected'; $reason = $ins['reason']; } // the expert rejected the car: the ad leaves the options
            }
            if ($k === 'bought') { // exactly one ad per case is bought; its agreed price makes the commission
                foreach (case_ads_of($caseId) as $ot => $oa) {
                    if ($ot !== $t && ($oa['state'] ?? '') !== 'rejected' && !empty(((array) ($oa['track'] ?? []))['bought'])) throw new CrmError('این پرونده قبلاً یک آگهی «خریده‌شده» دارد؛ هر پرونده فقط یکی.');
                }
                $price = fin_amount($b['price'] ?? 0);
                if ($price === null || $price <= 0) throw new CrmError('قیمت توافقی خرید را فقط با رقم بنویس.');
                $e['price'] = $price;
            }
            $track[$k] = $e;
        }
        if ($state === 'new') $state = 'seen';
    }
    $idx = 0;
    foreach ($track as $k => $_) $idx = max($idx, (int) (CASE_TRACK[$k] ?? 0));
    db()->prepare('REPLACE INTO radyab_case_ads (case_id, token, state, reason, checklist, suggested, updated, track, stage_idx) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        ->execute([$caseId, $t, $state, $reason, jenc($cl), (int) $cur['suggested'] ?: $now, $now, jenc($track), $idx]);
    case_sync_stage($caseId);
    if (isset($b['step']) && $b['step'] === 'bought' && empty($b['undo']) && !empty($rec['ledgerOn'])) case_commission_offer($caseId, $t, (int) $track['bought']['price']);
    act_log('case_ad', (string) ($rec['name'] ?: 'پرونده'), $t . ' ' . $state);
    return ['token' => $t, 'state' => $state, 'reason' => $reason, 'checklist' => $cl, 'updated' => $now, 'track' => $track, 'stageIdx' => $idx, 'derived' => case_track_stage(case_ads_of($caseId))];
}

/**
 * The case's stage from its ads: the furthest step of any ad that is not rejected. Pure (ads: token → { state, stageIdx }).
 * 0 → active; 1-3 (visited, proposed, approved) → visit; 4-5 (inspection) → inspect; 6 (deposit paid) → sale; 7 (bought) → transfer.
 * «settled» is never derived: it comes from the lead or from the owner.
 */
function case_track_stage(array $ads): string {
    $m = 0;
    foreach ($ads as $a) if (is_array($a) && ($a['state'] ?? '') !== 'rejected') $m = max($m, (int) ($a['stageIdx'] ?? 0));
    return $m >= 7 ? 'transfer' : ($m >= 6 ? 'sale' : ($m >= 4 ? 'inspect' : ($m >= 1 ? 'visit' : 'active')));
}

/** After a track change: the case moves forward to the derived stage (never back, never out of settled; a manual stage ahead stays). */
function case_sync_stage(string $caseId): void {
    try {
        $c = case_load($caseId);
        if (!$c || !empty($c['deletedAt']) || ($c['stage'] ?? '') === 'settled') return;
        $to = case_track_stage(case_ads_of($caseId));
        $from = array_search((string) ($c['stage'] ?? 'active'), CASE_STAGE_ORDER, true);
        $now = array_search($to, CASE_STAGE_ORDER, true);
        if ($from === false || $now === false || $now <= $from) return;
        $c['stage'] = $to;
        $c['notes'][] = ['id' => 'n' . now_ms() . rand_id(2), 't' => now_ms(), 'text' => 'مرحلهٔ پرونده از مسیر آگهی‌ها: ' . (CASE_STAGES[$to] ?? $to), 'by' => 'سیستم'];
        case_update($c, (int) $c['version']); // a clash: the next track change syncs it
    } catch (Throwable $e) { /* the track itself is saved */ }
}

function case_hour_ok(int $ms): bool {
    $h = (int) date('G', intdiv($ms, 1000));
    return $h >= CASE_HOURS[0] && $h < CASE_HOURS[1];
}

/**
 * The bot's matches: { at, matches: { caseId: { items: [{ t, f, inB }] } } }.
 * An ad new to the case is saved as «new» (never again if it is already there, whatever its state: a rejected ad stays rejected).
 * The first time a case is seen only its ads are noted (no alert for what was there). Later new, in-budget ads make ONE alert for
 * the case (panel: owner + responsible expert) and at most one SMS an hour to the owner.
 */
function case_matches_save(array $b): array {
    case_ads_table();
    $in = is_array($b['matches'] ?? null) ? $b['matches'] : [];
    $now = now_ms();
    $open = [];
    foreach (cases_open() as $c) $open[$c['id']] = $c;
    $seenCases = kv_get('case_seen', []);
    $smsAt = kv_get('case_sms_at', []);
    $made = 0;
    foreach (array_slice($in, 0, 500, true) as $id => $m) {
        $id = (string) $id;
        if (!isset($open[$id]) || !is_array($m)) continue;
        $have = case_ads_of($id);
        $fresh = [];
        $ins = db()->prepare('INSERT INTO radyab_case_ads (case_id, token, state, reason, checklist, suggested, updated) VALUES (?, ?, ?, ?, ?, ?, ?)');
        foreach (array_slice((array) ($m['items'] ?? []), 0, 200) as $it) {
            $t = is_array($it) ? (string) ($it['t'] ?? '') : '';
            if (!preg_match('/^[A-Za-z0-9_-]{4,40}$/', $t) || isset($have[$t])) continue;
            $first = empty($seenCases[$id]);
            $ins->execute([$id, $t, $first ? 'seen' : 'new', '', '{}', $now, $now]); // what was there at the start is not «new»
            if (!$first && !empty($it['inB'])) $fresh[] = $t;
        }
        $seenCases[$id] = $now;
        if (!$fresh) continue;
        $c = $open[$id];
        $name = (string) ($c['name'] ?: 'مشتری');
        $title = fa_num(count($fresh)) . ' آگهی تازه برای ' . $name;
        $url = '#/cases/' . $id;
        $lead = lead_load((string) ($c['leadId'] ?? ''));
        $users = [];
        $owner = user_by_id(PERM_OWNER_USER);
        if ($owner) $users[(string) $owner['id']] = $owner;
        if ($lead && !empty($lead['assignedTo'])) { $x = user_by_id((string) $lead['assignedTo']); if ($x && !empty($x['active'])) $users[(string) $x['id']] = $x; }
        foreach ($users as $u) {
            try { if (alerts_emit($u, 'case_ad', 'case_ad:' . $id . ':' . $fresh[0], $title, 'در بودجه و هنوز بررسی‌نشده', $url)) $made++; } catch (Throwable $e) { /* the panel alert is best-effort */ }
        }
        // one SMS an hour for the case, only in working hours, through the one door (test mode and blacklist apply)
        if (case_hour_ok($now) && $now - (int) ($smsAt[$id] ?? 0) >= CASE_SMS_GAP_MS) {
            $n = notify_settings();
            if ($n['sms']['mobile'] !== '' && $n['sms']['apiKey'] !== '') {
                if (notify_cap_full($n)) { notify_cap_hold($title); $smsAt[$id] = $now; continue; } // the owner's daily cap
                notify_count_add();
                $r = sms_send(['type' => 'case_alert', 'phone' => $n['sms']['mobile'], 'key' => $n['sms']['apiKey'], 'tpl' => 'line:' . (int) $n['sms']['line'],
                    'bulk' => ['line' => (int) $n['sms']['line'], 'text' => mb_substr($title . "\nردیاب", 0, 300)]]);
                $smsAt[$id] = $now; // a refused or test-mode try counts too: no flood
            }
        }
    }
    kv_set('case_seen', $seenCases);
    kv_set('case_sms_at', $smsAt);
    return ['ok' => true, 'alerts' => $made];
}

function casework_route(string $path, string $method): bool {
    if ($path === '/cases/pending-leads' && $method === 'GET') json_out(200, ['leads' => cases_pending_leads()]);
    if ($path === '/cases/handoff-bulk' && $method === 'POST') json_out(200, cases_handoff_bulk((array) (body_json(20000)['ids'] ?? [])));
    if (preg_match('#^/cases/(C[a-f0-9]{14})/undo$#', $path, $m) && $method === 'POST') json_out(200, case_undo($m[1]));
    if ($path === '/cases/match-feed' && $method === 'GET') {
        if (empty($_SERVER['HTTP_X_RADYAB_KEY'])) json_out(403, ['error' => 'فقط ربات']);
        json_out(200, ['cases' => case_feed(), 'now' => now_ms()]);
    }
    if ($path === '/cases/matches' && $method === 'POST') {
        if (empty($_SERVER['HTTP_X_RADYAB_KEY'])) json_out(403, ['error' => 'فقط ربات']);
        json_out(200, case_matches_save(body_json(5000000)));
    }
    if (preg_match('#^/cases/(C[a-f0-9]{14})/ads$#', $path, $m) && $method === 'GET') {
        $ads = case_ads_of($m[1]);
        json_out(200, ['ads' => $ads, 'states' => CASE_AD_STATES, 'reasons' => CASE_REJECT_REASONS, 'track' => CASE_TRACK_LABELS, 'settable' => CASE_TRACK_SETTABLE, 'derived' => case_track_stage($ads)]);
    }
    if (preg_match('#^/cases/(C[a-f0-9]{14})/ad$#', $path, $m) && $method === 'POST') {
        json_out(200, ['ad' => case_ad_set($m[1], body_json(20000))]);
    }
    if (preg_match('#^/cases/(C[a-f0-9]{14})/run-now$#', $path, $m) && $method === 'POST') {
        $x = kv_get('case_runnow', []);
        $x[$m[1]] = now_ms();
        kv_set('case_runnow', $x);
        json_out(200, ['ok' => true, 'at' => $x[$m[1]]]);
    }
    return false;
}

// ---------- automatic handoff: a lead whose prepayment is confirmed becomes a case (the lead stays open: «in a case») ----------
const CASE_UNDO_MS = 24 * 3600000;
const CASE_UNDO_REASON = 'برگشت به لید';

/** Tie an open lead to its case: out of the follow-up (lead_is_closed) but still the home of its money. */
function case_flag_lead(array &$lead, string $caseId, int $now): void {
    $lead['inCase'] = true;
    $lead['caseId'] = $caseId;
    $lead['handedAt'] = $lead['handedAt'] ?? $now;
    if (in_array($lead['stage'] ?? 'new', FIN_DEAL_STAGES, true)) $lead['inCaseFin'] = true; // already at the deal: its money is on the lead (flagged)
    unset($lead['nextCall'], $lead['callRetryAt'], $lead['nextWhy'], $lead['nextLabel']);
    if (!isset($lead['handedNoted'])) { lead_note_add($lead, 'پرونده فعال ساخته شد (تحویل خودکار).', $now); $lead['handedNoted'] = true; }
}

/**
 * Called when a lead becomes paid. Makes the case once (the same transaction, versions and retries as case_handoff), or
 * reopens the case an undo had soft-closed. Never for a seller, partner, deleted or closed lead. Null when nothing was done.
 */
function case_auto_handoff(string $leadId): ?array {
    cases_table();
    leads_table();
    case_ledger_table(); // DDL must not run inside the transaction below
    $now = now_ms();
    for ($try = 0; $try < 5; $try++) {
        $lead = lead_load($leadId);
        if (!$lead || !empty($lead['deleted']) || in_array($lead['type'] ?? 'buyer', ['seller', 'partner'], true) || lead_is_closed($lead) && empty($lead['inCase'])) return null;
        if (!lead_is_paid($lead)) return null;
        $existing = case_by_lead($leadId);
        $pdo = db();
        $pdo->beginTransaction();
        try {
            $created = false;
            $autoLedger = false;
            if ($existing) {
                $case = $existing;
                if (!empty($case['deletedAt'])) { // an undo closed it: the same case comes back with everything it had
                    foreach (['deletedAt', 'deletedBy', 'deleteReason', 'deleteNote'] as $k) unset($case[$k]);
                    $case['notes'][] = ['id' => 'n' . $now . rand_id(2), 't' => $now, 'text' => 'پرونده دوباره باز شد.', 'by' => lead_actor_name()];
                    $autoLedger = case_ledger_auto($case, $lead, $now);
                    $case = case_update($case, (int) $case['version']);
                    if (!$case) { $pdo->rollBack(); continue; }
                    if ($autoLedger) case_ledger_import_confirmed((string) $case['id'], $lead);
                }
            } else {
                $u = perm_user();
                $key = lead_phone_key($lead['phone'] ?? '');
                $st = (string) ($lead['stage'] ?? 'active');
                $case = ['id' => 'C' . rand_id(7), 'leadId' => $leadId, 'name' => (string) ($lead['name'] ?? ''),
                    'phone' => $key !== '' ? $key : (string) ($lead['phone'] ?? ''), 'source' => (string) ($lead['source'] ?? ''),
                    'stage' => isset(CASE_STAGES[$st]) && $st !== 'settled' ? $st : 'active', 'want' => case_want_clean($lead['want'] ?? []), 'auto' => true,
                    'notes' => [], 'createdAt' => $now, 'createdBy' => $u ? (string) $u['name'] : ''];
                $autoLedger = case_ledger_auto($case, $lead, $now);
                $pdo->prepare('INSERT INTO radyab_cases (id, lead_id, rec, version, created, deleted) VALUES (?, ?, ?, 1, ?, 0)')->execute([$case['id'], $leadId, jenc($case), $now]);
                $case['version'] = 1;
                if ($autoLedger) case_ledger_import_confirmed((string) $case['id'], $lead);
                $created = true;
            }
            if (empty($lead['inCase']) || ($lead['caseId'] ?? '') !== $case['id']) {
                $v = (int) $lead['version'];
                case_flag_lead($lead, (string) $case['id'], $now);
                if (!lead_update($lead, $v)) { $pdo->rollBack(); continue; } // somebody changed the lead: read it again
            }
            $pdo->commit();
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) $pdo->rollBack();
            if (!$existing && case_by_lead($leadId)) continue; // a second try got there first: the next round finds its case
            throw $e;
        }
        if ($created) act_log('case_handoff', (string) ($case['name'] ?: 'لید'), 'پرونده ' . $case['id'] . ' (خودکار)');
        return ['case' => $case, 'created' => $created, 'lead' => lead_load($leadId) ?: $lead];
    }
    return null;
}

/** After a payment is confirmed: the hand-off, then a panel alert (owner + the lead's expert). A failure never undoes the payment. */
function case_auto_after_pay(string $leadId): void {
    try {
        $r = case_auto_handoff($leadId);
        if (!$r || empty($r['created'])) return;
        $c = $r['case'];
        $users = [];
        $owner = user_by_id(PERM_OWNER_USER);
        if ($owner) $users[(string) $owner['id']] = $owner;
        $lead = $r['lead'];
        if (!empty($lead['assignedTo'])) { $x = user_by_id((string) $lead['assignedTo']); if ($x && !empty($x['active'])) $users[(string) $x['id']] = $x; }
        foreach ($users as $u) {
            try { alerts_emit($u, 'case_new', 'case_new:' . $c['id'], 'پروندهٔ تازه: ' . (($c['name'] ?? '') ?: 'مشتری'), 'پیش‌پرداخت تأیید شد و پرونده فعال ساخته شد', '#/cases?id=' . $c['id']); } catch (Throwable $e) { /* best effort */ }
        }
    } catch (Throwable $e) {
        try { err_record('php', 'تحویل خودکار پرونده نشد: ' . $e->getMessage(), 'case_auto_after_pay'); } catch (Throwable $e2) { /* the manual button remains */ }
    }
}

/**
 * «برگرداندن به لید», within 24 h of the handoff: the lead returns to the follow-up with its stage, the case is soft-closed
 * (notes, searches and ad states stay: the same case comes back if the lead is handed again).
 */
function case_undo(string $caseId): array {
    $case = case_load($caseId);
    if (!$case || !empty($case['deletedAt'])) throw new CrmError('پرونده پیدا نشد.');
    $now = now_ms();
    case_ledger_table(); // DDL must not run inside the transaction below
    for ($try = 0; $try < 5; $try++) {
        $lead = lead_load((string) $case['leadId']);
        if (!$lead) throw new CrmError('لید این پرونده پیدا نشد.');
        if ((string) ($lead['caseId'] ?? '') !== $caseId) throw new CrmError('این پرونده دیگر به این لید وصل نیست.');
        $at = (int) ($lead['handedAt'] ?? $case['createdAt'] ?? 0);
        if ($now - $at > CASE_UNDO_MS) throw new CrmError('بیش از ۲۴ ساعت گذشته؛ فقط حذف دستی ممکن است.');
        $v = (int) $lead['version'];
        if (($lead['stage'] ?? '') === 'handed') $lead['stage'] = (string) ($lead['prevStage'] ?? 'active');
        foreach (['inCase', 'inCaseFin', 'caseId', 'handedAt', 'handedNoted', 'prevStage'] as $k) unset($lead[$k]);
        lead_note_add($lead, 'پرونده به لید برگردانده شد.', $now);
        $pdo = db();
        $pdo->beginTransaction();
        try {
            if (!lead_update($lead, $v)) { $pdo->rollBack(); continue; }
            $case = case_load($caseId) ?: $case;
            $case['deletedAt'] = $now;
            $case['deletedBy'] = lead_actor_name();
            $case['deleteReason'] = CASE_UNDO_REASON;
            if (!empty($case['ledgerOn'])) case_ledger_release($case);
            if (!case_update($case, (int) $case['version'])) { $pdo->rollBack(); continue; }
            $pdo->commit();
        } catch (Throwable $e) { if ($pdo->inTransaction()) $pdo->rollBack(); throw $e; }
        act_log('case_undo', (string) ($case['name'] ?: 'پرونده'), 'پرونده ' . $caseId);
        return ['case' => case_for_api(case_load($caseId) ?: $case), 'lead' => lead_for_api(lead_load((string) $case['leadId']) ?: $lead)];
    }
    throw new CrmError('این لید هم‌زمان در حال تغییر است؛ دوباره امتحان کن.');
}

/** The lead reached «settled»: its case is complete (it moves to «پرونده مشتریان»). Idempotent; the case being settled first is the same end. */
function case_on_lead(array $lead): void {
    if (($lead['stage'] ?? '') !== 'settled' || empty($lead['caseId'])) return;
    static $busy = false;
    if ($busy) return;
    $busy = true;
    try {
        $c = case_load((string) $lead['caseId']);
        if ($c && empty($c['deletedAt']) && ($c['stage'] ?? '') !== 'settled') {
            $c['stage'] = 'settled';
            $c['notes'][] = ['id' => 'n' . now_ms() . rand_id(2), 't' => now_ms(), 'text' => 'کار تمام شد (لید تسویه شد).', 'by' => lead_actor_name()];
            case_update($c, (int) $c['version']); // a clash: the next save of the lead or the case syncs it
        }
    } catch (Throwable $e) { /* the lead's own save must not fail */ } finally { $busy = false; }
}

/** «پرداخت‌شده‌ها که هنوز لیدند»: paid buyers with no case yet, for the list with «تحویل به پرونده» (per row and in bulk). */
function cases_pending_leads(): array {
    $out = [];
    foreach (leads_all() as $l) {
        if (!lead_can_see($l) || !empty($l['deleted']) || in_array($l['type'] ?? 'buyer', ['seller', 'partner'], true)) continue;
        if (lead_is_closed($l) || !empty($l['caseId']) || !lead_is_paid($l)) continue;
        $m = case_money($l);
        $api = lead_for_api($l);
        $out[] = ['id' => $l['id'], 'name' => (string) ($api['name'] ?? ''), 'phone' => (string) ($api['phone'] ?? ''), 'stage' => (string) ($l['stage'] ?? ''),
            'assignedToName' => (string) ($l['assignedToName'] ?? ''), 'activeAt' => (int) ($l['activeAt'] ?? 0), 'received' => (int) ($m['received'] ?? 0), 'fin' => in_array($l['stage'] ?? '', FIN_DEAL_STAGES, true)];
    }
    usort($out, function ($a, $b) { return $b['activeAt'] <=> $a['activeAt']; });
    return $out;
}

function cases_handoff_bulk(array $ids): array {
    $made = 0; $failed = [];
    foreach (array_slice(array_unique(array_map('strval', $ids)), 0, 100) as $id) {
        if (!preg_match('/^L[a-f0-9]{14}$/', $id)) continue;
        $l = lead_load($id);
        if (!$l || !lead_can_see($l)) { $failed[] = $id; continue; }
        try { $r = case_auto_handoff($id); if ($r && !empty($r['created'])) $made++; elseif (!$r) $failed[] = $id; } catch (Throwable $e) { $failed[] = $id; }
    }
    return ['made' => $made, 'failed' => $failed];
}
