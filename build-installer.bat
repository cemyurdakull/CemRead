@echo off
cd /d "%~dp0"
echo CemRead - ReadLikeCem Windows Kurulum ve Tasinabilir (.exe) Paketleri Olusturuluyor...
call npm run dist
if %errorlevel% neq 0 (
  echo Paketleme sirasinda hata olustu.
  pause
  exit /b %errorlevel%
)
echo.
echo Basarili! Ciktilar "dist" klasorunde olusturuldu.
explorer dist
pause
