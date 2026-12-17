<?php
/*
 * Routes of the signed-in person, of users and roles, and of the activity log (the permission of each is in routes.php).
 *   GET  /me                  who am I, my role and permissions
 *   POST /me/password         change my password (also the first time, when it is a temporary one)
 *   GET/POST /users          list; create (a temporary password comes back once)
 *   POST /users/{id}          edit: name, phone, role, active
 *   POST /users/{id}/reset    a new temporary password
 *   GET/POST /roles, POST/DELETE /roles/{id}
 *   GET  /activity            the activity log
 * Rules: only an owner touches an owner or gives the owner role; nobody gives a permission he does not
 * hold himself; the last active owner can never be disabled, lowered or deleted.
 */
declare(strict_types=1);

if (!defined('RADYAB')) { http_response_code(403); exit('Forbidden'); }

/** Writes into the session after it was closed (a password change, a new role). */
function session_set(array $kv): void {
    session_start_safe();
    foreach ($kv as $k => $v) $_SESSION[$k] = $v;
    session_write_close();
}

/** The partner (a name of a fund's partner) a user is, or '' — kept as a small map in kv, no schema change. */
function user_partner_of(string $id): string {
    $m = kv_get('user_partner');
    return is_array($m) ? (string) ($m[$id] ?? '') : '';
}

function user_public(array $u, ?array $roles = null): array {
    $roles = $roles ?? roles_all();
    $name = '';
    foreach ($roles as $r) if ($r['id'] === $u['role']) $name = $r['name'];
    return ['id' => $u['id'], 'username' => $u['username'], 'name' => $u['name'], 'phone' => $u['phone'], 'role' => $u['role'], 'roleName' => $name, 'active' => $u['active'], 'partner' => user_partner_of((string) $u['id']),
        'mustChange' => $u['mustChange'], 'created' => $u['created'], 'lastLogin' => $u['lastLogin'], 'lastSeen' => $u['lastSeen'], 'online' => $u['lastSeen'] > now_ms() - PERM_ONLINE_MS];
}

/** Perms that are in the catalog (nothing else is kept), without repeats. */
function perms_clean($list): array {
    $cat = perm_catalog();
    $out = [];
    foreach ((array) $list as $p) if (is_string($p) && isset($cat[$p]) && !in_array($p, $out, true)) $out[] = $p;
    return $out;
}

function users_clean_phone($v): string {
    $k = function_exists('lead_phone_key') ? lead_phone_key($v) : '';
    return $k;
}

/** May the actor hand out / edit these permissions? An owner may anything; others only what they hold. */
function perms_allowed(array $perms): bool {
    if (perm_is_owner()) return true;
    $mine = perm_user()['perms'] ?? [];
    foreach ($perms as $p) if (!perm_has($mine, $p)) return false;
    return true;
}

function users_route(string $path, string $method): void {
    $u = perm_user();
    if ($path === '/me' && $method === 'GET') {
        $role = role_load($u['role']);
        json_out(200, ['user' => user_public($u), 'perms' => $u['perms'], 'role' => $role ? ['id' => $role['id'], 'name' => $role['name']] : null, 'mustChange' => $u['mustChange'], 'broker' => broker_public(), 'now' => now_ms(), 'csrf' => (string) ($_SESSION['radyab_csrf'] ?? '')]);
    }
    if ($path === '/me/broker' && $method === 'POST') {
        $b = body_json(400000);
        $cur = broker_public();
        $name = array_key_exists('name', $b) ? mb_substr(trim((string) $b['name']), 0, 60) : $cur['name'];
        $link = array_key_exists('link', $b) ? trim((string) $b['link']) : $cur['link'];
        if ($link !== '' && !preg_match('#^https?://[^\s<>"\']{3,200}$#i', $link)) json_out(400, ['error' => 'نشانی صفحهٔ لینک باید با http یا https شروع شود.']);
        $logo = array_key_exists('logo', $b) ? (string) $b['logo'] : $cur['logo'];
        if ($logo !== '' && (!preg_match('#^data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$#', $logo) || strlen($logo) > 300000)) json_out(400, ['error' => 'لوگو باید تصویر png، jpg یا webp و کمتر از ۲۰۰ کیلوبایت باشد.']);
        kv_set('broker', ['name' => $name, 'link' => $link, 'logo' => $logo]);
        act_log('settings_change', 'اطلاعات کارگزین', '');
        json_out(200, ['broker' => broker_public()]);
    }
    if ($path === '/me/password' && $method === 'POST') {
        $b = body_json(5000);
        // the same lock as the sign-in: a stolen open session must not guess the current password
        if (($left = login_locked($u['username'], login_ip())) > 0) json_out(429, ['error' => 'چند بار رمز را اشتباه زدید؛ ' . ceil($left / 60) . ' دقیقهٔ دیگر دوباره امتحان کنید.', 'retry' => $left]);
        if (!perm_password_ok((string) ($b['old'] ?? ''), $u['hash'])) {
            login_failed($u['username'], login_ip());
            act_log('password_fail', '', '');
            json_out(400, ['error' => 'رمز فعلی درست نیست.']);
        }
        login_cleared($u['username']);
        $new = (string) ($b['new'] ?? '');
        if (($why = perm_password_error($new, $u['username'])) !== null) json_out(400, ['error' => $why]);
        if (password_verify($new, $u['hash'])) json_out(400, ['error' => 'رمز تازه باید با رمز قبلی فرق داشته باشد.']);
        db()->prepare('UPDATE radyab_users SET hash = ?, must_change = 0 WHERE id = ?')->execute([password_hash($new, PASSWORD_DEFAULT), $u['id']]);
        $sv = perm_bump_sessions($u['id']); // every other device is signed out; this one stays
        session_set(['radyab_must_change' => 0, 'radyab_sv' => $sv]);
        act_log('password_change', $u['name'], 'همهٔ نشست‌های دیگر بسته شد');
        json_out(200, ['ok' => true]);
    }

    if ($path === '/me/logout-all' && $method === 'POST') {
        $sv = perm_bump_sessions($u['id']);
        session_start_safe();
        session_regenerate_id(true); // re-issued: this device keeps a fresh session of the new version
        $_SESSION['radyab_sv'] = $sv;
        session_write_close();
        act_log('logout_all', $u['name'], 'خودش');
        json_out(200, ['ok' => true]);
    }

    // ----- users -----
    if ($path === '/users' && $method === 'GET') {
        $roles = roles_all();
        $cat = [];
        foreach (perm_catalog() as $k => $v) $cat[] = ['key' => $k, 'title' => $v[0], 'group' => $v[1]];
        json_out(200, ['users' => array_map(function ($x) use ($roles) { return user_public($x, $roles); }, users_all()), 'roles' => $roles, 'catalog' => $cat,
            'partners' => function_exists('fin_funds') ? array_values(array_unique(array_filter(array_map(function ($f) { return (string) ($f['partner'] ?? ''); }, fin_funds())))) : []]);
    }
    if ($path === '/users' && $method === 'POST') {
        $b = body_json(5000);
        $username = mb_strtolower(trim((string) ($b['username'] ?? '')));
        if (!preg_match('/^[a-z0-9_.-]{3,40}$/', $username)) json_out(400, ['error' => 'نام کاربری: ۳ تا ۴۰ حرف انگلیسی کوچک، رقم یا _ . -']);
        if (user_by_name($username)) json_out(409, ['error' => 'این نام کاربری قبلاً هست.']);
        $role = role_load((string) ($b['role'] ?? ''));
        if (!$role) json_out(400, ['error' => 'نقش را انتخاب کنید.']);
        users_guard_role($role);
        $temp = trim((string) ($b['password'] ?? '')) !== '' ? (string) $b['password'] : perm_temp_password();
        if (($why = perm_password_error($temp, $username)) !== null) json_out(400, ['error' => $why]);
        $id = 'u' . rand_id(5);
        db()->prepare('INSERT INTO radyab_users (id, username, name, phone, hash, role, active, must_change, created) VALUES (?, ?, ?, ?, ?, ?, 1, 1, ?)')
            ->execute([$id, $username, mb_substr(trim((string) ($b['name'] ?? '')), 0, 80), users_clean_phone($b['phone'] ?? ''), password_hash($temp, PASSWORD_DEFAULT), $role['id'], now_ms()]);
        perm_bump();
        act_log('user_add', $username, 'نقش: ' . $role['name']);
        json_out(200, ['user' => user_public(user_by_id($id)), 'tempPassword' => $temp]);
    }
    if (preg_match('#^/users/([A-Za-z0-9_-]+)$#', $path, $m) && $method === 'POST') {
        $t = user_by_id($m[1]);
        if (!$t) json_out(404, ['error' => 'کاربر پیدا نشد.']);
        users_guard_target($t);
        $b = body_json(5000);
        $set = []; $args = []; $what = [];
        if (array_key_exists('name', $b)) { $set[] = 'name = ?'; $args[] = mb_substr(trim((string) $b['name']), 0, 80); }
        if (array_key_exists('phone', $b)) { $set[] = 'phone = ?'; $args[] = users_clean_phone($b['phone']); }
        if (array_key_exists('role', $b) && (string) $b['role'] !== $t['role']) {
            $role = role_load((string) $b['role']);
            if (!$role) json_out(400, ['error' => 'نقش پیدا نشد.']);
            users_guard_role($role);
            if ($t['role'] === PERM_OWNER_ROLE && $role['id'] !== PERM_OWNER_ROLE && perm_last_owner($t['id'])) json_out(409, ['error' => 'آخرین مالک را نمی‌شود پایین آورد.']);
            $set[] = 'role = ?'; $args[] = $role['id']; $what[] = 'نقش: ' . $role['name'];
        }
        if (array_key_exists('active', $b) && (bool) $b['active'] !== $t['active']) {
            if (!$b['active'] && $t['role'] === PERM_OWNER_ROLE && perm_last_owner($t['id'])) json_out(409, ['error' => 'آخرین مالک را نمی‌شود غیرفعال کرد.']);
            $set[] = 'active = ?'; $args[] = $b['active'] ? 1 : 0; $what[] = $b['active'] ? 'فعال شد' : 'غیرفعال شد';
        }
        if (array_key_exists('partner', $b) && function_exists('fin_funds')) {
            $pn = mb_substr(trim((string) $b['partner']), 0, 60);
            $known = array_map(function ($f) { return (string) ($f['partner'] ?? ''); }, fin_funds());
            if ($pn !== '' && !in_array($pn, $known, true)) json_out(400, ['error' => 'این شریک پیدا نشد.']);
            $map = kv_get('user_partner');
            $map = is_array($map) ? $map : [];
            if ($pn === '') unset($map[$t['id']]); else $map[$t['id']] = $pn;
            if (($map[$t['id']] ?? '') !== user_partner_of((string) $t['id'])) { kv_set('user_partner', $map); $what[] = 'شریک: ' . ($pn !== '' ? $pn : 'ندارد'); if (!$set) act_log('user_edit', $t['username'], implode('، ', $what)); }
        }
        if (!$set) json_out(200, ['user' => user_public($t)]);
        $args[] = $t['id'];
        db()->prepare('UPDATE radyab_users SET ' . implode(', ', $set) . ' WHERE id = ?')->execute($args);
        perm_bump();
        act_log(isset($b['active']) && (bool) $b['active'] !== $t['active'] ? ($b['active'] ? 'user_enable' : 'user_disable') : 'user_edit', $t['username'], implode('، ', $what));
        json_out(200, ['user' => user_public(user_by_id($t['id']))]);
    }
    if (preg_match('#^/users/([A-Za-z0-9_-]+)/logout-all$#', $path, $m) && $method === 'POST') {
        if (!perm_is_owner($u)) json_out(403, ['error' => 'فقط مالک می‌تواند کاربر دیگری را از همهٔ دستگاه‌ها بیرون کند.']);
        $t = user_by_id($m[1]);
        if (!$t) json_out(404, ['error' => 'کاربر پیدا نشد.']);
        perm_bump_sessions($t['id']);
        perm_bump();
        if ($t['id'] === $u['id']) { session_start_safe(); session_regenerate_id(true); $_SESSION['radyab_sv'] = user_by_id($u['id'])['sessVer']; session_write_close(); }
        act_log('logout_all', $t['username'], 'توسط مالک');
        json_out(200, ['ok' => true]);
    }
    if (preg_match('#^/users/([A-Za-z0-9_-]+)/reset$#', $path, $m) && $method === 'POST') {
        $t = user_by_id($m[1]);
        if (!$t) json_out(404, ['error' => 'کاربر پیدا نشد.']);
        users_guard_target($t);
        $temp = perm_temp_password();
        db()->prepare('UPDATE radyab_users SET hash = ?, must_change = 1 WHERE id = ?')->execute([password_hash($temp, PASSWORD_DEFAULT), $t['id']]);
        perm_bump_sessions($t['id']);
        perm_bump();
        act_log('user_reset', $t['username'], 'رمز موقت تازه');
        json_out(200, ['user' => user_public(user_by_id($t['id'])), 'tempPassword' => $temp]);
    }

    if (preg_match('#^/users/([A-Za-z0-9_-]+)/delete$#', $path, $m) && $method === 'POST') {
        $t = user_by_id($m[1]);
        if (!$t) json_out(404, ['error' => 'کاربر پیدا نشد.']);
        users_guard_target($t);
        $b = body_json(2000);
        $me = perm_user();
        json_out(200, user_delete($t['id'], (string) ($b['to'] ?? ''), $me ? (string) $me['id'] : ''));
    }

    // ----- roles -----
    if ($path === '/roles' && $method === 'GET') json_out(200, ['roles' => roles_all()]);
    if ($path === '/roles' && $method === 'POST') {
        $b = body_json(10000);
        $name = mb_substr(trim((string) ($b['name'] ?? '')), 0, 80);
        if ($name === '') json_out(400, ['error' => 'نام نقش را بنویسید.']);
        $perms = perms_clean($b['perms'] ?? []);
        if (!perms_allowed($perms)) json_out(403, ['error' => 'مجوزی را که خودتان ندارید نمی‌توانید به نقش بدهید.']);
        $id = 'r' . rand_id(4);
        db()->prepare('INSERT INTO radyab_roles (id, name, perms, is_system, created) VALUES (?, ?, ?, 0, ?)')->execute([$id, $name, jenc($perms), now_ms()]);
        act_log('role_add', $name, count($perms) . ' مجوز');
        json_out(200, ['role' => role_load($id)]);
    }
    if (preg_match('#^/roles/([A-Za-z0-9_-]+)$#', $path, $m)) {
        $r = role_load($m[1]);
        if (!$r) json_out(404, ['error' => 'نقش پیدا نشد.']);
        if ($r['id'] === PERM_OWNER_ROLE) json_out(403, ['error' => 'نقش مالک همیشه همه‌چیز دارد و عوض نمی‌شود.']);
        if (!perms_allowed($r['perms'])) json_out(403, ['error' => 'این نقش مجوزهایی دارد که خودتان ندارید؛ نمی‌توانید آن را تغییر دهید.']);
        if ($method === 'DELETE') {
            if ($r['system']) json_out(409, ['error' => 'نقش آماده حذف نمی‌شود.']);
            $st = db()->prepare('SELECT COUNT(*) FROM radyab_users WHERE role = ?');
            $st->execute([$r['id']]);
            if ((int) $st->fetchColumn() > 0) json_out(409, ['error' => 'کاربرانی این نقش را دارند؛ اول نقششان را عوض کنید.']);
            db()->prepare('DELETE FROM radyab_roles WHERE id = ?')->execute([$r['id']]);
            perm_bump();
            act_log('role_delete', $r['name'], '');
            json_out(200, ['ok' => true]);
        }
        if ($method === 'POST') {
            $b = body_json(10000);
            $name = array_key_exists('name', $b) && !$r['system'] ? mb_substr(trim((string) $b['name']), 0, 80) : $r['name'];
            if ($name === '') json_out(400, ['error' => 'نام نقش را بنویسید.']);
            $perms = array_key_exists('perms', $b) ? perms_clean($b['perms']) : $r['perms'];
            if (!perms_allowed($perms)) json_out(403, ['error' => 'مجوزی را که خودتان ندارید نمی‌توانید به نقش بدهید.']);
            db()->prepare('UPDATE radyab_roles SET name = ?, perms = ? WHERE id = ?')->execute([$name, jenc($perms), $r['id']]);
            perm_bump();
            $added = array_diff($perms, $r['perms']); $removed = array_diff($r['perms'], $perms);
            act_log('role_edit', $name, ($added ? '+' . implode(',', $added) . ' ' : '') . ($removed ? '-' . implode(',', $removed) : ''));
            json_out(200, ['role' => role_load($r['id'])]);
        }
    }

    if ($path === '/activity' && $method === 'GET') {
        act_purge(false);
        json_out(200, act_list(['actor' => (string) ($_GET['actor'] ?? ''), 'action' => (string) ($_GET['action'] ?? ''), 'q' => (string) ($_GET['q'] ?? ''),
            'from' => (int) ($_GET['from'] ?? 0), 'to' => (int) ($_GET['to'] ?? 0), 'limit' => (int) ($_GET['limit'] ?? 200)])
            + ['users' => array_map(function ($x) { return ['id' => $x['id'], 'name' => $x['name'], 'lastSeen' => $x['lastSeen'], 'online' => $x['lastSeen'] > now_ms() - PERM_ONLINE_MS]; }, users_all())]);
    }
    json_out(404, ['error' => 'not found']);
}

/** The brokerage's own name, logo (a small data URI) and link-page URL; empty = the Cargozin default. */
function broker_public(): array {
    $b = kv_get('broker');
    $b = is_array($b) ? $b : [];
    return ['name' => (string) ($b['name'] ?? ''), 'link' => (string) ($b['link'] ?? 'https://car-gozin.com/link'), 'logo' => (string) ($b['logo'] ?? '')];
}

/** Only an owner may give the owner role; nobody gives a role holding permissions he lacks. */
function users_guard_role(array $role): void {
    if ($role['id'] === PERM_OWNER_ROLE && !perm_is_owner()) json_out(403, ['error' => 'نقش مالک را فقط مالک می‌دهد.']);
    if (!perms_allowed($role['perms'])) json_out(403, ['error' => 'این نقش مجوزهایی دارد که خودتان ندارید.']);
}

/** Only an owner edits an owner. */
function users_guard_target(array $t): void {
    if ($t['role'] === PERM_OWNER_ROLE && !perm_is_owner()) json_out(403, ['error' => 'مالک را فقط مالک عوض می‌کند.']);
}

// ---------- deleting a user: everything he owns goes to another active user, in one transaction ----------
/** The name of a user who was deleted (kept when he went), or «کاربر حذف‌شده». */
function user_deleted_name(string $id): string {
    $m = kv_get('deleted_users');
    return is_array($m) && !empty($m[$id]) ? (string) $m[$id] : 'کاربر حذف‌شده';
}

/**
 * Deletes $id; his leads (open and closed), visits, finance lines and expert shares go to $toId. Notes, the activity log and the
 * ledger keep his NAME as text, and the name is also stored in kv «deleted_users». Returns the numbers moved.
 * Guards: not yourself, not the last active owner, the target exists, is active and is somebody else.
 */
function user_delete(string $id, string $toId, string $actorId = ''): array {
    $t = user_by_id($id);
    if (!$t) throw new CrmError('کاربر پیدا نشد.');
    if ($actorId !== '' && $actorId === $id) throw new CrmError('خودتان را نمی‌شود حذف کرد.');
    if ($t['role'] === PERM_OWNER_ROLE && $t['active'] && perm_last_owner($id)) throw new CrmError('آخرین مالک را نمی‌شود حذف کرد.');
    $to = $toId !== '' ? user_by_id($toId) : null;
    if (!$to || !$to['active'] || $to['id'] === $id) throw new CrmError('کاربر مقصد درست نیست؛ یک کاربر فعال دیگر انتخاب کنید.');
    leads_table(); visits_table(); fin_ledger_table(); alerts_tables(); push_tables(); otp_tables();
    $pdo = db();
    $moved = ['leads' => 0, 'visits' => 0, 'finance' => 0];
    $pdo->beginTransaction();
    try {
        $now = now_ms();
        $st = $pdo->query('SELECT id FROM radyab_leads');
        foreach ($st->fetchAll() as $row) {
            $rec = lead_load((string) $row['id']);
            if (!$rec) continue;
            $hit = (string) ($rec['assignedTo'] ?? PERM_OWNER_USER) === $id;
            $split = is_array($rec['expertSplit'] ?? null) ? $rec['expertSplit'] : [];
            $sHit = false;
            foreach ($split as $s) if ((string) ($s['userId'] ?? '') === $id) $sHit = true;
            if (!$hit && !$sHit) continue;
            $v = (int) $rec['version'];
            if ($hit) { $rec['assignedTo'] = $to['id']; $rec['assignedToName'] = $to['name']; }
            if ($sHit) {
                $merged = [];
                foreach ($split as $s) {
                    $u = (string) ($s['userId'] ?? '') === $id ? $to['id'] : (string) $s['userId'];
                    if (isset($merged[$u])) $merged[$u]['pct'] += (float) ($s['pct'] ?? 0); else $merged[$u] = ['userId' => $u, 'pct' => (float) ($s['pct'] ?? 0)];
                }
                $rec['expertSplit'] = array_values($merged);
            }
            if ($hit) lead_apply_patch($rec, ['notes' => [['id' => 'del:' . $now . ':' . substr((string) $rec['id'], -4), 'kind' => 'note', 'text' => 'منتقل شد از ' . $t['name'] . ' (کاربر حذف شد) به ' . $to['name']]]], $now);
            if (!lead_update($rec, $v)) throw new CrmError('یک لید هم‌زمان عوض شد؛ دوباره امتحان کنید.');
            if ($hit) $moved['leads']++;
        }
        foreach ($pdo->query('SELECT id, rec FROM radyab_visits')->fetchAll() as $row) {
            $v = jdec($row['rec']);
            if (!is_array($v) || (string) ($v['expertId'] ?? '') !== $id) continue;
            $v['expertId'] = $to['id'];
            $pdo->prepare('UPDATE radyab_visits SET rec = ? WHERE id = ?')->execute([jenc($v), $row['id']]);
            $moved['visits']++;
        }
        foreach ($pdo->query('SELECT id, rec FROM radyab_ledger')->fetchAll() as $row) {
            $v = jdec($row['rec']);
            if (!is_array($v) || (string) ($v['userId'] ?? '') !== $id) continue;
            $v['userId'] = $to['id'];
            $pdo->prepare('UPDATE radyab_ledger SET rec = ? WHERE id = ?')->execute([jenc($v), $row['id']]);
            $moved['finance']++;
        }
        // his own leftovers: alerts, phone push, codes, per-user settings
        foreach (['radyab_alerts', 'radyab_push_subs', 'radyab_push_queue', 'radyab_otp', 'radyab_otp_sends'] as $tb) $pdo->prepare("DELETE FROM $tb WHERE user_id = ?")->execute([$id]);
        foreach (['alert_prefs', 'lead_weights', 'expert_pct', 'user_partner'] as $k) {
            $m = kv_get($k);
            if (is_array($m) && array_key_exists($id, $m)) { unset($m[$id]); kv_set($k, $m); }
        }
        $names = kv_get('deleted_users');
        $names = is_array($names) ? $names : [];
        $names[$id] = $t['name'] !== '' ? $t['name'] : $t['username'];
        kv_set('deleted_users', $names);
        $pdo->prepare('DELETE FROM radyab_users WHERE id = ?')->execute([$id]);
        $pdo->commit();
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) $pdo->rollBack();
        throw $e;
    }
    dash_cache_drop();
    perm_bump();
    act_log('user_delete', $t['username'], 'به ' . $to['name'] . ' · ' . $moved['leads'] . ' لید، ' . $moved['visits'] . ' بازدید، ' . $moved['finance'] . ' ردیف مالی');
    return ['ok' => true, 'moved' => $moved, 'total' => array_sum($moved), 'to' => $to['name']];
}
