import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { migrateEaCardPortrait, resolveEaFc27PortraitUrl } from '../shared/tierEngine';
import { getSpecialDynamicImageUrl } from '../shared/specialCardDetails';
import type { DraftCard } from '../shared/types';

export interface CachedCardImage {
  buffer: Buffer;
  contentType: string;
  filePath: string;
  fromCache: boolean;
  kind?: 'dynamic';
}

const MIME_BY_EXT: Record<string, string> = {
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.avif': 'image/avif',
};

const EXT_BY_MIME: Record<string, string> = {
  'image/webp': '.webp',
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/avif': '.avif',
};

const CACHE_EXTENSIONS = Object.keys(MIME_BY_EXT);
const DYNAMIC_MISS_TTL_MS = 60 * 60 * 1000;

function isDynamicImage(buffer: Buffer, ext: string): boolean {
  if (buffer.length < 48) return false;
  if (ext === '.png') {
    return buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) &&
      buffer.toString('ascii', 12, 16) === 'IHDR' &&
      buffer.readUInt32BE(16) > 0 && buffer.readUInt32BE(20) > 0 &&
      buffer.toString('ascii', buffer.length - 8, buffer.length - 4) === 'IEND';
  }
  if (ext === '.webp') {
    return buffer.toString('ascii', 0, 4) === 'RIFF' &&
      buffer.toString('ascii', 8, 12) === 'WEBP' && buffer.readUInt32LE(4) + 8 === buffer.length;
  }
  if (ext === '.jpg' || ext === '.jpeg') {
    return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff &&
      buffer[buffer.length - 2] === 0xff && buffer[buffer.length - 1] === 0xd9;
  }
  return ext === '.avif' && buffer.toString('ascii', 4, 8) === 'ftyp' &&
    /^(avif|avis)$/.test(buffer.toString('ascii', 8, 12));
}

const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/** Очищает идентификатор карты для безопасного имени файла в cards_cache/ */
export function sanitizeCardCacheKey(eaId: string): string {
  return eaId.trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 96);
}

/** Извлекает числовой EA ID игрока из простого ID ("231747") или ID промо-патча ("231747_TOTW_94") */
function extractNumericPortraitId(rawId: string): string | null {
  const exact = rawId.trim().match(/^(\d{2,10})$/);
  if (exact) return exact[1]!;
  const prefix = rawId.trim().match(/^(\d{2,10})[_-]/);
  if (prefix) return prefix[1]!;
  return null;
}

export class CardImageCache {
  private readonly portraitDir: string;
  private readonly dynamicDir: string;
  private readonly iconsDir: string;
  private generation = 0;
  private readonly sourceUrlById = new Map<string, string>();
  private readonly dynamicUrlById = new Map<string, string>();
  private readonly specialDirByUrl = new Map<string, string>();
  private readonly inFlight = new Map<string, Promise<CachedCardImage | null>>();
  private readonly negativeCache = new Map<string, number>();
  private readonly negativeTtlMs = 15 * 60 * 1000;

  constructor(private readonly cacheDir: string) {
    this.portraitDir = path.join(cacheDir, 'v27');
    this.dynamicDir = path.join(this.portraitDir, 'dynamic');
    this.iconsDir = path.join(this.portraitDir, 'icons');
    this.removeLegacyPortraits();
  }

  private removeLegacyPortraits(): void {
    if (!fs.existsSync(this.cacheDir)) return;
    for (const entry of fs.readdirSync(this.cacheDir, { withFileTypes: true })) {
      if (entry.isFile() && /^(?:(?:ea27_|p27_|p)?\d{2,10})(?:[_-][\w-]+)?\.(?:png|webp|jpe?g|avif)$/i.test(entry.name)) {
        fs.rmSync(path.join(this.cacheDir, entry.name), { force: true });
      }
    }
  }

  public clear(): void {
    this.generation++;
    this.inFlight.clear();
    this.negativeCache.clear();
    this.removeLegacyPortraits();
    for (const dir of [this.portraitDir, this.dynamicDir, this.iconsDir]) {
      if (!fs.existsSync(dir)) continue;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isFile() && /^[a-f0-9]{64}\.(?:png|webp|jpe?g|avif|missing)$/i.test(entry.name)) {
          fs.rmSync(path.join(dir, entry.name), { force: true });
        }
      }
    }
  }

  public getCacheDir(): string {
    return this.cacheDir;
  }

  public resetSpecialMisses(): void {
    for (const key of this.negativeCache.keys()) {
      if (key.startsWith('dynamic:')) this.negativeCache.delete(key);
    }
    for (const dir of [this.dynamicDir, this.iconsDir]) {
      if (!fs.existsSync(dir)) continue;
      for (const name of fs.readdirSync(dir)) {
        if (/^[a-f0-9]{64}\.missing$/i.test(name)) fs.rmSync(path.join(dir, name), { force: true });
      }
    }
  }

  private specialDir(url: string): string {
    return this.specialDirByUrl.get(url) ?? this.dynamicDir;
  }

  /** Регистрирует проверенные удалённые URL портретов/рендеров из текущей базы карточек */
  public registerCards(cards: readonly DraftCard[]): void {
    for (const original of cards) {
      if (!original?.id) continue;
      const card = migrateEaCardPortrait(original);
      const dynamicUrl = getSpecialDynamicImageUrl(card);
      if (dynamicUrl) {
        this.dynamicUrlById.set(card.id, dynamicUrl);
        this.specialDirByUrl.set(dynamicUrl, card.cardType === 'ICON' || card.cardType === 'HERO' ? this.iconsDir : this.dynamicDir);
      }
      else this.dynamicUrlById.delete(card.id);
      const candidate = card.sourceImageUrl || (card.imageUrl && /^https?:\/\//i.test(card.imageUrl) ? card.imageUrl : undefined);
      if (!candidate || !/^https?:\/\//i.test(candidate)) continue;
      // Никогда не регистрируем устаревшие player-shields как портрет
      if (candidate.includes('/player-shields/')) continue;

      const sourceUrl = card.imageKind === 'FULL_CARD'
        ? candidate
        : resolveEaFc27PortraitUrl(candidate);
      this.sourceUrlById.set(card.id, sourceUrl);
      if (card.basePlayerId && card.imageKind !== 'FULL_CARD' && !card.marketPlatform) {
        this.sourceUrlById.set(card.basePlayerId, sourceUrl);
      }
      this.negativeCache.delete(sourceUrl);
    }
  }

  private getSourceUrl(eaId: string): string | undefined {
    const numericId = extractNumericPortraitId(eaId);
    const url = this.sourceUrlById.get(eaId) ??
      (numericId ? this.sourceUrlById.get(numericId) : undefined);
    return url ? resolveEaFc27PortraitUrl(url) : undefined;
  }

  private getStoreKey(sourceUrl: string): string {
    return createHash('sha256').update(sourceUrl).digest('hex');
  }

  public findCachedFile(eaId: string): { filePath: string; contentType: string } | null {
    const dynamicUrl = this.getDynamicUrl(eaId);
    const dynamic = dynamicUrl && this.findImage(dynamicUrl, true);
    if (dynamic) return dynamic;
    const sourceUrl = this.getSourceUrl(eaId);
    return sourceUrl ? this.findImage(sourceUrl, false) : null;
  }

  private getDynamicUrl(id: string): string | undefined {
    const numericId = extractNumericPortraitId(id);
    return this.dynamicUrlById.get(id) ?? (numericId ? this.dynamicUrlById.get(numericId) : undefined);
  }

  private findImage(sourceUrl: string, dynamic: boolean): { filePath: string; contentType: string } | null {
    const storeKey = this.getStoreKey(sourceUrl);
    for (const ext of CACHE_EXTENSIONS) {
      const filePath = path.join(dynamic ? this.specialDir(sourceUrl) : this.portraitDir, `${storeKey}${ext}`);
      const stat = fs.statSync(filePath, { throwIfNoEntry: false });
      if (stat?.isFile() && stat.size >= (dynamic ? 48 : 256)) {
        return { filePath, contentType: MIME_BY_EXT[ext]! };
      }
    }
    return null;
  }

  /** Возвращает картинку с диска или лениво скачивает её при первом обращении */
  public async getOrFetch(eaId: string): Promise<CachedCardImage | null> {
    const cleanId = eaId.trim();
    const generation = this.generation;
    const dynamicUrl = this.getDynamicUrl(cleanId);
    if (dynamicUrl) {
      const image = await this.getOrFetchUrl(dynamicUrl, true);
      if (image || generation !== this.generation) return image;
    }

    const sourceUrl = this.getSourceUrl(cleanId);
    return sourceUrl ? this.getOrFetchUrl(sourceUrl, false) : null;
  }

  private async getOrFetchUrl(sourceUrl: string, dynamic: boolean): Promise<CachedCardImage | null> {
    const existing = this.findImage(sourceUrl, dynamic);
    if (existing) {
      try {
        const buffer = fs.readFileSync(existing.filePath);
        return {
          buffer,
          contentType: existing.contentType,
          filePath: existing.filePath,
          fromCache: true,
          kind: dynamic ? 'dynamic' : undefined,
        };
      } catch {
        // Если файл повреждён — пробуем скачать заново
      }
    }

    const cacheKey = dynamic ? `dynamic:${sourceUrl}` : sourceUrl;
    const negUntil = this.negativeCache.get(cacheKey);
    if (negUntil && Date.now() < negUntil) {
      return null;
    }

    const missingPath = dynamic ? path.join(this.specialDir(sourceUrl), `${this.getStoreKey(sourceUrl)}.missing`) : undefined;
    if (missingPath) {
      const marker = fs.statSync(missingPath, { throwIfNoEntry: false });
      if (marker && Date.now() - marker.mtimeMs < DYNAMIC_MISS_TTL_MS) return null;
    }

    const pending = this.inFlight.get(cacheKey);
    if (pending) {
      return pending;
    }

    const generation = this.generation;
    const promise = this.fetchAndStore(sourceUrl, generation, cacheKey, missingPath).finally(() => {
      if (this.generation === generation) this.inFlight.delete(cacheKey);
    });
    this.inFlight.set(cacheKey, promise);
    return promise;
  }

  private async fetchAndStore(
    sourceUrl: string, generation: number, cacheKey: string, missingPath?: string,
  ): Promise<CachedCardImage | null> {
    const dynamic = missingPath !== undefined;
    let confirmedMissing = false;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch(sourceUrl, {
        signal: controller.signal,
        redirect: dynamic ? 'error' : 'follow',
        headers: {
          'User-Agent': BROWSER_USER_AGENT,
          Accept: 'image/png,image/webp,image/*;q=0.8',
        },
      });
      const contentType = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
      const ext = contentType && EXT_BY_MIME[contentType];
      if (response.ok && ext) {
        const buffer = Buffer.from(await response.arrayBuffer());
        if (generation !== this.generation) return null;
        if (dynamic ? isDynamicImage(buffer, ext) : buffer.length >= 256) {
          const dir = dynamic ? this.specialDir(sourceUrl) : this.portraitDir;
          const filePath = path.join(dir, `${this.getStoreKey(sourceUrl)}${ext}`);
          fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(filePath, buffer);
          if (missingPath) fs.rmSync(missingPath, { force: true });
          return {
            buffer, contentType: MIME_BY_EXT[ext]!, filePath, fromCache: false,
            kind: dynamic ? 'dynamic' : undefined,
          };
        }
        confirmedMissing = true;
      } else {
        confirmedMissing = response.status === 403 || response.status === 404 || response.ok;
      }
      if (missingPath && confirmedMissing && generation === this.generation) {
        fs.mkdirSync(path.dirname(missingPath), { recursive: true });
        fs.writeFileSync(missingPath, '');
      }
    } catch {
      // При недоступности CDN клиент покажет карточку без портрета.
    } finally {
      clearTimeout(timer);
    }
    if (generation === this.generation) {
      this.negativeCache.set(cacheKey, Date.now() + this.negativeTtlMs);
    }
    return null;
  }
}
