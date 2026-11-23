# Starts Radyab out of sight without VBScript (newer Windows can switch VBScript off; then the
# setup file uses this instead of radyab.vbs). Same as radyab.vbs: the folder's own Node.js
# and ffmpeg first, what the bot prints goes to data\bot.log, starting it twice does nothing.
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $dir
if (-not (Test-Path "$dir\data")) { New-Item -ItemType Directory -Path "$dir\data" | Out-Null }
$node = if (Test-Path "$dir\runtime\node.exe") { "$dir\runtime\node.exe" } else { 'node' }
$env:PATH = "$dir\runtime;$env:PATH"
# boot.js: the watchdog that runs the bot and installs remote updates (see boot.js)
$cmd = "chcp 65001 >nul & `"$node`" boot.js >> data\bot.log 2>&1"
Start-Process -FilePath cmd.exe -ArgumentList '/c', $cmd -WorkingDirectory $dir -WindowStyle Hidden
