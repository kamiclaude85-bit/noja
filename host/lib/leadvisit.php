<?php
/**
 * Phase 2B: visits of a buyer lead (page #/visits), the visit reminder, the decision deadline after an inspection,
 * and the data of the contract print (contract number, full phone).
 *
 *   visit { id, leadId, adToken?, carTitle, carUrl?, price?, at (ms), place, expertId, status planned|done|cancelled,
 *           result liked|rejected|needs_inspection|'', note, reminded?, createdAt, createdBy }
 * Visits are in their own table (the lead record is not touched except for its stage and a note). The visits already
 * stored on the ads («قرار بازدید») are not migrated: the page shows them read-only from the ads.
 */
declare(strict_types=1);

if (!defined('RADYAB')) { http_response_code(403); exit('Forbidden'); }

const VISIT_STATUS = ['planned', 'done', 'cancelled'];
const VISIT_RESULT = ['', 'liked', 'rejected', 'needs_inspection'];
const VISIT_REMIND_MS = 2 * 3600000;
const INSPECT_DECISION_MS = 48 * 3600000; // contract clause 5-2

function visits_table(): void
{
    static $done = false;
    if ($done) return;
    $sqlite = RADYAB_DB_DRIVER === 'sqlite';
    $text = $sqlite ? 'TEXT' : 'LONGTEXT';
    $engine = $sqlite ? '' : ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';
    db()->exec("CREATE TABLE IF NOT EXISTS radyab_visits (id VARCHAR(16) PRIMARY KEY, lead_id VARCHAR(32) NOT NULL, at BIGINT NOT NULL DEFAULT 0, status VARCHAR(12) NOT NULL DEFAULT 'planned', rec $text NOT NULL)$engine");
    $done = true;
}

function visit_rows(string $where = '', array $args = []): array
{
    visits_table();
    $st = db()->prepare('SELECT rec FROM radyab_visits' . ($where !== '' ? ' WHERE ' . $where : '') . ' ORDER BY at ASC');
    $st->execute($args);
    $out = [];
    foreach ($st->fetchAll() as $r) { $v = jdec($r['rec']); if (is_array($v)) $out[] = $v; }
    return $out;
}

function visit_load(string $id): ?array
{
    $r = visit_rows('id = ?', [$id]);
    return $r[0] ?? null;
}

function visit_save(array $v, bool $new): void
{
    visits_table();
    dash_cache_drop();
    if ($new) db()->prepare('INSERT INTO radyab_visits (id, lead_id, at, status, rec) VALUES (?, ?, ?, ?, ?)')->execute([$v['id'], $v['leadId'], $v['at'], $v['status'], jenc($v)]);
    else db()->prepare('UPDATE radyab_visits SET lead_id = ?, at = ?, status = ?, rec = ? WHERE id = ?')->execute([$v['leadId'], $v['at'], $v['status'], jenc($v), $v['id']]);
}

function visit_clean(array $b, array $base): array
{
    $s = function ($k, int $n) use ($b, $base) { return array_key_exists($k, $b) ? mb_substr(trim((string) $b[$k]), 0, $n) : (string) ($base[$k] ?? ''); };
    $v = $base;
    $v['carTitle'] = $s('carTitle', 120);
    $v['adToken'] = $s('adToken', 40);
    $url = $s('carUrl', 300);
    $v['carUrl'] = preg_match('#^https?://#i', $url) ? $url : '';
    $v['place'] = $s('place', 200);
    $v['fromMatch'] = $s('fromMatch', 40); // the seller car this visit came from (phase 4)
    $v['note'] = $s('note', 500);
    $v['expertId'] = $s('expertId', 40);
    if (array_key_exists('price', $b)) $v['price'] = max(0, (int) en_digits((string) $b['price']));
    if (array_key_exists('at', $b)) { $at = (int) $b['at']; if ($at <= 0) throw new CrmError('زمان بازدید را مشخص کنید.'); $v['at'] = $at; }
    if (array_key_exists('status', $b)) { if (!in_array($b['status'], VISIT_STATUS, true)) throw new CrmError('وضعیت نامعتبر.'); $v['status'] = $b['status']; }
    if (array_key_exists('result', $b)) { if (!in_array($b['result'], VISIT_RESULT, true)) throw new CrmError('نتیجه نامعتبر.'); $v['result'] = $b['result']; }
    if (trim((string) $v['carTitle']) === '') throw new CrmError('نام یا مشخصات خودرو را بنویسید.');
    return $v;
}

/** What the page gets: the visits of the leads this user may see, with the lead's name and the expert's. */
function visits_for_api(): array
{
    $out = [];
    $leads = [];
    foreach (visit_rows() as $v) {
        $id = (string) $v['leadId'];
        if (!array_key_exists($id, $leads)) { $l = lead_load($id); $leads[$id] = $l && lead_can_see($l) ? lead_for_api($l) : null; }
        $l = $leads[$id];
        if (!$l) continue;
        $ex = !empty($v['expertId']) ? user_by_id((string) $v['expertId']) : null;
        $out[] = $v + ['leadName' => (string) (($l['name'] ?? '') ?: ($l['phone'] ?? '')), 'leadStage' => (string) ($l['stage'] ?? ''), 'leadOwner' => (string) ($l['assignedTo'] ?? ''), 'expertName' => $ex ? (string) $ex['name'] : ''];
    }
    return $out;
}

function visit_create(array $b): array
{
    $leadId = (string) ($b['leadId'] ?? '');
    $lead = lead_load($leadId);
    if (!$lead || !lead_can_see($lead)) throw new CrmError('این لید پیدا نشد.');
    $now = now_ms();
    $v = visit_clean($b + ['at' => 0], ['id' => rand_id(4), 'leadId' => $leadId, 'status' => 'planned', 'result' => '', 'createdAt' => $now, 'createdBy' => lead_actor_name(), 'expertId' => (string) ($lead['assignedTo'] ?? '')]);
    if (!array_key_exists('at', $b)) throw new CrmError('زمان بازدید را مشخص کنید.');
    visit_save($v, true);
    // the first planned visit moves a PAID buyer to «بازدید» (an unpaid one stays where it is: the 2A gate)
    lead_mutate($leadId, function (&$rec) use ($v, $now) {
        if (lead_is_paid($rec) && in_array($rec['stage'] ?? 'new', ['new', 'feasibility', 'await_pay', 'active'], true)) $rec['stage'] = 'visit';
        lead_note_add($rec, 'قرار بازدید ثبت شد: ' . $v['carTitle'] . ' — ' . jalali_date((int) $v['at']) . ' ساعت ' . jalali_time((int) $v['at']), $now);
        return null;
    });
    act_log('visit', (string) (($lead['name'] ?? '') ?: 'لید'), $v['carTitle'] . ' ' . jalali_date((int) $v['at']));
    return $v;
}

function visit_update(string $id, array $b): array
{
    $old = visit_load($id);
    if (!$old) throw new CrmError('این بازدید پیدا نشد.');
    $lead = lead_load((string) $old['leadId']);
    if (!$lead || !lead_can_see($lead)) throw new CrmError('این بازدید پیدا نشد.');
    $v = visit_clean($b, $old);
    if ($v['at'] !== $old['at']) $v['reminded'] = false;
    visit_save($v, false);
    $now = now_ms();
    if ($v['status'] !== $old['status'] || $v['result'] !== $old['result']) {
        $label = ['planned' => 'برنامه‌ریزی‌شده', 'done' => 'انجام شد', 'cancelled' => 'لغو شد'][$v['status']];
        $res = ['liked' => 'پسندید', 'rejected' => 'رد کرد', 'needs_inspection' => 'نیاز به کارشناسی'][$v['result']] ?? '';
        try {
            lead_mutate((string) $v['leadId'], function (&$rec) use ($v, $label, $res, $now) { lead_note_add($rec, 'بازدید «' . $v['carTitle'] . '» ' . $label . ($res !== '' ? ' — ' . $res : ''), $now); return null; });
        } catch (Throwable $e) { /* the note is a courtesy */ }
    }
    act_log('visit', (string) (($lead['name'] ?? '') ?: 'لید'), $v['carTitle'] . ' ' . $v['status'] . ($v['result'] !== '' ? ' ' . $v['result'] : ''));
    return $v;
}

/** The reminder 2 hours before (once, quiet hours respected for the customer), and the decision deadlines of inspections. */
function visits_tick(int $now): void
{
    try {
        foreach (visit_rows("status = 'planned' AND at > ? AND at <= ?", [$now, $now + VISIT_REMIND_MS]) as $v) {
            if (!empty($v['reminded'])) continue;
            $lead = lead_load((string) $v['leadId']);
            if (!$lead) continue;
            $ex = !empty($v['expertId']) ? user_by_id((string) $v['expertId']) : null;
            $when = fa_digits(jalali_date((int) $v['at'])) . ' ساعت ' . fa_digits(jalali_time((int) $v['at']));
            remind_expert((string) (($v['expertId'] ?? '') ?: ($lead['assignedTo'] ?? '')), 'visit-' . $v['id'], '🚗 بازدید ' . $when, ($lead['name'] ?? '') . ' — ' . $v['carTitle'] . ($v['place'] !== '' ? ' (' . $v['place'] . ')' : ''), '#/visits', true);
            notify_send('visit-' . $v['id'], '🚗 بازدید ' . $when . ': ' . ($lead['name'] ?? '') . ' — ' . $v['carTitle'] . ($v['place'] !== '' ? ' (' . $v['place'] . ')' : '') . ($ex ? ' · کارشناس: ' . $ex['name'] : ''), true);
            $r = lead_msg_send('visit_reminder', $lead, ['date' => fa_digits(jalali_date((int) $v['at'])), 'time' => fa_digits(jalali_time((int) $v['at'])), 'place' => (string) $v['place'],
                'expert' => $ex ? (string) $ex['name'] : '', 'expertPhone' => $ex ? fa_digits((string) ($ex['phone'] ?? '')) : ''], true);
            if ($r['ok'] || (string) $r['message'] !== 'ساعت سکوت شبانه') { $v['reminded'] = true; visit_save($v, false); } // quiet hours: tried again next minute
        }
    } catch (Throwable $e) { /* a failing reminder must not stop the other ticks */ }
    try {
        foreach (leads_all() as $l) {
            $dl = (int) ($l['decisionDeadline'] ?? 0);
            if ($dl <= 0 || $dl > $now || (int) ($l['decisionNoted'] ?? 0) >= $dl || in_array($l['stage'] ?? 'new', LEAD_CLOSED_STAGES, true)) continue;
            if (function_exists('alerts_to_owner')) alerts_to_owner('system', 'decision-' . $l['id'] . '-' . $dl, '⏰ مهلت ۴۸ ساعتهٔ تصمیم خریدار گذشت', 'لید «' . (($l['name'] ?? '') ?: ($l['phone'] ?? '')) . '»' . (!empty($l['assignedToName']) ? ' (کارشناس: ' . $l['assignedToName'] . ')' : ''), '#/leads?id=' . $l['id']);
            lead_mutate((string) $l['id'], function (&$rec) use ($now) { $rec['decisionNoted'] = $now; return null; });
        }
    } catch (Throwable $e) { /* same */ }
}

/**
 * The print of a contract: assigns the number on the FIRST print (kept on the lead, a reprint reuses it) and gives the
 * full phone number from the stored lead (the panel only has the masked one).
 */
function lead_contract_print(string $id): array
{
    $now = now_ms();
    $no = '';
    [, $saved] = lead_mutate($id, function (&$rec) use ($now, &$no) {
        $c = kv_get('contract_seq');
        [$no, $c, $new] = contract_no_for($rec, is_array($c) ? $c : [], jalali_parts($now)['y']);
        if (!$new) return null;
        kv_set('contract_seq', $c);
        $rec['contractNo'] = $no;
        $rec['contractNoAt'] = $now;
        lead_note_add($rec, 'قرارداد ' . $no . ' چاپ شد', $now);
        return null;
    });
    act_log('lead_contract', (string) (($saved['name'] ?? '') ?: 'لید'), $no);
    $ps = pay_settings();
    return ['contractNo' => $no, 'date' => jalali_date($now), 'phone' => (string) ($saved['phone'] ?? ''), 'nationalId' => (string) ($saved['nationalId'] ?? ''), 'address' => (string) ($saved['address'] ?? ''),
        'company' => $ps['company'], 'items' => $ps['items']];
}

/** What a contract needs from the server, WITHOUT assigning a number (the preview): the full phone, the buyer's details, the company and the price list. */
function lead_contract_data(string $id): array
{
    $l = lead_load($id);
    if (!$l || !lead_can_see($l)) throw new CrmError('این لید پیدا نشد.');
    $ps = pay_settings();
    return ['contractNo' => (string) ($l['contractNo'] ?? ''), 'date' => !empty($l['contractNoAt']) ? jalali_date((int) $l['contractNoAt']) : jalali_date(now_ms()), 'phone' => (string) ($l['phone'] ?? ''),
        'nationalId' => (string) ($l['nationalId'] ?? ''), 'address' => (string) ($l['address'] ?? ''), 'company' => $ps['company'], 'items' => $ps['items']];
}

/** The contracts printed so far (the leads that have a number), newest first; only the leads this user may see. */
function lead_contracts_list(): array
{
    $out = [];
    foreach (leads_all() as $l) {
        if (empty($l['contractNo']) || !lead_can_see($l)) continue;
        $at = (int) ($l['contractNoAt'] ?? 0);
        $out[] = ['leadId' => (string) $l['id'], 'leadName' => (string) (($l['name'] ?? '') ?: 'لید'), 'contractNo' => (string) $l['contractNo'], 'at' => $at, 'date' => $at > 0 ? jalali_date($at) : '',
            'signed' => !empty($l['contractSigned']), 'signedDate' => (string) ($l['contractDate'] ?? '')];
    }
    usort($out, function ($a, $b) { return strcmp($b['contractNo'], $a['contractNo']); });
    return $out;
}
