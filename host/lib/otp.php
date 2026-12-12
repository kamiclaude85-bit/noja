<?php
/**
 * SMS two-step sign-in (after the password): a 4-digit code by sms.ir template (verify) to the user's mobile.
 * Every limit lives here, on the server:
 *   exactly 4 digits from random_int (CSPRNG, zero-padded) · stored only as an HMAC · 3 minutes · 3 wrong tries then dead
 *   · 60 s between sends · 5 sends an hour for each user.
 * The password is never replaced. Lock-out safety: config.php may define RADYAB_OTP_BYPASS = true (nobody needs the code)
 * or ['username', …] (those users go in with the password alone), for the day sms.ir is down.
 * Tests replace the sender with $GLOBALS['otp_sender'] = function (string $mobile, int $template, string $code): array { return [true, '']; }.
 */

const OTP_LEN = 4;
const OTP_TTL_MS = 180000;
const OTP_MAX_TRIES = 3;
const OTP_COOLDOWN_MS = 60000;
const OTP_MAX_SENDS_HOUR = 5;
const OTP_PENDING_MS = 600000; // after the password, the code step must start finishing within 10 minutes

function otp_tables(): void {
    static $done = false;
    if ($done) return;
    db()->exec('CREATE TABLE IF NOT EXISTS radyab_otp (user_id VARCHAR(40) PRIMARY KEY, code_hash VARCHAR(64) NOT NULL, expires BIGINT NOT NULL, tries INT NOT NULL DEFAULT 0, sent_at BIGINT NOT NULL DEFAULT 0)');
    db()->exec('CREATE TABLE IF NOT EXISTS radyab_otp_sends (user_id VARCHAR(40) NOT NULL, at BIGINT NOT NULL)');
    $done = true;
}

/** Exactly four digits, zero-padded, from the system CSPRNG. */
function otp_generate(): string {
    return str_pad((string) random_int(0, 10 ** OTP_LEN - 1), OTP_LEN, '0', STR_PAD_LEFT);
}

function otp_salt(): string {
    $s = (string) kv_get('otp_salt', '');
    if ($s === '') { $s = bin2hex(random_bytes(16)); kv_set('otp_salt', $s); }
    return $s;
}
function otp_hash(string $uid, string $code): string { return hash_hmac('sha256', $uid . ':' . $code, otp_salt()); }

/** An Iranian mobile as 09xxxxxxxxx, or null. */
function otp_mobile(string $phone): ?string {
    $d = preg_replace('/\D/', '', en_digits($phone));
    if (strpos($d, '0098') === 0) $d = substr($d, 4); elseif (strpos($d, '98') === 0 && strlen($d) === 12) $d = substr($d, 2);
    if (strlen($d) === 10 && $d[0] === '9') $d = '0' . $d;
    return preg_match('/^09\d{9}$/', $d) ? $d : null;
}
function otp_mask(string $mobile): string { return substr($mobile, 0, 4) . '***' . substr($mobile, -4); }

// ---------- settings (kv «smslogin»): the key itself stays in the SMS card (notify) ----------
const OTP_DEFAULTS = ['on' => false, 'loginTemplate' => '814468', 'alertTemplate' => '223091', 'line' => '', 'testOk' => 0];

function otp_settings(): array {
    $s = kv_get('smslogin', []);
    $out = OTP_DEFAULTS;
    if (is_array($s)) foreach (OTP_DEFAULTS as $k => $d) if (array_key_exists($k, $s)) $out[$k] = is_bool($d) ? (bool) $s[$k] : (is_int($d) ? (int) $s[$k] : (string) $s[$k]);
    return $out;
}
function otp_api_key(): string { $n = notify_settings(); return (string) ($n['sms']['apiKey'] ?? ''); }
function otp_line(array $s): string { if ($s['line'] !== '') return $s['line']; $n = notify_settings(); return (string) ($n['sms']['line'] ?? ''); }

function otp_public(): array {
    $s = otp_settings();
    return ['on' => $s['on'], 'loginTemplate' => $s['loginTemplate'], 'alertTemplate' => $s['alertTemplate'], 'line' => $s['line'], 'lineEffective' => otp_line($s),
        'hasKey' => otp_api_key() !== '', 'testOk' => $s['testOk'], 'bypass' => defined('RADYAB_OTP_BYPASS') && RADYAB_OTP_BYPASS !== false && RADYAB_OTP_BYPASS !== []];
}

function otp_save(array $b): array {
    $s = otp_settings();
    foreach (['loginTemplate', 'alertTemplate'] as $k) if (array_key_exists($k, $b)) {
        $v = preg_replace('/\D/', '', en_digits((string) $b[$k]));
        if ($v !== '' && strlen($v) > 12) throw new CrmError('شناسهٔ قالب نامعتبر است.');
        if ($k === 'loginTemplate' && $v !== $s[$k]) $s['testOk'] = 0; // a new template must be tested again
        $s[$k] = $v;
    }
    if (array_key_exists('line', $b)) {
        $v = preg_replace('/\D/', '', en_digits((string) $b['line']));
        if (strlen($v) > 20) throw new CrmError('شمارهٔ خط نامعتبر است.');
        $s['line'] = $v;
    }
    if (array_key_exists('on', $b)) {
        $on = (bool) $b['on'];
        // never turn it on before one real code went through the same template (the admin cannot lock himself out by a typo)
        if ($on && ($s['loginTemplate'] === '' || otp_api_key() === '')) throw new CrmError('اول کلید API و شناسهٔ قالب ورود را وارد کنید.');
        if ($on && (int) $s['testOk'] <= 0) throw new CrmError('اول «ارسال آزمایشی به شمارهٔ من» را بزنید و پیامک برسد.');
        $s['on'] = $on;
    }
    kv_set('smslogin', $s);
    return otp_public();
}

/** Does this user need the code now? (switched on, ready, has a mobile, not bypassed in config.php) */
function otp_bypassed(array $u): bool {
    if (!defined('RADYAB_OTP_BYPASS')) return false;
    $b = RADYAB_OTP_BYPASS;
    return $b === true || (is_array($b) && in_array((string) $u['username'], $b, true));
}
function otp_required(array $u): bool {
    $s = otp_settings();
    return $s['on'] && (int) $s['loginTemplate'] > 0 && otp_api_key() !== '' && otp_mobile((string) ($u['phone'] ?? '')) !== null && !otp_bypassed($u);
}

// ---------- sending ----------
/** [ok, message]. The api key is never put in a message or a log. */
function otp_sms(string $mobile, int $template, string $code): array {
    if (isset($GLOBALS['otp_sender'])) return ($GLOBALS['otp_sender'])($mobile, $template, $code);
    $key = otp_api_key();
    if ($key === '') return [false, 'کلید پیامک تنظیم نشده'];
    // exempt from the blacklist and the test mode; the log is written after the send and can never stop it (sms.php)
    $r = sms_send(['type' => 'otp', 'exempt' => true, 'phone' => $mobile, 'key' => $key, 'tpl' => (string) $template,
        'verify' => ['templateId' => $template, 'parameters' => [['name' => 'CODE', 'value' => $code]]]]);
    if ($r['thrown']) return [false, 'ارتباط با sms.ir برقرار نشد'];
    if (!$r['ok']) return [false, 'پاسخ sms.ir: ' . mb_substr((string) ($r['data']['message'] ?? $r['code']), 0, 80)];
    return [true, ''];
}

// ---------- the code: issue / check ----------
/** Sends in the last hour, and the time of the last one. */
function otp_recent(string $uid, int $now): array {
    otp_tables();
    $st = db()->prepare('SELECT COUNT(*), MAX(at) FROM radyab_otp_sends WHERE user_id = ? AND at > ?');
    $st->execute([$uid, $now - 3600000]);
    $r = $st->fetch(PDO::FETCH_NUM);
    return [(int) $r[0], (int) $r[1]];
}

/** May a code go out now? ['ok' => true] | ['ok' => false, 'error' => 'cooldown'|'cap', 'wait' => seconds]. */
function otp_can_send(string $uid, ?int $now = null): array {
    $now = $now ?? now_ms();
    [$n, $last] = otp_recent($uid, $now);
    if ($last > 0 && $now - $last < OTP_COOLDOWN_MS) return ['ok' => false, 'error' => 'cooldown', 'wait' => (int) ceil((OTP_COOLDOWN_MS - ($now - $last)) / 1000)];
    if ($n >= OTP_MAX_SENDS_HOUR) {
        $st = db()->prepare('SELECT MIN(at) FROM radyab_otp_sends WHERE user_id = ? AND at > ?');
        $st->execute([$uid, $now - 3600000]);
        return ['ok' => false, 'error' => 'cap', 'wait' => max(1, (int) ceil((((int) $st->fetchColumn()) + 3600000 - $now) / 1000))];
    }
    return ['ok' => true];
}

function otp_log_send(string $uid, int $now): void {
    otp_tables();
    db()->prepare('INSERT INTO radyab_otp_sends (user_id, at) VALUES (?, ?)')->execute([$uid, $now]);
    db()->prepare('DELETE FROM radyab_otp_sends WHERE at < ?')->execute([$now - 86400000]);
}

/** Makes a new code for the user (the old one dies) and counts the send. Returns ['ok' => true, 'code' => …] or the refusal of otp_can_send. */
function otp_issue(string $uid, ?int $now = null): array {
    $now = $now ?? now_ms();
    otp_tables();
    $can = otp_can_send($uid, $now);
    if (!$can['ok']) return $can;
    $code = otp_generate();
    db()->prepare('DELETE FROM radyab_otp WHERE user_id = ?')->execute([$uid]);
    db()->prepare('INSERT INTO radyab_otp (user_id, code_hash, expires, tries, sent_at) VALUES (?, ?, ?, 0, ?)')->execute([$uid, otp_hash($uid, $code), $now + OTP_TTL_MS, $now]);
    otp_log_send($uid, $now);
    return ['ok' => true, 'code' => $code];
}

function otp_drop(string $uid): void { otp_tables(); db()->prepare('DELETE FROM radyab_otp WHERE user_id = ?')->execute([$uid]); }

/**
 * Checks a typed code. 'ok' (the code is used up) | 'bad' (+ 'left' tries) | 'locked' (the third wrong try: the code is dead)
 * | 'expired' | 'none'.
 */
function otp_check(string $uid, string $typed, ?int $now = null): array {
    $now = $now ?? now_ms();
    otp_tables();
    $st = db()->prepare('SELECT * FROM radyab_otp WHERE user_id = ?');
    $st->execute([$uid]);
    $r = $st->fetch();
    if (!$r) return ['status' => 'none'];
    if ((int) $r['expires'] < $now) { otp_drop($uid); return ['status' => 'expired']; }
    $typed = preg_replace('/\D/', '', en_digits($typed));
    if (strlen($typed) === OTP_LEN && hash_equals((string) $r['code_hash'], otp_hash($uid, $typed))) { otp_drop($uid); return ['status' => 'ok']; }
    $tries = (int) $r['tries'] + 1;
    if ($tries >= OTP_MAX_TRIES) { otp_drop($uid); return ['status' => 'locked']; }
    db()->prepare('UPDATE radyab_otp SET tries = ? WHERE user_id = ?')->execute([$tries, $uid]);
    return ['status' => 'bad', 'left' => OTP_MAX_TRIES - $tries];
}

/** Issue + send. ['ok' => true] | ['ok' => false, 'error' => 'cooldown'|'cap'|'send', 'wait' => s, 'message' => …]. A failed send gives the code back (dropped). */
function otp_send_login(array $u, ?int $now = null): array {
    $mobile = otp_mobile((string) $u['phone']);
    if ($mobile === null) return ['ok' => false, 'error' => 'send', 'message' => 'شمارهٔ موبایل ندارد'];
    $i = otp_issue((string) $u['id'], $now);
    if (!$i['ok']) return $i;
    [$ok, $msg] = otp_sms($mobile, (int) otp_settings()['loginTemplate'], $i['code']);
    if (!$ok) { otp_drop((string) $u['id']); return ['ok' => false, 'error' => 'send', 'message' => $msg]; }
    return ['ok' => true, 'mobile' => otp_mask($mobile)];
}

/** «ارسال آزمایشی به شمارهٔ من»: a real code by the login template to the signed-in user's own mobile (not stored). A good one lets the admin switch the login on. */
function otp_test_send(array $u): array {
    $mobile = otp_mobile((string) ($u['phone'] ?? ''));
    if ($mobile === null) throw new CrmError('برای حساب شما شمارهٔ موبایل ثبت نشده (کاربران و نقش‌ها).');
    $now = now_ms();
    $can = otp_can_send((string) $u['id'], $now);
    if (!$can['ok']) throw new CrmError($can['error'] === 'cap' ? 'سقف ۵ پیامک در ساعت پر شد؛ بعداً دوباره بزنید.' : 'کمی صبر کنید؛ ' . $can['wait'] . ' ثانیهٔ دیگر.');
    $s = otp_settings();
    if ($s['loginTemplate'] === '') throw new CrmError('شناسهٔ قالب ورود را وارد و ذخیره کنید.');
    otp_log_send((string) $u['id'], $now);
    [$ok, $msg] = otp_sms($mobile, (int) $s['loginTemplate'], otp_generate());
    if (!$ok) throw new CrmError($msg);
    $s['testOk'] = $now;
    kv_set('smslogin', $s);
    return ['ok' => true, 'mobile' => otp_mask($mobile)] + ['settings' => otp_public()];
}

// ---------- SMS-first sign-in: mobile → code → session (the password tab is a separate method) ----------
const OTP_IP_MAX_SENDS_HOUR = 20;

/** The active user with this mobile (any spelling), or null. */
function otp_user_by_mobile(string $mobile): ?array {
    foreach (users_all() as $u) if ($u['active'] && otp_mobile((string) $u['phone']) === $mobile) return $u;
    return null;
}
/** Is the SMS tab on offer? (switched on, template and key present) */
function otp_sms_available(): bool { $s = otp_settings(); return $s['on'] && (int) $s['loginTemplate'] > 0 && otp_api_key() !== ''; }

/**
 * Asks for a code. The answer never depends on whether the number belongs to a user: every request counts against the
 * mobile and against the address (60 s apart, 5 an hour for a mobile, 20 an hour for an address); only a real, active
 * user with SMS login on gets a message. ['ok' => true] | ['ok' => false, 'wait' => seconds].
 */
function otp_sms_request(string $rawMobile, string $ip, ?int $now = null): array {
    $now = $now ?? now_ms();
    $mobile = otp_mobile($rawMobile);
    $mk = 'm:' . ($mobile ?? 'bad:' . substr(hash('sha256', $rawMobile), 0, 16));
    $ik = 'ip:' . $ip;
    $can = otp_can_send($mk, $now);
    if (!$can['ok']) return ['ok' => false, 'wait' => $can['wait']];
    [$n] = otp_recent($ik, $now);
    if ($n >= OTP_IP_MAX_SENDS_HOUR) return ['ok' => false, 'wait' => 600];
    otp_log_send($mk, $now);
    otp_log_send($ik, $now);
    if ($mobile === null || !otp_sms_available()) return ['ok' => true];
    $u = otp_user_by_mobile($mobile);
    if (!$u) return ['ok' => true];
    otp_send_login($u, $now); // a failure is the same silence to the caller (the code is dropped inside)
    return ['ok' => true];
}

/** Checks mobile + code. The user, or null (one answer for every kind of failure). Wrong guesses also count against the mobile and the address. */
function otp_sms_verify(string $rawMobile, string $code, string $ip): ?array {
    $mobile = otp_mobile($rawMobile);
    $name = 'sms:' . ($mobile ?? substr(hash('sha256', $rawMobile), 0, 16));
    $u = $mobile !== null && otp_sms_available() ? otp_user_by_mobile($mobile) : null;
    if ($u && otp_check((string) $u['id'], $code)['status'] === 'ok') { login_cleared($name); return $u; }
    login_failed($name, $ip);
    return null;
}
