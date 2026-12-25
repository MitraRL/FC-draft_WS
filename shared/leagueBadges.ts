import { buildFutDbAssetProxyUrl, buildFutwizLeagueLogoUrl } from './tierEngine';
import type { DraftCard } from './types';

// Идентификаторы сверены с каталогом https://www.futwiz.com/en/fc27/leagues.
const FUTWIZ_LEAGUE_IDS = new Map<string, number>([
  ['1a pro league', 4],
  ['arkema pl', 2218],
  ['barclays wsl', 2216],
  ['brack super league', 189],
  ['bundesliga', 19],
  ['bundesliga 2', 20],
  ['calcio a femminile', 2236],
  ['ceska liga žen', 2230],
  ['conmebol libertadores', 1003],
  ['conmebol sudamericana', 1014],
  ['csl', 2012],
  ['efl championship', 14],
  ['ekstraklasa', 66],
  ['eliteserien', 41],
  ['eredivisie', 10],
  ['gpfbl', 2215],
  ['hellas liga', 63],
  ['k league 1', 83],
  ['laliga ea sports', 53],
  ['laliga hypermotion', 54],
  ['liga cyprus', 2210],
  ['liga f moeve', 2222],
  ['liga hrvatska', 317],
  ['liga portugal', 308],
  ['liga portugal feminino', 2228],
  ["ligue 1 mcdonald's", 16],
  ['ligue 2 bkt', 17],
  ['magyar liga', 2211],
  ['metropolitan division', 1], // Датские клубы 3F Superliga в каталоге EA.
  ['mls', 39],
  ['nederland vrouwen liga', 2229],
  ['nwsl', 2221],
  ['premier league', 13],
  ['roshn saudi league', 350],
  ['scottish premiership', 50],
  ["scottish women's league", 2233],
  ['serie a enilive', 31],
  ['serie bkt', 32],
  ['sverige liga', 2232],
  ['trendyol süper lig', 68],
  ['ukrayina liha', 332],
  ['united emirates league', 2172],
  ['ö. bundesliga', 80],
  ['česká liga', 319],
  ['icons', 2118],
]);

const OTHER_LEAGUES = new Map<string, { key: string; url: string }>([
  ['lpf', { key: 'argentina-lpf', url: 'https://media.api-sports.io/football/leagues/128.png' }],
  ['liga bbva mx', { key: 'liga-bbva-mx', url: 'https://media.api-sports.io/football/leagues/262.png' }],
  ['liga colombia', { key: 'liga-colombia', url: 'https://media.api-sports.io/football/leagues/239.png' }],
  ['liga do brasil', { key: 'liga-do-brasil', url: 'https://media.api-sports.io/football/leagues/71.png' }],
  ['norge kvinner liga', { key: 'toppserien', url: 'https://toppserien.no/_/service/no.seeds.app.tfk/asset/000001a299297240/img/toppserien-logo.png' }],
]);

const OFFICIAL_EA_HOSTS = new Set([
  'ratings-images-prod.pulse.ea.com',
  'drop-assets.ea.com',
  'media.contentapi.ea.com',
]);

export function getOfficialLeagueBadgeUrl(url: string | undefined): string | undefined {
  if (!url) return;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return;
  }
  if (parsed.protocol === 'https:' && !parsed.port && OFFICIAL_EA_HOSTS.has(parsed.hostname)) {
    return parsed.href;
  }
}

export function getPublicLeagueBadgeUrl(key: string): string | undefined {
  if (/^\d{1,12}$/.test(key)) return buildFutwizLeagueLogoUrl(key);
  return [...OTHER_LEAGUES.values()].find((league) => league.key === key)?.url;
}

export function getLeagueBadgeKey(card: DraftCard): string | undefined {
  const officialUrl = getOfficialLeagueBadgeUrl(card.leagueSourceImageUrl ?? card.leagueImageUrl);
  const leagueName = card.leagueName?.trim().toLowerCase();
  const extra = OTHER_LEAGUES.get(leagueName);
  if (officialUrl) {
    return `ea-${card.leagueId.replace(/[^a-z0-9-]/gi, '-')}`;
  }
  if (extra) return extra.key;
  const id = card.futdbLeagueId || FUTWIZ_LEAGUE_IDS.get(leagueName);
  return id ? String(id) : undefined;
}

export function migrateLeagueBadge(card: DraftCard): DraftCard {
  const officialUrl = getOfficialLeagueBadgeUrl(card.leagueSourceImageUrl ?? card.leagueImageUrl);
  const key = getLeagueBadgeKey(card);
  if (!key || (card.leagueImageUrl && !officialUrl)) return card;
  const leagueImageUrl = buildFutDbAssetProxyUrl('league', key);
  if (card.leagueImageUrl === leagueImageUrl && card.leagueSourceImageUrl === officialUrl) return card;
  return { ...card, leagueImageUrl, leagueSourceImageUrl: officialUrl };
}
