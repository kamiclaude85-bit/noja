<?php
/*
 * Every route of the API must have a rule (lib/routes.php) — otherwise a new route could be forgotten and
 * left open. Reads the source of api.php, lib/leads.php and lib/users.php, makes a sample address for
 * each route it finds, and reports the ones no rule knows. Also checks that every rule is well formed.
 *   php routes-check.php <host folder>
 */
define('RADYAB', true);
$dir = $argv[1];
require $dir . '/lib/boot.php';

$sources = [$dir . '/api.php', $dir . '/lib/leads.php', $dir . '/lib/users.php', $dir . '/lib/finance.php', $dir . '/lib/alerts.php'];
$found = [];
foreach ($sources as $f) {
    $code = file_get_contents($f);
    // $path === '/x'
    preg_match_all("~\\\$path === '(/[^']*)'~", $code, $m);
    foreach ($m[1] as $p) if ($p !== '/') $found[$p] = $f; // (the bare «/» is the router's own address fix)
    // preg_match('#^/x/([a-z]+)$#', $path
    preg_match_all("~preg_match\\('(#\\^[^']*\\$#)', \\\$path~", $code, $m);
    foreach ($m[1] as $re) {
        $s = substr($re, 2, -2);                       // without #^ and $#
        $s = preg_replace_callback('~\\((?:[^()]|\\([^()]*\\))*\\)~', function ($g) {
            $x = $g[0];
            if (strpos($x, 'L[a-f0-9]{14}') !== false) return 'L0123456789abcd';
            if (strpos($x, 'M[a-f0-9]{12}') !== false) return 'M0123456789ab';
            if (strpos($x, '[a-f0-9]{8}') !== false) return '01234567';
            if (strpos($x, '\\d{4}-\\d{2}-\\d{2}') !== false) return '2026-01-01';
            if (strpos($x, '|') !== false) return explode('|', trim($x, '()'))[0];
            if (strpos($x, '\\w.') !== false) return 'story.mp4';
            return 'abc123';
        }, $s);
        $s = str_replace('\\.', '.', $s);
        $found[$s] = $f;
    }
}
$missing = [];
foreach ($found as $path => $f) if (!route_known($path)) $missing[] = $path . ' (' . basename($f) . ')';

// every rule is well formed: a known kind, a permission that exists
$bad = [];
$cat = perm_catalog();
foreach (route_rules() as $r) {
    [$methods, $re, $kind, $perm] = $r;
    if (!in_array($kind, ['public', 'bot', 'user', 'perm', 'any'], true)) $bad[] = "$re: kind $kind";
    if ($kind === 'perm' && !isset($cat[$perm])) $bad[] = "$re: unknown permission " . json_encode($perm);
    if ($kind === 'any') foreach ((array) $perm as $p) if (!isset($cat[$p])) $bad[] = "$re: unknown permission $p";
    if (in_array($kind, ['public', 'bot', 'user'], true) && $perm !== null) $bad[] = "$re: a $kind route has no permission";
}
// the preset roles hold only permissions that exist
foreach (perm_default_roles() as $id => $role) foreach ($role['perms'] as $p) if (!isset($cat[$p])) $bad[] = "role $id: unknown permission $p";

// a route is public or bot-only only on purpose: this is the whole list
$open = [];
foreach (route_rules() as $r) if (in_array($r[2], ['public', 'bot'], true)) $open[] = $r[2] . ' ' . implode('/', $r[0]) . ' ' . $r[1];

echo json_encode(['routes' => count($found), 'rules' => count(route_rules()), 'missing' => $missing, 'bad' => $bad, 'open' => $open, 'found' => array_keys($found)], JSON_UNESCAPED_UNICODE);
