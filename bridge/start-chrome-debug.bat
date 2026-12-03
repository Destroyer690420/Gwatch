@echo off
setlocal
set CHROME_PATH=
if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" set "CHROME_PATH=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if not defined CHROME_PATH if exist "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" set "CHROME_PATH=%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
if not defined CHROME_PATH if exist "%LocalAppData%\Google\Chrome\Application\chrome.exe" set "CHROME_PATH=%LocalAppData%\Google\Chrome\Application\chrome.exe"

if not defined CHROME_PATH (
  echo Chrome executable not found in standard locations.
  exit /b 1
)

echo Launching Chrome with CDP on port 9222...
start "" "%CHROME_PATH%" --remote-debugging-port=9222 --user-data-dir="%LocalAppData%\GwatchChromeProfile" "https://cinejoy.pk"
