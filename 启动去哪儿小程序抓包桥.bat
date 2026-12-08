@echo off
pushd "%~dp0"
chcp 65001 >nul
powershell -NoProfile -ExecutionPolicy Bypass -File "qunar_bridge\start_bridge.ps1"
popd
pause
