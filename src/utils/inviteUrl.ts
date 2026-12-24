export type ParsedInviteResult =
  | {
      ok: true;
      serverUrl: string;
      pin: string;
    }
  | {
      ok: false;
      error: string;
    };

/**
 * Разбирает пригласительную ссылку хоста любого формата:
 * - http://26.10.20.30:3742/?pin=4829
 * - https://example.trycloudflare.com/?pin=4829
 * - 192.168.0.15:3742?pin=4829
 * - 192.168.0.15:3742 (при переданном manualPin)
 */
export function parseInviteUrl(rawInput: string, manualPin = ''): ParsedInviteResult {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return {
      ok: false,
      error: 'Вставьте пригласительную ссылку или IP:порт хоста.',
    };
  }

  let normalized = trimmed;
  if (!/^https?:\/\//i.test(normalized)) {
    const isCloudflare = /trycloudflare\.com/i.test(normalized);
    normalized = `${isCloudflare ? 'https' : 'http'}://${normalized}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    return {
      ok: false,
      error: 'Некорректный формат ссылки. Пример: http://26.10.20.30:3742/?pin=1234',
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      error: 'Поддерживаются только адреса http:// и https://.',
    };
  }

  const queryPin = (parsed.searchParams.get('pin') ?? '').trim();
  const resolvedPin = queryPin || manualPin.trim();
  if (!/^\d{4}$/.test(resolvedPin)) {
    return {
      ok: false,
      error: 'Не указан 4-значный PIN-код комнаты (проверьте ?pin=XXXX в ссылке или введите PIN вручную).',
    };
  }

  return {
    ok: true,
    serverUrl: parsed.origin,
    pin: resolvedPin,
  };
}

/** Извлекает ?pin=XXXX из текущего URL браузера (если открыто по пригласительной ссылке) */
export function getPinFromCurrentUrl(): string {
  if (typeof window === 'undefined') {
    return '';
  }
  try {
    const params = new URLSearchParams(window.location.search);
    const pin = (params.get('pin') ?? '').trim();
    return /^\d{4}$/.test(pin) ? pin : '';
  } catch {
    return '';
  }
}

/** Извлекает ?watch=CODE из текущего URL браузера (режим наблюдателя) */
export function getWatchCodeFromCurrentUrl(): string {
  if (typeof window === 'undefined') {
    return '';
  }
  try {
    const params = new URLSearchParams(window.location.search);
    const code = (params.get('watch') ?? '').trim();
    return /^[a-zA-Z0-9_-]{4,32}$/.test(code) ? code : '';
  } catch {
    return '';
  }
}
