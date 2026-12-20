@echo off
setlocal
chcp 65001 >nul
title Sao luu tu dong - CuongTQ
node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 22 ? 0 : 1)" >nul 2>&1
if errorlevel 1 (
 echo Can Node.js 22 tro len.
 pause
 exit /b 1
)
node "%~dp0auto-archive.js"
if errorlevel 1 pause
