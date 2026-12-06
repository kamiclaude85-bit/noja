<?php
/**
 * Jalali dates and the contract number. Pure functions (no database): tests/leadvisit.test.js runs this file alone.
 * The contract number is CG-<jalali year>-<0001…>, sequential per Jalali year; the counters live in one kv value
 * ({ "1405": 7 }) and the number is kept on the lead, so a reprint reuses it.
 */
declare(strict_types=1);

if (!defined('RADYAB')) { http_response_code(403); exit('Forbidden'); }

/** { y, m, d, h, i } of a timestamp (ms) in Tehran. */
function jalali_parts(int $ms): array
{
    $dt = (new DateTime('@' . intdiv($ms, 1000)))->setTimezone(new DateTimeZone('Asia/Tehran'));
    $gy = (int) $dt->format('Y'); $gm = (int) $dt->format('n'); $gd = (int) $dt->format('j');
    $gdm = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
    $gy2 = $gm > 2 ? $gy + 1 : $gy;
    $days = 355666 + 365 * $gy + intdiv($gy2 + 3, 4) - intdiv($gy2 + 99, 100) + intdiv($gy2 + 399, 400) + $gd + $gdm[$gm - 1];
    $jy = -1595 + 33 * intdiv($days, 12053);
    $days %= 12053;
    $jy += 4 * intdiv($days, 1461);
    $days %= 1461;
    if ($days > 365) { $jy += intdiv($days - 1, 365); $days = ($days - 1) % 365; }
    if ($days < 186) { $jm = 1 + intdiv($days, 31); $jd = 1 + ($days % 31); }
    else { $jm = 7 + intdiv($days - 186, 30); $jd = 1 + (($days - 186) % 30); }
    return ['y' => $jy, 'm' => $jm, 'd' => $jd, 'h' => (int) $dt->format('G'), 'i' => (int) $dt->format('i')];
}

/** 1405/09/16 (Latin digits). */
function jalali_date(int $ms): string
{
    $p = jalali_parts($ms);
    return sprintf('%04d/%02d/%02d', $p['y'], $p['m'], $p['d']);
}

function jalali_time(int $ms): string
{
    $p = jalali_parts($ms);
    return sprintf('%02d:%02d', $p['h'], $p['i']);
}

/**
 * The next contract number of a Jalali year. $counters: { "1405": n }. Returns [number, counters'].
 */
function contract_no_next(array $counters, int $jy): array
{
    $n = (int) ($counters[(string) $jy] ?? 0) + 1;
    $counters[(string) $jy] = $n;
    return [sprintf('CG-%d-%04d', $jy, $n), $counters];
}

/** The number of a lead: its own if it has one (a reprint reuses it), else the next of the year. Returns [number, counters', assigned]. */
function contract_no_for(array $lead, array $counters, int $jy): array
{
    if (!empty($lead['contractNo'])) return [(string) $lead['contractNo'], $counters, false];
    [$no, $c] = contract_no_next($counters, $jy);
    return [$no, $c, true];
}

/** Days since 1970-01-01 of a Jalali date (to count «3 days after the sale»). */
function jalali_days(int $jy, int $jm, int $jd): int
{
    $jy += 1595;
    $days = -355668 + 365 * $jy + intdiv($jy, 33) * 8 + intdiv(($jy % 33) + 3, 4) + $jd + ($jm < 7 ? ($jm - 1) * 31 : (($jm - 7) * 30) + 186);
    $gy = 400 * intdiv($days, 146097);
    $days %= 146097;
    if ($days > 36524) { $days--; $gy += 100 * intdiv($days, 36524); $days %= 36524; if ($days >= 365) $days++; }
    $gy += 4 * intdiv($days, 1461);
    $days %= 1461;
    if ($days > 365) { $gy += intdiv($days - 1, 365); $days = ($days - 1) % 365; }
    $gd = $days + 1;
    $ml = [0, 31, (($gy % 4 === 0 && $gy % 100 !== 0) || $gy % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    for ($gm = 0; $gm < 13 && $gd > $ml[$gm]; $gm++) $gd -= $ml[$gm];
    return intdiv((new DateTime(sprintf('%04d-%02d-%02d', $gy, $gm, $gd), new DateTimeZone('UTC')))->getTimestamp(), 86400);
}
