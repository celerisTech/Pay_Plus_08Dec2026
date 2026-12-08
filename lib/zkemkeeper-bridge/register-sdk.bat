@echo off
cd /d "%~dp0sdk"
echo Registering ZKTeco / eSSL zkemkeeper.dll (32-bit)...
regsvr32 /s zkemkeeper.dll
if %errorlevel% equ 0 (
    echo [SUCCESS] zkemkeeper.dll registered successfully!
) else (
    echo [ERROR] Registration failed. Please right-click this batch file and select "Run as administrator".
)
pause
