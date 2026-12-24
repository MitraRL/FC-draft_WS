@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo ==================================================
echo   EA FC 27 Fantasy Draft - Сборка Windows .exe
echo ==================================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [ОШИБКА] Node.js не найден. Установите Node.js 20+ с https://nodejs.org/
  pause
  exit /b 1
)

echo [1/2] Проверка и установка зависимостей (npm install)...
call npm install
if errorlevel 1 (
  echo [ОШИБКА] Не удалось установить зависимости.
  pause
  exit /b 1
)

echo.
echo [2/2] Сборка и упаковка portable .exe (старые версии удаляются автоматически)...
call npm run build:exe
if errorlevel 1 (
  echo [ОШИБКА] Ошибка сборки .exe. Закройте запущенное окно приложения и попробуйте снова.
  pause
  exit /b 1
)

echo.
echo ==================================================
echo   Готово! Актуальный .exe находится в папке release\
echo   (старые версии и временные файлы уже очищены)
echo ==================================================
if exist "release" explorer "release"
pause
