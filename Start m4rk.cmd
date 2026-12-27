@echo off
setlocal
cd /d "%~dp0"
set "NODE=local\runtime\node.exe"
if exist "%NODE%" goto run
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||a===22&&b>=13?0:1)" >nul 2>nul
if not errorlevel 1 (
  set "NODE=node"
  goto run
)
echo First start - downloading a private Node.js runtime from nodejs.org.
powershell.exe -NoProfile -NonInteractive -Command "$ErrorActionPreference='Stop'; $arch='x64'; $sha='97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc'; if($env:PROCESSOR_ARCHITECTURE -eq 'ARM64' -or $env:PROCESSOR_ARCHITEW6432 -eq 'ARM64'){$arch='arm64'; $sha='e182bd1026a6811c5ef22d8380dcc0bbb78006f752ee911f830f9b418e0da22f'}; $name='node-v24.24.0-win-'+$arch; $stage=Join-Path 'local' ([guid]::NewGuid().ToString()); New-Item -Type Directory -Path $stage -Force | Out-Null; $file=Join-Path $stage 'node.zip'; Invoke-WebRequest -UseBasicParsing -Uri ('https://nodejs.org/dist/v24.24.0/'+$name+'.zip') -OutFile $file; if((Get-FileHash $file -Algorithm SHA256).Hash -ne $sha){throw 'Node checksum mismatch'}; Expand-Archive -LiteralPath $file -DestinationPath $stage; Move-Item -LiteralPath (Join-Path $stage $name) -Destination 'local\runtime'; Remove-Item -LiteralPath $file; Remove-Item -LiteralPath $stage"
if errorlevel 1 goto fail
:run
"%NODE%" core\starter\launch.mjs
if errorlevel 1 goto fail
exit /b 0
:fail
echo Could not start m4rk. Check the message above.
pause
exit /b 1
