<?php
/**
 * The archive cache (GET /api/ads?scope=old). The archived ads (removed, over 10 days old, long unseen) are most of the table and
 * change slowly, but every panel opening used to read and encode all of them page by page (~40 s). Now each page of the archive
 * (a `limit` + `after` pair) is kept as a gzip file under data/archive-cache/<generation>/, and `current` names the live generation.
 *
 *   - a page not cached yet is computed by export_ads() as before and stored (the cache fills itself);
 *   - a generation older than ARCHIVE_TTL is still served; the first request after that finishes its answer and then rebuilds the
 *     whole archive in the background (one rebuild at a time: a lock file) and swaps `current` when it is complete;
 *   - the first page always carries the live searches list and the live version (those are never cached);
 *   - an ad followed up in the meantime is not archived any more: the panel lets its live entry win over the cached one.
 * Nothing here is data of record: deleting data/archive-cache loses nothing.
 */
const ARCHIVE_TTL = 900;      // seconds a generation counts as fresh
const ARCHIVE_PAGE = 1000;    // ads per cached page
const ARCHIVE_SHAPE = 'v2';   // changes when the shape of a cached page changes (old files are then never read)

function archive_cache_dir(): string { return RADYAB_ROOT . '/data/archive-cache'; }

/** The generation in use: ['id' => string, 'at' => unix time] or null. A tiny file, read on every archive page. */
function archive_current(): ?array {
    $f = archive_cache_dir() . '/current';
    $t = is_file($f) ? @file_get_contents($f) : false;
    $j = $t !== false ? json_decode($t, true) : null;
    return is_array($j) && preg_match('/^g[0-9a-f]{10,}$/', (string) ($j['id'] ?? '')) ? ['id' => (string) $j['id'], 'at' => (int) ($j['at'] ?? 0)] : null;
}

function archive_set_current(string $id): void {
    $d = archive_cache_dir();
    $tmp = $d . '/current.' . bin2hex(random_bytes(4));
    if (@file_put_contents($tmp, json_encode(['id' => $id, 'at' => time()])) !== false) @rename($tmp, $d . '/current');
}

function archive_new_gen(): string {
    $d = archive_cache_dir();
    if (!is_dir($d)) { @mkdir($d, 0775, true); radyab_guard_dir($d); }
    $id = 'g' . dechex(time()) . bin2hex(random_bytes(3));
    @mkdir($d . '/' . $id, 0775, true);
    return $id;
}

function archive_page_file(string $gen, string $after, int $limit): string {
    return archive_cache_dir() . '/' . $gen . '/' . md5(ARCHIVE_SHAPE . '|' . $after . '|' . $limit) . '.json.gz';
}

/**
 * The archive is read for its numbers (price, year, model, dates, description…), not for its pictures: the photo links were 30% of
 * what travelled. The count stays (imagesN) and the post is marked thin, so the details drawer still fetches the whole post with every photo.
 */
function archive_slim(array $ads): array {
    foreach ($ads as &$a) {
        if (!is_array($a['post'] ?? null)) continue;
        $imgs = is_array($a['post']['images'] ?? null) ? $a['post']['images'] : [];
        $a['post']['imagesN'] = $a['post']['imagesN'] ?? count($imgs);
        $a['post']['images'] = [];
        $a['post']['thin'] = true;
    }
    unset($a);
    return $ads;
}

function archive_store(string $gen, string $after, int $limit, array $page): void {
    $f = archive_page_file($gen, $after, $limit);
    $tmp = $f . '.' . bin2hex(random_bytes(3));
    $gz = function_exists('gzencode') ? gzencode(json_encode($page, JSON_UNESCAPED_UNICODE), 3) : false;
    if ($gz !== false && @file_put_contents($tmp, $gz) !== false) @rename($tmp, $f);
}

function archive_load(string $gen, string $after, int $limit): ?array {
    $f = archive_page_file($gen, $after, $limit);
    if (!is_file($f)) return null;
    $raw = @file_get_contents($f);
    $json = $raw !== false && function_exists('gzdecode') ? @gzdecode($raw) : false;
    $j = $json !== false ? json_decode($json, true) : null;
    return is_array($j) && isset($j['ads']) ? $j : null;
}

/** One page of the archive: ['ads' => [...], 'next' => token|null]. */
function archive_page(string $after, int $limit): array {
    $limit = max(1, min(1000, $limit));
    $cur = archive_current();
    if ($cur) {
        $hit = archive_load($cur['id'], $after, $limit);
        if ($hit) {
            if (time() - $cur['at'] > ARCHIVE_TTL) archive_schedule_rebuild();
            return $hit;
        }
    }
    $r = export_ads('old', 0, true, $limit, $after);
    $page = ['ads' => archive_slim($r['ads']), 'next' => $r['next'] ?? null];
    if (!$cur) { $gen = archive_new_gen(); archive_set_current($gen); $cur = ['id' => $gen, 'at' => time()]; }
    archive_store($cur['id'], $after, $limit, $page);
    return $page;
}

/** The number of archived ads of a generation, kept beside it when the generation is built (the market page checks a saved summary against it). */
function archive_total_set(string $gen, int $n): void {
    @file_put_contents(archive_cache_dir() . '/total.json', json_encode(['gen' => $gen, 'n' => $n]));
}

/**
 * How many ads the archive holds, or null when it cannot be known cheaply: the number written by the last rebuild, else the
 * pages of the live generation counted by following them (every page must be cached: the client that fills it loads them all).
 */
function archive_total(): ?int {
    $cur = archive_current();
    if (!$cur) return null;
    $t = @file_get_contents(archive_cache_dir() . '/total.json');
    $j = $t !== false ? json_decode($t, true) : null;
    if (is_array($j) && ($j['gen'] ?? '') === $cur['id'] && isset($j['n'])) return (int) $j['n'];
    $n = 0; $after = '';
    for ($i = 0; $i < 200; $i++) {
        $p = archive_load($cur['id'], $after, ARCHIVE_PAGE);
        if (!$p) return null;
        $n += count($p['ads']);
        if (empty($p['next'])) { archive_total_set($cur['id'], $n); return $n; }
        $after = (string) $p['next'];
    }
    return null;
}

/** After the answer has gone out: rebuild every page into a new generation, then swap. One at a time. */
function archive_schedule_rebuild(): void {
    static $scheduled = false;
    if ($scheduled || !function_exists('fastcgi_finish_request')) return; // without it the stale pages simply keep serving until the cache folder is cleared
    $scheduled = true;
    register_shutdown_function(function () {
        @fastcgi_finish_request();
        archive_rebuild();
    });
}

function archive_rebuild(): bool {
    @set_time_limit(600);
    @ignore_user_abort(true);
    $d = archive_cache_dir();
    if (!is_dir($d)) return false;
    $lock = @fopen($d . '/rebuild.lock', 'c');
    if (!$lock || !flock($lock, LOCK_EX | LOCK_NB)) return false;
    try {
        $cur = archive_current();
        if ($cur && time() - $cur['at'] <= ARCHIVE_TTL) return false; // somebody finished one just now
        $gen = archive_new_gen();
        $after = '';
        $total = 0;
        for ($n = 0; $n < 200; $n++) {
            $r = export_ads('old', 0, true, ARCHIVE_PAGE, $after);
            $total += count($r['ads']);
            archive_store($gen, $after, ARCHIVE_PAGE, ['ads' => archive_slim($r['ads']), 'next' => $r['next'] ?? null]);
            if (empty($r['next'])) break;
            $after = (string) $r['next'];
        }
        archive_set_current($gen);
        archive_total_set($gen, $total);
        foreach (glob($d . '/g*', GLOB_ONLYDIR) ?: [] as $dir) {
            if (basename($dir) === $gen || ($cur && basename($dir) === $cur['id'] && time() - $cur['at'] < 3600)) continue;
            foreach (glob($dir . '/*') ?: [] as $f) @unlink($f);
            @rmdir($dir);
        }
        return true;
    } catch (Throwable $e) {
        return false;
    } finally {
        flock($lock, LOCK_UN);
        fclose($lock);
    }
}

/** The searches list with the ads counts, as the first page of export_ads() builds it (kept live, never cached). */
function export_searches_meta(): array {
    searches_ready();
    $searches = kv_get('searches', []) ?: [];
    $counts = [];
    foreach (db()->query('SELECT skey, COUNT(*) AS c FROM radyab_search_tokens GROUP BY skey')->fetchAll() as $r) $counts[$r['skey']] = (int) $r['c'];
    $list = [];
    foreach ($searches as $key => $s) {
        $list[] = ['key' => (string) $key, 'criteria' => $s['criteria'] ?? null, 'lastRunAt' => $s['lastRunAt'] ?? null,
            'createdAt' => $s['createdAt'] ?? null, 'count' => $counts[st_key((string) $key)] ?? 0, 'auto' => $s['auto'] ?? null, 'fill' => $s['fill'] ?? null];
    }
    return $list;
}

// ---------- the ready-made market page («تحلیل بازار») ----------
// The browser that has the whole archive computes the page's numbers with the same code as always (market.js, deals.js) and
// leaves them here; the next visitors draw them at once instead of downloading the archive. Nothing here is data of record:
// deleting data/market-snapshot.json loses nothing (the next full visit writes it again).
const MARKET_SNAP_MAX = 600000;

function market_snap_file(): string { return RADYAB_ROOT . '/data/market-snapshot.json'; }

function market_snap_read(): ?array {
    $f = market_snap_file();
    $raw = is_file($f) ? @file_get_contents($f) : false;
    $j = $raw ? json_decode($raw, true) : null;
    return is_array($j) ? $j : null;
}

function market_snap_get(): array {
    $j = market_snap_read();
    if (!is_array($j) || !isset($j['snap']['reports'])) return ['snapshot' => null];
    return ['snapshot' => $j['snap'], 'at' => (int) ($j['at'] ?? 0), 'now' => now_ms()];
}

/**
 * Is this summary fit to keep? Returns null, or [http code, message]. $total is the server's own archive size (null: not known),
 * $prevAt the generatedAt of the summary already kept. Pure, so it is tested alone.
 */
function market_snap_check($j, int $rawLen, ?int $total, int $nowMs, int $prevAt): ?array {
    if ($rawLen <= 0 || $rawLen > MARKET_SNAP_MAX) return [413, 'حجم خلاصه درست نیست'];
    $ok = is_array($j) && isset($j['reports']['7']['overall'], $j['reports']['30']['overall']) && is_array($j['reports']['7']['overall']) && is_array($j['reports']['30']['overall'])
        && isset($j['models'], $j['series'], $j['days']) && is_array($j['models']) && is_array($j['series']) && is_array($j['days'])
        && count($j['models']) <= 100 && count($j['days']) <= 100;
    if (!$ok) return [400, 'خلاصهٔ بازار نامعتبر'];
    $g = $j['generatedAt'] ?? null;
    if (!is_int($g) && !is_float($g)) return [400, 'زمان ساخت خلاصه نیست'];
    $g = (int) $g;
    if ($g > $nowMs + 60000) return [400, 'زمان ساخت خلاصه در آینده است'];
    if ($g < $nowMs - 3600000) return [400, 'خلاصه کهنه است (بیش از ۱ ساعت)'];
    if ($g < $prevAt) return [409, 'خلاصهٔ تازه‌تری از این ذخیره شده است'];
    $n = $j['archiveN'] ?? null;
    if (!is_int($n) && !is_float($n)) return [400, 'تعداد آگهی خلاصه نیست'];
    if ($total !== null && $total > 0 && (int) $n < 0.9 * $total) return [422, 'خلاصه روی آرشیو ناقص ساخته شده (کمتر از ۹۰٪ آرشیو سرور)'];
    return null;
}

function market_snap_put(): array {
    // only the owner and the managers leave a summary (reading it is for everybody who may see the market)
    $u = perm_user();
    if (!$u || !(perm_is_owner($u) || $u['role'] === 'manager')) json_out(403, ['error' => 'فقط مالک و مدیر می‌توانند خلاصهٔ بازار را ذخیره کنند.']);
    $raw = (string) file_get_contents('php://input', false, null, 0, MARKET_SNAP_MAX + 1);
    $j = json_decode($raw, true);
    $prev = market_snap_read();
    $bad = market_snap_check($j, strlen($raw), archive_total(), now_ms(), (int) ($prev['snap']['generatedAt'] ?? 0));
    if ($bad) json_out($bad[0], ['error' => $bad[1]]);
    $dir = dirname(market_snap_file());
    if (!is_dir($dir)) @mkdir($dir, 0775, true);
    $tmp = market_snap_file() . '.tmp' . getmypid();
    file_put_contents($tmp, json_encode(['at' => now_ms(), 'snap' => $j], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
    @rename($tmp, market_snap_file());
    return ['ok' => true];
}
