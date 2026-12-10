@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "NODE_EXE=C:\Program Files\nodejs\node.exe"
if not exist "%NODE_EXE%" set "NODE_EXE=node"
"%NODE_EXE%" server.mjs
echo.
echo 服务已停止。按任意键关闭窗口。
pause >nul
