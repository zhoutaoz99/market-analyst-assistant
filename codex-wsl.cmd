@echo off
setlocal EnableExtensions EnableDelayedExpansion

set "WSL_DISTRO=Ubuntu-24.04"
set "PROJECT_ROOT=%~dp0."
set "CODEX_BIN=/root/.local/bin/codex"

where.exe wsl.exe >nul 2>&1
if errorlevel 1 (
  echo Error: WSL is not installed or wsl.exe is not available.
  exit /b 1
)

wsl.exe -d !WSL_DISTRO! -u root -- true >nul 2>&1
if not "!ERRORLEVEL!"=="0" (
  echo Error: WSL distribution "!WSL_DISTRO!" is not available.
  echo Check installed distributions with: wsl --list --verbose
  exit /b 1
)

wsl.exe -d !WSL_DISTRO! -u root -- test -x !CODEX_BIN!
if not "!ERRORLEVEL!"=="0" (
  echo Error: Codex is not installed in the WSL root environment.
  echo Install it inside WSL, then run this script again.
  exit /b 1
)

echo Starting Codex in WSL at !PROJECT_ROOT!
wsl.exe -d !WSL_DISTRO! -u root --cd !PROJECT_ROOT! -- !CODEX_BIN! %*
set "EXIT_CODE=!ERRORLEVEL!"

endlocal & exit /b %EXIT_CODE%
