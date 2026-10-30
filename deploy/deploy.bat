@echo off
rem Nexus Ring one-click deploy. ASCII only on purpose: cmd misparses UTF-8 Chinese lines in .bat files.
rem Uses Windows built-in ssh/tar (Git's ssh often cannot prompt for a password inside cmd).
cd /d "%~dp0"
set "SSH=%SystemRoot%\System32\OpenSSH\ssh.exe"
set "TAR=%SystemRoot%\System32\tar.exe"
echo.
echo   NEXUS RING  -  deploy to 8.134.60.49
echo   --------------------------------------------------
echo   When you see  root@8.134.60.49's password:
echo   type the server root password and press Enter.
echo   (Nothing is shown while typing. That is normal.)
echo.
if not exist "bundle\install.sh" goto nobundle
if not exist "%SSH%" goto nossh
"%TAR%" -czf - -C bundle . | "%SSH%" -o StrictHostKeyChecking=accept-new -o PreferredAuthentications=password,keyboard-interactive root@8.134.60.49 "rm -rf /tmp/nexus-deploy && mkdir -p /tmp/nexus-deploy && tar -xzf - -C /tmp/nexus-deploy && bash /tmp/nexus-deploy/install.sh"
if errorlevel 1 goto failed
echo.
echo   DONE. Screenshot the last lines (they include the app token) and send to Claude.
goto end
:failed
echo.
echo   FAILED. "Permission denied" = wrong password (restart the instance after resetting it).
echo           "timed out" = port 22 blocked. Screenshot this window and send to Claude.
goto end
:nobundle
echo   bundle folder missing. Run: node build-bundle.js
goto end
:nossh
echo   Windows OpenSSH client not found. Settings - Apps - Optional features - add "OpenSSH Client".
:end
echo.
pause
