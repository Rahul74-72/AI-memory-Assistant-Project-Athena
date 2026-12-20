@echo off
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  echo Create the Python environment as described in README.md first.
  pause
  exit /b 1
)
set "PATH=%LOCALAPPDATA%\Programs\Ollama;%PATH%"
".venv\Scripts\python.exe" -m pip install -r requirements.txt
if errorlevel 1 goto failed
".venv\Scripts\python.exe" scripts\setup_models.py
if errorlevel 1 goto failed
".venv\Scripts\python.exe" scripts\smoke_models.py
if errorlevel 1 goto failed
echo Athena model checks passed.
pause
exit /b 0
:failed
echo Setup incomplete. Review the messages above and run this file again.
pause
exit /b 1
