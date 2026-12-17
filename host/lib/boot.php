<?php
/*
 * Radyab online panel — shared setup: config, database, JSON helpers, sign-in.
 * Works on PHP 7.4+ with MySQL/MariaDB (host) or SQLite (local tests).
 * Separate database/tables from Noja: nothing here touches Noja's data.
 */
declare(strict_types=1);

if (!defined('RADYAB')) { http_response_code(403); exit('Forbidden'); }

const RADYAB_ROOT = __DIR__ . '/..';
// The bot checks in every ~20 s. A slow connection can skip a few check-ins, so the panel says
// «ربات خاموش» only after 3 minutes without one (the PC is really off or offline by then).
const BOT_ONLINE_SECONDS = 180;
const RUNS_KEEP = 30;

date_default_timezone_set('Asia/Tehran');

function radyab_configured(): bool { return is_file(RADYAB_ROOT . '/config.php'); }

/** Closes a data folder to the web with its own .htaccess when it has none (the host's main .htaccess is the first lock). Never throws: it must not break the panel. */
function radyab_guard_dir(string $dir): void {
    try {
        if (!is_dir($dir) || is_file($dir . '/.htaccess')) return;
        @file_put_contents($dir . '/.htaccess', "# Never served to browsers
Require all denied
<IfModule !mod_authz_core.c>
  Deny from all
</IfModule>
");
    } catch (Throwable $e) { /* a read-only folder: the main .htaccess still holds */ }
}

function radyab_config(): void {
    static $loaded = false;
    if ($loaded) return;
    if (!radyab_configured()) { json_out(503, ['error' => 'ردیاب هنوز راه‌اندازی نشده است.', 'setup' => true]); }
    require RADYAB_ROOT . '/config.php';
    foreach (['data', 'data/backups', 'data/update_backups', 'data/sessions', 'data/archive-cache'] as $g) radyab_guard_dir(RADYAB_ROOT . '/' . $g);
    $loaded = true;
}

function db(): PDO {
    static $pdo = null;
    if ($pdo) return $pdo;
    radyab_config();
    if (RADYAB_DB_DRIVER === 'sqlite') {
        $pdo = new PDO('sqlite:' . RADYAB_DB_SQLITE);
        // The panel and the bot's check-ins can write at the same moment: wait instead of failing.
        $pdo->exec('PRAGMA busy_timeout = 8000');
        $pdo->exec('PRAGMA journal_mode = WAL');
        $pdo->exec('PRAGMA synchronous = NORMAL'); // safe with WAL; far fewer disk syncs per write
    } else {
        $pdo = new PDO('mysql:host=' . RADYAB_DB_HOST . ';dbname=' . RADYAB_DB_NAME . ';charset=utf8mb4', RADYAB_DB_USER, RADYAB_DB_PASS);
    }
    $pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
    $pdo->setAttribute(PDO::ATTR_DEFAULT_FETCH_MODE, PDO::FETCH_ASSOC);
    return $pdo;
}

/** Create the tables (safe to run again). */
function radyab_schema(PDO $pdo, string $driver): void {
    $text = $driver === 'sqlite' ? 'TEXT' : 'LONGTEXT';
    $engine = $driver === 'sqlite' ? '' : ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';
    $pdo->exec("CREATE TABLE IF NOT EXISTS radyab_kv (k VARCHAR(64) PRIMARY KEY, v $text NOT NULL)$engine");
    // One row per ad: the whole record as JSON; seq = last change (any), crm_seq = last follow-up change.
    $pdo->exec("CREATE TABLE IF NOT EXISTS radyab_ads (token VARCHAR(32) PRIMARY KEY, rec $text NOT NULL, seq BIGINT NOT NULL DEFAULT 0, crm_seq BIGINT NOT NULL DEFAULT 0)$engine");
    // the delta (seq) and the bot's follow-up check (crm_seq) read by these: without an index each is a full scan of every ad
    foreach (['seq', 'crm_seq'] as $col) {
        try { $pdo->exec('CREATE INDEX ' . ($driver === 'sqlite' ? 'IF NOT EXISTS ' : '') . "radyab_ads_$col ON radyab_ads ($col)"); } catch (Throwable $e) { /* there */ }
    }
    $pdo->exec("CREATE TABLE IF NOT EXISTS radyab_runs (id VARCHAR(64) PRIMARY KEY, data $text NOT NULL, summary $text NOT NULL, created BIGINT NOT NULL)$engine");
    // «پیگیری لید»: one row per lead (lib/leads.php); version: for two people writing at once
    $pdo->exec("CREATE TABLE IF NOT EXISTS radyab_leads (id VARCHAR(32) PRIMARY KEY, rec $text NOT NULL, version INT NOT NULL DEFAULT 1, seq BIGINT NOT NULL DEFAULT 0, phone VARCHAR(16) NOT NULL DEFAULT '', created BIGINT NOT NULL DEFAULT 0)$engine");
    $pdo->exec("CREATE TABLE IF NOT EXISTS radyab_lead_matches (id VARCHAR(32) PRIMARY KEY, data $text NOT NULL, at BIGINT NOT NULL DEFAULT 0)$engine");
    $pdo->exec("CREATE TABLE IF NOT EXISTS radyab_queue (id VARCHAR(16) PRIMARY KEY, kind VARCHAR(16) NOT NULL, body $text NOT NULL, created BIGINT NOT NULL, taken BIGINT NOT NULL DEFAULT 0)$engine");
}

// ---------- small helpers ----------
function now_ms(): int { return (int) round(microtime(true) * 1000); }

function json_out(int $code, $body): void {
    http_response_code($code);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    echo json_encode($body, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

function body_json(int $limit = 50000000) {
    $raw = file_get_contents('php://input', false, null, 0, $limit);
    if ($raw === '' || $raw === false) return [];
    $j = json_decode($raw, true);
    if (!is_array($j)) json_out(400, ['error' => 'درخواست نامعتبر']);
    return $j;
}

function jenc($v): string { return json_encode($v, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES); }
/** One line in the error log when a request/cron run peaked above 64 MB (so a leak shows before it kills a request). */
function mem_guard(string $where): void {
    $peak = memory_get_peak_usage();
    if ($peak > 64 * 1048576) error_log(sprintf('radyab memory: %s peak %.1f MB (limit %s)', $where, $peak / 1048576, ini_get('memory_limit')));
}
function jdec(?string $s) { return $s === null ? null : json_decode($s, true); }

function kv_get(string $k, $default = null) {
    $st = db()->prepare('SELECT v FROM radyab_kv WHERE k = ?');
    $st->execute([$k]);
    $v = $st->fetchColumn();
    return $v === false ? $default : jdec($v);
}

function kv_set(string $k, $v): void {
    db()->prepare('REPLACE INTO radyab_kv (k, v) VALUES (?, ?)')->execute([$k, jenc($v)]);
}

/** The manager dashboard's numbers are cached in kv; whatever they are made of changed: the next read rebuilds them. */
function dash_cache_drop(): void {
    try { db()->exec("DELETE FROM radyab_kv WHERE k = 'dash_manager'"); } catch (Throwable $e) { /* the 5-minute limit still ends it */ }
}

/** Global change counter (the panel asks «anything new since version X?»). */
function next_seq(): int {
    // one atomic statement: two requests at the same moment never get the same number
    $pdo = db();
    $mysql = RADYAB_DB_DRIVER !== 'sqlite';
    $pdo->exec($mysql ? "INSERT IGNORE INTO radyab_kv (k, v) VALUES ('seq', '0')" : "INSERT OR IGNORE INTO radyab_kv (k, v) VALUES ('seq', '0')");
    if ($mysql) {
        $pdo->exec("UPDATE radyab_kv SET v = LAST_INSERT_ID(CAST(v AS SIGNED) + 1) WHERE k = 'seq'");
        return (int) $pdo->query('SELECT LAST_INSERT_ID()')->fetchColumn();
    }
    $ver = (string) $pdo->query('SELECT sqlite_version()')->fetchColumn();
    if (version_compare($ver, '3.35.0', '>=')) {
        $n = $pdo->query("UPDATE radyab_kv SET v = CAST(v AS INTEGER) + 1 WHERE k = 'seq' RETURNING v")->fetchColumn();
        return (int) $n;
    }
    $pdo->exec("UPDATE radyab_kv SET v = CAST(v AS INTEGER) + 1 WHERE k = 'seq'");
    return (int) kv_get('seq', 0);
}

function rand_id(int $bytes = 6): string { return bin2hex(random_bytes($bytes)); }

// ---------- sign-in (one user; password chosen by the owner in setup.php) ----------
function session_start_safe(): void {
    if (session_status() === PHP_SESSION_ACTIVE) return;
    session_name('radyab_s');
    // 90 days, sliding: every request re-sends the cookie with a fresh expiry. The session files live in our own folder so
    // the host's shared garbage collector (default 24 minutes) cannot delete them early.
    $life = 60 * 60 * 24 * 90;
    session_set_cookie_params([
        'lifetime' => $life, 'path' => '/', 'httponly' => true, 'samesite' => 'Lax',
        'secure' => !empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off',
    ]);
    $dir = RADYAB_ROOT . '/data/sessions';
    if (!is_dir($dir)) @mkdir($dir, 0700, true);
    if (is_dir($dir) && is_writable($dir)) {
        if (!is_file($dir . '/.htaccess')) @file_put_contents($dir . '/.htaccess', "Require all denied\nDeny from all\n");
        session_save_path($dir);
    }
    ini_set('session.gc_maxlifetime', (string) $life);
    session_start();
    if (session_status() === PHP_SESSION_ACTIVE && !headers_sent()) {
        setcookie(session_name(), session_id(), [
            'expires' => time() + $life, 'path' => '/', 'httponly' => true, 'samesite' => 'Lax',
            'secure' => !empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off',
        ]);
    }
}

function require_user(): void {
    session_start_safe();
    if (empty($_SESSION['radyab_user'])) json_out(401, ['error' => 'وارد نشده‌اید']);
    // the user is read from the database at every request: a disabled user or a changed role counts at once
    $u = perm_user();
    if (!$u) { $_SESSION = []; session_destroy(); json_out(401, ['error' => 'وارد نشده‌اید']); }
    // «خروج از همهٔ دستگاه‌ها» or a changed password: a session of an older version of this user is over
    if (!perm_session_current($u, $_SESSION)) { $_SESSION = []; session_destroy(); json_out(401, ['error' => 'وارد نشده‌اید']); }
    // update.php (which loads none of this) reads the permissions from the session: kept in step here
    session_login($u, $u['perms']);
    perm_touch($u);
    // the anti-forgery token of this session (the same key update.php uses); sent back as X-CSRF-Token
    if (empty($_SESSION['radyab_csrf']) || !is_string($_SESSION['radyab_csrf'])) $_SESSION['radyab_csrf'] = bin2hex(random_bytes(16));
    session_write_close();
}

/** (radyab_can() is in lib/perm.php.) A route that needs a permission, checked again where it matters. */
function require_perm(string $perm): void {
    require_user();
    if (!radyab_can($perm)) json_out(403, ['error' => 'برای این کار مجوز ندارید.']);
}

/** The PC bot authenticates with the key shown at setup (header X-Radyab-Key). */
function require_bot(): void {
    radyab_config();
    $key = $_SERVER['HTTP_X_RADYAB_KEY'] ?? '';
    if (!is_string($key) || $key === '' || !hash_equals(RADYAB_BOT_KEY, $key)) json_out(403, ['error' => 'کلید ربات درست نیست.']);
}

// the error log (lib/errors.php): PHP's own errors are saved from here on
require_once __DIR__ . '/errors.php';
err_register();
// users, roles, the activity log, and the rule of every route (deny by default)
require_once __DIR__ . '/perm.php';
require_once __DIR__ . '/activity.php';
require_once __DIR__ . '/routes.php';
require_once __DIR__ . '/users.php';
