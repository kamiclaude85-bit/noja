<?php
/* The expert half of tests/stage5.test.js, run after stage5-check.php on the same site: php stage5-expert-check.php <site> <mine> <other> */
define('RADYAB', true);
[, $site, $mine, $other] = $argv;
require $site . '/lib/boot.php';
radyab_config();
foreach (['crm', 'notify', 'store', 'perm', 'activity', 'errors', 'contacts', 'leads', 'leadpay', 'leadvisit', 'finance', 'push', 'alerts', 'users', 'cases', 'casework', 'casemoney', 'jalali'] as $f) if (is_file($site . "/lib/$f.php")) require_once $site . "/lib/$f.php";
$pdo = db();
radyab_schema($pdo, RADYAB_DB_DRIVER);
perm_tables();
$_SESSION = ['radyab_user' => 'e1', 'radyab_uid' => 'e1'];
$home = array_column(dash_home()['cases'], 'id');
$list = array_column(cases_list(false), 'id');
echo json_encode(['dash' => $home === [$mine], 'list' => $list === [$mine], 'seeMine' => case_visible(case_load($mine)), 'seeOther' => case_visible(case_load($other))]);
