# Синхронизация локальной базы карточек EA FC 27 (`tools/card_sync`)

Автономный Python-инструмент для конвертации выгрузок игроков EA FC 27 в формат `DraftCard[]` приложения **EA FC 27 Fantasy Draft**, автоматического распределения по 6 тирам стоимости (`15, 12, 10, 5, 3, 1 PTS`) и локального кэширования картинок в `public/cards/`.

---

## Что делает скрипт `sync_cards.py`

1. **Конвертирует входной JSON** в массив `DraftCard[]` строго по контракту [`shared/types.ts`](../../shared/types.ts). Поддерживаются:
   - публичный **EA Ratings API** (`items`, `overallRating`, `position.shortLabel`, `alternatePositions`, `team`, `league`, `nationality`, `avatarUrl`);
   - сохранённые JSON-выгрузки **FUT.GG** (`eaId`, `basePlayerEaId`, `overall`, `club`, `league`, `nation`, `rarity`, `price: { ps, pc }`, `futggCardImagePath`);
   - сохранённые JSON-выгрузки **FUTBIN** (`resource_id`, `base_id`, `player_name`, `rating`, `alt_positions`, `revision`, `ps_price` формата `"1.5M"` / `"450K"`);
   - готовые `DraftCard[]` (для повторного пересчёта тиров или докачки картинок).
2. **Автоматически раскидывает карты по 6 тирам** (`15 / 12 / 10 / 5 / 3 / 1 PTS`) согласно [`tier_config.json`](./tier_config.json):
   - по порогам цены в монетах (`"mode": "coinPrice"`) с автофоллбэком на `ovr`, если у карты цена `0`;
   - либо строго по рейтингу (`"mode": "ovr"`).
3. **Скачивает и кэширует картинки локально** в `public/cards/<id>.png`:
   - пропускает уже скачанные файлы (мгновенные повторные запуски);
   - делает автоматические повторы (`retry`) с экспоненциальной задержкой при сетевых сбоях;
   - при установленном `Pillow` автоматически конвертирует WebP/JPEG в валидный PNG;
   - записывает в итоговый `public/data/cards_db.json` локальный путь `imageUrl: "/cards/<id>.png"`, чтобы встроенный сервер в `.exe` мгновенно отдавал картинки и хосту, и другу в браузере (если картинка не скачалась, поле `imageUrl` опускается, и приложение рендерит встроенную HTML/CSS FUT-карточку).

---

## Установка зависимостей

Требуется **Python 3.10+**.

```bash
cd tools/card_sync
pip install -r requirements.txt
```

> Скрипт работает даже без внешних библиотек (использует встроенный `urllib.request`), но с `requests` и `Pillow` скачивание идёт быстрее за счёт пула соединений и автоматической конвертации WebP → PNG.

---

## Быстрый запуск

### 1. Прямая загрузка всех игроков 75+ OVR с официального EA Ratings API
```bash
# С прямыми ссылками на официальные PNG-карточки EA (быстро, за ~5 секунд)
python tools/card_sync/sync_cards.py --fetch-ea --ea-min-ovr 75 --keep-remote-urls

# Или со скачиванием всех PNG-карточек локально в public/cards/ (для полностью офлайн-игры)
python tools/card_sync/sync_cards.py --fetch-ea --ea-min-ovr 75 --workers 12
```

> **Про FUTBIN:** сайт FUTBIN защищён антибот-фильтром Cloudflare (возвращает `403 Forbidden` на прямые скрипты), поэтому автоматическая загрузка по умолчанию использует открытый официальный **EA Ratings API** с полными официальными картинками карточек (`shieldUrl`). Если вы сохранили JSON с FUTBIN или FUT.GG вручную, передайте его через `-i futbin_dump.json` — скрипт полностью поддерживает этот формат.

### 2. Тестовый прогон на примере `sample_input.json` (без сети)
```bash
python tools/card_sync/sync_cards.py -i tools/card_sync/sample_input.json --skip-images
```

### 2. Конвертация реальной выгрузки EA FC 27 со скачиванием картинок
```bash
python tools/card_sync/sync_cards.py -i path/to/ea_fc27_players.json
```

### 3. Объединение нескольких файлов (например, база + промо + иконы) и тирирование по OVR
```bash
python tools/card_sync/sync_cards.py -i gold.json promos.json icons.json --tier-mode ovr --workers 12
```

### Все аргументы CLI

| Флаг | По умолчанию | Описание |
| --- | --- | --- |
| `-i`, `--input` | *(обязательный)* | Один или несколько входных JSON-файлов (EA Ratings, FUT.GG, FUTBIN). |
| `-c`, `--config` | `tools/card_sync/tier_config.json` | Файл настроек порогов тиров, фильтров и параметров скачивания. |
| `-o`, `--output` | `public/data/cards_db.json` | Путь сохранения итогового файла `DraftCard[]`. |
| `--cards-dir` | `public/cards` | Папка локального кэша картинок `<id>.png`. |
| `--format` | `auto` | Формат входа: `auto`, `ea`, `futgg`, `futbin`, `draft`. |
| `--tier-mode` | из `tier_config.json` | Переопределить режим тиров: `coinPrice` или `ovr`. |
| `--skip-images` | `false` | Не скачивать картинки (только конвертация JSON + привязка уже скачанных PNG). |
| `--force-images` | `false` | Перекачать картинки, даже если файл уже есть в `public/cards/`. |
| `--limit` | без лимита | Ограничить число записей (удобно для быстрой проверки). |
| `--workers` | `8` | Количество параллельных потоков скачивания картинок. |

---

## Настройка `tier_config.json`

```json
{
  "mode": "coinPrice",
  "fallbackToOvrWhenPriceZero": true,
  "pricePlatformPriority": ["ps", "console", "pc", "xb"],
  "coinPriceThresholds": {
    "15": 1500000,
    "12": 600000,
    "10": 220000,
    "5": 60000,
    "3": 15000,
    "1": 0
  },
  "ovrThresholds": {
    "15": 93,
    "12": 91,
    "10": 89,
    "5": 87,
    "3": 85,
    "1": 0
  },
  "filters": {
    "minOvr": 75,
    "maxOvr": 99,
    "excludeCardTypes": []
  }
}
```

- Измените `coinPriceThresholds`, если экономика рынка EA FC 27 в середине сезона сместилась (например, поднимите порог тира `15 PTS` до `2500000`).
- Выставьте `"mode": "ovr"`, если в вашей выгрузке (например, из EA Ratings API) нет рыночных цен в монетах.

---

## Как подключить готовый `cards_db.json` в приложении

1. После работы скрипта появятся:
   - `public/data/cards_db.json` — база карточек;
   - `public/cards/<id>.png` — локальные картинки.
2. Если вы используете собранный portable `.exe`, убедитесь, что папка `public/cards/` лежит **рядом с `EA-FC-27-Fantasy-Draft-*.exe`** (встроенный сервер автоматически раздаёт её по `/cards/`).
3. В приложении откройте **«Настройки и Конструктор» → «Конструктор раундов и База карт»** → нажмите **«Загрузить локальную базу (`cards_db.json`)»** и выберите `public/data/cards_db.json`.
4. Нажмите **«Сгенерировать случайный пак из базы»** — все 4–5 раундов и Ящик Пандоры соберутся из вашей новой базы с мгновенной загрузкой локальных картинок!

---

## Проверка скрипта тестами

```bash
python -m unittest discover -s tools/card_sync -p "test_*.py" -v
```
