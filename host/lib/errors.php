<?php
/*
 * Error log of the online panel: PHP errors on the host, errors in the browser, and errors of the
 * PC bot (sent with its sync). Saved with source, message, file and line, the user and the time;
 * the same error is one row (count, first and last time). Kept 90 days.
 *
 * Privacy: a phone number, an ad token, the bot's key, a session id, an e-mail address and any long
 * secret-looking string are removed from the message before it is saved. The body of a request and its
 * context are never saved (that is where a lead's name could come from), and an error from the leads
 * code keeps only its kind. Logging never stops the work it belongs to: everything here is silent.
 * (src/errlog.js does the same cleaning on the bot.)
 */
declare(strict_types=1);

if (!defined('RADYAB')) { http_response_code(403); exit('Forbidden'); }

const ERR_KEEP_DAYS = 90;
const ERR_ALERT_AT = 10;          // the same error this many times in an hour: one message (at most one a day per error, in the owner's bell)
const ERR_MSG_MAX = 300;
const ERR_SOURCES = ['php', 'browser', 'bot'];
// code that handles leads: its messages may carry a lead's words, so only their kind is kept
const ERR_LEAD_FILES = ['leads.php', 'leads.js', 'leads-page.js', 'leadparse.js', 'leadmatch.js', 'leadbot.js', 'xlsx.js'];

function err_digits(string $s): string {
    return strtr($s, ['۰' => '0', '۱' => '1', '۲' => '2', '۳' => '3', '۴' => '4', '۵' => '5', '۶' => '6', '۷' => '7', '۸' => '8', '۹' => '9',
        '٠' => '0', '١' => '1', '٢' => '2', '٣' => '3', '٤' => '4', '٥' => '5', '٦' => '6', '٧' => '7', '٨' => '8', '٩' => '9']);
}

/** The message without anything private. */
function err_scrub(string $s): string {
    $s = err_digits($s);
    $s = preg_replace('~[\w.+-]+@[\w-]+(?:\.[\w-]+)+~u', '[ایمیل]', $s) ?? $s;
    $s = preg_replace('~(?<![\w])(?:(?:authorization|bearer)\s+[^\s,;]{3,}|(?:x-radyab-key|token|key|pass(?:word)?|secret|cookie|phpsessid)\s*[=:]\s*[^\s,;]+)~iu', '[محرمانه]', $s) ?? $s;
    $s = preg_replace('~rk_[A-Za-z0-9]{6,}~', '[کلید]', $s) ?? $s;
    $s = preg_replace('~/v/[A-Za-z0-9_-]+~', '/v/[آگهی]', $s) ?? $s;
    $s = preg_replace('~(?<!\d)(?:\+?98|0098|0)?[\s-]?9(?:[\s-]?\d){9}(?!\d)~', '[شماره]', $s) ?? $s;
    $s = preg_replace('~(?<!\d)\d{10,}(?!\d)~', '[عدد]', $s) ?? $s;
    // an ad token or a session id: a long word of letters and digits (or a very long one)
    $s = preg_replace('~\b(?=\w*\d)(?=\w*[A-Za-z])[\w-]{8,40}\b~', '[شناسه]', $s) ?? $s;
    $s = preg_replace('~[A-Za-z0-9_+/=-]{40,}~', '[شناسه]', $s) ?? $s;
    $s = trim(preg_replace('~\s+~u', ' ', $s) ?? $s);
    return mb_substr($s, 0, ERR_MSG_MAX);
}

/** The file name only (never the folders of the host), and the line. */
function err_path(string $p): string {
    $p = str_replace('\\', '/', $p);
    $p = preg_replace('~[?#].*$~', '', $p) ?? $p;
    return mb_substr(basename($p), 0, 80);
}

function err_table(): void {
    static $done = false;
    if ($done) return;
    $sqlite = RADYAB_DB_DRIVER === 'sqlite';
    $text = $sqlite ? 'TEXT' : 'LONGTEXT';
    $id = $sqlite ? 'INTEGER PRIMARY KEY AUTOINCREMENT' : 'BIGINT AUTO_INCREMENT PRIMARY KEY';
    $engine = $sqlite ? '' : ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';
    db()->exec("CREATE TABLE IF NOT EXISTS radyab_errors (id $id, fp VARCHAR(40) NOT NULL, source VARCHAR(8) NOT NULL, message $text NOT NULL, path VARCHAR(80) NOT NULL DEFAULT '', line INT NOT NULL DEFAULT 0, user VARCHAR(80) NOT NULL DEFAULT '', n INT NOT NULL DEFAULT 1, first_at BIGINT NOT NULL, last_at BIGINT NOT NULL, hour_at BIGINT NOT NULL DEFAULT 0, hour_n INT NOT NULL DEFAULT 0, alerted_at BIGINT NOT NULL DEFAULT 0)$engine");
    // MySQL: an index on the fingerprint (SQLite has no cheap IF NOT EXISTS for it on old versions; the table is small)
    try { db()->exec('CREATE UNIQUE INDEX ' . ($sqlite ? 'IF NOT EXISTS ' : '') . 'radyab_errors_fp ON radyab_errors (fp)'); } catch (Throwable $e) { /* already there */ }
    $done = true;
}

/**
 * One error. Never throws. $source: php | browser | bot. Returns the row's count, or 0 when it was not saved.
 */
function err_record(string $source, string $message, string $path = '', int $line = 0, string $user = ''): int {
    static $busy = false;
    if ($busy || !in_array($source, ERR_SOURCES, true)) return 0;
    $busy = true;
    try {
        $file = err_path($path);
        $leads = in_array($file, ERR_LEAD_FILES, true);
        if ($leads) {
            // a lead's own words must not reach the log: only the kind of the error
            $kind = preg_match('~^\s*([A-Za-z\\\\]*(?:Error|Exception))~', $message, $m) ? $m[1] : 'خطا';
            $msg = $kind . ' (در بخش لیدها)';
        } else {
            $msg = err_scrub($message);
        }
        if ($msg === '') return 0;
        $user = mb_substr(err_scrub($user), 0, 80);
        $fp = substr(sha1($source . '|' . preg_replace('~\d+~', '#', $msg) . '|' . $file), 0, 40);
        $now = now_ms();
        err_table();
        $pdo = db();
        $row = $pdo->prepare('SELECT id, n, hour_at, hour_n, alerted_at FROM radyab_errors WHERE fp = ?');
        $row->execute([$fp]);
        $r = $row->fetch();
        if ($r) {
            $hourAt = (int) $r['hour_at']; $hourN = (int) $r['hour_n'];
            if ($now - $hourAt >= 3600000) { $hourAt = $now; $hourN = 1; } else { $hourN++; }
            $n = (int) $r['n'] + 1;
            $pdo->prepare('UPDATE radyab_errors SET n = ?, last_at = ?, hour_at = ?, hour_n = ?, user = ? WHERE id = ?')
                ->execute([$n, $now, $hourAt, $hourN, $user !== '' ? $user : '', (int) $r['id']]);
            err_alert($fp, $msg, $source, $n, $hourN, (int) $r['alerted_at'], (int) $r['id']);
            return $n;
        }
        $pdo->prepare('INSERT INTO radyab_errors (fp, source, message, path, line, user, n, first_at, last_at, hour_at, hour_n) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, 1)')
            ->execute([$fp, $source, $msg, $file, max(0, $line), $user, $now, $now, $now]);
        err_purge(false);
        return 1;
    } catch (Throwable $e) {
        // the database itself may be what failed: keep a line in a file instead (no message text with private data: it is cleaned too)
        try {
            @file_put_contents(RADYAB_ROOT . '/data/errors.jsonl', json_encode(['at' => time(), 'source' => $source, 'message' => err_scrub($message), 'path' => err_path($path), 'line' => $line], JSON_UNESCAPED_UNICODE) . "\n", FILE_APPEND);
        } catch (Throwable $e2) { /* silent */ }
        return 0;
    } finally {
        $busy = false;
    }
}

/** The same error ERR_ALERT_AT times in an hour: one bell message to the owner, at most one a day for that error, with the count. */
function err_alert(string $fp, string $msg, string $source, int $total, int $hourN, int $alertedAt, int $id): void {
    $now = now_ms();
    if ($hourN < ERR_ALERT_AT || $now - $alertedAt < 86400000) return;
    db()->prepare('UPDATE radyab_errors SET alerted_at = ? WHERE id = ?')->execute([$now, $id]);
    $text = "⚠️ خطای تکراری در ردیاب: «" . mb_substr($msg, 0, 120) . '» — ' . strtr((string) $hourN, ['0' => '۰', '1' => '۱', '2' => '۲', '3' => '۳', '4' => '۴', '5' => '۵', '6' => '۶', '7' => '۷', '8' => '۸', '9' => '۹'])
        . ' بار در یک ساعت (جمعاً ' . strtr((string) $total, ['0' => '۰', '1' => '۱', '2' => '۲', '3' => '۳', '4' => '۴', '5' => '۵', '6' => '۶', '7' => '۷', '8' => '۸', '9' => '۹']) . ').';
    $log = kv_get('err_alerts', []) ?: [];
    $log[] = ['fp' => $fp, 'at' => $now, 'n' => $hourN, 'total' => $total, 'source' => $source, 'text' => $text];
    kv_set('err_alerts', array_slice($log, -30));
    try {
        // the owner's bell (once a day for the same error; the key carries the day), never an SMS
        if (!function_exists('alerts_to_owner')) require_once __DIR__ . '/alerts.php';
        alerts_to_owner('system', 'err:' . $fp . ':' . date('Y-m-d', intdiv($now, 1000)), '⚠️ خطای تکراری در ردیاب', $text, '#/errors');
    } catch (Throwable $e) { /* silent */ }
}

/** Rows older than 90 days go (at most once an hour unless $force). */
function err_purge(bool $force): int {
    try {
        $now = now_ms();
        if (!$force && $now - (int) kv_get('err_purged_at', 0) < 3600000) return 0;
        kv_set('err_purged_at', $now);
        err_table();
        $st = db()->prepare('DELETE FROM radyab_errors WHERE last_at < ?');
        $st->execute([$now - ERR_KEEP_DAYS * 86400000]);
        return $st->rowCount();
    } catch (Throwable $e) { return 0; }
}

/** The grouped list, newest first. $q: source, q (text), limit. */
function err_list(array $q = []): array {
    err_table();
    $where = []; $args = [];
    if (!empty($q['source']) && in_array($q['source'], ERR_SOURCES, true)) { $where[] = 'source = ?'; $args[] = $q['source']; }
    if (!empty($q['q'])) { $where[] = 'message LIKE ?'; $args[] = '%' . str_replace(['%', '_'], ['\\%', '\\_'], (string) $q['q']) . '%'; }
    $limit = max(1, min(500, (int) ($q['limit'] ?? 200)));
    $st = db()->prepare('SELECT id, source, message, path, line, user, n, first_at, last_at FROM radyab_errors' . ($where ? ' WHERE ' . implode(' AND ', $where) : '') . ' ORDER BY last_at DESC LIMIT ' . $limit);
    $st->execute($args);
    $rows = $st->fetchAll();
    $count = (int) db()->query('SELECT COUNT(*) FROM radyab_errors')->fetchColumn();
    return ['errors' => $rows, 'total' => $count, 'keepDays' => ERR_KEEP_DAYS];
}

function err_clear(): void { err_table(); db()->exec('DELETE FROM radyab_errors'); }

// ---------- PHP's own errors ----------
function err_current_user(): string { return (string) ($_SESSION['radyab_user'] ?? ''); }

function err_register(): void {
    static $on = false;
    if ($on) return;
    $on = true;
    set_error_handler(function (int $no, string $str, string $file = '', int $line = 0): bool {
        if (!(error_reporting() & $no)) return false; // «@» in front: not an error
        if (in_array($no, [E_NOTICE, E_USER_NOTICE, E_DEPRECATED, E_USER_DEPRECATED, E_STRICT], true)) return false;
        err_record('php', $str, $file, $line, err_current_user());
        return false; // PHP's own handling goes on
    });
    register_shutdown_function(function (): void {
        $e = error_get_last();
        if ($e && in_array($e['type'], [E_ERROR, E_PARSE, E_CORE_ERROR, E_COMPILE_ERROR, E_RECOVERABLE_ERROR], true)) {
            err_record('php', $e['message'], $e['file'], (int) $e['line'], err_current_user());
        }
    });
}
