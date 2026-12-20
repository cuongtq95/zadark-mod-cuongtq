@echo off
setlocal
title Dong bo GMF - CuongTQ
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0Dong-Bo-GMF.ps1"
if errorlevel 1 pause
