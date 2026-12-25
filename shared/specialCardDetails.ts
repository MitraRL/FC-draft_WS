import { buildEaPortraitUrl, buildLazyCardImageUrl } from './tierEngine';
import type { DraftCard } from './types';

const WEB_APP_ACTION_SHOT_ROOT = 'https://www.ea.com/ea-sports-fc/ultimate-team/web-app/content/27A3C9F1-6B2E-4D7A-8C1F-2E9B5A4D6C7E/2027/fut/items/images/actionShot';
const DYNAMIC_IMAGE_HOSTS = new Set([
  'www.ea.com', 'ratings-images-prod.pulse.ea.com', 'drop-assets.ea.com', 'futmcp.com', 'game-assets.fut.gg',
]);

export function supportsSpecialCardDetails(card: Pick<DraftCard, 'cardType'>): boolean {
  return card.cardType !== 'STANDARD';
}

function isEaId(id: string | undefined): id is string {
  return Boolean(id && /^\d{1,10}$/.test(id) && Number(id) > 0);
}

export function inferMarketResourceId(id: string, basePlayerId: string): string | undefined {
  if (!isEaId(id) || !isEaId(basePlayerId)) return;
  // EA кодирует номер версии в старших битах ID ресурса.
  if (Number(id) > Number(basePlayerId) && Number(id) % 0x1000000 === Number(basePlayerId)) return id;
}

export function getSpecialDynamicImageUrl(card: DraftCard): string | undefined {
  if (!supportsSpecialCardDetails(card) || card.imageKind === 'FULL_CARD') return;
  if (card.dynamicImageUrl) {
    try {
      const url = new URL(card.dynamicImageUrl);
      if (url.protocol === 'https:' && DYNAMIC_IMAGE_HOSTS.has(url.hostname) &&
        !url.port && !url.username && !url.password && !/\/player-shields\//i.test(url.pathname) &&
        (url.hostname !== 'game-assets.fut.gg' || /\/2027\/player-item\//.test(url.pathname)) &&
        (url.hostname !== 'ratings-images-prod.pulse.ea.com' || url.pathname.startsWith('/FC27/'))) {
        return url.href;
      }
    } catch {
      // Некорректный URL — переходим к фоллбэку по dynamicAssetGuid
    }
  }

  const definitionId = card.defId ?? card.resourceId;
  if (isEaId(definitionId) && card.dynamicAssetGuid && /^[\w-]{1,64}$/.test(card.dynamicAssetGuid)) {
    return `${WEB_APP_ACTION_SHOT_ROOT}/${card.dynamicAssetGuid}/p${definitionId}.png`;
  }
}

export function completeSpecialCardDetails(card: DraftCard): DraftCard {
  if (!supportsSpecialCardDetails(card)) return card;
  let updated = card.statsEstimated ? { ...card, stats: undefined, statsEstimated: undefined } : card;

  if (card.marketPlatform) {
    const resourceId = card.resourceId ?? inferMarketResourceId(card.id, card.basePlayerId);
    if (resourceId && resourceId !== card.resourceId) updated = { ...updated, resourceId };
    if (card.imageKind !== 'FULL_CARD' && isEaId(card.basePlayerId)) {
      const sourceImageUrl = buildEaPortraitUrl(card.basePlayerId);
      const imageUrl = buildLazyCardImageUrl(card.id);
      if (card.sourceImageUrl !== sourceImageUrl || card.imageUrl !== imageUrl || card.imageKind !== 'PORTRAIT') {
        updated = { ...updated, sourceImageUrl, imageUrl, imageKind: 'PORTRAIT' };
      }
    }
  }
  return updated;
}
