#!/usr/bin/env python3
"""
Автономный конвертер и загрузчик локальной базы карточек EA FC (75+ OVR)
для приложения EA FC 27 Fantasy Draft.

Поддерживает:
- Прямую загрузку из публичного официального EA Ratings API (--fetch-ea, OVR 75+, официальные PNG-карточки shieldUrl)
- Локальные JSON-выгрузки EA Ratings API, FUT.GG, FUTBIN и готовые DraftCard[]

Результат:
- public/cards/<id>.png — локальный кэш картинок карточек (опционально)
- public/data/cards_db.json — массив DraftCard[] строго по shared/types.ts
"""

from __future__ import annotations

import argparse
import concurrent.futures
import io
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

try:
    import requests  # type: ignore
except ImportError:
    requests = None

try:
    from PIL import Image  # type: ignore
except ImportError:
    Image = None

VALID_POSITIONS = (
    "GK",
    "CB",
    "LB",
    "RB",
    "CDM",
    "CM",
    "CAM",
    "LM",
    "RM",
    "LW",
    "RW",
    "ST",
)
VALID_POSITION_SET = set(VALID_POSITIONS)

LEGACY_POSITION_MAP: Dict[str, str] = {
    "CF": "ST",
    "LF": "LW",
    "RF": "RW",
    "LWB": "LB",
    "RWB": "RB",
    "RCM": "CM",
    "LCM": "CM",
    "RDM": "CDM",
    "LDM": "CDM",
    "RAM": "CAM",
    "LAM": "CAM",
    "RCB": "CB",
    "LCB": "CB",
    "RS": "ST",
    "LS": "ST",
}

TIER_COSTS: Tuple[int, ...] = (15, 12, 10, 5, 3, 1)

EA_RATINGS_API_URL = "https://drop-api.ea.com/rating/ea-sports-fc"
FUTGG_ASSET_PREFIX = (
    "https://game-assets.fut.gg/cdn-cgi/image/quality=90,format=auto,width=400/"
)

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent.parent
DEFAULT_CONFIG_PATH = SCRIPT_DIR / "tier_config.json"
DEFAULT_OUTPUT_PATH = REPO_ROOT / "public" / "data" / "cards_db.json"
DEFAULT_CARDS_DIR = REPO_ROOT / "public" / "cards"


def slugify(text: str, fallback: str = "unknown") -> str:
    """Формирует безопасный строковый идентификатор для ID и имён файлов."""
    cleaned = re.sub(r"[^a-zA-Z0-9_-]+", "-", text.strip().lower()).strip("-")
    return cleaned or fallback


def sanitize_card_id(raw_id: Any, fallback_name: str, index: int) -> str:
    """Гарантирует безопасный ID карточки для Windows-имени файла <id>.png."""
    text = str(raw_id).strip() if raw_id is not None else ""
    safe = re.sub(r"[^a-zA-Z0-9_-]+", "-", text).strip("-")
    if safe:
        return safe
    return f"card-{slugify(fallback_name, 'player')}-{index + 1}"


def estimate_coin_price_from_ovr(ovr: int, card_type: str) -> int:
    """Ориентировочная цена в монетах, если источник (например, EA Ratings API) не отдаёт рынок."""
    base_map = {
        95: 7500000,
        94: 4800000,
        93: 3200000,
        92: 2200000,
        91: 1650000,
        90: 950000,
        89: 520000,
        88: 290000,
        87: 165000,
        86: 95000,
        85: 55000,
        84: 28000,
        83: 14000,
        82: 8500,
        81: 5200,
        80: 3400,
        79: 2200,
        78: 1500,
        77: 1100,
        76: 850,
        75: 650,
    }
    base = base_map.get(ovr, 600 if ovr < 75 else 5000000)
    if card_type == "ICON":
        return int(base * 1.45)
    if card_type == "HERO":
        return int(base * 1.25)
    if card_type == "PROMO":
        return int(base * 1.3)
    return base


def parse_price_value(raw: Any, platform_priority: Sequence[str]) -> int:
    """Извлекает цену в монетах из числа, строки ('1.5M', '450K', '1,200,000') или словаря по платформам."""
    if raw is None or isinstance(raw, bool):
        return 0
    if isinstance(raw, (int, float)):
        return max(0, int(round(raw)))
    if isinstance(raw, dict):
        lowered = {str(k).lower(): v for k, v in raw.items()}
        for platform in platform_priority:
            key = platform.lower()
            if key in lowered:
                val = parse_price_value(lowered[key], platform_priority)
                if val > 0:
                    return val
        for nested_key in ("price", "lowestbin", "lowest_bin", "lcprice", "value"):
            if nested_key in lowered:
                val = parse_price_value(lowered[nested_key], platform_priority)
                if val > 0:
                    return val
        for value in lowered.values():
            val = parse_price_value(value, platform_priority)
            if val > 0:
                return val
        return 0

    text = str(raw).strip().upper().replace(" ", "").replace(",", "")
    if not text or text in ("N/A", "NULL", "NONE", "-"):
        return 0

    multiplier = 1
    if text.endswith("M"):
        multiplier = 1_000_000
        text = text[:-1]
    elif text.endswith("K"):
        multiplier = 1_000
        text = text[:-1]

    try:
        return max(0, int(round(float(text) * multiplier)))
    except ValueError:
        digits = re.sub(r"[^\d]", "", text)
        return int(digits) if digits else 0


def normalize_position(raw_pos: Any) -> Optional[str]:
    """Приводит позицию из любого источника к 12 поддерживаемым позициям DraftCard."""
    if raw_pos is None:
        return None
    if isinstance(raw_pos, dict):
        raw_pos = (
            raw_pos.get("shortLabel")
            or raw_pos.get("shortName")
            or raw_pos.get("code")
            or raw_pos.get("label")
            or raw_pos.get("name")
            or raw_pos.get("id")
        )
    if raw_pos is None:
        return None
    code = str(raw_pos).strip().upper()
    if code in VALID_POSITION_SET:
        return code
    return LEGACY_POSITION_MAP.get(code)


def extract_positions(record: Dict[str, Any]) -> List[str]:
    """Извлекает основную (индекс 0) и альтернативные позиции без дубликатов."""
    positions: List[str] = []

    def add_pos(value: Any) -> None:
        normalized = normalize_position(value)
        if normalized and normalized not in positions:
            positions.append(normalized)

    raw_positions = record.get("positions")
    if isinstance(raw_positions, list):
        for item in raw_positions:
            add_pos(item)
    elif isinstance(raw_positions, str):
        for token in re.split(r"[,/|;\s]+", raw_positions):
            add_pos(token)

    for key in ("position", "primaryPosition", "mainPosition", "pos"):
        if key in record and record[key] is not None:
            normalized = normalize_position(record[key])
            if normalized:
                if normalized in positions:
                    positions.remove(normalized)
                positions.insert(0, normalized)
            break

    for key in (
        "alternatePositions",
        "alternativePositions",
        "alt_positions",
        "altPositions",
        "secondaryPositions",
    ):
        alt = record.get(key)
        if isinstance(alt, list):
            for item in alt:
                add_pos(item)
        elif isinstance(alt, str):
            for token in re.split(r"[,/|;\s]+", alt):
                add_pos(token)

    return positions or ["CM"]


def extract_entity(
    record: Dict[str, Any],
    object_keys: Sequence[str],
    id_keys: Sequence[str],
    name_keys: Sequence[str],
    fallback_id: str,
    fallback_name: str,
) -> Tuple[str, str]:
    """Универсально извлекает пару (id, name) для клуба, лиги или нации."""
    entity_id: Optional[str] = None
    entity_name: Optional[str] = None

    for obj_key in object_keys:
        obj = record.get(obj_key)
        if isinstance(obj, dict):
            raw_id = obj.get("id") or obj.get("eaId") or obj.get("slug") or obj.get("code")
            raw_name = obj.get("label") or obj.get("name") or obj.get("title")
            if raw_id is not None and str(raw_id).strip():
                entity_id = str(raw_id).strip()
            if raw_name is not None and str(raw_name).strip():
                entity_name = str(raw_name).strip()
            if entity_id or entity_name:
                break
        elif isinstance(obj, str) and obj.strip():
            entity_name = obj.strip()
            break

    if not entity_id:
        for id_key in id_keys:
            val = record.get(id_key)
            if val is not None and str(val).strip():
                entity_id = str(val).strip()
                break

    if not entity_name:
        for name_key in name_keys:
            val = record.get(name_key)
            if val is not None and str(val).strip():
                entity_name = str(val).strip()
                break

    final_name = entity_name or entity_id or fallback_name
    final_id = slugify(entity_id or final_name, fallback_id)
    return final_id, final_name


def detect_card_type(
    record: Dict[str, Any],
    club_name: str,
    league_name: str,
) -> str:
    """Определяет CardType: STANDARD | ICON | HERO | PROMO."""
    explicit = record.get("cardType") or record.get("card_type")
    if isinstance(explicit, str):
        upper = explicit.strip().upper()
        if upper in ("STANDARD", "ICON", "HERO", "PROMO"):
            return upper

    if record.get("isIcon") is True or record.get("is_icon") is True:
        return "ICON"
    if record.get("isHero") is True or record.get("is_hero") is True:
        return "HERO"

    rarity_obj = record.get("rarity")
    rarity_name = ""
    if isinstance(rarity_obj, dict):
        if rarity_obj.get("isIcon") is True:
            return "ICON"
        if rarity_obj.get("isHero") is True:
            return "HERO"
        rarity_name = str(
            rarity_obj.get("name") or rarity_obj.get("label") or rarity_obj.get("slug") or ""
        )
    elif isinstance(rarity_obj, str):
        rarity_name = rarity_obj

    revision = str(
        record.get("revision")
        or record.get("rarityName")
        or record.get("rarity_name")
        or record.get("version")
        or record.get("itemType")
        or rarity_name
    ).strip()

    combined = f"{revision} {club_name} {league_name}".lower()
    if "icon" in combined or "икона" in combined:
        return "ICON"
    if "hero" in combined or "герой" in combined:
        return "HERO"

    rev_lower = revision.lower()
    standard_markers = (
        "",
        "standard",
        "gold",
        "rare",
        "common",
        "silver",
        "bronze",
        "gold rare",
        "gold common",
        "regular",
        "base",
        "nif",
        "normal",
    )
    if rev_lower in standard_markers:
        return "STANDARD"
    return "PROMO"


def extract_player_name(record: Dict[str, Any]) -> str:
    """Извлекает отображаемое имя футболиста из любого формата."""
    for key in (
        "commonName",
        "common_name",
        "nickname",
        "player_name",
        "full_name",
        "fullName",
        "name",
        "displayName",
    ):
        val = record.get(key)
        if isinstance(val, str) and val.strip():
            return val.strip()

    first = str(record.get("firstName") or record.get("first_name") or "").strip()
    last = str(record.get("lastName") or record.get("last_name") or "").strip()
    combined = f"{first} {last}".strip()
    return combined or "Unknown Player"


def extract_image_url(record: Dict[str, Any]) -> Optional[str]:
    """
    Извлекает URL картинки карточки с приоритетом полной FUT-карточки (shieldUrl / cardImageUrl),
    затем портрета (avatarUrl).
    """
    for key in (
        "shieldUrl",
        "cardImageUrl",
        "card_image",
        "futggCardImagePath",
        "imageUrl",
        "image_url",
        "imagePath",
        "avatarUrl",
        "player_image",
        "image",
    ):
        val = record.get(key)
        if isinstance(val, str) and val.strip():
            url = val.strip()
            if url.startswith("/cards/"):
                return url
            if url.startswith("//"):
                return f"https:{url}"
            if url.startswith("http://") or url.startswith("https://"):
                return url
            if "/" in url and not url.startswith("/"):
                return f"{FUTGG_ASSET_PREFIX}{url.lstrip('/')}"
            if url.startswith("/") and ("fut" in key.lower() or "players" in url.lower()):
                return f"{FUTGG_ASSET_PREFIX}{url.lstrip('/')}"
    return None


def assign_tier_cost(ovr: int, coin_price: int, config: Dict[str, Any]) -> int:
    """
    Раскидывает карточку по 6 тирам (15, 12, 10, 5, 3, 1 PTS)
    согласно tier_config.json (по coinPrice или по ovr).
    """
    mode = str(config.get("mode", "coinPrice")).strip()
    fallback_to_ovr = bool(config.get("fallbackToOvrWhenPriceZero", True))

    coin_thresholds = config.get("coinPriceThresholds") or {}
    ovr_thresholds = config.get("ovrThresholds") or {}

    use_ovr = mode.lower() == "ovr" or (coin_price <= 0 and fallback_to_ovr)
    table = ovr_thresholds if use_ovr else coin_thresholds
    metric = ovr if use_ovr else coin_price

    for tier in TIER_COSTS:
        threshold = int(table.get(str(tier), 0))
        if metric >= threshold:
            return tier
    return 1


def extract_records_list(raw_data: Any) -> List[Dict[str, Any]]:
    """Распаковывает массив записей из корня JSON (список или обёртки EA / FUT.GG / FUTBIN)."""
    if isinstance(raw_data, list):
        return [item for item in raw_data if isinstance(item, dict)]

    if isinstance(raw_data, dict):
        for key in ("items", "players", "cards", "data", "results"):
            val = raw_data.get(key)
            if isinstance(val, list):
                return [item for item in val if isinstance(item, dict)]
            if isinstance(val, dict):
                for nested in ("items", "players", "cards", "results"):
                    inner = val.get(nested)
                    if isinstance(inner, list):
                        return [item for item in inner if isinstance(item, dict)]

    raise ValueError(
        "Не удалось найти массив игроков в JSON. Ожидался список [...] или объект с ключом items / players / data / cards."
    )


def fetch_ea_ratings_records(
    *,
    min_ovr: int = 75,
    max_cards: int = 2500,
    gender: str = "men",
    locale: str = "en",
    timeout: float = 15.0,
) -> List[Dict[str, Any]]:
    """
    Загружает реальных игроков (OVR >= min_ovr) напрямую из официального публичного
    EA Sports FC Ratings API с официальными PNG-карточками (shieldUrl).
    """
    collected: List[Dict[str, Any]] = []
    offset = 0
    page_size = 100
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) EA-FC-27-Fantasy-Draft/1.0",
        "Accept": "application/json",
    }

    while len(collected) < max_cards:
        params: Dict[str, Any] = {
            "locale": locale,
            "limit": page_size,
            "offset": offset,
        }
        if gender == "men":
            params["gender"] = 0
        elif gender == "women":
            params["gender"] = 1

        query = urllib.parse.urlencode(params)
        url = f"{EA_RATINGS_API_URL}?{query}"

        req = urllib.request.Request(url, headers=headers)
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            payload = json.loads(resp.read().decode("utf-8"))

        items = payload.get("items") or []
        if not items:
            break

        reached_below_min = False
        for item in items:
            ovr = int(item.get("overallRating") or 0)
            if ovr < min_ovr:
                reached_below_min = True
                break
            collected.append(item)
            if len(collected) >= max_cards:
                break

        if reached_below_min or len(items) < page_size:
            break
        offset += page_size

    return collected


def convert_record_to_draft_card(
    record: Dict[str, Any],
    index: int,
    config: Dict[str, Any],
    source_format: str = "auto",
) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
    """
    Конвертирует одну запись из EA Ratings API / FUT.GG / FUTBIN / DraftCard
    в словарь DraftCard (согласно shared/types.ts) + исходный remote imageUrl.
    """
    _ = source_format

    name = extract_player_name(record)
    raw_ovr = (
        record.get("ovr")
        or record.get("overallRating")
        or record.get("overall")
        or record.get("rating")
    )
    if raw_ovr is None:
        return None, None
    try:
        ovr = max(40, min(99, int(round(float(raw_ovr)))))
    except (TypeError, ValueError):
        return None, None

    filters = config.get("filters") or {}
    min_ovr = int(filters.get("minOvr", 75))
    max_ovr = int(filters.get("maxOvr", 99))
    if ovr < min_ovr or ovr > max_ovr:
        return None, None

    raw_id = (
        record.get("id")
        or record.get("eaId")
        or record.get("resource_id")
        or record.get("definitionId")
        or record.get("slug")
    )
    card_id = sanitize_card_id(raw_id, name, index)

    raw_base_id = (
        record.get("basePlayerId")
        or record.get("basePlayerEaId")
        or record.get("base_id")
        or record.get("player_id")
        or record.get("playerId")
    )
    base_player_id = (
        slugify(str(raw_base_id), slugify(name, card_id))
        if raw_base_id is not None and str(raw_base_id).strip()
        else slugify(name, card_id)
    )

    positions = extract_positions(record)

    club_id, club_name = extract_entity(
        record,
        object_keys=("team", "club"),
        id_keys=("clubId", "club_id", "teamId", "team_id"),
        name_keys=("clubName", "club_name", "teamName", "team_name"),
        fallback_id="club_unknown",
        fallback_name="Unknown Club",
    )

    league_source = record
    if "league" not in record and isinstance(record.get("team"), dict) and "league" in record["team"]:
        league_source = record["team"]

    league_id, league_name = extract_entity(
        league_source,
        object_keys=("league",),
        id_keys=("leagueId", "league_id"),
        name_keys=("leagueName", "league_name"),
        fallback_id="league_unknown",
        fallback_name="Unknown League",
    )

    nation_id, nation_name = extract_entity(
        record,
        object_keys=("nationality", "nation", "country"),
        id_keys=("nationId", "nation_id", "nationalityId", "countryId"),
        name_keys=("nationName", "nation_name", "nationalityName", "countryName"),
        fallback_id="intl",
        fallback_name="Unknown Nation",
    )

    card_type = detect_card_type(record, club_name, league_name)
    excluded_types = {str(t).upper() for t in (filters.get("excludeCardTypes") or [])}
    if card_type in excluded_types:
        return None, None

    if card_type == "ICON":
        club_id = "icon"
        club_name = "ICON"
        league_id = "icons"
        league_name = "ICONS"
    elif card_type == "HERO":
        club_id = f"hero_{league_id}"
        club_name = "FUT Hero"

    platform_priority = config.get("pricePlatformPriority") or ["ps", "console", "pc", "xb"]
    raw_price = 0
    for price_key in (
        "coinPrice",
        "coin_price",
        "price",
        "prices",
        "lowestBin",
        "lowest_bin",
        "marketPrice",
        "futggPrice",
        "ps_price",
        "pc_price",
        "xb_price",
    ):
        if price_key in record and record[price_key] is not None:
            parsed = parse_price_value(record[price_key], platform_priority)
            if parsed > 0:
                raw_price = parsed
                break

    # Если цена в источнике не указана — рассчитываем тир по OVR (через fallback) и ставим ориентир монет
    tier_cost = assign_tier_cost(ovr, raw_price, config)
    coin_price = raw_price if raw_price > 0 else estimate_coin_price_from_ovr(ovr, card_type)
    remote_image = extract_image_url(record)

    card: Dict[str, Any] = {
        "id": card_id,
        "basePlayerId": base_player_id,
        "name": name,
        "ovr": ovr,
        "positions": positions,
        "clubId": club_id,
        "clubName": club_name,
        "leagueId": league_id,
        "leagueName": league_name,
        "nationId": nation_id,
        "nationName": nation_name,
        "cardType": card_type,
        "tierCost": tier_cost,
        "coinPrice": coin_price,
    }

    chem_profile = record.get("chemProfile")
    if isinstance(chem_profile, dict) and chem_profile:
        card["chemProfile"] = chem_profile

    return card, remote_image


def is_valid_image_bytes(data: bytes) -> bool:
    """Проверяет сигнатуру изображения (PNG, JPEG, WebP, GIF), отсекая HTML-ошибки."""
    if len(data) < 16:
        return False
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return True
    if data.startswith(b"\xff\xd8\xff"):
        return True
    if data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        return True
    if data.startswith((b"GIF87a", b"GIF89a")):
        return True
    return False


def fetch_url_bytes(
    url: str,
    timeout: float,
    user_agent: str,
    session: Any = None,
) -> bytes:
    """Скачивает сырые байты по HTTP/HTTPS (через requests или резервный urllib)."""
    headers = {
        "User-Agent": user_agent,
        "Accept": "image/png,image/webp,image/*,*/*;q=0.8",
    }
    if session is not None:
        resp = session.get(url, headers=headers, timeout=timeout)
        resp.raise_for_status()
        return bytes(resp.content)

    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as response:
        status = getattr(response, "status", 200)
        if status >= 400:
            raise urllib.error.HTTPError(url, status, "HTTP Error", response.headers, None)
        return response.read()


def download_card_image(
    card_id: str,
    image_url: str,
    cards_dir: Path,
    *,
    max_retries: int = 3,
    retry_backoff: float = 1.0,
    timeout: float = 15.0,
    skip_existing: bool = True,
    convert_to_png: bool = True,
    user_agent: str = "EA-FC-27-Fantasy-Draft-CardSync/1.0",
    session: Any = None,
) -> Tuple[str, str]:
    """
    Скачивает картинку карточки в public/cards/<id>.png с поддержкой skip-existing и retry.
    Возвращает кортеж (status, message), где status ∈ {'skipped', 'downloaded', 'failed'}.
    """
    target_path = cards_dir / f"{card_id}.png"

    if skip_existing and target_path.exists() and target_path.stat().st_size > 0:
        return "skipped", f"/cards/{card_id}.png"

    if image_url.startswith("/cards/"):
        if target_path.exists() and target_path.stat().st_size > 0:
            return "skipped", f"/cards/{card_id}.png"
        return "failed", "Локальный путь указан, но файл отсутствует на диске"

    last_error = "Неизвестная ошибка"
    for attempt in range(max_retries + 1):
        try:
            raw_bytes = fetch_url_bytes(image_url, timeout=timeout, user_agent=user_agent, session=session)
            if not is_valid_image_bytes(raw_bytes):
                raise ValueError("Ответ сервера не является валидным изображением (PNG/JPEG/WebP)")

            output_bytes = raw_bytes
            if convert_to_png and Image is not None and not raw_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
                with Image.open(io.BytesIO(raw_bytes)) as img:
                    buf = io.BytesIO()
                    img.convert("RGBA").save(buf, format="PNG")
                    output_bytes = buf.getvalue()

            cards_dir.mkdir(parents=True, exist_ok=True)
            tmp_path = target_path.with_suffix(".png.tmp")
            tmp_path.write_bytes(output_bytes)
            os.replace(tmp_path, target_path)
            return "downloaded", f"/cards/{card_id}.png"
        except Exception as exc:  # noqa: BLE001
            last_error = str(exc)
            if attempt < max_retries:
                sleep_sec = retry_backoff * (2 ** attempt)
                time.sleep(sleep_sec)

    return "failed", last_error


def load_config(
    config_path: Path,
    tier_mode_override: Optional[str] = None,
    min_ovr_override: Optional[int] = None,
) -> Dict[str, Any]:
    """Загружает tier_config.json и применяет опциональные переопределения CLI."""
    with config_path.open("r", encoding="utf-8") as fh:
        config = json.load(fh)
    if tier_mode_override:
        config["mode"] = tier_mode_override
    if min_ovr_override is not None:
        config.setdefault("filters", {})["minOvr"] = min_ovr_override
    return config


def sync_cards(
    input_paths: Sequence[Path],
    config_path: Path = DEFAULT_CONFIG_PATH,
    output_path: Path = DEFAULT_OUTPUT_PATH,
    cards_dir: Path = DEFAULT_CARDS_DIR,
    *,
    fetch_ea: bool = False,
    ea_min_ovr: int = 75,
    ea_max_cards: int = 2500,
    ea_gender: str = "men",
    source_format: str = "auto",
    tier_mode: Optional[str] = None,
    skip_images: bool = False,
    keep_remote_urls: bool = False,
    force_images: bool = False,
    limit: Optional[int] = None,
    workers: Optional[int] = None,
) -> Dict[str, Any]:
    """Полный конвейер синхронизации: загрузка/парсинг -> тирирование -> кэш PNG -> cards_db.json."""
    config = load_config(
        config_path,
        tier_mode_override=tier_mode,
        min_ovr_override=ea_min_ovr if fetch_ea else None,
    )
    download_cfg = config.get("download") or {}

    all_records: List[Dict[str, Any]] = []
    if fetch_ea:
        all_records.extend(
            fetch_ea_ratings_records(
                min_ovr=ea_min_ovr,
                max_cards=ea_max_cards,
                gender=ea_gender,
            )
        )

    for path in input_paths:
        with path.open("r", encoding="utf-8") as fh:
            raw_json = json.load(fh)
        all_records.extend(extract_records_list(raw_json))

    if limit is not None and limit > 0:
        all_records = all_records[:limit]

    cards_by_id: Dict[str, Dict[str, Any]] = {}
    remote_urls: Dict[str, str] = {}

    for idx, record in enumerate(all_records):
        card, remote_img = convert_record_to_draft_card(
            record,
            index=idx,
            config=config,
            source_format=source_format,
        )
        if card is None:
            continue

        cid = card["id"]
        existing = cards_by_id.get(cid)
        if existing is None or card["ovr"] > existing["ovr"] or card["coinPrice"] > existing["coinPrice"]:
            cards_by_id[cid] = card
            if remote_img:
                remote_urls[cid] = remote_img

    cards = list(cards_by_id.values())
    cards.sort(key=lambda c: (-c["tierCost"], -c["ovr"], -c["coinPrice"], c["name"]))

    stats = {
        "inputRecords": len(all_records),
        "convertedCards": len(cards),
        "tiers": {str(t): 0 for t in TIER_COSTS},
        "imagesDownloaded": 0,
        "imagesSkipped": 0,
        "imagesRemoteLinked": 0,
        "imagesFailed": 0,
        "imagesNoSource": 0,
        "outputPath": str(output_path),
        "cardsDir": str(cards_dir),
    }

    for card in cards:
        stats["tiers"][str(card["tierCost"])] += 1

    if keep_remote_urls:
        # Используем локальный PNG, если он уже есть в public/cards/, иначе официальный CDN URL
        for card in cards:
            cid = card["id"]
            if (cards_dir / f"{cid}.png").exists():
                card["imageUrl"] = f"/cards/{cid}.png"
                stats["imagesSkipped"] += 1
            elif cid in remote_urls:
                card["imageUrl"] = remote_urls[cid]
                stats["imagesRemoteLinked"] += 1
            else:
                stats["imagesNoSource"] += 1
    elif not skip_images:
        cards_dir.mkdir(parents=True, exist_ok=True)
        concurrency = max(1, int(workers or download_cfg.get("concurrency", 10)))
        timeout = float(download_cfg.get("timeoutSeconds", 15.0))
        max_retries = max(0, int(download_cfg.get("maxRetries", 3)))
        retry_backoff = float(download_cfg.get("retryBackoffSeconds", 1.0))
        skip_existing = False if force_images else bool(download_cfg.get("skipExisting", True))
        convert_to_png = bool(download_cfg.get("convertToPng", True))
        user_agent = str(download_cfg.get("userAgent", "EA-FC-27-Fantasy-Draft-CardSync/1.0"))

        http_session = requests.Session() if requests is not None else None

        tasks: List[Tuple[Dict[str, Any], str]] = []
        for card in cards:
            cid = card["id"]
            local_file = cards_dir / f"{cid}.png"
            remote_url = remote_urls.get(cid)

            if skip_existing and local_file.exists() and local_file.stat().st_size > 0:
                card["imageUrl"] = f"/cards/{cid}.png"
                stats["imagesSkipped"] += 1
            elif remote_url:
                tasks.append((card, remote_url))
            else:
                stats["imagesNoSource"] += 1

        if tasks:
            with concurrent.futures.ThreadPoolExecutor(max_workers=concurrency) as executor:
                future_to_card = {
                    executor.submit(
                        download_card_image,
                        card["id"],
                        url,
                        cards_dir,
                        max_retries=max_retries,
                        retry_backoff=retry_backoff,
                        timeout=timeout,
                        skip_existing=skip_existing,
                        convert_to_png=convert_to_png,
                        user_agent=user_agent,
                        session=http_session,
                    ): card
                    for card, url in tasks
                }

                for future in concurrent.futures.as_completed(future_to_card):
                    card = future_to_card[future]
                    status, detail = future.result()
                    if status == "downloaded":
                        card["imageUrl"] = detail
                        stats["imagesDownloaded"] += 1
                    elif status == "skipped":
                        card["imageUrl"] = detail
                        stats["imagesSkipped"] += 1
                    else:
                        card.pop("imageUrl", None)
                        stats["imagesFailed"] += 1
                        print(
                            f"  [!] Не удалось скачать {card['id']} ({card['name']}): {detail}",
                            file=sys.stderr,
                        )

        if http_session is not None:
            http_session.close()
    else:
        for card in cards:
            cid = card["id"]
            if (cards_dir / f"{cid}.png").exists():
                card["imageUrl"] = f"/cards/{cid}.png"
                stats["imagesSkipped"] += 1

    output_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_out = output_path.with_suffix(".json.tmp")
    with tmp_out.open("w", encoding="utf-8") as fh:
        json.dump(cards, fh, ensure_ascii=False, indent=2)
    os.replace(tmp_out, output_path)

    return stats


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Конвертер и загрузчик базы карточек EA FC (75+ OVR) в формат DraftCard[] с картинками карточек.",
    )
    parser.add_argument(
        "-i",
        "--input",
        nargs="*",
        default=[],
        type=Path,
        help="Путь к одному или нескольким локальным JSON-файлам игроков (EA Ratings, FUT.GG, FUTBIN).",
    )
    parser.add_argument(
        "--fetch-ea",
        action="store_true",
        help="Загрузить актуальную базу игроков (75+ OVR) напрямую из официального EA Ratings API.",
    )
    parser.add_argument(
        "--ea-min-ovr",
        type=int,
        default=75,
        help="Минимальный рейтинг OVR при загрузке с EA Ratings API (по умолчанию: 75).",
    )
    parser.add_argument(
        "--ea-max-cards",
        type=int,
        default=2500,
        help="Максимум игроков при загрузке с EA Ratings API (по умолчанию: 2500).",
    )
    parser.add_argument(
        "--ea-gender",
        choices=("men", "women", "all"),
        default="men",
        help="Фильтр лиг при загрузке с EA API (по умолчанию: men).",
    )
    parser.add_argument(
        "-c",
        "--config",
        type=Path,
        default=DEFAULT_CONFIG_PATH,
        help=f"Путь к файлу конфигурации тиров (по умолчанию: {DEFAULT_CONFIG_PATH}).",
    )
    parser.add_argument(
        "-o",
        "--output",
        type=Path,
        default=DEFAULT_OUTPUT_PATH,
        help=f"Путь сохранения итоговой базы DraftCard[] (по умолчанию: {DEFAULT_OUTPUT_PATH}).",
    )
    parser.add_argument(
        "--cards-dir",
        type=Path,
        default=DEFAULT_CARDS_DIR,
        help=f"Папка локального кэша картинок (по умолчанию: {DEFAULT_CARDS_DIR}).",
    )
    parser.add_argument(
        "--format",
        choices=("auto", "ea", "futgg", "futbin", "draft"),
        default="auto",
        help="Формат входного JSON (по умолчанию: auto).",
    )
    parser.add_argument(
        "--tier-mode",
        choices=("coinPrice", "ovr"),
        default=None,
        help="Переопределить способ расчёта тиров из tier_config.json (coinPrice или ovr).",
    )
    parser.add_argument(
        "--skip-images",
        action="store_true",
        help="Не скачивать картинки из сети (только конвертация JSON и привязка уже скачанных PNG).",
    )
    parser.add_argument(
        "--keep-remote-urls",
        action="store_true",
        help="Оставлять прямые CDN-ссылки на картинки (shieldUrl) без массового скачивания на диск.",
    )
    parser.add_argument(
        "--force-images",
        action="store_true",
        help="Перезагрузить даже уже существующие файлы в public/cards/.",
    )
    parser.add_argument(
        "--limit",
        type=int,
        default=None,
        help="Ограничить количество обрабатываемых записей.",
    )
    parser.add_argument(
        "--workers",
        type=int,
        default=None,
        help="Количество параллельных потоков скачивания картинок.",
    )
    return parser


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = build_arg_parser()
    args = parser.parse_args(argv)

    if not args.fetch_ea and not args.input:
        print(
            "[ОШИБКА] Укажите --fetch-ea (загрузка 75+ OVR с EA Ratings API) или -i <файл.json>.",
            file=sys.stderr,
        )
        return 1

    for input_path in args.input:
        if not input_path.exists():
            print(f"[ОШИБКА] Входной файл не найден: {input_path}", file=sys.stderr)
            return 1

    if not args.config.exists():
        print(f"[ОШИБКА] Файл конфигурации не найден: {args.config}", file=sys.stderr)
        return 1

    print("=== EA FC 27 Fantasy Draft :: Синхронизация базы карточек ===")
    stats = sync_cards(
        input_paths=args.input,
        config_path=args.config,
        output_path=args.output,
        cards_dir=args.cards_dir,
        fetch_ea=args.fetch_ea,
        ea_min_ovr=args.ea_min_ovr,
        ea_max_cards=args.ea_max_cards,
        ea_gender=args.ea_gender,
        source_format=args.format,
        tier_mode=args.tier_mode,
        skip_images=args.skip_images,
        keep_remote_urls=args.keep_remote_urls,
        force_images=args.force_images,
        limit=args.limit,
        workers=args.workers,
    )

    print(f"Обработано входных записей : {stats['inputRecords']}")
    print(f"Сохранено DraftCard (75+)  : {stats['convertedCards']}")
    print("Распределение по тирам PTS :")
    for tier in TIER_COSTS:
        print(f"  {tier:>2} PTS : {stats['tiers'][str(tier)]}")
    print(
        f"Картинки                   : скачано {stats['imagesDownloaded']}, "
        f"из кэша {stats['imagesSkipped']}, CDN {stats['imagesRemoteLinked']}, "
        f"ошибок {stats['imagesFailed']}, без URL {stats['imagesNoSource']}"
    )
    print(f"Итоговая база              : {stats['outputPath']}")
    print(f"Локальный кэш картинок     : {stats['cardsDir']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
