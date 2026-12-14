@echo off
cd /d "%~dp0"
call :build LumisBot.exe
if errorlevel 1 exit /b 1
call :build LumisBot-Admin.exe -DASIRA_ADMIN
exit /b %errorlevel%

:build
zig rc %2 /fo resources.res resources.rc
if errorlevel 1 exit /b 1
zig c++ -target x86_64-windows-gnu -std=c++17 -O2 -municode -Wl,--subsystem,windows -Ivendor %2 main.cpp resources.res -limm32 -ld3d9 -lwinhttp -lwindowscodecs -lgdiplus -lgdi32 -lshell32 -lole32 -lshlwapi -lcomdlg32 -lcomctl32 -lwinmm -luuid -lcrypt32 -o %1
exit /b %errorlevel%
