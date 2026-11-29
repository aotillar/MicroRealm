@echo off
rem Tiny Civilizations board tool (tasks.md 3.3). Loads the ESP-IDF environment
rem itself, so you never source it by hand. Run with no arguments for help:
rem   espciv list
rem   espciv flash [--port COM6] [--fresh] [--dry-run]
rem Set ESPCIV_IDF_PROFILE to use a different ESP-IDF install.
setlocal
set "SCRIPT=%~dp0scripts\espciv.py"
set "PROFILE=%ESPCIV_IDF_PROFILE%"
if "%PROFILE%"=="" for /f "delims=" %%P in ('dir /b /o-n "C:\Espressif\tools\Microsoft.v*.PowerShell_profile.ps1" 2^>nul') do if "%PROFILE%"=="" set "PROFILE=C:\Espressif\tools\%%P"
if "%PROFILE%"=="" (
  echo ESP-IDF not found under C:\Espressif\tools. Install ESP-IDF 5.5, or set ESPCIV_IDF_PROFILE
  echo to its Microsoft.v*.PowerShell_profile.ps1.
  exit /b 2
)
powershell -NoProfile -ExecutionPolicy Bypass -Command ". '%PROFILE%' *> $null; python -u '%SCRIPT%' %*; exit $LASTEXITCODE"
exit /b %ERRORLEVEL%
