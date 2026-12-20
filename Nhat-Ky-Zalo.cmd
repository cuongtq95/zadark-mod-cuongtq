@echo off
setlocal
title Nhat ky Zalo - CuongTQ
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -STA -ExecutionPolicy Bypass -File "%~dp0Nhat-Ky-Zalo.ps1"
if errorlevel 1 pause
