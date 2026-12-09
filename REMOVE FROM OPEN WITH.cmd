@echo off
rem Removes "Splat Viewer" from the right-click "Open with" menu.
cd /d "%~dp0"
set "PY=.venv\Scripts\python.exe"
if not exist "%PY%" set "PY=..\ScanMerge\.venv\Scripts\python.exe"
"%PY%" register_open_with.py --remove
pause
