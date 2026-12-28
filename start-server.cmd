@echo off
rem Starts The Notes, Somewhere in this window, so you can see what it does. Close the window or press Ctrl+C to stop it.
rem To run it in the background at every boot instead, use the scheduled task in server\README.md (server\start.cmd).
setlocal
cd /d "%~dp0"

where node >nul 2>&1
if errorlevel 1 (
  echo Node.js is not installed. Install Node.js 24 or newer from https://nodejs.org
  goto :fail
)

if not exist dist\index.html (
  echo dist\index.html is missing. Run "git pull" to get the built app.
  goto :fail
)

rem Install or update the server's packages when package-lock.json has changed since the last install.
rem Only runtime packages are installed: the app comes prebuilt in dist\, so the build tools are not needed.
if not exist node_modules\.installed-lock goto :install
fc /b package-lock.json node_modules\.installed-lock >nul 2>&1
if errorlevel 1 goto :install
goto :run

:install
echo Installing packages...
call npm ci --omit=dev
if errorlevel 1 (
  echo npm ci failed, see the messages above.
  goto :fail
)
copy /y package-lock.json node_modules\.installed-lock >nul

:run
if not exist server\data mkdir server\data
echo Starting The Notes, Somewhere. Press Ctrl+C to stop it.
node --env-file-if-exists=server\.env server\index.mjs
echo.
echo The server stopped.
pause
exit /b 0

:fail
echo.
pause
exit /b 1
