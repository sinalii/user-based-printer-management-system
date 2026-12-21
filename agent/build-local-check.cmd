@echo off
setlocal
pushd "%~dp0" || exit /b 1
if not exist dist mkdir dist
set "flags=/define:LOCAL_TEST /out:dist\PrintPilot-Local-Check.exe"
if /i "%~1"=="https" set flags=/define:LOCAL_TEST,PILOT_HTTPS /resource:"%LOCALAPPDATA%\PrintPilot\PilotHttps\localhost.cer",localhost.cer /out:dist\PrintPilot-HTTPS-Check.exe
"%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /warnaserror /optimize+ /platform:x64 %flags% /target:winexe /main:Setup /r:System.Security.dll /r:System.Net.Http.dll /r:System.Web.Extensions.dll /r:System.Windows.Forms.dll /r:System.Drawing.dll PrintAgent\ConfigurationManager.cs PrintAgent\ApiClient.cs Setup\Setup.cs Setup\LocalPilot.cs
set "result=%errorlevel%"
popd
exit /b %result%
