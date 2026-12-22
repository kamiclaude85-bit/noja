<?php
/**
 * Vardast (وردست) webhook: Instagram leads and orders arrive as signed events.
 *   POST /api/vardast-webhook  (public; the HMAC signature is the only door)
 * Header X-Vardast-Signature = "v1=" + hex(HMAC-SHA256(secret, "{timestamp}.{rawBody}")); during a key
 * rotation it may hold two values separated by a comma (either one is enough). |now - timestamp| <= 300 s.
 * The secret lives only in radyab_kv (key vardast_secret), is written from the settings card and is never
 * read back, logged or put in a file. Event ids are kept 30 days (dedupe).
 */
if (!defined('RADYAB')) { http_response_code(403); exit('Forbidden'); }

const VARDAST_MAX_BODY = 262144;
const VARDAST_SKEW_S = 300;
const VARDAST_KEEP_MS = 30 * 86400000;
const VARDAST_SOURCE = 'اینستاگرام (وردست)';

function vardast_table(): void {
    static $done = false;
    if ($done) return;
    $engine = RADYAB_DB_DRIVER === 'sqlite' ? '' : ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';
    db()->exec("CREATE TABLE IF NOT EXISTS radyab_vardast_events (id VARCHAR(120) PRIMARY KEY, at BIGINT NOT NULL DEFAULT 0, result VARCHAR(24) NOT NULL DEFAULT '')$engine");
    $done = true;
}

function vardast_purge(bool $force = false): int {
    try {
        $now = now_ms();
        if (!$force && $now - (int) kv_get('vardast_purged_at', 0) < 3600000) return 0;
        kv_set('vardast_purged_at', $now);
        vardast_table();
        $st = db()->prepare('DELETE FROM radyab_vardast_events WHERE at < ?');
        $st->execute([$now - VARDAST_KEEP_MS]);
        return $st->rowCount();
    } catch (Throwable $e) { return 0; }
}

function vardast_secret(): string { $s = kv_get('vardast_secret', ''); return is_string($s) ? $s : ''; }

/** What the settings card may see: never the secret itself. */
function vardast_public(): array {
    $st = kv_get('vardast_status', []);
    $st = is_array($st) ? $st : [];
    return ['configured' => vardast_secret() !== '', 'lastAt' => $st['at'] ?? null, 'lastType' => $st['type'] ?? '', 'lastResult' => $st['result'] ?? ''];
}

function vardast_secret_set($b): array {
    $s = is_array($b) && is_string($b['secret'] ?? null) ? trim($b['secret']) : '';
    if (strlen($s) < 8 || strlen($s) > 200) throw new CrmError('کلید وردست کوتاه یا بلند است.');
    kv_set('vardast_secret', $s);
    act_log('settings_change', 'اتصال وردست', 'کلید تازه ثبت شد');
    return vardast_public();
}

/** 09123456789 → 0912…789 for the log. */
function vardast_mask($p): string {
    $k = lead_phone_key($p);
    return $k === '' ? '-' : substr($k, 0, 4) . '****' . substr($k, -3);
}

/** True if one of the signature values (comma separated, "v1=hex") matches this timestamp and raw body. */
function vardast_sig_ok(string $secret, string $ts, string $raw, string $header): bool {
    if ($secret === '' || $header === '') return false;
    $want = 'v1=' . hash_hmac('sha256', $ts . '.' . $raw, $secret);
    $ok = false;
    foreach (array_slice(explode(',', $header), 0, 4) as $v) if (hash_equals($want, trim($v))) $ok = true; // no early exit
    return $ok;
}

/** Remember the event for the card and write one line to the activity log (no secret, no body, masked phone). */
function vardast_note(string $type, string $phone, string $result): void {
    kv_set('vardast_status', ['at' => now_ms(), 'type' => mb_substr($type, 0, 30), 'result' => $result]);
    act_log('vardast', mb_substr($type, 0, 30), $result . ' · ' . vardast_mask($phone), null, null, null, ['id' => '', 'name' => 'وردست']);
}

function vardast_text(array $d, bool $order, bool $again = true): string {
    $u = trim((string) ($d['username'] ?? ''));
    $t = $order ? 'سفارش از وردست' : ($again ? 'از وردست دوباره آمد' : 'لید از وردست');
    if ($u !== '') $t .= ' · اینستاگرام: @' . ltrim($u, '@');
    // what the customer wrote (the car wanted, a message, form answers): every field we do not already use, as «name: value»
    $known = ['full_name', 'phone_number', 'username', 'platform', 'contact_id', 'created_at', 'address', 'items', 'id', 'channel_id'];
    foreach ($d as $k => $v) {
        if (!is_string($k) || in_array($k, $known, true) || $v === null || $v === '' || $v === [] || $v === false) continue;
        $s = is_scalar($v) ? trim((string) $v) : json_encode($v, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        if ($s !== '') $t .= "\n" . mb_substr($k, 0, 40) . ': ' . mb_substr($s, 0, 600);
    }
    if ($order) {
        $addr = trim((string) ($d['address'] ?? ''));
        if ($addr !== '') $t .= "\nآدرس: " . $addr;
        $items = $d['items'] ?? null;
        if (is_array($items) && $items) $t .= "\nاقلام: " . mb_substr(json_encode($items, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), 0, 1500);
    }
    return mb_substr($t, 0, 2800);
}

/**
 * The whole receiver, free of HTTP so a test can call it: returns [status code, body array].
 * $h = lower-case header map (x-vardast-timestamp, x-vardast-signature).
 */
function vardast_handle(string $raw, array $h, ?int $nowS = null): array {
    $nowS = $nowS ?? time();
    if (strlen($raw) > VARDAST_MAX_BODY) return [413, ['ok' => false, 'error' => 'too_large']];
    // The panel's «تأیید» step: answer with data.challenge (plain text, 200) before anything else, even before a secret is set.
    if (strpos($raw, 'webhook.verification') !== false) {
        $v = json_decode($raw, true);
        if (is_array($v) && ($v['type'] ?? '') === 'webhook.verification' && is_scalar($v['data']['challenge'] ?? null) && strlen((string) $v['data']['challenge']) <= 500) {
            vardast_note('webhook.verification', '', 'تأیید اتصال');
            return [200, (string) $v['data']['challenge']];
        }
    }
    $secret = vardast_secret();
    if ($secret === '') return [404, ['error' => 'not found']];
    $ts = trim((string) ($h['x-vardast-timestamp'] ?? ''));
    if (!preg_match('/^\d{9,12}$/', $ts) || abs($nowS - (int) $ts) > VARDAST_SKEW_S) { vardast_note('?', '', 'رد: زمان'); return [401, ['ok' => false, 'error' => 'timestamp']]; }
    if (!vardast_sig_ok($secret, $ts, $raw, (string) ($h['x-vardast-signature'] ?? ''))) { vardast_note('?', '', 'رد: امضا'); return [401, ['ok' => false, 'error' => 'signature']]; }
    $j = json_decode($raw, true);
    if (!is_array($j)) { vardast_note('?', '', 'رد: JSON نامعتبر · ' . strlen($raw) . ' بایت'); return [400, ['ok' => false, 'error' => 'json']]; }
    $type = (string) ($j['type'] ?? $h['x-vardast-event'] ?? '');
    $eid = (string) ($j['id'] ?? $h['x-vardast-event-id'] ?? '');
    $d = is_array($j['data'] ?? null) ? $j['data'] : [];
    $phone = (string) ($d['phone_number'] ?? '');
    if ($type === 'webhook.verification') { vardast_note($type, '', 'تأیید اتصال'); return [200, ['ok' => true]]; }
    if ($type !== 'lead.created' && $type !== 'order.created') { vardast_note($type ?: '?', '', 'نادیده'); return [200, ['ok' => true, 'ignored' => true]]; }
    // an event without a usable id is still a lead: the id is then the hash of the body (the same delivery twice stays one event)
    if (!preg_match('/^[A-Za-z0-9._:-]{1,100}$/', $eid)) { vardast_note($type, $phone, 'شناسهٔ رویداد نامعتبر؛ با هش بدنه ادامه یافت'); $eid = 'raw:' . sha1($raw); }

    vardast_table();
    vardast_purge();
    try {
        db()->prepare('INSERT INTO radyab_vardast_events (id, at, result) VALUES (?, ?, ?)')->execute([$eid, now_ms(), 'working']);
    } catch (PDOException $e) {
        vardast_note($type, $phone, 'تکراری'); // the same event id came before
        return [200, ['ok' => true, 'duplicate' => true]];
    }
    try {
        $result = vardast_apply($type, $eid, $d);
    } catch (Throwable $e) {
        err_record('php', 'vardast: ' . $e->getMessage(), basename($e->getFile()), $e->getLine(), '');
        // a failed event must not stay «seen»: its id goes, so the retry (we answer 500) is processed and the lead is not lost
        try { db()->prepare('DELETE FROM radyab_vardast_events WHERE id = ?')->execute([$eid]); } catch (Throwable $e2) { /* the retry then reads «duplicate» */ }
        vardast_note($type, $phone, 'خطا (دوباره امتحان می‌شود): ' . mb_substr(preg_replace('/\d{6,}/', '#', $e->getMessage()), 0, 80));
        return [500, ['ok' => false, 'error' => 'retry']];
    }
    db()->prepare('UPDATE radyab_vardast_events SET result = ? WHERE id = ?')->execute([mb_substr($result, 0, 24), $eid]);
    // no phone: the names of the fields (never the values) say what Vardast really sent
    vardast_note($type, $phone, $result === 'بدون شماره' ? $result . ' · فیلدها: ' . implode(',', array_map(function ($k) { return mb_substr((string) $k, 0, 24); }, array_slice(array_keys($d), 0, 12))) : $result);
    return [200, ['ok' => true]];
}

/** lead.created / order.created → a note on the lead that has this phone, or a new lead. Never a second lead. */
function vardast_apply(string $type, string $eid, array $d): string {
    $order = $type === 'order.created';
    $key = lead_phone_key($d['phone_number'] ?? '');
    if ($key === '') return 'بدون شماره';
    $text = vardast_text($d, $order, lead_by_phone($key) !== null);
    $noteId = 'vd:' . substr(sha1($eid), 0, 20);
    if (($found = lead_by_phone($key))) {
        $user = ltrim(trim((string) ($d['username'] ?? '')), '@');
        lead_mutate($found['id'], function (&$rec) use ($noteId, $text, $user) {
            foreach ($rec['notes'] ?? [] as $n) if (($n['id'] ?? '') === $noteId) return null;
            $rec['notes'][] = ['id' => $noteId, 't' => now_ms(), 'kind' => 'info', 'text' => $text];
            if (trim((string) ($rec['instagram'] ?? '')) === '' && $user !== '') $rec['instagram'] = mb_substr($user, 0, 80);
            return null;
        });
        return $order ? 'یادداشت سفارش' : 'یادداشت';
    }
    $cid = trim((string) ($d['contact_id'] ?? ''));
    $res = lead_incoming([
        'phone' => $key, 'name' => (string) ($d['full_name'] ?? ''), 'instagram' => ltrim((string) ($d['username'] ?? ''), '@'),
        'request' => $text, 'source' => VARDAST_SOURCE, 'noteId' => $noteId,
        'extIds' => preg_match('/^[A-Za-z0-9._:-]{1,80}$/', $cid) ? ['contact:' . $cid] : [],
    ], false, now_ms());
    if ($res['status'] === 'created') {
        $lead = lead_load($res['id']);
        if ($lead) vardast_alert_new_lead($lead, $text);
        return 'لید تازه';
    }
    return 'یادداشت';
}

/**
 * What the customer wrote, without our own wrapper: «لید از وردست · اینستاگرام: @x» and «comment:»-style field names are dropped.
 * Returns the first useful line (the car wanted, or the message), at most $max letters.
 */
function vardast_request_line(string $text, int $max = 70): string {
    $keep = [];
    foreach (preg_split('/\R/u', $text) ?: [] as $ln) {
        $ln = trim((string) $ln);
        if ($ln === '' || preg_match('/^(لید از وردست|از وردست دوباره آمد|سفارش از وردست)/u', $ln)) continue;
        $ln = trim((string) preg_replace('/^اینستاگرام\s*:\s*@?[\w.]+\s*/u', '', $ln));
        $ln = trim((string) preg_replace('/^[\w.@-]{1,40}\s*:\s*/u', '', $ln)); // «comment: …», «message: …»: the field name goes
        if ($ln !== '') $keep[] = $ln;
    }
    return mb_substr(trim((string) preg_replace('/\s+/u', ' ', implode(' ', $keep))), 0, $max);
}

/** The car a lead wants (its first wanted model), or ''. */
function vardast_lead_car(array $lead, string $line): string {
    foreach ((array) ($lead['want']['models'] ?? []) as $m) { $t = trim((string) (is_array($m) ? ($m['label'] ?? '') : $m)); if ($t !== '') return $t; }
    return $line;
}

/**
 * Instant «لید جدید» alert for a lead Vardast just made (never for the duplicate note). It goes ONLY to the assignee; with none,
 * to the owner. The title carries who and what: the name, the phone and the car. The alerts system decides by the user's own alert
 * settings and the dry-run flag (dry-run = a log line only). Never throws. Under vardast_receive it runs after the answer has been sent.
 * $GLOBALS['vardast_alert_sender'] replaces alerts_emit (tests).
 */
function vardast_alert_new_lead(array $lead, string $text): void {
    $run = function () use ($lead, $text): void {
        try {
            $send = $GLOBALS['vardast_alert_sender'] ?? 'alerts_emit';
            $s = alerts_settings();
            $a = (string) ($lead['assignedTo'] ?? '');
            $u = $a !== '' ? user_by_id($a) : null;
            if (!$u || !$u['active']) $u = user_by_id(PERM_OWNER_USER);
            if (!$u) return;
            $line = vardast_request_line($text);
            $who = trim(trim((string) ($lead['name'] ?? '')) . ' ' . (!empty($lead['phone']) ? fa_digits((string) $lead['phone']) : ''));
            $car = vardast_lead_car($lead, $line);
            $title = 'لید جدید' . ($who !== '' ? ': ' . $who : '') . ($car !== '' ? ' · ' . mb_substr($car, 0, 40) : '');
            try { $send($u, 'new_lead', 'new_lead:' . $lead['id'], $title, $line, '#/leads?id=' . $lead['id'], $s); }
            catch (Throwable $e) { err_record('php', 'vardast alert: ' . $e->getMessage(), basename($e->getFile()), $e->getLine(), ''); }
        } catch (Throwable $e) {
            try { err_record('php', 'vardast alert: ' . $e->getMessage(), basename($e->getFile()), $e->getLine(), ''); } catch (Throwable $e2) { /* never fail the webhook */ }
        }
    };
    if (!empty($GLOBALS['vardast_defer'])) $GLOBALS['vardast_after'][] = $run; else $run();
}

/** The public entry: POST /api/vardast-webhook. Reads the raw bytes once and answers at once. */
function vardast_receive(): void {
    $raw = (string) file_get_contents('php://input', false, null, 0, VARDAST_MAX_BODY + 1);
    $h = [];
    foreach (['x-vardast-timestamp' => 'HTTP_X_VARDAST_TIMESTAMP', 'x-vardast-signature' => 'HTTP_X_VARDAST_SIGNATURE', 'x-vardast-event' => 'HTTP_X_VARDAST_EVENT', 'x-vardast-event-id' => 'HTTP_X_VARDAST_EVENT_ID'] as $k => $s) $h[$k] = (string) ($_SERVER[$s] ?? '');
    $GLOBALS['vardast_defer'] = true;
    $GLOBALS['vardast_after'] = [];
    [$code, $body] = vardast_handle($raw, $h);
    // answer first, then the alerts (push can take seconds): the webhook never waits for them
    ignore_user_abort(true);
    http_response_code($code);
    header(is_string($body) ? 'Content-Type: text/plain; charset=utf-8' : 'Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    header('Connection: close');
    $out = is_string($body) ? $body : json_encode($body, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    header('Content-Length: ' . strlen($out));
    echo $out;
    if (function_exists('fastcgi_finish_request')) fastcgi_finish_request(); else { while (ob_get_level() > 0) @ob_end_flush(); flush(); }
    foreach ($GLOBALS['vardast_after'] as $job) { try { $job(); } catch (Throwable $e) { /* nothing */ } }
    exit;
}
