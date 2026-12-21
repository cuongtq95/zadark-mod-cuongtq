@echo off
setlocal
title Quan ly ZaDark CuongTQ
chcp 65001 >nul

set "installer=%~dp0scripts\Install.ps1"
set "asarPatch=%~dp0scripts\asar-patch.js"
set "payloadMain=%~dp0payload\zadark-custom.js"

if not exist "%installer%" goto missing_files
if not exist "%asarPatch%" goto missing_files
if not exist "%payloadMain%" goto missing_files

if /i "%~1"=="--install" goto do_install
if /i "%~1"=="--uninstall" goto do_uninstall
if /i "%~1"=="--uninstall-all" goto do_uninstall_all
if /i "%~1"=="--check" goto do_check
if not "%~1"=="" goto usage

:menu
cls
echo ======================================================
echo   Quan ly ZaDark Mod CuongTQ cho Zalo PC (Windows)
echo ======================================================
echo.
echo   1. Cai dat / Cap nhat Tien ich CuongTQ
echo   2. Go Tien ich CuongTQ (giu lai ZaDark goc)
echo   3. Go tat ca (Tien ich CuongTQ + ZaDark goc)
echo   4. Kiem tra trang thai va do tuong thich
echo   0. Thoat
echo.
set "choice="
set /p "choice=Nhap lua chon [1/2/3/4/0]: "
if "%choice%"=="1" goto do_install_pause
if "%choice%"=="2" goto do_uninstall_pause
if "%choice%"=="3" goto do_uninstall_all_pause
if "%choice%"=="4" goto do_check_pause
if "%choice%"=="0" exit /b 0
echo Lua chon khong hop le.
timeout /t 2 >nul
goto menu

:do_install
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%installer%"
exit /b %errorlevel%

:do_uninstall
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%installer%" -Uninstall
exit /b %errorlevel%

:do_uninstall_all
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%installer%" -Uninstall -RemoveZaDark
exit /b %errorlevel%

:do_check
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%installer%" -CheckOnly
exit /b %errorlevel%

:do_install_pause
echo.
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%installer%"
set "result=%errorlevel%"
echo.
pause
exit /b %result%

:do_uninstall_pause
echo.
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%installer%" -Uninstall
set "result=%errorlevel%"
echo.
pause
exit /b %result%

:do_uninstall_all_pause
echo.
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%installer%" -Uninstall -RemoveZaDark
set "result=%errorlevel%"
echo.
pause
exit /b %result%

:do_check_pause
echo.
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%installer%" -CheckOnly
set "result=%errorlevel%"
echo.
pause
exit /b %result%

:usage
echo Cu phap: Quan-Ly-ZaDark-CuongTQ.cmd [--install ^| --uninstall ^| --uninstall-all ^| --check]
exit /b 1

:missing_files
echo.
echo [LOI] Ban dang mo truc tiep ben trong tep nen (.zip) hoac thu muc cai dat bi thieu tep di kem.
echo Cac thu muc can giu nguyen: scripts\ va payload\.
echo.
echo Cach khac phuc:
echo   1. Dong cua so nay lai.
echo   2. Nhap chuot phai vao tep .zip -^> chon "Extract All..." (Giai nen tat ca) ra mot thu muc rieng.
echo   3. Mo thu muc vua giai nen va bam dup chay lai Quan-Ly-ZaDark-CuongTQ.cmd.
echo.
if "%~1"=="" pause
exit /b 1
