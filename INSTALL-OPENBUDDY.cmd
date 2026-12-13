@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0INSTALL-OPENBUDDY.ps1" %*
exit /b %errorlevel%
