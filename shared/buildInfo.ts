declare const __BUILD_ID__: string | undefined;

/**
 * Короткий идентификатор сборки (7-символьный хэш коммита), вшитый через Vite `define`.
 * Одинаковый для Electron `.exe` и веб-клиента GitHub Pages, собранных из одного коммита.
 */
export function getClientBuildId(): string {
  try {
    if (typeof __BUILD_ID__ === 'string' && __BUILD_ID__.trim()) {
      return __BUILD_ID__.trim();
    }
  } catch {
    // Защита для окружений без Vite define (например, прямой esbuild в тестах)
  }
  return 'dev';
}

/**
 * Проверяет расхождение версий между хостом (.exe) и веб-клиентом (GitHub Pages).
 * Для dev-сборок без хэша коммита предупреждение не показывается.
 */
export function isBuildVersionMismatch(
  hostBuildId: string | null | undefined,
  clientBuildId: string | null | undefined = getClientBuildId(),
): boolean {
  const host = (hostBuildId ?? '').trim();
  const client = (clientBuildId ?? '').trim();
  if (!host || !client || host === 'dev' || client === 'dev') {
    return false;
  }
  return host !== client;
}
