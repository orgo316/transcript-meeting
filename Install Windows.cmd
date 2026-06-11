@echo off
setlocal EnableExtensions

cd /d "%~dp0"

echo Local Meeting Recorder Windows installer
echo.

where py >nul 2>nul
if %errorlevel%==0 (
  set "PYTHON_CMD=py -3"
) else (
  where python >nul 2>nul
  if %errorlevel%==0 (
    set "PYTHON_CMD=python"
  ) else (
    echo Python was not found. Trying to install Python 3.11 with winget...
    where winget >nul 2>nul
    if not %errorlevel%==0 (
      echo winget was not found. Install Python 3.11+ from https://www.python.org/downloads/windows/ and run this installer again.
      pause
      exit /b 1
    )
    winget install --id Python.Python.3.11 -e --source winget --accept-source-agreements --accept-package-agreements
    where py >nul 2>nul
    if %errorlevel%==0 (
      set "PYTHON_CMD=py -3"
    ) else (
      echo Python was installed, but this window cannot see it yet. Close this window and run Install Windows.cmd again.
      pause
      exit /b 1
    )
  )
)

where ffmpeg >nul 2>nul
if not %errorlevel%==0 (
  echo ffmpeg was not found. Trying to install ffmpeg with winget...
  where winget >nul 2>nul
  if not %errorlevel%==0 (
    echo winget was not found. Install ffmpeg manually and add it to PATH, then run this installer again.
    pause
    exit /b 1
  )
  winget install --id Gyan.FFmpeg -e --source winget --accept-source-agreements --accept-package-agreements
  echo If Chrome was open, close all Chrome windows after this installer finishes so it picks up the updated PATH.
)

%PYTHON_CMD% native-host\install_native_host.py
if not %errorlevel%==0 (
  echo Installer failed.
  pause
  exit /b 1
)

echo.
echo Done.
echo Next: open chrome://extensions, enable Developer mode, click Load unpacked, and select:
echo %CD%\extension
echo.
pause
