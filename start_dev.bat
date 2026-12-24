@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo ==================================================
echo   EA FC 27 Fantasy Draft - Режим разработки
echo ==================================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [ОШИБКА] Node.js не найден. Установите Node.js 20+ с https://nodejs.org/
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo Папка node_modules не найдена. Выполняем npm install...
  call npm install
  if errorlevel 1 (
    echo [ОШИБКА] Не удалось установить зависимости.
    pause
    exit /b 1
  )
)

echo Запуск Vite + Electron (npm run dev:electron)...
call npm run dev:electron
if errorlevel 1 (
  echo.
  echo [ОШИБКА] Приложение завершилось с ошибкой.
  echo Если бинарник Electron не был скачан из-за политики npm 11, выполните:
  echo   npm install-scripts approve electron ^&^& npm rebuild electron
  pause
  exit /b 1
)
