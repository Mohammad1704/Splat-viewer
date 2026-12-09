@echo off
rem Adds "Splat Viewer" to the right-click "Open with" menu for .ply and .splat files (this Windows user only).
cd /d "%~dp0"
set "PY=.venv\Scripts\python.exe"
if not exist "%PY%" set "PY=..\ScanMerge\.venv\Scripts\python.exe"
"%PY%" register_open_with.py
pause
