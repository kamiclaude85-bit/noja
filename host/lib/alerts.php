<?php
/*
 * Alerts for each expert (cron runs alerts_tick every minute) and what the panel does with them.
 *
 * Events, for the leads of the user (the expert a lead is assigned to; the owner for an unassigned lead):
 *   ad_match    a new ad that fits the lead (the bot's «good» matches, lib/leads.php lead_matches_save)
 *   special     a new fitting ad priced at least specialPct % under the lead's top budget («پیشنهاد ویژه»)
 *   price_drop  a fitting ad got cheaper
 *   sold        a fitting ad was taken down («فروخته شد»)
 * Nothing that happened before the first run of the engine is alerted (the baseline), so switching it on
 * does not flood anybody. The same ad + event + user is alerted once, ever (UNIQUE user + dedupe key).
 *
 * Delivery, in this order:
 *   1. the bell in the panel (radyab_alerts): the record, always, silent
 *   2. phone push (lib/push.php): not in quiet hours (held until they end), at most pushCap a day per user
 *   3. SMS: only for «special», only if the user switched it on and has a phone, at most smsCap a day
 * Dry run (the default): nothing is stored in the bell and nothing is sent; what WOULD be sent is logged.
 */
declare(strict_types=1);

if (!defined('RADYAB')) { http_response_code(403); exit('Forbidden'); }

const ALERT_EVENTS = ['ad_match' => 'آگهی تازهٔ جورشده', 'special' => 'پیشنهاد ویژه', 'price_drop' => 'کاهش قیمت', 'sold' => 'آگهی فروخته شد', 'new_lead' => 'لید جدید', 'referral' => 'ارجاع لید', 'case_ad' => 'آگهی تازه برای پرونده', 'case_new' => 'پروندهٔ تازه', 'uncalled' => 'لید بی‌تماس', 'digest' => 'خلاصهٔ روزانه', 'system' => 'هشدار سیستم', 'reminder' => 'یادآوری تماس و بازدید'];
const ALERT_DEFAULTS = ['dryRun' => true, 'quiet' => ['enabled' => true, 'from' => 22, 'to' => 8], 'pushCap' => 20, 'smsCap' => 3, 'specialPct' => 10, 'relay' => ['url' => '', 'key' => '']];
/** These replace a message that was always sent (the owner's phone channel): the dry run does not hold them back, and they never push or text. */
const ALERT_LIVE_KINDS = ['uncalled', 'digest', 'system', 'reminder', 'referral'];
const ALERT_KEEP_MS = 60 * 86400000;
const ALERT_HELD_MAX_MS = 20 * 3600000;

function alerts_tables(): void {
    static $done = false;
    if ($done) return;
    $sqlite = RADYAB_DB_DRIVER === 'sqlite';
    $text = $sqlite ? 'TEXT' : 'LONGTEXT';
    $engine = $sqlite ? '' : ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';
    db()->exec("CREATE TABLE IF NOT EXISTS radyab_alerts (id VARCHAR(16) PRIMARY KEY, user_id VARCHAR(40) NOT NULL, kind VARCHAR(16) NOT NULL, dedupe VARCHAR(120) NOT NULL, title VARCHAR(200) NOT NULL, body $text NOT NULL, url VARCHAR(200) NOT NULL DEFAULT '', created BIGINT NOT NULL DEFAULT 0, read_at BIGINT NOT NULL DEFAULT 0, status VARCHAR(8) NOT NULL DEFAULT 'new', push_state VARCHAR(8) NOT NULL DEFAULT '', sms_state VARCHAR(8) NOT NULL DEFAULT '', UNIQUE (user_id, dedupe))$engine");
    $done = true;
}

// ---------- settings ----------
function alerts_settings(): array {
    $s = kv_get('alert_settings', []);
    $s = is_array($s) ? $s : [];
    $out = ALERT_DEFAULTS;
    if (array_key_exists('dryRun', $s)) $out['dryRun'] = (bool) $s['dryRun'];
    foreach (['pushCap' => [1, 200], 'smsCap' => [0, 20], 'specialPct' => [1, 60]] as $k => [$lo, $hi]) if (isset($s[$k])) $out[$k] = max($lo, min($hi, (int) $s[$k]));
    if (is_array($s['quiet'] ?? null)) {
        $out['quiet'] = ['enabled' => !empty($s['quiet']['enabled']), 'from' => max(0, min(23, (int) ($s['quiet']['from'] ?? 22))), 'to' => max(0, min(23, (int) ($s['quiet']['to'] ?? 8)))];
    }
    if (is_array($s['relay'] ?? null)) {
        $u = trim((string) ($s['relay']['url'] ?? ''));
        $out['relay'] = ['url' => preg_match('#^https://[^\s]{4,300}$#', $u) ? $u : '', 'key' => mb_substr(trim((string) ($s['relay']['key'] ?? '')), 0, 120)];
    }
    return $out;
}

function alerts_settings_save($patch): array {
    $cur = alerts_settings();
    $p = is_array($patch) ? $patch : [];
    if (array_key_exists('dryRun', $p)) $cur['dryRun'] = (bool) $p['dryRun'];
    foreach (['pushCap', 'smsCap', 'specialPct'] as $k) if (isset($p[$k])) $cur[$k] = (int) $p[$k];
    if (is_array($p['quiet'] ?? null)) $cur['quiet'] = array_merge($cur['quiet'], $p['quiet']);
    if (is_array($p['relay'] ?? null)) $cur['relay'] = array_merge($cur['relay'], $p['relay']);
    kv_set('alert_settings', $cur);
    return alerts_settings();
}

function alerts_is_quiet(array $s, ?int $ms = null): bool {
    $q = $s['quiet'];
    if (!$q['enabled'] || $q['from'] === $q['to']) return false;
    $h = (int) date('G', intdiv($ms ?? now_ms(), 1000));
    return $q['from'] > $q['to'] ? ($h >= $q['from'] || $h < $q['to']) : ($h >= $q['from'] && $h < $q['to']);
}

// ---------- the user's own choices ----------
function alerts_prefs_default(): array {
    return ['bell' => true, 'push' => true, 'sms' => false, 'events' => array_fill_keys(array_keys(ALERT_EVENTS), true)];
}

/** Owners and managers (every right on leads, not «own leads only», may assign): the people who may follow the whole team. */
function alerts_team_eligible(?array $u): bool {
    if (!$u || !$u['active']) return false;
    $p = user_perms($u);
    return perm_has($p, '*') || (perm_has($p, 'leads.view') && perm_has($p, 'leads.assign') && !perm_has($p, 'leads.own_only'));
}

function alerts_prefs(string $userId): array {
    $all = kv_get('alert_prefs', []);
    $p = is_array($all[$userId] ?? null) ? $all[$userId] : [];
    $d = alerts_prefs_default();
    // «اعلان‌های تیم»: every event of every expert too; OFF by default, only an owner/manager may switch it on (the key «teamOptIn»;
    // an old stored «team» was only the default of that time and is ignored)
    $elig = alerts_team_eligible(user_by_id($userId));
    $d['team'] = $elig && !empty($p['teamOptIn']);
    $d['teamAllowed'] = $elig;
    foreach (['bell', 'push', 'sms'] as $k) if (array_key_exists($k, $p)) $d[$k] = (bool) $p[$k];
    foreach (array_keys(ALERT_EVENTS) as $k) if (isset($p['events']) && is_array($p['events']) && array_key_exists($k, $p['events'])) $d['events'][$k] = (bool) $p['events'][$k];
    return $d;
}

function alerts_prefs_save(string $userId, $patch): array {
    $all = kv_get('alert_prefs', []);
    $all = is_array($all) ? $all : [];
    $cur = alerts_prefs($userId);
    $p = is_array($patch) ? $patch : [];
    foreach (['bell', 'push', 'sms'] as $k) if (array_key_exists($k, $p)) $cur[$k] = (bool) $p[$k];
    if (array_key_exists('team', $p) && !empty($cur['teamAllowed'])) $cur['team'] = (bool) $p['team'];
    $cur['teamOptIn'] = !empty($cur['team']);
    unset($cur['teamAllowed'], $cur['team']);
    if (is_array($p['events'] ?? null)) foreach (array_keys(ALERT_EVENTS) as $k) if (array_key_exists($k, $p['events'])) $cur['events'][$k] = (bool) $p['events'][$k];
    $all[$userId] = $cur;
    kv_set('alert_prefs', $all);
    return alerts_prefs($userId);
}

// ---------- the record (the bell) ----------
function alerts_day_start(?int $ms = null): int { return (int) strtotime('today', intdiv($ms ?? now_ms(), 1000)) * 1000; }

/** The user's own rows only (a hidden one is never listed). $o: kind, unread (bool), offset. 'total' = rows matching the filter. */
function alerts_list(string $userId, int $limit = 30, array $o = []): array {
    alerts_tables();
    $where = "user_id = ? AND status = 'new'";
    $args = [$userId];
    if (!empty($o['kind']) && isset(ALERT_EVENTS[(string) $o['kind']])) { $where .= ' AND kind = ?'; $args[] = (string) $o['kind']; }
    if (!empty($o['unread'])) $where .= ' AND read_at = 0';
    $cnt = db()->prepare("SELECT COUNT(*) FROM radyab_alerts WHERE $where");
    $cnt->execute($args);
    $total = (int) $cnt->fetchColumn();
    $st = db()->prepare("SELECT id, kind, title, body, url, created, read_at FROM radyab_alerts WHERE $where ORDER BY created DESC LIMIT " . max(1, min(100, $limit)) . ' OFFSET ' . max(0, (int) ($o['offset'] ?? 0)));
    $st->execute($args);
    $items = array_map(function ($r) { return ['id' => $r['id'], 'kind' => $r['kind'], 'title' => $r['title'], 'body' => $r['body'], 'url' => $r['url'], 'at' => (int) $r['created'], 'read' => (int) $r['read_at'] > 0]; }, $st->fetchAll());
    $u = db()->prepare("SELECT COUNT(*) FROM radyab_alerts WHERE user_id = ? AND status = 'new' AND read_at = 0");
    $u->execute([$userId]);
    return ['items' => $items, 'unread' => (int) $u->fetchColumn(), 'total' => $total];
}

function alerts_mark_read(string $userId, $ids, bool $read = true): void {
    alerts_tables();
    if ($ids === 'all') { if ($read) db()->prepare("UPDATE radyab_alerts SET read_at = ? WHERE user_id = ? AND status = 'new' AND read_at = 0")->execute([now_ms(), $userId]); return; }
    foreach (array_slice(array_filter((array) $ids, 'is_string'), 0, 100) as $id) {
        if ($read) db()->prepare("UPDATE radyab_alerts SET read_at = ? WHERE user_id = ? AND id = ? AND status = 'new' AND read_at = 0")->execute([now_ms(), $userId, $id]);
        else db()->prepare("UPDATE radyab_alerts SET read_at = 0 WHERE user_id = ? AND id = ? AND status = 'new'")->execute([$userId, $id]);
    }
}

/**
 * «Delete» from the bell = hide (status 'hidden'), so the once-only key (UNIQUE user + dedupe) still stops the same alert coming back.
 * $ids: a list of ids, or 'read' (every read one). Only the signed-in user's own rows. Returns how many were hidden.
 */
function alerts_hide(string $userId, $ids): int {
    alerts_tables();
    if ($ids === 'read') { $st = db()->prepare("UPDATE radyab_alerts SET status = 'hidden' WHERE user_id = ? AND status = 'new' AND read_at > 0"); $st->execute([$userId]); return $st->rowCount(); }
    $n = 0;
    foreach (array_slice(array_filter((array) $ids, 'is_string'), 0, 100) as $id) {
        $st = db()->prepare("UPDATE radyab_alerts SET status = 'hidden' WHERE user_id = ? AND id = ? AND status = 'new'");
        $st->execute([$userId, $id]);
        $n += $st->rowCount();
    }
    return $n;
}

/** Written down (never sent) while the dry run is on: the last 200 lines. */
function alerts_dry_log(string $line = ''): array {
    $log = kv_get('alert_dry_log', []);
    $log = is_array($log) ? $log : [];
    if ($line !== '') {
        array_unshift($log, ['at' => now_ms(), 'text' => $line]);
        $log = array_slice($log, 0, 200);
        kv_set('alert_dry_log', $log);
    }
    return $log;
}

// ---------- one alert ----------
function alerts_push_count_today(string $userId): int {
    $st = db()->prepare("SELECT COUNT(*) FROM radyab_alerts WHERE user_id = ? AND created >= ? AND push_state IN ('sent', 'queued')");
    $st->execute([$userId, alerts_day_start()]);
    return (int) $st->fetchColumn();
}

function alerts_sms_count_today(string $userId): int {
    $st = db()->prepare("SELECT COUNT(*) FROM radyab_alerts WHERE user_id = ? AND created >= ? AND sms_state = 'sent' AND kind <> 'reminder'");
    $st->execute([$userId, alerts_day_start()]);
    return (int) $st->fetchColumn();
}

/** Push to the user's phones for this row. Returns 'sent' | 'queued' | 'none'. */
function alerts_do_push(array $row, array $s): string {
    $res = push_send_user((string) $row['user_id'], ['title' => $row['title'], 'body' => $row['body'], 'url' => $row['url'], 'tag' => 'a-' . $row['id']], $s['relay']);
    if (!$res) return 'none';
    foreach ($res as $r) if ($r['code'] >= 200 && $r['code'] < 300) return 'sent';
    return 'queued';
}

function alerts_do_sms(array $row, array $user): string {
    $text = mb_substr($row['title'] . ' - ' . $row['body'], 0, 180) . "\nردیاب";
    if ($row['kind'] === 'reminder') {
        $n = notify_settings();
        $r = sms_send(['type' => 'reminder', 'phone' => (string) $user['phone'], 'key' => $n['sms']['apiKey'], 'tpl' => 'line:' . (int) $n['sms']['line'], 'bulk' => ['line' => (int) $n['sms']['line'], 'text' => $text]]);
        return $r['ok'] ? 'sent' : 'failed';
    }
    $r = ct_sms_send((string) $user['phone'], $text);
    return !empty($r['ok']) ? 'sent' : 'failed';
}

/** Which channels this row wants (per the user's choices); the quiet hours and the caps are applied by the caller. */
function alerts_channels(string $kind, array $prefs, array $user): array {
    return ['push' => $prefs['push'] && !in_array($kind, ['digest', 'system'], true) && push_subs_of((string) $user['id']) !== [], 'sms' => (($kind === 'special' && $prefs['sms']) || $kind === 'reminder') && (string) $user['phone'] !== '' && ct_sms_ready()];
}

/**
 * Makes one alert for a user, once. $unique = false (the test button) skips the once-only key.
 * Returns the row, or null when it was skipped (not wanted, or already alerted).
 */
function alerts_emit(array $user, string $kind, string $dedupe, string $title, string $body, string $url, ?array $s = null, bool $force = false): ?array {
    alerts_tables();
    push_tables();
    $s = $s ?? alerts_settings();
    $uid = (string) $user['id'];
    $prefs = alerts_prefs($uid);
    if (!$force && empty($prefs['events'][$kind])) return null;
    $ch = alerts_channels($kind, $prefs, $user);
    $dry = $s['dryRun'] && !$force && !in_array($kind, ALERT_LIVE_KINDS, true);
    $row = ['id' => rand_id(8), 'user_id' => $uid, 'kind' => $kind, 'dedupe' => mb_substr($dedupe, 0, 120), 'title' => mb_substr($title, 0, 200), 'body' => $body, 'url' => mb_substr($url, 0, 200),
        'created' => now_ms(), 'read_at' => 0, 'status' => $dry ? 'dry' : 'new', 'push_state' => '', 'sms_state' => ''];
    $quiet = alerts_is_quiet($s);
    if (!$dry) {
        if ($ch['push']) $row['push_state'] = ($quiet && !$force) ? 'held' : (alerts_push_count_today($uid) >= $s['pushCap'] ? 'cap' : 'todo');
        if ($ch['sms']) $row['sms_state'] = $quiet ? 'held' : ($kind !== 'reminder' && alerts_sms_count_today($uid) >= $s['smsCap'] ? 'cap' : 'todo');
    }
    $st = db()->prepare('INSERT INTO radyab_alerts (id, user_id, kind, dedupe, title, body, url, created, read_at, status, push_state, sms_state) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    try {
        $st->execute(array_values($row));
    } catch (PDOException $e) {
        return null; // the same alert was made before (UNIQUE user + dedupe)
    }
    if ($dry) {
        alerts_dry_log(($user['name'] ?? $uid) . ' · ' . (ALERT_EVENTS[$kind] ?? $kind) . ' · ' . $title . ' — ' . $body . ' · راه‌ها: زنگ' . ($ch['push'] ? '، اعلان گوشی' . ($quiet ? ' (بعد از ساعت آرام)' : '') : '') . ($ch['sms'] ? '، پیامک' : ''));
        return $row;
    }
    if ($row['push_state'] === 'todo') { $row['push_state'] = alerts_do_push($row, $s); db()->prepare('UPDATE radyab_alerts SET push_state = ? WHERE id = ?')->execute([$row['push_state'], $row['id']]); }
    if ($row['sms_state'] === 'todo') { $row['sms_state'] = alerts_do_sms($row, $user); db()->prepare('UPDATE radyab_alerts SET sms_state = ? WHERE id = ?')->execute([$row['sms_state'], $row['id']]); }
    return $row;
}

/** After the quiet hours: send what was held (oldest first); what has waited too long is dropped. */
function alerts_release_held(array $s): int {
    alerts_tables();
    if (alerts_is_quiet($s) || $s['dryRun']) return 0;
    $now = now_ms();
    // too old to be useful any more
    db()->prepare("UPDATE radyab_alerts SET push_state = 'expired' WHERE push_state = 'held' AND created < ?")->execute([$now - ALERT_HELD_MAX_MS]);
    db()->prepare("UPDATE radyab_alerts SET sms_state = 'expired' WHERE sms_state = 'held' AND created < ?")->execute([$now - ALERT_HELD_MAX_MS]);
    $st = db()->query("SELECT * FROM radyab_alerts WHERE status = 'new' AND (push_state = 'held' OR sms_state = 'held') ORDER BY created LIMIT 200");
    $users = [];
    $n = 0;
    $t0 = time();
    foreach ($st->fetchAll() as $row) {
        if (time() - $t0 > 40) break; // the rest next minute
        $uid = (string) $row['user_id'];
        $users[$uid] = $users[$uid] ?? user_by_id($uid);
        $u = $users[$uid];
        if ($row['push_state'] === 'held') {
            $state = (!$u || !$u['active']) ? 'none' : (alerts_push_count_today($uid) >= $s['pushCap'] ? 'cap' : alerts_do_push($row, $s));
            db()->prepare('UPDATE radyab_alerts SET push_state = ? WHERE id = ?')->execute([$state, $row['id']]);
            $n++;
        }
        if ($row['sms_state'] === 'held') {
            $state = (!$u || !$u['active']) ? 'none' : (alerts_sms_count_today($uid) >= $s['smsCap'] ? 'cap' : alerts_do_sms($row, $u));
            db()->prepare('UPDATE radyab_alerts SET sms_state = ? WHERE id = ?')->execute([$state, $row['id']]);
            $n++;
        }
    }
    return $n;
}

/** Every active owner. */
function alerts_owners(): array {
    $out = [];
    foreach (users_all() as $u) if ($u['active'] && perm_is_owner($u)) $out[] = $u;
    return $out;
}

/** Owners and managers (the ones who follow the team). */
function alerts_leaders(): array {
    $out = [];
    foreach (users_all() as $u) if ($u['active'] && alerts_team_eligible($u)) $out[] = $u;
    return $out;
}

/** A bell-only message to the owner(s): never a push, never an SMS. Once for the same key. Returns how many rows were made. */
function alerts_to_owner(string $kind, string $dedupe, string $title, string $body, string $url = ''): int {
    $n = 0;
    foreach (alerts_owners() as $u) { try { if (alerts_emit($u, $kind, $dedupe, $title, $body, $url)) $n++; } catch (Throwable $e) { /* best-effort */ } }
    return $n;
}

/**
 * The ONE daily digest of late (uncalled) leads for the owner and the managers: the first late lead of the day makes the row, the
 * next ones of the same day rewrite its text (and make it unread again). No push, no SMS.
 */
function alerts_digest_uncalled(string $leadLine, ?int $now = null): void {
    alerts_tables();
    $now = $now ?? now_ms();
    $day = date('Y-m-d', intdiv($now, 1000));
    $st = kv_get('alert_digest', []);
    if (!is_array($st) || ($st['day'] ?? '') !== $day) $st = ['day' => $day, 'lines' => []];
    if (!in_array($leadLine, $st['lines'], true)) $st['lines'][] = $leadLine;
    kv_set('alert_digest', $st);
    $title = 'خلاصهٔ امروز: ' . fa_num(count($st['lines'])) . ' لید بیش از ' . fa_num(LEAD_ALERT_HOURS) . ' ساعت کاری بی‌تماس';
    $body = implode('، ', array_slice($st['lines'], 0, 12)) . (count($st['lines']) > 12 ? '…' : '');
    foreach (alerts_leaders() as $u) {
        $key = 'digest:uncalled:' . $day;
        if (!alerts_emit($u, 'digest', $key, $title, $body, '#/leads')) {
            db()->prepare("UPDATE radyab_alerts SET title = ?, body = ?, read_at = 0 WHERE user_id = ? AND dedupe = ? AND status = 'new'")->execute([mb_substr($title, 0, 200), $body, (string) $u['id'], $key]);
        }
    }
}

// ---------- finding the events ----------
function alerts_event_user(array $lead, array &$cache): ?array {
    $uid = (string) ($lead['assignedTo'] ?? '') !== '' ? (string) $lead['assignedTo'] : PERM_OWNER_USER;
    if (!array_key_exists($uid, $cache)) {
        $u = user_by_id($uid);
        // who may see ads (and so be told about them): by permission, never by name
        $cache[$uid] = ($u && $u['active'] && (perm_has(user_perms($u), 'market.ads') || perm_has(user_perms($u), 'leads.view'))) ? $u : null;
    }
    return $cache[$uid];
}

/**
 * Who is told about an event of this lead: the assignee (or $base, when the caller knows better) and every owner/manager whose
 * «team» choice is on. One entry for each user, whatever the reasons. [['user' => …, 'team' => bool]]; team = he hears it only
 * as a team member (his title then names the expert).
 */
function alerts_recipients(array $lead, array &$cache, ?array $base = null): array {
    $out = [];
    foreach ($base ?? array_filter([alerts_event_user($lead, $cache)]) as $u) $out[(string) $u['id']] = ['user' => $u, 'team' => false];
    if (!isset($cache['_team'])) {
        $cache['_team'] = [];
        foreach (users_all() as $u) {
            if (!alerts_team_eligible($u) || !alerts_prefs((string) $u['id'])['team']) continue;
            if (perm_has(user_perms($u), 'market.ads') || perm_has(user_perms($u), 'leads.view')) $cache['_team'][] = $u;
        }
    }
    foreach ($cache['_team'] as $u) if (!isset($out[(string) $u['id']])) $out[(string) $u['id']] = ['user' => $u, 'team' => true];
    return array_values($out);
}
/** «[parsa] » for a team member's title; nothing for the assignee himself or a lead without an expert. */
function alerts_team_prefix(array $lead, array $rcpt): string {
    if (empty($rcpt['team'])) return '';
    $n = trim((string) ($lead['assignedToName'] ?? ''));
    if ($n === '' && (string) ($lead['assignedTo'] ?? '') !== '') { $x = user_by_id((string) $lead['assignedTo']); $n = $x ? (string) $x['name'] : ''; }
    return $n !== '' ? '[' . $n . '] ' : '';
}

/** Was any of these alerts (keys) already made for the user (dry ones count)? */
function alerts_has(string $userId, array $keys): bool {
    $st = db()->prepare('SELECT COUNT(*) FROM radyab_alerts WHERE user_id = ? AND dedupe = ?');
    foreach ($keys as $k) { $st->execute([$userId, $k]); if ((int) $st->fetchColumn() > 0) return true; }
    return false;
}

/** The newest and the one before it price of an ad, from its history. */
function alerts_last_prices(array $rec): array {
    $h = array_values(array_filter((array) ($rec['priceHistory'] ?? []), 'is_array'));
    $n = count($h);
    return $n >= 2 ? [(int) ($h[$n - 1]['price'] ?? 0), (int) ($h[$n - 2]['price'] ?? 0), (int) ($h[$n - 1]['t'] ?? 0)] : [0, 0, 0];
}

/**
 * Looks at the open buyer leads and their matches and makes the alerts that are new.
 * Returns how many alerts were made (in a dry run: would be made).
 */
function alerts_scan(array $s): int {
    alerts_tables();
    $now = now_ms();
    $base = (int) kv_get('alert_baseline', 0);
    if (!$base) { kv_set('alert_baseline', $now); return 0; } // the first run only marks «now»
    $matches = lead_matches_all();
    if (!$matches) return 0;
    $users = [];
    $made = 0;
    foreach (leads_all() as $l) {
        if (empty($matches[$l['id']]) || lead_is_closed($l) || !in_array($l['type'] ?? 'buyer', ['buyer', 'trade'], true)) continue;
        $rcpts = alerts_recipients($l, $users);
        if (!$rcpts) continue;
        $m = $matches[$l['id']];
        $name = (string) ($l['name'] ?? '') !== '' ? (string) $l['name'] : 'لید';
        $max = (int) ($l['want']['priceMax'] ?? 0);
        $url = '#/leads?open=' . $l['id'];
        // one alert for each recipient (assignee and team viewers, never twice for one person); true when any was made
        $emitAll = function (string $kind, string $dedupe, string $title, string $body, array $onceKeys = []) use ($rcpts, $l, $url, $s): bool {
            $any = false;
            foreach ($rcpts as $r) {
                if ($onceKeys && alerts_has((string) $r['user']['id'], $onceKeys)) continue;
                if (alerts_emit($r['user'], $kind, $dedupe, alerts_team_prefix($l, $r) . $title, $body, $url, $s)) $any = true;
            }
            return $any;
        };
        $good = array_flip((array) ($m['good'] ?? []));
        foreach (array_slice((array) ($m['tokens'] ?? []), 0, 60) as $t) {
            if (!is_string($t)) continue;
            $rec = load_ad($t);
            if (!$rec || empty($rec['post'])) continue;
            $p = $rec['post'];
            $label = (string) ($p['title'] ?? 'آگهی') . ' · ' . fa_price($p['price'] ?? null) . ' تومان';
            if (!empty($rec['removed'])) {
                if ((int) $rec['removed'] > $base && $now - (int) $rec['removed'] < 2 * 86400000 && $emitAll('sold', "sold:{$l['id']}:$t", 'آگهی فروخته شد', "$label — برای $name")) $made++;
                continue;
            }
            // «a new fit» is told once per ad, as an ordinary fit or as a special offer, never as both
            // (a later price drop into the special range is a price_drop, not a second «new»)
            if (isset($good[$t]) && (int) ($rec['firstSeenAt'] ?? 0) > $base && $now - (int) $rec['firstSeenAt'] < 2 * 86400000) {
                $price = (int) ($p['price'] ?? 0);
                $special = $max > 0 && $price > 0 && $price <= $max * (1 - $s['specialPct'] / 100);
                $kind = $special ? 'special' : 'ad_match';
                if ($emitAll($kind, "$kind:{$l['id']}:$t", $special ? 'پیشنهاد ویژه' : 'آگهی تازه جور شد', "$label — برای $name", ["ad_match:{$l['id']}:$t", "special:{$l['id']}:$t"])) $made++;
            }
            [$cur, $prev, $at] = alerts_last_prices($rec);
            if ($prev > 0 && $cur > 0 && $cur < $prev && $at > $base && $now - $at < 2 * 86400000) {
                if ($emitAll('price_drop', "price_drop:{$l['id']}:$t:$cur", 'کاهش قیمت', "$label (قبلاً " . fa_price($prev) . ") — برای $name")) $made++;
            }
        }
    }
    return $made;
}

/** Cron, every minute: new alerts, the held ones after the quiet hours, the phone queue, the cleanup. */
function alerts_tick(): array {
    $s = alerts_settings();
    $made = alerts_scan($s);
    $released = alerts_release_held($s);
    [$sent, $left] = $s['dryRun'] ? [0, 0] : push_queue_flush($s['relay']);
    if (mt_rand(1, 60) === 1) {
        db()->prepare('DELETE FROM radyab_alerts WHERE created < ?')->execute([now_ms() - ALERT_KEEP_MS]);
    }
    return ['made' => $made, 'released' => $released, 'pushed' => $sent, 'queued' => $left, 'dry' => $s['dryRun']];
}

// ---------- the API (every route needs a signed-in user; the settings need settings.manage: routes.php) ----------
function alerts_route(string $path, string $method): void {
    $me = perm_user();
    if (!$me) json_out(401, ['error' => 'ورود لازم است.']);
    $uid = (string) $me['id'];
    $b = $method === 'POST' ? body_json(20000) : [];
    if ($path === '/alerts' && $method === 'GET') json_out(200, alerts_list($uid, (int) ($_GET['limit'] ?? 30), ['kind' => (string) ($_GET['kind'] ?? ''), 'unread' => !empty($_GET['unread']), 'offset' => (int) ($_GET['offset'] ?? 0)]) + ['kinds' => ALERT_EVENTS]);
    if ($path === '/alerts/read' && $method === 'POST') { alerts_mark_read($uid, !empty($b['all']) ? 'all' : ($b['ids'] ?? []), !array_key_exists('read', $b) || !empty($b['read'])); json_out(200, ['ok' => true, 'unread' => alerts_list($uid, 1)['unread']]); }
    if ($path === '/alerts/delete' && $method === 'POST') { $n = alerts_hide($uid, !empty($b['read']) ? 'read' : ($b['ids'] ?? [])); json_out(200, ['ok' => true, 'hidden' => $n, 'unread' => alerts_list($uid, 1)['unread']]); }
    if ($path === '/alerts/prefs') {
        if ($method === 'POST') alerts_prefs_save($uid, $b);
        $subs = array_map(function ($r) { return ['id' => $r['id'], 'ua' => $r['ua'], 'at' => (int) $r['created'], 'lastOk' => (int) $r['last_ok']]; }, push_subs_of($uid));
        $s = alerts_settings();
        json_out(200, ['prefs' => alerts_prefs($uid), 'subs' => $subs, 'events' => ALERT_EVENTS, 'dryRun' => $s['dryRun'], 'quiet' => $s['quiet'],
            'hasPhone' => (string) $me['phone'] !== '', 'smsReady' => ct_sms_ready(), 'pushAvailable' => function_exists('openssl_pkey_derive') && function_exists('curl_init'),
            'publicKey' => (function_exists('openssl_pkey_derive') ? push_vapid()['public'] : '')]);
    }
    if ($path === '/alerts/subscribe' && $method === 'POST') {
        try { $id = push_subscribe($uid, is_array($b['subscription'] ?? null) ? $b['subscription'] : [], (string) ($_SERVER['HTTP_USER_AGENT'] ?? '')); }
        catch (InvalidArgumentException $e) { json_out(400, ['error' => $e->getMessage()]); }
        json_out(200, ['ok' => true, 'id' => $id]);
    }
    if ($path === '/alerts/unsubscribe' && $method === 'POST') { push_unsubscribe($uid, (string) ($b['id'] ?? '')); json_out(200, ['ok' => true]); }
    if ($path === '/alerts/test' && $method === 'POST') {
        // the one send that ignores the dry run and the quiet hours: the user asked for it, to their own devices
        $s = alerts_settings();
        $row = alerts_emit($me, 'test', 'test:' . rand_id(6), 'اعلان آزمایشی ردیاب', 'اگر این را روی گوشی می‌بینید، اعلان‌ها کار می‌کنند.', '#/settings?tab=alerts', array_merge($s, ['dryRun' => false, 'quiet' => ['enabled' => false, 'from' => 0, 'to' => 0]]), true);
        $subs = push_subs_of($uid);
        json_out(200, ['ok' => true, 'devices' => count($subs), 'push' => $row ? $row['push_state'] : '', 'note' => $subs ? '' : 'هنوز گوشی‌ای ثبت نشده؛ فقط زنگ پنل پر شد.']);
    }
    if ($path === '/alerts/settings') {
        if (!radyab_can('settings.manage')) json_out(403, ['error' => 'برای این کار مجوز ندارید.']);
        if ($method === 'POST') { alerts_settings_save($b); act_log('alerts_settings', '', ''); }
        push_tables();
        json_out(200, ['settings' => alerts_settings(), 'dryLog' => alerts_dry_log(), 'subs' => (int) db()->query('SELECT COUNT(*) FROM radyab_push_subs')->fetchColumn(), 'queue' => (int) db()->query('SELECT COUNT(*) FROM radyab_push_queue')->fetchColumn()]);
    }
    json_out(404, ['error' => 'not found']);
}
