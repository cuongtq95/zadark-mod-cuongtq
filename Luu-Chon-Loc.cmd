@echo off
setlocal
title Luu chon loc - CuongTQ
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -STA -ExecutionPolicy Bypass -File "%~dp0Luu-Chon-Loc.ps1"
if errorlevel 1 pause
