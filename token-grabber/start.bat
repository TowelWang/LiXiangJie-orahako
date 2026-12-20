@echo off
chcp 65001 >nul
title 理享界 Token 自动抓取
cd /d "%~dp0"

where python >nul 2>nul
if errorlevel 1 (
  echo.
  echo 未找到 Python。请先安装 Python 3.10 或更新版本，安装时勾选 "Add python.exe to PATH"。
  echo.
  pause
  exit /b 1
)

python app.py
echo.
pause
