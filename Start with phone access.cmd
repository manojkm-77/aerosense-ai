@echo off
title AeroSense AI - phone access
cd /d "%~dp0"
start "" cmd /c "timeout /t 2 /nobreak >nul & start http://localhost:4610"
node server.mjs --lan
pause
