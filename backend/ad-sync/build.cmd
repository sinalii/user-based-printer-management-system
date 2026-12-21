@echo off
setlocal
set "GAC=%WINDIR%\Microsoft.NET\assembly\GAC_MSIL"
"%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:exe ^
  /reference:"%GAC%\System.DirectoryServices.Protocols\v4.0_4.0.0.0__b03f5f7f11d50a3a\System.DirectoryServices.Protocols.dll" ^
  /out:"%~dp0ReadDirectory.exe" "%~dp0ReadDirectory.cs"
exit /b %errorlevel%
