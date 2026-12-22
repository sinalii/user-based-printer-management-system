@echo off
setlocal
"%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /warnaserror /r:System.Management.dll /optimize+ /target:exe /platform:x64 ^
  /reference:System.ServiceProcess.dll /reference:System.Security.dll /reference:System.Net.Http.dll /reference:System.Web.Extensions.dll ^
  /out:"%~dp0PrintAgent.exe" "%~dp0PrintAgent\*.cs"
exit /b %errorlevel%
