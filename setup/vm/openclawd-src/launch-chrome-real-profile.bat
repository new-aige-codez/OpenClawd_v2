@echo off
:: Launch Chrome with YOUR REAL PROFILE + remote debugging enabled.
:: This gives the AI access to ALL your existing logins, cookies, and sessions.
::
:: ⚠ IMPORTANT: Close Chrome completely before running this,
::   or Chrome will ignore the remote-debugging-port flag.

set CHROME="C:\Program Files\Google\Chrome\Application\chrome.exe"
if not exist %CHROME% set CHROME="C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"
if not exist %CHROME% (
    echo Chrome not found. Edit the CHROME path in this script.
    pause
    exit /b 1
)

set REAL_PROFILE=%LOCALAPPDATA%\Google\Chrome\User Data

echo =========================================================
echo  OpenClawd - Real Profile Browser
echo =========================================================
echo  Profile: %REAL_PROFILE%
echo  Debug port: 9222
echo.
echo  NOTE: Make sure Chrome is fully closed first!
echo  (Check Task Manager for chrome.exe processes)
echo =========================================================
echo.
pause

start "" %CHROME% --remote-debugging-port=9222 --profile-directory=Default --user-data-dir="%REAL_PROFILE%" --no-first-run --no-default-browser-check --disable-blink-features=AutomationControlled --disable-infobars

echo Done. Chrome is running with your real profile on port 9222.
echo Connect via: http://localhost:9222
