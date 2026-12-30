@echo off
title AeroSense AI
cd /d "%~dp0"
start "" cmd /c "timeout /t 2 /nobreak >nul & start http://localhost:4610"
node server.mjs 
pause
