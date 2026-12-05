@echo off
chcp 65001 >nul
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo 没有找到 Node.js，请先安装：https://nodejs.org/  （选 LTS 版本）
  echo.
  pause
  exit /b 1
)

echo 正在启动「看得见」…
echo 启动后浏览器会自动打开。
start "" http://localhost:8787
node server\server.js
pause
