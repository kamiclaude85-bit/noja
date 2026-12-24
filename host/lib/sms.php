<?php
/*
 * The one door every SMS goes through (sms.ir). sms_send() does, in this order:
 *   blacklist → test mode → the real send → one row in the SMS log.
 * The sign-in code (type «otp») and the owner's own alerts are exempt from the blacklist and the test mode,
 * and nothing about the log may ever stop a send: every read or write of the log and the blacklist is in
 * try/catch, so a missing table or a database error leaves the message to go out.
 * The API key is read by the callers (as before) and goes only into the request header: never into the log,
 * a note, a message or a response.
 *
 *   radyab_sms_out        append-only (no function here updates or deletes a row). NOT radyab_sms_log: that name is the bulk campaigns' own table (contacts.php)
 *   radyab_sms_black      the blocked numbers now; radyab_sms_black_log the trail of who added/removed and when
 *   kv sms_ctl            { testMode, lowCredit }      kv sms_credit  { value, at }  (last known credit)
 */
declare(strict_types=1);

if (!defined('RADYAB')) { http_response_code(403); exit('Forbidden'); }

const SMS_LOW_CREDIT = 100000; // the default warning line, in the unit sms.ir returns
const SMS_TYPES = ['otp' => 'کد ورود', 'alert' => 'هشدار مالک', 'reminder' => 'یادآوری کارشناس', 'lead_na' => 'جواب نداد', 'lead_msg' => 'پیام مشتری', 'bulk' => 'گروهی', 'case_alert' => 'آگهی تازهٔ پرونده', 'other' => 'سایر'];
const SMS_STATES = ['sent', 'skipped', 'failed', 'test'];

function sms_tables(bool $force = false): void {
    static $done = false;
    if ($done && !$force) return;
    $sqlite = RADYAB_DB_DRIVER === 'sqlite';
    $engine = $sqlite ? '' : ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';
    $pdo = db();
    $pdo->exec("CREATE TABLE IF NOT EXISTS radyab_sms_out (id BIGINT PRIMARY KEY, at BIGINT NOT NULL, phone VARCHAR(24) NOT NULL DEFAULT '', type VARCHAR(16) NOT NULL DEFAULT '', lead_id VARCHAR(32) NOT NULL DEFAULT '', case_id VARCHAR(32) NOT NULL DEFAULT '', status VARCHAR(10) NOT NULL, reason VARCHAR(200) NOT NULL DEFAULT '', code INT NOT NULL DEFAULT 0, tpl VARCHAR(40) NOT NULL DEFAULT '', body TEXT" . ($sqlite ? '' : ', KEY radyab_sms_out_at (at)') . ")$engine");
    sms_columns($pdo, $sqlite, 'radyab_sms_out', ['at' => 'BIGINT NOT NULL DEFAULT 0', 'phone' => "VARCHAR(24) NOT NULL DEFAULT ''", 'type' => "VARCHAR(16) NOT NULL DEFAULT ''", 'lead_id' => "VARCHAR(32) NOT NULL DEFAULT ''",
        'case_id' => "VARCHAR(32) NOT NULL DEFAULT ''", 'status' => "VARCHAR(10) NOT NULL DEFAULT ''", 'reason' => "VARCHAR(200) NOT NULL DEFAULT ''", 'code' => 'INT NOT NULL DEFAULT 0', 'tpl' => "VARCHAR(40) NOT NULL DEFAULT ''", 'body' => 'TEXT']);
    $pdo->exec("CREATE TABLE IF NOT EXISTS radyab_sms_black (phone VARCHAR(24) PRIMARY KEY, at BIGINT NOT NULL, by_id VARCHAR(32) NOT NULL DEFAULT '', by_name VARCHAR(80) NOT NULL DEFAULT '', note VARCHAR(120) NOT NULL DEFAULT '')$engine");
    $pdo->exec("CREATE TABLE IF NOT EXISTS radyab_sms_black_log (id BIGINT PRIMARY KEY, at BIGINT NOT NULL, phone VARCHAR(24) NOT NULL, action VARCHAR(8) NOT NULL, by_id VARCHAR(32) NOT NULL DEFAULT '', by_name VARCHAR(80) NOT NULL DEFAULT '')$engine");
    $done = true;
}

/** A table made by an older build may lack columns (CREATE IF NOT EXISTS never adds them): add each missing one, with a default. Never drops or rewrites anything. */
function sms_columns(PDO $pdo, bool $sqlite, string $table, array $want): void {
    try {
        $have = [];
        if ($sqlite) foreach ($pdo->query("PRAGMA table_info($table)")->fetchAll() as $r) $have[strtolower((string) $r['name'])] = true;
        else foreach ($pdo->query("SHOW COLUMNS FROM $table")->fetchAll() as $r) $have[strtolower((string) $r['Field'])] = true;
        foreach ($want as $col => $def) if (!isset($have[$col])) $pdo->exec("ALTER TABLE $table ADD COLUMN $col $def");
    } catch (Throwable $e) { /* the list answers with what there is; the error log of the panel has the rest */ }
}

/** 09xxxxxxxxx when it is an Iranian mobile in any common spelling; otherwise just the digits. */
function sms_phone(string $p): string {
    $d = preg_replace('/\D/', '', en_digits($p));
    if (preg_match('/^(?:0098|98)(9\d{9})$/', $d, $m)) return '0' . $m[1];
    if (preg_match('/^9\d{9}$/', $d)) return '0' . $d;
    return $d;
}

function sms_mask(string $p): string { return strlen($p) >= 8 ? substr($p, 0, 4) . '···' . substr($p, -4) : $p; }

// ---------- settings ----------
function sms_ctl(): array {
    try {
        $v = kv_get('sms_ctl', []);
        $v = is_array($v) ? $v : [];
    } catch (Throwable $e) { $v = []; }
    // never chosen (or only the old 0 written by the test-mode switch): the default line
    $low = max(0.0, (float) ($v['lowCredit'] ?? 0));
    if (empty($v['lowSet']) && $low <= 0) $low = (float) SMS_LOW_CREDIT;
    return ['testMode' => !empty($v['testMode']), 'lowCredit' => $low, 'lowSet' => !empty($v['lowSet'])];
}

function sms_ctl_public(): array {
    $c = sms_ctl();
    $cr = kv_get('sms_credit', null);
    $cr = is_array($cr) ? ['value' => isset($cr['value']) ? (float) $cr['value'] : null, 'at' => (int) ($cr['at'] ?? 0)] : null;
    $n = notify_settings();
    return ['testMode' => $c['testMode'], 'lowCredit' => $c['lowCredit'], 'credit' => $cr,
        'low' => $c['lowCredit'] > 0 && $cr && $cr['value'] !== null && $cr['value'] < $c['lowCredit'],
        'hasKey' => $n['sms']['apiKey'] !== '', 'key' => $n['sms']['apiKey'] !== '' ? '••••' . mb_substr((string) $n['sms']['apiKey'], -4) : ''];
}

function sms_ctl_save(array $p): array {
    $c = sms_ctl();
    if (array_key_exists('testMode', $p)) $c['testMode'] = (bool) $p['testMode'];
    if (array_key_exists('lowCredit', $p)) {
        $v = trim(en_digits((string) $p['lowCredit']));
        if ($v !== '' && (!is_numeric($v) || (float) $v < 0 || (float) $v > 1e12)) throw new CrmError('حد اعتبار درست نیست.');
        $c['lowCredit'] = $v === '' ? 0.0 : (float) $v;
        $c['lowSet'] = true;
    }
    kv_set('sms_ctl', $c);
    act_log('sms_settings', 'تنظیمات پیامک', ($c['testMode'] ? 'حالت آزمایشی روشن' : 'حالت آزمایشی خاموش') . '، حد اعتبار ' . $c['lowCredit']);
    return sms_ctl_public();
}

// ---------- credit (official sms.ir docs: GET https://api.sms.ir/v1/credit, header X-API-KEY, { status, message, data: number }) ----------
/** Asks sms.ir for the credit and remembers it (the owner's button, and once a day below). { ok, value, error } */
function sms_credit_fetch(): array {
    $key = (string) (notify_settings()['sms']['apiKey'] ?? '');
    if ($key === '') return ['ok' => false, 'value' => null, 'error' => 'کلید sms.ir تنظیم نشده'];
    try {
        $ctx = stream_context_create(['http' => ['method' => 'GET', 'header' => "X-API-KEY: $key\r\nAccept: application/json", 'timeout' => 20, 'ignore_errors' => true]]);
        if (isset($GLOBALS['sms_http_get'])) { // tests: a stand-in for the network
            $raw = ($GLOBALS['sms_http_get'])();
        } elseif (function_exists('curl_init')) {
            $ch = curl_init(NOTIFY_BASES['sms'] . '/v1/credit');
            curl_setopt_array($ch, [CURLOPT_HTTPHEADER => ['X-API-KEY: ' . $key, 'Accept: application/json'], CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 20, CURLOPT_CONNECTTIMEOUT => 10]);
            $raw = curl_exec($ch);
            curl_close($ch);
        } else {
            $raw = @file_get_contents(NOTIFY_BASES['sms'] . '/v1/credit', false, $ctx);
        }
        $d = $raw === false ? [] : (json_decode((string) $raw, true) ?: []);
    } catch (Throwable $e) { return ['ok' => false, 'value' => null, 'error' => 'به sms.ir وصل نشد']; }
    if ((int) ($d['status'] ?? 0) !== 1 || !is_numeric($d['data'] ?? null)) return ['ok' => false, 'value' => null, 'error' => 'پاسخ sms.ir: ' . mb_substr((string) ($d['message'] ?? 'نامعتبر'), 0, 80)];
    kv_set('sms_credit', ['value' => (float) $d['data'], 'at' => now_ms()]);
    return ['ok' => true, 'value' => (float) $d['data'], 'error' => ''];
}

/** At most once a day, outside the quiet hours: a low credit is told to the owner in the panel and by one SMS. */
function sms_credit_daily(int $now): void {
    try {
        $n = notify_settings();
        $key = (string) ($n['sms']['apiKey'] ?? '');
        if ($key === '' || notify_is_quiet($n, $now)) return;
        if ((string) getenv('RADYAB_SMS_STUB') !== '' && !isset($GLOBALS['sms_http_get'])) return; // tests never reach the network
        $day = date('Y-m-d', intdiv($now, 1000));
        if (kv_get('sms_credit_day') === $day) return;
        kv_set('sms_credit_day', $day); // a failed try counts too: no asking every minute
        $r = sms_credit_fetch();
        $low = sms_ctl()['lowCredit'];
        if (!$r['ok'] || $low <= 0 || $r['value'] >= $low) return;
        $text = 'اعتبار پیامک کم است: ' . fa_num(floor($r['value'])) . ' (حد هشدار ' . fa_num($low) . '). از sms.ir شارژ کنید.';
        if (function_exists('alerts_to_owner')) alerts_to_owner('system', 'sms-low-' . $day, '⚠️ اعتبار پیامک کم است', $text, '#/sms-log');
        if ($n['sms']['line'] !== '' && $n['sms']['mobile'] !== '') {
            sms_send(['type' => 'alert', 'exempt' => true, 'phone' => $n['sms']['mobile'], 'key' => $key, 'tpl' => 'line:' . (int) $n['sms']['line'],
                'bulk' => ['line' => (int) $n['sms']['line'], 'text' => '⚠️ ردیاب: ' . $text]]);
        }
    } catch (Throwable $e) { /* tomorrow again */ }
}

// ---------- blacklist ----------
function sms_blacklisted(string $phone): bool {
    if ($phone === '') return false;
    try {
        sms_tables();
        $st = db()->prepare('SELECT 1 FROM radyab_sms_black WHERE phone = ?');
        $st->execute([$phone]);
        return (bool) $st->fetchColumn();
    } catch (Throwable $e) { return false; }
}

function sms_black_list(): array {
    sms_tables();
    $rows = db()->query('SELECT phone, at, by_name, note FROM radyab_sms_black ORDER BY at DESC')->fetchAll() ?: [];
    $log = db()->query('SELECT at, phone, action, by_name FROM radyab_sms_black_log ORDER BY id DESC LIMIT 100')->fetchAll() ?: [];
    $full = radyab_can('leads.phone_full');
    $m = function ($p) use ($full) { return $full ? $p : sms_mask((string) $p); };
    return [
        'list' => array_map(function ($r) use ($m) { return ['phone' => $m($r['phone']), 'key' => $r['phone'], 'at' => (int) $r['at'], 'by' => $r['by_name'], 'note' => $r['note']]; }, $rows),
        'trail' => array_map(function ($r) use ($m) { return ['at' => (int) $r['at'], 'phone' => $m($r['phone']), 'action' => $r['action'], 'by' => $r['by_name']]; }, $log),
    ];
}

function sms_black_change(array $b): array {
    sms_tables();
    $act = (string) ($b['action'] ?? 'add');
    $phone = sms_phone((string) ($b['phone'] ?? ''));
    if (!preg_match('/^09\d{9}$/', $phone)) throw new CrmError('شمارهٔ موبایل درست نیست.');
    $who = perm_actor();
    $pdo = db();
    if ($act === 'add') {
        $st = $pdo->prepare('SELECT 1 FROM radyab_sms_black WHERE phone = ?');
        $st->execute([$phone]);
        if ($st->fetchColumn()) throw new CrmError('این شماره از قبل در لیست سیاه است.');
        $pdo->prepare('INSERT INTO radyab_sms_black (phone, at, by_id, by_name, note) VALUES (?, ?, ?, ?, ?)')->execute([$phone, now_ms(), $who['id'], mb_substr($who['name'], 0, 80), mb_substr(trim((string) ($b['note'] ?? '')), 0, 120)]);
    } elseif ($act === 'remove') {
        $st = $pdo->prepare('DELETE FROM radyab_sms_black WHERE phone = ?');
        $st->execute([$phone]);
        if ($st->rowCount() !== 1) throw new CrmError('این شماره در لیست سیاه نیست.');
    } else {
        throw new CrmError('عمل نامعتبر');
    }
    $pdo->prepare('INSERT INTO radyab_sms_black_log (id, at, phone, action, by_id, by_name) VALUES (?, ?, ?, ?, ?, ?)')->execute([next_seq(), now_ms(), $phone, $act, $who['id'], mb_substr($who['name'], 0, 80)]);
    return sms_black_list();
}

// ---------- the log ----------
/** What the log keeps of a message: its text, or the pattern's values. Never a sign-in code, never a key. */
function sms_body(string $type, array $q): string {
    if ($type === 'otp') return '';
    $text = '';
    if (is_array($q['verify'] ?? null)) {
        $parts = [];
        foreach ((array) ($q['verify']['parameters'] ?? []) as $p) if (is_array($p) && strtoupper((string) ($p['name'] ?? '')) !== 'CODE') $parts[] = (string) ($p['name'] ?? '') . ': ' . (string) ($p['value'] ?? '');
        $text = 'پترن ' . (int) ($q['verify']['templateId'] ?? 0) . ($parts ? ' — ' . implode('، ', $parts) : '');
    } elseif (is_array($q['bulk'] ?? null)) {
        $text = (string) ($q['bulk']['text'] ?? '');
    }
    if ((string) ($q['key'] ?? '') !== '') $text = str_replace((string) $q['key'], '••••', $text);
    $text = (string) preg_replace('/rk_[a-f0-9]{40}|\b\d{6,}:[A-Za-z0-9_-]{30,}/', '••••', $text);
    return mb_substr($text, 0, 1000);
}

/** One row. Never throws and never needs to succeed. */
function sms_log(string $status, string $type, string $phone, array $q, string $reason = '', int $code = 0): void {
    try {
        if (!empty($GLOBALS['sms_log_throw'])) throw new RuntimeException('log down (test)');
        sms_tables();
        $ref = is_array($q['ref'] ?? null) ? $q['ref'] : [];
        db()->prepare('INSERT INTO radyab_sms_out (id, at, phone, type, lead_id, case_id, status, reason, code, tpl, body) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
            ->execute([next_seq(), now_ms(), mb_substr($phone, 0, 24), mb_substr($type, 0, 16), mb_substr((string) ($ref['lead'] ?? ''), 0, 32), mb_substr((string) ($ref['case'] ?? ''), 0, 32),
                $status, mb_substr($reason, 0, 200), $code, mb_substr((string) ($q['tpl'] ?? ''), 0, 40), sms_body($type, $q)]);
    } catch (Throwable $e) { /* the log is a courtesy: the message must not depend on it */ }
}

/**
 * Send one SMS. $q: type (SMS_TYPES key), phone, key (the sms.ir key), exempt (true: no blacklist/test mode),
 * ref ['lead' => id, 'case' => id], and either verify ['templateId' => int, 'parameters' => [...]] or bulk ['line' => int, 'text' => string].
 * Never throws. { state sent|skipped|failed|test, ok, code (HTTP), data (sms.ir's answer), reason, thrown (the connection itself failed) }
 */
function sms_send(array $q): array {
    $type = isset(SMS_TYPES[$q['type'] ?? '']) ? (string) $q['type'] : 'other';
    $raw = (string) ($q['phone'] ?? '');
    $phone = sms_phone($raw);
    $res = ['state' => 'failed', 'ok' => false, 'code' => 0, 'data' => [], 'reason' => '', 'thrown' => false];
    if (empty($q['exempt'])) {
        if (sms_blacklisted($phone)) {
            $res['state'] = 'skipped'; $res['reason'] = 'در لیست سیاه است';
            sms_log('skipped', $type, $phone, $q, $res['reason']);
            return $res;
        }
        if (sms_ctl()['testMode']) {
            $res['state'] = 'test'; $res['reason'] = 'حالت آزمایشی؛ پیامک نرفت';
            sms_log('test', $type, $phone, $q, $res['reason']);
            return $res;
        }
    }
    try {
        $headers = ['x-api-key: ' . (string) ($q['key'] ?? '')];
        if (isset($GLOBALS['sms_http'])) { // tests: a stand-in for the network
            [$code, $data] = ($GLOBALS['sms_http'])($q);
        } elseif (is_array($q['verify'] ?? null)) {
            [$code, $data] = http_post_json(NOTIFY_BASES['sms'] . '/v1/send/verify', ['mobile' => $raw, 'templateId' => (int) $q['verify']['templateId'], 'parameters' => $q['verify']['parameters'] ?? []], $headers);
        } else {
            [$code, $data] = http_post_json(NOTIFY_BASES['sms'] . '/v1/send/bulk', ['lineNumber' => (int) ($q['bulk']['line'] ?? 0), 'messageText' => (string) ($q['bulk']['text'] ?? ''), 'mobiles' => [$raw], 'sendDateTime' => null], $headers);
        }
        $res['code'] = (int) $code;
        $res['data'] = is_array($data) ? $data : [];
        $res['ok'] = $res['code'] < 400 && (int) ($res['data']['status'] ?? 0) === 1;
        $res['state'] = $res['ok'] ? 'sent' : 'failed';
        if (!$res['ok']) $res['reason'] = mb_substr((string) ($res['data']['message'] ?? $res['code']), 0, 120);
    } catch (Throwable $e) {
        $res['thrown'] = true;
        $res['reason'] = mb_substr($e->getMessage(), 0, 120);
    }
    sms_log($res['state'], $type, $phone, $q, $res['reason'], $res['code']);
    return $res;
}

// ---------- the log page's data ----------
function sms_log_list(array $f): array {
    sms_tables();
    $w = []; $a = [];
    if (in_array($f['status'] ?? '', SMS_STATES, true)) { $w[] = 'status = ?'; $a[] = $f['status']; }
    if (isset(SMS_TYPES[$f['type'] ?? ''])) { $w[] = 'type = ?'; $a[] = $f['type']; }
    if (is_numeric($f['from'] ?? null)) { $w[] = 'at >= ?'; $a[] = (int) $f['from']; }
    if (is_numeric($f['to'] ?? null)) { $w[] = 'at < ?'; $a[] = (int) $f['to']; }
    if (is_numeric($f['before'] ?? null)) { $w[] = 'id < ?'; $a[] = (int) $f['before']; }
    $lim = max(1, min(200, (int) ($f['limit'] ?? 50)));
    $st = db()->prepare('SELECT id, at, phone, type, lead_id, case_id, status, reason, code, tpl, body FROM radyab_sms_out' . ($w ? ' WHERE ' . implode(' AND ', $w) : '') . ' ORDER BY id DESC LIMIT ' . ($lim + 1));
    $st->execute($a);
    $rows = $st->fetchAll() ?: [];
    $more = count($rows) > $lim;
    $rows = array_slice($rows, 0, $lim);
    $full = radyab_can('leads.phone_full');
    return ['rows' => array_map(function ($r) use ($full) {
        return ['id' => (int) $r['id'], 'at' => (int) $r['at'], 'phone' => $full ? $r['phone'] : sms_mask((string) $r['phone']), 'type' => $r['type'], 'leadId' => $r['lead_id'], 'caseId' => $r['case_id'],
            'status' => $r['status'], 'reason' => $r['reason'], 'code' => (int) $r['code'], 'tpl' => $r['tpl'],
            // numbers written inside the text are cut the same way for who may not see them whole
            'body' => $full ? (string) $r['body'] : (string) preg_replace('/(?<![0-9۰-۹])((?:09|۰۹)[0-9۰-۹]{2})[0-9۰-۹]{3}([0-9۰-۹]{4})(?![0-9۰-۹])/u', '$1···$2', (string) $r['body'])];
    }, $rows), 'more' => $more, 'types' => SMS_TYPES];
}

/** A customer message with a made-up lead filled in, to see what it will look like. */
function sms_preview(array $b): array {
    $key = (string) ($b['key'] ?? '');
    $all = lead_msgs();
    if (!isset($all[$key])) throw new CrmError('پیامک نامعتبر');
    $text = array_key_exists('text', $b) ? (string) $b['text'] : (string) $all[$key]['text'];
    $sample = ['name' => 'علی رضایی', 'amount' => fa_num(5000000), 'link' => 'https://example.com/x', 'date' => '۱۴۰۵/۰۹/۲۵', 'time' => '۱۶:۰۰', 'place' => 'تهران، نمایشگاه نمونه', 'expert' => 'پارسا', 'expertPhone' => '۰۹۱۲۰۰۰۱۲۳۴', 'car' => 'پژو ۲۰۶ مدل ۱۴۰۱'];
    foreach (LP_MSG_VARS as $v) $text = str_replace('{' . $v . '}', $sample[$v] ?? '', $text);
    return ['text' => mb_substr($text, 0, 1000), 'length' => mb_strlen($text)];
}

function sms_route(string $path, string $method): void {
    require_user();
    if ($path === '/smslog' && $method === 'GET') {
        try {
            json_out(200, sms_log_list($_GET));
        } catch (Throwable $e) { // the list must not 500: tell the panel's error log (class and message only) and answer empty
            err_record('php', get_class($e) . ': ' . $e->getMessage(), $e->getFile(), $e->getLine(), (string) ($_SESSION['radyab_user'] ?? ''));
            json_out(200, ['rows' => [], 'more' => false, 'types' => SMS_TYPES, 'failed' => true]);
        }
    }
    if ($path === '/smslog/settings') {
        if ($method === 'GET') json_out(200, sms_ctl_public());
        if ($method === 'POST') json_out(200, sms_ctl_save(body_json(2000)));
    }
    if ($path === '/smslog/blacklist') {
        if ($method === 'GET') json_out(200, sms_black_list());
        if ($method === 'POST') json_out(200, sms_black_change(body_json(2000)));
    }
    if ($path === '/smslog/credit' && $method === 'POST') { $r = sms_credit_fetch(); json_out(200, ['ok' => $r['ok'], 'error' => $r['error'], 'settings' => sms_ctl_public()]); }
    if ($path === '/smslog/preview' && $method === 'POST') json_out(200, sms_preview(body_json(5000)));
    json_out(404, ['error' => 'not found']);
}
