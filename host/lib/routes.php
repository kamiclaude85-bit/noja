<?php
/*
 * Who may call each route of the online panel's API. Deny by default: a route that is not in this list
 * answers «not found» before any handler runs, so a new route cannot be left open by forgetting a check.
 * (tests/php/routes-check.php reads api.php and leads.php and fails when a route there has no rule here.)
 *
 *   public   no sign-in (the sign-in itself; a machine's own key inside)
 *   bot      the PC bot's key (X-Radyab-Key)
 *   user     any signed-in user (and one who must still change a temporary password)
 *   perm     a permission of perm.php; 'any' a list of them (one is enough)
 */
declare(strict_types=1);

if (!defined('RADYAB')) { http_response_code(403); exit('Forbidden'); }

const ROUTE_ANY_MARKET = ['market.ads', 'market.prices', 'market.searches', 'market.bot'];

function route_rules(): array {
    $lead = '#^/leads/(L[a-f0-9]{14})$#';
    return [
        // sign-in and machines
        [['POST', 'DELETE'], '#^/session$#', 'public', null],
        [['GET'], '#^/session/methods$#', 'public', null],
        [['POST'], '#^/session/sms(/verify)?$#', 'public', null],
        [['POST'], '#^/lead-intake$#', 'public', null],
        [['POST'], '#^/vardast-webhook$#', 'public', null],
        [['GET', 'POST'], '#^/vardast/settings$#', 'perm', 'settings.manage'],
        // the bot: its own key only
        [['POST'], '#^/bot/sync$#', 'bot', null],
        [['POST'], '#^/bot/poll$#', 'bot', null],
        [['GET'], '#^/bot/ads$#', 'bot', null],
        [['GET'], '#^/bot/release$#', 'bot', null],
        [['GET'], '#^/bot/release/zip$#', 'bot', null],
        [['POST'], '#^/bot/story$#', 'bot', null],
        [['POST'], '#^/bot/catalog$#', 'bot', null],
        [['GET'], '#^/cases/match-feed$#', 'bot', null],
        [['POST'], '#^/cases/matches$#', 'bot', null],
        [['GET'], '#^/leads/match-feed$#', 'bot', null],
        [['POST'], '#^/leads/matches$#', 'bot', null],
        // the signed-in person
        [['GET'], '#^/me$#', 'user', null],
        [['POST'], '#^/me/password$#', 'user', null],
        [['POST'], '#^/me/logout-all$#', 'user', null],
        [['POST'], '#^/me/broker$#', 'perm', 'settings.manage'],
        [['POST'], '#^/log-error$#', 'user', null],
        [['GET'], '#^/state$#', 'user', null],
        // leads
        [['GET'], '#^/leads$#', 'perm', 'leads.view'],
        [['POST'], '#^/leads$#', 'perm', 'leads.add'],
        [['POST'], '#^/leads/import$#', 'perm', 'leads.import'],
        [['GET'], '#^/leads/export\.csv$#', 'perm', 'leads.export'],
        [['GET', 'POST'], '#^/leads/settings$#', 'perm', 'leads.settings'],
        [['POST'], '#^/leads/redistribute$#', 'perm', 'leads.assign'],
        [['POST'], '#^/leads/transfer$#', 'perm', 'leads.assign'],
        [['POST'], '#^/leads/keys$#', 'perm', 'leads.settings'],
        [['DELETE'], '#^/leads/keys/([a-f0-9]{8})$#', 'perm', 'leads.settings'],
        [['GET', 'POST'], '#^/leads/pay-settings$#', 'perm', 'leads.settings'],
        [['GET', 'POST'], '#^/leads/messages$#', 'perm', 'leads.settings'],
        [['POST'], '#^/leads/(L[a-f0-9]{14})/handoff$#', 'perm', 'leads.edit'],
        // the cases (cases.php)
        // the SMS log, test mode, blacklist (lib/sms.php)
        [['GET'], '#^/smslog$#', 'perm', 'sms.view'],
        [['GET'], '#^/smslog/settings$#', 'perm', 'sms.view'],
        [['POST'], '#^/smslog/settings$#', 'perm', 'sms.manage'],
        [['GET'], '#^/smslog/blacklist$#', 'perm', 'sms.view'],
        [['POST'], '#^/smslog/blacklist$#', 'perm', 'sms.manage'],
        [['POST'], '#^/smslog/preview$#', 'perm', 'sms.view'],
        [['POST'], '#^/smslog/credit$#', 'perm', 'sms.manage'],
        [['GET'], '#^/cases$#', 'perm', 'cases.view'],
        [['GET'], '#^/cases/(C[a-f0-9]{14})$#', 'perm', 'cases.view'],
        [['POST'], '#^/cases/(C[a-f0-9]{14})$#', 'perm', 'cases.edit'],
        [['POST'], '#^/cases/(C[a-f0-9]{14})/delete$#', 'perm', 'cases.delete'],
        [['POST'], '#^/cases/(C[a-f0-9]{14})/finish$#', 'perm', 'cases.edit'],
        [['POST'], '#^/cases/test$#', 'perm', 'cases.edit'],
        [['POST'], '#^/cases/(C[a-f0-9]{14})/test$#', 'perm', 'cases.edit'],
        [['GET'], '#^/cases/pending-leads$#', 'perm', 'cases.view'],
        [['POST'], '#^/cases/handoff-bulk$#', 'perm', 'cases.edit'],
        [['POST'], '#^/cases/(C[a-f0-9]{14})/undo$#', 'perm', 'cases.edit'],
        [['GET'], '#^/cases/(C[a-f0-9]{14})/money$#', 'perm', 'cases.view'],
        [['POST'], '#^/cases/(C[a-f0-9]{14})/ledger$#', 'perm', 'cases.edit'],
        [['POST'], '#^/cases/(C[a-f0-9]{14})/ledger/([a-f0-9]{12})$#', 'perm', 'leads.pay_confirm'],
        [['POST'], '#^/cases/(C[a-f0-9]{14})/ledger-start$#', 'perm', 'cases.refund'],
        [['POST'], '#^/cases/(C[a-f0-9]{14})/service-kept$#', 'perm', 'cases.refund'],
        [['POST'], '#^/cases/(C[a-f0-9]{14})/refund$#', 'perm', 'cases.refund'],
        [['GET'], '#^/cases/(C[a-f0-9]{14})/ads$#', 'perm', 'cases.view'],
        [['POST'], '#^/cases/(C[a-f0-9]{14})/ad$#', 'perm', 'cases.edit'],
        [['POST'], '#^/cases/(C[a-f0-9]{14})/run-now$#', 'perm', 'cases.edit'],
        [['POST'], '#^/leads/(L[a-f0-9]{14})/pay$#', 'perm', 'leads.edit'],
        [['POST'], '#^/leads/(L[a-f0-9]{14})/pay/([a-f0-9]{8})$#', 'perm', 'leads.pay_confirm'],
        [['POST'], '#^/leads/(L[a-f0-9]{14})/contract$#', 'perm', 'leads.pay_confirm'],
        [['POST'], '#^/leads/(L[a-f0-9]{14})/msg$#', 'perm', 'leads.edit'],
        [['POST'], '#^/leads/(L[a-f0-9]{14})/contract-print$#', 'perm', 'leads.edit'],
        [['POST'], '#^/leads/(L[a-f0-9]{14})/contract-data$#', 'perm', 'leads.edit'],
        [['GET'], '#^/leads/contracts$#', 'perm', 'leads.edit'],
        [['GET'], '#^/dashboard$#', 'perm', 'dash.view'],
        [['GET'], '#^/dashboard/manager$#', 'perm', 'dash.manager'],
        [['GET'], '#^/seller-matches$#', 'perm', 'leads.view'],
        [['GET'], '#^/seller-matches/summary$#', 'perm', 'dash.manager'],
        [['POST'], '#^/seller-matches/(L[a-f0-9]{14})/(L[a-f0-9]{14})$#', 'perm', 'leads.edit'],
        [['GET'], '#^/leads/visits$#', 'perm', 'leads.view'],
        [['POST'], '#^/leads/visits$#', 'perm', 'leads.edit'],
        [['POST'], '#^/leads/visits/([a-f0-9]{8})$#', 'perm', 'leads.edit'],
        [['POST'], '#^/leads/(L[a-f0-9]{14})/trade$#', 'perm', 'finance.edit'],
        [['POST'], '#^/leads/(L[a-f0-9]{14})/settle$#', 'perm', 'finance.edit'],
        [['POST'], $lead, 'perm', 'leads.edit'],
        [['DELETE'], $lead, 'perm', 'leads.delete'],
        // ads, searches, the bot's controls
        [['GET'], '#^/ads$#', 'any', ['market.ads', 'market.prices', 'market.searches']],
        [['GET'], '#^/ads/([A-Za-z0-9_-]+)$#', 'any', ['market.ads', 'market.prices', 'market.searches']],
        [['POST'], '#^/ads/([A-Za-z0-9_-]+)/crm$#', 'perm', 'market.ads_edit'],
        [['POST'], '#^/(scan|scan-batch|search-auto|search-delete|search-delete-all)$#', 'perm', 'market.searches'],
        [['DELETE', 'POST'], '#^/queue(/[a-z0-9]+(/move)?)?$#', 'perm', 'market.searches'],
        [['GET'], '#^/runs/([A-Za-z0-9_-]+)$#', 'any', ROUTE_ANY_MARKET],
        [['POST'], '#^/runs/([A-Za-z0-9_-]+)/(continue|pause|resume|stop|cancel|focus)$#', 'perm', 'market.bot'],
        [['POST'], '#^/(caps|life|daily-check|login)$#', 'perm', 'market.bot'],
        [['GET', 'POST'], '#^/market-snapshot$#', 'any', ['market.ads', 'market.prices', 'market.searches']],
        [['GET'], '#^/story$#', 'perm', 'market.ads'],
        [['GET'], '#^/story/(\d{4}-\d{2}-\d{2})/([\w.-]+)$#', 'perm', 'market.ads'],
        // settings, backups and the bot package
        [['GET', 'POST'], '#^/market-names$#', 'any', ['market.searches', 'market.bot', 'leads.edit']],
        [['DELETE'], '#^/market-names/(M[a-f0-9]{12})$#', 'user', null], // the handler lets only the owner
        [['GET', 'POST'], '#^/settings/notify$#', 'perm', 'settings.manage'],
        [['POST'], '#^/notify/(find-chat|test)$#', 'perm', 'settings.manage'],
        [['GET', 'POST'], '#^/smslogin$#', 'perm', 'settings.manage'],
        [['POST'], '#^/smslogin/test$#', 'perm', 'settings.manage'],
        [['GET', 'POST'], '#^/bot-release$#', 'perm', 'backup.manage'],
        [['GET', 'POST'], '#^/backups$#', 'perm', 'backup.manage'],
        [['POST'], '#^/backups/restore$#', 'perm', 'backup.manage'],
        [['GET'], '#^/backups/([A-Za-z0-9._-]+)$#', 'perm', 'backup.manage'],
        // users, roles, the logs
        [['GET', 'POST'], '#^/users$#', 'perm', 'users.manage'],
        [['POST'], '#^/users/([A-Za-z0-9_-]+)$#', 'perm', 'users.manage'],
        [['POST'], '#^/users/([A-Za-z0-9_-]+)/reset$#', 'perm', 'users.manage'],
        [['POST'], '#^/users/([A-Za-z0-9_-]+)/logout-all$#', 'perm', 'users.manage'],
        [['POST'], '#^/users/([A-Za-z0-9_-]+)/delete$#', 'perm', 'users.manage'],
        [['GET', 'POST'], '#^/roles$#', 'perm', 'users.manage'],
        [['POST', 'DELETE'], '#^/roles/([A-Za-z0-9_-]+)$#', 'perm', 'users.manage'],
        [['GET'], '#^/activity$#', 'perm', 'activity.view'],
        // money (lib/finance.php): numbers only with finance.view; writes with finance.edit / finance.settings
        [['GET'], '#^/finance/(report|receivables|experts)$#', 'perm', 'finance.view'],
        [['GET'], '#^/finance/lead/(L[a-f0-9]{14})$#', 'perm', 'finance.view'],
        [['GET'], '#^/finance/mine$#', 'perm', 'account.own'], // only the signed-in user's own statement: it takes no user id
        [['GET'], '#^/finance/ledger$#', 'perm', 'finance.view'],
        [['POST'], '#^/finance/ledger$#', 'perm', 'finance.edit'],
        [['POST', 'DELETE'], '#^/finance/ledger/([a-f0-9]{8})$#', 'perm', 'finance.edit'],
        [['GET', 'POST'], '#^/finance/settings$#', 'perm', 'finance.settings'],
        [['GET', 'POST'], '#^/finance/sources$#', 'perm', 'finance.settings'],
        // phase 5: contacts bank and bulk SMS (lib/contacts.php)
        [['GET'], '#^/contacts$#', 'perm', 'contacts.manage'],
        [['POST'], '#^/contacts/(preview|import)$#', 'perm', 'contacts.manage'],
        [['POST', 'DELETE'], '#^/contacts/(C[a-f0-9]{14})$#', 'perm', 'contacts.manage'],
        [['POST'], '#^/contacts/(C[a-f0-9]{14})/lead$#', 'perm', 'contacts.manage'],
        [['GET', 'POST'], '#^/sms/settings$#', 'perm', 'sms.bulk'],
        [['POST'], '#^/sms/audience$#', 'perm', 'sms.bulk'],
        [['GET', 'POST'], '#^/sms/campaigns$#', 'perm', 'sms.bulk'],
        [['GET'], '#^/sms/campaigns/(S[a-f0-9]{10})$#', 'perm', 'sms.bulk'],
        [['POST'], '#^/sms/campaigns/(S[a-f0-9]{10})/run$#', 'perm', 'sms.bulk'],
        // alerts of each expert: the bell, the choices, the phone (any signed-in user); the global settings need settings.manage
        [['GET'], '#^/alerts$#', 'user', null],
        [['POST'], '#^/alerts/(read|delete|subscribe|unsubscribe|test)$#', 'user', null],
        [['GET', 'POST'], '#^/alerts/prefs$#', 'user', null],
        [['GET', 'POST'], '#^/alerts/settings$#', 'perm', 'settings.manage'],
        [['GET'], '#^/errors$#', 'perm', 'errors.view'],
        [['POST'], '#^/errors/clear$#', 'perm', 'errors.clear'],
    ];
}

/** The rule for this request, or null. */
function route_find(string $method, string $path): ?array {
    foreach (route_rules() as $r) {
        if (in_array($method, $r[0], true) && preg_match($r[1], $path)) return ['kind' => $r[2], 'perm' => $r[3]];
    }
    return null;
}

/** Is there any rule for this path whatever the method (for the route check of the tests)? */
function route_known(string $path): bool {
    foreach (route_rules() as $r) if (preg_match($r[1], $path)) return true;
    return false;
}

/**
 * Enforces the rule before any handler runs. Unknown route: 404. A user who must still change a temporary
 * password may only reach «user» routes that are about the password and the sign-out.
 */
function route_guard(string $method, string $path): void {
    $rule = route_find($method, $path);
    if ($rule === null) json_out(404, ['error' => 'not found']);
    switch ($rule['kind']) {
        case 'public': return;
        case 'bot': require_bot(); return;
    }
    require_user();
    // CSRF: every state-changing request of a signed-in user must carry the session's token (public and bot routes are exempt above)
    if (!in_array($method, ['GET', 'HEAD', 'OPTIONS'], true)) {
        $tok = $_SERVER['HTTP_X_CSRF_TOKEN'] ?? '';
        $mine = $_SESSION['radyab_csrf'] ?? '';
        if (!is_string($tok) || !is_string($mine) || $mine === '' || !hash_equals($mine, $tok)) {
            json_out(403, ['error' => 'نشست منقضی شد؛ صفحه را دوباره باز کنید.', 'csrf' => true]);
        }
    }
    $u = perm_user();
    if ($u && $u['mustChange'] && !in_array($path, ['/me', '/me/password', '/log-error'], true)) {
        json_out(403, ['error' => 'اول رمز موقت را عوض کنید.', 'mustChange' => true]);
    }
    if ($rule['kind'] === 'user') return;
    $need = is_array($rule['perm']) ? $rule['perm'] : [$rule['perm']];
    foreach ($need as $p) if (radyab_can($p)) return;
    json_out(403, ['error' => 'برای این کار مجوز ندارید.']);
}
