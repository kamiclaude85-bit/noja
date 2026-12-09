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
$out['challenge'] = vardast_handle('{"id":"evt_v","type":"webhook.verification","data":{"challenge":"abc123XYZ"}}', [], $S['now']);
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
// ---------- drops: no event id · bad JSON · a failure that must be retried ----------
$cnt = function (string $key) { return lead_by_phone($key) !== null; };
[$c0] = vardast_handle($S['drop'][0]['raw'], $S['drop'][0]['headers'], $S['now']);
$out['drop'] = ['noId' => [$c0, $cnt('09121110006')]];
[$c1] = vardast_handle($S['drop'][1]['raw'], $S['drop'][1]['headers'], $S['now']);
$badLog = (int) $pdo->query("SELECT COUNT(*) FROM radyab_log WHERE action = 'vardast' AND detail LIKE '%JSON%'")->fetchColumn();
$out['drop']['badJson'] = [$c1, $badLog > 0];
$pdo->exec("CREATE TRIGGER vd_block BEFORE INSERT ON radyab_leads BEGIN SELECT RAISE(ABORT, 'disk full 09121110007'); END");
[$c2] = vardast_handle($S['drop'][2]['raw'], $S['drop'][2]['headers'], $S['now']);
$out['drop']['failed'] = [$c2, (int) $pdo->query("SELECT COUNT(*) FROM radyab_vardast_events WHERE id = 'evt_f1'")->fetchColumn() > 0];
$pdo->exec('DROP TRIGGER vd_block');
[$c3] = vardast_handle($S['drop'][2]['raw'], $S['drop'][2]['headers'], $S['now']);
$out['drop']['retry'] = [$c3, $cnt('09121110007')];
$nop = ['type' => 'lead.created', 'id' => 'evt_np', 'data' => ['full_name' => 'x', 'contact' => 'y']];
$rawNp = json_encode($nop);
$tsNp = (string) $S['now'];
vardast_handle($rawNp, ['x-vardast-timestamp' => $tsNp, 'x-vardast-signature' => 'v1=' . hash_hmac('sha256', $tsNp . '.' . $rawNp, $S['secret'])], $S['now']);
$out['drop']['noPhone'] = (string) $pdo->query("SELECT detail FROM radyab_log WHERE action = 'vardast' AND detail LIKE '%فیلدها%' ORDER BY id DESC LIMIT 1")->fetchColumn();
$out['drop']['logHasPhone'] = strpos(json_encode($pdo->query("SELECT detail FROM radyab_log WHERE action = 'vardast'")->fetchAll(PDO::FETCH_COLUMN), JSON_UNESCAPED_UNICODE), '09121110007') !== false;
echo json_encode($out, JSON_UNESCAPED_UNICODE);
