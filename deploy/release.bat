@echo off
rem Publish a new Nexus Ring version: bump version, build APK, upload to cloud.
rem ASCII only on purpose (cmd misparses UTF-8 Chinese in .bat). Notes are typed in the node prompt.
cd /d "%~dp0"
echo.
echo   NEXUS RING  -  publish update
echo   --------------------------------------------------
node -e "const r=require('readline').createInterface({input:process.stdin,output:process.stdout});r.question('  Update notes (Chinese OK, Enter to skip): ',a=>{require('fs').writeFileSync('.notes',a);r.close()})"
node release.js --notes-file .notes
del .notes 2>nul
echo.
pause
