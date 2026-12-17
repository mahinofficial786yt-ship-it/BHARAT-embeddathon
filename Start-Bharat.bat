@echo off
setlocal
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  py -3.11 -m venv .venv
  if errorlevel 1 goto failed
)
".venv\Scripts\python.exe" -c "import fastapi, uvicorn, httpx" >nul 2>&1
if errorlevel 1 (
  ".venv\Scripts\python.exe" -m pip install -r requirements.txt
  if errorlevel 1 goto failed
)
if not exist ".env" copy ".env.example" ".env" >nul
start "Bharat backend" "%~dp0.venv\Scripts\python.exe" -m uvicorn main:app --host 127.0.0.1 --port 8765 --app-dir "%~dp0"
timeout /t 3 /nobreak >nul
start "" "http://127.0.0.1:8765"
exit /b 0
:failed
echo Bharat could not start. Check that Python 3.11 is installed and that pip can reach the package index.
pause
exit /b 1
