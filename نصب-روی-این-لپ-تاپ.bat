@echo off
rem Radyab on a new laptop. The folder carries its own Node.js and ffmpeg (runtime\). This
rem registers the bot to start with Windows from THIS folder, starts it and opens the panel.
rem Running it again (or after moving the folder) is fine: it points Windows to the new place.
rem (Messages are in English: Windows reads batch files badly when they hold Persian text.)
cd /d "%~dp0"
echo.
echo   Radyab - setting up on this laptop
echo.

if exist "runtime\node.exe" goto node_ok
where node >nul 2>nul
if errorlevel 1 goto no_node
:node_ok

set "BROWSER="
if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" set "BROWSER=Chrome"
if exist "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" set "BROWSER=Chrome"
if exist "%LocalAppData%\Google\Chrome\Application\chrome.exe" set "BROWSER=Chrome"
if not defined BROWSER if exist "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" set "BROWSER=Edge"
if not defined BROWSER if exist "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" set "BROWSER=Edge"
if not defined BROWSER goto no_browser
echo   Browser for the bot: %BROWSER%

set "STARTUP=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
> "%STARTUP%\Radyab.vbs" echo ' Starts Radyab (the car-ads bot) out of sight when Windows starts. To stop this, delete this file.
>> "%STARTUP%\Radyab.vbs" echo CreateObject("WScript.Shell").Run "wscript.exe ""%~dp0radyab.vbs""", 0, False
echo   The bot will now start by itself with Windows.

start "" wscript.exe "%~dp0radyab.vbs"
echo   The bot is starting; the panel opens in your browser in a few seconds.
ping -n 7 127.0.0.1 >nul
start "" http://127.0.0.1:4777/
echo.
echo   Remember: never run the bot on two computers at the same time.
ping -n 6 127.0.0.1 >nul
exit /b 0

:no_node
echo   The runtime folder is missing and Node.js is not installed.
echo   Copy the whole Radyab folder again.
pause
exit /b 1

:no_browser
echo   Neither Google Chrome nor Edge was found. Install one and open this file again.
pause
exit /b 1
