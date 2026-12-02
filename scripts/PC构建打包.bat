@echo off
setlocal
rem PC (console / Tauri) build entry: delegates to build-pc.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0build-pc.ps1" %*
exit /b %errorlevel%
