<?php
/*
 * PHP side of tests/vardast.test.js: replays signed events (made by the test, with Node's own HMAC) through
 * vardast_handle() and prints what the test asserts. Made-up phones and names only.
 *   php vardast-check.php <site folder> <scenario.json>
 */
define('RADYAB', true);
[, $site, $scn] = $argv;
require $site . '/lib/boot.php';
radyab_config();
foreach (['crm', 'notify', 'store', 'leads', 'leadpay', 'jalali', 'leadvisit', 'finance', 'sellmatch', 'contacts', 'push', 'alerts', 'vardast'] as $f) require $site . "/lib/$f.php";
$pdo = db();
radyab_schema($pdo, RADYAB_DB_DRIVER);
kv_set('auth', ['user' => 'boss', 'hash' => password_hash('x-test-pass-1', PASSWORD_DEFAULT)]);
perm_tables();
$S = json_decode(file_get_contents($scn), true);
$out = ['codes' => [], 'bodies' => []];
$out['beforeSecret'] = vardast_handle('{}', [], $S['now'])[0];   // no secret yet: the door is not there
kv_set('vardast_secret', $S['secret']);
foreach ($S['cases'] as $c) {
    [$code, $b] = vardast_handle($c['raw'], $c['headers'], $S['now']);
    $out['codes'][] = $code;
    $out['bodies'][] = $b;
}
$out['bigBody'] = vardast_handle(str_repeat('a', 262145), [], $S['now'])[0];
$leads = leads_all();
$out['leadCount'] = count($leads);
$byPhone = [];
foreach ($leads as $l) $byPhone[$l['phone']] = $l;
$pick = function (string $p) use ($byPhone) {
    $l = $byPhone[$p] ?? null;
    return $l ? ['source' => $l['source'], 'name' => $l['name'], 'instagram' => $l['instagram'], 'assignedTo' => $l['assignedTo'], 'notes' => array_column($l['notes'], 'text')] : null;
};
$out['lead1'] = $pick('09121110001');
$out['lead2'] = $pick('09121110002');
$out['lead3'] = $pick('09121110003');
$out['alerts'] = (int) $pdo->query("SELECT COUNT(*) FROM radyab_alerts WHERE kind = 'new_lead'")->fetchColumn();
$log = $pdo->query("SELECT target, detail FROM radyab_log WHERE action = 'vardast' ORDER BY id")->fetchAll(PDO::FETCH_ASSOC);
$out['log'] = $log;
$out['public'] = vardast_public();
// purge: an event id older than 30 days goes, a fresh one stays
$pdo->prepare('INSERT INTO radyab_vardast_events (id, at, result) VALUES (?, ?, ?)')->execute(['evt_old', now_ms() - 31 * 86400000, 'x']);
$out['purged'] = vardast_purge(true);
$out['eventsLeft'] = (int) $pdo->query('SELECT COUNT(*) FROM radyab_vardast_events')->fetchColumn();
// instant alert: a counting sender, then a throwing one; the answer is 200 either way
$calls = [];
$GLOBALS['vardast_alert_sender'] = function ($u, $k, $d, $t, $b, $url) use (&$calls) { $calls[] = [$k, $t, $b, $url]; return null; };
$out['extra'] = [];
foreach ($S['extra'] as $i => $c) {
    if ($i === 2) $GLOBALS['vardast_alert_sender'] = function () { throw new RuntimeException('sender down'); };
    $before = count($calls);
    [$code] = vardast_handle($c['raw'], $c['headers'], $S['now']);
    $out['extra'][] = ['code' => $code, 'calls' => count($calls) - $before];
}
$out['callInfo'] = $calls[0] ?? null;
$out['leadsAfter'] = count(leads_all());
echo json_encode($out, JSON_UNESCAPED_UNICODE);
