@echo off
setlocal
set "BRIDGE_DIR=%~dp0"
if "%BRIDGE_DIR:~-1%"=="\" set "BRIDGE_DIR=%BRIDGE_DIR:~0,-1%"

netstat -ano | findstr /C:"127.0.0.1:3001" | findstr /C:"LISTENING" >nul 2>&1
if errorlevel 1 (
  echo Starting Gwatch CDP Bridge on http://127.0.0.1:3001 ...
  start "Gwatch CDP Bridge" /MIN /D "%BRIDGE_DIR%" cmd /k "node server.js"
  timeout /t 1 /nobreak >nul
) else (
  echo Gwatch CDP Bridge is already running on port 3001.
)

call "%BRIDGE_DIR%\start-chrome-debug.bat"

set CHROME_PATH=
if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" set "CHROME_PATH=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if not defined CHROME_PATH if exist "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" set "CHROME_PATH=%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
if not defined CHROME_PATH if exist "%LocalAppData%\Google\Chrome\Application\chrome.exe" set "CHROME_PATH=%LocalAppData%\Google\Chrome\Application\chrome.exe"

if defined CHROME_PATH (
  start "" "%CHROME_PATH%" --remote-debugging-port=9222 --user-data-dir="%LocalAppData%\GwatchChromeProfile" "https://gwatch.vercel.app/"
)
