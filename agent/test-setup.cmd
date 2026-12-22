@echo off
setlocal
pushd "%~dp0" || exit /b 1
call build-setup.cmd || exit /b 1
"%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /warnaserror /r:System.Management.dll /platform:x64 /target:exe /main:SetupTests /r:System.ServiceProcess.dll /r:System.Security.dll /r:System.Net.Http.dll /r:System.Web.Extensions.dll /r:System.Windows.Forms.dll /r:System.Drawing.dll /out:dist\SetupTests.exe PrintAgent\*.cs Setup\*.cs Setup\Tests\*.cs || exit /b 1
dist\SetupTests.exe
exit /b %errorlevel%
