@echo off
setlocal
title Go cai dat Tien ich CuongTQ
chcp 65001 >nul
set "installer=%~dp0Install.ps1"
set "checkMode=0"
if /i "%~1"=="--check" set "checkMode=1"
if not exist "%installer%" goto missing_files
if not exist "%~dp0payload\zadark-custom.js" goto missing_files
if "%checkMode%"=="1" goto check
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%installer%" -Uninstall
set "result=%errorlevel%"
echo.
pause
exit /b %result%
:check
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%installer%" -Uninstall -CheckOnly
exit /b %errorlevel%
:missing_files
echo.
echo [LOI] Ban dang mo truc tiep ben trong tep nen (.zip) hoac thu muc cai dat bi thieu tep di kem (Install.ps1, payload\).
echo.
echo Cach khac phuc:
echo   1. Dong cua so nay lai.
echo   2. Nhap chuot phai vao tep .zip -^> chon "Extract All..." (Giai nen tat ca) ra mot thu muc rieng.
echo   3. Mo thu muc vua giai nen va bam dup chay lai tep Go-ZaDark-CuongTQ.cmd nay.
echo.
if "%checkMode%"=="0" pause
exit /b 1
