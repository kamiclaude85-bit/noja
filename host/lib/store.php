<?php
/*
 * Storage on the host: ads with their follow-up, saved searches, bot runs, the queue of
 * searches/commands for the bot, the bot's heartbeat, and daily backups.
 *
 * Who owns what: the PC bot owns what it reads on Divar (post, removed, price history…).
 * Follow-up (crm) can be changed on both sides; the newer change wins (crm.updatedAt).
 */
declare(strict_types=1);

if (!defined('RADYAB')) { http_response_code(403); exit('Forbidden'); }

const BOT_FIELDS = ['post', 'removed', 'firstSeenAt', 'lastReadAt', 'lastSeenAt', 'priceHistory'];

function load_ad(string $token): ?array {
    $st = db()->prepare('SELECT rec FROM radyab_ads WHERE token = ?');
    $st->execute([$token]);
    $v = $st->fetchColumn();
    return $v === false ? null : jdec($v);
}

function save_ad(string $token, array $rec, int $seq, bool $crmChanged): void {
    if ($crmChanged) {
        db()->prepare('REPLACE INTO radyab_ads (token, rec, seq, crm_seq) VALUES (?, ?, ?, ?)')->execute([$token, jenc($rec), $seq, $seq]);
        return;
    }
    $st = db()->prepare('UPDATE radyab_ads SET rec = ?, seq = ? WHERE token = ?');
    $st->execute([jenc($rec), $seq, $token]);
    if ($st->rowCount() === 0) db()->prepare('INSERT INTO radyab_ads (token, rec, seq, crm_seq) VALUES (?, ?, ?, 0)')->execute([$token, jenc($rec), $seq]);
}

/**
 * Two people (or a person and the bot) may write the same ad at once. The record is saved only if
 * nobody saved it since it was read (its seq is the guard); otherwise it is read again and the same
 * patch applied on the fresh record, so a note and a stage change made together both stay.
 */
function apply_crm(string $token, array $body): array {
    for ($try = 0; $try < 6; $try++) {
        $st = db()->prepare('SELECT rec, seq FROM radyab_ads WHERE token = ?');
        $st->execute([$token]);
        $row = $st->fetch(PDO::FETCH_ASSOC);
        $rec = $row ? jdec($row['rec']) : null;
        if (!$rec || empty($rec['post'])) throw new CrmError('آگهی پیدا نشد');
        $was = [$rec['crm']['nextCallAt'] ?? null, $rec['crm']['visitAt'] ?? null];
        crm_apply($rec, $body);
        // who set the time of the next call or visit: they get its reminder (notify.php ad_expert_id)
        if ($was !== [$rec['crm']['nextCallAt'] ?? null, $rec['crm']['visitAt'] ?? null] && function_exists('perm_actor')) $rec['crm']['byId'] = (string) (perm_actor()['id'] ?? '');
        $seq = next_seq();
        $up = db()->prepare('UPDATE radyab_ads SET rec = ?, seq = ?, crm_seq = ? WHERE token = ? AND seq = ?');
        $up->execute([jenc($rec), $seq, $seq, $token, (int) $row['seq']]);
        if ($up->rowCount() === 1) return $rec['crm'];
        usleep(random_int(5, 40) * 1000); // someone saved in between: read again
    }
    throw new CrmError('این آگهی همزمان توسط کس دیگری تغییر کرد؛ دوباره امتحان کنید.');
}

/** Everything the panel needs, in the same shape as the PC (src/store.js exportAds). */
/**
 * A lighter post for the panel's lists: the cover and two more photos (with the real count in imagesN)
 * and only the site's price verdict from the fields. `thin` says the rest comes with GET /ads/{token}.
 */
function thin_post(array $p): array {
    $imgs = is_array($p['images'] ?? null) ? $p['images'] : [];
    $f = is_array($p['fields'] ?? null) ? $p['fields'] : [];
    $keep = isset($f['ارزیابی قیمت']) ? ['ارزیابی قیمت' => $f['ارزیابی قیمت']] : [];
    if (count($imgs) <= 3 && count($f) <= count($keep)) return $p;
    $p['imagesN'] = count($imgs);
    $p['images'] = array_slice($imgs, 0, 3);
    $p['fields'] = $keep;
    $p['thin'] = true;
    return $p;
}

/** The life numbers of the panel («تنظیمات ← ربات»), cleaned like deals.js cleanLife. */
function life_cfg(array $searches): array {
    $l = $searches['__life']['criteria']['life'] ?? [];
    $a = (int) round((float) ($l['activeDays'] ?? 0));
    $a = ($a >= 1 && $a <= 30) ? $a : 3;
    $o = (int) round((float) ($l['oldDays'] ?? 0));
    $o = ($o > $a && $o <= 120) ? $o : max(7, $a + 1);
    return ['activeDays' => $a, 'oldDays' => $o];
}

/**
 * Same answer as deals.js lifeOf for «archived» (removed, listed over 10 days ago, or not seen for oldDays),
 * except that an ad followed up (or bought / rejected) is never archived: it always shows in the lists.
 */
function ad_is_archived(array $rec, int $now, array $life): bool {
    $stage = $rec['crm']['stage'] ?? null;
    if ($stage !== null && (in_array($stage, CRM_ACTIVE_STAGES, true) || in_array($stage, ['rejected', 'bought'], true))) return false;
    if (!empty($rec['removed'])) return true;
    $day = 86400000;
    $pub = (int) ($rec['post']['publishedAt'] ?? 0);
    if ($pub > 0 && ($now - $pub) / $day > 10) return true;
    $seen = (int) ($rec['lastSeenAt'] ?? ($rec['lastReadAt'] ?? ($rec['firstSeenAt'] ?? $pub)));
    if ($seen <= 0) return true;
    return ($now - $seen) / $day > $life['oldDays'];
}

/**
 * scope 'all' (everything), 'live' (not archived: what the panel needs first) or 'old' (the archived ones).
 * since > 0: only the ads written after that version (a delta; the panel merges them, whatever their scope).
 */
function export_ads(string $scope = 'all', int $since = 0, bool $thin = false, int $limit = 0, string $after = ''): array {
    searches_ready();
    $searches = kv_get('searches', []) ?: [];
    $counts = [];
    // the counts and the searches list go with the first page only (a later page is just ads)
    if ($after === '') foreach (db()->query('SELECT skey, COUNT(*) AS c FROM radyab_search_tokens GROUP BY skey')->fetchAll() as $r) $counts[$r['skey']] = (int) $r['c'];
    $ads = [];
    $ver = (int) kv_get('seq', 0);
    $life = life_cfg($searches);
    $now = now_ms();
    $skeys = [];
    foreach ($searches as $key => $s) $skeys[st_key((string) $key)] = (string) $key;
    $next = null;
    // the ads are read a page at a time (never the whole table in memory at once)
    $cur = $after;
    $full = false;
    while (!$full) {
        $sql = 'SELECT token, rec FROM radyab_ads WHERE token > ?' . ($since > 0 ? ' AND seq > ? AND seq <= ?' : '') . ' ORDER BY token LIMIT 300';
        $q = db()->prepare($sql);
        $q->execute($since > 0 ? [$cur, $since, $ver] : [$cur]);
        $rows = $q->fetchAll();
        if (!$rows) break;
        $bySearch = [];
        $in = implode(',', array_fill(0, count($rows), '?'));
        $tq = db()->prepare("SELECT token, skey FROM radyab_search_tokens WHERE token IN ($in)");
        $tq->execute(array_column($rows, 'token'));
        foreach ($tq->fetchAll() as $r) if (isset($skeys[$r['skey']])) $bySearch[$r['token']][] = $skeys[$r['skey']];
        foreach ($rows as $row) {
            $cur = $row['token'];
            $rec = jdec($row['rec']);
            if (empty($rec['post'])) continue;
            if ($since <= 0 && $scope !== 'all' && ad_is_archived($rec, $now, $life) !== ($scope === 'old')) continue;
            $t = $row['token'];
            $ads[] = [
                'token' => $t, 'post' => $thin ? thin_post($rec['post']) : $rec['post'], 'crm' => $rec['crm'] ?? null, 'removed' => $rec['removed'] ?? null,
                'firstSeenAt' => $rec['firstSeenAt'] ?? null, 'lastReadAt' => $rec['lastReadAt'] ?? null,
                // when the bot last saw it on its site; ads from before it was kept: when last read
                'lastSeenAt' => $rec['lastSeenAt'] ?? ($rec['lastReadAt'] ?? ($rec['firstSeenAt'] ?? null)),
                'priceHistory' => $rec['priceHistory'] ?? [], 'searches' => $bySearch[$t] ?? [],
            ];
            if ($limit > 0 && count($ads) >= $limit) { $next = $cur; $full = true; break; }
        }
        if (count($rows) < 300) break;
    }
    $list = [];
    foreach ($after === '' ? $searches : [] as $key => $s) {
        $list[] = ['key' => (string) $key, 'criteria' => $s['criteria'] ?? null, 'lastRunAt' => $s['lastRunAt'] ?? null,
            'createdAt' => $s['createdAt'] ?? null, 'count' => $counts[st_key((string) $key)] ?? 0, 'auto' => $s['auto'] ?? null, 'fill' => $s['fill'] ?? null];
    }
    $out = ['version' => $ver, 'ads' => $ads, 'searches' => $list, 'scope' => $scope, 'delta' => $since > 0];
    if ($limit > 0) $out['next'] = $next;
    return $out;
}

// ---------- the saved searches: the blob holds the searches, their ad tokens live one row each ----------
// (a search lists every ad it found: thousands of tokens in one JSON value made every request
// decode and encode megabytes.) The bot still sends and receives the same shape.

function st_key(string $k): string { return strlen($k) > 100 ? md5($k) : $k; }

function st_table(): void {
    $pdo = db();
    $pdo->exec('CREATE TABLE IF NOT EXISTS radyab_search_tokens (skey VARCHAR(100) NOT NULL, token VARCHAR(32) NOT NULL, PRIMARY KEY (skey, token))' . (RADYAB_DB_DRIVER === 'sqlite' ? '' : ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4'));
    try { $pdo->exec('CREATE INDEX radyab_st_token ON radyab_search_tokens (token)'); } catch (Throwable $e) { /* already there */ }
}

/** Replace one search's token rows; returns how many were stored. */
function st_replace(string $key, array $tokens): int {
    $pdo = db();
    $k = st_key($key);
    $pdo->prepare('DELETE FROM radyab_search_tokens WHERE skey = ?')->execute([$k]);
    $seen = [];
    foreach ($tokens as $t) if (is_string($t) && preg_match('/^[A-Za-z0-9_-]{1,32}$/', $t)) $seen[$t] = true;
    foreach (array_chunk(array_keys($seen), 300) as $chunk) {
        $args = [];
        foreach ($chunk as $t) { $args[] = $k; $args[] = (string) $t; }
        $pdo->prepare('INSERT INTO radyab_search_tokens (skey, token) VALUES ' . implode(',', array_fill(0, count($chunk), '(?, ?)')))->execute($args);
    }
    return count($seen);
}

function st_tokens(string $key): array {
    $q = db()->prepare('SELECT token FROM radyab_search_tokens WHERE skey = ? ORDER BY token');
    $q->execute([st_key($key)]);
    return $q->fetchAll(PDO::FETCH_COLUMN);
}

function st_clean(array $tokens): array {
    $out = [];
    foreach ($tokens as $t) if (is_string($t) && preg_match('/^[A-Za-z0-9_-]{1,32}$/', $t)) $out[$t] = true;
    $out = array_map('strval', array_keys($out));
    sort($out, SORT_STRING);
    return $out;
}

/**
 * Save the whole searches map. A search with a 'tokens' list gets its rows replaced (only when the
 * list changed); one without keeps its rows; one missing from the map loses them. The blob keeps no tokens.
 */
function searches_put(array $searches): void {
    searches_ready();
    $pdo = db();
    $hashes = kv_get('search_tok_hash', []) ?: [];
    $own = !$pdo->inTransaction();
    if ($own) $pdo->beginTransaction();
    try {
        $clean = [];
        $keep = [];
        foreach ($searches as $key => $s) {
            if (!is_array($s)) continue;
            $k = st_key((string) $key);
            if (array_key_exists('tokens', $s)) {
                $tok = st_clean(is_array($s['tokens']) ? $s['tokens'] : []);
                $h = md5(implode(',', $tok));
                if (($hashes[$k] ?? '') !== $h) { st_replace((string) $key, $tok); $hashes[$k] = $h; }
                unset($s['tokens']);
            }
            $keep[$k] = true;
            $clean[$key] = $s;
        }
        foreach ($hashes as $k => $h) if (!isset($keep[$k])) { $pdo->prepare('DELETE FROM radyab_search_tokens WHERE skey = ?')->execute([$k]); unset($hashes[$k]); }
        kv_set('search_tok_hash', $hashes);
        kv_set('searches', $clean);
        if ($own) $pdo->commit();
    } catch (Throwable $e) {
        if ($own && $pdo->inTransaction()) $pdo->rollBack();
        throw $e;
    }
}

/**
 * One-time, idempotent: the token lists of the old «searches» blob become rows. The old blob is
 * copied untouched to «searches_legacy» first and the blob is cut down only once every count matches.
 * Never touches an ad.
 */
function searches_migrate(): array {
    $pdo = db();
    st_table();
    $old = kv_get('searches', []) ?: [];
    $with = array_filter($old, function ($s) { return is_array($s) && array_key_exists('tokens', $s); });
    $moved = 0;
    if ($with) {
        $pdo->exec("DELETE FROM radyab_kv WHERE k = 'searches_legacy'");
        $pdo->exec("INSERT INTO radyab_kv (k, v) SELECT 'searches_legacy', v FROM radyab_kv WHERE k = 'searches'");
        $hashes = kv_get('search_tok_hash', []) ?: [];
        $own = !$pdo->inTransaction();
        if ($own) $pdo->beginTransaction();
        foreach ($with as $key => $s) {
            $tok = st_clean(is_array($s['tokens']) ? $s['tokens'] : []);
            st_replace((string) $key, $tok);
            $c = $pdo->prepare('SELECT COUNT(*) FROM radyab_search_tokens WHERE skey = ?');
            $c->execute([st_key((string) $key)]);
            if ((int) $c->fetchColumn() !== count($tok)) {
                if ($own) $pdo->rollBack();
                throw new RuntimeException('searches migration: count mismatch for ' . $key);
            }
            $hashes[st_key((string) $key)] = md5(implode(',', $tok));
            $moved += count($tok);
        }
        kv_set('search_tok_hash', $hashes);
        foreach ($old as $key => $s) if (is_array($s)) unset($old[$key]['tokens']);
        kv_set('searches', $old);
        if ($own) $pdo->commit();
    }
    kv_set('searches_tok_v', 1);
    return ['searches' => count($with), 'tokens' => $moved];
}

function searches_ready(): void {
    static $done = false;
    if ($done) return;
    if ((int) kv_get('searches_tok_v', 0) !== 1) searches_migrate();
    $done = true;
}

/**
 * «حذف جستجو» in the online panel: only the search goes, at once. No ad is deleted (they stay
 * for the price analysis, like the PC). The bot does the same on the PC and, with $withRuns,
 * also clears that search's run history (runs are matched by the search key there).
 */
function delete_search(string $key): array {
    $searches = kv_get('searches', []) ?: [];
    unset($searches[$key]);
    searches_put($searches);
    next_seq();
    return [];
}

/** A saved search of yours (not a hidden entry: the daily check's switch, the caps, Bama's prices). */
function is_user_search($key, $s): bool {
    return strpos((string) $key, '__') !== 0 && empty($s['criteria']['hidden']);
}

/**
 * «حذف همهٔ جستجوها» in the online panel: every saved search goes here at once, and so do the
 * searches waiting in line here; ads and follow-up stay. A backup is written first. The time is
 * kept (wiped_at): a search made before it that the bot still sends is not taken back. The bot
 * gets a 'wipe' command and does the same on the PC (stopping a running search first).
 */
function delete_all_searches(bool $withRuns, string $by): array {
    $backup = backup_now(true, 'wipe');
    $at = now_ms();
    $searches = kv_get('searches', []) ?: [];
    $removed = 0;
    foreach ($searches as $k => $s) if (is_user_search($k, $s)) { unset($searches[$k]); $removed++; }
    searches_put($searches);
    kv_set('wiped_at', max((int) kv_get('wiped_at', 0), $at));
    $q = db()->prepare("DELETE FROM radyab_queue WHERE kind = 'scan' AND taken = 0");
    $q->execute();
    $runs = $withRuns ? (int) db()->exec('DELETE FROM radyab_runs') : 0;
    queue_add('wipe', ['at' => $at, 'withRuns' => $withRuns, 'by' => $by]);
    $log = kv_get('wipe_log', []) ?: [];
    $log[] = ['at' => $at, 'by' => $by, 'from' => 'online', 'removed' => $removed, 'removedRuns' => $runs, 'backup' => $backup];
    kv_set('wipe_log', array_slice($log, -20));
    next_seq();
    return ['removed' => $removed, 'removedRuns' => $runs, 'droppedQueue' => $q->rowCount(), 'backup' => $backup, 'at' => $at];
}

// ---------- market names («سراتو YD») saved by users; deleting only marks ----------
function market_names(): array {
    return array_values(array_filter(kv_get('market_names', []) ?: [], function ($x) { return empty($x['deleted']); }));
}

function market_name_save(array $b): ?array {
    $text = function ($v) { return mb_substr(trim((string) preg_replace('/\s+/u', ' ', (string) (is_scalar($v) ? $v : ''))), 0, 60); };
    $name = $text($b['name'] ?? '');
    $models = array_slice(array_values(array_filter(array_map($text, (array) ($b['models'] ?? [])), 'strlen')), 0, 3);
    $min = (int) ($b['yearMin'] ?? 0);
    $max = (int) ($b['yearMax'] ?? 0);
    $year = function (int $y) { return ($y >= 1300 && $y <= 1500) || ($y >= 1950 && $y <= 2100); };
    if (mb_strlen($name) < 2 || !$models || !$year($min) || !$year($max) || $min > $max || ($min > 1700) !== ($max > 1700)) return null;
    $item = ['id' => 'M' . bin2hex(random_bytes(6)), 'name' => $name, 'models' => $models, 'yearMin' => $min, 'yearMax' => $max, 'at' => now_ms()];
    $all = kv_get('market_names', []) ?: [];
    if (count($all) >= 500) return null;
    $all[] = $item;
    kv_set('market_names', $all);
    return $item;
}

function market_name_delete(string $id): void {
    $all = kv_get('market_names', []) ?: [];
    foreach ($all as &$x) if ($x['id'] === $id) $x['deleted'] = now_ms();
    unset($x);
    kv_set('market_names', $all);
}

// ---------- bot runs ----------
function save_run(array $run): void {
    if (empty($run['id']) || !preg_match('/^[A-Za-z0-9_-]{1,64}$/', (string) $run['id'])) return;
    $summary = [
        'id' => $run['id'], 'createdAt' => $run['createdAt'] ?? 0, 'status' => $run['status'] ?? '', 'criteria' => $run['criteria'] ?? null,
        'found' => count($run['items'] ?? []), 'read' => count($run['posts'] ?? []),
        'newCount' => isset($run['stats']['newAds']) ? $run['stats']['newAds'] : null,
    ];
    db()->prepare('REPLACE INTO radyab_runs (id, data, summary, created) VALUES (?, ?, ?, ?)')
        ->execute([$run['id'], jenc($run), jenc($summary), (int) ($run['createdAt'] ?? 0)]);
}

function list_runs(): array {
    $rows = db()->query('SELECT id, summary FROM radyab_runs ORDER BY created DESC')->fetchAll();
    $out = [];
    foreach ($rows as $i => $r) {
        if ($i >= RUNS_KEEP) { db()->prepare('DELETE FROM radyab_runs WHERE id = ?')->execute([$r['id']]); continue; }
        $out[] = jdec($r['summary']);
    }
    return $out;
}

function load_run(string $id): ?array {
    $st = db()->prepare('SELECT data FROM radyab_runs WHERE id = ?');
    $st->execute([$id]);
    $v = $st->fetchColumn();
    return $v === false ? null : jdec($v);
}

/** A saved run shows each ad as it is remembered now, keeping that run's own order/«جدید»/price change. */
function public_run(array $run): array {
    $posts = array_values((array) ($run['posts'] ?? []));
    $tokens = array_values(array_filter(array_map(function ($p) { return $p['token'] ?? null; }, $posts)));
    $latest = [];
    if ($tokens) {
        $st = db()->prepare('SELECT token, rec FROM radyab_ads WHERE token IN (' . implode(',', array_fill(0, count($tokens), '?')) . ')');
        $st->execute($tokens);
        foreach ($st->fetchAll() as $r) { $rec = jdec($r['rec']); if (!empty($rec['post'])) $latest[$r['token']] = $rec['post']; }
    }
    $out = [];
    foreach ($posts as $p) {
        $t = $p['token'] ?? null;
        if ($t && isset($latest[$t])) {
            $keep = [];
            foreach (['order', 'isNew', 'priceChange', 'removed', 'firstSeenAt'] as $k) $keep[$k] = $p[$k] ?? null;
            $p = array_merge($latest[$t], $keep);
        }
        $out[] = $p;
    }
    $f = function ($k, $d = null) use ($run) { return $run[$k] ?? $d; };
    return [
        'id' => $run['id'], 'createdAt' => $f('createdAt'), 'finishedAt' => $f('finishedAt'), 'criteria' => $f('criteria'),
        'status' => $f('status'), 'message' => $f('message'), 'activity' => $f('activity', ''), 'waitUntil' => $f('waitUntil'),
        'stats' => $f('stats'), 'toVisit' => $f('toVisit'), 'collectStop' => $f('collectStop'), 'sourceUrl' => $f('sourceUrl'),
        'items' => $f('items', []), 'posts' => $out, 'errors' => $f('errors', new stdClass()),
    ];
}

// ---------- queue for the bot ----------
/**
 * The order the bot gets its line in: what a person asked for now goes before the automatic searches
 * («تکمیل آمار», auto). Only the places of the searches are exchanged among themselves; a command keeps its
 * place (a «move / remove» refers to a search that must already be there). The bot's protocol is unchanged.
 */
function queue_order(array $rows): array {
    $slots = []; $keyed = [];
    foreach ($rows as $i => $r) {
        if ($r['kind'] !== 'scan') continue;
        $b = jdec($r['body']);
        $slots[] = $i;
        $keyed[] = [(!empty($b['fill']) || !empty($b['auto'])) ? 1 : 0, count($keyed), $r];
    }
    usort($keyed, function ($a, $b) { return $a[0] <=> $b[0] ?: $a[1] <=> $b[1]; });
    foreach ($slots as $j => $i) $rows[$i] = $keyed[$j][2];
    return $rows;
}

/** A price floor or ceiling no car has (under 50 million toman): the message, else null. Same rule as priceError (parser.js). */
function car_price_error(array $c): ?string {
    parse_str((string) parse_url((string) ($c['searchUrl'] ?? ''), PHP_URL_QUERY), $q);
    $vals = array_merge([$c['priceMin'] ?? null, $c['priceMax'] ?? null, $c['budget']['min'] ?? null, $c['budget']['max'] ?? null], explode('-', (string) ($q['price'] ?? '')));
    foreach ($vals as $v) {
        if (is_numeric($v) && $v > 0 && $v < 50000000) return 'قیمت ' . number_format((float) $v) . ' تومان برای خودرو خیلی کم است (کمتر از ۵۰ میلیون). مبلغ را دوباره وارد کنید؛ مثلاً برای ۶ میلیارد بنویسید ۶.';
    }
    return null;
}

function queue_add(string $kind, array $body): string {
    $id = rand_id(4);
    db()->prepare('INSERT INTO radyab_queue (id, kind, body, created, taken) VALUES (?, ?, ?, ?, 0)')->execute([$id, $kind, jenc($body), now_ms()]);
    return $id;
}

function bot_status(): array {
    $bot = kv_get('bot', []) ?: [];
    $last = (int) ($bot['lastSeenAt'] ?? 0);
    return ['online' => $last && now_ms() - $last < BOT_ONLINE_SECONDS * 1000, 'lastSeenAt' => $last ?: null, 'state' => $bot['state'] ?? []];
}

function panel_state(): array {
    $b = bot_status();
    $st = $b['state'];
    $queue = [];
    foreach (queue_order(db()->query("SELECT id, kind, body, created FROM radyab_queue WHERE kind = 'scan' AND taken = 0 ORDER BY created")->fetchAll()) as $q) {
        $queue[] = ['id' => $q['id'], 'createdAt' => (int) $q['created'], 'criteria' => jdec($q['body']), 'sending' => true]; // the bot has not taken it yet
    }
    return [
        'mode' => 'host',
        'bot' => ['online' => $b['online'], 'lastSeenAt' => $b['lastSeenAt']],
        // first what the bot already holds (in its order), then what it has not picked up yet
        'queue' => array_merge($b['online'] && is_array($st['queue'] ?? null) ? $st['queue'] : [], $queue),
        'busy' => $b['online'] ? ($st['busy'] ?? null) : null,
        'busyAll' => $b['online'] && is_array($st['busyAll'] ?? null) ? $st['busyAll'] : [],
        'loggedIn' => $st['loggedIn'] ?? null,
        'today' => (int) ($st['today'] ?? 0),
        'todayBy' => is_array($st['todayBy'] ?? null) ? $st['todayBy'] : new stdClass(),
        'dailyLimit' => (int) ($st['dailyLimit'] ?? 5000),
        // the bot's version and remote updates (updater.js), and the newest package here
        'update' => is_array($st['update'] ?? null) ? $st['update'] : null,
        'release' => bot_release_info(),
        'runs' => list_runs(),
    ];
}

/**
 * The PC bot checks in (every ~20 s): it sends what changed on its side and gets back
 * follow-up changes made in the online panel, plus queued searches and run commands.
 */
function panel_seen(): void {
    if (now_ms() - (int) kv_get('panel_seen', 0) > 10000) kv_set('panel_seen', now_ms());
}

/** The bot's light check between two syncs: how much waits for it, and the running searches' progress. */
function bot_poll(array $in): array {
    $bot = kv_get('bot', []) ?: [];
    $bot['lastSeenAt'] = now_ms();
    foreach (['busy', 'busyAll'] as $k) if (array_key_exists($k, (array) ($in['state'] ?? []))) $bot['state'][$k] = $in['state'][$k];
    kv_set('bot', $bot);
    foreach (array_slice((array) ($in['runs'] ?? []), 0, 4) as $p) {
        if (!is_array($p)) continue;
        $run = load_run((string) ($p['id'] ?? ''));
        // not uploaded yet, or already over (the full sync said so): left alone
        if (!$run || in_array($run['status'] ?? '', ['done', 'stopped', 'error'], true)) continue;
        foreach (['status', 'message', 'activity', 'waitUntil', 'toVisit', 'stats'] as $k) if (array_key_exists($k, $p)) $run[$k] = $p[$k];
        save_run($run);
    }
    $work = (int) db()->query('SELECT COUNT(*) FROM radyab_queue WHERE taken = 0')->fetchColumn();
    return ['work' => $work, 'watching' => now_ms() - (int) kv_get('panel_seen', 0) < 120000];
}

function bot_sync(array $in): array {
    $pdo = db();
    $now = now_ms();
    kv_set('bot', ['lastSeenAt' => $now, 'state' => is_array($in['state'] ?? null) ? $in['state'] : []]);

    $accepted = 0;
    if (!empty($in['ads']) && is_array($in['ads'])) {
        $pdo->beginTransaction();
        $seq = next_seq();
        foreach ($in['ads'] as $a) {
            $t = (string) ($a['token'] ?? '');
            if (!preg_match('/^[A-Za-z0-9_-]{4,32}$/', $t)) continue;
            $rec = load_ad($t) ?? [];
            foreach (BOT_FIELDS as $k) {
                if (!array_key_exists($k, $a)) continue;
                if ($a[$k] === null) unset($rec[$k]); else $rec[$k] = $a[$k];
            }
            $crmChanged = false;
            if (!empty($a['crm']) && is_array($a['crm'])) {
                $mine = (int) ($rec['crm']['updatedAt'] ?? 0);
                $theirs = (int) ($a['crm']['updatedAt'] ?? 0);
                if (empty($rec['crm']) || $theirs > $mine) { $rec['crm'] = $a['crm']; $crmChanged = true; }
            }
            save_ad($t, $rec, $seq, $crmChanged);
            $accepted++;
        }
        $pdo->commit();
    }
    // Ads and runs the bot deleted («حذف جستجو»). The bot keeps sending them until it reads 'gone' in the reply.
    $goneDone = false;
    if (!empty($in['gone']) && is_array($in['gone'])) {
        $goneDone = true;
        $delAd = $pdo->prepare('DELETE FROM radyab_ads WHERE token = ?');
        foreach ((array) ($in['gone']['ads'] ?? []) as $t) if (is_string($t)) $delAd->execute([$t]);
        $delRun = $pdo->prepare('DELETE FROM radyab_runs WHERE id = ?');
        foreach ((array) ($in['gone']['runs'] ?? []) as $id) if (is_string($id)) $delRun->execute([$id]);
        next_seq();
    }
    // Ads the bot saw in a list without opening them: {token: time}. Only the time is kept, later never earlier.
    if (!empty($in['seen']) && is_array($in['seen'])) {
        $pdo->beginTransaction();
        $seq = next_seq();
        foreach ($in['seen'] as $t => $at) {
            $t = (string) $t;
            if (!preg_match('/^[A-Za-z0-9_-]{4,32}$/', $t) || !is_numeric($at)) continue;
            $rec = load_ad($t);
            if (!$rec || empty($rec['post']) || (int) ($rec['lastSeenAt'] ?? 0) >= (int) $at) continue;
            $rec['lastSeenAt'] = (int) $at;
            save_ad($t, $rec, $seq, false);
        }
        $pdo->commit();
    }
    // «حذف همهٔ جستجوها»: the later of the two marks counts. A newer one done on the PC also
    // empties the line here; while the bot has not done ours yet, it may still send the
    // searches made before it: those are not taken back (bots older than this send no mark: 0).
    $botWiped = (int) ($in['wipedAt'] ?? 0);
    $wiped = (int) kv_get('wiped_at', 0);
    if ($botWiped > $wiped) {
        kv_set('wiped_at', $botWiped);
        $pdo->prepare("DELETE FROM radyab_queue WHERE kind = 'scan' AND taken = 0 AND created <= ?")->execute([$botWiped]);
        $wiped = $botWiped;
    }
    if (isset($in['searches']) && is_array($in['searches'])) {
        $searches = $in['searches'];
        if ($botWiped < $wiped) {
            foreach ($searches as $k => $s) if (is_user_search($k, $s) && (int) ($s['createdAt'] ?? 0) <= $wiped) unset($searches[$k]);
        }
        searches_put($searches);
        next_seq();
    }
    foreach ((array) ($in['runs'] ?? []) as $run) if (is_array($run)) save_run($run);
    if (!empty($in['events']) && is_array($in['events'])) notify_bot_events($in['events']);

    // Follow-up changes since the bot's last check.
    $since = (int) ($in['since'] ?? 0);
    $crm = [];
    $st = $pdo->prepare('SELECT token, rec FROM radyab_ads WHERE crm_seq > ?');
    $st->execute([$since]);
    foreach ($st->fetchAll() as $r) { $rec = jdec($r['rec']); if (!empty($rec['crm'])) $crm[] = ['token' => $r['token'], 'crm' => $rec['crm']]; }

    // Hand over queued searches and commands (each one only once).
    $queue = [];
    $take = $pdo->prepare('UPDATE radyab_queue SET taken = ? WHERE id = ? AND taken = 0');
    foreach (queue_order($pdo->query('SELECT id, kind, body, created FROM radyab_queue WHERE taken = 0 ORDER BY created')->fetchAll()) as $q) {
        $take->execute([$now, $q['id']]);
        if (!$take->rowCount()) continue;
        $queue[] = ['id' => $q['id'], 'kind' => $q['kind'], 'body' => jdec($q['body']), 'createdAt' => (int) $q['created']];
    }
    $pdo->prepare('DELETE FROM radyab_queue WHERE taken > 0 AND taken < ?')->execute([$now - 7 * 24 * CRM_HOUR]);

    notify_tick();
    backup_now(false);
    return ['ok' => true, 'accepted' => $accepted, 'gone' => $goneDone, 'cursor' => (int) kv_get('seq', 0), 'crm' => $crm, 'queue' => $queue, 'wipedAt' => $wiped, 'marketNames' => market_names()];
}

// ---------- backups (one per day, kept 30 days; outside the web via .htaccess) ----------
function backup_dir(): string {
    $d = RADYAB_ROOT . '/data/backups';
    if (!is_dir($d)) @mkdir($d, 0750, true);
    radyab_guard_dir(dirname($d));
    radyab_guard_dir($d);
    return $d;
}

function backup_path(string $name): string {
    if (!preg_match('/^radyab-\d{4}-\d{2}-\d{2}(-wipe)?(-\d+)?\.json\.gz$/', $name)) throw new CrmError('نام پشتیبان نامعتبر');
    return backup_dir() . '/' . $name;
}

function backups_list(): array {
    $out = [];
    foreach (glob(backup_dir() . '/radyab-*.json.gz') ?: [] as $f) {
        $n = basename($f);
        $out[] = ['name' => $n, 'size' => filesize($f), 't' => filemtime($f) * 1000, 'label' => strpos($n, '-wipe') !== false ? 'قبل از حذف همهٔ جستجوها' : ''];
    }
    usort($out, function ($a, $b) { return $b['t'] <=> $a['t'] ?: strcmp($b['name'], $a['name']); });
    return $out;
}

function backup_now(bool $force, string $tag = ''): ?string {
    $name = $tag === 'wipe' ? 'radyab-' . date('Y-m-d') . '-wipe-' . (now_ms() % 100000) . '.json.gz' : 'radyab-' . date('Y-m-d') . '.json.gz';
    if ($tag === '' && is_file(backup_dir() . "/$name")) {
        if (!$force) return null;
        $name = 'radyab-' . date('Y-m-d') . '-' . (now_ms() % 100000) . '.json.gz';
    }
    // a backup that died (out of memory) is not tried again on every request: once an hour at most
    if ($tag === '' && !$force) {
        if (now_ms() - (int) kv_get('backup_try', 0) < 3600000) return null;
        kv_set('backup_try', now_ms());
    }
    // streamed: one ad at a time into a temp file, so the size of the data never decides the memory
    $dir = backup_dir();
    $tmp = "$dir/$name.part";
    $gz = gzopen($tmp, 'wb6');
    if (!$gz) return null;
    $w = function (string $s) use ($gz) { gzwrite($gz, $s); };
    $w('{"app":"radyab","kind":"backup","createdAt":' . now_ms() . ',"db":{"ads":{');
    $cur = '';
    $first = true;
    while (true) {
        $q = db()->prepare('SELECT token, rec FROM radyab_ads WHERE token > ? ORDER BY token LIMIT 200');
        $q->execute([$cur]);
        $rows = $q->fetchAll();
        if (!$rows) break;
        foreach ($rows as $r) {
            $cur = $r['token'];
            $w(($first ? '' : ',') . jenc((string) $r['token']) . ':' . $r['rec']);
            $first = false;
        }
        if (count($rows) < 200) break;
    }
    $w('},"searches":{');
    searches_ready();
    $first = true;
    foreach ((kv_get('searches', []) ?: []) as $k => $s) {
        if (!is_array($s)) continue;
        $s['tokens'] = st_tokens((string) $k);
        $w(($first ? '' : ',') . jenc((string) $k) . ':' . jenc($s));
        $first = false;
    }
    $w('}}');
    if (function_exists('leads_all')) $w(',"leads":' . jenc(leads_all(true)));
    $w('}');
    gzclose($gz);
    @unlink("$dir/$name");
    rename($tmp, "$dir/$name");
    if ($tag === '' && !$force) kv_set('backup_try', 0);
    foreach (array_slice(backups_list(), 30) as $old) @unlink(backup_dir() . '/' . $old['name']);
    return $name;
}

function backup_restore(array $obj): int {
    $db = $obj['db'] ?? null;
    if (!is_array($db) || !isset($db['ads']) || !is_array($db['ads']) || !isset($db['searches']) || !is_array($db['searches'])) {
        throw new CrmError('این فایل پشتیبان ردیاب نیست');
    }
    backup_now(true);
    $pdo = db();
    $pdo->beginTransaction();
    $pdo->exec('DELETE FROM radyab_ads');
    $seq = next_seq();
    $n = 0;
    foreach ($db['ads'] as $t => $rec) {
        if (!preg_match('/^[A-Za-z0-9_-]{4,32}$/', (string) $t) || !is_array($rec)) continue;
        save_ad((string) $t, $rec, $seq, true);
        $n++;
    }
    searches_put($db['searches']);
    // the leads, if the backup has them (a backup from before «پیگیری لید» leaves today's leads alone)
    if (isset($obj['leads']) && is_array($obj['leads']) && function_exists('leads_table')) {
        leads_table();
        $pdo->exec('DELETE FROM radyab_leads');
        foreach ($obj['leads'] as $l) if (is_array($l) && preg_match('/^L[a-f0-9]{14}$/', (string) ($l['id'] ?? ''))) lead_insert($l);
    }
    $pdo->commit();
    // the PC owns the saved searches: the ones brought back go to the bot too (it adds the missing ones)
    $back = [];
    foreach ($db['searches'] as $k => $s) if (is_array($s) && is_user_search($k, $s)) $back[$k] = $s;
    if ($back) queue_add('searches', ['searches' => $back]);
    return $n;
}

// ---------- the daily story (built on the PC, sent here by the bot; kept 7 days) ----------
function story_dir(): string {
    $d = RADYAB_ROOT . '/data/stories';
    if (!is_dir($d)) @mkdir($d, 0750, true);
    return $d;
}

/** Only «YYYY-MM-DD» days and «story.mp4» / «frame-N.png» files: nothing outside the folder. */
function story_valid(string $day, string $name): bool {
    return (bool) preg_match('/^\d{4}-\d{2}-\d{2}$/', $day) && (bool) preg_match('/^(story\.mp4|meta\.json|frame-\d{1,2}\.png)$/', $name);
}

/** Keeps the newest $keep days. */
function story_prune(int $keep): void {
    $days = array_values(array_filter(scandir(story_dir()) ?: [], fn ($d) => (bool) preg_match('/^\d{4}-\d{2}-\d{2}$/', $d)));
    rsort($days);
    foreach (array_slice($days, $keep) as $d) {
        $dir = story_dir() . '/' . $d;
        foreach (glob("$dir/*") ?: [] as $f) @unlink($f);
        @rmdir($dir);
    }
}

/** Same shape as the PC's /api/story (src/story.js), marked `host`. */
function story_info(): array {
    $days = array_values(array_filter(scandir(story_dir()) ?: [], fn ($d) => (bool) preg_match('/^\d{4}-\d{2}-\d{2}$/', $d)));
    rsort($days);
    $out = [];
    foreach (array_slice($days, 0, 7) as $d) {
        $files = scandir(story_dir() . '/' . $d) ?: [];
        $frames = array_values(array_filter($files, fn ($f) => (bool) preg_match('/^frame-\d+\.png$/', $f)));
        usort($frames, fn ($a, $b) => (int) preg_replace('/\D/', '', $a) <=> (int) preg_replace('/\D/', '', $b));
        $meta = in_array('meta.json', $files, true) ? json_decode((string) @file_get_contents(story_dir() . '/' . $d . '/meta.json'), true) : null;
        $out[] = ['day' => $d, 'video' => in_array('story.mp4', $files, true), 'meta' => is_array($meta) ? $meta : null, 'frames' => $frames];
    }
    return ['enabled' => true, 'host' => true, 'busy' => false, 'lastError' => '', 'today' => date('Y-m-d'), 'days' => $out];
}

/** Sends a story file; videos answer byte ranges (phones play only so). */
function story_send(string $file, ?string $download): void {
    if (!is_file($file)) json_out(404, ['error' => 'not found']);
    $size = filesize($file);
    header('Content-Type: ' . (substr($file, -4) === '.mp4' ? 'video/mp4' : 'image/png'));
    header('Cache-Control: private, max-age=3600');
    header('Accept-Ranges: bytes');
    if ($download) header('Content-Disposition: attachment; filename="' . $download . '"');
    $from = 0; $to = $size - 1;
    if (!$download && preg_match('/^bytes=(\d*)-(\d*)$/', (string) ($_SERVER['HTTP_RANGE'] ?? ''), $r)) {
        if ($r[1] === '' && $r[2] !== '') { $from = max(0, $size - (int) $r[2]); }
        else { $from = (int) $r[1]; if ($r[2] !== '') $to = min($to, (int) $r[2]); }
        if ($from > $to || $from >= $size) { header("Content-Range: bytes */$size"); http_response_code(416); exit; }
        http_response_code(206);
        header("Content-Range: bytes $from-$to/$size");
    }
    header('Content-Length: ' . ($to - $from + 1));
    $fh = fopen($file, 'rb');
    fseek($fh, $from);
    $left = $to - $from + 1;
    while ($left > 0 && !feof($fh)) { $chunk = fread($fh, min(65536, $left)); echo $chunk; $left -= strlen($chunk); }
    fclose($fh);
    exit;
}

// ---------- remote update of the bot (the package is outside the web: data/ is closed) ----------
function bot_release_dir(): string {
    $d = RADYAB_ROOT . '/data/bot-release';
    if (!is_dir($d)) @mkdir($d, 0750, true);
    return $d;
}

/** How many makes and entries (makes, models, trims) a car catalog holds. */
function catalog_size($c): array {
    $all = 0;
    $walk = function ($list) use (&$walk, &$all) {
        foreach ((array) $list as $x) { if (!is_array($x)) continue; $all++; $walk($x['models'] ?? []); $walk($x['trims'] ?? []); }
    };
    $walk($c['brands'] ?? []);
    return [count((array) ($c['brands'] ?? [])), $all];
}

/** Put a newer car list in place, never an empty or much smaller one; false = the old one stayed. */
function catalog_save(string $raw, string $file): bool {
    $new = json_decode($raw, true);
    if (!is_array($new) || !is_array($new['brands'] ?? null)) return false;
    if (($new['imgBase'] ?? '') !== 'https://s100.divarcdn.com/static/images/navigation-products/webp_card/') return false;
    [$makes, $all] = catalog_size($new);
    if ($makes < 50 || $all < 1000) return false;
    $old = is_file($file) ? json_decode((string) file_get_contents($file), true) : null;
    if (is_array($old)) {
        [$om, $oa] = catalog_size($old);
        if ($makes < $om * 0.95 || $all < $oa * 0.95 || (float) ($new['builtAt'] ?? 0) <= (float) ($old['builtAt'] ?? 0)) return false;
    }
    if (file_put_contents($file . '.tmp', $raw) !== strlen($raw)) return false;
    return rename($file . '.tmp', $file);
}

/** { version, sha256, size, at } of the newest bot package, or null. */
function bot_release_info(): ?array {
    $f = bot_release_dir() . '/release.json';
    if (!is_file($f) || !is_file(bot_release_dir() . '/release.zip')) return null;
    $j = json_decode((string) file_get_contents($f), true);
    return is_array($j) ? $j : null;
}

function bot_release_save(string $version, string $sha, string $data): array {
    $dir = bot_release_dir();
    file_put_contents("$dir/release.zip.tmp", $data);
    rename("$dir/release.zip.tmp", "$dir/release.zip");
    $info = ['version' => $version, 'sha256' => $sha, 'size' => strlen($data), 'at' => now_ms()];
    file_put_contents("$dir/release.json", json_encode($info));
    return $info;
}

function bot_release_send(): void {
    $f = bot_release_dir() . '/release.zip';
    if (!is_file($f)) json_out(404, ['error' => 'not found']);
    header('Content-Type: application/zip');
    header('Content-Length: ' . filesize($f));
    header('Cache-Control: no-store');
    readfile($f);
    exit;
}
