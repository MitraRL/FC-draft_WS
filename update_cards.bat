@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo ============================================================
echo   EA FC 27 Fantasy Draft - Обновление базы EA FC 27 (75+)
echo ============================================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [ОШИБКА] Node.js не найден. Установите Node.js 20+ с https://nodejs.org/
  pause
  exit /b 1
)

echo Синхронизация актуальной базы EA FC 27 (строго 75+ OVR, без бронзы и серебра)...
echo.
node "scripts\sync-fc27.mjs" 75
if errorlevel 1 (
  echo.
  echo [ОШИБКА] Не удалось обновить базу EA FC 27. Проверьте подключение к интернету.
  pause
  exit /b 1
)

echo.
echo ============================================================
echo   Готово! База сохранена в public\data\fc27_cards_db.json
echo   Приложение автоматически подхватит её при следующем запуске.
echo ============================================================
pause
