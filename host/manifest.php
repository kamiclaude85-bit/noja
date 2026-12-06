<?php
/*
 * The app's «identity card» for installing the panel on a phone (Web App Manifest).
 * PHP and not .json on purpose (the same reason as update.php: a .json file may be blocked by the host).
 * It loads nothing (no sign-in, no database): the browser reads it without cookies.
 */
header('Content-Type: application/manifest+json; charset=utf-8');
header('Cache-Control: public, max-age=3600');
echo json_encode([
    'name'             => 'ردیاب',
    'short_name'       => 'ردیاب',
    'description'      => 'پیگیری لیدها و آگهی‌های ماشین',
    'lang'             => 'fa',
    'dir'              => 'rtl',
    'id'               => './',
    'start_url'        => './',
    'scope'            => './',
    'display'          => 'standalone',
    'orientation'      => 'portrait',
    'background_color' => '#ffffff',
    'theme_color'      => '#ffffff',
    'icons'            => [
        ['src' => 'pwa-icon.php?i=192',      'sizes' => '192x192', 'type' => 'image/png', 'purpose' => 'any'],
        ['src' => 'pwa-icon.php?i=512',      'sizes' => '512x512', 'type' => 'image/png', 'purpose' => 'any'],
        ['src' => 'pwa-icon.php?i=maskable', 'sizes' => '512x512', 'type' => 'image/png', 'purpose' => 'maskable'],
    ],
], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT);
