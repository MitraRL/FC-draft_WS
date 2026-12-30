import { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { Ban, Check, Coins, Lock, Sparkles } from 'lucide-react';
import { buildRelayImageProxyUrl, resolveWebImageProxyBase } from '@shared/imageProxy';
import { getLeagueBadgeKey, getPublicLeagueBadgeUrl, migrateLeagueBadge } from '@shared/leagueBadges';
import { getSpecialDynamicImageUrl, supportsSpecialCardDetails } from '@shared/specialCardDetails';
import {
  buildEaOfficialAvatarUrl,
  buildEaPortraitUrl,
  buildFutDbAssetProxyUrl,
  buildFutwizClubBadgeUrl,
  buildFutwizFaceUrl,
  buildFutwizLeagueLogoUrl,
  buildFutwizNationFlagUrl,
  buildLazyCardImageUrl,
  estimateFaceStats,
  migrateEaCardPortrait,
  resolveCardShellId,
  resolveKnownClubId,
  resolveKnownNationId,
} from '@shared/tierEngine';
import type {
  CardFaceStats,
  CardShellId,
  CardType,
  ChemLinkType,
  DraftCard,
  PlayerSide,
  Position,
} from '@shared/types';
import './FutCard.css';

export type FutCardSize = 'board' | 'pitch' | 'mini' | 'modal' | 'preview';

let portraitCacheRevision = 0;
const portraitCacheListeners = new Set<() => void>();

function subscribeToPortraitCache(listener: () => void): () => void {
  portraitCacheListeners.add(listener);
  return () => { portraitCacheListeners.delete(listener); };
}

function getPortraitCacheRevision(): number {
  return portraitCacheRevision;
}

export function refreshCardPortraits(): void {
  portraitCacheRevision++;
  portraitCacheListeners.forEach((listener) => listener());
}

export type FutCardVisualState =
  | 'available'
  | 'waiting'
  | 'picked-red'
  | 'picked-blue'
  | 'banned'
  | 'locked';

/** Чёткие русские названия для 5 типов карт (отдельно от rarityName / названия кампании) */
export const CARD_TYPE_LABELS_RU: Record<CardType, string> = {
  STANDARD: 'Золото',
  TOTW: 'TOTW',
  PROMO: 'Промо',
  ICON: 'Кумир (ICON)',
  HERO: 'Герой (HERO)',
};

interface ShellVisualConfig {
  /** Светлая (золотая/мраморная) или тёмная палитра — определяет тёмные или светлые чернила прямо на щите */
  isLightSurface: boolean;
  ovrText: string;
  posText: string;
  nameText: string;
  statValText: string;
  statLblText: string;
  emblemPrimary: string;
  emblemSecondary: string;
  svgTopColor: string;
  svgMidColor: string;
  svgBotColor: string;
  svgStrokeColor: string;
  accentHoverGlow: string;
}

/**
 * Палитры щитов. Геометрия всех вариантов задана в FutCard.css.
 */
const SHELL_CONFIGS: Record<CardShellId, ShellVisualConfig> = {
  gold_rare: {
    isLightSurface: true,
    ovrText: 'text-[#291d05] fc-card__text-dark',
    posText: 'text-[#3d2b08]',
    nameText: 'text-[#261a05] fc-card__text-dark',
    statValText: 'text-[#261a05]',
    statLblText: 'text-[#4d370d]',
    emblemPrimary: '#3b2b0a',
    emblemSecondary: '#b0892a',
    svgTopColor: '#f5d77f',
    svgMidColor: '#d1a337',
    svgBotColor: '#bc8d28',
    svgStrokeColor: '#fff2b8',
    accentHoverGlow: 'rgba(250,204,21,0.52)',
  },
  gold_common: {
    isLightSurface: true,
    ovrText: 'text-[#2b1f07] fc-card__text-dark',
    posText: 'text-[#3f2e0a]',
    nameText: 'text-[#261b06] fc-card__text-dark',
    statValText: 'text-[#261b06]',
    statLblText: 'text-[#503a10]',
    emblemPrimary: '#3b2b0a',
    emblemSecondary: '#a8832c',
    svgTopColor: '#e8cd82',
    svgMidColor: '#c9a145',
    svgBotColor: '#b38c34',
    svgStrokeColor: '#f8e5a7',
    accentHoverGlow: 'rgba(234,179,8,0.46)',
  },
  icon: {
    isLightSurface: true,
    ovrText: 'text-[#3b2d14] fc-card__text-dark',
    posText: 'text-[#54401d]',
    nameText: 'text-[#31240f] fc-card__text-dark',
    statValText: 'text-[#2f230e]',
    statLblText: 'text-[#624d26]',
    emblemPrimary: '#4d3a18',
    emblemSecondary: '#c7a454',
    svgTopColor: '#fbf7eb',
    svgMidColor: '#efe6cf',
    svgBotColor: '#e2d2aa',
    svgStrokeColor: '#d9be7b',
    accentHoverGlow: 'rgba(245,223,166,0.62)',
  },
  winter_wildcards_icon: {
    isLightSurface: true,
    ovrText: 'text-[#1c2b3a] fc-card__text-dark',
    posText: 'text-[#2b4257]',
    nameText: 'text-[#182634] fc-card__text-dark',
    statValText: 'text-[#182634]',
    statLblText: 'text-[#3a556e]',
    emblemPrimary: '#1f3b54',
    emblemSecondary: '#5bb4e5',
    svgTopColor: '#f4f9fc',
    svgMidColor: '#dcecf5',
    svgBotColor: '#c3dfee',
    svgStrokeColor: '#7dd3fc',
    accentHoverGlow: 'rgba(125,211,252,0.62)',
  },
  barclaysmen_icon: {
    isLightSurface: true,
    ovrText: 'text-[#1c2540] fc-card__text-dark',
    posText: 'text-[#2d3b66]',
    nameText: 'text-[#18213a] fc-card__text-dark',
    statValText: 'text-[#18213a]',
    statLblText: 'text-[#3c4d7a]',
    emblemPrimary: '#1e2f5c',
    emblemSecondary: '#60a5fa',
    svgTopColor: '#f5f7ff',
    svgMidColor: '#e2e8fa',
    svgBotColor: '#cbd5f5',
    svgStrokeColor: '#93c5fd',
    accentHoverGlow: 'rgba(147,197,253,0.6)',
  },
  totw: {
    isLightSurface: false,
    ovrText: 'text-[#fde047] fc-card__text-light',
    posText: 'text-[#fef08a] fc-card__text-light',
    nameText: 'text-[#fffbeb] fc-card__text-light',
    statValText: 'text-[#fde047] fc-card__text-light',
    statLblText: 'text-[#e2cf9a]',
    emblemPrimary: '#fde047',
    emblemSecondary: '#b45309',
    svgTopColor: '#262117',
    svgMidColor: '#12100d',
    svgBotColor: '#060607',
    svgStrokeColor: '#f59e0b',
    accentHoverGlow: 'rgba(251,191,36,0.55)',
  },
  hero: {
    isLightSurface: false,
    ovrText: 'text-white fc-card__text-light',
    posText: 'text-fuchsia-200 fc-card__text-light',
    nameText: 'text-white fc-card__text-light',
    statValText: 'text-white fc-card__text-light',
    statLblText: 'text-fuchsia-200/90',
    emblemPrimary: '#f5d0fe',
    emblemSecondary: '#c026d3',
    svgTopColor: '#6d28d9',
    svgMidColor: '#2e1065',
    svgBotColor: '#1a0a2e',
    svgStrokeColor: '#e879f9',
    accentHoverGlow: 'rgba(217,70,239,0.58)',
  },
  winter_wildcards: {
    isLightSurface: false,
    ovrText: 'text-[#e0f2fe] fc-card__text-light',
    posText: 'text-cyan-200 fc-card__text-light',
    nameText: 'text-white fc-card__text-light',
    statValText: 'text-cyan-100 fc-card__text-light',
    statLblText: 'text-sky-200/90',
    emblemPrimary: '#bae6fd',
    emblemSecondary: '#0284c7',
    svgTopColor: '#0284c7',
    svgMidColor: '#0f2f4a',
    svgBotColor: '#071422',
    svgStrokeColor: '#7dd3fc',
    accentHoverGlow: 'rgba(56,189,248,0.58)',
  },
  winter_wildcards_hero: {
    isLightSurface: false,
    ovrText: 'text-cyan-100 fc-card__text-light',
    posText: 'text-fuchsia-200 fc-card__text-light',
    nameText: 'text-white fc-card__text-light',
    statValText: 'text-cyan-100 fc-card__text-light',
    statLblText: 'text-fuchsia-200/90',
    emblemPrimary: '#a5f3fc',
    emblemSecondary: '#a855f7',
    svgTopColor: '#3b82f6',
    svgMidColor: '#4c1d95',
    svgBotColor: '#0c152e',
    svgStrokeColor: '#67e8f9',
    accentHoverGlow: 'rgba(103,232,249,0.58)',
  },
  thunderstruck: {
    isLightSurface: false,
    ovrText: 'text-[#fef08a] fc-card__text-light',
    posText: 'text-amber-200 fc-card__text-light',
    nameText: 'text-white fc-card__text-light',
    statValText: 'text-[#fde68a] fc-card__text-light',
    statLblText: 'text-slate-200/90',
    emblemPrimary: '#fde68a',
    emblemSecondary: '#dc2626',
    svgTopColor: '#7f1d1d',
    svgMidColor: '#1e1b24',
    svgBotColor: '#090b10',
    svgStrokeColor: '#fbbf24',
    accentHoverGlow: 'rgba(251,191,36,0.58)',
  },
  thunderstruck_icon: {
    isLightSurface: true,
    ovrText: 'text-[#302318] fc-card__text-dark',
    posText: 'text-[#302318]',
    nameText: 'text-[#302318]',
    statValText: 'text-[#302318]',
    statLblText: 'text-[#493b29]',
    emblemPrimary: '#fef3c7',
    emblemSecondary: '#d97706',
    svgTopColor: '#78350f',
    svgMidColor: '#292014',
    svgBotColor: '#0f0c07',
    svgStrokeColor: '#fde68a',
    accentHoverGlow: 'rgba(253,230,138,0.6)',
  },
  barclaysmen: {
    isLightSurface: false,
    ovrText: 'text-white fc-card__text-light',
    posText: 'text-emerald-200 fc-card__text-light',
    nameText: 'text-white fc-card__text-light',
    statValText: 'text-emerald-200 fc-card__text-light',
    statLblText: 'text-sky-100/90',
    emblemPrimary: '#a7f3d0',
    emblemSecondary: '#2563eb',
    svgTopColor: '#1d4ed8',
    svgMidColor: '#1e1b4b',
    svgBotColor: '#091224',
    svgStrokeColor: '#34d399',
    accentHoverGlow: 'rgba(52,211,153,0.58)',
  },
  ultimate_scream: {
    isLightSurface: false,
    ovrText: 'text-orange-200 fc-card__text-light',
    posText: 'text-rose-200 fc-card__text-light',
    nameText: 'text-white fc-card__text-light',
    statValText: 'text-orange-200 fc-card__text-light',
    statLblText: 'text-rose-200/90',
    emblemPrimary: '#fed7aa',
    emblemSecondary: '#ea580c',
    svgTopColor: '#9a3412',
    svgMidColor: '#4c0519',
    svgBotColor: '#120408',
    svgStrokeColor: '#fb923c',
    accentHoverGlow: 'rgba(251,146,60,0.58)',
  },
  promo_live: {
    isLightSurface: false,
    ovrText: 'text-cyan-100 fc-card__text-light',
    posText: 'text-sky-200 fc-card__text-light',
    nameText: 'text-white fc-card__text-light',
    statValText: 'text-cyan-100 fc-card__text-light',
    statLblText: 'text-sky-200/90',
    emblemPrimary: '#bae6fd',
    emblemSecondary: '#0284c7',
    svgTopColor: '#0ea5e9',
    svgMidColor: '#312e81',
    svgBotColor: '#090f26',
    svgStrokeColor: '#38bdf8',
    accentHoverGlow: 'rgba(56,189,248,0.58)',
  },
};

const SURNAME_PARTICLES = new Set([
  'van',
  'von',
  'de',
  'del',
  'della',
  'der',
  'den',
  'da',
  'do',
  'dos',
  'das',
  'di',
  'la',
  'le',
  'lo',
  'el',
  'al',
  'mac',
  'mc',
  'st',
  'st.',
  'san',
  'santa',
  'ben',
  'bin',
  'o',
]);

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) {
    return parts[0]!.slice(0, 2).toUpperCase();
  }
  return `${parts[0]![0] ?? ''}${parts[parts.length - 1]![0] ?? ''}`.toUpperCase();
}

/**
 * Аккуратное сокращение имени для полосы карточки EA FC:
 * сохраняет составные фамилии (`Micky van de Ven` -> `van de Ven`,
 * `Edwin van der Sar` -> `van der Sar`, `Alexis Mac Allister` -> `Mac Allister`, `Kim Min Jae` -> `Min Jae`).
 */
export function getShortPlayerName(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length <= 1) return name.trim();

  let startIdx = parts.length - 1;
  while (startIdx > 0) {
    const prevWord = parts[startIdx - 1]!.toLowerCase();
    const curWord = parts[startIdx]!;
    if (SURNAME_PARTICLES.has(prevWord) || (curWord.length <= 3 && startIdx === parts.length - 1)) {
      startIdx -= 1;
    } else {
      break;
    }
  }

  if (startIdx === 0 && parts.length > 2) {
    return parts.slice(1).join(' ');
  }
  return parts.slice(startIdx).join(' ');
}

const POSITION_LABELS_RU: Record<Position, string> = {
  GK: 'ВРТ', CB: 'ЦЗ', LB: 'ЛЗ', RB: 'ПЗ', CDM: 'ЦОП', CM: 'ЦП',
  CAM: 'ЦАП', LM: 'ЛП', RM: 'ПП', LW: 'ЛВ', RW: 'ПВ', ST: 'ФРВ',
};

export function getPositionLabel(position: Position): string {
  return POSITION_LABELS_RU[position];
}

export function getCardStats(card: DraftCard) {
  const primary = card.positions[0] ?? 'ST';
  const stats: CardFaceStats | undefined = (card.statsEstimated ? undefined : card.stats) ??
    (card.cardType === 'STANDARD' ? estimateFaceStats(card.ovr, primary) : undefined);
  const labels = primary === 'GK'
    ? ['НЫР', 'ИГР', 'ВЫБ', 'РЕФ', 'СКР', 'ПОЗ']
    : ['СКР', 'УД', 'ПРД', 'ДРБ', 'ЗАЩ', 'ФИЗ'];
  const values = [stats?.pac, stats?.sho, stats?.pas, stats?.dri, stats?.def, stats?.phy];
  return values.map((value, index) => ({ label: labels[index]!, value: value ?? '—' }));
}

export function getCardPlayStylesPlus(card: DraftCard): string[] {
  const { playStylePlus } = card as DraftCard & { playStylePlus?: string | string[] };
  const names = Array.isArray(playStylePlus) ? playStylePlus : [playStylePlus];
  return names.filter((name): name is string => typeof name === 'string' && name.trim().length > 0);
}

const priceFormatter = new Intl.NumberFormat('ru-RU');
const compactPriceFormatter = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });

function isHttpsAssetUrl(url: string | undefined): url is string {
  return Boolean(url && /^https:\/\//i.test(url));
}

function isNumericAssetId(val: string | number | undefined): string | undefined {
  if (val === undefined || val === null) return undefined;
  const s = String(val).trim();
  return /^\d{1,12}$/.test(s) && Number(s) > 0 ? s : undefined;
}

/** Строит путь к локальному ассету public/ с учётом Vite BASE_URL (работает и на GitHub Pages /FC-draft_WS/) */
function resolvePublicAssetUrl(relativePath: string): string {
  const clean = relativePath.replace(/^\/+/, '');
  const base = (import.meta as ImportMeta & { env?: { BASE_URL?: string } }).env?.BASE_URL || './';
  if (base !== '/' && base !== './' && base !== '.') {
    return `${base.replace(/\/?$/, '/')}${clean}`;
  }
  return `./${clean}`;
}

function resolveMaskUrl(assetPath: string): string {
  if (typeof document !== 'undefined' && document.baseURI) {
    try {
      return `url("${new URL(assetPath, document.baseURI).href}")`;
    } catch {
      // Fallback к относительному пути
    }
  }
  return `url("${assetPath}")`;
}

/**
 * Разрешает URL портрета или ассета EA FC 27 / FUT-DB для Electron, браузера друга (GitHub Pages) и Vite dev.
 */
export function resolveCardImageUrl(
  imageUrl?: string,
  sourceImageUrl?: string,
): string | undefined {
  if (!imageUrl) {
    return sourceImageUrl;
  }

  const isElectron = typeof window !== 'undefined' && Boolean(window.electronBridge);
  const searchParams =
    typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
  const isStaticWebClient =
    typeof window !== 'undefined' &&
    !isElectron &&
    (window.location.port === '5173' ||
      window.location.hostname.endsWith('.github.io') ||
      Boolean(searchParams?.has('room')) ||
      Boolean(searchParams?.has('watch')));

  const futDbMatch = imageUrl.match(/^\/api\/futdb\/(player|club|nation|league)-image\/(.+)$/);
  if (futDbMatch) {
    const kind = futDbMatch[1] as 'player' | 'club' | 'nation' | 'league';
    const encodedId = futDbMatch[2]!;
    if (isElectron) {
      return `fc-card://futdb-${kind}/${encodedId}`;
    }
    if (isStaticWebClient) {
      if (isHttpsAssetUrl(sourceImageUrl)) return sourceImageUrl;
      const id = decodeURIComponent(encodedId);
      if (kind === 'club') return buildFutwizClubBadgeUrl(id);
      if (kind === 'nation') return buildFutwizNationFlagUrl(id);
      if (kind === 'league') return buildFutwizLeagueLogoUrl(id);
      return undefined;
    }
    return imageUrl;
  }

  if (imageUrl.startsWith('/api/card-image/')) {
    const encodedId = imageUrl.slice('/api/card-image/'.length);
    if (isElectron) {
      return `fc-card://image/${encodedId}`;
    }
    if (isStaticWebClient && isHttpsAssetUrl(sourceImageUrl)) {
      return sourceImageUrl;
    }
    return imageUrl;
  }

  if (
    typeof window !== 'undefined' &&
    window.location.protocol === 'file:' &&
    imageUrl.startsWith('/cards/')
  ) {
    return resolvePublicAssetUrl(imageUrl.slice(1));
  }

  if (!isElectron && imageUrl.startsWith('/cards/')) {
    return resolvePublicAssetUrl(imageUrl.slice(1));
  }

  return imageUrl;
}

/** Разрешает URL (и резервные HTTPS-фоллбэки) флага нации, эмблемы клуба и логотипа лиги */
export function resolveCardEmblemUrls(card: DraftCard): {
  nationUrl?: string;
  nationFallbackUrl?: string;
  clubUrl?: string;
  clubFallbackUrl?: string;
  leagueUrl?: string;
  leagueFallbackUrl?: string;
} {
  const isElectron = typeof window !== 'undefined' && Boolean(window.electronBridge);

  const nationNumeric =
    isNumericAssetId(card.futdbNationId) ??
    isNumericAssetId(card.nationId) ??
    (() => {
      const known = resolveKnownNationId(card.nationName);
      return known ? String(known) : undefined;
    })();
  const nationFallbackUrl = nationNumeric ? buildFutwizNationFlagUrl(nationNumeric) : undefined;
  const rawNation =
    card.nationImageUrl ??
    (nationNumeric ? buildFutDbAssetProxyUrl('nation', nationNumeric) : undefined);

  // Для ICON и HERO вместо клубной эмблемы рендерится фирменный SVG-герб FC 27
  const isIconOrHero = card.cardType === 'ICON' || card.cardType === 'HERO';
  const clubNumeric = isIconOrHero
    ? undefined
    : (isNumericAssetId(card.futdbClubId) ??
      isNumericAssetId(card.clubId) ??
      (() => {
        const known = resolveKnownClubId(card.clubName);
        return known ? String(known) : undefined;
      })());
  const clubFallbackUrl = clubNumeric ? buildFutwizClubBadgeUrl(clubNumeric) : undefined;
  const rawClub = isIconOrHero
    ? undefined
    : (card.clubImageUrl ??
      (clubNumeric ? buildFutDbAssetProxyUrl('club', clubNumeric) : undefined));

  // В веб-клиенте (GitHub Pages) не перезаписываем уже готовый https:// leagueImageUrl прокси-путём /api/futdb/...
  const badgeCard = !isElectron && isHttpsAssetUrl(card.leagueImageUrl) ? card : migrateLeagueBadge(card);
  const leagueKey = getLeagueBadgeKey(badgeCard);
  const leagueFallbackUrl = leagueKey ? getPublicLeagueBadgeUrl(leagueKey) : undefined;

  const nationUrl = resolveCardImageUrl(rawNation, card.nationSourceImageUrl ?? nationFallbackUrl);
  const clubUrl = rawClub
    ? resolveCardImageUrl(rawClub, card.clubSourceImageUrl ?? clubFallbackUrl)
    : undefined;
  const leagueUrl = resolveCardImageUrl(
    badgeCard.leagueImageUrl,
    badgeCard.leagueSourceImageUrl ?? leagueFallbackUrl,
  );

  return {
    nationUrl: nationUrl ?? nationFallbackUrl,
    nationFallbackUrl: nationFallbackUrl && nationFallbackUrl !== nationUrl ? nationFallbackUrl : undefined,
    clubUrl: clubUrl ?? clubFallbackUrl,
    clubFallbackUrl: clubFallbackUrl && clubFallbackUrl !== clubUrl ? clubFallbackUrl : undefined,
    leagueUrl: leagueUrl ?? leagueFallbackUrl,
    leagueFallbackUrl: leagueFallbackUrl && leagueFallbackUrl !== leagueUrl ? leagueFallbackUrl : undefined,
  };
}

/** Фирменный SVG-герб Кумира (ICON) в стиле EA FC 27 — без текстового кружка «ICN» */
function Fc27IconCrest({
  primary,
  secondary,
  className,
}: {
  primary: string;
  secondary: string;
  className: string;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      aria-label="Кумир EA FC 27"
      role="img"
    >
      <path
        d="M12 2.2 L20.5 6.4 L19.2 15.8 L12 21.8 L4.8 15.8 L3.5 6.4 Z"
        fill={secondary}
        fillOpacity="0.22"
        stroke={primary}
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
      <path
        d="M12 5.4 L14.2 10 L18.2 10.4 L15 13.4 L15.8 17.5 L12 15.4 L8.2 17.5 L9 13.4 L5.8 10.4 L9.8 10 Z"
        fill={primary}
      />
    </svg>
  );
}

/** Фирменный SVG-герб Героя (HERO) в стиле EA FC 27 */
function Fc27HeroCrest({
  primary,
  secondary,
  className,
}: {
  primary: string;
  secondary: string;
  className: string;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      aria-label="Герой EA FC 27"
      role="img"
    >
      <path
        d="M12 2.2 L20.2 5.6 L19.4 14.5 C19.1 17.8 16.3 20.3 12 21.8 C7.7 20.3 4.9 17.8 4.6 14.5 L3.8 5.6 Z"
        fill={secondary}
        fillOpacity="0.32"
        stroke={primary}
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
      <path
        d="M13.2 5.8 L7.8 13 L11.7 13 L10.6 18.4 L16.4 11 L12.4 11 Z"
        fill={primary}
      />
    </svg>
  );
}

const DIRECT_CDN_STALL_TIMEOUT_MS = 4500;

export interface PortraitCandidate {
  src: string;
  isDynamic: boolean;
  /** Прямой запрос к game-assets.fut.gg с защитой от «тихого» зависания TCP/Cloudflare */
  stallGuard?: boolean;
}

function isFutggImageUrl(url: string | undefined): boolean {
  if (!url || !/^https:\/\//i.test(url)) return false;
  try {
    return new URL(url).hostname.toLowerCase() === 'game-assets.fut.gg';
  } catch {
    return false;
  }
}

/**
 * Формирует детерминированную конечную (без бесконечных циклов) цепочку кандидатов портрета игрока:
 * 1) Основной портрет напрямую (`referrerPolicy="no-referrer"`).
 * 2) В вебе — тот же URL через безопасный прокси релея (`/api/img?u=...`).
 * 3) Базовый студийный headshot (EA FC27 → прокси, студийный спецпортрет для EA-403 Героев/Кумиров → прокси,
 *    FutWiz face → прокси, EA FC25 → прокси) с автоматическим снятием `isDynamic`.
 * 4) Если исчерпаны все шаги — компонент рендерит стилизованный SVG-силуэт игрока.
 */
export function buildCardPortraitCandidates(
  card: DraftCard,
  options: {
    isElectron?: boolean;
    portraitRevision?: number;
    proxyBase?: string | null;
  } = {},
): {
  portraitCard: DraftCard;
  versionedPrimaryUrl: string | undefined;
  portraitCandidates: PortraitCandidate[];
} {
  const isElectron =
    options.isElectron ?? (typeof window !== 'undefined' && Boolean(window.electronBridge));
  const portraitRevision = options.portraitRevision ?? 0;
  const proxyBase = isElectron
    ? null
    : options.proxyBase !== undefined
      ? options.proxyBase
      : resolveWebImageProxyBase();

  const pCard = migrateEaCardPortrait(card);
  const specialPortraitUrl = getSpecialDynamicImageUrl(pCard);
  const dynamicCandidateUrl =
    pCard.specialImageIsDynamic === true
      ? (specialPortraitUrl ?? (isHttpsAssetUrl(pCard.imageUrl) ? pCard.imageUrl : undefined))
      : undefined;
  // Студийный портрет из FUT.GG для базовых Кумиров/Героев (выручает, если EA Pulse отдаёт 403, как у Kolo Touré 86)
  const staticSpecialPortraitUrl =
    pCard.specialImageIsDynamic !== true ? specialPortraitUrl : undefined;

  const useEaPortraitProxy =
    pCard.imageUrl?.startsWith('/api/futdb/player-image/') &&
    pCard.imageKind === 'PORTRAIT' &&
    pCard.sourceImageUrl?.startsWith('https://ratings-images-prod.pulse.ea.com/FC27/');
  const primaryResolvedUrl = resolveCardImageUrl(
    useEaPortraitProxy ? buildLazyCardImageUrl(card.id) : pCard.imageUrl,
    pCard.sourceImageUrl,
  );
  const versionedPrimary =
    primaryResolvedUrl &&
    /^(?:fc-card:\/\/(?:image|futdb-player)\/|\/api\/(?:card-image|futdb\/player-image)\/)/.test(
      primaryResolvedUrl,
    )
      ? `${primaryResolvedUrl}?v=fc27&r=${portraitRevision}`
      : primaryResolvedUrl;

  const candidates: PortraitCandidate[] = [];
  const pushCandidate = (src: string | undefined, isDynamic: boolean, stallGuard = false) => {
    if (!src) return;
    if (!candidates.some((entry) => entry.src === src)) {
      candidates.push(stallGuard ? { src, isDynamic, stallGuard: true } : { src, isDynamic });
    }
  };
  const pushWithWebProxy = (src: string | undefined, isDynamic: boolean) => {
    if (!src) return;
    const proxied = buildRelayImageProxyUrl(src, proxyBase);
    pushCandidate(src, isDynamic, !isElectron && isFutggImageUrl(src));
    if (proxied) {
      pushCandidate(proxied, isDynamic, false);
    }
  };

  if (isElectron) {
    pushCandidate(versionedPrimary, Boolean(dynamicCandidateUrl));
  } else if (dynamicCandidateUrl) {
    // Шаг 1 + Шаг 2: основной динамический портрет напрямую → через /api/img?u=...
    pushWithWebProxy(dynamicCandidateUrl, true);
    if (versionedPrimary && versionedPrimary !== dynamicCandidateUrl) {
      pushWithWebProxy(versionedPrimary, false);
    }
  } else {
    // Шаг 1 + Шаг 2 для нединамических карт (золото, базовые Кумиры/Герои)
    pushWithWebProxy(versionedPrimary, false);
  }

  // Шаг 3: базовый headshot игрока (с прямым URL и при необходимости через /api/img?u=...)
  if (isHttpsAssetUrl(pCard.sourceImageUrl)) {
    pushWithWebProxy(pCard.sourceImageUrl, false);
  }
  const baseEaId = isNumericAssetId(card.basePlayerId);
  if (baseEaId) {
    pushWithWebProxy(buildEaPortraitUrl(baseEaId), false);
  }
  if (staticSpecialPortraitUrl) {
    pushWithWebProxy(staticSpecialPortraitUrl, false);
  }
  if (baseEaId) {
    pushWithWebProxy(buildFutwizFaceUrl(baseEaId), false);
    pushWithWebProxy(buildEaOfficialAvatarUrl(baseEaId), false);
  }

  return {
    portraitCard: pCard,
    versionedPrimaryUrl: versionedPrimary,
    portraitCandidates: candidates,
  };
}

const Emblem = memo(function Emblem({ src, fallbackSrc, label, abbreviation, league = false }: {
  src?: string; fallbackSrc?: string; label: string; abbreviation?: string; league?: boolean;
}) {
  const candidates = useMemo(() => {
    const proxyBase = resolveWebImageProxyBase();
    const list: string[] = [];
    const pushWithProxy = (url: string | undefined) => {
      if (!url) return;
      if (!list.includes(url)) list.push(url);
      const proxied = buildRelayImageProxyUrl(url, proxyBase);
      if (proxied && !list.includes(proxied)) list.push(proxied);
    };
    pushWithProxy(src);
    pushWithProxy(fallbackSrc);
    return list;
  }, [src, fallbackSrc]);

  const [candidateIndex, setCandidateIndex] = useState(0);
  const keySignature = `${src ?? ''}|${fallbackSrc ?? ''}`;
  useEffect(() => {
    setCandidateIndex(0);
  }, [keySignature]);

  const activeSrc = candidates[candidateIndex];
  if (activeSrc) {
    return (
      <img
        className={league ? 'fc-card__league-logo' : undefined}
        src={activeSrc}
        alt={label}
        title={label}
        loading="lazy"
        decoding="async"
        draggable={false}
        referrerPolicy="no-referrer"
        onError={() => setCandidateIndex((idx) => idx + 1)}
      />
    );
  }
  if (league) return <span aria-hidden="true" />;
  return <span className="fc-card__emblem-fallback" title={label} aria-label={label}>{abbreviation || getInitials(label) || '—'}</span>;
});

const LINK_LABELS: Record<ChemLinkType, { label: string; color: string }> = {
  club: { label: 'Клуб', color: 'bg-emerald-500/95 text-slate-950' },
  league: { label: 'Лига', color: 'bg-sky-400/95 text-slate-950' },
  nation: { label: 'Нация', color: 'bg-amber-400/95 text-slate-950' },
  icon: { label: 'Кумир', color: 'bg-[#f5dfa6] text-slate-950' },
};

export interface FutCardProps {
  showGgRating?: boolean;
  card: DraftCard;
  size?: FutCardSize;
  visualState?: FutCardVisualState;
  /** Ромбы сыгранности 0..3 (для карточек на тактическом поле) */
  chemistry?: 0 | 1 | 2 | 3;
  inPosition?: boolean;
  /** Подсветка линков при наведении на кандидата на доске */
  highlightLinks?: ChemLinkType[];
  /** Метка стороны владельца при пике */
  pickedBySide?: PlayerSide;
  /** Подпись причины блокировки (для tooltip / aria) */
  disabledReason?: string;
  /** Короткая метка поверх замка (например, «Резерв» или «Только за 1») */
  lockLabel?: string;
  /** Разрешать клик для просмотра карточки в режиме наблюдателя (?watch=), даже если visualState !== 'available' */
  allowInspectClick?: boolean;
  /** Выделение карты на поле как источника ручной перестановки слотов (клик-клик) */
  isSwapSelected?: boolean;
  onClick?: () => void;
  onMouseEnter?: (event: React.MouseEvent<HTMLElement>) => void;
  onMouseLeave?: () => void;
  /** Стабильные коллбеки с передачей card/cardId для нулевых ререндеров в React.memo-сетках */
  onCardClick?: (card: DraftCard) => void;
  onCardMouseEnter?: (card: DraftCard, event: React.MouseEvent<HTMLElement>) => void;
  onCardMouseLeave?: (cardId: string) => void;
}

export const FutCard = memo(function FutCard({
  showGgRating = true,
  card,
  size = 'board',
  visualState = 'available',
  chemistry,
  inPosition = true,
  highlightLinks,
  pickedBySide,
  disabledReason,
  lockLabel,
  allowInspectClick = false,
  isSwapSelected = false,
  onClick,
  onMouseEnter,
  onMouseLeave,
  onCardClick,
  onCardMouseEnter,
  onCardMouseLeave,
}: FutCardProps) {
  const shellId = resolveCardShellId(card);
  const shellConfig = SHELL_CONFIGS[shellId] ?? SHELL_CONFIGS.gold_rare;
  const shellCandidates = useMemo(() => {
    const list: string[] = [];
    if (card.rarityId !== undefined) {
      list.push(resolvePublicAssetUrl(`shells/rarity-${card.rarityId}.png`));
    }
    const generic = resolvePublicAssetUrl(`shells/${shellId}.png`);
    if (!list.includes(generic)) {
      list.push(generic);
    }
    return list;
  }, [card.rarityId, shellId]);
  const genericShellSrc = shellCandidates[shellCandidates.length - 1] ?? resolvePublicAssetUrl(`shells/${shellId}.png`);
  const [shellIndex, setShellIndex] = useState(0);
  const shellKey = `${card.rarityId ?? ''}|${shellId}`;
  useEffect(() => {
    setShellIndex(0);
  }, [shellKey]);
  const activeShellSrc = shellCandidates[shellIndex];

  const isElectron = typeof window !== 'undefined' && Boolean(window.electronBridge);
  const portraitRevision = useSyncExternalStore(
    subscribeToPortraitCache,
    getPortraitCacheRevision,
    getPortraitCacheRevision,
  );
  const { portraitCard, versionedPrimaryUrl, portraitCandidates } = useMemo(
    () => buildCardPortraitCandidates(card, { isElectron, portraitRevision }),
    [card, isElectron, portraitRevision],
  );

  const [portraitIndex, setPortraitIndex] = useState(0);
  const portraitImgRef = useRef<HTMLImageElement | null>(null);
  const portraitLoadedSrcRef = useRef<string | null>(null);
  const portraitKey = `${card.id}|${versionedPrimaryUrl ?? ''}|${portraitRevision}`;
  useEffect(() => {
    setPortraitIndex(0);
    portraitLoadedSrcRef.current = null;
  }, [portraitKey]);

  const activePortrait = portraitCandidates[portraitIndex];
  const resolvedPortraitSrc = activePortrait?.src;
  const hasDynamicPhotoSource = Boolean(activePortrait?.isDynamic);
  const hasPortrait = Boolean(resolvedPortraitSrc);
  const hasFullRender = hasPortrait && portraitCard.imageKind === 'FULL_CARD';

  // Если прямой CDN (например, game-assets.fut.gg) завис по сети/Cloudflare без быстрого onError —
  // через 4.5 с автоматически переходим к следующему кандидату (/api/img?u=... или базовому headshot).
  useEffect(() => {
    if (!activePortrait?.stallGuard || portraitIndex >= portraitCandidates.length - 1) {
      return;
    }
    const targetSrc = activePortrait.src;
    const imgEl = portraitImgRef.current;
    if (
      portraitLoadedSrcRef.current === targetSrc ||
      (imgEl && imgEl.complete && imgEl.naturalWidth > 0)
    ) {
      portraitLoadedSrcRef.current = targetSrc;
      return;
    }
    const expectedIndex = portraitIndex;
    const timer = window.setTimeout(() => {
      const currentEl = portraitImgRef.current;
      if (
        portraitLoadedSrcRef.current === targetSrc ||
        (currentEl && currentEl.complete && currentEl.naturalWidth > 0)
      ) {
        portraitLoadedSrcRef.current = targetSrc;
        return;
      }
      setPortraitIndex((idx) => (idx === expectedIndex ? idx + 1 : idx));
    }, DIRECT_CDN_STALL_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [activePortrait, portraitIndex, portraitCandidates.length]);
  const {
    nationUrl,
    nationFallbackUrl,
    leagueUrl,
    leagueFallbackUrl,
    clubUrl,
    clubFallbackUrl,
  } = useMemo(() => resolveCardEmblemUrls(card), [card]);
  const [primary = 'ST', ...alternates] = [...new Set(card.positions)];
  const displayedAlternates = primary === 'GK' ? [] : alternates.slice(0, 3);
  const playStyles = useMemo(() => getCardPlayStylesPlus(card), [card]);
  const cardStats = useMemo(() => getCardStats(card), [card]);
  const showStars = (card.skillMoves ?? 0) > 0 && (card.weakFoot ?? 0) > 0;
  const displayName = getShortPlayerName(card.name);
  const displayNameSize = Math.min(11.25, 137 / Math.max(1, displayName.length));
  const isMini = size === 'mini';
  const isBoard = size === 'board';
  const isPitch = size === 'pitch';
  const isDetail = size === 'preview' || size === 'modal';
  const hasClickHandler = Boolean(onClick || onCardClick);
  const isClickable =
    hasClickHandler &&
    ((isBoard && (visualState === 'available' || allowInspectClick)) || isPitch);
  const isBanned = isMini || (isBoard && visualState === 'banned');
  const owner = pickedBySide ?? (visualState === 'picked-red' ? 'RED' : visualState === 'picked-blue' ? 'BLUE' : undefined);
  const isLocked = isBoard && visualState === 'locked';
  const hasHighlight = Boolean(highlightLinks?.length);
  const displayedGgValue = card.effectiveGgr ?? card.ggRating;
  const displayedGgPosition = card.effectiveGgrPosition ?? card.ggBestPosition;
  const gg = showGgRating && Number.isFinite(displayedGgValue) ? displayedGgValue?.toFixed(1) : undefined;
  const hasPrice = card.coinPrice > 0;
  const fullPrice = hasPrice ? priceFormatter.format(card.coinPrice) : '';
  const price = isDetail || card.coinPrice < 1000 ? fullPrice : compactPriceFormatter.format(card.coinPrice);
  const stateClasses = isBanned
    ? 'opacity-55 grayscale'
    : owner === 'RED'
      ? 'opacity-75 fc-card--picked-red'
      : owner === 'BLUE'
        ? 'opacity-75 fc-card--picked-blue'
        : isLocked
          ? 'opacity-45 grayscale-[60%]'
          : isSwapSelected
            ? 'fc-card--swap-selected z-30 scale-110'
            : hasHighlight
              ? 'fc-card--highlighted'
              : size === 'pitch' && !inPosition
                ? 'opacity-85 grayscale-[35%]'
                : '';

  const appearance = useMemo(
    () =>
      ({
        '--fc-top': shellConfig.svgTopColor,
        '--fc-mid': shellConfig.svgMidColor,
        '--fc-bottom': shellConfig.svgBotColor,
        '--fc-border': shellConfig.svgStrokeColor,
        '--fc-hover-glow': shellConfig.accentHoverGlow,
        '--fc-name-size': `${displayNameSize}cqw`,
        '--fc-shield-mask': resolveMaskUrl(activeShellSrc ?? genericShellSrc),
      }) as CSSProperties,
    [
      activeShellSrc,
      displayNameSize,
      genericShellSrc,
      shellConfig.accentHoverGlow,
      shellConfig.svgBotColor,
      shellConfig.svgMidColor,
      shellConfig.svgStrokeColor,
      shellConfig.svgTopColor,
    ],
  );
  const portrait = hasPortrait ? (
    <img
      ref={portraitImgRef}
      src={resolvedPortraitSrc}
      alt={card.name}
      loading={isBoard || isDetail ? 'eager' : 'lazy'}
      decoding="async"
      draggable={false}
      referrerPolicy="no-referrer"
      onLoad={() => {
        if (resolvedPortraitSrc) {
          portraitLoadedSrcRef.current = resolvedPortraitSrc;
        }
      }}
      onError={() => {
        const failedIdx = portraitIndex;
        setPortraitIndex((idx) => (idx === failedIdx ? idx + 1 : idx));
      }}
    />
  ) : (
    <div
      className={`fc-card__silhouette ${shellConfig.nameText}`}
      role="img"
      aria-label={card.name}
    >
      <svg viewBox="0 0 80 88" aria-hidden="true">
        <circle cx="40" cy="27" r="15" fill="currentColor" fillOpacity="0.28" />
        <path
          d="M14 82 C15 61 25 50 40 50 C55 50 65 61 66 82 Z"
          fill="currentColor"
          fillOpacity="0.24"
        />
      </svg>
      <span className="fc-card__initials">{getInitials(card.name)}</span>
    </div>
  );

  const handleClick = isClickable
    ? () => {
        onClick?.();
        onCardClick?.(card);
      }
    : undefined;

  const handleMouseEnter =
    onMouseEnter || onCardMouseEnter
      ? (event: React.MouseEvent<HTMLElement>) => {
          onMouseEnter?.(event);
          onCardMouseEnter?.(card, event);
        }
      : undefined;

  const handleMouseLeave =
    onMouseLeave || onCardMouseLeave
      ? () => {
          onMouseLeave?.();
          onCardMouseLeave?.(card.id);
        }
      : undefined;

  return (
    <div
      data-card-size={size}
      data-card-id={card.id}
      data-in-position={isPitch ? String(inPosition) : undefined}
      role={isBoard || isClickable ? 'button' : undefined}
      tabIndex={isClickable ? 0 : undefined}
      aria-disabled={isBoard ? !isClickable : undefined}
      aria-label={isBoard ? `${card.name}, ${card.ovr}, ${getPositionLabel(primary)}` : undefined}
      title={disabledReason ?? (isPitch && !inPosition ? `${card.name} — Вне позиции (химия 0/3, 0 линков)` : card.name)}
      onClick={handleClick}
      onKeyDown={isClickable ? (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          handleClick?.();
        }
      } : undefined}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      style={appearance}
      className={`fc-card ${stateClasses} ${isClickable ? 'fc-card--interactive' : ''}`}
    >
      <div className={`fc-card__face ${shellConfig.isLightSurface ? 'fc-card__face--light' : ''} ${card.cardType !== 'STANDARD' ? 'fc-card__face--special' : ''}`}>
        {hasFullRender ? (
          <div className="fc-card__provided-render">{portrait}</div>
        ) : (
          <>
            {activeShellSrc ? (
              <img
                className="fc-card__shield"
                src={activeShellSrc}
                alt=""
                loading={isBoard || isDetail ? 'eager' : 'lazy'}
                decoding="async"
                draggable={false}
                referrerPolicy="no-referrer"
                onError={() => setShellIndex((idx) => idx + 1)}
              />
            ) : (
              <div className="fc-card__shield-fallback" aria-hidden="true" />
            )}
            <div className={`fc-card__portrait${hasDynamicPhotoSource ? ' fc-card__portrait--dynamic' : ''}`}>{portrait}</div>
            {!isMini && (
              <>
                <div className="fc-card__rating">
                  <strong className={shellConfig.ovrText}>{card.ovr}</strong>
                  <span className={shellConfig.posText}>{getPositionLabel(primary)}</span>
                </div>
                {(displayedAlternates.length > 0 || card.foot || showStars) && (
                  <div className="fc-card__traits">
                    {displayedAlternates.map((position) => <span key={position}>{getPositionLabel(position)}</span>)}
                    {(card.foot || showStars) && (
                      <div className="fc-card__technique">
                        {card.foot && <span title="Рабочая нога">{card.foot === 'Left' ? 'Л' : 'П'}</span>}
                        {showStars && <span title="Финты и слабая нога">{card.skillMoves}★{card.weakFoot}</span>}
                      </div>
                    )}
                  </div>
                )}
                {playStyles.length > 0 && (
                  <span className="fc-card__play-style" title={`PlayStyle+ · ${playStyles.join(', ')}`}>
                    <Sparkles aria-label="PlayStyle+" />
                  </span>
                )}
                <p className={`fc-card__name ${shellConfig.nameText}`} title={card.name}>{displayName}</p>
                <div
                  className="fc-card__stats"
                  title={supportsSpecialCardDetails(card) && !card.stats
                    ? 'Источник не предоставил характеристики этой версии'
                    : undefined}
                >
                  {cardStats.map(({ label, value }) => (
                    <div key={label}>
                      <span className={shellConfig.statLblText}>{label}</span>
                      <strong className={shellConfig.statValText}>{value}</strong>
                    </div>
                  ))}
                </div>
                <div className="fc-card__emblems">
                  <Emblem src={nationUrl} fallbackSrc={nationFallbackUrl} label={card.nationName} abbreviation={card.nationId.length <= 3 ? card.nationId.toUpperCase() : undefined} />
                  <Emblem src={leagueUrl} fallbackSrc={leagueFallbackUrl} label={card.leagueName} league />
                  {card.cardType === 'ICON' ? (
                    <Fc27IconCrest primary={shellConfig.emblemPrimary} secondary={shellConfig.emblemSecondary} className="fc-card__crest" />
                  ) : card.cardType === 'HERO' ? (
                    <Fc27HeroCrest primary={shellConfig.emblemPrimary} secondary={shellConfig.emblemSecondary} className="fc-card__crest" />
                  ) : (
                    <Emblem src={clubUrl} fallbackSrc={clubFallbackUrl} label={card.clubName} />
                  )}
                </div>
              </>
            )}
          </>
        )}

        {isBanned && (
          <span className="fc-card__status bg-rose-700 text-white"><Ban aria-hidden="true" />{!isMini && 'БАН'}</span>
        )}
        {!isBanned && isBoard && owner && (
          <span className={`fc-card__status text-white ${owner === 'RED' ? 'bg-rose-700' : 'bg-sky-700'}`}>
            <Check aria-hidden="true" />{owner === 'RED' ? 'КРАСН.' : 'СИНИЙ'}
          </span>
        )}
        {isLocked && !owner && (
          <span className={`fc-card__lock ${lockLabel ? 'fc-card__lock--labeled' : ''}`}><Lock aria-label="Недоступна" />{lockLabel && <span>{lockLabel}</span>}</span>
        )}
        {isPitch && !inPosition && (
          <span
            className="fc-card__oop-badge"
            data-out-of-position="true"
            aria-label="Вне позиции"
            title="Вне позиции · Химия 0/3 · 0 линков"
          >
            !
          </span>
        )}
        {chemistry !== undefined && (
          <div
            className={`fc-card__chemistry ${inPosition ? '' : 'fc-card__chemistry--out'}`}
            title={inPosition ? `Сыгранность: ${chemistry}/3` : 'Вне позиции: 0/3 (0 линков)'}
          >
            {[0, 1, 2].map((index) => (
              <span key={index} data-filled={inPosition && index < chemistry} />
            ))}
          </div>
        )}
        {hasHighlight && (
          <div className="absolute -top-2 left-1/2 z-10 flex -translate-x-1/2 gap-0.5 whitespace-nowrap">
            {highlightLinks?.slice(0, 3).map((link) => (
              <span key={link} className={`rounded px-1 text-[8px] font-bold ${LINK_LABELS[link].color}`}>
                {LINK_LABELS[link].label}
              </span>
            ))}
          </div>
        )}
      </div>
      {!isMini && (gg || hasPrice) && (
        <div className="fc-card__market">
          {gg && (
            <span
              className="fc-card__gg"
              title={
                displayedGgPosition
                  ? `${getPositionLabel(displayedGgPosition)} · GG-рейтинг ${displayedGgValue?.toFixed(2)}`
                  : `GG-рейтинг ${displayedGgValue?.toFixed(2)}`
              }
            >
              {displayedGgPosition ? getPositionLabel(displayedGgPosition) : 'GG'} {gg}
            </span>
          )}
          {hasPrice && (
            <span className="fc-card__price" title={`${fullPrice} монет`}>
              <Coins aria-hidden="true" /> {price}
            </span>
          )}
        </div>
      )}
    </div>
  );
});
