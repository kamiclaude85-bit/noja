<?php
/**
 * Buyer pipeline, phase 2A: the price list, payments on a lead, the in-person contract, the 10/60-day
 * deadlines and the customer SMS messages.
 *
 * Cargozin is the buyer's agent: work (bot search, visits) starts only after the prepayment is received
 * and confirmed, or after an in-person contract is signed. There is NO payment gateway here: the links
 * are static URLs from the settings and the receipt is confirmed by hand. Payments are stored cleanly in
 * lead.payments[] for the finance pages of phase 3.
 *
 *   lead.payments[]   { id, kind prepay|fee|refund, amount (toman), date, method card|cash|gateway, gateway, ref, by, at,
 *                       status pending|confirmed|rejected, confirmedBy, confirmedAt }
 *   lead.contractSigned, lead.contractDate, lead.activeAt, lead.services [{code, qty}], lead.servicesDone [{code, at, cost}]
 * The rule «a stage after await_pay needs a confirmed payment or a contract» is src/leads.js act() (the stepper)
 * and lead_guard_patch() here (the host does not trust the stepper).
 */
declare(strict_types=1);

if (!defined('RADYAB')) { http_response_code(403); exit('Forbidden'); }

/** Stages that need a confirmed payment or a signed contract. */
const LP_PAID_STAGES = ['active', 'visit', 'inspect', 'sale', 'transfer', 'settled'];
/** Stages before «active»: a first payment moves a lead out of these. */
const LP_BEFORE_ACTIVE = ['new', 'feasibility', 'await_pay'];
/** Old buyer keys are mapped when read; nothing is rewritten in bulk. */
const LP_STAGE_MAP = ['needs' => 'feasibility', 'sent' => 'active', 'deal' => 'settled'];
const LP_DAY = 86400000;

/** Before phase 2A a buyer could be «active» or later with no payment: such a lead reads as «await_pay» (with a chip); settled / lost stay. */
function lead_legacy_unpaid(array &$rec): void
{
    if (in_array($rec['type'] ?? 'buyer', ['seller', 'partner'], true)) return;
    if (in_array($rec['stage'] ?? 'new', ['active', 'visit', 'inspect', 'sale', 'transfer'], true) && !lead_is_paid($rec)) {
        $rec['stage'] = 'await_pay';
        $rec['legacyUnpaid'] = true;
    }
}

function lead_stage_map($s)
{
    return is_string($s) && isset(LP_STAGE_MAP[$s]) ? LP_STAGE_MAP[$s] : $s;
}

/** A confirmed prepay/fee, or a signed in-person contract. */
function lead_is_paid(array $l): bool
{
    if (!empty($l['contractSigned'])) return true;
    foreach ((is_array($l['payments'] ?? null) ? $l['payments'] : []) as $p) {
        if (is_array($p) && ($p['status'] ?? '') === 'confirmed' && in_array($p['kind'] ?? '', ['prepay', 'fee'], true)) return true;
    }
    return false;
}

// ---------- settings: price list, company, gateways ----------
const LP_ITEM_KINDS = ['fixed', 'pct_price', 'pct_reduction'];

function pay_settings(): array
{
    $s = kv_get('pay_settings');
    $s = is_array($s) ? $s : [];
    $items = isset($s['items']) && is_array($s['items']) ? $s['items'] : [
        ['code' => 'P1', 'title' => 'پکیج خرید کامل', 'kind' => 'pct_price', 'value' => 1.5, 'prepay' => 10000000],
        ['code' => 'K1', 'title' => 'کارشناسی تکی (کارنامه)', 'kind' => 'fixed', 'value' => null, 'prepay' => 0, 'passThrough' => true],
    ];
    // passThrough (phase 3A): income that is not an expert base (Karnameh); an item saved before the flag existed: only K1
    foreach ($items as $i => $it) if (is_array($it) && !array_key_exists('passThrough', $it)) $items[$i]['passThrough'] = ($it['code'] ?? '') === 'K1';
    $c = isset($s['company']) && is_array($s['company']) ? $s['company'] : [];
    $company = [];
    foreach (['legalName' => '', 'regNo' => '', 'representative' => '', 'address' => '', 'phone' => '021-82801058', 'website' => 'car-gozin.com', 'bank' => ''] as $k => $d) $company[$k] = (string) ($c[$k] ?? $d);
    $gw = isset($s['gateways']) && is_array($s['gateways']) ? $s['gateways'] : [['name' => 'ایزی‌پی', 'url' => '', 'isDefault' => false], ['name' => 'زرین‌پال', 'url' => '', 'isDefault' => false]];
    return ['items' => array_values($items), 'company' => $company, 'gateways' => array_values($gw), 'autoLedger' => !empty($s['autoLedger'])];
}

function pay_settings_save(array $b): array
{
    $cur = pay_settings();
    if (isset($b['items']) && is_array($b['items'])) {
        $items = []; $seen = [];
        foreach (array_slice($b['items'], 0, 40) as $i) {
            if (!is_array($i)) continue;
            $code = mb_substr(trim((string) ($i['code'] ?? '')), 0, 12);
            if (!preg_match('/^[A-Za-z0-9_-]{1,12}$/', $code) || isset($seen[$code])) throw new CrmError('کد خدمت: ۱ تا ۱۲ حرف انگلیسی یا رقم، بدون تکرار.');
            $seen[$code] = true;
            $kind = in_array($i['kind'] ?? '', LP_ITEM_KINDS, true) ? $i['kind'] : 'fixed';
            $v = $i['value'] ?? null;
            $items[] = ['code' => $code, 'title' => mb_substr(trim((string) ($i['title'] ?? '')), 0, 80), 'kind' => $kind,
                'value' => ($v === null || $v === '' || !is_numeric(en_digits((string) $v))) ? null : (float) en_digits((string) $v),
                'prepay' => max(0, (int) en_digits((string) ($i['prepay'] ?? 0))), 'passThrough' => !empty($i['passThrough'])];
        }
        $cur['items'] = $items;
    }
    if (isset($b['company']) && is_array($b['company'])) foreach ($cur['company'] as $k => $_) if (array_key_exists($k, $b['company'])) $cur['company'][$k] = mb_substr(trim((string) $b['company'][$k]), 0, 300);
    if (isset($b['gateways']) && is_array($b['gateways'])) {
        $gw = []; $hasDef = false;
        foreach (array_slice($b['gateways'], 0, 10) as $g) {
            if (!is_array($g)) continue;
            $url = trim((string) ($g['url'] ?? ''));
            if ($url !== '' && !preg_match('#^https?://[^\s<>"\']{3,300}$#i', $url)) throw new CrmError('نشانی درگاه باید با http یا https شروع شود.');
            $def = !empty($g['isDefault']) && !$hasDef; $hasDef = $hasDef || $def;
            $gw[] = ['name' => mb_substr(trim((string) ($g['name'] ?? '')), 0, 40), 'url' => $url, 'isDefault' => $def];
        }
        $cur['gateways'] = $gw;
    }
    if (array_key_exists('autoLedger', $b)) {
        if (!perm_is_owner()) throw new CrmError('این گزینه فقط با مالک است.');
        $cur['autoLedger'] = !empty($b['autoLedger']);
    }
    kv_set('pay_settings', $cur);
    return pay_settings();
}

/** What every user who sees leads needs: the price list (no gateways, no company). */
function pay_items_public(): array { return pay_settings()['items']; }

function lead_item(string $code): ?array
{
    foreach (pay_settings()['items'] as $i) if ($i['code'] === $code) return $i;
    return null;
}

/** The prepayment of this lead: the sum over its services (default one P1). */
function lead_prepay_amount(array $l): int
{
    $sv = is_array($l['services'] ?? null) && $l['services'] ? $l['services'] : [['code' => 'P1', 'qty' => 1]];
    $sum = 0;
    foreach ($sv as $s) {
        $it = is_array($s) ? lead_item((string) ($s['code'] ?? '')) : null;
        if ($it) $sum += (int) $it['prepay'] * max(1, (int) ($s['qty'] ?? 1));
    }
    return $sum;
}

function lead_default_gateway(): string
{
    $g = pay_settings()['gateways'];
    foreach ($g as $x) if (!empty($x['isDefault']) && $x['url'] !== '') return $x['url'];
    foreach ($g as $x) if ($x['url'] !== '') return $x['url'];
    return '';
}

// ---------- changing a lead's payment state ----------
/** Load, change on the newest copy, save with the version check. $fn(&$rec): string|null (an error to stop with). */
function lead_mutate(string $id, callable $fn): array
{
    for ($i = 0; $i < 5; $i++) {
        $rec = lead_load($id);
        if (!$rec || !lead_can_see($rec)) throw new CrmError('این لید پیدا نشد (شاید حذف شده).');
        $v = (int) $rec['version'];
        $before = $rec;
        $err = $fn($rec);
        if (is_string($err)) throw new CrmError($err);
        $saved = lead_update($rec, $v);
        if ($saved) return [$before, $saved];
    }
    throw new CrmError('این لید هم‌زمان در حال تغییر است؛ چند لحظه بعد دوباره امتحان کن.');
}

function lead_actor_name(): string
{
    $u = perm_user();
    return $u ? (string) $u['name'] : '';
}

/** The first payment (or the contract): the lead becomes active if it is still before it. */
function lead_activate(array &$rec, int $now): void
{
    if (empty($rec['activeAt'])) $rec['activeAt'] = $now;
    unset($rec['legacyUnpaid']);
    if (in_array($rec['stage'] ?? 'new', LP_BEFORE_ACTIVE, true)) $rec['stage'] = 'active';
}

function lead_note_add(array &$rec, string $text, int $now): void
{
    $rec['notes'][] = ['id' => 'p' . $now . rand_id(2), 't' => $now, 'kind' => 'event', 'text' => $text];
}

/** A payment waiting for a manager to confirm. */
function lead_pay_add(string $id, array $b): array
{
    $kind = in_array($b['kind'] ?? 'prepay', ['prepay', 'fee', 'refund'], true) ? (string) ($b['kind'] ?? 'prepay') : 'prepay';
    $method = in_array($b['method'] ?? 'card', ['card', 'cash', 'gateway'], true) ? (string) ($b['method'] ?? 'card') : 'card';
    $now = now_ms();
    $by = lead_actor_name();
    $pay = null;
    [, $saved] = lead_mutate($id, function (&$rec) use ($b, $kind, $method, $now, $by, &$pay) {
        if (($rec['type'] ?? '') === 'seller') return 'برای فروشنده پرداخت و معامله ثبت نمی‌شود.';
        $amount = fin_amount($b['amount'] ?? 0);
        if ($amount === null) return 'مبلغ را فقط با رقم بنویسید (بدون اعشار و حرف).';
        if (trim((string) ($b['date'] ?? '')) !== '' && fin_date($b['date']) === '') return 'تاریخ باید مثل ۱۴۰۵/۰۹/۱۶ و واقعی باشد.';
        if ($amount <= 0 && $kind === 'prepay') $amount = lead_prepay_amount($rec);
        if ($amount <= 0) return 'مبلغ را بنویسید.';
        foreach ((is_array($rec['payments'] ?? null) ? $rec['payments'] : []) as $q) {
            if (is_array($q) && ($q['kind'] ?? '') === $kind && (int) ($q['amount'] ?? 0) === $amount && ($q['method'] ?? '') === $method && (string) ($q['date'] ?? '') === mb_substr(trim((string) ($b['date'] ?? '')), 0, 20)
                && (string) ($q['ref'] ?? '') === mb_substr(trim((string) ($b['ref'] ?? '')), 0, 60) && $now - (int) ($q['at'] ?? 0) < 15000) return 'همین پرداخت چند لحظه پیش ثبت شد (ثبت دوباره نشد).';
        }
        $pay = ['id' => rand_id(4), 'kind' => $kind, 'amount' => $amount, 'date' => mb_substr(trim((string) ($b['date'] ?? '')), 0, 20), 'method' => $method,
            'gateway' => mb_substr(trim((string) ($b['gateway'] ?? '')), 0, 40), 'ref' => mb_substr(trim((string) ($b['ref'] ?? '')), 0, 60), 'by' => $by, 'at' => $now, 'status' => 'pending'];
        $rec['payments'] = array_merge(is_array($rec['payments'] ?? null) ? $rec['payments'] : [], [$pay]);
        lead_note_add($rec, ($kind === 'refund' ? 'بازپرداخت' : 'پیش‌پرداخت رسید') . ' ثبت شد، منتظر تأیید (' . fa_num($amount) . ' تومان)', $now);
        return null;
    });
    act_log('lead_pay', (string) (($saved['name'] ?? '') ?: 'لید'), 'ثبت ' . $kind . ' ' . fa_num((int) $pay['amount']) . ' تومان');
    return $saved;
}

/** Confirm or reject one payment (leads.pay_confirm). The first confirmed prepay activates the lead and sends the SMS. */
function lead_pay_decide(string $id, string $pid, string $action): array
{
    if (!in_array($action, ['confirm', 'reject'], true)) throw new CrmError('درخواست نامعتبر.');
    $now = now_ms();
    $by = lead_actor_name();
    $first = false; $amount = 0; $kind = '';
    [, $saved] = lead_mutate($id, function (&$rec) use ($pid, $action, $now, $by, &$first, &$amount, &$kind) {
        $list = is_array($rec['payments'] ?? null) ? $rec['payments'] : [];
        $hit = null;
        foreach ($list as $i => $p) if (($p['id'] ?? '') === $pid) $hit = $i;
        if ($hit === null) return 'این پرداخت پیدا نشد.';
        if (($list[$hit]['status'] ?? '') !== 'pending') return 'این پرداخت قبلاً بررسی شده.';
        $wasPaid = lead_is_paid($rec);
        $list[$hit]['status'] = $action === 'confirm' ? 'confirmed' : 'rejected';
        $list[$hit]['confirmedBy'] = $by;
        $list[$hit]['confirmedAt'] = $now;
        $rec['payments'] = $list;
        $amount = (int) $list[$hit]['amount']; $kind = (string) $list[$hit]['kind'];
        lead_note_add($rec, ($action === 'confirm' ? 'تأیید شد' : 'رد شد') . ': ' . ($kind === 'refund' ? 'بازپرداخت' : 'پیش‌پرداخت') . ' ' . fa_num($amount) . ' تومان', $now);
        if ($action === 'confirm' && !$wasPaid && lead_is_paid($rec)) { lead_activate($rec, $now); $first = true; }
        return null;
    });
    act_log('lead_pay', (string) (($saved['name'] ?? '') ?: 'لید'), ($action === 'confirm' ? 'تأیید ' : 'رد ') . $kind . ' ' . fa_num($amount) . ' تومان');
    if ($first) lead_msg_note($saved, 'prepay_confirmed', ['amount' => fa_num($amount)], false);
    if ($first) case_auto_after_pay($id); // the lead becomes an active case by itself
    if ($action === 'confirm' && $kind === 'refund') case_after_refund($id); // a cancelled case whose deposit is back: the lead closes as lost
    return lead_load($id) ?: $saved;
}

/** An in-person contract instead of a prepay (leads.pay_confirm). */
function lead_contract_set(string $id, array $b): array
{
    $signed = !empty($b['signed']);
    $date = mb_substr(trim((string) ($b['date'] ?? '')), 0, 20);
    $now = now_ms();
    [, $saved] = lead_mutate($id, function (&$rec) use ($signed, $date, $now) {
        $was = lead_is_paid($rec);
        $rec['contractSigned'] = $signed;
        $rec['contractDate'] = $date;
        lead_note_add($rec, $signed ? 'قرارداد حضوری امضا شد' . ($date !== '' ? ' (' . $date . ')' : '') : 'قرارداد حضوری برداشته شد', $now);
        if ($signed && !$was) lead_activate($rec, $now);
        return null;
    });
    act_log('lead_pay', (string) (($saved['name'] ?? '') ?: 'لید'), $signed ? 'قرارداد حضوری' : 'برداشتن قرارداد');
    if ($signed && lead_is_paid($saved)) case_auto_after_pay($id);
    return $saved;
}

// ---------- the deadlines: day 8, day 10 and day 55 after «active» ----------
const LP_DEADLINES = [
    8 => '۲ روز تا مهلت ۱۰ روزه',
    10 => 'مهلت ۱۰ روزه گذشت',
    55 => 'قرارداد ۶۰ روزه رو به پایان است',
];

/** Each message once, through the owner's phone channel (host/lib/notify.php), naming the lead's expert. */
function lead_deadline_tick(int $now): void
{
    foreach (leads_all() as $l) {
        if (empty($l['activeAt']) || in_array($l['stage'] ?? 'new', LEAD_CLOSED_STAGES, true)) continue;
        $day = (int) floor(($now - (int) $l['activeAt']) / LP_DAY);
        $sent = is_array($l['deadlineSent'] ?? null) ? $l['deadlineSent'] : [];
        $due = null;
        foreach (LP_DEADLINES as $d => $_) if ($day >= $d && !isset($sent[(string) $d])) $due = $d;
        if ($due === null) continue;
        $mark = [];
        foreach (LP_DEADLINES as $d => $_) if ($d <= $due) $mark[(string) $d] = $now;
        for ($i = 0; $i < 3; $i++) {
            $cur = lead_load($l['id']);
            if (!$cur) break;
            $cur['deadlineSent'] = $mark + (is_array($cur['deadlineSent'] ?? null) ? $cur['deadlineSent'] : []);
            if (lead_update($cur, (int) $cur['version'])) break;
        }
        if (function_exists('alerts_to_owner')) alerts_to_owner('system', 'lead-dl-' . $l['id'] . '-' . $due, '⏳ ' . LP_DEADLINES[$due], 'لید «' . (($l['name'] ?? '') ?: ($l['phone'] ?? '')) . '»'
            . (!empty($l['assignedToName']) ? ' (کارشناس: ' . $l['assignedToName'] . ')' : ''), '#/leads?id=' . $l['id']);
    }
}

// ---------- customer SMS: the messages (settings → پیامک), sent through the sms.ir of notify.php ----------
const LP_MSG_DEFAULT = [
    'lead_registered' => ['title' => 'ثبت درخواست (خودکار)', 'enabled' => true, 'templateId' => 0,
        'text' => '{name} عزیز، درخواست شما در کارگزین ثبت شد. کارشناس ما به‌زودی با شما تماس می‌گیرد. کارگزین | ۰۲۱-۸۲۸۰۱۰۵۸'],
    'mother_link' => ['title' => 'لینک مادر (دکمه)', 'enabled' => true, 'templateId' => 0,
        'text' => '{name} عزیز، معرفی خدمات کارگزین و راه‌های ارتباط با ما: {link}'],
    'prepay_link' => ['title' => 'لینک پیش‌پرداخت (دکمه)', 'enabled' => true, 'templateId' => 0,
        'text' => '{name} عزیز، برای شروع جستجوی خودروی شما، پیش‌پرداخت {amount} تومان را از این لینک واریز کنید: {link} — کارگزین'],
    'prepay_confirmed' => ['title' => 'تأیید پیش‌پرداخت (خودکار)', 'enabled' => true, 'templateId' => 0,
        'text' => '{name} عزیز، پیش‌پرداخت شما دریافت شد و جستجوی خودروی شما از امروز شروع شد. نتیجه را به شما خبر می‌دهیم. کارگزین'],
    'visit_reminder' => ['title' => 'یادآوری بازدید (۲ ساعت قبل)', 'enabled' => true, 'templateId' => 0,
        'text' => '{name} عزیز، یادآوری بازدید خودرو: {date} ساعت {time}، {place}. کارشناس: {expert} {expertPhone}. کارگزین'],
    'inspect_report' => ['title' => 'گزارش کارشناسی (دکمه)', 'enabled' => false, 'templateId' => 0,
        'text' => '{name} عزیز، گزارش کارشناسی خودروی {car} برایتان فرستاده شد. لطفاً تا {date} ساعت {time} تصمیم خود را اعلام کنید. کارگزین'],
];
const LP_MSG_VARS = ['name', 'amount', 'link', 'date', 'time', 'place', 'expert', 'expertPhone', 'car'];

function lead_msgs(): array
{
    $saved = kv_get('lead_msgs');
    $saved = is_array($saved) ? $saved : [];
    $out = LP_MSG_DEFAULT;
    foreach ($out as $k => $d) {
        $s = is_array($saved[$k] ?? null) ? $saved[$k] : [];
        if (array_key_exists('enabled', $s)) $out[$k]['enabled'] = (bool) $s['enabled'];
        if (isset($s['text']) && trim((string) $s['text']) !== '') $out[$k]['text'] = (string) $s['text'];
        if (isset($s['templateId'])) $out[$k]['templateId'] = max(0, (int) $s['templateId']);
    }
    return $out;
}

function lead_msgs_save(array $b): array
{
    $cur = lead_msgs();
    foreach ($cur as $k => $_) {
        $s = $b[$k] ?? null;
        if (!is_array($s)) continue;
        if (array_key_exists('enabled', $s)) $cur[$k]['enabled'] = (bool) $s['enabled'];
        if (array_key_exists('text', $s)) { $t = mb_substr(trim((string) $s['text']), 0, 500); if ($t !== '') $cur[$k]['text'] = $t; }
        if (array_key_exists('templateId', $s)) $cur[$k]['templateId'] = max(0, (int) en_digits((string) $s['templateId']));
    }
    $store = [];
    foreach ($cur as $k => $m) $store[$k] = ['enabled' => $m['enabled'], 'text' => $m['text'], 'templateId' => $m['templateId']];
    kv_set('lead_msgs', $store);
    return lead_msgs();
}

/**
 * One message to the lead's own (stored) phone. A pattern id sends it as a pattern (parameters = the variables, upper case: NAME, AMOUNT, LINK…),
 * else as free text from the SMS line. $auto = sent by the system, so it respects the quiet hours. { ok, message }
 */
function lead_msg_send(string $key, array $rec, array $vars, bool $auto): array
{
    $m = lead_msgs()[$key] ?? null;
    if (!$m) return ['ok' => false, 'message' => 'پیامک نامعتبر'];
    if (!$m['enabled']) return ['ok' => false, 'message' => 'این پیامک در تنظیمات خاموش است'];
    $phone = lead_phone_key($rec['phone'] ?? '');
    if ($phone === '') return ['ok' => false, 'message' => 'شمارهٔ موبایل این لید درست نیست'];
    $n = notify_settings();
    if ($n['sms']['apiKey'] === '') return ['ok' => false, 'message' => 'کلید sms.ir تنظیم نشده'];
    if ($auto && notify_is_quiet($n)) return ['ok' => false, 'message' => 'ساعت سکوت شبانه'];
    $vars += array_fill_keys(LP_MSG_VARS, '');
    $vars['name'] = trim((string) ($rec['name'] ?? '')) ?: 'مشتری گرامی';
    $byTemplate = (int) $m['templateId'] > 0;
    if (!$byTemplate && $n['sms']['line'] === '') return ['ok' => false, 'message' => 'خط پیامک تنظیم نشده'];
    $needsLink = strpos($m['text'], '{link}') !== false;
    if ($needsLink && trim((string) $vars['link']) === '') return ['ok' => false, 'message' => 'لینک هنوز در تنظیمات وارد نشده'];
    try {
        $q = ['type' => 'lead_msg', 'phone' => $phone, 'key' => $n['sms']['apiKey'], 'ref' => ['lead' => (string) ($rec['id'] ?? '')]];
        if ($byTemplate) {
            $params = [];
            foreach (LP_MSG_VARS as $v) if ((string) $vars[$v] !== '') $params[] = ['name' => strtoupper($v), 'value' => (string) $vars[$v]];
            $q += ['tpl' => $key . ':' . (int) $m['templateId'], 'verify' => ['templateId' => (int) $m['templateId'], 'parameters' => $params]];
        } else {
            $text = $m['text'];
            foreach (LP_MSG_VARS as $v) $text = str_replace('{' . $v . '}', (string) $vars[$v], $text);
            $q += ['tpl' => $key . ':line:' . (int) $n['sms']['line'], 'bulk' => ['line' => (int) $n['sms']['line'], 'text' => $text]];
        }
        $r = sms_send($q);
        if ($r['state'] === 'skipped' || $r['state'] === 'test') return ['ok' => false, 'message' => $r['reason']];
        if ($r['thrown']) throw new CrmError($r['reason']);
        if (!$r['ok']) return ['ok' => false, 'message' => 'sms.ir پیامک را رد کرد: ' . ($r['data']['message'] ?? $r['code'])];
    } catch (Throwable $e) {
        return ['ok' => false, 'message' => 'به sms.ir وصل نشد'];
    }
    return ['ok' => true, 'message' => 'فرستاده شد'];
}

/** Send, and leave a note on the lead with the result («لینک … فرستاده شد»). */
function lead_msg_note(array $rec, string $key, array $vars, bool $auto): array
{
    $r = lead_msg_send($key, $rec, $vars, $auto);
    $title = LP_MSG_DEFAULT[$key]['title'];
    $text = $r['ok'] ? 'پیامک «' . $title . '» فرستاده شد' : 'پیامک «' . $title . '» نرفت — ' . $r['message'];
    try {
        lead_mutate((string) $rec['id'], function (&$cur) use ($text) { $cur['notes'][] = ['id' => 'm' . now_ms() . rand_id(2), 't' => now_ms(), 'kind' => 'sms', 'text' => $text]; return null; });
    } catch (Throwable $e) { /* the note is a courtesy */ }
    return $r;
}

/** The two manual link buttons: the phone comes from the stored lead, never from the browser. */
function lead_link_sms(string $id, string $kind, array $extra = []): array
{
    if (!in_array($kind, ['mother_link', 'prepay_link', 'inspect_report'], true)) throw new CrmError('درخواست نامعتبر.');
    $rec = lead_load($id);
    if (!$rec || !lead_can_see($rec)) throw new CrmError('این لید پیدا نشد.');
    if ($kind === 'inspect_report') {
        // the car and the deadline come from the panel (text only); it is a manual button, so no quiet hours
        $vars = [];
        foreach (['car', 'date', 'time'] as $k) $vars[$k] = mb_substr(trim((string) ($extra[$k] ?? '')), 0, 120);
    } else {
        $vars = $kind === 'mother_link' ? ['link' => (string) broker_public()['link']] : ['link' => lead_default_gateway(), 'amount' => fa_num(lead_prepay_amount($rec))];
    }
    $r = lead_msg_note($rec, $kind, $vars, false);
    act_log('lead_sms', (string) (($rec['name'] ?? '') ?: 'لید'), ($r['ok'] ? 'فرستاده شد: ' : 'نرفت: ') . LP_MSG_DEFAULT[$kind]['title']);
    return $r;
}

/** The welcome message: once per phone per 30 days, never for an Excel import (the caller), never at night. */
function lead_registered_sms(array $rec): void
{
    try {
        $key = lead_phone_key($rec['phone'] ?? '');
        if ($key === '') return;
        $map = kv_get('lead_reg_sms');
        $map = is_array($map) ? $map : [];
        $now = now_ms();
        if (isset($map[$key]) && $now - (int) $map[$key] < 30 * LP_DAY) return;
        $r = lead_msg_send('lead_registered', $rec, [], true);
        if (!$r['ok']) return;
        $map[$key] = $now;
        foreach ($map as $k => $t) if ($now - (int) $t > 30 * LP_DAY) unset($map[$k]);
        kv_set('lead_reg_sms', $map);
    } catch (Throwable $e) { /* never stops a lead from being saved */ }
}

/** For the two link buttons: is the message on, and does its text carry a link? (the button is disabled otherwise) */
function lead_link_sms_state(): array
{
    $out = [];
    foreach (['mother_link', 'prepay_link'] as $k) {
        $m = lead_msgs()[$k];
        $hasLink = strpos($m['text'], '{link}') !== false || strpos($m['text'], 'http') !== false || (int) $m['templateId'] > 0;
        $out[$k] = ['ok' => $m['enabled'] && $hasLink, 'why' => !$m['enabled'] ? 'این پیامک در تنظیمات خاموش است' : (!$hasLink ? 'متن پیامک لینک ندارد' : '')];
    }
    $ir = lead_msgs()['inspect_report'];
    $out['inspect_report'] = ['ok' => (bool) $ir['enabled'], 'why' => $ir['enabled'] ? '' : 'این پیامک در تنظیمات خاموش است'];
    return $out;
}
