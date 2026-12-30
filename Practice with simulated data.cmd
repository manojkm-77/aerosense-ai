@echo off
title AeroSense AI - simulated data
cd /d "%~dp0"
start "" cmd /c "timeout /t 2 /nobreak >nul & start http://localhost:4611"
node server.mjs --demo
pause
