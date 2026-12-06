<?php
/*
 * PHP side of tests/memory.test.js: a made-up ≥40 MB dataset (thousands of ads + searches that list
 * their tokens in the OLD single blob), then the migration, a streamed backup, a paged export and the
 * bot-sync write, all measured by memory_get_peak_usage().
 *   php memory-check.php <site folder> setup      builds the data with plain SQL (little memory)
 *   php memory-check.php <site folder> run        prints one JSON object
 * Nothing real is read; the site folder is a temp copy of host/lib with a sqlite config.
 */
define('RADYAB', true);
[, $site, $phase] = $argv;
require $site . '/lib/boot.php';
radyab_config();
foreach (['crm', 'notify', 'store', 'leads', 'leadpay', 'jalali', 'leadvisit', 'finance', 'sellmatch', 'contacts'] as $f) require $site . "/lib/$f.php";
$pdo = db();
radyab_schema($pdo, RADYAB_DB_DRIVER);
const N_ADS = 5600;

if ($phase === 'setup') {
    mt_srand(7);
    $tokens = [];
    $pdo->beginTransaction();
    $ins = $pdo->prepare('INSERT INTO radyab_ads (token, rec, seq, crm_seq) VALUES (?, ?, ?, ?)');
    for ($i = 0; $i < N_ADS; $i++) {
        $t = 'T' . str_pad((string) $i, 7, '0', STR_PAD_LEFT);
        $tokens[] = $t;
        $desc = '';
        for ($k = 0; $k < 220; $k++) $desc .= md5($t . $k);   // ~7 KB of text, different per ad
        $rec = ['post' => ['token' => $t, 'title' => "آگهی $i", 'price' => 500000000 + $i * 1000, 'description' => $desc, 'images' => ['https://x.test/' . $t . '.jpg']],
            'firstSeenAt' => 1700000000000 + $i, 'lastReadAt' => 1700000000000 + $i * 2, 'priceHistory' => []];
        $withCrm = $i % 50 === 0;
        if ($withCrm) $rec['crm'] = ['stage' => 'call', 'phone' => '0912' . str_pad((string) $i, 7, '0', STR_PAD_LEFT)];
        $ins->execute([$t, jenc($rec), $i + 1, $withCrm ? $i + 1 : 0]);
    }
    $pdo->commit();
    $searches = [];
    for ($s = 0; $s < 20; $s++) {
        $tok = [];
        for ($k = 0; $k < 3000; $k++) $tok[] = $tokens[mt_rand(0, N_ADS - 1)];
        $searches["s$s"] = ['criteria' => ['q' => "جستجو $s"], 'createdAt' => 1700000000000 + $s, 'lastRunAt' => 1700000100000, 'tokens' => array_values(array_unique($tok))];
    }
    $searches['__caps'] = ['tokens' => [], 'createdAt' => 1, 'criteria' => ['hidden' => true, 'caps' => ['divar' => 100]]];
    kv_set('searches', $searches);
    kv_set('seq', N_ADS + 5);
    @mkdir($site . '/data/backups', 0777, true);
    echo json_encode(['dbBytes' => filesize(RADYAB_DB_SQLITE), 'blobBytes' => strlen(jenc($searches))]);
    exit;
}

$out = [];
$mb = function () { return round(memory_get_peak_usage() / 1048576, 1); };
$oldSearches = kv_get('searches');
$oldRaw = $pdo->query("SELECT v FROM radyab_kv WHERE k = 'searches'")->fetchColumn();
$o3 = array_values(array_unique($oldSearches['s3']['tokens'])); sort($o3);
$out['oldBlobBytes'] = strlen($oldRaw);
$out['adsBefore'] = (int) $pdo->query('SELECT COUNT(*) FROM radyab_ads')->fetchColumn();
$crmRows = (int) $pdo->query("SELECT COUNT(*) FROM radyab_ads WHERE rec LIKE '%\"crm\":{%'")->fetchColumn();
$out['crmRows'] = $crmRows;

// 1. the migration
$m = searches_migrate();
$out['migPeak'] = $mb();
$out['migrated'] = $m;
$out['legacyKept'] = $pdo->query("SELECT v FROM radyab_kv WHERE k = 'searches_legacy'")->fetchColumn() === $oldRaw;
$out['blobNoTokens'] = !array_filter(kv_get('searches'), function ($s) { return array_key_exists('tokens', $s); });
$out['blobBytes'] = (int) $pdo->query("SELECT LENGTH(v) FROM radyab_kv WHERE k = 'searches'")->fetchColumn();
$ok = true;
foreach ($oldSearches as $k => $s) { $a = array_values(array_unique($s['tokens'])); sort($a); if (st_tokens($k) !== $a) $ok = false; }
$out['tokensEqual'] = $ok;
$again = searches_migrate();
$out['idempotent'] = $again === ['searches' => 0, 'tokens' => 0];
$out['adsAfter'] = (int) $pdo->query('SELECT COUNT(*) FROM radyab_ads')->fetchColumn();

// 2. the streamed backup: valid gzip JSON, every ad, the searches with their tokens
$name = backup_now(true);
$out['backupPeak'] = $mb();
$out['backupNotRetried'] = backup_now(false) === null;

// 3. the paged export (what the panel and /bot/ads read), the answer unchanged in shape
$ex = export_ads('all', 0, true, 400);
$out['exportPeak'] = $mb();
$out['exportAds'] = count($ex['ads']);
$out['exportNext'] = $ex['next'];
$out['exportKeys'] = array_keys($ex['ads'][0]);
$first = $ex['ads'][0]['token'];
$mine = [];
foreach ($oldSearches as $k => $s) if (in_array($first, $s['tokens'], true)) $mine[] = $k;
$got = $ex['ads'][0]['searches']; sort($got); sort($mine);
$out['adSearchesEqual'] = $got === $mine;
$sl = array_column($ex['searches'], 'count', 'key');
$out['countEqual'] = $sl['s3'] === count($o3);
$more = export_ads('all', 0, true, 400, $ex['next']);
$out['pageTwoStarts'] = $more['ads'][0]['token'] > $ex['next'];

// 4. a bot sync that carries the searches: only the changed one is rewritten, a removed one loses its rows
$new = $oldSearches;
$new['s0']['tokens'] = array_slice($new['s0']['tokens'], 0, 10);
unset($new['s1']);
bot_sync(['searches' => $new, 'state' => []]);
$out['syncPeak'] = $mb();
$out['s0After'] = count(st_tokens('s0'));
$out['s1After'] = count(st_tokens('s1'));
$out['s2Same'] = count(st_tokens('s2')) === count(array_unique($oldSearches['s2']['tokens']));
$out['adsAfterSync'] = (int) $pdo->query('SELECT COUNT(*) FROM radyab_ads')->fetchColumn();
$out['peakMb'] = $mb();
// (decoding the whole backup here is the test's own check, after every peak above was taken)
ini_set('memory_limit', '1G');
$bk = json_decode(gzdecode(file_get_contents(backup_path($name))), true);
$out['backupAds'] = count($bk['db']['ads']);
$out['backupRestorable'] = ($bk['kind'] ?? '') === 'backup' && isset($bk['db']['searches']['s3']['tokens']);
$bt = $bk['db']['searches']['s3']['tokens']; sort($bt);
$out['backupTokensEqual'] = $bt === $o3;
unset($bk);
echo json_encode($out);
