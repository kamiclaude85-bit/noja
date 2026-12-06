<?php
/*
 * Phone notifications (Web Push: RFC 8030 / 8291 / 8292), pure PHP: openssl + hash_hkdf, no library, no Composer.
 * Written for Radyab (the pattern is the standard one; nothing here depends on any other product's keys, domain or relay).
 *
 *   radyab_kv  push_vapid → { public, private_pem }   the server's own key, made once
 *   radyab_push_subs       one row per phone/browser (user, endpoint, keys)
 *   radyab_push_queue      what could not be delivered yet; cron retries it, and drops it after 12 hours
 *
 * A direct send always has a short time limit so that nothing waits on a slow route. An optional relay
 * (a setting, empty by default) is tried only when the direct route does not connect at all.
 */
declare(strict_types=1);

if (!defined('RADYAB')) { http_response_code(403); exit('Forbidden'); }

const PUSH_QUEUE_MAX_AGE_MS = 12 * 3600000;
const PUSH_DEFAULT_SUBJECT = 'https://radyab.car-gozin.com';

function push_tables(): void {
    static $done = false;
    if ($done) return;
    $sqlite = RADYAB_DB_DRIVER === 'sqlite';
    $text = $sqlite ? 'TEXT' : 'LONGTEXT';
    $engine = $sqlite ? '' : ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';
    db()->exec("CREATE TABLE IF NOT EXISTS radyab_push_subs (id VARCHAR(16) PRIMARY KEY, user_id VARCHAR(40) NOT NULL, ep_hash CHAR(40) NOT NULL UNIQUE, endpoint $text NOT NULL, p256dh VARCHAR(200) NOT NULL, auth VARCHAR(80) NOT NULL, ua VARCHAR(160) NOT NULL DEFAULT '', created BIGINT NOT NULL DEFAULT 0, last_ok BIGINT NOT NULL DEFAULT 0, fails INT NOT NULL DEFAULT 0)$engine");
    db()->exec("CREATE TABLE IF NOT EXISTS radyab_push_queue (id VARCHAR(16) PRIMARY KEY, user_id VARCHAR(40) NOT NULL, sub_id VARCHAR(16) NOT NULL, msg $text NOT NULL, created BIGINT NOT NULL DEFAULT 0, tries INT NOT NULL DEFAULT 0, next_at BIGINT NOT NULL DEFAULT 0)$engine");
    $done = true;
}

function push_b64u_enc(string $bin): string { return rtrim(strtr(base64_encode($bin), '+/', '-_'), '='); }
function push_b64u_dec(string $s): string {
    $s = strtr($s, '-_', '+/');
    return (string) base64_decode($s . str_repeat('=', (4 - strlen($s) % 4) % 4));
}

/** A P-256 point (65 bytes, 0x04||X||Y) as a PEM public key, which is what openssl reads. */
function push_point_to_pem(string $point): string {
    $der = hex2bin('3059301306072a8648ce3d020106082a8648ce3d030107034200') . $point;
    return "-----BEGIN PUBLIC KEY-----\n" . chunk_split(base64_encode($der), 64, "\n") . "-----END PUBLIC KEY-----\n";
}

function push_key_point($key): string {
    $d = openssl_pkey_get_details($key);
    return "\x04" . str_pad($d['ec']['x'], 32, "\0", STR_PAD_LEFT) . str_pad($d['ec']['y'], 32, "\0", STR_PAD_LEFT);
}

/**
 * A new P-256 key. On a normal host this just works; some PHP builds (Windows, test machines) cannot find
 * openssl.cnf, so then the usual places are tried once.
 */
function push_ec_new() {
    $opt = ['curve_name' => 'prime256v1', 'private_key_type' => OPENSSL_KEYTYPE_EC];
    $k = @openssl_pkey_new($opt);
    if ($k) return $k;
    $dir = dirname(PHP_BINARY);
    foreach ([getenv('OPENSSL_CONF') ?: '', $dir . '/extras/ssl/openssl.cnf', $dir . '/extras/openssl/openssl.cnf', $dir . '/../apache/conf/openssl.cnf', '/etc/ssl/openssl.cnf'] as $c) {
        if ($c !== '' && is_file($c)) {
            $k = @openssl_pkey_new($opt + ['config' => $c]);
            if ($k) { $GLOBALS['push_ssl_cnf'] = $c; return $k; }
        }
    }
    return false;
}

/** The server's VAPID key; made and kept the first time it is asked for. */
function push_vapid(): array {
    $v = kv_get('push_vapid');
    if (is_array($v) && !empty($v['public']) && !empty($v['private_pem'])) return $v;
    $key = push_ec_new();
    if (!$key) throw new RuntimeException('ساخت کلید اعلان ممکن نشد (openssl).');
    openssl_pkey_export($key, $pem, null, isset($GLOBALS['push_ssl_cnf']) ? ['config' => $GLOBALS['push_ssl_cnf']] : []);
    $v = ['public' => push_b64u_enc(push_key_point($key)), 'private_pem' => $pem];
    kv_set('push_vapid', $v);
    return $v;
}

/** ES256 signature as the raw 64 bytes r||s that a JWT wants (openssl gives DER). */
function push_es256(string $data, string $pem): string {
    openssl_sign($data, $der, $pem, OPENSSL_ALGO_SHA256);
    $o = 0;
    if (ord($der[$o++]) !== 0x30) throw new RuntimeException('bad signature');
    $len = ord($der[$o++]);
    if ($len & 0x80) $o += $len & 0x7f;
    $out = '';
    for ($i = 0; $i < 2; $i++) {
        if (ord($der[$o++]) !== 0x02) throw new RuntimeException('bad signature');
        $l = ord($der[$o++]);
        $out .= str_pad(ltrim(substr($der, $o, $l), "\0"), 32, "\0", STR_PAD_LEFT);
        $o += $l;
    }
    return $out;
}

function push_vapid_header(string $endpoint, array $vapid, string $subject = PUSH_DEFAULT_SUBJECT, ?int $exp = null): string {
    $p = parse_url($endpoint);
    $aud = $p['scheme'] . '://' . $p['host'] . (isset($p['port']) ? ':' . $p['port'] : '');
    $h = push_b64u_enc(json_encode(['typ' => 'JWT', 'alg' => 'ES256']));
    $c = push_b64u_enc(json_encode(['aud' => $aud, 'exp' => $exp ?? time() + 12 * 3600, 'sub' => $subject]));
    return 'vapid t=' . "$h.$c." . push_b64u_enc(push_es256("$h.$c", $vapid['private_pem'])) . ', k=' . $vapid['public'];
}

/** The body of a push message, encrypted for one subscription (RFC 8291, aes128gcm). */
function push_encrypt(string $payload, string $p256dh, string $auth): string {
    $uaPub = push_b64u_dec($p256dh);
    $authSecret = push_b64u_dec($auth);
    if (strlen($uaPub) !== 65 || strlen($authSecret) < 16) throw new RuntimeException('کلید اشتراک نامعتبر است.');
    $eph = push_ec_new();
    $asPub = push_key_point($eph);
    $shared = openssl_pkey_derive(openssl_pkey_get_public(push_point_to_pem($uaPub)), $eph, 32);
    if ($shared === false) throw new RuntimeException('ECDH ناموفق بود.');
    $ikm = hash_hkdf('sha256', $shared, 32, "WebPush: info\0" . $uaPub . $asPub, $authSecret);
    $salt = random_bytes(16);
    $cek = hash_hkdf('sha256', $ikm, 16, "Content-Encoding: aes128gcm\0", $salt);
    $nonce = hash_hkdf('sha256', $ikm, 12, "Content-Encoding: nonce\0", $salt);
    $ct = openssl_encrypt($payload . "\x02", 'aes-128-gcm', $cek, OPENSSL_RAW_DATA, $nonce, $tag);
    return $salt . pack('N', 4096) . chr(65) . $asPub . $ct . $tag;
}

function push_post(string $url, string $body, array $headers, int $timeout): array {
    $ch = curl_init($url);
    curl_setopt_array($ch, [CURLOPT_POST => true, CURLOPT_POSTFIELDS => $body, CURLOPT_RETURNTRANSFER => true,
        CURLOPT_CONNECTTIMEOUT => $timeout, CURLOPT_TIMEOUT => $timeout + 3, CURLOPT_HTTPHEADER => $headers]);
    $resp = curl_exec($ch);
    $code = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $err = curl_error($ch);
    curl_close($ch);
    return ['code' => $code, 'error' => $code >= 200 && $code < 300 ? '' : ($err !== '' ? $err : mb_substr((string) $resp, 0, 160))];
}

/**
 * One message to one subscription. Result: { code (HTTP; 0 = never connected), error, via }.
 * $relay = ['url' => ..., 'key' => ...] is used only when the direct route did not connect at all.
 */
function push_send_one(array $sub, array $msg, int $timeout = 4, array $relay = []): array {
    try {
        $vapid = push_vapid();
        $body = push_encrypt(jenc($msg), (string) $sub['p256dh'], (string) $sub['auth']);
        $headers = ['Content-Type: application/octet-stream', 'Content-Encoding: aes128gcm', 'TTL: 86400', 'Urgency: high',
            'Authorization: ' . push_vapid_header((string) $sub['endpoint'], $vapid)];
        $r = push_post((string) $sub['endpoint'], $body, $headers, $timeout);
        $r['via'] = 'direct';
        if ($r['code'] === 0 && !empty($relay['url'])) {
            $rr = push_post((string) $relay['url'], $body, array_merge($headers, ['X-Relay-Key: ' . (string) ($relay['key'] ?? ''), 'X-Target: ' . $sub['endpoint']]), 3);
            $rr['via'] = 'relay';
            if ($rr['code'] !== 0) $r = $rr;
        }
        return $r;
    } catch (Throwable $e) {
        return ['code' => 0, 'error' => $e->getMessage(), 'via' => 'direct'];
    }
}

// ---------- subscriptions ----------
function push_subs_of(string $userId): array {
    push_tables();
    $st = db()->prepare('SELECT id, user_id, endpoint, p256dh, auth, ua, created, last_ok, fails FROM radyab_push_subs WHERE user_id = ? ORDER BY created');
    $st->execute([$userId]);
    return $st->fetchAll();
}

function push_subscribe(string $userId, array $s, string $ua): string {
    push_tables();
    $endpoint = (string) ($s['endpoint'] ?? '');
    $p256dh = (string) ($s['keys']['p256dh'] ?? '');
    $auth = (string) ($s['keys']['auth'] ?? '');
    if (!preg_match('#^https://#', $endpoint) || strlen($endpoint) > 1000 || $p256dh === '' || $auth === '' || strlen($p256dh) > 200 || strlen($auth) > 80) {
        throw new InvalidArgumentException('اشتراک نامعتبر است.');
    }
    $hash = sha1($endpoint);
    $id = rand_id(8);
    // the same phone subscribing again (maybe as another user) replaces its old row
    db()->prepare('DELETE FROM radyab_push_subs WHERE ep_hash = ?')->execute([$hash]);
    db()->prepare('INSERT INTO radyab_push_subs (id, user_id, ep_hash, endpoint, p256dh, auth, ua, created, last_ok, fails) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0)')
        ->execute([$id, $userId, $hash, $endpoint, $p256dh, $auth, mb_substr($ua, 0, 160), now_ms()]);
    return $id;
}

function push_unsubscribe(string $userId, string $subId): void {
    push_tables();
    db()->prepare('DELETE FROM radyab_push_subs WHERE id = ? AND user_id = ?')->execute([$subId, $userId]);
    db()->prepare('DELETE FROM radyab_push_queue WHERE sub_id = ? AND user_id = ?')->execute([$subId, $userId]);
}

function push_sub_drop(string $subId): void {
    db()->prepare('DELETE FROM radyab_push_subs WHERE id = ?')->execute([$subId]);
    db()->prepare('DELETE FROM radyab_push_queue WHERE sub_id = ?')->execute([$subId]);
}

function push_sub_ok(string $subId): void {
    db()->prepare('UPDATE radyab_push_subs SET last_ok = ?, fails = 0 WHERE id = ?')->execute([now_ms(), $subId]);
}

// ---------- delivery with a queue ----------
/**
 * The message to every phone of the user. A phone the service says is gone (404/410) is removed;
 * a message that did not get through goes to the queue. Returns one row per device.
 */
function push_send_user(string $userId, array $msg, array $relay = [], int $timeout = 4): array {
    $out = [];
    foreach (push_subs_of($userId) as $s) {
        $r = push_send_one($s, $msg, $timeout, $relay);
        if ($r['code'] >= 200 && $r['code'] < 300) push_sub_ok($s['id']);
        elseif ($r['code'] === 404 || $r['code'] === 410) { push_sub_drop($s['id']); $r['removed'] = true; }
        else { push_queue_add($s, $msg); $r['queued'] = true; }
        $out[] = $r + ['sub' => $s['id'], 'ua' => $s['ua']];
    }
    return $out;
}

function push_queue_add(array $sub, array $msg): void {
    push_tables();
    $n = (int) db()->query('SELECT COUNT(*) FROM radyab_push_queue')->fetchColumn();
    if ($n >= 1000) return; // a long outage must not grow the table without end
    db()->prepare('INSERT INTO radyab_push_queue (id, user_id, sub_id, msg, created, tries, next_at) VALUES (?, ?, ?, ?, ?, 0, ?)')
        ->execute([rand_id(8), (string) $sub['user_id'], (string) $sub['id'], jenc($msg), now_ms(), now_ms() + 60000]);
}

/** Cron: retry what is queued (a message older than 12 hours is dropped). Stops after $budget seconds. Returns [sent, left]. */
function push_queue_flush(array $relay = [], int $budget = 20): array {
    push_tables();
    $now = now_ms();
    db()->prepare('DELETE FROM radyab_push_queue WHERE created < ?')->execute([$now - PUSH_QUEUE_MAX_AGE_MS]);
    $st = db()->prepare('SELECT q.id, q.msg, q.tries, s.id AS sid, s.endpoint, s.p256dh, s.auth FROM radyab_push_queue q JOIN radyab_push_subs s ON s.id = q.sub_id WHERE q.next_at <= ? ORDER BY q.created LIMIT 100');
    $st->execute([$now]);
    $start = time();
    $sent = 0;
    $blocked = false;
    foreach ($st->fetchAll() as $q) {
        if ($blocked || time() - $start >= $budget) break;
        $r = push_send_one(['endpoint' => $q['endpoint'], 'p256dh' => $q['p256dh'], 'auth' => $q['auth']], jdec($q['msg']) ?: [], 3, $relay);
        if ($r['code'] >= 200 && $r['code'] < 300) { db()->prepare('DELETE FROM radyab_push_queue WHERE id = ?')->execute([$q['id']]); push_sub_ok($q['sid']); $sent++; continue; }
        if ($r['code'] === 404 || $r['code'] === 410) { push_sub_drop($q['sid']); continue; }
        $tries = (int) $q['tries'] + 1;
        // wait longer after each failure: 1, 2, 4 … up to 30 minutes
        db()->prepare('UPDATE radyab_push_queue SET tries = ?, next_at = ? WHERE id = ?')->execute([$tries, $now + min(30 * 60000, 60000 * (2 ** min($tries, 5))), $q['id']]);
        if ($r['code'] === 0) $blocked = true; // the route is closed: do not try the rest now
    }
    $left = (int) db()->query('SELECT COUNT(*) FROM radyab_push_queue')->fetchColumn();
    return [$sent, $left];
}
