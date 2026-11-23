@echo off
rem Radyab on a new laptop. The folder carries its own Node.js and ffmpeg (runtime\). This
rem registers the bot to start with Windows from THIS folder, starts it and opens the panel.
rem Running it again (or after moving the folder) is fine: it points Windows to the new place.
rem If the bot does not answer, it tries a second way (without VBScript, which newer Windows
rem can switch off), then shows why and writes data\setup-report.txt to send for help.
rem (Messages are in English: Windows reads batch files badly when they hold Persian text.)
setlocal
cd /d "%~dp0"
if not exist data mkdir data
set "REPORT=%~dp0data\setup-report.txt"
> "%REPORT%" echo Radyab setup report - %DATE% %TIME%
>> "%REPORT%" echo Folder: %~dp0
>> "%REPORT%" ver
echo.
echo   Radyab - setting up on this laptop
echo   Folder: %~dp0
echo.

rem ---- the pieces the bot needs ----
set "NODE=node"
if exist "runtime\node.exe" set "NODE=%~dp0runtime\node.exe"
"%NODE%" -v >nul 2>nul
if errorlevel 1 goto no_node
for /f "delims=" %%v in ('"%NODE%" -v') do >> "%REPORT%" echo Node.js: %%v (%NODE%)
if not exist "src\index.js" goto not_whole
if not exist "node_modules\playwright-core" goto not_whole

set "BROWSER="
if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" set "BROWSER=Chrome"
if exist "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" set "BROWSER=Chrome"
if exist "%LocalAppData%\Google\Chrome\Application\chrome.exe" set "BROWSER=Chrome"
if not defined BROWSER if exist "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" set "BROWSER=Edge"
if not defined BROWSER if exist "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" set "BROWSER=Edge"
if not defined BROWSER goto no_browser
echo   Browser for the bot: %BROWSER%
>> "%REPORT%" echo Browser: %BROWSER%

rem ---- can this Windows run VBScript (the bot's hidden start)? ----
set "VBS=yes"
> "%TEMP%\radyab-test.vbs" echo WScript.Echo "ok"
cscript //nologo "%TEMP%\radyab-test.vbs" 2>nul | find "ok" >nul
if errorlevel 1 set "VBS=no"
del "%TEMP%\radyab-test.vbs" >nul 2>nul
>> "%REPORT%" echo VBScript: %VBS%

rem ---- start with Windows ----
set "STARTUP=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
del "%STARTUP%\Radyab.vbs" >nul 2>nul
del "%STARTUP%\Radyab.cmd" >nul 2>nul
if "%VBS%"=="yes" (
  > "%STARTUP%\Radyab.vbs" echo ' Starts Radyab ^(the car-ads bot^) out of sight when Windows starts. To stop this, delete this file.
  >> "%STARTUP%\Radyab.vbs" echo CreateObject^("WScript.Shell"^).Run "wscript.exe ""%~dp0radyab.vbs""", 0, False
) else (
  > "%STARTUP%\Radyab.cmd" echo @start "" /min powershell -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "%~dp0radyab.ps1"
)
echo   The bot will now start by itself with Windows.

rem ---- start it now, and check that it answers ----
if "%VBS%"=="yes" (start "" wscript.exe "%~dp0radyab.vbs") else (start "" /min powershell -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "%~dp0radyab.ps1")
echo   Starting the bot, please wait...
call :wait_panel 25
if "%UP%"=="yes" goto started
echo   No answer yet; trying the second way...
>> "%REPORT%" echo First start: no answer in 25 s
start "" /min powershell -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "%~dp0radyab.ps1"
call :wait_panel 25
if "%UP%"=="yes" goto started
goto failed

:started
>> "%REPORT%" echo Panel: answering
echo   The bot is running. Opening the panel...
start "" http://127.0.0.1:4777/
echo.
echo   Remember: never run the bot on two computers at the same time.
ping -n 6 127.0.0.1 >nul
exit /b 0

:wait_panel
set "UP=no"
for /l %%i in (1,1,%1) do (
  powershell -NoProfile -Command "try { (Invoke-WebRequest http://127.0.0.1:4777/ -UseBasicParsing -TimeoutSec 2) | Out-Null; exit 0 } catch { exit 1 }" >nul 2>nul && (set "UP=yes" & goto :eof)
  ping -n 2 127.0.0.1 >nul
)
goto :eof

:failed
>> "%REPORT%" echo Panel: NOT answering. Last lines of data\bot.log:
if exist "data\bot.log" powershell -NoProfile -Command "Get-Content -Path 'data\bot.log' -Tail 25" >> "%REPORT%"
echo.
echo   The bot did not start. The reason is below (last lines of data\bot.log):
echo   ------------------------------------------------------------------------
if exist "data\bot.log" (powershell -NoProfile -Command "Get-Content -Path 'data\bot.log' -Tail 15") else (echo   data\bot.log is empty: the bot did not even begin.)
echo   ------------------------------------------------------------------------
echo   Send this file for help: %REPORT%
pause
exit /b 1

:no_node
>> "%REPORT%" echo Node.js: MISSING
echo   The runtime folder is missing and Node.js is not installed.
echo   Copy the whole Radyab folder again (with its runtime folder).
pause
exit /b 1

:not_whole
>> "%REPORT%" echo Folder: INCOMPLETE (src or node_modules missing)
echo   The folder is not complete (src or node_modules is missing).
echo   Copy the whole Radyab folder again, with the bot switched off on the old computer.
pause
exit /b 1

:no_browser
>> "%REPORT%" echo Browser: MISSING
echo   Neither Google Chrome nor Edge was found. Install one and open this file again.
pause
exit /b 1
