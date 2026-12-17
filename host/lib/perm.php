<?php
/*
 * Users, roles and permissions of the online panel (modelled on Noja's permissions.php, written for Radyab).
 *
 *   permission = resource × action («leads.edit»): defined here; nobody edits them
 *   role       = a named set of permissions: the owner (everything), the ready roles, and your own
 *   user       = a person with one role; a temporary password that must be changed; a lock after failed
 *                tries (per user and per address, never one lock for everybody)
 *
 * Everything is enforced on the server: routes.php says which permission each route needs and refuses
 * what has none (deny by default); the lead code filters and masks its answers (leads.php).
 * The permissions travel in the session so that update.php (which loads none of this) can read them.
 */
declare(strict_types=1);

if (!defined('RADYAB')) { http_response_code(403); exit('Forbidden'); }

const PERM_OWNER_ROLE = 'owner';
const PERM_OWNER_USER = 'owner'; // the id of the first user: the leads made before users existed are assigned to it
const LOGIN_USER_FAILS = 5;      // wrong passwords for one user name ...
const LOGIN_IP_FAILS = 20;       // ... or from one address, within the window, lock it
const LOGIN_WINDOW_MS = 15 * 60000;
const PERM_ONLINE_MS = 5 * 60000;

/** The permissions: key => [title, group]. */
function perm_catalog(): array {
    return [
        'dash.view'       => ['دیدن پیشخوان', 'پیشخوان'],
        'leads.view'      => ['دیدن لیدها', 'لیدها'],
        'leads.add'       => ['ثبت لید تازه', 'لیدها'],
        'leads.edit'      => ['ویرایش و پیگیری لیدها', 'لیدها'],
        'leads.delete'    => ['حذف لید', 'لیدها'],
        'leads.own_only'  => ['فقط لیدهای خودش را ببیند و بتواند تغییر دهد', 'لیدها'],
        'leads.assign'    => ['واگذاری لید به کاربر دیگر', 'لیدها'],
        'leads.phone_full'=> ['دیدن شمارهٔ کامل لیدها', 'لیدها'],
        'leads.export'    => ['خروجی اکسل لیدها', 'لیدها'],
        'leads.import'    => ['واردکردن لید از اکسل', 'لیدها'],
        'leads.pay_confirm' => ['تأیید پیش‌پرداخت و قرارداد حضوری', 'لیدها'],
        'leads.settings'  => ['تنظیمات لیدها (پیامک، کلید ورودی، ساعت کاری)', 'لیدها'],
        'sms.view'        => ['دیدن گزارش پیامک، لیست سیاه و تنظیمات آن', 'پیامک'],
        'sms.manage'      => ['حالت آزمایشی، حد اعتبار و لیست سیاه پیامک', 'پیامک'],
        'cases.view'      => ['دیدن پرونده‌های فعال', 'پرونده‌ها'],
        'cases.edit'      => ['ویرایش پرونده‌های فعال', 'پرونده‌ها'],
        'cases.delete'    => ['حذف پرونده (با دلیل)', 'پرونده‌ها'],
        'cases.refund'    => ['دفتر مالی پرونده: شروع، بازپرداخت و نگه‌داشتن بیعانه (فقط مالک)', 'پرونده‌ها'],
        'market.ads'      => ['دیدن آگهی‌ها', 'بازار'],
        'market.ads_edit' => ['پیگیری آگهی‌ها (مرحله، یادداشت، تماس)', 'بازار'],
        'market.prices'   => ['قیمت‌یاب و «ماشین خودم چند؟»', 'بازار'],
        'market.searches' => ['ساختن و حذف جستجوها', 'بازار'],
        'market.bot'      => ['کنترل ربات (سقف، بررسی روزانه، توقف)', 'بازار'],
        'deals.view'      => ['دیدن معاملات', 'معاملات و کمیسیون'],
        'deals.edit'      => ['ثبت و ویرایش معاملات', 'معاملات و کمیسیون'],
        'commission.view' => ['دیدن کمیسیون‌ها', 'معاملات و کمیسیون'],
        'reports.view'    => ['دیدن گزارش‌ها', 'گزارش‌ها'],
        'dash.manager'    => ['کارتهای مدیریتی پیشخوان (درآمد، تبدیل، بازدید، طلب)', 'مالی'],
        'account.own'     => ['دیدن «حساب من» (فقط حساب و سهم خودش)', 'مالی'],
        'finance.view'    => ['دیدن معاملات، طلب‌ها، صندوق‌ها و گزارش مالی', 'مالی'],
        'finance.edit'    => ['ثبت معامله، دفتر هزینه و برداشت، تسویه', 'مالی'],
        'finance.settings'=> ['تنظیم صندوق‌ها و درصد کارشناس‌ها', 'مالی'],
        'sms.send'        => ['ارسال پیامک', 'پیامک'],
        'sms.bulk'        => ['ارسال پیامک انبوه', 'پیامک'],
        'contacts.manage' => ['بانک مخاطبین (واردکردن، برچسب، تبدیل به لید)', 'پیامک'],
        'sms.contacts'    => ['دیدن مخاطبان پیامک', 'پیامک'],
        'sms.settings'    => ['تنظیمات پیامک', 'پیامک'],
        'users.manage'    => ['مدیریت کاربران و نقش‌ها', 'مدیریت'],
        'settings.manage' => ['تنظیمات', 'مدیریت'],
        'backup.manage'   => ['پشتیبان و آپدیت (پشتیبان شمارهٔ لیدها را هم دارد)', 'مدیریت'],
        'activity.view'   => ['دیدن لاگ فعالیت', 'مدیریت'],
        'errors.view'     => ['دیدن لاگ خطا', 'مدیریت'],
        'errors.clear'    => ['پاک کردن لاگ خطا', 'مدیریت'],
    ];
}

/** The ready roles (the owner is not here: he has everything and is not limited). */
function perm_default_roles(): array {
    return [
        'manager' => ['name' => 'مدیر', 'perms' => [
            'dash.view', 'leads.view', 'leads.add', 'leads.edit', 'leads.delete', 'leads.assign', 'leads.phone_full', 'leads.export', 'leads.import', 'leads.settings', 'leads.pay_confirm', 'cases.view', 'cases.edit', 'cases.delete', 'sms.view', 'sms.manage',
            'market.ads', 'market.ads_edit', 'market.prices', 'market.searches', 'market.bot', 'deals.view', 'deals.edit', 'commission.view', 'reports.view',
            'sms.send', 'sms.bulk', 'sms.contacts', 'contacts.manage', 'activity.view', 'dash.manager', 'account.own']],
        // a partner: everything a manager has, and the money
        'partner' => ['name' => 'شریک', 'perms' => [
            'dash.view', 'leads.view', 'leads.add', 'leads.edit', 'leads.delete', 'leads.assign', 'leads.phone_full', 'leads.export', 'leads.import', 'leads.settings', 'leads.pay_confirm', 'cases.view', 'cases.edit', 'cases.delete', 'sms.view', 'sms.manage',
            'market.ads', 'market.ads_edit', 'market.prices', 'market.searches', 'market.bot', 'deals.view', 'deals.edit', 'commission.view', 'reports.view',
            'sms.send', 'sms.bulk', 'sms.contacts', 'contacts.manage', 'activity.view', 'dash.manager', 'account.own', 'finance.view', 'finance.edit', 'finance.settings']],
        'sales' => ['name' => 'کارشناس فروش', 'perms' => [
            'dash.view', 'leads.view', 'leads.add', 'leads.edit', 'leads.own_only', 'market.ads', 'market.prices', 'sms.send', 'account.own']],
        'market' => ['name' => 'کارشناس بازار', 'perms' => [
            'dash.view', 'market.ads', 'market.ads_edit', 'market.prices', 'market.searches', 'market.bot', 'reports.view']],
        'operator' => ['name' => 'اپراتور ثبت لید', 'perms' => ['leads.add']],
        'viewer' => ['name' => 'ناظر', 'perms' => ['dash.view', 'leads.view', 'market.ads', 'market.prices', 'reports.view']],
    ];
}

// ---------- storage ----------
function perm_tables(): void {
    static $done = false;
    if ($done) return;
    $sqlite = RADYAB_DB_DRIVER === 'sqlite';
    $text = $sqlite ? 'TEXT' : 'LONGTEXT';
    $id = $sqlite ? 'INTEGER PRIMARY KEY AUTOINCREMENT' : 'BIGINT AUTO_INCREMENT PRIMARY KEY';
    $engine = $sqlite ? '' : ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';
    $pdo = db();
    $pdo->exec("CREATE TABLE IF NOT EXISTS radyab_users (id VARCHAR(40) PRIMARY KEY, username VARCHAR(60) NOT NULL, name VARCHAR(80) NOT NULL DEFAULT '', phone VARCHAR(16) NOT NULL DEFAULT '', hash VARCHAR(255) NOT NULL, role VARCHAR(40) NOT NULL, active INT NOT NULL DEFAULT 1, must_change INT NOT NULL DEFAULT 0, created BIGINT NOT NULL DEFAULT 0, last_login BIGINT NOT NULL DEFAULT 0, last_seen BIGINT NOT NULL DEFAULT 0)$engine");
    // the session version: raising it signs the user out of every device
    try { $pdo->exec('ALTER TABLE radyab_users ADD COLUMN sess_ver INT NOT NULL DEFAULT 0'); } catch (Throwable $e) { /* there */ }
    try { $pdo->exec('CREATE UNIQUE INDEX ' . ($sqlite ? 'IF NOT EXISTS ' : '') . 'radyab_users_name ON radyab_users (username)'); } catch (Throwable $e) { /* there */ }
    $pdo->exec("CREATE TABLE IF NOT EXISTS radyab_roles (id VARCHAR(40) PRIMARY KEY, name VARCHAR(80) NOT NULL, perms $text NOT NULL, is_system INT NOT NULL DEFAULT 0, created BIGINT NOT NULL DEFAULT 0)$engine");
    $pdo->exec("CREATE TABLE IF NOT EXISTS radyab_login_fail (k VARCHAR(100) PRIMARY KEY, n INT NOT NULL DEFAULT 0, since BIGINT NOT NULL DEFAULT 0, until BIGINT NOT NULL DEFAULT 0)$engine");
    $pdo->exec("CREATE TABLE IF NOT EXISTS radyab_log (id $id, at BIGINT NOT NULL, actor_id VARCHAR(40) NOT NULL DEFAULT '', actor_name VARCHAR(80) NOT NULL DEFAULT '', action VARCHAR(30) NOT NULL, target VARCHAR(180) NOT NULL DEFAULT '', detail $text NOT NULL, device VARCHAR(12) NOT NULL DEFAULT '')$engine");
    try { $pdo->exec('CREATE INDEX ' . ($sqlite ? 'IF NOT EXISTS ' : '') . 'radyab_log_at ON radyab_log (at)'); } catch (Throwable $e) { /* there */ }
    $done = true;
    perm_seed();
}

/** The owner role and the ready roles (never overwritten once they exist: they may have been edited), and the first user from the old single sign-in. */
function perm_seed(): void {
    static $busy = false;
    if ($busy) return;
    $busy = true;
    try {
        $pdo = db();
        $have = [];
        foreach ($pdo->query('SELECT id FROM radyab_roles')->fetchAll() as $r) $have[$r['id']] = true;
        $ins = $pdo->prepare('INSERT INTO radyab_roles (id, name, perms, is_system, created) VALUES (?, ?, ?, 1, ?)');
        if (!isset($have[PERM_OWNER_ROLE])) $ins->execute([PERM_OWNER_ROLE, 'مالک', jenc(['*']), now_ms()]);
        foreach (perm_default_roles() as $id => $r) if (!isset($have[$id])) $ins->execute([$id, $r['name'], jenc($r['perms']), now_ms()]);
        // the manager role made before «leads.pay_confirm» existed gets it once (it may have been edited since: never again)
        if (!kv_get('perm_pay_seeded')) {
            $mr = $pdo->query("SELECT perms FROM radyab_roles WHERE id = 'manager'")->fetchColumn();
            $pl = $mr ? jdec((string) $mr) : null;
            if (is_array($pl) && !in_array('leads.pay_confirm', $pl, true)) $pdo->prepare("UPDATE radyab_roles SET perms = ? WHERE id = 'manager'")->execute([jenc(array_merge($pl, ['leads.pay_confirm']))]);
            kv_set('perm_pay_seeded', 1);
        }
        // phase 3B: the ready roles made before «dash.manager» / «account.own» get them once (an edited role is never touched again)
        if (!kv_get('perm_3b_seeded')) {
            foreach (['manager' => ['dash.manager', 'account.own'], 'partner' => ['dash.manager', 'account.own'], 'sales' => ['account.own']] as $rid => $add) {
                $st = $pdo->prepare('SELECT perms FROM radyab_roles WHERE id = ?');
                $st->execute([$rid]);
                $pl = $st->fetchColumn();
                $pl = $pl ? jdec((string) $pl) : null;
                if (is_array($pl)) $pdo->prepare('UPDATE radyab_roles SET perms = ? WHERE id = ?')->execute([jenc(array_values(array_unique(array_merge($pl, $add)))), $rid]);
            }
            kv_set('perm_3b_seeded', 1);
        }
        // phase 5: the manager and partner roles made before «contacts.manage» / «sms.bulk» get them once (an edited role is never touched again)
        if (!kv_get('perm_p5_seeded')) {
            foreach (['manager', 'partner'] as $rid) {
                $st = $pdo->prepare('SELECT perms FROM radyab_roles WHERE id = ?');
                $st->execute([$rid]);
                $pl = $st->fetchColumn();
                $pl = $pl ? jdec((string) $pl) : null;
                if (is_array($pl)) $pdo->prepare('UPDATE radyab_roles SET perms = ? WHERE id = ?')->execute([jenc(array_values(array_unique(array_merge($pl, ['contacts.manage', 'sms.bulk'])))), $rid]);
            }
            kv_set('perm_p5_seeded', 1);
        }
        // the cases: the manager and partner roles made before them get the three permissions once (an edited role is never touched again)
        if (!kv_get('perm_cases_seeded')) {
            foreach (['manager', 'partner'] as $rid) {
                $st = $pdo->prepare('SELECT perms FROM radyab_roles WHERE id = ?');
                $st->execute([$rid]);
                $pl = $st->fetchColumn();
                $pl = $pl ? jdec((string) $pl) : null;
                if (is_array($pl)) $pdo->prepare('UPDATE radyab_roles SET perms = ? WHERE id = ?')->execute([jenc(array_values(array_unique(array_merge($pl, ['cases.view', 'cases.edit', 'cases.delete'])))), $rid]);
            }
            kv_set('perm_cases_seeded', 1);
        }
        // the SMS log and settings: same, once
        if (!kv_get('perm_smslog_seeded')) {
            foreach (['manager', 'partner'] as $rid) {
                $st = $pdo->prepare('SELECT perms FROM radyab_roles WHERE id = ?');
                $st->execute([$rid]);
                $pl = $st->fetchColumn();
                $pl = $pl ? jdec((string) $pl) : null;
                if (is_array($pl)) $pdo->prepare('UPDATE radyab_roles SET perms = ? WHERE id = ?')->execute([jenc(array_values(array_unique(array_merge($pl, ['sms.view', 'sms.manage'])))), $rid]);
            }
            kv_set('perm_smslog_seeded', 1);
        }
        // the one user of before: the owner, with the same name and password (nobody is locked out)
        if ((int) $pdo->query('SELECT COUNT(*) FROM radyab_users')->fetchColumn() === 0) {
            $auth = kv_get('auth');
            if (is_array($auth) && !empty($auth['user']) && !empty($auth['hash'])) {
                $pdo->prepare('INSERT INTO radyab_users (id, username, name, hash, role, active, must_change, created) VALUES (?, ?, ?, ?, ?, 1, 0, ?)')
                    ->execute([PERM_OWNER_USER, mb_strtolower((string) $auth['user']), (string) $auth['user'], (string) $auth['hash'], PERM_OWNER_ROLE, now_ms()]);
            }
        }
    } finally {
        $busy = false;
    }
}

function role_load(string $id): ?array {
    perm_tables();
    $st = db()->prepare('SELECT id, name, perms, is_system FROM radyab_roles WHERE id = ?');
    $st->execute([$id]);
    $r = $st->fetch();
    if (!$r) return null;
    return ['id' => $r['id'], 'name' => $r['name'], 'perms' => (array) (jdec($r['perms']) ?: []), 'system' => (int) $r['is_system']];
}

function roles_all(): array {
    perm_tables();
    $out = [];
    foreach (db()->query('SELECT id, name, perms, is_system FROM radyab_roles ORDER BY is_system DESC, created')->fetchAll() as $r) {
        $out[] = ['id' => $r['id'], 'name' => $r['name'], 'perms' => (array) (jdec($r['perms']) ?: []), 'system' => (int) $r['is_system']];
    }
    return $out;
}

function user_row(?array $r): ?array {
    if (!$r) return null;
    return ['id' => $r['id'], 'username' => $r['username'], 'name' => $r['name'] !== '' ? $r['name'] : $r['username'], 'phone' => $r['phone'], 'role' => $r['role'],
        'active' => (int) $r['active'] === 1, 'mustChange' => (int) $r['must_change'] === 1, 'created' => (int) $r['created'], 'lastLogin' => (int) $r['last_login'], 'lastSeen' => (int) $r['last_seen'], 'hash' => $r['hash'], 'sessVer' => (int) ($r['sess_ver'] ?? 0)];
}
function user_by_id(string $id): ?array {
    perm_tables();
    $st = db()->prepare('SELECT * FROM radyab_users WHERE id = ?');
    $st->execute([$id]);
    return user_row($st->fetch() ?: null);
}
function user_by_name(string $name): ?array {
    perm_tables();
    $st = db()->prepare('SELECT * FROM radyab_users WHERE username = ?');
    $st->execute([mb_strtolower(trim($name))]);
    return user_row($st->fetch() ?: null);
}
function users_all(): array {
    perm_tables();
    $out = [];
    foreach (db()->query('SELECT * FROM radyab_users ORDER BY created')->fetchAll() as $r) $out[] = user_row($r);
    return $out;
}

/** The permissions of a user: ['*'] for the owner role, else the role's list (an inactive user has none). */
function user_perms(?array $u): array {
    if (!$u || !$u['active']) return [];
    $role = role_load($u['role']);
    if (!$role) return [];
    if (in_array('*', $role['perms'], true)) return ['*'];
    return array_values(array_intersect($role['perms'], array_keys(perm_catalog())));
}

function perm_has(array $perms, string $p): bool { return in_array('*', $perms, true) || in_array($p, $perms, true); }

// ---------- the signed-in user ----------
/** The permission epoch: update.php (no lib) compares it with the one in the session, so a changed role or a disabled user is seen there too. */
function perm_epoch_get(): string { return trim((string) @file_get_contents(RADYAB_ROOT . '/data/perm_epoch')); }
function perm_bump(): void {
    @file_put_contents(RADYAB_ROOT . '/data/perm_epoch', (string) now_ms());
    // the person who made the change keeps a current session (the others are refreshed by their next request)
    if (!empty($_SESSION['radyab_user']) && function_exists('session_set')) session_set(['radyab_epoch' => perm_epoch_get()]);
}

function session_login(array $u, ?array $perms = null): void {
    $_SESSION['radyab_uid'] = $u['id'];
    $_SESSION['radyab_user'] = $u['username'];
    $_SESSION['radyab_name'] = $u['name'];
    $_SESSION['radyab_role'] = $u['role'];
    $_SESSION['radyab_perms'] = $perms ?? user_perms($u);
    $_SESSION['radyab_must_change'] = $u['mustChange'] ? 1 : 0;
    $_SESSION['radyab_epoch'] = perm_epoch_get();
    $_SESSION['radyab_sv'] = (int) ($u['sessVer'] ?? 0);
}

/** Does this session carry the user's current session version? (a session made before the version existed counts as 0) */
function perm_session_current(array $u, array $session): bool {
    return (int) ($session['radyab_sv'] ?? 0) === (int) ($u['sessVer'] ?? 0);
}

/** Signs the user out of every device: their sessions no longer match. Returns the new version. */
function perm_bump_sessions(string $userId): int {
    perm_tables();
    db()->prepare('UPDATE radyab_users SET sess_ver = sess_ver + 1 WHERE id = ?')->execute([$userId]);
    $u = user_by_id($userId);
    return $u ? $u['sessVer'] : 0;
}

/** The user of this request (from the session, refreshed from the database), or null. Never starts a second session. */
function perm_user(): ?array {
    static $cache = false;
    if ($cache !== false) return $cache;
    $cache = null;
    if (empty($_SESSION['radyab_user'])) return null;
    perm_tables();
    $u = !empty($_SESSION['radyab_uid']) ? user_by_id((string) $_SESSION['radyab_uid']) : user_by_name((string) $_SESSION['radyab_user']);
    if (!$u || !$u['active']) return null;
    $perms = user_perms($u);
    $cache = $u + ['perms' => $perms];
    return $cache;
}

function perm_actor(): array {
    $u = perm_user();
    return $u ? ['id' => $u['id'], 'name' => $u['name']] : ['id' => '', 'name' => ''];
}

/** May the signed-in user do this? */
function radyab_can(string $perm): bool {
    $u = perm_user();
    return $u !== null && perm_has($u['perms'], $perm);
}

function perm_is_owner(?array $u = null): bool {
    $u = $u ?? perm_user();
    return $u !== null && in_array('*', $u['perms'] ?? user_perms($u), true);
}

// ---------- login security: a lock for each user name and for each address, never one for everybody ----------
function login_ip(): string { return substr((string) ($_SERVER['REMOTE_ADDR'] ?? ''), 0, 45); }

function login_keys(string $username, string $ip): array {
    return ['u:' . mb_substr(mb_strtolower(trim($username)), 0, 60), 'i:' . $ip];
}

/** Seconds left of a lock on this user name or this address, or 0. */
function login_locked(string $username, string $ip): int {
    perm_tables();
    $now = now_ms();
    $left = 0;
    foreach (login_keys($username, $ip) as $k) {
        $st = db()->prepare('SELECT until FROM radyab_login_fail WHERE k = ?');
        $st->execute([$k]);
        $until = (int) ($st->fetchColumn() ?: 0);
        if ($until > $now) $left = max($left, (int) ceil(($until - $now) / 1000));
    }
    return $left;
}

function login_failed(string $username, string $ip): void {
    perm_tables();
    $now = now_ms();
    foreach ([[login_keys($username, $ip)[0], LOGIN_USER_FAILS], [login_keys($username, $ip)[1], LOGIN_IP_FAILS]] as [$k, $max]) {
        $st = db()->prepare('SELECT n, since FROM radyab_login_fail WHERE k = ?');
        $st->execute([$k]);
        $r = $st->fetch();
        $n = 1; $since = $now;
        if ($r && $now - (int) $r['since'] < LOGIN_WINDOW_MS) { $n = (int) $r['n'] + 1; $since = (int) $r['since']; }
        $until = $n >= $max ? $now + LOGIN_WINDOW_MS : 0;
        db()->prepare('REPLACE INTO radyab_login_fail (k, n, since, until) VALUES (?, ?, ?, ?)')->execute([$k, $until ? 0 : $n, $until ? 0 : $since, $until]);
    }
}

function login_cleared(string $username): void {
    perm_tables();
    db()->prepare('DELETE FROM radyab_login_fail WHERE k = ?')->execute([login_keys($username, '')[0]]);
}

// ---------- passwords ----------
function perm_temp_password(): string {
    $chars = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    $s = '';
    for ($i = 0; $i < 10; $i++) $s .= $chars[random_int(0, strlen($chars) - 1)];
    return $s;
}

/** Check a typed password; a copy-pasted one may carry spaces or invisible marks, so try it cleaned first, then raw. */
function perm_password_ok(string $typed, string $hash): bool {
    $clean = preg_replace('/[\x{200B}-\x{200F}\x{202A}-\x{202E}\x{2066}-\x{2069}\x{FEFF}]/u', '', trim($typed));
    if (is_string($clean) && $clean !== '' && password_verify($clean, $hash)) return true;
    return password_verify($typed, $hash);
}

function perm_password_error(string $pass, string $username): ?string {
    if (mb_strlen($pass) < 8) return 'رمز باید دست‌کم ۸ حرف باشد.';
    if (mb_strtolower($pass) === mb_strtolower($username)) return 'رمز نباید با نام کاربری یکی باشد.';
    return null;
}

/** Updates a user's last-seen time at most once a minute («آنلاین»). */
function perm_touch(array $u): void {
    if (now_ms() - (int) $u['lastSeen'] < 60000) return;
    db()->prepare('UPDATE radyab_users SET last_seen = ? WHERE id = ?')->execute([now_ms(), $u['id']]);
}

/** Is this the last active owner? (it must never be disabled, deleted or lowered) */
function perm_last_owner(string $userId): bool {
    foreach (users_all() as $u) {
        if ($u['id'] !== $userId && $u['active'] && $u['role'] === PERM_OWNER_ROLE) return false;
    }
    return true;
}
