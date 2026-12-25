#!/usr/bin/env python3
"""
Генератор иконок приложения EA FC 27 Fantasy Draft из assets/app-icon-source.png.

1. Если вокруг скруглённого квадрата есть сплошной белый фон или лишние поля —
   убирает белый фон снаружи значка (floodfill от углов) и очищает альфа-шум,
   обрезает лишние поля по фактическому контуру значка и размещает его по центру
   прозрачного холста с заполнением ~94% (без белых рамок на панели задач Windows).
2. Генерирует полный комплект ассетов:
   - build/icon.png (512x512 RGBA PNG)
   - build/icon.ico (Windows multi-size ICO: 16, 24, 32, 48, 64, 128, 256 px)
   - public/favicon.ico (Web multi-size ICO: 16, 24, 32, 48, 64 px)
   - public/favicon.png (192x192 RGBA PNG)
   - public/apple-touch-icon.png (180x180 RGBA PNG)
"""

from __future__ import annotations

import io
import struct
from collections import deque
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SOURCE_PATH = ROOT / "assets" / "app-icon-source.png"
BUILD_DIR = ROOT / "build"
PUBLIC_DIR = ROOT / "public"

MASTER_SIZE = 1024
FILL_RATIO = 0.94  # ~94% заполнения холста (в диапазоне 92–96%)
WIN_ICO_SIZES = [16, 24, 32, 48, 64, 128, 256]
WEB_ICO_SIZES = [16, 24, 32, 48, 64]


def strip_outer_white_background(img: Image.Image) -> Image.Image:
    """Если углы непрозрачны и почти белые, аккуратно вырезает внешний белый фон."""
    rgba = img.convert("RGBA")
    w, h = rgba.size
    px = rgba.load()
    corners = [px[0, 0], px[w - 1, 0], px[0, h - 1], px[w - 1, h - 1]]
    has_opaque_white_bg = all(
        a >= 245 and r >= 235 and g >= 235 and b >= 235 for (r, g, b, a) in corners
    )
    if not has_opaque_white_bg:
        return rgba

    visited = bytearray(w * h)
    q: deque[tuple[int, int]] = deque()
    for sx, sy in ((0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1)):
        visited[sy * w + sx] = 1
        q.append((sx, sy))

    while q:
        x, y = q.popleft()
        r, g, b, a = px[x, y]
        if a >= 10 and min(r, g, b) >= 225 and max(r, g, b) - min(r, g, b) <= 22:
            px[x, y] = (0, 0, 0, 0)
            for nx, ny in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)):
                if 0 <= nx < w and 0 <= ny < h and not visited[ny * w + nx]:
                    visited[ny * w + nx] = 1
                    q.append((nx, ny))
    return rgba


def build_master_icon(source_path: Path) -> Image.Image:
    img = strip_outer_white_background(Image.open(source_path))
    w, h = img.size

    # Убираем фоновый альфа-шум (a <= 8), сохраняя гладкое сглаживание края значка
    r_ch, g_ch, b_ch, a_ch = img.split()
    clean_a = a_ch.point(lambda p: 0 if p <= 8 else p)
    img = Image.merge("RGBA", (r_ch, g_ch, b_ch, clean_a))

    # Находим плотный bounding box основного значка (a >= 16)
    mask = clean_a.point(lambda p: 255 if p >= 16 else 0)
    bbox = mask.getbbox()
    if bbox is None:
        raise RuntimeError(f"Исходное изображение {source_path} полностью прозрачно.")

    # Добавляем 2 px мягкого запаса под сглаженные пиксели рамки
    left = max(0, bbox[0] - 2)
    top = max(0, bbox[1] - 2)
    right = min(w, bbox[2] + 2)
    bottom = min(h, bbox[3] + 2)
    cropped = img.crop((left, top, right, bottom))

    # Нормализуем обрезанный значок в квадрат без искажения пропорций
    cw, ch = cropped.size
    side = max(cw, ch)
    square = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    square.paste(cropped, ((side - cw) // 2, (side - ch) // 2), cropped)

    # Масштабируем так, чтобы значок занимал 94% холста с прозрачными полями и углами
    target_content = round(MASTER_SIZE * FILL_RATIO)
    resized = square.resize((target_content, target_content), Image.Resampling.LANCZOS)
    master = Image.new("RGBA", (MASTER_SIZE, MASTER_SIZE), (0, 0, 0, 0))
    offset = (MASTER_SIZE - target_content) // 2
    master.paste(resized, (offset, offset), resized)
    return master


def encode_ico_bmp_entry(img: Image.Image) -> bytes:
    """Кодирует RGBA-кадр как 32-битный DIB (BGRA bottom-up + AND-маска) для Windows ICO <= 48px."""
    rgba = img.convert("RGBA")
    w, h = rgba.size
    # BITMAPINFOHEADER (40 bytes): height = h * 2 (XOR + AND masks)
    header = struct.pack(
        "<IIIHHIIIIII",
        40,  # biSize
        w,  # biWidth
        h * 2,  # biHeight (XOR + AND)
        1,  # biPlanes
        32,  # biBitCount
        0,  # biCompression (BI_RGB)
        w * h * 4,  # biSizeImage
        0,
        0,
        0,
        0,
    )
    pixels = rgba.tobytes("raw", "BGRA")
    row_stride = w * 4
    xor_rows = bytearray()
    for y in range(h - 1, -1, -1):
        start = y * row_stride
        xor_rows.extend(pixels[start : start + row_stride])

    # 1-bit AND mask (row padded to 32-bit / 4-byte boundary), bottom-up
    and_row_bytes = ((w + 31) // 32) * 4
    and_rows = bytearray(and_row_bytes * h)
    alpha = rgba.getchannel("A").tobytes()
    for y in range(h):
        src_y = h - 1 - y
        row_offset = y * and_row_bytes
        for x in range(w):
            if alpha[src_y * w + x] == 0:
                and_rows[row_offset + (x >> 3)] |= 0x80 >> (x & 7)

    return header + bytes(xor_rows) + bytes(and_rows)


def encode_ico_png_entry(img: Image.Image) -> bytes:
    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    return buf.getvalue()


def save_multisize_ico(master: Image.Image, dest: Path, sizes: list[int]) -> None:
    """
    Сохраняет полноценный мультиразмерный Windows ICO:
    - 16..48 px кодируются в классический 32-bit RGBA DIB (макс. совместимость с Windows/rcedit/браузерами);
    - 64..256 px кодируются в PNG-inside-ICO (стандарт Windows Vista/10/11, компактный размер).
    """
    entries: list[tuple[int, bytes]] = []
    for size in sizes:
        frame = master.resize((size, size), Image.Resampling.LANCZOS)
        payload = encode_ico_bmp_entry(frame) if size <= 48 else encode_ico_png_entry(frame)
        entries.append((size, payload))

    header = struct.pack("<HHH", 0, 1, len(entries))
    directory = bytearray()
    offset = 6 + 16 * len(entries)
    blobs = bytearray()

    for size, payload in entries:
        dim_byte = 0 if size >= 256 else size
        directory.extend(
            struct.pack(
                "<BBBBHHII",
                dim_byte,  # width (0 == 256)
                dim_byte,  # height (0 == 256)
                0,  # color count
                0,  # reserved
                1,  # planes
                32,  # bit count
                len(payload),  # bytes in resource
                offset,  # image offset
            )
        )
        blobs.extend(payload)
        offset += len(payload)

    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(header + bytes(directory) + bytes(blobs))


def inspect_ico(path: Path) -> list[tuple[int, int, str, int]]:
    raw = path.read_bytes()
    reserved, ico_type, count = struct.unpack_from("<HHH", raw, 0)
    assert reserved == 0 and ico_type == 1, f"Invalid ICO header in {path}"
    frames = []
    for i in range(count):
        w, h, _, _, _, bpp, size, off = struct.unpack_from("<BBBBHHII", raw, 6 + i * 16)
        w = 256 if w == 0 else w
        h = 256 if h == 0 else h
        sig = "PNG" if raw[off : off + 4] == b"\x89PNG" else "BMP"
        frames.append((w, h, sig, size))
    return frames


def main() -> None:
    if not SOURCE_PATH.exists():
        raise FileNotFoundError(f"Не найден исходный файл иконки: {SOURCE_PATH}")

    master = build_master_icon(SOURCE_PATH)

    BUILD_DIR.mkdir(parents=True, exist_ok=True)
    PUBLIC_DIR.mkdir(parents=True, exist_ok=True)

    icon_512 = BUILD_DIR / "icon.png"
    master.resize((512, 512), Image.Resampling.LANCZOS).save(icon_512, format="PNG", optimize=True)

    icon_ico = BUILD_DIR / "icon.ico"
    save_multisize_ico(master, icon_ico, WIN_ICO_SIZES)

    favicon_ico = PUBLIC_DIR / "favicon.ico"
    save_multisize_ico(master, favicon_ico, WEB_ICO_SIZES)

    favicon_png = PUBLIC_DIR / "favicon.png"
    master.resize((192, 192), Image.Resampling.LANCZOS).save(favicon_png, format="PNG", optimize=True)

    apple_touch = PUBLIC_DIR / "apple-touch-icon.png"
    master.resize((180, 180), Image.Resampling.LANCZOS).save(apple_touch, format="PNG", optimize=True)

    # Проверка альфа-канала и заполнения на 512x512
    check = Image.open(icon_512).convert("RGBA")
    corners = [
        check.getpixel((0, 0))[3],
        check.getpixel((511, 0))[3],
        check.getpixel((0, 511))[3],
        check.getpixel((511, 511))[3],
    ]
    bbox = check.getchannel("A").point(lambda p: 255 if p >= 16 else 0).getbbox()
    fill_pct = ((bbox[2] - bbox[0]) / 512.0 * 100.0) if bbox else 0.0

    print(f"[icons] build/icon.png: 512x512, {icon_512.stat().st_size} B, corner alpha={corners}, fill={fill_pct:.1f}%")
    print(f"[icons] build/icon.ico: {icon_ico.stat().st_size} B, frames={inspect_ico(icon_ico)}")
    print(f"[icons] public/favicon.ico: {favicon_ico.stat().st_size} B, frames={inspect_ico(favicon_ico)}")
    print(f"[icons] public/favicon.png: 192x192, {favicon_png.stat().st_size} B")
    print(f"[icons] public/apple-touch-icon.png: 180x180, {apple_touch.stat().st_size} B")


if __name__ == "__main__":
    main()
