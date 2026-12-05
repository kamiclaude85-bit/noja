<?php
/*
 * The activity log: who did what, when, from which device. Written on the server (so it cannot be
 * bypassed from the browser) and never allowed to stop the work it records: every failure here is silent.
 *   - edits of one field of one thing in a row (auto-save while typing) become one row: «first value → last value»
 *   - 90 days are kept
 *   - phone numbers never enter the log (they are cut out of every text before it is saved)
 */
declare(strict_types=1);

if (!defined('RADYAB')) { http_response_code(403); exit('Forbidden'); }

const ACT_KEEP_DAYS = 90;
const ACT_MERGE_MS = 180000;

function act_device(): string {
    return preg_match('/Mobi|Android|iPhone|iPad/i', (string) ($_SERVER['HTTP_USER_AGENT'] ?? '')) ? 'گوشی' : 'کامپیوتر';
}

/** A text for the log: the phone numbers and long numbers cut out, shortened. */
function act_clean($s, int $max = 200): string {
    $s = (string) $s;
    $s = strtr($s, ['۰' => '0', '۱' => '1', '۲' => '2', '۳' => '3', '۴' => '4', '۵' => '5', '۶' => '6', '۷' => '7', '۸' => '8', '۹' => '9']);
    $s = preg_replace('~(?<!\d)(?:\+?98|0098|0)?[\s-]?9(?:[\s-]?\d){9}(?!\d)~', '[شماره]', $s) ?? $s;
    $s = preg_replace('~(?<!\d)\d{8,}(?!\d)~', '[عدد]', $s) ?? $s;
    $s = trim(preg_replace('~\s+~u', ' ', $s) ?? $s);
    return mb_substr($s, 0, $max);
}

/**
 * One event. $mergeField: an edit of one field; if the same user changed the same field of the same
 * target in the last 3 minutes, that row is updated (the first old value stays; if the value is back
 * to it, the row goes). Never throws.
 */
function act_log(string $action, string $target = '', string $detail = '', ?string $mergeField = null, $old = null, $new = null, ?array $actor = null): void {
    try {
        perm_tables();
        $actor = $actor ?? perm_actor();
        $now = now_ms();
        $target = act_clean($target, 180);
        $pdo = db();
        if ($mergeField !== null) {
            $old = act_clean($old, 120);
            $new = act_clean($new, 120);
            $st = $pdo->prepare('SELECT id, detail FROM radyab_log WHERE actor_id = ? AND action = ? AND target = ? AND at >= ? AND detail LIKE ? ORDER BY id DESC LIMIT 1');
            $st->execute([$actor['id'], $action, $target, $now - ACT_MERGE_MS, $mergeField . ': %']);
            $prev = $st->fetch();
            if ($prev) {
                $parts = explode(' → ', mb_substr((string) $prev['detail'], mb_strlen($mergeField) + 2), 2);
                $first = trim($parts[0] ?? '');
                if ($first === $new) { $pdo->prepare('DELETE FROM radyab_log WHERE id = ?')->execute([(int) $prev['id']]); return; }
                $pdo->prepare('UPDATE radyab_log SET detail = ?, at = ? WHERE id = ?')->execute([mb_substr($mergeField . ': ' . $first . ' → ' . $new, 0, 400), $now, (int) $prev['id']]);
                return;
            }
            $detail = $mergeField . ': ' . $old . ' → ' . $new;
        }
        $pdo->prepare('INSERT INTO radyab_log (at, actor_id, actor_name, action, target, detail, device) VALUES (?, ?, ?, ?, ?, ?, ?)')
            ->execute([$now, $actor['id'], mb_substr($actor['name'], 0, 80), mb_substr($action, 0, 30), $target, act_clean($detail, 400), act_device()]);
        act_purge(false);
    } catch (Throwable $e) { /* silent */ }
}

function act_purge(bool $force): int {
    try {
        $now = now_ms();
        if (!$force && $now - (int) kv_get('act_purged_at', 0) < 3600000) return 0;
        kv_set('act_purged_at', $now);
        $st = db()->prepare('DELETE FROM radyab_log WHERE at < ?');
        $st->execute([$now - ACT_KEEP_DAYS * 86400000]);
        return $st->rowCount();
    } catch (Throwable $e) { return 0; }
}

/** The rows, newest first. $q: actor (id), action, q (text), from/to (ms), limit. */
function act_list(array $q = []): array {
    perm_tables();
    $where = []; $args = [];
    if (!empty($q['actor'])) { $where[] = 'actor_id = ?'; $args[] = (string) $q['actor']; }
    if (!empty($q['action'])) { $where[] = 'action = ?'; $args[] = (string) $q['action']; }
    if (!empty($q['from'])) { $where[] = 'at >= ?'; $args[] = (int) $q['from']; }
    if (!empty($q['to'])) { $where[] = 'at <= ?'; $args[] = (int) $q['to']; }
    if (!empty($q['q'])) { $where[] = '(target LIKE ? OR detail LIKE ?)'; $like = '%' . str_replace(['%', '_'], ['\\%', '\\_'], (string) $q['q']) . '%'; $args[] = $like; $args[] = $like; }
    $limit = max(1, min(500, (int) ($q['limit'] ?? 200)));
    $st = db()->prepare('SELECT id, at, actor_id, actor_name, action, target, detail, device FROM radyab_log' . ($where ? ' WHERE ' . implode(' AND ', $where) : '') . ' ORDER BY id DESC LIMIT ' . $limit);
    $st->execute($args);
    return ['log' => $st->fetchAll(), 'keepDays' => ACT_KEEP_DAYS];
}
