<?php
/*
 * Run every minute from the host's cron (cPanel → Cron Jobs):
 *   /usr/local/bin/php /home/cargozin/radyab.car-gozin.com/cron.php > /dev/null 2>&1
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

radyab_config();
// one-time: the saved searches' token lists become rows (idempotent; the old blob is kept as searches_legacy)
try { searches_ready(); } catch (Throwable $e) { err_record('php', $e->getMessage(), basename($e->getFile()), $e->getLine(), ''); }
$sent = notify_tick(true);
leads_alert_tick();
// per-expert alerts: new fits, price drops, sold; held ones after quiet hours; the phone queue.
// A failure here is logged and must not stop the backup below.
try { $al = alerts_tick(); } catch (Throwable $e) { err_record('php', $e->getMessage(), basename($e->getFile()), $e->getLine(), ''); $al = ['made' => 0, 'dry' => true]; }
// the manager dashboard's counters are built here, once a minute, and read from the cache by the panels
try { dash_manager_cached(true); } catch (Throwable $e) { err_record('php', $e->getMessage(), basename($e->getFile()), $e->getLine(), ''); }
backup_now(false);
vardast_purge(false); // seen Vardast event ids: 30 days
err_purge(false); // the error log keeps 90 days
mem_guard('cron');
echo "ok, sent $sent, alerts " . $al['made'] . ($al['dry'] ? ' (dry run)' : '') . "\n";
