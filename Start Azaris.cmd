@echo off
setlocal
pushd "%~dp0" || exit /b 1
set "BASH=%ProgramFiles%\Git\bin\bash.exe"
if not exist "%BASH%" set "BASH=%LOCALAPPDATA%\Programs\Git\bin\bash.exe"
if not exist "%BASH%" (
    echo Install Git for Windows or run the launcher from Git Bash.
    pause
    exit /b 1
)
"%BASH%" --noprofile --norc "./Start Azaris.command"
if errorlevel 1 (
    pause
    exit /b 1
)
popd
