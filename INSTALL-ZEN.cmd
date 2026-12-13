@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0INSTALL-ZEN.ps1" %*
exit /b %errorlevel%
