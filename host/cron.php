<?php
/*
 * Run every minute from the host's cron (cPanel → Cron Jobs):
 *   /usr/local/bin/php /home/nojakash/radyab.nojakasht.com/cron.php > /dev/null 2>&1
 * Sends due phone reminders even when nobody has the panel open and the PC is off,
 * and takes the daily backup.
 */
declare(strict_types=1);
if (PHP_SAPI !== 'cli') { http_response_code(403); exit('Forbidden'); }
define('RADYAB', true);
require __DIR__ . '/lib/boot.php';
require __DIR__ . '/lib/crm.php';
require __DIR__ . '/lib/notify.php';
require __DIR__ . '/lib/store.php';
require __DIR__ . '/lib/leads.php';
require __DIR__ . '/lib/leadpay.php';
require __DIR__ . '/lib/jalali.php';
require __DIR__ . '/lib/leadvisit.php';
require __DIR__ . '/lib/finance.php';
require __DIR__ . '/lib/sellmatch.php';
require __DIR__ . '/lib/contacts.php';

radyab_config();
$sent = notify_tick(true);
leads_alert_tick();
backup_now(false);
err_purge(false); // the error log keeps 90 days
echo "ok, sent $sent\n";
