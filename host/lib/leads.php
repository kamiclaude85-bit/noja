<?php
/*
 * «پیگیری لید» — the one home of the leads (customers who want a service from us).
 *
 * The online panel and the PC panel both read and write leads here (the PC through its own
 * server with the bot key, src/server.js). The PC keeps only a read-only copy for when the host
 * cannot be reached, and for its backups.
 *
 * A change is a patch: { set: {field: value}, unset: [field], notes: [note], sms: {attempt} }.
 * Each lead has a version. When two people write at once, the second patch is applied to the
 * newest copy (never the whole lead replacing the other's): the fields it sets win, and notes
 * are joined by their id. Times of notes and of creation are the host's clock.
 *
 * SMS to a lead («جواب نداد», try 2 and 4) and the messages to the phone go out from here only.
 * The rules of the next step live in src/leads.js (one copy, shared by both panels).
 */
declare(strict_types=1);

if (!defined('RADYAB')) { http_response_code(403); exit('Forbidden'); }

const LEAD_TYPES = ['buyer', 'seller', 'trade', 'partner'];
// buyer path: new → feasibility → await_pay → active → visit → inspect → sale → transfer → settled (lost from any); the old keys needs/sent/deal are mapped on read (leadpay.php)
// 'handed': the buyer paid and the lead was handed to a case (cases.php); closed, set only by POST /leads/{id}/handoff, never by a patch
const LEAD_STAGES = ['new', 'feasibility', 'await_pay', 'active', 'visit', 'inspect', 'sale', 'transfer', 'settled', 'needs', 'sent', 'deal', 'priced', 'listed', 'sold', 'lost', 'handed'];
// the stage sets: closed and sale-plus here, the paid ones (LP_PAID_STAGES) in leadpay.php; src/leads.js has the same ones for the screens
const LEAD_SALE_PLUS = ['sale', 'transfer', 'settled', 'deal', 'sold'];
const LEAD_NOTE_KINDS = ['call', 'info', 'event', 'note', 'sms'];
// the fields a patch may set (anything else is ignored)
const LEAD_FIELDS = [
    'type' => 'type', 'name' => 's120', 'phone' => 'phone', 'instagram' => 's80', 'city' => 's60', 'source' => 's60', 'request' => 's3000',
    'urgent' => 'bool', 'urgentWhy' => 's120', 'smsOnly' => 'bool', 'stage' => 'stage', 'sellStage' => 'stage', 'prevStage' => 'stage',
    'want' => 'obj', 'own' => 'obj', 'incomplete' => 'list', 'nextCall' => 'int', 'callRetryAt' => 'int', 'nextWhy' => 's60', 'nextLabel' => 's60',
    'assignedTo' => 's40', 'assignedToName' => 's80', 'parsed' => 'bool', 'matches' => 'obj', 'cash' => 'int',
    // phase 2A: services and what was done (payments and the contract have their own routes: leadpay.php)
    'services' => 'obj', 'servicesDone' => 'obj',
    // phase 2B: the buyer's details for the contract, the inspections (a link and a note, no files) and the 48 h decision deadline
    'nationalId' => 's20', 'address' => 's300', 'inspections' => 'obj', 'decisionDeadline' => 'int',
    // phase 3A: when the lead entered «sale» / was lost — set by the host only (lead_guard_patch), the month a held prepay becomes income
    'saleAt' => 'int', 'lostAt' => 'int',
    // phase 5: the external lead source (an id of fin_sources; only who may assign sets it, and never after the deal started)
    'leadSource' => 's40',
    // «تحویل پرونده»: the case made from this lead — set by the host only (case_handoff)
    'caseId' => 's40',
    // why the customer dropped out (required for every new «lost»; see LEAD_LOST_REASONS)
    'lostReason' => 's80', 'lostNote' => 's200',
];
const LEAD_LOST_REASONS = ['بودجه جور نیست', 'از جای دیگر خرید', 'فعلاً نمی‌خرد', 'شرایط ما را نپذیرفت', 'شمارهٔ اشتباه', 'سایر'];
const LEAD_SMS_DEFAULT = [
    'enabled' => true,
    'text' => 'سلام {name}، از کارگزین با شما تماس گرفتیم ولی در دسترس نبودید. هر وقت فرصت کردید با همین شماره تماس بگیرید.',
    'templateId' => 0,
    'param' => 'NAME',
    'dailyCap' => 20,
];
const LEAD_DEFAULT_SOURCE = 'اینستاگرام کارگزین';

function leads_table(): void {
    static $done = false;
    if ($done) return;
    $sqlite = RADYAB_DB_DRIVER === 'sqlite';
    $text = $sqlite ? 'TEXT' : 'LONGTEXT';
    $engine = $sqlite ? '' : ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';
    db()->exec("CREATE TABLE IF NOT EXISTS radyab_leads (id VARCHAR(32) PRIMARY KEY, rec $text NOT NULL, version INT NOT NULL DEFAULT 1, seq BIGINT NOT NULL DEFAULT 0, phone VARCHAR(16) NOT NULL DEFAULT '', created BIGINT NOT NULL DEFAULT 0)$engine");
    $done = true;
}

/** 09xxxxxxxxx, or '' if it is not an Iranian mobile (the same rule as src/leads.js phoneKey). */
function lead_phone_key($v): string {
    $s = preg_replace('/[^\d+]/', '', en_digits((string) $v)) ?? '';
    if (strpos($s, '+98') === 0) $s = '0' . substr($s, 3);
    elseif (strpos($s, '0098') === 0) $s = '0' . substr($s, 4);
    elseif (preg_match('/^98\d{10}$/', $s)) $s = '0' . substr($s, 2);
    elseif (preg_match('/^9\d{9}$/', $s)) $s = '0' . $s;
    return preg_match('/^09\d{9}$/', $s) ? $s : '';
}

/** Who machines and imports assign to: the first active owner (the user of before users existed has the id «owner»). */
function lead_owner(): array {
    foreach (users_all() as $u) if ($u['active'] && $u['role'] === PERM_OWNER_ROLE) return ['id' => $u['id'], 'name' => $u['name']];
    $auth = kv_get('auth');
    return ['id' => 'owner', 'name' => is_array($auth) && !empty($auth['user']) ? (string) $auth['user'] : 'مدیر'];
}

const LEAD_CLOSED_STAGES = ['settled', 'deal', 'sold', 'lost', 'handed'];
/** Closed, or «in a case» (handed over automatically, casework.php): out of the follow-up queue, the lists, the alerts and the match feed; still the home of the lead's money. */
function lead_is_closed(array $l): bool { return in_array($l['stage'] ?? 'new', LEAD_CLOSED_STAGES, true) || !empty($l['inCase']); }
const LEAD_WEIGHT_DEFAULT_USERS = ['ghavami', 'parsa'];

/** userId → percent as set in the settings; null when never set. */
function lead_weights_saved(): ?array {
    $w = kv_get('lead_weights');
    return is_array($w) && $w ? $w : null;
}

/** Percent per ACTIVE user with weight > 0 (userId → percent). Default: ghavami and parsa 50 each; if either is missing or inactive: [] (old behaviour). */
function lead_weights(): array {
    $users = [];
    foreach (users_all() as $u) if ($u['active']) $users[$u['id']] = $u;
    $out = [];
    $saved = lead_weights_saved();
    if ($saved !== null) {
        foreach ($saved as $id => $p) if (isset($users[(string) $id]) && (float) $p > 0) $out[(string) $id] = (float) $p;
        return $out;
    }
    foreach (LEAD_WEIGHT_DEFAULT_USERS as $un) {
        $f = null;
        foreach ($users as $u) if (mb_strtolower($u['username']) === $un) $f = $u;
        if (!$f) return [];
        $out[$f['id']] = 50.0;
    }
    return $out;
}

/** The weights for the settings page: every active user with his percent (default applied). */
function lead_weights_public(): array {
    $w = lead_weights();
    $rows = [];
    foreach (users_all() as $u) if ($u['active']) $rows[] = ['id' => $u['id'], 'name' => $u['name'], 'username' => $u['username'], 'percent' => $w[$u['id']] ?? 0];
    return ['users' => $rows, 'custom' => lead_weights_saved() !== null];
}

function lead_weights_set($map): void {
    $out = [];
    if (is_array($map)) foreach ($map as $id => $p) {
        $p = max(0, min(100, (float) $p));
        if (user_by_id((string) $id)) $out[(string) $id] = $p;
    }
    kv_set('lead_weights', $out);
}

/** The user with the largest deficit (target share minus actual share of auto-assigned leads), among weight > 0; null → use lead_owner(). */
function lead_pick_weighted(?array $leads = null, ?array $weights = null): ?array {
    $w = $weights ?? lead_weights();
    $sum = array_sum($w);
    if (!$w || $sum <= 0) return null;
    $count = array_fill_keys(array_keys($w), 0);
    $total = 0;
    foreach ($leads ?? leads_all() as $l) {
        if (($l['source'] ?? '') === 'دستی') continue;
        $a = (string) ($l['assignedTo'] ?? '');
        if (isset($count[$a])) { $count[$a]++; $total++; }
    }
    $best = null; $bestDef = null;
    foreach ($w as $id => $p) {
        $def = ($p / $sum) * ($total + 1) - $count[$id];
        if ($bestDef === null || $def > $bestDef + 1e-9) { $best = $id; $bestDef = $def; }
    }
    $u = $best !== null ? user_by_id((string) $best) : null;
    return $u ? ['id' => $u['id'], 'name' => $u['name']] : null;
}

/** Owner-only: open leads now with the owner, and how the weights would split them. $apply = do it. */
function lead_redistribute(bool $apply): array {
    $p = perm_user();
    if (!$p || !in_array('*', $p['perms'], true)) throw new CrmError('فقط مالک می‌تواند لیدهای باز را دوباره توزیع کند.');
    $w = lead_weights();
    if (!$w) throw new CrmError('وزنی برای توزیع تنظیم نشده است.');
    $ownerId = lead_owner()['id'];
    $all = leads_all();
    $todo = [];
    foreach ($all as $l) {
        if (lead_is_closed($l)) continue;
        if ((string) ($l['assignedTo'] ?? PERM_OWNER_USER) !== $ownerId) continue;
        $todo[] = $l;
    }
    // simulate in order (oldest first) so the split is the one the real run gives
    usort($todo, function ($a, $b) { return ($a['createdAt'] ?? 0) <=> ($b['createdAt'] ?? 0); });
    $sim = $all;
    $plan = [];
    $split = [];
    foreach ($todo as $l) {
        $t = lead_pick_weighted($sim, $w);
        if (!$t) break;
        $plan[$l['id']] = $t;
        $split[$t['id']] = ['name' => $t['name'], 'n' => ($split[$t['id']]['n'] ?? 0) + 1];
        foreach ($sim as $i => $s) if ($s['id'] === $l['id']) { $sim[$i]['assignedTo'] = $t['id']; if (($sim[$i]['source'] ?? '') === 'دستی') $sim[$i]['source'] = 'توزیع'; }
    }
    if (!$apply) return ['count' => count($plan), 'split' => array_values($split), 'done' => 0];
    $done = 0;
    foreach ($plan as $id => $t) {
        $rec = lead_load($id);
        if (!$rec || lead_is_closed($rec) || (string) ($rec['assignedTo'] ?? PERM_OWNER_USER) !== $ownerId) continue;
        $before = $rec;
        $v = (int) $rec['version'];
        $rec['assignedTo'] = $t['id'];
        $rec['assignedToName'] = $t['name'];
        $saved = lead_update($rec, $v);
        if ($saved) { lead_log_change($before, $saved); $done++; }
    }
    return ['count' => count($plan), 'split' => array_values($split), 'done' => $done];
}

/** Name of a user for notes and the log (a removed user keeps his id). */
function lead_user_name(string $id): string {
    $u = user_by_id($id);
    return $u ? (string) $u['name'] : ($id === PERM_OWNER_USER ? lead_owner()['name'] : user_deleted_name($id));
}

/**
 * Move the OPEN leads of one user to another user, or split them by the weights (preview → apply).
 * Closed leads (deal / sold / lost) stay with the original owner. One activity entry for the batch,
 * and a note «منتقل شد از X به Y» on every moved lead. $to = a user id, or '' to split by weights.
 */
function lead_transfer(string $from, string $to, bool $apply): array {
    if ($from === '') throw new CrmError('کاربر مبدأ را انتخاب کنید.');
    $all = leads_all();
    $todo = [];
    foreach ($all as $l) {
        if (lead_is_closed($l)) continue;
        if ((string) ($l['assignedTo'] ?? PERM_OWNER_USER) !== $from) continue;
        $todo[] = $l;
    }
    usort($todo, function ($a, $b) { return ($a['createdAt'] ?? 0) <=> ($b['createdAt'] ?? 0); });
    $plan = [];
    $split = [];
    if ($todo && $to !== '') {
        $t = user_by_id($to);
        if (!$t || !$t['active'] || $t['id'] === $from) throw new CrmError('کاربر مقصد درست نیست.');
        foreach ($todo as $l) $plan[$l['id']] = ['id' => $t['id'], 'name' => $t['name']];
        $split[$t['id']] = ['name' => $t['name'], 'n' => count($todo)];
    } elseif ($todo) {
        $w = lead_weights();
        unset($w[$from]);
        if (!$w) throw new CrmError('وزنی برای توزیع تنظیم نشده است؛ یک کاربر مقصد انتخاب کنید.');
        $sim = $all;
        foreach ($todo as $l) {
            $t = lead_pick_weighted($sim, $w);
            if (!$t) break;
            $plan[$l['id']] = $t;
            $split[$t['id']] = ['name' => $t['name'], 'n' => ($split[$t['id']]['n'] ?? 0) + 1];
            foreach ($sim as $i => $s) if ($s['id'] === $l['id']) { $sim[$i]['assignedTo'] = $t['id']; if (($sim[$i]['source'] ?? '') === 'دستی') $sim[$i]['source'] = 'توزیع'; }
        }
    }
    $res = ['count' => count($plan), 'from' => lead_user_name($from), 'split' => array_values($split), 'done' => 0];
    if (!$apply) return $res;
    $fromName = lead_user_name($from);
    foreach ($plan as $id => $t) {
        $rec = lead_load($id);
        if (!$rec || lead_is_closed($rec) || (string) ($rec['assignedTo'] ?? PERM_OWNER_USER) !== $from) continue;
        $v = (int) $rec['version'];
        $now = now_ms();
        $rec['assignedTo'] = $t['id'];
        $rec['assignedToName'] = $t['name'];
        lead_apply_patch($rec, ['notes' => [['id' => 'tr:' . $now . ':' . substr($id, -4), 'kind' => 'note', 'text' => 'منتقل شد از ' . $fromName . ' به ' . $t['name']]]], $now);
        if (lead_update($rec, $v)) $res['done']++;
    }
    if ($res['done'] > 0) act_log('lead_transfer', $fromName, $res['done'] . ' لید باز → ' . implode('، ', array_map(function ($s) { return $s['name'] . ' (' . $s['n'] . ')'; }, $res['split'])));
    return $res;
}

// ---------- who sees which lead, and how much of a phone number (enforced here, in the answer) ----------
/**
 * The limits of the signed-in user on leads: { uid, name, own (only his own leads), phone (full numbers), assign }.
 * null when no user is behind the request (the machine intake, the bot): no limit, no masking.
 */
function lead_scope(): ?array {
    $u = perm_user();
    if (!$u) return null;
    $p = $u['perms'];
    return ['uid' => $u['id'], 'name' => $u['name'], 'own' => !in_array('*', $p, true) && in_array('leads.own_only', $p, true), 'phone' => perm_has($p, 'leads.phone_full'), 'assign' => perm_has($p, 'leads.assign')];
}

/** 09121234567 → 0912*****67 (the first four and the last two digits). */
function lead_mask_phone(string $v): string {
    $k = lead_phone_key($v);
    if ($k === '') return mb_strlen($v) > 6 ? mb_substr($v, 0, 2) . str_repeat('*', mb_strlen($v) - 4) . mb_substr($v, -2) : str_repeat('*', mb_strlen($v));
    return substr($k, 0, 4) . '*****' . substr($k, -2);
}

/** Phone numbers inside a text (a request, a note) masked the same way. */
function lead_mask_text(string $s): string {
    $d = strtr($s, ['۰' => '0', '۱' => '1', '۲' => '2', '۳' => '3', '۴' => '4', '۵' => '5', '۶' => '6', '۷' => '7', '۸' => '8', '۹' => '9']);
    return preg_replace_callback('~(?<!\d)(?:\+?98|0098|0)?[\s-]?9(?:[\s-]?\d){9}(?!\d)~', function ($m) { return lead_mask_phone($m[0]); }, $d) ?? $s;
}

/** A lead as it may leave the server for this user: the phone number cut where he may not see it all. */
function lead_for_api(array $rec): array {
    $rec['paid'] = lead_is_paid($rec);
    // the trade numbers are finance data: only for finance.view
    if (perm_user() && !radyab_can('finance.view')) foreach (['finalPrice', 'reducedAmount', 'directCosts', 'expertSplit', 'manualSettledAt'] as $k) unset($rec[$k]);
    if (perm_user() && !radyab_can('leads.assign')) unset($rec['leadSource']);
    $sc = lead_scope();
    if (!$sc || $sc['phone']) return $rec;
    foreach ($rec as $k => $v) {
        if ($k === 'phone' && is_string($v)) $rec[$k] = lead_mask_phone($v);
        elseif (is_string($v) && !in_array($k, ['id', 'type', 'stage', 'sellStage', 'prevStage', 'assignedTo', 'assignedToName'], true)) $rec[$k] = lead_mask_text($v);
    }
    foreach ($rec['notes'] ?? [] as $i => $n) if (isset($n['text']) && is_string($n['text'])) $rec['notes'][$i]['text'] = lead_mask_text($n['text']);
    $rec['phoneMasked'] = true;
    return $rec;
}

function lead_can_see(array $rec): bool {
    $sc = lead_scope();
    return !$sc || !$sc['own'] || (string) ($rec['assignedTo'] ?? PERM_OWNER_USER) === $sc['uid'];
}

/** The leads this user may see, each cut as he may see it. */
function leads_for_api(): array {
    $out = [];
    foreach (leads_all() as $l) if (lead_can_see($l)) $out[] = lead_for_api($l);
    return $out;
}

/** The change counter of the list: for a user who sees only his own leads it comes from those leads alone (the global counter would tell how much happens elsewhere). */
function lead_list_seq(array $visible): int {
    $sc = lead_scope();
    if (!$sc || !$sc['own']) return (int) kv_get('seq', 0);
    $h = '';
    foreach ($visible as $l) $h .= ($l['id'] ?? '') . ':' . ($l['version'] ?? 0) . ';';
    return crc32($h);
}

/** The SMS settings as this user may see them: how many were sent today (a count of everybody's work) only for who handles the settings. */
function lead_sms_for_user(): array {
    $s = lead_sms_public();
    if (!radyab_can('leads.settings')) $s['today'] = 0;
    return $s;
}

/** «this number is already for …»: without the name when the user may not see that lead. */
function lead_dup_text(array $dup): string {
    return lead_can_see($dup) ? 'این شماره قبلاً برای «' . ($dup['name'] ?: lead_mask_phone((string) ($dup['phone'] ?? ''))) . '» ثبت شده.' : 'این شماره قبلاً ثبت شده.';
}

/** A patch from a user who may not see whole phone numbers or reassign: what he may not change is dropped (a masked echo must never overwrite the real value). */
function lead_guard_patch(array $rec, array $patch): array {
    // «handed» and the case link are set by the handoff button only: a patch can neither enter nor leave it
    if (isset($patch['set']) && is_array($patch['set'])) {
        unset($patch['set']['caseId']);
        if (isset($patch['set']['stage']) && is_string($patch['set']['stage'])) {
            $to = lead_stage_map($patch['set']['stage']);
            if ($to === 'handed') throw new CrmError('تحویل به پرونده فقط با دکمهٔ «پرداخت شد» ممکن است.');
            if (($rec['stage'] ?? '') === 'handed') throw new CrmError('این لید به پرونده تحویل شده و به صف پیگیری برنمی‌گردد.');
        }
    }
    if (isset($patch['unset']) && is_array($patch['unset'])) $patch['unset'] = array_values(array_diff($patch['unset'], ['caseId']));
    if (($rec['stage'] ?? '') === 'handed' && isset($patch['set']['sellStage'])) unset($patch['set']['sellStage']);
    $sc = lead_scope();
    if (!$sc) return $patch;
    $set = is_array($patch['set'] ?? null) ? $patch['set'] : [];
    $unset = array_values(array_filter((array) ($patch['unset'] ?? []), 'is_string'));
    if (!$sc['phone']) {
        unset($set['phone']);
        $unset = array_values(array_diff($unset, ['phone']));
        foreach ($set as $k => $v) if (is_string($v) && isset($rec[$k]) && is_string($rec[$k]) && $v === lead_mask_text($rec[$k])) unset($set[$k]);
    }
    if (isset($set['assignedTo']) || isset($set['assignedToName']) || in_array('assignedTo', $unset, true)) {
        $t = isset($set['assignedTo']) ? user_by_id((string) $set['assignedTo']) : null;
        if (!$sc['assign'] || !$t || !$t['active']) { unset($set['assignedTo'], $set['assignedToName']); $unset = array_values(array_diff($unset, ['assignedTo', 'assignedToName'])); }
        else $set['assignedToName'] = $t['name'];
    }
    // the external source: only who may assign; an unknown id is dropped; a lead that reached «مبایعه‌نامه» keeps its source (the closed months must not change)
    if (array_key_exists('leadSource', $set) || in_array('leadSource', $unset, true)) {
        $new = isset($set['leadSource']) && is_string($set['leadSource']) ? trim($set['leadSource']) : '';
        $unset = array_values(array_diff($unset, ['leadSource']));
        unset($set['leadSource']);
        if ($new !== '' && !in_array($new, array_column(fin_sources(), 'id'), true)) $new = (string) ($rec['leadSource'] ?? '');
        if ($new !== (string) ($rec['leadSource'] ?? '') && $sc['assign']) {
            if (in_array($rec['stage'] ?? 'new', FIN_DEAL_STAGES, true)) throw new CrmError('این لید به مبایعه‌نامه رسیده و منبعش عوض نمی‌شود (ماه‌های بسته عوض می‌شود).');
            if ($new === '') $unset[] = 'leadSource'; else $set['leadSource'] = $new;
        }
    }
    // a stage after «منتظر پیش‌پرداخت» needs a confirmed payment or a signed contract (the stepper checks it too; the host does not trust it)
    unset($set['saleAt'], $set['lostAt']);
    foreach (['stage', 'sellStage', 'prevStage'] as $sk) if (isset($set[$sk]) && !is_string($set[$sk])) unset($set[$sk]);
    $unset = array_values(array_diff($unset, ['saleAt', 'lostAt']));
    if (isset($set['stage'])) {
        $to = lead_stage_map($set['stage']);
        if (in_array($rec['stage'] ?? 'new', FIN_DEAL_STAGES, true) && !in_array($to, FIN_DEAL_STAGES, true)) throw new CrmError('این لید به مبایعه‌نامه رسیده و به مرحلهٔ قبل برنمی‌گردد (ماه‌های بسته عوض می‌شود).');
        if ($to === 'lost' && ($rec['stage'] ?? '') !== 'lost') {
            $why = (string) ($set['lostReason'] ?? '');
            if (!in_array($why, LEAD_LOST_REASONS, true)) throw new CrmError('دلیل انصراف را از فهرست انتخاب کن.');
            if ($why === 'سایر' && trim((string) ($set['lostNote'] ?? '')) === '') throw new CrmError('برای «سایر» یک توضیح کوتاه بنویس.');
            $set['lostAt'] = now_ms();
        }
        if (in_array($to, FIN_DEAL_STAGES, true) && !in_array($rec['stage'] ?? 'new', FIN_DEAL_STAGES, true)) $set['saleAt'] = now_ms();
        fin_stage_gate($rec, $to); // sale needs the trade data, settled needs nothing owed (finance.php)
        if (in_array($to, LP_PAID_STAGES, true) && !in_array($rec['stage'] ?? 'new', LP_PAID_STAGES, true) && !lead_is_paid($rec)) throw new CrmError('برای رفتن به «' . $to . '» پیش‌پرداخت تأییدشده یا قرارداد امضاشده لازم است.');
    }
    $patch['set'] = $set;
    $patch['unset'] = $unset;
    return $patch;
}

// ---------- «ارجاع»: one lead handed to another user (the card and the list rows) ----------
/** Active users who can follow leads. */
function lead_assignees(): array {
    $out = [];
    foreach (users_all() as $u) {
        $p = $u['active'] ? user_perms($u) : [];
        if (perm_has($p, 'leads.view') && perm_has($p, 'leads.edit')) $out[] = ['id' => (string) $u['id'], 'name' => (string) $u['name']];
    }
    return $out;
}

/**
 * $b: { version, refer: { to, note } } or { refer: { undo: true } }. Who and when are the host's; the assignee goes through
 * lead_guard_patch like any patch. The next call becomes today, so the lead is in the target's «امروز». The target alone is told.
 */
function lead_refer(string $id, array $b): array {
    if (!radyab_can('leads.assign')) json_out(403, ['error' => 'برای ارجاع لید دسترسی ندارید.']);
    $in = is_array($b['refer'] ?? null) ? $b['refer'] : [];
    $undo = !empty($in['undo']);
    $me = lead_scope();
    $keys = ['assignedTo', 'assignedToName', 'assignedBy', 'assignedByName', 'assignedAt', 'nextCall', 'callRetryAt', 'nextWhy', 'nextLabel'];
    for ($i = 0; $i < 5; $i++) {
        $rec = lead_load($id);
        $prev = $rec['referPrev'] ?? null;
        $mine = $undo && $rec && is_array($prev) && ($prev['by'] ?? '') === $me['uid'] && ($rec['assignedTo'] ?? '') === ($prev['to'] ?? null);
        if (!$rec || (!$mine && !lead_can_see($rec))) throw new CrmError('این لید پیدا نشد (شاید حذف شده).');
        $v = (int) $rec['version'];
        $before = $rec;
        $now = now_ms();
        if ($undo) {
            if (!$mine) throw new CrmError('ارجاعی برای برگرداندن نیست.');
            foreach ($keys as $k) { if (array_key_exists($k, $prev['old'])) $rec[$k] = $prev['old'][$k]; else unset($rec[$k]); }
            $rec['notes'] = array_values(array_filter($rec['notes'] ?? [], function ($n) use ($prev) { return ($n['id'] ?? '') !== $prev['noteId']; }));
            unset($rec['referPrev']);
        } else {
            if (lead_is_closed($rec) || ($rec['type'] ?? '') === 'partner' || !empty($rec['deleted'])) throw new CrmError('فقط لید باز ارجاع می‌شود.');
            $to = (string) ($in['to'] ?? '');
            $names = array_column(lead_assignees(), 'name', 'id');
            if (!isset($names[$to]) || $to === (string) ($rec['assignedTo'] ?? PERM_OWNER_USER)) throw new CrmError('کارشناس را از فهرست انتخاب کن.');
            $note = mb_substr(trim(preg_replace('/[\x00-\x08\x0b\x0c\x0e-\x1f]/u', '', is_string($in['note'] ?? null) ? $in['note'] : '') ?? ''), 0, 300);
            $old = array_intersect_key($rec, array_flip($keys));
            lead_apply_patch($rec, lead_guard_patch($rec, ['set' => ['assignedTo' => $to, 'nextCall' => $now, 'nextLabel' => 'ارجاع شده'], 'unset' => ['callRetryAt', 'nextWhy']]), $now);
            $noteId = 'ref:' . rand_id(8);
            lead_apply_patch($rec, ['notes' => [['id' => $noteId, 'kind' => 'event', 'text' => 'ارجاع به ' . $names[$to] . ($note !== '' ? ' — ' . $note : '')]]], $now);
            $rec['assignedBy'] = $me['uid'];
            $rec['assignedByName'] = $me['name'];
            $rec['assignedAt'] = $now;
            $rec['referPrev'] = ['by' => $me['uid'], 'to' => $to, 'noteId' => $noteId, 'old' => $old, 'key' => "refer:$id:$noteId"];
        }
        $saved = lead_update($rec, $v);
        if (!$saved) continue;
        lead_log_change($before, $saved);
        try {
            if ($undo) {
                alerts_tables();
                db()->prepare("UPDATE radyab_alerts SET status = 'hidden', push_state = '' WHERE dedupe = ?")->execute([$prev['key']]);
            } elseif ($to !== $me['uid'] && ($t = user_by_id($to))) {
                $who = trim((string) ($saved['name'] ?? '')) !== '' ? (string) $saved['name'] : 'لید';
                alerts_emit($t, 'referral', $saved['referPrev']['key'], 'لید به تو ارجاع شد', $who . ' — از ' . $me['name'] . ($note !== '' ? ' · ' . $note : ''), '#/leads?id=' . $id);
            }
        } catch (Throwable $e) { /* the referral is saved; the alert is best-effort */ }
        return ['lead' => lead_for_api($saved), 'stale' => false];
    }
    throw new CrmError('این لید هم‌زمان در حال تغییر است؛ چند لحظه بعد دوباره امتحان کن.');
}

// ---------- storage ----------
/** Every lead. A test lead (the one behind an owner's test case) is left out unless $withTest: it is in no list, report, share, alert or SMS. */
function leads_all(bool $withTest = false): array {
    leads_table();
    $out = [];
    foreach (db()->query('SELECT rec, version FROM radyab_leads ORDER BY created DESC, id DESC')->fetchAll() as $r) {
        $rec = jdec($r['rec']);
        if (!is_array($rec)) continue;
        if (!$withTest && !empty($rec['isTest'])) continue;
        $rec['version'] = (int) $r['version'];
        foreach (['stage', 'sellStage', 'prevStage'] as $sk) if (isset($rec[$sk])) $rec[$sk] = lead_stage_map($rec[$sk]);
        lead_legacy_unpaid($rec);
        $out[] = $rec;
    }
    return $out;
}

function lead_load(string $id): ?array {
    leads_table();
    $st = db()->prepare('SELECT rec, version FROM radyab_leads WHERE id = ?');
    $st->execute([$id]);
    $r = $st->fetch();
    if (!$r) return null;
    $rec = jdec($r['rec']);
    if (!is_array($rec)) return null;
    $rec['version'] = (int) $r['version'];
    foreach (['stage', 'sellStage', 'prevStage'] as $sk) if (isset($rec[$sk])) $rec[$sk] = lead_stage_map($rec[$sk]);
    lead_legacy_unpaid($rec);
    return $rec;
}

function lead_by_phone(string $key, ?string $notId = null): ?array {
    if ($key === '') return null;
    leads_table();
    $st = db()->prepare('SELECT id FROM radyab_leads WHERE phone = ? ORDER BY created LIMIT 5');
    $st->execute([$key]);
    foreach ($st->fetchAll() as $r) if ($r['id'] !== $notId) return lead_load($r['id']);
    return null;
}

function lead_insert(array $rec): array {
    leads_table();
    $rec['version'] = 1;
    $rec['updatedAt'] = now_ms();
    $store = $rec;
    unset($store['version']);
    db()->prepare('INSERT INTO radyab_leads (id, rec, version, seq, phone, created) VALUES (?, ?, 1, ?, ?, ?)')
        ->execute([$rec['id'], jenc($store), next_seq(), lead_phone_key($rec['phone'] ?? ''), (int) ($rec['createdAt'] ?? now_ms())]);
    if (function_exists('sm_on_lead')) sm_on_lead($rec);
    if (function_exists('case_on_lead')) case_on_lead($rec);
    dash_cache_drop();
    return $rec;
}

/** Save if nobody saved in between (version check); false if the lead changed meanwhile. */
function lead_update(array $rec, int $expect): ?array {
    $rec['version'] = $expect + 1;
    $rec['updatedAt'] = now_ms();
    $store = $rec;
    unset($store['version']);
    $st = db()->prepare('UPDATE radyab_leads SET rec = ?, version = ?, seq = ?, phone = ? WHERE id = ? AND version = ?');
    $st->execute([jenc($store), $expect + 1, next_seq(), lead_phone_key($rec['phone'] ?? ''), $rec['id'], $expect]);
    if ($st->rowCount() !== 1) return null;
    if (function_exists('sm_on_lead')) sm_on_lead($rec);
    dash_cache_drop();
    return $rec;
}

// ---------- cleaning what comes in ----------
function lead_clean_value(string $rule, $v) {
    if ($v === null) return null;
    if ($rule === 'bool') return (bool) $v;
    if ($rule === 'int') return is_numeric($v) ? (int) $v : null;
    if ($rule === 'type') return in_array($v, LEAD_TYPES, true) ? $v : null;
    if ($rule === 'stage') { if (!is_string($v)) return null; $v = lead_stage_map($v); return in_array($v, LEAD_STAGES, true) ? $v : null; }
    if ($rule === 'phone') return mb_substr(trim(en_digits((string) $v)), 0, 20);
    if ($rule === 'list') return is_array($v) ? array_values(array_slice(array_map(function ($x) { return mb_substr(trim((string) $x), 0, 80); }, array_filter($v, 'is_scalar')), 0, 12)) : [];
    if ($rule === 'obj') {
        if (!is_array($v)) return null;
        if (strlen(jenc($v)) > 40000) throw new CrmError('اطلاعات این لید خیلی بزرگ است.');
        return $v;
    }
    if ($rule[0] === 's') return mb_substr(trim(preg_replace('/[\x00-\x08\x0b\x0c\x0e-\x1f]/u', '', (string) $v) ?? ''), 0, (int) substr($rule, 1));
    return null;
}

function lead_clean_note($n, int $now): ?array {
    if (!is_array($n)) return null;
    $id = (string) ($n['id'] ?? '');
    if (!preg_match('/^[A-Za-z0-9:_-]{1,48}$/', $id)) return null;
    $kind = in_array($n['kind'] ?? '', LEAD_NOTE_KINDS, true) ? $n['kind'] : 'note';
    $text = mb_substr(trim(preg_replace('/[\x00-\x08\x0b\x0c\x0e-\x1f]/u', '', (string) ($n['text'] ?? '')) ?? ''), 0, 3000);
    if ($text === '') return null;
    $out = ['id' => $id, 't' => $now, 'kind' => $kind, 'text' => $text];
    if (!empty($n['na'])) $out['na'] = true;
    return $out;
}

/**
 * Apply a patch to a lead (the same rule as src/leads.js applyPatch): set, unset, and notes joined
 * by id. New notes get the host's time. A phone number another lead already has is refused.
 */
function lead_apply_patch(array &$rec, array $patch, int $now): void {
    $set = is_array($patch['set'] ?? null) ? $patch['set'] : [];
    foreach ($set as $k => $v) {
        if (!isset(LEAD_FIELDS[$k])) continue;
        $c = lead_clean_value(LEAD_FIELDS[$k], $v);
        if ($c === null && $v !== null && LEAD_FIELDS[$k] === 'stage') continue; // an unknown stage must not wipe the real one
        if ($k === 'phone') {
            $key = lead_phone_key($c);
            if ($key !== '' && ($dup = lead_by_phone($key, $rec['id']))) throw new CrmError(lead_dup_text($dup));
        }
        if ($c === null) unset($rec[$k]); else $rec[$k] = $c;
    }
    foreach ((array) ($patch['unset'] ?? []) as $k) if (is_string($k) && isset(LEAD_FIELDS[$k])) unset($rec[$k]);
    if (!empty($patch['notes']) && is_array($patch['notes'])) {
        $have = [];
        foreach ($rec['notes'] ?? [] as $n) $have[$n['id'] ?? ''] = true;
        $by = $GLOBALS['RADYAB_ACTOR'] ?? '';
        foreach (array_slice($patch['notes'], 0, 20) as $n) {
            $c = lead_clean_note($n, $now);
            if (!$c || isset($have[$c['id']])) continue;
            if ($by !== '') $c['by'] = $by;
            $rec['notes'][] = $c;
            $have[$c['id']] = true;
        }
    }
}

// ---------- create / change ----------
function lead_new_id(): string { return 'L' . rand_id(7); }

/** A lead typed in by hand. A phone number that is already there is refused (like Noja). */
function lead_create(array $b): array {
    $now = now_ms();
    $key = lead_phone_key(is_array($b['set'] ?? null) ? ($b['set']['phone'] ?? '') : ($b['phone'] ?? ''));
    if ($key !== '' && ($dup = lead_by_phone($key))) {
        json_out(409, ['error' => lead_dup_text($dup)] + (lead_can_see($dup) ? ['dup' => ['id' => $dup['id'], 'name' => $dup['name'] ?? '']] : []));
    }
    $sc = lead_scope();
    $owner = $sc ? ['id' => $sc['uid'], 'name' => $sc['name']] : lead_owner();
    $rec = ['id' => lead_new_id(), 'createdAt' => $now, 'stage' => 'new', 'type' => 'buyer', 'notes' => [], 'assignedTo' => $owner['id'], 'assignedToName' => $owner['name'], 'source' => 'دستی'];
    lead_apply_patch($rec, ['set' => $b['set'] ?? [], 'notes' => $b['notes'] ?? []], $now);
    if (trim((string) ($rec['name'] ?? '')) === '' && trim((string) ($rec['phone'] ?? '')) === '') throw new CrmError('نام یا شماره را بنویس.');
    $new = lead_insert($rec);
    lead_registered_sms($new);
    return $new;
}

/** Apply a patch, on the newest copy if someone saved in between. { lead, stale } */
function lead_patch(string $id, array $b): array {
    $base = (int) ($b['version'] ?? 0);
    $patch = is_array($b['patch'] ?? null) ? $b['patch'] : [];
    for ($i = 0; $i < 5; $i++) {
        $rec = lead_load($id);
        if (!$rec || !lead_can_see($rec)) throw new CrmError('این لید پیدا نشد (شاید حذف شده).');
        $v = (int) $rec['version'];
        $now = now_ms();
        $before = $rec;
        lead_apply_patch($rec, lead_guard_patch($rec, $patch), $now);
        $saved = lead_update($rec, $v);
        if (!$saved) continue;
        lead_log_change($before, $saved);
        $attempt = (int) (($patch['sms'] ?? [])['attempt'] ?? 0);
        if (in_array($attempt, [2, 4], true)) {
            $have = [];
            foreach ($before['notes'] ?? [] as $n) $have[$n['id'] ?? ''] = true;
            $fresh = 0;
            foreach ($saved['notes'] ?? [] as $n) if (!isset($have[$n['id'] ?? ''])) $fresh++;
            $saved = lead_sms_na($saved, $attempt, $fresh);
        }
        return ['lead' => lead_for_api($saved), 'stale' => $base > 0 && $base !== $v];
    }
    throw new CrmError('این لید هم‌زمان در حال تغییر است؛ چند لحظه بعد دوباره امتحان کن.');
}

/** What changed in a lead, for the activity log: one row per field (edits in a row merge into one); the phone number itself never goes in. */
function lead_log_change(array $old, array $new): void {
    if (empty($old['parsed']) && !empty($new['parsed'])) return; // the panel read the lead's text by itself: nobody edited anything
    $label = trim((string) ($new['name'] ?? '')) !== '' ? (string) $new['name'] : 'لید';
    foreach (['stage' => 'مرحله', 'type' => 'نوع', 'name' => 'نام', 'city' => 'شهر', 'source' => 'منبع', 'urgent' => 'فوری'] as $f => $fa) {
        $a = $old[$f] ?? null; $b = $new[$f] ?? null;
        if ($a !== $b) act_log('lead_edit', $label, '', $fa, is_bool($a) ? ($a ? 'بله' : 'خیر') : (string) $a, is_bool($b) ? ($b ? 'بله' : 'خیر') : (string) $b);
    }
    if (($old['assignedTo'] ?? null) !== ($new['assignedTo'] ?? null)) act_log('lead_assign', $label, 'به: ' . (string) ($new['assignedToName'] ?? ''));
    if (($old['phone'] ?? '') !== ($new['phone'] ?? '')) act_log('lead_edit', $label, 'شماره عوض شد');
    if (($old['request'] ?? '') !== ($new['request'] ?? '')) act_log('lead_edit', $label, 'متن درخواست عوض شد');
    if (jenc($old['want'] ?? null) !== jenc($new['want'] ?? null)) act_log('lead_edit', $label, 'خواسته‌ها عوض شد');
    $kinds = [];
    $have = [];
    foreach ($old['notes'] ?? [] as $n) $have[$n['id'] ?? ''] = true;
    foreach ($new['notes'] ?? [] as $n) if (!isset($have[$n['id'] ?? ''])) $kinds[] = (string) ($n['kind'] ?? 'note');
    if ($kinds) { $parts = []; foreach (array_count_values($kinds) as $k => $c) $parts[] = $k . ($c > 1 ? '×' . $c : ''); act_log('lead_note', $label, implode('، ', $parts)); }
}

/** A lead with money, a deal, a contract number, a visit or deal costs is never hard-deleted: it would change closed months. */
function lead_delete_blocked(array $l): bool {
    if (!empty($l['payments']) || !empty($l['saleDate']) || !empty($l['saleAt']) || !empty($l['contractNo']) || !empty($l['expertSplit']) || !empty($l['directCosts'])) return true;
    if (in_array($l['stage'] ?? '', LEAD_SALE_PLUS, true)) return true;
    if (function_exists('visit_rows') && visit_rows('lead_id = ?', [(string) ($l['id'] ?? '')])) return true;
    return false;
}

function lead_delete(string $id): void {
    leads_table();
    db()->prepare('DELETE FROM radyab_leads WHERE id = ?')->execute([$id]);
    next_seq();
    dash_cache_drop();
}

// ---------- leads that come in (machine intake, Excel import) ----------
/**
 * One incoming message: a new lead, or merged into the lead it belongs to — the same
 * external id / contact id, or the same phone. A second message of the same person adds a note
 * and makes the lead «فوری · دوباره پیام داد»; the same message again changes nothing.
 * $in: phone, name, instagram, request, source, extIds[], createdAt?, noteId, fields? (already read on the PC)
 * Returns ['status' => created|merged|same, 'id' => …, 'called' => bool].
 */
function lead_incoming(array $in, bool $imported, int $now): array {
    $key = lead_phone_key($in['phone'] ?? '');
    $ext = array_values(array_filter(array_map('strval', (array) ($in['extIds'] ?? [])), function ($x) { return preg_match('/^[a-z]+:[A-Za-z0-9:._-]{1,80}$/', $x) === 1; }));
    $req = mb_substr(trim((string) ($in['request'] ?? '')), 0, 3000);
    $at = isset($in['createdAt']) && is_numeric($in['createdAt']) && (int) $in['createdAt'] > 0 && (int) $in['createdAt'] <= $now ? (int) $in['createdAt'] : $now;
    $noteId = preg_match('/^[A-Za-z0-9:_-]{1,48}$/', (string) ($in['noteId'] ?? '')) ? (string) $in['noteId'] : 'in:' . substr(sha1($req . '|' . $key), 0, 16);
    if ($key === '' && !$ext) throw new CrmError('شمارهٔ موبایل معتبر نیست.');

    for ($i = 0; $i < 5; $i++) {
        $found = null;
        if ($ext) {
            foreach (leads_all() as $l) {
                if (array_intersect($ext, (array) ($l['extIds'] ?? []))) { $found = $l; break; }
            }
        }
        if (!$found && $key !== '') $found = lead_by_phone($key);

        if (!$found) {
            $owner = lead_pick_weighted() ?? lead_owner();
            $rec = [
                'id' => lead_new_id(), 'createdAt' => $at, 'stage' => 'new', 'type' => 'buyer',
                'name' => mb_substr(trim((string) ($in['name'] ?? '')), 0, 120), 'phone' => $key ?: mb_substr((string) ($in['phone'] ?? ''), 0, 20),
                'instagram' => mb_substr(trim((string) ($in['instagram'] ?? '')), 0, 80), 'source' => mb_substr(trim((string) ($in['source'] ?? '')), 0, 60) ?: LEAD_DEFAULT_SOURCE,
                'request' => $req, 'extIds' => $ext, 'assignedTo' => $owner['id'], 'assignedToName' => $owner['name'],
                'notes' => $req !== '' ? [['id' => $noteId, 't' => $at, 'kind' => 'info', 'text' => $req]] : [],
                'parsed' => false,
            ];
            if ($imported) $rec['imported'] = true;
            if (!empty($in['urgent'])) { $rec['urgent'] = true; $rec['urgentWhy'] = 'در پیام خواسته'; }
            if (is_array($in['fields'] ?? null)) { lead_apply_patch($rec, ['set' => $in['fields']], $now); $rec['parsed'] = true; }
            lead_insert($rec);
            if (!$imported) lead_registered_sms($rec);
            act_log('lead_assign', (string) (($rec['name'] ?? '') ?: 'لید'), 'به: ' . $owner['name'], null, null, null, ['id' => '', 'name' => 'خودکار']);
            return ['status' => 'created', 'id' => $rec['id'], 'called' => false];
        }

        $rec = $found;
        $v = (int) $rec['version'];
        $changed = false;
        $haveNote = false;
        foreach ($rec['notes'] ?? [] as $n) if (($n['id'] ?? '') === $noteId || ($req !== '' && ($n['kind'] ?? '') === 'info' && trim((string) ($n['text'] ?? '')) === $req)) $haveNote = true;
        if (trim((string) ($rec['request'] ?? '')) === $req) $haveNote = true;
        foreach ($ext as $x) if (!in_array($x, (array) ($rec['extIds'] ?? []), true)) { $rec['extIds'][] = $x; $changed = true; }
        if (trim((string) ($rec['name'] ?? '')) === '' && trim((string) ($in['name'] ?? '')) !== '') { $rec['name'] = mb_substr(trim((string) $in['name']), 0, 120); $changed = true; }
        if (trim((string) ($rec['instagram'] ?? '')) === '' && trim((string) ($in['instagram'] ?? '')) !== '') { $rec['instagram'] = mb_substr(trim((string) $in['instagram']), 0, 80); $changed = true; }
        if (!$haveNote && $req !== '') {
            $rec['notes'][] = ['id' => $noteId, 't' => $at, 'kind' => 'info', 'text' => 'دوباره پیام داد: ' . $req];
            $rec['urgent'] = true;
            $rec['urgentWhy'] = 'دوباره پیام داد';
            $rec['parsed'] = false; // the new message may say more: the panel fills what is still empty
            if (($rec['stage'] ?? 'new') === 'lost') { $rec['stage'] = ($rec['prevStage'] ?? '') && $rec['prevStage'] !== 'lost' ? $rec['prevStage'] : 'new'; }
            $changed = true;
        }
        $called = false;
        foreach ($rec['notes'] ?? [] as $n) if (($n['kind'] ?? '') === 'call') $called = true;
        if (!$changed) return ['status' => 'same', 'id' => $rec['id'], 'called' => $called];
        if (lead_update($rec, $v)) return ['status' => $haveNote ? 'same' : 'merged', 'id' => $rec['id'], 'called' => $called];
    }
    throw new CrmError('ذخیرهٔ لید به‌خاطر تغییر هم‌زمان ممکن نشد؛ دوباره بفرست.');
}

/** An imported row with a source name: the lead gets that external source if the name is one of the settings (no new source is made from a file). */
function lead_import_source(string $id, string $name): void {
    foreach (fin_sources() as $x) {
        if (!empty($x['active']) && mb_strtolower(trim((string) $x['name'])) === mb_strtolower(trim($name))) {
            try { lead_mutate($id, function (&$rec) use ($x) { $rec['leadSource'] = (string) $x['id']; return null; }); } catch (Throwable $e) { /* the lead is saved without it */ }
            return;
        }
    }
}

/** Rows read from an Excel file on the panel (oldest first, so a second message merges into the first). */
function leads_import(array $b): array {
    $rows = is_array($b['rows'] ?? null) ? array_slice($b['rows'], 0, 3000) : [];
    if (!$rows) throw new CrmError('ردیفی برای ورود نیست.');
    usort($rows, function ($x, $y) { return ((int) ($x['createdAt'] ?? 0)) <=> ((int) ($y['createdAt'] ?? 0)); });
    $now = now_ms();
    $out = ['created' => 0, 'merged' => 0, 'same' => 0, 'skipped' => 0, 'errors' => []];
    $touched = [];
    foreach ($rows as $i => $r) {
        if (!is_array($r)) { $out['skipped']++; continue; }
        try {
            $res = lead_incoming($r, true, $now);
            if ($res['status'] === 'created' && trim((string) ($r['sourceName'] ?? '')) !== '') lead_import_source($res['id'], (string) $r['sourceName']);
            $out[$res['status']]++;
            if ($res['status'] !== 'same') $touched[$res['id']] = true;
        } catch (CrmError $e) {
            $out['skipped']++;
            if (count($out['errors']) < 10) $out['errors'][] = 'ردیف ' . ($i + 1) . ': ' . $e->getMessage();
        }
    }
    // one message for the whole file, not one «۴ ساعت بی‌تماس» per lead
    $uncalled = 0;
    foreach (array_keys($touched) as $id) {
        $l = lead_load((string) $id);
        if (!$l) continue;
        $called = false;
        foreach ($l['notes'] ?? [] as $n) if (($n['kind'] ?? '') === 'call') $called = true;
        if (!$called && !lead_is_closed($l) && ($l['type'] ?? '') !== 'partner') $uncalled++;
    }
    $out['uncalled'] = $uncalled;
    if ($out['created'] + $out['merged'] > 0) {
        $file = mb_substr(trim((string) ($b['file'] ?? '')), 0, 80);
        if (function_exists('alerts_to_owner')) alerts_to_owner('system', 'leads-import-' . $now, '📥 ' . fa_num($out['created']) . ' لید' . ($file !== '' ? ' از «' . $file . '»' : '') . ' وارد شد',
            ($out['merged'] ? fa_num($out['merged']) . ' پیام دوباره؛ ' : '') . fa_num($uncalled) . ' تا هنوز بی‌تماس.', '#/leads');
    }
    return $out;
}

// ---------- machine intake keys (each key has the source name its leads get) ----------
function intake_keys(): array { $k = kv_get('intake_keys', []); return is_array($k) ? $k : []; }

function intake_keys_public(): array {
    return array_map(function ($k) {
        return ['id' => $k['id'], 'name' => $k['name'], 'createdAt' => $k['createdAt'] ?? null, 'lastAt' => $k['lastAt'] ?? null, 'count' => (int) ($k['count'] ?? 0), 'tail' => $k['tail'] ?? ''];
    }, intake_keys());
}

function intake_key_create(string $name): array {
    $name = mb_substr(trim($name), 0, 60);
    if ($name === '') $name = LEAD_DEFAULT_SOURCE;
    $plain = 'li_' . bin2hex(random_bytes(20));
    $keys = intake_keys();
    $id = rand_id(4);
    $keys[] = ['id' => $id, 'name' => $name, 'hash' => hash('sha256', $plain), 'tail' => substr($plain, -4), 'createdAt' => now_ms(), 'lastAt' => null, 'count' => 0];
    kv_set('intake_keys', $keys);
    return ['id' => $id, 'name' => $name, 'key' => $plain];
}

function intake_key_delete(string $id): void {
    kv_set('intake_keys', array_values(array_filter(intake_keys(), function ($k) use ($id) { return $k['id'] !== $id; })));
}

/** POST /api/lead-intake with X-Intake-Key: a machine sends one lead. No session; only adds or merges. */
function lead_intake(): void {
    $given = (string) ($_SERVER['HTTP_X_INTAKE_KEY'] ?? '');
    $keys = intake_keys();
    // no key made yet: the door is not there at all (404, not 403, so a scan learns nothing)
    if (!$keys) json_out(404, ['error' => 'not found']);
    $hit = null;
    if ($given !== '') foreach ($keys as $i => $k) if (hash_equals((string) $k['hash'], hash('sha256', $given))) { $hit = $i; break; }
    if ($hit === null) json_out(401, ['ok' => false, 'error' => 'unauthorized', 'message' => 'کلید دسترسی معتبر نیست']);
    $b = body_json(200000);
    $phone = (string) ($b['phone'] ?? $b['phone_number'] ?? '');
    $comment = (string) ($b['comment'] ?? $b['note'] ?? '');
    $ext = [];
    foreach (['external_id' => 'ext', 'id' => 'id', 'contact_id' => 'contact'] as $f => $p) {
        $v = trim((string) ($b[$f] ?? ''));
        if ($v !== '' && preg_match('/^[A-Za-z0-9._:-]{1,80}$/', $v)) $ext[] = "$p:$v";
    }
    if (mb_strlen((string) ($b['name'] ?? $b['full_name'] ?? '')) > 120 || mb_strlen($comment) > 3000) json_out(400, ['ok' => false, 'error' => 'field_too_long', 'message' => 'طول یکی از فیلدها بیش از حد مجاز است']);
    $now = now_ms();
    $at = null;
    if (isset($b['created_at']) && is_numeric($b['created_at'])) { $n = (float) $b['created_at']; $at = $n > 1e11 ? (int) $n : ($n > 1e9 ? (int) ($n * 1000) : null); }
    elseif (!empty($b['created_at']) && is_string($b['created_at']) && ($t = strtotime($b['created_at']))) $at = $t * 1000;
    try {
        $res = lead_incoming([
            'phone' => $phone, 'name' => (string) ($b['name'] ?? $b['full_name'] ?? ''), 'instagram' => (string) ($b['username'] ?? $b['instagram'] ?? ''),
            'request' => $comment, 'source' => $keys[$hit]['name'], 'extIds' => $ext, 'createdAt' => $at, 'urgent' => ($b['urgent'] ?? false) === true,
        ], false, $now);
    } catch (CrmError $e) {
        json_out(400, ['ok' => false, 'error' => 'invalid', 'message' => $e->getMessage()]);
    }
    $keys[$hit]['lastAt'] = $now;
    $keys[$hit]['count'] = (int) ($keys[$hit]['count'] ?? 0) + 1;
    kv_set('intake_keys', $keys);
    json_out(200, ['ok' => true, 'created' => $res['status'] === 'created', 'merged' => $res['status'] !== 'created', 'leadId' => $res['id']]);
}

// ---------- SMS to a lead ----------
function lead_sms_settings(): array {
    $s = kv_get('lead_sms', []);
    $out = LEAD_SMS_DEFAULT;
    if (is_array($s)) foreach ($s as $k => $v) if (array_key_exists($k, $out)) $out[$k] = $v;
    return $out;
}

function lead_sms_update(array $p): array {
    $s = lead_sms_settings();
    if (array_key_exists('enabled', $p)) $s['enabled'] = (bool) $p['enabled'];
    if (array_key_exists('text', $p)) { $t = mb_substr(trim((string) $p['text']), 0, 400); if ($t !== '') $s['text'] = $t; }
    if (array_key_exists('templateId', $p)) $s['templateId'] = max(0, (int) en_digits((string) $p['templateId']));
    if (array_key_exists('param', $p)) $s['param'] = preg_match('/^[A-Za-z0-9_]{1,30}$/', (string) $p['param']) ? (string) $p['param'] : 'NAME';
    if (array_key_exists('dailyCap', $p)) $s['dailyCap'] = max(0, min(500, (int) $p['dailyCap']));
    kv_set('lead_sms', $s);
    return lead_sms_public();
}

function lead_sms_public(): array {
    $s = lead_sms_settings();
    $n = notify_settings();
    $day = kv_get('lead_sms_day', ['day' => '', 'n' => 0]);
    $s['ready'] = $n['sms']['apiKey'] !== '' && ((int) $s['templateId'] > 0 || $n['sms']['line'] !== '');
    $s['today'] = ($day['day'] ?? '') === date('Y-m-d') ? (int) $day['n'] : 0;
    return $s;
}

/**
 * «جواب نداد» try 2 or 4: one SMS to the lead — once per try, with the daily cap, never at night.
 * With a pattern id (templateId) it goes as a pattern (verify), because free text from an
 * advertising line never reaches numbers on the operators' block list. The result is a note.
 */
function lead_sms_na(array $rec, int $attempt, int $newEvents = 0): array {
    $sent = is_array($rec['smsSent'] ?? null) ? $rec['smsSent'] : [];
    if (isset($sent[(string) $attempt])) return $rec;
    $s = lead_sms_settings();
    $n = notify_settings();
    $phone = lead_phone_key($rec['phone'] ?? '');
    $why = null;
    if (!empty($rec['deleted']) || ($rec['type'] ?? '') === 'partner' || lead_is_closed($rec)) $why = 'لید بسته است';
    elseif ($newEvents > 5) $why = 'بیش از ۵ رویداد در یک ذخیره';
    elseif (trim((string) ($rec['name'] ?? '')) === '') $why = 'نام ندارد';
    elseif (!$s['enabled']) $why = 'پیامک «تماس گرفتیم» خاموش است';
    elseif ($phone === '') $why = 'شمارهٔ موبایل ندارد';
    elseif ($n['sms']['apiKey'] === '') $why = 'کلید sms.ir تنظیم نشده';
    elseif ((int) $s['templateId'] <= 0 && $n['sms']['line'] === '') $why = 'خط پیامک تنظیم نشده';
    elseif (notify_is_quiet($n)) $why = 'ساعت سکوت شبانه';
    $day = kv_get('lead_sms_day', ['day' => '', 'n' => 0]);
    if (($day['day'] ?? '') !== date('Y-m-d')) $day = ['day' => date('Y-m-d'), 'n' => 0];
    if (!$why && (int) $day['n'] >= (int) $s['dailyCap']) $why = 'سقف روزانهٔ پیامک (' . fa_num($s['dailyCap']) . ') پر شده';
    $note = null;
    if ($why) {
        $note = 'پیامک «تماس گرفتیم» نرفت — ' . $why;
    } else {
        // claim the try first (one versioned save on a fresh read); if it fails or is already taken, nothing is sent
        $cur = lead_load($rec['id']);
        if (!$cur || isset(($cur['smsSent'] ?? [])[(string) $attempt])) return $rec;
        $cur['smsSent'] = (is_array($cur['smsSent'] ?? null) ? $cur['smsSent'] : []) + [(string) $attempt => now_ms()];
        $claimed = lead_update($cur, (int) $cur['version']);
        if (!$claimed) return $rec;
        $rec = $claimed;
        $name = trim((string) ($rec['name'] ?? ''));
        try {
            $q = ['type' => 'lead_na', 'phone' => $phone, 'key' => $n['sms']['apiKey'], 'ref' => ['lead' => (string) $rec['id']]];
            if ((int) $s['templateId'] > 0) $q += ['tpl' => (string) (int) $s['templateId'], 'verify' => ['templateId' => (int) $s['templateId'], 'parameters' => [['name' => $s['param'] ?: 'NAME', 'value' => $name]]]];
            else $q += ['tpl' => 'line:' . (int) $n['sms']['line'], 'bulk' => ['line' => (int) $n['sms']['line'], 'text' => str_replace('{name}', $name, $s['text'])]];
            $r = sms_send($q);
            if ($r['state'] === 'skipped' || $r['state'] === 'test' || $r['thrown']) throw new CrmError($r['reason']);
            if (!$r['ok']) throw new CrmError('پاسخ sms.ir: ' . ($r['data']['message'] ?? $r['code']));
            $day['n'] = (int) $day['n'] + 1;
            kv_set('lead_sms_day', $day);
            $note = 'پیامک «تماس گرفتیم» رفت (تلاش ' . fa_digits((string) $attempt) . ((int) $s['templateId'] > 0 ? '، با پترن' : '') . ')';
        } catch (Throwable $e) {
            $note = 'پیامک «تماس گرفتیم» نرفت — ' . $e->getMessage();
        }
    }
    // the try is marked even if it did not go: the next «جواب نداد» does not send this one late
    for ($i = 0; $i < 5; $i++) {
        $cur = lead_load($rec['id']);
        if (!$cur) return $rec;
        $cur['smsSent'] = (is_array($cur['smsSent'] ?? null) ? $cur['smsSent'] : []) + [(string) $attempt => now_ms()];
        $cur['notes'][] = ['id' => 'sms' . $attempt . rand_id(3), 't' => now_ms(), 'kind' => 'sms', 'text' => $note];
        $saved = lead_update($cur, (int) $cur['version']);
        if ($saved) return $saved;
    }
    return $rec;
}

// ---------- the ads that fit each buyer (sent by the bot: src/leadbot.js) ----------
const LEAD_FEED_WANT = ['models', 'exclude', 'priceMin', 'priceMax', 'yearMin', 'yearMax', 'kmMax', 'gearbox', 'colors', 'body', 'noBody', 'origin', 'noChinese', 'bodyCond', 'visitCity', 'cash'];

/**
 * What the bot gets to match the open buyers: id, type and the wanted car only (models, excluded
 * models, budget, years, mileage, gearbox, colour, body, origin, «بدون چینی», body condition, city).
 * Never the name, phone, Instagram, the request text or the notes.
 */
/**
 * The makes that count as Chinese for «بدون چینی», as set in «تنظیمات ← پیگیری لید»; null = the
 * default list of src/leadmatch.js (the panels and the bot both use it from there).
 */
function lead_chinese(): ?array {
    $v = kv_get('lead_chinese', null);
    return is_array($v) && $v ? array_values($v) : null;
}

/** null or [] = back to the default list. Names are kept as typed (the JS side normalizes them). */
function lead_chinese_set($list): void {
    if (!is_array($list) || !$list) { kv_set('lead_chinese', null); return; }
    $out = [];
    foreach (array_slice($list, 0, 300) as $x) {
        $x = trim(mb_substr(preg_replace('/[\x00-\x1f]/u', '', (string) $x) ?? '', 0, 40));
        if ($x !== '' && !in_array($x, $out, true)) $out[] = $x;
    }
    kv_set('lead_chinese', $out ?: null);
}

function lead_match_feed(): array {
    $out = [];
    foreach (leads_all() as $l) {
        if (!is_array($l['want'] ?? null) || lead_is_closed($l) || !in_array($l['type'] ?? 'buyer', ['buyer', 'trade'], true)) continue;
        $w = [];
        foreach (LEAD_FEED_WANT as $k) if (array_key_exists($k, $l['want'])) $w[$k] = $l['want'][$k];
        foreach (['models', 'exclude'] as $k) if (isset($w[$k]) && is_array($w[$k])) {
            $w[$k] = array_values(array_map(function ($m) { return ['label' => (string) ($m['label'] ?? ''), 'keys' => array_values((array) ($m['keys'] ?? []))]; }, array_filter($w[$k], 'is_array')));
        }
        if (empty($w['visitCity']) && !empty($l['city'])) $w['visitCity'] = (string) $l['city'];
        // the stage and a paid flag decide who gets the auto-search (src/leadbot.js); never an amount
        $out[] = ['id' => $l['id'], 'type' => $l['type'] ?? 'buyer', 'stage' => $l['stage'] ?? 'new', 'paid' => lead_is_paid($l), 'want' => $w];
    }
    return $out;
}
function lead_matches_table(): void {
    static $done = false;
    if ($done) return;
    $sqlite = RADYAB_DB_DRIVER === 'sqlite';
    $text = $sqlite ? 'TEXT' : 'LONGTEXT';
    $engine = $sqlite ? '' : ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';
    db()->exec("CREATE TABLE IF NOT EXISTS radyab_lead_matches (id VARCHAR(32) PRIMARY KEY, data $text NOT NULL, at BIGINT NOT NULL DEFAULT 0)$engine");
    $done = true;
}

/** id → { tokens, at, since, seen } */
function lead_matches_all(): array {
    lead_matches_table();
    $out = [];
    foreach (db()->query('SELECT id, data FROM radyab_lead_matches')->fetchAll() as $r) $out[$r['id']] = jdec($r['data']) ?: [];
    return $out;
}

/**
 * The bot's matches: { at, matches: { leadId: { tokens: [...], good: [{ t, f }] } } }.
 * They live apart from the lead (no new version of the lead every 10 minutes). The first time a
 * lead is seen only its good ads are noted; later a good ad first seen after that makes the lead
 * «فوری · N آگهی تازه جور شد» — once per ad.
 */
function lead_matches_save(array $b): array {
    lead_matches_table();
    $in = is_array($b['matches'] ?? null) ? $b['matches'] : [];
    $now = now_ms();
    $all = lead_matches_all();
    $urgent = 0;
    $tok = function ($t) { return is_string($t) && preg_match('/^[A-Za-z0-9_-]{4,32}$/', $t); };
    foreach (array_slice($in, 0, 2000, true) as $id => $m) {
        $id = (string) $id;
        if (!preg_match('/^L[a-f0-9]{14}$/', $id) || !is_array($m)) continue;
        $tokens = array_values(array_filter(array_slice((array) ($m['tokens'] ?? []), 0, 60), $tok));
        $good = [];
        foreach (array_slice((array) ($m['good'] ?? []), 0, 60) as $g) if (is_array($g) && $tok($g['t'] ?? null)) $good[] = ['t' => $g['t'], 'f' => (int) ($g['f'] ?? 0)];
        // the bot's current price of each matched ad (a drop against the last one seen makes the lead urgent)
        $prices = [];
        foreach (array_slice((array) ($m['p'] ?? []), 0, 60, true) as $t => $pr) if ($tok((string) $t) && is_numeric($pr) && $pr > 0) $prices[(string) $t] = (int) $pr;
        $prev = $all[$id] ?? null;
        $data = ['tokens' => $tokens, 'good' => array_column($good, 't'), 'at' => $now, 'prices' => $prices];
        $dropped = 0;
        if ($prev !== null) foreach ($prices as $t => $pr) { $old = $prev['prices'][$t] ?? null; if ($old && $pr < $old) $dropped++; }
        $fresh = [];
        if ($prev === null) {
            $data['since'] = $now;
            $data['seen'] = array_column($good, 't');
        } else {
            $data['since'] = (int) ($prev['since'] ?? $now);
            $seen = (array) ($prev['seen'] ?? []);
            foreach ($good as $g) if ($g['f'] > $data['since'] && !in_array($g['t'], $seen, true)) $fresh[] = $g['t'];
            $data['seen'] = array_slice(array_values(array_unique(array_merge($seen, array_column($good, 't')))), -500);
        }
        db()->prepare('REPLACE INTO radyab_lead_matches (id, data, at) VALUES (?, ?, ?)')->execute([$id, jenc($data), $now]);
        if ($fresh || $dropped) {
            $l = lead_load($id);
            if (!$l || lead_is_closed($l) || in_array($l['type'] ?? 'buyer', ['seller', 'partner'], true)) continue;
            $why = $fresh ? fa_num(count($fresh)) . ' آگهی تازه جور شد' : fa_num($dropped) . ' آگهی جورشده ارزان شد';
            try {
                lead_patch($id, ['patch' => ['set' => ['urgent' => true, 'urgentWhy' => $why], 'notes' => [['id' => 'm' . rand_id(5), 'kind' => 'event', 'text' => $why . ($fresh ? ' (با قیمت خوب)' : '')]]]]);
                $urgent++;
            } catch (CrmError $e) { /* the lead is gone */ }
        }
    }
    return ['ok' => true, 'urgent' => $urgent];
}

// ---------- «۴ ساعت کاری بی‌تماس»: one message to the phone per lead ----------
const LEAD_WORK_DEFAULT = ['days' => [6, 0, 1, 2, 3, 4], 'from' => 9, 'to' => 20]; // Saturday to Thursday (date('w'): 0 = Sunday)
const LEAD_ALERT_HOURS = 4;

function lead_work(): array {
    $w = kv_get('lead_work', []);
    $out = LEAD_WORK_DEFAULT;
    if (is_array($w)) {
        if (isset($w['days']) && is_array($w['days'])) $out['days'] = array_values(array_unique(array_filter(array_map('intval', $w['days']), function ($d) { return $d >= 0 && $d <= 6; })));
        foreach (['from', 'to'] as $k) if (isset($w[$k]) && is_numeric($w[$k])) $out[$k] = max(0, min(24, (int) $w[$k]));
    }
    if ($out['to'] <= $out['from']) $out = LEAD_WORK_DEFAULT;
    return $out;
}

/** Working time (ms) between two times, by the work days and hours (the same rule as src/leads.js workMs). */
function lead_work_ms(int $from, int $to, ?array $w = null): int {
    $w = $w ?? lead_work();
    if ($to <= $from) return 0;
    $tz = new DateTimeZone(date_default_timezone_get());
    $d = (new DateTime('@' . intdiv($from, 1000)))->setTimezone($tz);
    $d->setTime(0, 0, 0);
    $total = 0;
    for ($i = 0; $i < 120 && $d->getTimestamp() * 1000 < $to; $i++) {
        if (in_array((int) $d->format('w'), $w['days'], true)) {
            $a = (clone $d)->setTime($w['from'], 0, 0)->getTimestamp() * 1000;
            $b = $w['to'] >= 24 ? (clone $d)->modify('+1 day')->getTimestamp() * 1000 : (clone $d)->setTime($w['to'], 0, 0)->getTimestamp() * 1000;
            $s = max($a, $from);
            $e = min($b, $to);
            if ($e > $s) $total += $e - $s;
        }
        $d->modify('+1 day');
    }
    return $total;
}

/**
 * A lead that came in by hand or by machine and has had no call for 4 working hours: one message
 * to the phone (Bale/Telegram/SMS of «یادآوری روی گوشی»). Leads from an Excel import never (their
 * file had one summary), nor leads older than 3 days (so the first run does not send a flood).
 */
function leads_alert_tick(bool $force = false): int {
    $last = (int) kv_get('lead_alert_at', 0);
    $now = now_ms();
    if (!$force && $now - $last < 60000) return 0;
    kv_set('lead_alert_at', $now);
    leads_table();
    lead_deadline_tick($now);
    visits_tick($now);
    if (function_exists('sm_tick')) sm_tick($now);
    if (function_exists('ct_tick')) ct_tick($now);
    $w = lead_work();
    $n = 0;
    foreach (leads_all() as $l) {
        if (!empty($l['imported']) || !empty($l['alertedAt']) || ($l['type'] ?? '') === 'partner' || lead_is_closed($l)) continue;
        $c = (int) ($l['createdAt'] ?? 0);
        if ($c < $now - 3 * 86400000) continue;
        $called = false;
        foreach ($l['notes'] ?? [] as $x) if (($x['kind'] ?? '') === 'call') { $called = true; break; }
        if ($called || lead_work_ms($c, $now, $w) < LEAD_ALERT_HOURS * 3600000) continue;
        if (function_exists('alerts_emit')) {
            try {
                $who = (string) ($l['name'] ?? '') !== '' ? (string) $l['name'] : (string) ($l['phone'] ?? 'لید');
                $to = (string) ($l['assignedTo'] ?? '') !== '' ? user_by_id((string) $l['assignedTo']) : null;
                if (!$to || !$to['active']) $to = user_by_id(PERM_OWNER_USER);
                if ($to) alerts_emit($to, 'uncalled', 'uncalled:' . $l['id'], '⏰ بی‌تماس: ' . $who, fa_num(LEAD_ALERT_HOURS) . ' ساعت کاری گذشته و هنوز تماسی ثبت نشده' . (!empty($l['phone']) ? ' · ' . fa_digits((string) $l['phone']) : ''), '#/leads?id=' . $l['id']);
                alerts_digest_uncalled($who . (!empty($l['assignedToName']) ? ' (' . $l['assignedToName'] . ')' : ''), $now);
            } catch (Throwable $e) { err_record('php', $e->getMessage(), basename($e->getFile()), $e->getLine(), ''); }
        }
        // marked even when no phone channel is set up: turning one on later sends no old alerts
        for ($i = 0; $i < 3; $i++) {
            $cur = lead_load($l['id']);
            if (!$cur) break;
            $cur['alertedAt'] = $now;
            if (lead_update($cur, (int) $cur['version'])) break;
        }
        $n++;
    }
    return $n;
}

// ---------- routes ----------
/** The session of the online panel, or the PC panel through its server (bot key). */
function require_user_or_bot(): void {
    if (!empty($_SERVER['HTTP_X_RADYAB_KEY'])) { require_bot(); $GLOBALS['RADYAB_ACTOR'] = ''; return; }
    require_user();
    $GLOBALS['RADYAB_ACTOR'] = perm_actor()['name']; // who wrote a note
}

function leads_route(string $path, string $method): void {
    if ($path === '/lead-intake' && $method === 'POST') lead_intake();
    require_user_or_bot();
    leads_table();
    if ($path === '/leads' && $method === 'GET') {
        leads_alert_tick(true); // the list is read about every 30 s while the page is open
        $leads = leads_for_api(); // only the leads this user may see, each cut as he may see it
        $mt = lead_matches_all();
        foreach ($leads as &$l) if (isset($mt[$l['id']])) $l['matches'] = ['tokens' => $mt[$l['id']]['tokens'] ?? [], 'good' => $mt[$l['id']]['good'] ?? [], 'at' => $mt[$l['id']]['at'] ?? null];
        unset($l);
        json_out(200, ['leads' => $leads, 'now' => now_ms(), 'seq' => lead_list_seq($leads), 'sms' => lead_sms_for_user(), 'owner' => lead_owner(), 'work' => lead_work(), 'chinese' => lead_chinese(), 'priceList' => pay_items_public(), 'linkSms' => lead_link_sms_state(), 'canPay' => radyab_can('leads.pay_confirm')] + (radyab_can('leads.assign') ? ['sources' => fin_sources_brief(), 'assignees' => lead_assignees()] : []));
    }
    // the bot only: what it needs to match each open buyer — no name, phone or Instagram (src/leadbot.js)
    if ($path === '/leads/match-feed' && $method === 'GET') {
        if (empty($_SERVER['HTTP_X_RADYAB_KEY'])) json_out(403, ['error' => 'فقط ربات']);
        json_out(200, ['leads' => lead_match_feed(), 'now' => now_ms(), 'chinese' => lead_chinese()]);
    }
    // the bot only: the ads that fit each buyer (src/leadbot.js)
    if ($path === '/leads/matches' && $method === 'POST') {
        if (empty($_SERVER['HTTP_X_RADYAB_KEY'])) json_out(403, ['error' => 'فقط ربات']);
        json_out(200, lead_matches_save(body_json(5000000)));
    }
    if ($path === '/leads' && $method === 'POST') { $l = lead_create(body_json(200000)); act_log('lead_add', (string) (($l['name'] ?? '') ?: 'لید'), 'منبع: ' . (string) ($l['source'] ?? '')); json_out(200, ['lead' => lead_for_api($l)]); }
    if ($path === '/leads/import' && $method === 'POST') { $r = leads_import(body_json(20000000)); act_log('lead_import', ($r['created'] ?? 0) . ' لید', ($r['merged'] ?? 0) . ' دوباره'); json_out(200, $r); }
    // the Excel/CSV export: the same leads and the same masking as the list
    if ($path === '/leads/export.csv' && $method === 'GET') {
        $rows = leads_for_api();
        $esc = function ($v) { $v = (string) $v; if ($v !== '' && strpbrk($v[0], '=+-@') !== false) $v = "'" . $v; return '"' . str_replace('"', '""', $v) . '"'; };
        $out = "\xEF\xBB\xBF" . implode(',', array_map($esc, ['نام', 'شماره', 'نوع', 'مرحله', 'منبع', 'شهر', 'کارشناس', 'تاریخ ثبت'])) . "\r\n";
        foreach ($rows as $l) $out .= implode(',', array_map($esc, [$l['name'] ?? '', $l['phone'] ?? '', $l['type'] ?? '', $l['stage'] ?? '', $l['source'] ?? '', $l['city'] ?? '', $l['assignedToName'] ?? '', date('Y-m-d H:i', intdiv((int) ($l['createdAt'] ?? 0), 1000))])) . "\r\n";
        act_log('lead_export', count($rows) . ' لید', lead_scope() && !lead_scope()['phone'] ? 'شماره ناقص' : 'شماره کامل');
        header('Content-Type: text/csv; charset=utf-8');
        header('Content-Disposition: attachment; filename="leads-' . date('Y-m-d') . '.csv"');
        header('Cache-Control: no-store');
        echo $out;
        exit;
    }
    if ($path === '/leads/redistribute' && $method === 'POST') {
        $b = body_json(2000);
        json_out(200, lead_redistribute(!empty($b['confirm'])));
    }
    if ($path === '/leads/transfer' && $method === 'POST') {
        $b = body_json(2000);
        json_out(200, lead_transfer((string) ($b['from'] ?? ''), (string) ($b['to'] ?? ''), !empty($b['confirm'])));
    }
    if ($path === '/leads/settings' && $method === 'GET') json_out(200, ['sms' => lead_sms_public(), 'keys' => intake_keys_public(), 'work' => lead_work(), 'chinese' => lead_chinese(), 'weights' => lead_weights_public()]);
    if ($path === '/leads/settings' && $method === 'POST') {
        $b = body_json(20000);
        if (array_key_exists('weights', $b)) { lead_weights_set($b['weights']); unset($b['weights']); }
        if (isset($b['work']) && is_array($b['work'])) { kv_set('lead_work', $b['work']); unset($b['work']); }
        if (array_key_exists('chinese', $b)) { lead_chinese_set($b['chinese']); unset($b['chinese']); }
        json_out(200, ['sms' => lead_sms_update($b), 'keys' => intake_keys_public(), 'work' => lead_work(), 'chinese' => lead_chinese(), 'weights' => lead_weights_public()]);
    }
    if ($path === '/leads/keys' && $method === 'POST') { $b = body_json(5000); json_out(200, intake_key_create((string) ($b['name'] ?? ''))); }
    if (preg_match('#^/leads/keys/([a-f0-9]{8})$#', $path, $m) && $method === 'DELETE') { intake_key_delete($m[1]); json_out(200, ['ok' => true, 'keys' => intake_keys_public()]); }
    if ($path === '/leads/pay-settings' && $method === 'GET') json_out(200, pay_settings());
    if ($path === '/leads/pay-settings' && $method === 'POST') { $r = pay_settings_save(body_json(60000)); act_log('settings_change', 'نرخ‌نامه و پرداخت', ''); json_out(200, $r); }
    if ($path === '/leads/messages' && $method === 'GET') json_out(200, ['messages' => lead_msgs(), 'vars' => LP_MSG_VARS]);
    if ($path === '/leads/messages' && $method === 'POST') { $r = lead_msgs_save(body_json(60000)); act_log('settings_change', 'پیامک‌های مشتری', ''); json_out(200, ['messages' => $r, 'vars' => LP_MSG_VARS]); }
    // «پرداخت شد»: the case is made from the lead and the lead closed (cases.php); the same case again if clicked twice
    if (preg_match('#^/leads/(L[a-f0-9]{14})/handoff$#', $path, $m) && $method === 'POST') { $r = case_handoff($m[1]); json_out(200, ['case' => case_for_api($r['case']), 'lead' => lead_for_api($r['lead']), 'created' => $r['created']]); }
    if (preg_match('#^/leads/(L[a-f0-9]{14})/pay$#', $path, $m) && $method === 'POST') json_out(200, ['lead' => lead_for_api(lead_pay_add($m[1], body_json(5000)))]);
    if (preg_match('#^/leads/(L[a-f0-9]{14})/pay/([a-f0-9]{8})$#', $path, $m) && $method === 'POST') { $b = body_json(2000); json_out(200, ['lead' => lead_for_api(lead_pay_decide($m[1], $m[2], (string) ($b['action'] ?? '')))]); }
    if (preg_match('#^/leads/(L[a-f0-9]{14})/contract$#', $path, $m) && $method === 'POST') json_out(200, ['lead' => lead_for_api(lead_contract_set($m[1], body_json(2000)))]);
    if (preg_match('#^/leads/(L[a-f0-9]{14})/msg$#', $path, $m) && $method === 'POST') { $b = body_json(2000); json_out(200, lead_link_sms($m[1], (string) ($b['kind'] ?? ''), is_array($b['vars'] ?? null) ? $b['vars'] : [])); }
    if (preg_match('#^/leads/(L[a-f0-9]{14})/trade$#', $path, $m) && $method === 'POST') json_out(200, ['lead' => lead_for_api(fin_trade_set($m[1], body_json(20000)))]);
    if (preg_match('#^/leads/(L[a-f0-9]{14})/settle$#', $path, $m) && $method === 'POST') { $b = body_json(2000); json_out(200, ['lead' => lead_for_api(fin_settle($m[1], !empty($b['manual'])))]); }
    if ($path === '/leads/contracts' && $method === 'GET') json_out(200, ['contracts' => lead_contracts_list()]);
    if (preg_match('#^/leads/(L[a-f0-9]{14})/contract-data$#', $path, $m) && $method === 'POST') json_out(200, lead_contract_data($m[1]));
    if (preg_match('#^/leads/(L[a-f0-9]{14})/contract-print$#', $path, $m) && $method === 'POST') json_out(200, lead_contract_print($m[1]));
    if ($path === '/leads/visits' && $method === 'GET') json_out(200, ['visits' => visits_for_api(), 'now' => now_ms()]);
    if ($path === '/leads/visits' && $method === 'POST') json_out(200, ['visit' => visit_create(body_json(10000))]);
    if (preg_match('#^/leads/visits/([a-f0-9]{8})$#', $path, $m) && $method === 'POST') json_out(200, ['visit' => visit_update($m[1], body_json(10000))]);
    if (preg_match('#^/leads/(L[a-f0-9]{14})$#', $path, $m)) {
        if ($method === 'POST') { $b = body_json(200000); json_out(200, isset($b['refer']) ? lead_refer($m[1], $b) : lead_patch($m[1], $b)); }
        if ($method === 'DELETE') {
            $l = lead_load($m[1]);
            if (!$l || !lead_can_see($l)) json_out(404, ['error' => 'این لید پیدا نشد (شاید حذف شده).']);
            if (lead_delete_blocked($l)) json_out(409, ['error' => 'این لید پرداخت یا معامله دارد و حذف نمی‌شود؛ برای کنار گذاشتنش مرحله را «از دست رفته» بگذارید.']);
            lead_delete($m[1]);
            act_log('lead_delete', (string) (($l['name'] ?? '') ?: 'لید'), '');
            json_out(200, ['ok' => true]);
        }
    }
    json_out(404, ['error' => 'not found']);
}
