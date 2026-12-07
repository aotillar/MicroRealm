@echo off
rem MicroRealm - start the Gazette / dashboard on http://localhost:8000
rem Double-click to run. Close this window (or press Ctrl+C) to stop the server.
rem Use Chrome or Edge: "Connect ESP32" needs Web Serial.

setlocal
cd /d "%~dp0"
set PORT=8000
if not "%~1"=="" set PORT=%~1

netstat -ano | findstr /r /c:":%PORT% .*LISTENING" >nul
if not errorlevel 1 (
  echo Port %PORT% is already in use - the Gazette server may already be running.
  echo Opening http://localhost:%PORT%/ anyway.
  start "" "http://localhost:%PORT%/"
  pause
  exit /b 0
)

where python >nul 2>nul
if errorlevel 1 (
  echo Python was not found on PATH. Install Python 3 or add it to PATH.
  pause
  exit /b 1
)

echo MicroRealm Gazette: http://localhost:%PORT%/
echo Close this window to stop the server.
start "" "http://localhost:%PORT%/"
rem no-cache: the browser always picks up the latest scripts and styles (scripts\serve.py)
python scripts\serve.py %PORT%
