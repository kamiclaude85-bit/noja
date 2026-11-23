@echo off
chcp 65001 >nul
cd /d "%~dp0"
rem the folder's own Node.js (portable copy) counts as installed
set "PATH=%~dp0runtime;%PATH%"
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo Node.js is not installed. Install the LTS version from https://nodejs.org and run this file again.
  echo.
  pause
  exit /b 1
)
if not exist node_modules (
  echo Installing Radyab for the first time...
  call npm install --omit=dev
)
rem The bot runs out of sight (no window): start it if it is not running, open the panel, close.
start "" wscript.exe "%~dp0radyab.vbs"
timeout /t 4 /nobreak >nul
start "" http://127.0.0.1:4777/
exit /b 0
