@echo off
setlocal
rem Configure Authenticode signing env (self-signed test cert): cert + setx + PATH + trial sign
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup-signing.ps1" %*
exit /b %errorlevel%
