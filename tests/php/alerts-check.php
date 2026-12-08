<?php
/*
 * PHP side of tests/alerts.test.js (phase 6A): alert de-dup, dry run, quiet hours, the daily cap,
 * and a Web Push encrypt round-trip against a local sink that plays the push service.
 *   php alerts-check.php <site folder> <sink port> <sink folder>
 * Prints one JSON object with what the test asserts. Made-up users, leads and ads only.
 */
define('RADYAB', true);
[, $site, $port, $sinkDir] = $argv;
require $site . '/lib/boot.php';
radyab_config();
foreach (['crm', 'notify', 'store', 'leads', 'leadpay', 'jalali', 'leadvisit', 'finance', 'sellmatch', 'contacts', 'push', 'alerts'] as $f) require $site . "/lib/$f.php";
$out = [];
$pdo = db();
radyab_schema($pdo, RADYAB_DB_DRIVER);
kv_set('auth', ['user' => 'boss', 'hash' => password_hash('x-test-pass-1', PASSWORD_DEFAULT)]);
perm_tables();
$pdo->prepare('INSERT INTO radyab_users (id, username, name, phone, hash, role, active, must_change, created) VALUES (?, ?, ?, ?, ?, ?, 1, 0, ?)')
    ->execute(['u1', 'expert1', 'کارشناس یک', '09120000001', 'x', 'sales', now_ms()]);
$u1 = user_by_id('u1');
// the owner follows the team by default (tests/teamalerts.test.js); here only the assignee is under test
alerts_prefs_save('owner', ['team' => false]);
$out['u1HasView'] = perm_has(user_perms($u1), 'leads.view');

// ---------- quiet hours (22 → 8) at fixed clock times (Asia/Tehran) ----------
$q = ALERT_DEFAULTS;
$at = function (int $h, int $m = 0) { return mktime($h, $m, 0, 12, 7, 2026) * 1000; };
$out['quiet'] = array_map(function ($t) use ($q, $at) { return alerts_is_quiet($q, $at($t[0], $t[1])); }, [[23, 0], [3, 0], [7, 59], [8, 0], [12, 0], [21, 59], [22, 0]]);
$q2 = $q; $q2['quiet'] = ['enabled' => true, 'from' => 1, 'to' => 5];
$out['quietDay'] = array_map(function ($t) use ($q2, $at) { return alerts_is_quiet($q2, $at($t, 0)); }, [0, 1, 4, 5]);
$q3 = $q; $q3['quiet']['enabled'] = false;
$out['quietOff'] = alerts_is_quiet($q3, $at(23, 0));

// ---------- a lead of u1, two fitting ads ----------
$lid = 'L' . bin2hex(random_bytes(7));
leads_table();
$pdo->prepare('INSERT INTO radyab_leads (id, rec, version, seq, phone, created) VALUES (?, ?, 1, 1, ?, ?)')
    ->execute([$lid, jenc(['id' => $lid, 'name' => 'مشتری آزمایشی', 'type' => 'buyer', 'stage' => 'new', 'assignedTo' => 'u1', 'want' => ['priceMax' => 1000000000]]), '09120000009', now_ms()]);
$mkAd = function (string $t, int $price, int $first, array $extra = []) {
    save_ad($t, ['post' => ['title' => "آگهی $t", 'price' => $price, 'url' => "https://example.invalid/$t"], 'firstSeenAt' => $first, 'priceHistory' => [['t' => $first, 'price' => $price]]] + $extra, 1, true);
};
$setMatches = function (array $tokens, array $good) use ($lid, $pdo) {
    lead_matches_table();
    $pdo->prepare('REPLACE INTO radyab_lead_matches (id, data, at) VALUES (?, ?, ?)')->execute([$lid, jenc(['tokens' => $tokens, 'good' => $good, 'at' => now_ms(), 'prices' => [], 'since' => 1, 'seen' => []]), now_ms()]);
};
$ads = fn () => (int) $pdo->query("SELECT COUNT(*) FROM radyab_alerts WHERE status = 'new'")->fetchColumn();

$s = alerts_settings();
$out['dryDefault'] = $s['dryRun'];
$out['firstRun'] = alerts_scan($s);                       // only marks «now»: nothing alerted
$base = (int) kv_get('alert_baseline', 0);
$out['baselineSet'] = $base > 0;
$mkAd('OLDAD', 500000000, $base - 3600000);              // seen before the engine started: never alerted
$mkAd('SPEC1', 800000000, $base + 1000);                 // ≥ 10 % under 1,000,000,000: «special»
$mkAd('FIT01', 990000000, $base + 2000);                 // an ordinary fit
$setMatches(['OLDAD', 'SPEC1', 'FIT01'], ['OLDAD', 'SPEC1', 'FIT01']);
$out['dryScan1'] = alerts_scan($s);
$out['dryScan2'] = alerts_scan($s);                       // the same again: nothing new
$out['dryBell'] = alerts_list('u1')['unread'];            // a dry run puts nothing in the bell
$out['dryLog'] = count(alerts_dry_log());
$out['dryKinds'] = $pdo->query("SELECT kind FROM radyab_alerts WHERE status = 'dry' ORDER BY kind")->fetchAll(PDO::FETCH_COLUMN);

// ---------- live: a new ad, a price drop (twice, two prices), a sold ad ----------
alerts_settings_save(['dryRun' => false, 'quiet' => ['enabled' => false]]);
$s = alerts_settings();
$mkAd('NEW01', 950000000, now_ms() + 3000);
$setMatches(['OLDAD', 'SPEC1', 'FIT01', 'NEW01'], ['OLDAD', 'SPEC1', 'FIT01', 'NEW01']);
$out['liveScan1'] = alerts_scan($s);                      // NEW01 only (the dry ones are not alerted again)
$out['liveScan2'] = alerts_scan($s);                      // dedupe
$out['liveBell'] = alerts_list('u1')['unread'];
$drop = function (string $t, int $from, int $to) use ($base) {
    $rec = load_ad($t);
    $rec['priceHistory'] = [['t' => $base + 1, 'price' => $from], ['t' => now_ms(), 'price' => $to]];
    $rec['post']['price'] = $to;
    save_ad($t, $rec, 2, true);
};
$drop('FIT01', 990000000, 960000000);
$out['drop1'] = alerts_scan($s);
$out['drop1again'] = alerts_scan($s);
$drop('FIT01', 960000000, 940000000);
$out['drop2'] = alerts_scan($s);                          // another price: another alert
$rec = load_ad('NEW01'); $rec['removed'] = now_ms(); save_ad('NEW01', $rec, 3, true);
$out['sold1'] = alerts_scan($s);
$out['sold1again'] = alerts_scan($s);
$out['kinds'] = $pdo->query("SELECT kind, COUNT(*) AS n FROM radyab_alerts WHERE status = 'new' GROUP BY kind ORDER BY kind")->fetchAll(PDO::FETCH_KEY_PAIR);
// a user who switched an event off gets none of it
alerts_prefs_save('u1', ['events' => ['price_drop' => false]]);
$drop('FIT01', 940000000, 900000000);
$before = $pdo->query('SELECT dedupe FROM radyab_alerts')->fetchAll(PDO::FETCH_COLUMN);
$out['prefOff'] = alerts_scan($s);
$out['prefNew'] = array_values(array_diff($pdo->query('SELECT dedupe FROM radyab_alerts')->fetchAll(PDO::FETCH_COLUMN), $before));
alerts_prefs_save('u1', ['events' => ['price_drop' => true]]);
// the same alert made by hand twice is one
$a = alerts_emit($u1, 'ad_match', 'manual:1', 't', 'b', '#/', $s);
$b = alerts_emit($u1, 'ad_match', 'manual:1', 't', 'b', '#/', $s);
$out['emitTwice'] = [$a !== null, $b !== null];
// an alert goes to the assigned user, never to somebody else
$out['otherUser'] = (int) $pdo->query("SELECT COUNT(*) FROM radyab_alerts WHERE user_id <> 'u1'")->fetchColumn();

// ---------- Web Push: a phone (made-up key pair), a sink that plays the push service ----------
push_tables();
$ua = push_ec_new();
$uaPub = push_key_point($ua);
$authSecret = random_bytes(16);
$addSub = function (string $id, string $path) use ($pdo, $uaPub, $authSecret, $port) {
    $ep = "http://127.0.0.1:$port/$path";
    $pdo->prepare('INSERT INTO radyab_push_subs (id, user_id, ep_hash, endpoint, p256dh, auth, ua, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        ->execute([$id, 'u1', sha1($ep), $ep, push_b64u_enc($uaPub), push_b64u_enc($authSecret), 'test-phone', now_ms()]);
};
$addSub('sub-ok', 'ok');
$msg = ['title' => 'عنوان آزمایشی', 'body' => 'متن «فارسی» با عدد ۱۲۳', 'url' => '#/ads?open=X', 'tag' => 'a-1'];
$res = push_send_user('u1', $msg);
$out['pushCode'] = $res[0]['code'] ?? null;
$sent = json_decode(file_get_contents("$sinkDir/last.json"), true);
$body = base64_decode($sent['body']);
// the phone side: decrypt (RFC 8291)
$salt = substr($body, 0, 16); $idlen = ord($body[20]); $asPub = substr($body, 21, $idlen); $cipher = substr($body, 21 + $idlen);
$shared = openssl_pkey_derive(openssl_pkey_get_public(push_point_to_pem($asPub)), $ua, 32);
$ikm = hash_hkdf('sha256', $shared, 32, "WebPush: info\0" . $uaPub . $asPub, $authSecret);
$cek = hash_hkdf('sha256', $ikm, 16, "Content-Encoding: aes128gcm\0", $salt);
$nonce = hash_hkdf('sha256', $ikm, 12, "Content-Encoding: nonce\0", $salt);
$plain = openssl_decrypt(substr($cipher, 0, -16), 'aes-128-gcm', $cek, OPENSSL_RAW_DATA, $nonce, substr($cipher, -16));
$out['roundTrip'] = $plain === false ? null : json_decode(rtrim($plain, "\x02"), true);
$out['roundTripEq'] = $out['roundTrip'] === $msg;
$out['notPlain'] = strpos($body, 'عنوان') === false;
// the VAPID header: «vapid t=<jwt>, k=<public key>» and the signature checks against the public key
$auth = $sent['headers']['authorization'] ?? '';
preg_match('/^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/', $auth, $m);
$out['vapidShape'] = count($m) === 5 && $m[4] === push_vapid()['public'];
if (count($m) === 5) {
    $raw = push_b64u_dec($m[3]);
    $der = function (string $x) { $x = ltrim($x, "\0"); if ($x === '' || ord($x[0]) > 127) $x = "\0" . $x; return "\x02" . chr(strlen($x)) . $x; };
    $seq = $der(substr($raw, 0, 32)) . $der(substr($raw, 32));
    $pub = openssl_pkey_get_public(push_point_to_pem(push_b64u_dec($m[4])));
    $out['vapidSigOk'] = openssl_verify("$m[1].$m[2]", "\x30" . chr(strlen($seq)) . $seq, $pub, OPENSSL_ALGO_SHA256) === 1;
    $claims = json_decode(push_b64u_dec($m[2]), true);
    $out['vapidAud'] = $claims['aud'] ?? '';
} else { $out['vapidSigOk'] = false; }

// a phone the service says is gone (410) is removed
$addSub('sub-gone', 'gone');
$r2 = push_send_user('u1', $msg);
$out['goneRemoved'] = (int) $pdo->query("SELECT COUNT(*) FROM radyab_push_subs WHERE id = 'sub-gone'")->fetchColumn() === 0 && (int) $pdo->query("SELECT COUNT(*) FROM radyab_push_subs WHERE id = 'sub-ok'")->fetchColumn() === 1;

// ---------- quiet hours hold a push; the end of them sends it ----------
$h = (int) date('G');
alerts_settings_save(['quiet' => ['enabled' => true, 'from' => $h, 'to' => ($h + 1) % 24]]);
$s = alerts_settings();
$out['quietNow'] = alerts_is_quiet($s);
$held = alerts_emit($u1, 'ad_match', 'held:1', 'نگه‌داشته', 'در ساعت آرام', '#/', $s);
$out['heldState'] = $held['push_state'];
$out['heldNotSent'] = (int) $pdo->query("SELECT COUNT(*) FROM radyab_alerts WHERE dedupe = 'held:1' AND status = 'new'")->fetchColumn() === 1; // the bell has it at once
@unlink("$sinkDir/last.json");
$out['heldNoPushYet'] = !is_file("$sinkDir/last.json");
alerts_settings_save(['quiet' => ['enabled' => true, 'from' => ($h + 5) % 24, 'to' => ($h + 6) % 24]]);
$s = alerts_settings();
$out['released'] = alerts_release_held($s);
$out['heldAfter'] = $pdo->query("SELECT push_state FROM radyab_alerts WHERE dedupe = 'held:1'")->fetchColumn();
$out['pushedAfterQuiet'] = is_file("$sinkDir/last.json");

// ---------- the daily cap ----------
alerts_settings_save(['quiet' => ['enabled' => false], 'pushCap' => 2]);
$s = alerts_settings();
$have = alerts_push_count_today('u1');
$states = [];
for ($i = 0; $i < 4; $i++) { $r = alerts_emit($u1, 'ad_match', "cap:$i", 'سقف', 'x', '#/', $s); $states[] = $r['push_state']; }
$out['capStates'] = $states;
$out['capBefore'] = $have;

// ---------- a message that cannot be delivered waits in the queue and is dropped after 12 hours ----------
$pdo->exec("DELETE FROM radyab_push_subs");
$addSub('sub-down', 'down');                              // the sink answers 503 here
$r3 = push_send_user('u1', $msg);
$out['queued'] = !empty($r3[0]['queued']);
$out['queueRows'] = (int) $pdo->query('SELECT COUNT(*) FROM radyab_push_queue')->fetchColumn();
$pdo->exec('UPDATE radyab_push_queue SET next_at = 0');
push_queue_flush([], 5);
$out['stillQueued'] = (int) $pdo->query('SELECT COUNT(*) FROM radyab_push_queue')->fetchColumn();
$pdo->prepare('UPDATE radyab_push_queue SET created = ?')->execute([now_ms() - 13 * 3600000]);
push_queue_flush([], 5);
$out['droppedAfter12h'] = (int) $pdo->query('SELECT COUNT(*) FROM radyab_push_queue')->fetchColumn();
// a queued message goes out once the route is back
$addSub('sub-back', 'ok');
$pdo->exec("DELETE FROM radyab_push_subs WHERE id = 'sub-down'");
$pdo->prepare('INSERT INTO radyab_push_queue (id, user_id, sub_id, msg, created, tries, next_at) VALUES (?, ?, ?, ?, ?, 0, 0)')->execute(['q1', 'u1', 'sub-back', jenc($msg), now_ms()]);
@unlink("$sinkDir/last.json");
[$qs, $ql] = push_queue_flush([], 5);
$out['queueSent'] = [$qs, $ql, is_file("$sinkDir/last.json")];

// ---------- the relay is empty by default and only an https address is kept ----------
$out['relayDefault'] = alerts_settings()['relay']['url'];
alerts_settings_save(['relay' => ['url' => 'http://insecure.example/x']]);
$out['relayHttpRejected'] = alerts_settings()['relay']['url'];

echo json_encode($out, JSON_UNESCAPED_UNICODE);
