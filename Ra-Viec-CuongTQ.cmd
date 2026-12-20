@echo off
setlocal
chcp 65001 >nul
title Ra viec CuongTQ
node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 22 ? 0 : 1)" >nul 2>&1
if errorlevel 1 (
  echo Can Node.js 22 tro len de chay cong cu doc lap. https://nodejs.org/
  if "%~1"=="" pause
  exit /b 1
)
node "%~dp0ra-viec.js" %*
set "result=%errorlevel%"
if "%~1"=="" pause
exit /b %result%
