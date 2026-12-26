<?php
/*
 * Radyab online panel — API. Every /api/... address comes here (see .htaccess).
 * The panel (public/) talks to the same addresses as on the PC, so it works unchanged;
 * the PC bot talks to /api/bot/sync with its key.
 */
declare(strict_types=1);
define('RADYAB', true);
require __DIR__ . '/lib/boot.php';
require __DIR__ . '/lib/crm.php';
require __DIR__ . '/lib/notify.php';
require __DIR__ . '/lib/store.php';
require __DIR__ . '/lib/archivecache.php';
require __DIR__ . '/lib/leads.php';
require __DIR__ . '/lib/leadpay.php';
require __DIR__ . '/lib/cases.php';
require __DIR__ . '/lib/casework.php';
require __DIR__ . '/lib/casemoney.php';
require __DIR__ . '/lib/jalali.php';
require __DIR__ . '/lib/leadvisit.php';
require __DIR__ . '/lib/finance.php';
require __DIR__ . '/lib/sellmatch.php';
require __DIR__ . '/lib/contacts.php';
require __DIR__ . '/lib/push.php';
require __DIR__ . '/lib/alerts.php';
require __DIR__ . '/lib/vardast.php';
require __DIR__ . '/lib/otp.php';

$path = '/' . ltrim((string) ($_GET['p'] ?? ''), '/');
if ($path === '/') $path = '/' . ltrim(preg_replace('#^.*?/api/#', '', parse_url($_SERVER['REQUEST_URI'] ?? '', PHP_URL_PATH) ?: ''), '/');
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

try {
    radyab_config();
    // who may call this route: enforced here, before any handler (lib/routes.php; a route without a rule is «not found»)
    route_guard($method, $path);

    // ---------- the PC bot ----------
    if ($path === '/bot/sync' && $method === 'POST') {
        require_bot();
        $in = body_json();
        // errors of the bot (src/errlog.js has cleaned them already; they are cleaned again here)
        if (!empty($in['errors']) && is_array($in['errors'])) {
            foreach (array_slice($in['errors'], 0, 20) as $e) if (is_array($e)) err_record('bot', (string) ($e['message'] ?? ''), (string) ($e['path'] ?? ''), (int) ($e['line'] ?? 0), '');
        }
        json_out(200, bot_sync($in));
    }
    // «کاری برای من هست؟»: asked every few seconds, so it carries no ads and reads almost nothing
    if ($path === '/bot/poll' && $method === 'POST') {
        require_bot();
        json_out(200, bot_poll(body_json()));
    }
    // The ads as the panel has them, for a tool on a PC where the bot is not running (the daily story,
    // tools/make-story.js, when its own data is old): the bot's key, the same list the panel reads.
    if ($path === '/bot/ads' && $method === 'GET') {
        require_bot();
        if (function_exists('ob_gzhandler') && !ini_get('zlib.output_compression')) ob_start('ob_gzhandler');
        json_out(200, export_ads());
    }
    // Remote update of the bot: the newest bot package (put here at «ثبت و نصب», see /bot-release
    // below), asked for by the bot with its key; it installs it itself when it is free.
    if ($path === '/bot/release' && $method === 'GET') { require_bot(); json_out(200, bot_release_info() ?: ['version' => null]); }
    if ($path === '/bot/release/zip' && $method === 'GET') { require_bot(); bot_release_send(); }

    // The bot's weekly refresh of Divar's car list (src/catalogrefresh.js), over the panel's own copy
    if ($path === '/bot/catalog' && $method === 'POST') {
        require_bot();
        json_out(200, ['ok' => true, 'saved' => catalog_save((string) file_get_contents('php://input', false, null, 0, 8000000), __DIR__ . '/divar-cars.json')]);
    }

    // The daily story, built on the PC: the bot sends each file here after building it (raw body),
    // so it can be watched and downloaded from the phone. The last 7 days are kept.
    if ($path === '/bot/story' && $method === 'POST') {
        require_bot();
        $day = (string) ($_GET['day'] ?? '');
        $name = (string) ($_GET['name'] ?? '');
        if (!story_valid($day, $name)) json_out(400, ['error' => 'نام فایل نامعتبر است.']);
        $data = file_get_contents('php://input', false, null, 0, 20 * 1024 * 1024 + 1);
        if ($data === false || $data === '' || strlen($data) > 20 * 1024 * 1024) json_out(400, ['error' => 'فایل خالی یا خیلی بزرگ است.']);
        $dir = story_dir() . '/' . $day;
        if (!is_dir($dir)) mkdir($dir, 0755, true);
        file_put_contents("$dir/$name.tmp", $data);
        rename("$dir/$name.tmp", "$dir/$name");
        story_prune(7);
        json_out(200, ['ok' => true, 'size' => strlen($data)]);
    }

    // ---------- Vardast webhook (public, signed) and its settings card (settings.manage) ----------
    if ($path === '/vardast-webhook' && $method === 'POST') vardast_receive();
    if ($path === '/vardast/settings' && $method === 'GET') json_out(200, vardast_public());
    if ($path === '/vardast/settings' && $method === 'POST') json_out(200, vardast_secret_set(body_json(2000)));

    // ---------- «پیگیری لید»: the online panel (session), the PC panel (bot key), machines (intake key) ----------
    if ($path === '/lead-intake' || $path === '/leads' || strpos($path, '/leads/') === 0) leads_route($path, $method);
    if (preg_match('#^/(contacts|sms)(/|$)#', $path)) ct_route($path, $method);
    if ($path === '/smslog' || strpos($path, '/smslog/') === 0) sms_route($path, $method);
    if ($path === '/cases' || strpos($path, '/cases/') === 0) cases_route($path, $method);
    if ($path === '/seller-matches' || strpos($path, '/seller-matches/') === 0) sm_route($path, $method);

    // ---------- sign-in ----------
    if ($path === '/session') {
        session_start_safe();
        if ($method === 'DELETE') {
            if (!empty($_SESSION['radyab_user'])) act_log('logout', (string) ($_SESSION['radyab_name'] ?? $_SESSION['radyab_user']), '', null, null, null, ['id' => (string) ($_SESSION['radyab_uid'] ?? ''), 'name' => (string) ($_SESSION['radyab_name'] ?? '')]);
            $_SESSION = []; session_destroy(); json_out(200, ['ok' => true]);
        }
        if ($method === 'POST') {
            $b = body_json(10000);
            $name = (string) ($b['user'] ?? '');
            $ip = login_ip();
            // a lock on this user name or on this address (each its own; nobody else is locked out)
            $left = login_locked($name, $ip);
            if ($left > 0) json_out(429, ['error' => 'چند بار رمز اشتباه وارد شد. چند دقیقه بعد دوباره امتحان کنید.', 'retryAfter' => $left]);
            $u = user_by_name($name);
            $ok = $u && $u['active'] && perm_password_ok((string) ($b['pass'] ?? ''), $u['hash']);
            if (!$ok) {
                login_failed($name, $ip);
                $why = !$u ? 'no such user' : (!$u['active'] ? 'inactive' : 'bad password');
                act_log('login_fail', $name, $why, null, null, null, ['id' => '', 'name' => '']);
                json_out(401, ['error' => 'نام کاربری یا رمز درست نیست.']);
            }
            login_cleared($name);
            session_regenerate_id(true);
            session_login($u);
            db()->prepare('UPDATE radyab_users SET last_login = ?, last_seen = ? WHERE id = ?')->execute([now_ms(), now_ms(), $u['id']]);
            act_log('login', $u['name'], '', null, null, null, ['id' => $u['id'], 'name' => $u['name']]);
            json_out(200, ['ok' => true, 'mustChange' => $u['mustChange']]);
        }
    }
    // SMS-first sign-in (lib/otp.php): which methods are on, ask for a code, check it
    if ($path === '/session/methods' && $method === 'GET') json_out(200, ['sms' => otp_sms_available()]);
    if ($path === '/session/sms' && $method === 'POST') {
        session_start_safe();
        $b = body_json(2000);
        $r = otp_sms_request((string) ($b['mobile'] ?? ''), login_ip());
        if (!$r['ok']) json_out(429, ['error' => 'کمی صبر کنید و دوباره امتحان کنید.', 'retryAfter' => $r['wait']]);
        json_out(200, ['ok' => true, 'message' => 'اگر شماره ثبت شده باشد کد فرستاده می‌شود.', 'resendIn' => intdiv(OTP_COOLDOWN_MS, 1000)]);
    }
    if ($path === '/session/sms/verify' && $method === 'POST') {
        session_start_safe();
        $b = body_json(2000);
        $ip = login_ip();
        $key = 'sms:' . (otp_mobile((string) ($b['mobile'] ?? '')) ?? substr(hash('sha256', (string) ($b['mobile'] ?? '')), 0, 16));
        $left = login_locked($key, $ip);
        if ($left > 0) json_out(429, ['error' => 'چند بار کد اشتباه وارد شد. چند دقیقه بعد دوباره امتحان کنید.', 'retryAfter' => $left]);
        $u = otp_sms_verify((string) ($b['mobile'] ?? ''), (string) ($b['code'] ?? ''), $ip);
        if (!$u) { act_log('login_fail', 'sms', 'کد پیامک نادرست', null, null, null, ['id' => '', 'name' => '']); json_out(401, ['error' => 'کد درست نیست یا منقضی شده؛ دوباره کد بگیرید.']); }
        session_regenerate_id(true);
        session_login($u);
        db()->prepare('UPDATE radyab_users SET last_login = ?, last_seen = ? WHERE id = ?')->execute([now_ms(), now_ms(), $u['id']]);
        act_log('login', $u['name'], 'با کد پیامک', null, null, null, ['id' => $u['id'], 'name' => $u['name']]);
        json_out(200, ['ok' => true, 'mustChange' => $u['mustChange']]);
    }

    register_shutdown_function('mem_guard', 'api ' . $method . ' ' . $path);
    require_user();
    notify_tick(); // reminders also go out while the panel is open (cron.php does it every minute)
    leads_alert_tick(); // «۴ ساعت کاری بی‌تماس» (leads.php)
    backup_now(false); // one backup a day

    // ---------- the signed-in person, users, roles, the activity log (lib/users.php) ----------
    if (preg_match('#^/(me|users|roles|activity)(/|$)#', $path)) users_route($path, $method);

    // ---------- alerts for each expert: the bell, the choices, phone push (lib/alerts.php, lib/push.php) ----------
    if (preg_match('#^/alerts(/|$)#', $path)) alerts_route($path, $method);

    // ---------- money: trades, funds, ledger, receivables, report (lib/finance.php; finance.* permissions) ----------
    if (preg_match('#^/finance(/|$)#', $path)) finance_route($path, $method);
    if ($path === '/dashboard' && $method === 'GET') json_out(200, dash_home());
    if ($path === '/dashboard/manager' && $method === 'GET') json_out(200, dash_manager_cached());

    // ---------- error log (lib/errors.php) ----------
    if ($path === '/log-error' && $method === 'POST') {
        // from the browser: at most 60 a minute for the whole panel
        $rate = kv_get('err_rate', ['m' => 0, 'n' => 0]);
        $min = intdiv(now_ms(), 60000);
        $rate = ($rate['m'] ?? 0) === $min ? ['m' => $min, 'n' => ((int) $rate['n']) + 1] : ['m' => $min, 'n' => 1];
        kv_set('err_rate', $rate);
        if ($rate['n'] > 60) json_out(429, ['error' => 'too many']);
        $b = body_json(20000);
        err_record('browser', (string) ($b['message'] ?? ''), (string) ($b['path'] ?? ''), (int) ($b['line'] ?? 0), (string) ($_SESSION['radyab_user'] ?? ''));
        json_out(200, ['ok' => true]);
    }
    if ($path === '/errors' && $method === 'GET') {
        require_perm('errors.view');
        err_purge(false);
        json_out(200, err_list(['source' => (string) ($_GET['source'] ?? ''), 'q' => (string) ($_GET['q'] ?? ''), 'limit' => (int) ($_GET['limit'] ?? 200)]));
    }
    if ($path === '/errors/clear' && $method === 'POST') {
        require_perm('errors.clear');
        err_clear();
        act_log('errors_clear', '', '');
        json_out(200, ['ok' => true]);
    }

    // ---------- state ----------
    if ($path === '/state' && $method === 'GET') {
        if (empty($_GET['idle'])) panel_seen(); // someone is at the panel: the bot asks more often
        json_out(200, panel_state());
    }

    // ---------- ads + follow-up ----------
    if ($path === '/ads' && $method === 'GET') {
        $since = (int) ($_GET['since'] ?? 0);
        $ver = (int) kv_get('seq', 0);
        if ($since && $since === $ver && ($_GET['scope'] ?? '') !== 'old') json_out(200, ['unchanged' => true, 'version' => $ver]);
        if (function_exists('ob_gzhandler') && !ini_get('zlib.output_compression')) ob_start('ob_gzhandler');
        $scope = in_array($_GET['scope'] ?? '', ['live', 'old'], true) ? $_GET['scope'] : 'all';
        // a delta (only what changed) is for a panel that already holds the ads; 'old' is always whole
        $delta = ($since > 0 && $scope !== 'old') ? $since : 0;
        // the archive comes from the page cache (lib/archivecache.php); the searches list and the version stay live
        $lim = min(1000, max(0, (int) ($_GET['limit'] ?? 0)));
        if ($scope === 'old' && $lim > 0) {
            $after = (string) ($_GET['after'] ?? '');
            $page = archive_page($after, $lim);
            json_out(200, ['version' => $ver, 'ads' => $page['ads'], 'searches' => $after === '' ? export_searches_meta() : [], 'scope' => 'old', 'delta' => false, 'next' => $page['next']] + [
                'stages' => CRM_STAGES, 'activeStages' => CRM_ACTIVE_STAGES, 'rejectReasons' => CRM_REJECT_REASONS, 'callResults' => CRM_CALL_RESULTS,
            ]);
        }
        json_out(200, export_ads($scope, $delta, true, min(1000, max(0, (int) ($_GET['limit'] ?? 0))), (string) ($_GET['after'] ?? '')) + [
            'stages' => CRM_STAGES, 'activeStages' => CRM_ACTIVE_STAGES, 'rejectReasons' => CRM_REJECT_REASONS, 'callResults' => CRM_CALL_RESULTS,
        ]);
    }
    // one ad whole (the lists carry a lighter post): the photos and every field, for its drawer
    if (preg_match('#^/ads/([A-Za-z0-9_-]+)$#', $path, $m) && $method === 'GET') {
        $rec = load_ad($m[1]);
        if (!$rec || empty($rec['post'])) json_out(404, ['error' => 'آگهی پیدا نشد']);
        json_out(200, ['token' => $m[1], 'post' => $rec['post']]);
    }
    if (preg_match('#^/ads/([A-Za-z0-9_-]+)/crm$#', $path, $m) && $method === 'POST') {
        $crm = apply_crm($m[1], body_json(100000));
        json_out(200, ['ok' => true, 'version' => (int) kv_get('seq', 0), 'crm' => $crm]);
    }

    // ---------- searches go to the bot through a queue ----------
    if ($path === '/scan' && $method === 'POST') {
        $c = body_json(100000);
        if (trim((string) ($c['query'] ?? '')) === '' && trim((string) ($c['searchUrl'] ?? '')) === '' && empty($c['priceMin']) && empty($c['priceMax'])) {
            json_out(400, ['error' => 'نام خودرو یا محدودهٔ قیمت (یا لینک جستجوی آگهی‌ها) را وارد کنید.']);
        }
        if ($bad = car_price_error($c)) json_out(400, ['error' => $bad]);
        $id = queue_add('scan', $c);
        act_log('search_add', (string) ($c['query'] ?? ''), '');
        json_out(200, ['queued' => true, 'id' => $id]);
    }
    if ($path === '/scan-batch' && $method === 'POST') {
        $items = body_json(200000)['items'] ?? null;
        if (!is_array($items) || !$items || count($items) > 20) json_out(400, ['error' => 'فهرست جستجو نامعتبر است.']);
        foreach ($items as $c) if (is_array($c) && ($bad = car_price_error($c))) json_out(400, ['error' => $bad]);
        foreach ($items as $c) if (is_array($c)) queue_add('scan', $c);
        act_log('search_add', count($items) . ' جستجو', '');
        json_out(200, ['queued' => true, 'count' => count($items)]);
    }
    // Daily cap of each site: shown here at once, applied by the bot at its next check-in.
    if ($path === '/caps' && $method === 'POST') {
        $b = body_json(10000);
        $searches = kv_get('searches', []) ?: [];
        $caps = $searches['__caps']['criteria']['caps'] ?? [];
        foreach (['divar', 'bama', 'hamrah', 'k45'] as $id) {
            if (isset($b[$id]) && $b[$id] !== '') $caps[$id] = max(1, min(5000, (int) $b[$id]));
            elseif (!isset($caps[$id])) $caps[$id] = 5000;
        }
        $searches['__caps'] = ['tokens' => [], 'createdAt' => now_ms(), 'criteria' => ['hidden' => true, 'caps' => $caps]];
        searches_put($searches);
        next_seq();
        queue_add('caps', $caps);
        act_log('settings_change', 'سقف روزانه', '');
        json_out(200, ['ok' => true, 'caps' => $caps, 'later' => true]);
    }
    // How long an ad stays «فعال» / «قدیمی» (days not seen): shown here at once, applied by the bot at its next check-in.
    if ($path === '/life' && $method === 'POST') {
        $b = body_json(10000);
        $a = (int) ($b['activeDays'] ?? 3);
        $a = ($a >= 1 && $a <= 30) ? $a : 3;
        $o = (int) ($b['oldDays'] ?? 14);
        $o = ($o > $a && $o <= 120) ? $o : max(14, $a + 1);
        $life = ['activeDays' => $a, 'oldDays' => $o];
        $searches = kv_get('searches', []) ?: [];
        $searches['__life'] = ['tokens' => [], 'createdAt' => now_ms(), 'criteria' => ['hidden' => true, 'life' => $life]];
        searches_put($searches);
        next_seq();
        queue_add('life', $life);
        act_log('settings_change', 'عمر آگهی', '');
        json_out(200, ['ok' => true, 'life' => $life]);
    }
    // Daily price check of all saved searches, now: the bot lines them up at its next check-in.
    if ($path === '/daily-check' && $method === 'POST') {
        queue_add('daily', []);
        act_log('bot_control', 'بررسی قیمت همین حالا', '');
        json_out(200, ['queued' => true, 'later' => true]);
    }
    // Daily automatic check of a saved search: shown here at once, applied by the bot at its next check-in.
    if ($path === '/search-auto' && $method === 'POST') {
        $b = body_json(10000);
        $key = (string) ($b['key'] ?? '');
        $searches = kv_get('searches', []) ?: [];
        if ($key === '' || !isset($searches[$key])) json_out(404, ['error' => 'این جستجو پیدا نشد']);
        $hour = (int) ($b['hour'] ?? 9);
        $auto = ['on' => !empty($b['on']), 'hour' => ($hour >= 0 && $hour <= 23) ? $hour : 9, 'full' => !empty($b['full'])];
        if ($auto['on'] && ($bad = car_price_error((array) ($searches[$key]['criteria'] ?? [])))) json_out(400, ['error' => $bad]);
        $searches[$key]['auto'] = $auto;
        searches_put($searches);
        next_seq();
        queue_add('auto', ['key' => $key] + $auto);
        act_log('search_edit', 'بررسی خودکار', '');
        json_out(200, ['ok' => true, 'auto' => $auto]);
    }
    // Delete a saved search (no ad is deleted): gone here at once, and the bot does the same on the
    // PC; its run history goes only with withRuns.
    if ($path === '/search-delete' && $method === 'POST') {
        $in = body_json(10000);
        $key = (string) ($in['key'] ?? '');
        $withRuns = !empty($in['withRuns']);
        $searches = kv_get('searches', []) ?: [];
        if ($key === '' || !isset($searches[$key])) json_out(404, ['error' => 'این جستجو پیدا نشد']);
        $bot = bot_status();
        $running = is_array($bot['state']['busyKeys'] ?? null) ? $bot['state']['busyKeys'] : [$bot['state']['busyKey'] ?? null];
        if ($bot['online'] && ($bot['state']['busy'] ?? null) && in_array($key, $running, true)) {
            json_out(409, ['error' => 'این جستجو الان در حال اجراست؛ اول «پایان» را بزنید.']);
        }
        backup_now(true);
        $r = delete_search($key);
        queue_add('del', ['key' => $key, 'withRuns' => $withRuns]);
        act_log('search_delete', 'یک جستجو', '');
        json_out(200, ['ok' => true] + $r);
    }
    // «حذف همهٔ جستجوها»: gone here at once; the bot stops a running search and does the same.
    if ($path === '/search-delete-all' && $method === 'POST') {
        $b = body_json(10000);
        if (trim((string) ($b['confirm'] ?? '')) !== 'حذف') json_out(400, ['error' => 'برای حذف، کلمهٔ «حذف» را بنویسید.']);
        act_log('search_delete_all', 'همهٔ جستجوها', '');
        json_out(200, ['ok' => true] + delete_all_searches(!empty($b['withRuns']), (string) ($_SESSION['radyab_name'] ?? $_SESSION['radyab_user'] ?? '')));
    }
    if (preg_match('#^/queue/([a-z0-9]+)$#', $path, $m) && $method === 'DELETE') {
        $st = db()->prepare('DELETE FROM radyab_queue WHERE id = ? AND taken = 0');
        $st->execute([$m[1]]);
        // already with the bot: ask it to drop it
        if ($st->rowCount() === 0) queue_add('queue', ['qid' => $m[1], 'action' => 'remove']);
        json_out(200, ['ok' => true]);
    }
    if (preg_match('#^/queue/([a-z0-9]+)/move$#', $path, $m) && $method === 'POST') {
        $to = (string) (body_json(10000)['to'] ?? '');
        if (!in_array($to, ['top', 'up', 'down'], true)) json_out(400, ['error' => 'جای تازه نامعتبر است.']);
        queue_add('queue', ['qid' => $m[1], 'action' => 'move', 'to' => $to]);
        json_out(200, ['ok' => true]);
    }
    if ($path === '/queue' && $method === 'DELETE') {
        db()->exec("DELETE FROM radyab_queue WHERE kind = 'scan' AND taken = 0");
        queue_add('queue', ['action' => 'clear']);
        json_out(200, ['ok' => true]);
    }
    if (preg_match('#^/runs/([A-Za-z0-9_-]+)$#', $path, $m) && $method === 'GET') {
        $run = load_run($m[1]);
        if (!$run) json_out(404, ['error' => 'not found']);
        json_out(200, public_run($run));
    }
    if (preg_match('#^/runs/([A-Za-z0-9_-]+)/(continue|pause|resume|stop|cancel|focus)$#', $path, $m) && $method === 'POST') {
        if ($m[2] !== 'focus') { queue_add('cmd', ['runId' => $m[1], 'action' => $m[2]]); act_log('bot_control', 'جستجو', $m[2]); }
        json_out(200, ['ok' => true]);
    }
    if ($path === '/login' && $method === 'POST') json_out(200, ['ok' => true]); // Divar sign-in happens on the PC

    // ---------- phone reminders ----------
    if ($path === '/settings/notify' && $method === 'GET') json_out(200, notify_public());
    if ($path === '/settings/notify' && $method === 'POST') { $r = notify_update(body_json(100000)); act_log('settings_change', 'یادآوری گوشی', ''); json_out(200, $r); }
    if ($path === '/notify/find-chat' && $method === 'POST') json_out(200, notify_find_chat());
    if ($path === '/notify/test' && $method === 'POST') { notify_test(); json_out(200, ['ok' => true]); }
    // SMS sign-in settings (lib/otp.php): the key is the one of the SMS card
    if ($path === '/smslogin' && $method === 'GET') json_out(200, otp_public());
    if ($path === '/smslogin' && $method === 'POST') { $r = otp_save(body_json(5000)); act_log('settings_change', 'ورود با پیامک', ''); json_out(200, $r); }
    if ($path === '/smslogin/test' && $method === 'POST') { $u = perm_user(); if (!$u) json_out(401, ['error' => 'وارد نشده‌اید.']); json_out(200, otp_test_send($u)); }

    // ---------- the bot package for remote updates (raw zip; ?version=…&sha256=…) ----------
    if ($path === '/bot-release' && $method === 'GET') json_out(200, bot_release_info() ?: ['version' => null]);
    if ($path === '/bot-release' && $method === 'POST') {
        $version = (string) ($_GET['version'] ?? '');
        $sha = strtolower((string) ($_GET['sha256'] ?? ''));
        if (!preg_match('/^[\w.-]{1,40}$/', $version) || !preg_match('/^[0-9a-f]{64}$/', $sha)) json_out(400, ['error' => 'نسخه یا اثرانگشت نامعتبر است.']);
        $data = file_get_contents('php://input', false, null, 0, 30 * 1024 * 1024 + 1);
        if ($data === false || $data === '' || strlen($data) > 30 * 1024 * 1024) json_out(400, ['error' => 'فایل خالی یا خیلی بزرگ است.']);
        if (!hash_equals($sha, hash('sha256', $data))) json_out(400, ['error' => 'اثرانگشت فایل نمی‌خواند؛ دوباره بفرستید.']);
        act_log('update', 'بستهٔ ربات', $version);
        json_out(200, ['ok' => true] + bot_release_save($version, $sha, $data));
    }

    // ---------- the ready-made market page (see lib/archivecache.php) ----------
    if ($path === '/market-snapshot' && $method === 'GET') json_out(200, market_snap_get());
    if ($path === '/market-snapshot' && $method === 'POST') json_out(200, market_snap_put());

    if ($path === '/market-names' && $method === 'GET') json_out(200, ['items' => market_names()]);
    if ($path === '/market-names' && $method === 'POST') {
        $item = market_name_save(body_json(5000));
        if (!$item) json_out(400, ['error' => 'نام، مدل و بازهٔ سال را درست وارد کنید.']);
        act_log('settings_change', 'نام بازار', $item['name']);
        json_out(200, ['item' => $item, 'items' => market_names()]);
    }
    if (preg_match('#^/market-names/(M[a-f0-9]{12})$#', $path, $m) && $method === 'DELETE') {
        if (!perm_is_owner()) json_out(403, ['error' => 'حذف نام فقط با مالک است.']);
        market_name_delete($m[1]);
        act_log('settings_change', 'حذف نام بازار', '');
        json_out(200, ['items' => market_names()]);
    }

    // ---------- the daily story (sent by the bot, see /bot/story) ----------
    if ($path === '/story' && $method === 'GET') json_out(200, story_info());
    if (preg_match('#^/story/(\d{4}-\d{2}-\d{2})/([\w.-]+)$#', $path, $m) && $method === 'GET') {
        if (!story_valid($m[1], $m[2])) json_out(404, ['error' => 'not found']);
        story_send(story_dir() . "/{$m[1]}/{$m[2]}", !empty($_GET['download']) ? "radyab-{$m[1]}-{$m[2]}" : null);
    }

    // ---------- backups ----------
    if ($path === '/backups' && $method === 'GET') json_out(200, ['backups' => backups_list()]);
    if ($path === '/backups' && $method === 'POST') { $name = backup_now(true); act_log('backup_make', (string) $name, ''); json_out(200, ['ok' => true, 'name' => $name, 'backups' => backups_list()]); }
    if ($path === '/backups/restore' && $method === 'POST') { act_log('backup_restore', '', ''); json_out(200, ['ok' => true, 'count' => backup_restore(body_json())]); }
    if (preg_match('#^/backups/([A-Za-z0-9._-]+)$#', $path, $m) && $method === 'GET') {
        $file = backup_path($m[1]);
        if (!is_file($file)) json_out(404, ['error' => 'not found']);
        header('Content-Type: application/gzip');
        header('Content-Disposition: attachment; filename="' . $m[1] . '"');
        header('Cache-Control: no-store');
        readfile($file);
        exit;
    }

    json_out(404, ['error' => 'not found']);
} catch (CrmError $e) {
    json_out(400, ['error' => $e->getMessage()]);
} catch (Throwable $e) {
    error_log('radyab: ' . $e->getMessage() . ' @' . $e->getFile() . ':' . $e->getLine());
    err_record('php', get_class($e) . ': ' . $e->getMessage(), $e->getFile(), $e->getLine(), (string) ($_SESSION['radyab_user'] ?? ''));
    json_out(500, ['error' => 'خطای سرور. اگر تکرار شد، خبر بدهید.']);
}
