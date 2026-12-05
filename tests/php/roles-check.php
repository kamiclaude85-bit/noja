<?php
/*
 * PHP side of tests/roles.e2e.js: the activity log's rules, and the phone masking, on the test host's database.
 *   php roles-check.php <host folder>
 */
define('RADYAB', true);
require $argv[1] . '/lib/boot.php';
require $argv[1] . '/lib/crm.php';
require $argv[1] . '/lib/notify.php';
require $argv[1] . '/lib/store.php';
require $argv[1] . '/lib/leads.php';
radyab_config();
perm_tables();
$out = [];
$actor = ['id' => 'ux1', 'name' => 'Tester'];

// edits of one field in a row become one row: first value → last value; back to the first: the row goes
db()->exec("DELETE FROM radyab_log WHERE actor_id = 'ux1'");
act_log('lead_edit', 'علی', '', 'مرحله', 'new', 'needs', $actor);
act_log('lead_edit', 'علی', '', 'مرحله', 'needs', 'sent', $actor);
act_log('lead_edit', 'علی', '', 'مرحله', 'sent', 'visit', $actor);
$rows = db()->query("SELECT detail FROM radyab_log WHERE actor_id = 'ux1' AND action = 'lead_edit'")->fetchAll();
$out['merged'] = array_column($rows, 'detail');
act_log('lead_edit', 'علی', '', 'مرحله', 'visit', 'new', $actor);   // back to the first value
$out['mergedBack'] = (int) db()->query("SELECT COUNT(*) FROM radyab_log WHERE actor_id = 'ux1' AND action = 'lead_edit'")->fetchColumn();
act_log('lead_edit', 'مریم', '', 'مرحله', 'new', 'needs', $actor);    // another lead: its own row
act_log('lead_edit', 'مریم', '', 'شهر', 'a', 'b', $actor);           // another field: its own row
$out['separate'] = (int) db()->query("SELECT COUNT(*) FROM radyab_log WHERE actor_id = 'ux1' AND action = 'lead_edit'")->fetchColumn();

// no phone number ever enters the log
act_log('lead_note', 'یادداشت', 'زنگ به 09123334455 و ۰۹۱۲۳۳۳۴۴۵۵ و +98 912 333 4455', null, null, null, $actor);
$row = db()->query("SELECT target, detail FROM radyab_log WHERE actor_id = 'ux1' AND action = 'lead_note'")->fetch();
$out['noteDetail'] = $row['detail'];

// 90 days
db()->prepare('INSERT INTO radyab_log (at, actor_id, actor_name, action, target, detail, device) VALUES (?, ?, ?, ?, ?, ?, ?)')
    ->execute([now_ms() - 91 * 86400000, 'ux1', 'Tester', 'old_event', '', '', 'کامپیوتر']);
$out['purged'] = act_purge(true);
$out['oldLeft'] = (int) db()->query("SELECT COUNT(*) FROM radyab_log WHERE action = 'old_event'")->fetchColumn();
$out['keepDays'] = ACT_KEEP_DAYS;

// masking
$out['mask'] = [lead_mask_phone('09123334455'), lead_mask_phone('+98 912 333 4455'), lead_mask_phone('۰۹۱۲۳۳۳۴۴۵۵'), lead_mask_text('زنگ بزن 09123334455 یا ۰۹۱۲۳۳۳۴۴۵۶ ممنون')];

echo json_encode($out, JSON_UNESCAPED_UNICODE);
