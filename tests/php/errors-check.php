<?php
/*
 * PHP side of the error log, run by tests/host.e2e.js against the test host:
 *   php errors-check.php <host folder> <scrub-cases.json>
 * Prints one JSON object with what the test asserts.
 */
define('RADYAB', true);
require $argv[1] . '/lib/boot.php';
radyab_config();
$out = [];

// the same cleaning cases as the bot's (tests/errlog.test.js)
$bad = [];
foreach (json_decode(file_get_contents($argv[2]), true) as [$in, $want]) {
    $got = err_scrub($in);
    if ($got !== $want) $bad[] = [$in, $want, $got];
}
$out['scrubBad'] = $bad;

// grouping: the same error three times is one row
for ($i = 0; $i < 3; $i++) err_record('php', 'Undefined variable at 0912 345 6789', '/home/secret/folder/lib/store.php', 10 + $i, 'owner');
$rows = err_list(['source' => 'php'])['errors'];
$out['group'] = array_values(array_filter($rows, fn ($r) => strpos($r['message'], 'Undefined variable') === 0));

// the leads code: only the kind of the error
err_record('php', 'TypeError: lead علی رضایی 09123456789', '/x/lib/leads.php', 5, 'owner');
$out['lead'] = array_values(array_filter(err_list()['errors'], fn ($r) => $r['path'] === 'leads.php'));

// alert: 10 in an hour is one message; more in the same hour is still one; an hour later still one (once a day, in the owner's bell); a day later, another
db()->exec("DELETE FROM radyab_errors WHERE message LIKE 'alert-test%'");
kv_set('err_alerts', []);
for ($i = 0; $i < 25; $i++) err_record('bot', 'alert-test one', 'scanner.js', 1);
$out['alerts1'] = count(kv_get('err_alerts', []));
$fp = db()->query("SELECT fp FROM radyab_errors WHERE message = 'alert-test one'")->fetchColumn();
db()->prepare('UPDATE radyab_errors SET alerted_at = ? WHERE fp = ?')->execute([now_ms() - 2 * 3600000, $fp]);
err_record('bot', 'alert-test one', 'scanner.js', 1);
$out['alertsSameDay'] = count(kv_get('err_alerts', []));
db()->prepare('UPDATE radyab_errors SET alerted_at = ? WHERE fp = ?')->execute([now_ms() - 25 * 3600000, $fp]);
err_record('bot', 'alert-test one', 'scanner.js', 1);
$alerts = kv_get('err_alerts', []);
$out['alerts2'] = count($alerts);
$out['alertText'] = $alerts ? $alerts[count($alerts) - 1]['text'] : '';

// 90 days
err_record('php', 'old error to purge', 'boot.php', 1);
db()->exec("UPDATE radyab_errors SET last_at = " . (now_ms() - 91 * 86400000) . " WHERE message = 'old error to purge'");
$out['purged'] = err_purge(true);
$out['oldLeft'] = (int) db()->query("SELECT COUNT(*) FROM radyab_errors WHERE message = 'old error to purge'")->fetchColumn();

// a source that is not one of the three is not saved; an empty message is not saved
$out['badSource'] = err_record('other', 'x', 'a.php', 1);
$out['empty'] = err_record('php', '   ', 'a.php', 1);

echo json_encode($out, JSON_UNESCAPED_UNICODE);
