import { expect, it, vi } from 'vitest';
import { parsePublicUrl, tryProviders } from '../electron/publicTunnel';
import { parseInviteUrl } from '../src/utils/inviteUrl';

it('извлекает HTTPS только из доменов выбранного провайдера', () => {
  expect(parsePublicUrl('https://localhost.run/docs \x1b[32mhttps://abc.app.lhr.life\x1b[0m', 'localhost.run'))
    .toBe('https://abc.app.lhr.life');
  expect(parsePublicUrl('https://abc.lhr.life', 'localhost.run')).toBe('https://abc.lhr.life');
  expect(parsePublicUrl('https://abc.a.pinggy.link', 'pinggy')).toBe('https://abc.a.pinggy.link');
  expect(parsePublicUrl('| https://abc.trycloudflare.com |', 'cloudflared')).toBe('https://abc.trycloudflare.com');
  expect(parsePublicUrl('https://abc.app.lhr.life.invalid', 'localhost.run')).toBeUndefined();
});

it('при таймауте и ошибке переходит к следующему провайдеру', async () => {
  const attempt = vi.fn().mockRejectedValueOnce(new Error('timeout')).mockRejectedValueOnce(new Error('ssh'))
    .mockResolvedValueOnce('https://abc.trycloudflare.com');
  expect(await tryProviders('auto', attempt)).toMatchObject({ provider: 'cloudflared' });
  expect(attempt.mock.calls.map(args => args[0])).toEqual(['localhost.run', 'pinggy', 'cloudflared']);
});

it('читает PIN приглашения в чистом браузере без Electron', () => {
  expect(parseInviteUrl('https://abc.app.lhr.life/?pin=4321')).toEqual({
    ok: true, serverUrl: 'https://abc.app.lhr.life', pin: '4321',
  });
});
