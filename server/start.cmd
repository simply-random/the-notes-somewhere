@echo off
rem Starts The Notes, Somewhere; used by the scheduled task (see server\README.md). Logs go to server\data\server.log.
cd /d "%~dp0.."
if not exist server\data mkdir server\data
node --env-file-if-exists=server\.env server\index.mjs >> server\data\server.log 2>&1
