@echo off
setlocal
pushd "%~dp0" || exit /b 1
set "compiler=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
set "flags=/nologo /warnaserror /r:System.Management.dll /optimize+ /platform:x64 /r:System.ServiceProcess.dll /r:System.Security.dll /r:System.Net.Http.dll /r:System.Web.Extensions.dll"
if not exist dist mkdir dist
set "service=dist\Service.exe"
set "output=dist\PrintPilot-Agent-Setup.exe"
set "mode=%~1"
if not defined mode if defined AGENT_LAN_IP set "mode=lan"
if not defined mode if exist "..\backend\.env" (
    findstr /r /c:"^AGENT_LAN_IP=[0-9]" "..\backend\.env" >nul && set "mode=lan"
)
if /i "%mode%"=="lan" (
    set flags=%flags% /define:PILOT_HTTPS,LAN_HTTPS /resource:"%LOCALAPPDATA%\PrintPilot\LanHttps\localhost.cer",localhost.cer
    echo Building PrintPilot-Agent-Setup.exe for the configured LAN pilot
)
if /i "%~1"=="pilot" (
    set flags=%flags% /define:PILOT_HTTPS /resource:"%LOCALAPPDATA%\PrintPilot\PilotHttps\localhost.cer",localhost.cer
    set "service=dist\PilotService.exe"
    set "output=dist\PrintPilot-Local-HTTPS-Setup.exe"
)
"%compiler%" %flags% /target:exe /out:%service% PrintAgent\*.cs Setup\LocalPilot.cs || exit /b 1
"%compiler%" %flags% /target:winexe /main:Setup /win32manifest:Setup\setup.manifest /resource:%service%,PrintAgent.exe /r:System.Windows.Forms.dll /r:System.Drawing.dll /out:%output% PrintAgent\*.cs Setup\*.cs
set "result=%errorlevel%"
popd
exit /b %result%
