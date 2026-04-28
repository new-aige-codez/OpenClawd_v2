@echo off
:: Launch a SEPARATE Chrome instance with remote debugging for OpenClawd.
:: Uses its own profile dir so your normal Chrome stays open unaffected.

set CHROME="C:\Program Files\Google\Chrome\Application\chrome.exe"
if not exist %CHROME% set CHROME="C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"
if not exist %CHROME% (
    echo Chrome not found. Please edit the CHROME path in this script.
    pause
    exit /b 1
)

:: Separate profile dir forces a new instance alongside your existing Chrome
set USER_DATA_DIR=%TEMP%\openclawd-chrome-debug

echo Launching debug Chrome on port 9222...
echo Profile: %USER_DATA_DIR%
start "" %CHROME% --remote-debugging-port=9222 --user-data-dir="%USER_DATA_DIR%" --no-first-run --no-default-browser-check --disable-blink-features=AutomationControlled --disable-infobars

echo Done. Chrome debug port: http://localhost:9222
