@echo off
setlocal EnableExtensions
cd /d "%~dp0.."

set "NOOPEN="
set "BG="
:parse
if /I "%~1"=="--no-open" (set "NOOPEN=1" & shift & goto parse)
if /I "%~1"=="--background" (set "BG=1" & shift & goto parse)

rem ---------- find a real Python 3 (do not trust where alone) ----------
set "PYCMD="
set "PYVERFILE=%TEMP%\tft-local-pyver.txt"
set "WHEREFILE=%TEMP%\tft-local-where.txt"
where python > "%WHEREFILE%" 2>nul
if errorlevel 1 goto try_py
findstr /I /C:"WindowsApps" "%WHEREFILE%" >nul
if not errorlevel 1 goto try_py
python -c "import sys;print('TFT_PY_OK',sys.version.split()[0])" > "%PYVERFILE%" 2>nul
if errorlevel 1 goto try_py
findstr /C:"TFT_PY_OK 3." "%PYVERFILE%" >nul
if errorlevel 1 goto try_py
set "PYCMD=python"
goto py_ok

:try_py
py -3 -c "import sys;print('TFT_PY_OK',sys.version.split()[0])" > "%PYVERFILE%" 2>nul
if errorlevel 1 goto no_py
findstr /C:"TFT_PY_OK 3." "%PYVERFILE%" >nul
if errorlevel 1 goto no_py
set "PYCMD=py -3"
goto py_ok

:no_py
if exist "%PYVERFILE%" del "%PYVERFILE%" >nul 2>nul
if exist "%WHEREFILE%" del "%WHEREFILE%" >nul 2>nul
echo [ERROR] Python 3 not found (python / py -3 both failed).
echo         Install Python 3 and tick "Add python.exe to PATH", then run this file again.
echo         Manual fallback:
echo           cd /d "%~dp0.."
echo           python -m http.server 8787
pause
goto end

:py_ok
if exist "%PYVERFILE%" del "%PYVERFILE%" >nul 2>nul
if exist "%WHEREFILE%" del "%WHEREFILE%" >nul 2>nul

rem ---------- pick a port: reuse our site, else 8787 -> 8797 ----------
set "PORT=8787"
:port_loop
netstat -ano | findstr /C:":%PORT% " >nul
if errorlevel 1 goto port_free
powershell -NoProfile -Command "try{$r=Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:%PORT%/meta.html' -TimeoutSec 2; if($r.StatusCode -eq 200){exit 0}}catch{}; exit 1"
if not errorlevel 1 goto port_reuse
set /a PORT+=1
if %PORT% LEQ 8797 goto port_loop
echo [ERROR] Ports 8787-8797 are all occupied by other services.
echo         Close the program using them, or run manually on another port:
echo           cd /d "%~dp0.."
echo           %PYCMD% -m http.server 8080 --bind 127.0.0.1
pause
goto end

:port_reuse
echo [OK] Found an existing site on port %PORT%; reusing it.
set "STARTED="
goto wait_ready

:port_free
echo [..] Starting local server on port %PORT% ...
if defined BG (
    start "" /b %PYCMD% -m http.server %PORT% --bind 127.0.0.1 > "%TEMP%\tft-local-server-%PORT%.log" 2>&1
    echo [OK] Background log: "%TEMP%\tft-local-server-%PORT%.log"
) else (
    start "tft-local-server-%PORT%" cmd /k "%PYCMD% -m http.server %PORT% --bind 127.0.0.1"
)
set "STARTED=1"

rem ---------- wait until the site actually answers (max ~15s) ----------
:wait_ready
echo [..] Waiting for http://127.0.0.1:%PORT%/meta.html ...
powershell -NoProfile -Command "$u='http://127.0.0.1:%PORT%/meta.html'; for($i=0;$i -lt 30;$i++){try{$r=Invoke-WebRequest -UseBasicParsing -Uri $u -TimeoutSec 1; if($r.StatusCode -eq 200){exit 0}}catch{}; Start-Sleep -Milliseconds 500}; exit 1"
if errorlevel 1 goto not_ready

set "URL=http://localhost:%PORT%/meta.html"
echo [OK] URL=%URL%
if defined STARTED if not defined BG echo [OK] Close the "tft-local-server-%PORT%" window to stop the server.
if defined NOOPEN goto end
start "" "%URL%"
goto end

:not_ready
echo [ERROR] The server did not answer within 15 seconds.
if defined STARTED if not defined BG echo         Check the "tft-local-server-%PORT%" window for Python errors.
echo         Manual fallback:
echo           cd /d "%~dp0.."
echo           %PYCMD% -m http.server %PORT% --bind 127.0.0.1
pause
goto end

:end
endlocal