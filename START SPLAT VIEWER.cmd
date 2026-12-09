@echo off
rem Starts the Splat Viewer desktop app. Drag .ply / .splat files onto this file to open them.
rem Uses this folder's own .venv (made by setup_app.cmd); falls back to ScanMerge's .venv, which has the same Qt packages.
setlocal EnableExtensions DisableDelayedExpansion
set "HERE=%~dp0"
set "PYW="
if exist "%HERE%.venv\Scripts\pythonw.exe" set "PYW=%HERE%.venv\Scripts\pythonw.exe"
if not defined PYW if exist "%HERE%..\ScanMerge\.venv\Scripts\pythonw.exe" set "PYW=%HERE%..\ScanMerge\.venv\Scripts\pythonw.exe"
if not defined PYW (
  echo No Python environment with PySide6 found. Run setup_app.cmd first.
  pause
  exit /b 2
)
start "" "%PYW%" "%HERE%app.py" %*
