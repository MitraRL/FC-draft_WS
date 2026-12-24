import type { GeneratedDraftPack } from '@shared/types';

const STORAGE_KEY = 'fc27_recent_session_card_ids_v1';

export function readRecentDraftSessions(): string[][] {
  try {
    const stored = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '[]') as unknown;
    return Array.isArray(stored)
      ? stored.slice(-4).filter((entry): entry is string[] => Array.isArray(entry) && entry.every((id) => typeof id === 'string'))
      : [];
  } catch {
    return [];
  }
}

export function rememberDraftSession(pack: GeneratedDraftPack): void {
  const ids = [...new Set(pack.rounds.flatMap((round) => round.cards.map((card) =>
    card.id.replace(/-r\d+-t\d+-v\d+$/, ''))))];
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify([...readRecentDraftSessions(), ids].slice(-4)));
  } catch {
    // Приватное окно или отключённое локальное хранилище не блокирует старт драфта.
  }
}
