<?php header('Content-Type: text/html; charset=utf-8'); ?>
<!doctype html>
<html lang="fa" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#ffffff">
<title>اتصال برقرار نیست</title>
<style>
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#fff;font-family:Peyda,Vazirmatn,Tahoma,sans-serif;color:#1d2433;text-align:center;padding:24px;box-sizing:border-box}
  .box{max-width:340px}
  img{width:88px;height:88px;border-radius:22px;border:1px solid #eee}
  h1{font-size:20px;margin:18px 0 8px}
  p{font-size:15px;line-height:1.9;color:#5b6475;margin:0 0 20px}
  button{font:inherit;font-size:15px;font-weight:700;border:0;border-radius:12px;background:#ff5a00;color:#fff;padding:12px 26px;cursor:pointer}
</style>
</head>
<body>
  <div class="box">
    <img src="pwa-icon.php?i=192" alt="">
    <h1>اتصال به اینترنت برقرار نیست</h1>
    <p>ردیاب برای نمایش اطلاعات تازه به اینترنت نیاز دارد. اتصال را بررسی کنید و دوباره تلاش کنید.</p>
    <button type="button" onclick="location.reload()">تلاش دوباره</button>
  </div>
</body>
</html>
