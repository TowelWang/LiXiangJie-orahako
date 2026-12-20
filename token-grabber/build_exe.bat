@echo off
setlocal
rem 重新打包单文件 exe：先执行 pip install pyinstaller
rem 默认：安全精简版（约 11.6 MB）；传 upx 参数且存在 tools\upx.exe 时：UPX 压缩版（约 9.1 MB，易被杀软误报）
cd /d "%~dp0"

set "EXCLUDES=setuptools,pkg_resources,distutils,pydoc,pydoc_data,pdb,_pyrepl,_pydecimal,multiprocessing,asyncio,concurrent,tkinter,idlelib,turtle,turtledemo,lib2to3,ensurepip,venv,wsgiref,xmlrpc,pip,tarfile,_lzma,_bz2,_overlapped"
set "EXFLAGS="
for %%M in (%EXCLUDES:,= %) do set "EXFLAGS=%EXFLAGS% --exclude-module %%M"

set "UPXFLAGS="
if /i "%~1"=="upx" if exist "%~dp0tools\upx.exe" set UPXFLAGS=--upx-dir "%~dp0tools"

python -m PyInstaller --noconfirm --clean --onefile --windowed --optimize 2 %UPXFLAGS% ^
  --name "理享界Token抓取工具" ^
  --icon "%~dp0icon.ico" ^
  --add-data "%~dp0templates;templates" ^
  --distpath "%~dp0dist" --workpath "%~dp0build" --specpath "%~dp0build" ^
  %EXFLAGS% "%~dp0app.py"
if /i "%~1"=="upx" if exist "%~dp0dist\理享界Token抓取工具-UPX.exe" del /q "%~dp0dist\理享界Token抓取工具-UPX.exe"
if /i "%~1"=="upx" if exist "%~dp0dist\理享界Token抓取工具.exe" move /y "%~dp0dist\理享界Token抓取工具.exe" "%~dp0dist\理享界Token抓取工具-UPX.exe" >nul
echo.
if /i "%~1"=="upx" (echo done: dist\理享界Token抓取工具-UPX.exe) else (echo done: dist\理享界Token抓取工具.exe)
pause
