@echo off
rem Builds gopro-pair.exe with the C# compiler that ships with Windows (.NET Framework 4).
setlocal
set FW=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319
set WM=%WINDIR%\System32\WinMetadata
"%FW%\csc.exe" /nologo /optimize /platform:x64 /out:"%~dp0..\..\gopro-pair.exe" ^
  /r:"%FW%\System.Runtime.dll" /r:"%FW%\System.Runtime.InteropServices.WindowsRuntime.dll" ^
  /r:"%WM%\Windows.Devices.winmd" /r:"%WM%\Windows.Foundation.winmd" ^
  "%~dp0gopro-pair.cs"
