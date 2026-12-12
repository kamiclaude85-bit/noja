<?php
/*
 * Phase 5 — the contacts bank and bulk SMS (managers / partners only: contacts.manage, sms.bulk).
 * A contact is a phone number (normalised like a lead's, unique) with tags; a number that is already a lead is marked, never copied into a second lead.
 * Bulk SMS goes through the same sms.ir sender settings as notify.php / leadpay.php (free text from the SMS line).
 * Safety: opt-out contacts and numbers texted in the last 3 days are skipped, a daily cap, small batches with a short delay, one log row per contact.
 * In tests the environment variable RADYAB_SMS_STUB (a file path) replaces the sender: the text is appended to that file and nothing is sent.
 */
declare(strict_types=1);

if (!defined('RADYAB')) { http_response_code(403); exit('Forbidden'); }

const CT_RECENT_DAYS = 3;
const CT_SMS_DEFAULT = ['dailyCap' => 200, 'optOutLine' => 'لغو ۱۱', 'unitPrice' => 0, 'batch' => 20, 'delayMs' => 400];

function ct_tables(): void
{
    static $done = false;
    if ($done) return;
    $sqlite = RADYAB_DB_DRIVER === 'sqlite';
    $text = $sqlite ? 'TEXT' : 'LONGTEXT';
    $id = $sqlite ? 'INTEGER PRIMARY KEY AUTOINCREMENT' : 'BIGINT AUTO_INCREMENT PRIMARY KEY';
    $engine = $sqlite ? '' : ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';
    $pdo = db();
    $pdo->exec("CREATE TABLE IF NOT EXISTS radyab_contacts (id VARCHAR(20) PRIMARY KEY, phone VARCHAR(16) NOT NULL, rec $text NOT NULL, created BIGINT NOT NULL DEFAULT 0)$engine");
    try { $pdo->exec('CREATE UNIQUE INDEX ' . ($sqlite ? 'IF NOT EXISTS ' : '') . 'radyab_contacts_phone ON radyab_contacts (phone)'); } catch (Throwable $e) { /* there */ }
    $pdo->exec("CREATE TABLE IF NOT EXISTS radyab_sms_camp (id VARCHAR(16) PRIMARY KEY, rec $text NOT NULL, created BIGINT NOT NULL DEFAULT 0)$engine");
    $pdo->exec("CREATE TABLE IF NOT EXISTS radyab_sms_log (id $id, camp VARCHAR(16) NOT NULL, contact VARCHAR(20) NOT NULL, phone VARCHAR(16) NOT NULL, st VARCHAR(10) NOT NULL, reason VARCHAR(200) NOT NULL DEFAULT '', at BIGINT NOT NULL DEFAULT 0)$engine");
    try { $pdo->exec('CREATE INDEX ' . ($sqlite ? 'IF NOT EXISTS ' : '') . 'radyab_sms_log_camp ON radyab_sms_log (camp, st)'); } catch (Throwable $e) { /* there */ }
    $done = true;
}

// ---------- contacts ----------
function ct_all(): array
{
    ct_tables();
    $out = [];
    foreach (db()->query('SELECT rec FROM radyab_contacts ORDER BY created DESC, id DESC')->fetchAll() as $r) { $v = jdec($r['rec']); if (is_array($v)) $out[] = $v; }
    return $out;
}

function ct_load(string $id): ?array
{
    ct_tables();
    $st = db()->prepare('SELECT rec FROM radyab_contacts WHERE id = ?');
    $st->execute([$id]);
    $v = jdec((string) $st->fetchColumn());
    return is_array($v) ? $v : null;
}

function ct_save(array $c): void
{
    ct_tables();
    db()->prepare('UPDATE radyab_contacts SET rec = ? WHERE id = ?')->execute([jenc($c), $c['id']]);
}

/** phone → lead id of every lead that has a phone. */
function ct_lead_phones(): array
{
    leads_table();
    $out = [];
    foreach (db()->query("SELECT id, phone FROM radyab_leads WHERE phone <> ''")->fetchAll() as $r) $out[$r['phone']] = $r['id'];
    return $out;
}

function ct_tags($v): array
{
    if (is_string($v)) $v = preg_split('/[,،;\n]+/u', $v) ?: [];
    if (!is_array($v)) return [];
    $out = [];
    foreach ($v as $t) { if (!is_scalar($t)) continue; $t = mb_substr(trim((string) $t), 0, 30); if ($t !== '' && !in_array($t, $out, true)) $out[] = $t; }
    return array_slice($out, 0, 10);
}

function ct_state(array $c, array $leadPhones): string
{
    if (!empty($c['optOut'])) return 'optout';
    if (!empty($c['leadId']) || isset($leadPhones[$c['phone']])) return 'lead';
    return 'new';
}

/** Read rows (name, phone, tags, note) and sort them: new / duplicate (already a contact, or twice in the file) / invalid. Nothing is saved here. */
function ct_classify(array $rows): array
{
    $have = [];
    foreach (ct_all() as $c) $have[$c['phone']] = true;
    $leads = ct_lead_phones();
    $seen = [];
    $out = ['new' => [], 'duplicate' => 0, 'invalid' => [], 'alreadyLead' => 0, 'total' => 0];
    foreach (array_slice($rows, 0, 5000) as $i => $r) {
        if (!is_array($r)) continue;
        $out['total']++;
        $key = lead_phone_key($r['phone'] ?? '');
        if ($key === '') { if (count($out['invalid']) < 200) $out['invalid'][] = ['row' => $i + 1, 'name' => mb_substr(trim((string) ($r['name'] ?? '')), 0, 60), 'phone' => mb_substr(trim((string) ($r['phone'] ?? '')), 0, 20)]; else $out['invalidMore'] = true; continue; }
        if (isset($have[$key]) || isset($seen[$key])) { $out['duplicate']++; continue; }
        $seen[$key] = true;
        $row = ['phone' => $key, 'name' => mb_substr(trim((string) ($r['name'] ?? '')), 0, 80), 'tags' => ct_tags($r['tags'] ?? []), 'note' => mb_substr(trim((string) ($r['note'] ?? '')), 0, 300)];
        if (isset($leads[$key])) { $row['leadId'] = $leads[$key]; $out['alreadyLead']++; }
        $out['new'][] = $row;
    }
    return $out;
}

function ct_import(array $b, bool $save): array
{
    $rows = is_array($b['rows'] ?? null) ? $b['rows'] : [];
    if (!$rows) throw new CrmError('ردیفی برای ورود نیست.');
    $all = ct_tags($b['tags'] ?? []);
    $source = mb_substr(trim((string) ($b['source'] ?? '')), 0, 60);
    $r = ct_classify($rows);
    $sum = ['total' => $r['total'], 'new' => count($r['new']), 'duplicate' => $r['duplicate'], 'invalid' => count($r['invalid']) + (!empty($r['invalidMore']) ? 1 : 0), 'alreadyLead' => $r['alreadyLead'], 'invalidList' => $r['invalid'], 'saved' => 0];
    if (!$save) return $sum;
    ct_tables();
    $now = now_ms();
    $by = lead_actor_name();
    $ins = db()->prepare('INSERT INTO radyab_contacts (id, phone, rec, created) VALUES (?, ?, ?, ?)');
    foreach ($r['new'] as $row) {
        $c = ['id' => 'C' . rand_id(7), 'name' => $row['name'], 'phone' => $row['phone'], 'tags' => ct_tags(array_merge($row['tags'], $all)), 'source' => $source, 'note' => $row['note'],
            'optOut' => false, 'optOutAt' => 0, 'lastSmsAt' => 0, 'leadId' => (string) ($row['leadId'] ?? ''), 'createdAt' => $now, 'by' => $by];
        try { $ins->execute([$c['id'], $c['phone'], jenc($c), $now]); $sum['saved']++; } catch (Throwable $e) { $sum['duplicate']++; $sum['new']--; } // the unique phone: a second request at the same moment
    }
    act_log('contacts_import', fa_num($sum['saved']) . ' مخاطب', fa_num($sum['duplicate']) . ' تکراری، ' . fa_num($sum['invalid']) . ' نامعتبر');
    return $sum;
}

function ct_list(): array
{
    $q = trim((string) ($_GET['q'] ?? ''));
    $tag = trim((string) ($_GET['tag'] ?? ''));
    $status = (string) ($_GET['status'] ?? '');
    $page = max(1, (int) ($_GET['page'] ?? 1));
    $leads = ct_lead_phones();
    $qd = $q !== '' ? lead_phone_key($q) : '';
    $tags = []; $counts = ['all' => 0, 'new' => 0, 'optout' => 0, 'lead' => 0]; $rows = [];
    foreach (ct_all() as $c) {
        $st = ct_state($c, $leads);
        $counts['all']++; $counts[$st]++;
        foreach ($c['tags'] ?? [] as $t) $tags[$t] = ($tags[$t] ?? 0) + 1;
        if ($tag !== '' && !in_array($tag, $c['tags'] ?? [], true)) continue;
        if (in_array($status, ['new', 'optout', 'lead'], true) && $st !== $status) continue;
        if ($q !== '' && mb_stripos((string) $c['name'], $q) === false && ($qd === '' ? strpos($c['phone'], preg_replace('/\D/', '', en_digits($q)) ?: "\0") === false : $c['phone'] !== $qd)) continue;
        $c['state'] = $st;
        $rows[] = $c;
    }
    ksort($tags);
    $tagList = [];
    foreach ($tags as $t => $n) $tagList[] = ['tag' => (string) $t, 'count' => $n];
    return ['contacts' => array_slice($rows, ($page - 1) * 100, 100), 'total' => count($rows), 'page' => $page, 'counts' => $counts, 'tags' => $tagList];
}

function ct_update(string $id, array $b): array
{
    $c = ct_load($id);
    if (!$c) throw new CrmError('این مخاطب پیدا نشد.');
    if (array_key_exists('name', $b)) $c['name'] = mb_substr(trim((string) $b['name']), 0, 80);
    if (array_key_exists('note', $b)) $c['note'] = mb_substr(trim((string) $b['note']), 0, 300);
    if (array_key_exists('tags', $b)) $c['tags'] = ct_tags($b['tags']);
    if (array_key_exists('optOut', $b)) {
        $o = !empty($b['optOut']);
        if ($o !== !empty($c['optOut'])) { $c['optOut'] = $o; $c['optOutAt'] = $o ? now_ms() : 0; }
    }
    ct_save($c);
    return $c;
}

/** Contacts only: a lead made from it is never touched. */
function ct_delete(string $id): void
{
    ct_tables();
    db()->prepare('DELETE FROM radyab_contacts WHERE id = ?')->execute([$id]);
}

/** «تبدیل به لید»: through the same intake as an Excel import (no welcome SMS to a cold number); a number that already is a lead only links. */
function ct_to_lead(string $id, string $type): array
{
    $c = ct_load($id);
    if (!$c) throw new CrmError('این مخاطب پیدا نشد.');
    if (!in_array($type, ['buyer', 'seller', 'trade'], true)) $type = 'buyer';
    $exist = lead_by_phone($c['phone']);
    if ($exist) {
        $c['leadId'] = (string) $exist['id'];
        ct_save($c);
        return ['leadId' => $c['leadId'], 'created' => false, 'contact' => $c];
    }
    $r = lead_incoming(['phone' => $c['phone'], 'name' => $c['name'], 'source' => 'بانک مخاطبین', 'noteId' => 'ct:' . $c['id']], true, now_ms());
    if ($type !== 'buyer') lead_mutate($r['id'], function (&$rec) use ($type) { $rec['type'] = $type; return null; });
    $c['leadId'] = (string) $r['id'];
    ct_save($c);
    act_log('contact_to_lead', (string) ($c['name'] ?: 'مخاطب'), '');
    return ['leadId' => $c['leadId'], 'created' => $r['status'] === 'created', 'contact' => $c];
}

// ---------- bulk SMS ----------
function ct_sms_settings(): array
{
    $s = kv_get('sms_bulk');
    $out = CT_SMS_DEFAULT;
    if (is_array($s)) foreach ($s as $k => $v) if (array_key_exists($k, $out)) $out[$k] = $v;
    return $out;
}

function ct_sms_settings_save(array $p): array
{
    $s = ct_sms_settings();
    if (array_key_exists('dailyCap', $p)) $s['dailyCap'] = max(1, min(2000, (int) en_digits((string) $p['dailyCap'])));
    if (array_key_exists('optOutLine', $p)) $s['optOutLine'] = mb_substr(trim((string) $p['optOutLine']), 0, 60);
    if (array_key_exists('unitPrice', $p)) $s['unitPrice'] = max(0, min(100000, (int) en_digits((string) $p['unitPrice'])));
    if (array_key_exists('batch', $p)) $s['batch'] = max(1, min(50, (int) en_digits((string) $p['batch'])));
    if (array_key_exists('delayMs', $p)) $s['delayMs'] = max(0, min(5000, (int) en_digits((string) $p['delayMs'])));
    kv_set('sms_bulk', $s);
    return ct_sms_public();
}

function ct_cap_used(): int
{
    $d = kv_get('sms_bulk_day', ['day' => '', 'n' => 0]);
    return ($d['day'] ?? '') === date('Y-m-d') ? (int) $d['n'] : 0;
}

function ct_sms_public(): array
{
    $s = ct_sms_settings();
    return $s + ['usedToday' => ct_cap_used(), 'capLeft' => max(0, (int) $s['dailyCap'] - ct_cap_used()), 'ready' => ct_sms_ready(), 'recentDays' => CT_RECENT_DAYS,
        'templates' => ct_templates(), 'quiet' => notify_is_quiet(notify_settings())];
}

/** The messages of the SMS settings that can be sent to anyone: only {name} inside (no link, date, amount…). */
function ct_templates(): array
{
    $out = [];
    foreach (lead_msgs() as $k => $m) {
        $left = str_replace('{name}', '', $m['text']);
        if (strpos($left, '{') !== false) continue;
        $out[] = ['key' => $k, 'title' => LP_MSG_DEFAULT[$k]['title'], 'text' => $m['text']];
    }
    return $out;
}

function ct_sms_ready(): bool
{
    if ((string) getenv('RADYAB_SMS_STUB') !== '') return true;
    $n = notify_settings();
    return $n['sms']['apiKey'] !== '' && $n['sms']['line'] !== '';
}

/** One free-text message from the SMS line. { ok, message }. With RADYAB_SMS_STUB nothing leaves the server (a phone ending in 0000 «fails»). */
function ct_sms_send(string $phone, string $text): array
{
    $stub = (string) getenv('RADYAB_SMS_STUB');
    if ($stub !== '') {
        @file_put_contents($stub, jenc(['phone' => $phone, 'text' => $text]) . "\n", FILE_APPEND | LOCK_EX);
        return substr($phone, -4) === '0000' ? ['ok' => false, 'message' => 'رد شد (آزمایش)'] : ['ok' => true, 'message' => 'فرستاده شد'];
    }
    $n = notify_settings();
    try {
        $r = sms_send(['type' => 'bulk', 'phone' => $phone, 'key' => $n['sms']['apiKey'], 'tpl' => 'line:' . (int) $n['sms']['line'], 'bulk' => ['line' => (int) $n['sms']['line'], 'text' => $text]]);
        if ($r['state'] === 'skipped' || $r['state'] === 'test') return ['ok' => false, 'message' => $r['reason']];
        if ($r['thrown']) throw new CrmError($r['reason']);
        if (!$r['ok']) return ['ok' => false, 'message' => 'sms.ir رد کرد: ' . mb_substr((string) ($r['data']['message'] ?? $r['code']), 0, 120)];
    } catch (Throwable $e) {
        return ['ok' => false, 'message' => 'به sms.ir وصل نشد'];
    }
    return ['ok' => true, 'message' => 'فرستاده شد'];
}

function ct_filter_clean($f): array
{
    $f = is_array($f) ? $f : [];
    return ['tags' => ct_tags($f['tags'] ?? []), 'notLead' => !empty($f['notLead']), 'notMessagedDays' => max(0, min(365, (int) ($f['notMessagedDays'] ?? 0)))];
}

/** Who gets the message: not opted out, not texted in the last 3 days (or the longer period asked), tags (any of them), optionally not a lead. */
function ct_audience(array $f): array
{
    $leads = ct_lead_phones();
    $days = max(CT_RECENT_DAYS, (int) $f['notMessagedDays']);
    $limit = now_ms() - $days * 86400000;
    $out = [];
    foreach (ct_all() as $c) {
        if (!empty($c['optOut'])) continue;
        if ((int) ($c['lastSmsAt'] ?? 0) > $limit) continue;
        if ($f['tags'] && !array_intersect($f['tags'], $c['tags'] ?? [])) continue;
        if ($f['notLead'] && ct_state($c, $leads) === 'lead') continue;
        $out[] = $c;
    }
    return $out;
}

/** The text that goes out: a template of the settings or the free text, then the opt-out line. */
function ct_text(array $b): string
{
    $t = trim((string) ($b['text'] ?? ''));
    if (($b['template'] ?? '') !== '') {
        $found = null;
        foreach (ct_templates() as $x) if ($x['key'] === (string) $b['template']) $found = $x;
        if (!$found) throw new CrmError('این پیام برای ارسال انبوه مناسب نیست (متنش جای خالی غیر از {name} دارد).');
        $t = $found['text'];
    }
    if ($t === '') throw new CrmError('متن پیامک را بنویسید.');
    if (mb_strlen($t) > 500) throw new CrmError('متن پیامک حداکثر ۵۰۰ نویسه است.');
    $line = (string) ct_sms_settings()['optOutLine'];
    if ($line !== '' && mb_strpos($t, $line) === false) $t .= "\n" . $line;
    return $t;
}

function ct_render(string $text, string $name): string
{
    return str_replace('{name}', trim($name) !== '' ? trim($name) : 'مشتری گرامی', $text);
}

/** The exact count and a preview BEFORE sending (nothing is saved or sent). */
function ct_preview(array $b): array
{
    $f = ct_filter_clean($b['filter'] ?? []);
    $text = ct_text($b);
    $aud = ct_audience($f);
    $s = ct_sms_settings();
    $capLeft = max(0, (int) $s['dailyCap'] - ct_cap_used());
    $will = min(count($aud), $capLeft);
    $len = mb_strlen($text);
    return ['filter' => $f, 'count' => count($aud), 'willSend' => $will, 'overCap' => count($aud) - $will, 'capLeft' => $capLeft, 'dailyCap' => (int) $s['dailyCap'],
        'preview' => ct_render($text, (string) ($aud[0]['name'] ?? '')), 'length' => $len, 'parts' => $len <= 70 ? 1 : (int) ceil($len / 67), 'longWarning' => $len > 140,
        'unitPrice' => (int) $s['unitPrice'], 'cost' => (int) $s['unitPrice'] > 0 ? (int) $s['unitPrice'] * $will : null, 'ready' => ct_sms_ready(), 'quiet' => notify_is_quiet(notify_settings())];
}

function ct_camp_load(string $id): ?array
{
    ct_tables();
    $st = db()->prepare('SELECT rec FROM radyab_sms_camp WHERE id = ?');
    $st->execute([$id]);
    $v = jdec((string) $st->fetchColumn());
    return is_array($v) ? $v : null;
}

function ct_camp_save(array $c): void
{
    db()->prepare('UPDATE radyab_sms_camp SET rec = ? WHERE id = ?')->execute([jenc($c), $c['id']]);
}

function ct_camp_view(array $c, bool $rows = false): array
{
    $cnt = ['queued' => 0, 'sent' => 0, 'failed' => 0, 'skipped' => 0, 'sending' => 0];
    $st = db()->prepare('SELECT st, COUNT(*) AS n FROM radyab_sms_log WHERE camp = ? GROUP BY st');
    $st->execute([$c['id']]);
    foreach ($st->fetchAll() as $r) $cnt[$r['st']] = (int) $r['n'];
    $c['counts'] = $cnt;
    $c['paused'] = $c['status'] === 'running' && notify_is_quiet(notify_settings()) ? 'ساعت سکوت شبانه؛ صبح ادامه می‌یابد' : '';
    if ($rows) {
        $q = db()->prepare('SELECT contact, phone, st, reason, at FROM radyab_sms_log WHERE camp = ? ORDER BY id LIMIT 1000');
        $q->execute([$c['id']]);
        $c['rows'] = array_map(function ($r) { return ['contact' => $r['contact'], 'phone' => $r['phone'], 'status' => $r['st'], 'reason' => $r['reason'], 'at' => (int) $r['at']]; }, $q->fetchAll());
    }
    return $c;
}

/** Start a campaign: needs the confirmed count (what the preview showed); the first batch goes out at once, the rest by ct_camp_run. */
function ct_camp_create(array $b): array
{
    $p = ct_preview($b);
    if (empty($b['confirm']) || (int) ($b['expect'] ?? -1) !== $p['willSend']) throw new CrmError('تعداد تأییدشده با تعداد فعلی یکی نیست (' . fa_num($p['willSend']) . ')؛ دوباره پیش‌نمایش بگیرید و تأیید کنید.');
    if ($p['willSend'] <= 0) throw new CrmError($p['capLeft'] <= 0 ? 'سقف روزانهٔ پیامک پر شده.' : 'کسی با این فیلتر پیدا نشد.');
    if (!$p['ready']) throw new CrmError('کلید یا خط sms.ir تنظیم نشده.');
    $text = ct_text($b);
    $aud = array_slice(ct_audience($p['filter']), 0, $p['willSend']);
    $now = now_ms();
    $c = ['id' => 'S' . rand_id(5), 'at' => $now, 'by' => lead_actor_name(), 'filter' => $p['filter'], 'text' => $text, 'total' => count($aud), 'overCap' => $p['overCap'], 'status' => 'running', 'unitPrice' => $p['unitPrice'], 'doneAt' => 0];
    ct_tables();
    db()->prepare('INSERT INTO radyab_sms_camp (id, rec, created) VALUES (?, ?, ?)')->execute([$c['id'], jenc($c), $now]);
    $ins = db()->prepare("INSERT INTO radyab_sms_log (camp, contact, phone, st, reason, at) VALUES (?, ?, ?, 'queued', '', ?)");
    foreach ($aud as $x) $ins->execute([$c['id'], $x['id'], $x['phone'], $now]);
    act_log('sms_bulk', 'پیامک انبوه', fa_num(count($aud)) . ' نفر');
    return ct_camp_run($c['id']);
}

/** Send one batch (the settings' batch size, a short pause between messages). Every contact is checked again right before its message. */
function ct_camp_run(string $id): array
{
    $c = ct_camp_load($id);
    if (!$c) throw new CrmError('این کمپین پیدا نشد.');
    if ($c['status'] !== 'running') return ct_camp_view($c, true);
    $s = ct_sms_settings();
    if (!notify_is_quiet(notify_settings())) {
        $q = db()->prepare("SELECT id, contact, phone FROM radyab_sms_log WHERE camp = ? AND st = 'queued' ORDER BY id LIMIT " . (int) $s['batch']);
        $q->execute([$id]);
        $mark = db()->prepare('UPDATE radyab_sms_log SET st = ?, reason = ?, at = ? WHERE id = ?');
        $claim = db()->prepare("UPDATE radyab_sms_log SET st = 'sending' WHERE id = ? AND st = 'queued'");
        $stub = (string) getenv('RADYAB_SMS_STUB') !== '';
        foreach ($q->fetchAll() as $row) {
            $claim->execute([$row['id']]);
            if ($claim->rowCount() !== 1) continue; // another request took it
            $ct = ct_load((string) $row['contact']);
            $why = null;
            if (!$ct) $why = 'مخاطب حذف شده';
            elseif (!empty($ct['optOut'])) $why = 'لغو عضویت';
            elseif ((int) ($ct['lastSmsAt'] ?? 0) > now_ms() - CT_RECENT_DAYS * 86400000) $why = 'در ' . fa_num(CT_RECENT_DAYS) . ' روز گذشته پیامک گرفته';
            elseif (ct_cap_used() >= (int) $s['dailyCap']) $why = 'سقف روزانه پر شد';
            if ($why !== null) { $mark->execute(['skipped', $why, now_ms(), $row['id']]); continue; }
            $r = ct_sms_send((string) $ct['phone'], ct_render((string) $c['text'], (string) $ct['name']));
            if ($r['ok']) {
                $d = kv_get('sms_bulk_day', ['day' => '', 'n' => 0]);
                if (($d['day'] ?? '') !== date('Y-m-d')) $d = ['day' => date('Y-m-d'), 'n' => 0];
                $d['n'] = (int) $d['n'] + 1;
                kv_set('sms_bulk_day', $d);
                $ct['lastSmsAt'] = now_ms();
                ct_save($ct);
                $mark->execute(['sent', '', now_ms(), $row['id']]);
            } else {
                $mark->execute(['failed', mb_substr((string) $r['message'], 0, 190), now_ms(), $row['id']]);
            }
            if (!$stub && (int) $s['delayMs'] > 0) usleep((int) $s['delayMs'] * 1000);
        }
    }
    $left = db()->prepare("SELECT COUNT(*) FROM radyab_sms_log WHERE camp = ? AND st IN ('queued', 'sending')");
    $left->execute([$id]);
    if ((int) $left->fetchColumn() === 0) {
        $c['status'] = 'done';
        $c['doneAt'] = now_ms();
        ct_camp_save($c);
        $v = ct_camp_view($c);
        act_log('sms_bulk_done', 'پیامک انبوه', fa_num($v['counts']['sent']) . ' رفت، ' . fa_num($v['counts']['failed']) . ' نرفت، ' . fa_num($v['counts']['skipped']) . ' رد شد');
    }
    return ct_camp_view($c, true);
}

function ct_camp_list(): array
{
    ct_tables();
    $out = [];
    foreach (db()->query('SELECT rec FROM radyab_sms_camp ORDER BY created DESC LIMIT 50')->fetchAll() as $r) { $v = jdec($r['rec']); if (is_array($v)) { unset($v['text']); $out[] = ct_camp_view($v); } }
    return $out;
}

/** Every minute (leads_alert_tick): a running campaign gets its next batch (night pauses it; a campaign untouched for two days is closed). */
function ct_tick(int $now): void
{
    try {
        ct_tables();
        foreach (db()->query('SELECT rec FROM radyab_sms_camp ORDER BY created DESC LIMIT 5')->fetchAll() as $r) {
            $c = jdec($r['rec']);
            if (!is_array($c) || ($c['status'] ?? '') !== 'running') continue;
            if ($now - (int) $c['at'] > 2 * 86400000) {
                db()->prepare("UPDATE radyab_sms_log SET st = 'skipped', reason = 'کمپین بسته شد' WHERE camp = ? AND st IN ('queued', 'sending')")->execute([$c['id']]);
            }
            ct_camp_run((string) $c['id']);
        }
    } catch (Throwable $e) { /* the next minute tries again */ }
}

function ct_route(string $path, string $method): void
{
    if ($path === '/contacts' && $method === 'GET') json_out(200, ct_list());
    if ($path === '/contacts/preview' && $method === 'POST') json_out(200, ct_import(body_json(4000000), false));
    if ($path === '/contacts/import' && $method === 'POST') json_out(200, ct_import(body_json(4000000), true));
    if (preg_match('#^/contacts/(C[a-f0-9]{14})$#', $path, $m)) {
        if ($method === 'DELETE') { ct_delete($m[1]); json_out(200, ['ok' => true]); }
        if ($method === 'POST') json_out(200, ['contact' => ct_update($m[1], body_json(5000))]);
    }
    if (preg_match('#^/contacts/(C[a-f0-9]{14})/lead$#', $path, $m) && $method === 'POST') { $b = body_json(2000); json_out(200, ct_to_lead($m[1], (string) ($b['type'] ?? 'buyer'))); }
    if ($path === '/sms/settings') {
        if ($method === 'POST') { $r = ct_sms_settings_save(body_json(5000)); act_log('settings_change', 'پیامک انبوه', ''); json_out(200, $r); }
        json_out(200, ct_sms_public());
    }
    if ($path === '/sms/audience' && $method === 'POST') json_out(200, ct_preview(body_json(10000)));
    if ($path === '/sms/campaigns' && $method === 'GET') json_out(200, ['campaigns' => ct_camp_list()]);
    if ($path === '/sms/campaigns' && $method === 'POST') json_out(200, ct_camp_create(body_json(10000)));
    if (preg_match('#^/sms/campaigns/(S[a-f0-9]{10})$#', $path, $m) && $method === 'GET') {
        $c = ct_camp_load($m[1]);
        if (!$c) throw new CrmError('این کمپین پیدا نشد.');
        json_out(200, ct_camp_view($c, true));
    }
    if (preg_match('#^/sms/campaigns/(S[a-f0-9]{10})/run$#', $path, $m) && $method === 'POST') json_out(200, ct_camp_run($m[1]));
    json_out(404, ['error' => 'not found']);
}
