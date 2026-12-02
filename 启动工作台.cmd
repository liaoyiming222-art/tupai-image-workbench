@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "TUPAI_SOURCE=%~dp0native\Launcher.cs"
set "TUPAI_BUILD_SOURCE=%~dp0.local\launcher-source.cs"
if not exist "%~dp0图派启动器.exe" goto compile
if not exist "%TUPAI_BUILD_SOURCE%" goto compile
fc /b "%TUPAI_SOURCE%" "%TUPAI_BUILD_SOURCE%" >nul
if not errorlevel 1 goto launch
:compile
set "CSC=%SystemRoot%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if not exist "%CSC%" set "CSC=%SystemRoot%\Microsoft.NET\Framework\v4.0.30319\csc.exe"
if not exist "%CSC%" goto missing
set "TUPAI_ICON="
if exist "%~dp0.local\launcher.ico" set TUPAI_ICON=/win32icon:".local\launcher.ico"
"%CSC%" /nologo /codepage:65001 /target:winexe /reference:System.Windows.Forms.dll /reference:System.Drawing.dll /reference:System.Web.Extensions.dll /out:"%~dp0图派启动器.exe" %TUPAI_ICON% "%TUPAI_SOURCE%"
if errorlevel 1 goto failed
if not exist "%~dp0.local" mkdir "%~dp0.local"
copy /y "%TUPAI_SOURCE%" "%TUPAI_BUILD_SOURCE%" >nul
:launch
if /I "%~1"=="--build-only" exit /b 0
start "" /wait "%~dp0图派启动器.exe" --install-shortcut
start "" "%~dp0图派启动器.exe"
exit /b
:missing
echo 缺少 Windows .NET Framework。也可以在项目目录运行 node server.mjs。
:failed
pause
exit /b 1
