<?php
/* The app icon (192, 512 or maskable): the files in icons/. No sign-in: the browser asks for it without cookies. */
$map = ['192' => 'pwa-192.png', '512' => 'pwa-512.png', 'maskable' => 'pwa-maskable.png'];
$i = (string) ($_GET['i'] ?? '192');
$file = __DIR__ . '/icons/' . ($map[$i] ?? $map['192']);
if (!is_file($file)) { http_response_code(404); exit; }
header('Content-Type: image/png');
header('Cache-Control: public, max-age=604800');
readfile($file);
