import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { PublicProvider } from '../shared/types';

type Provider = Exclude<PublicProvider, 'auto'>;
const order: Provider[] = ['localhost.run', 'pinggy', 'cloudflared'];
const domains: Record<Provider, RegExp> = {
  'localhost.run': /^([a-z0-9-]+\.)+(?:lhr\.life|lhr\.rocks)$/i,
  pinggy: /^[a-z0-9-]+\.(?:a\.)?pinggy\.(?:link|free|io)$/i,
  cloudflared: /^[a-z0-9-]+\.trycloudflare\.com$/i,
};

export function parsePublicUrl(text: string, provider: Provider): string | undefined {
  const clean = text.replace(/\x1b\[[0-9;]*m/g, '');
  for (const match of clean.matchAll(/https:\/\/[a-z0-9.-]+(?=\s|$|[\/\](),|])/gi)) {
    const url = new URL(match[0]);
    if (domains[provider].test(url.hostname)) return url.origin;
  }
}

export async function tryProviders(provider: PublicProvider, attempt: (provider: Provider) => Promise<string>,
  signal?: AbortSignal) {
  const errors: string[] = [];
  for (const candidate of provider === 'auto' ? order : [provider]) {
    signal?.throwIfAborted();
    try {
      return { provider: candidate, url: await attempt(candidate) };
    } catch (error) {
      errors.push(candidate + ': ' + (error instanceof Error ? error.message : 'ошибка подключения'));
    }
  }
  throw new Error(errors.join(' · '));
}

async function cloudflaredBinary(binDir: string, signal: AbortSignal) {
  const filename = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
  for (const dir of [binDir, ...(process.env.PATH ?? '').split(path.delimiter)]) {
    if (!path.isAbsolute(dir)) continue;
    const candidate = path.join(dir, filename);
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('cloudflared отсутствует');
  const response = await fetch('https://api.github.com/repos/cloudflare/cloudflared/releases/latest', { signal });
  if (!response.ok) throw new Error('GitHub HTTP ' + response.status);
  const release = await response.json() as { assets: { name: string; digest: string; browser_download_url: string }[] };
  const asset = release.assets.find(entry => entry.name === 'cloudflared-windows-amd64.exe');
  if (!asset || !/^https:\/\/github\.com\/cloudflare\/cloudflared\/releases\/download\/[^/]+\/cloudflared-windows-amd64\.exe$/.test(asset.browser_download_url)) {
    throw new Error('Официальный выпуск cloudflared не найден');
  }
  const download = await fetch(asset.browser_download_url, { signal });
  if (!download.ok) throw new Error('Загрузка cloudflared: HTTP ' + download.status);
  const bytes = Buffer.from(await download.arrayBuffer());
  if ('sha256:' + createHash('sha256').update(bytes).digest('hex') !== asset.digest) {
    throw new Error('Проверка SHA-256 cloudflared не пройдена');
  }
  signal.throwIfAborted();
  fs.mkdirSync(binDir, { recursive: true });
  const file = path.join(binDir, filename);
  fs.writeFileSync(file, bytes, { flag: 'wx' });
  return file;
}

export class PublicTunnel {
  private child?: ChildProcess;
  private controller?: AbortController;
  constructor(private readonly binDir: string, private readonly onExit: () => void) {}

  stopPublicTunnel() {
    this.controller?.abort();
    this.controller = undefined;
    const child = this.child;
    this.child = undefined;
    if (child && child.exitCode === null) child.kill();
  }

  async startPublicTunnel(localPort: number, provider: PublicProvider) {
    this.stopPublicTunnel();
    if (!Number.isInteger(localPort) || localPort < 1 || localPort > 65535) throw new Error('Неверный порт');
    const controller = new AbortController();
    this.controller = controller;
    return tryProviders(provider, async candidate => {
      const timeout = AbortSignal.timeout(candidate === 'cloudflared' && provider !== 'auto' ? 90000 : 12000);
      const signal = AbortSignal.any([controller.signal, timeout]);
      try {
        const url = await this.connect(candidate, localPort, signal);
        for (;;) {
          signal.throwIfAborted();
          try {
            const response = await fetch(url + '/api/health', { signal, redirect: 'error' });
            if (response.status === 200 && (await response.json()).ok === true) return url;
          } catch {
            signal.throwIfAborted();
          }
          await new Promise(resolve => setTimeout(resolve, 350));
        }
      } catch (error) {
        if (this.controller === controller) {
          const child = this.child;
          this.child = undefined;
          child?.kill();
        }
        if (timeout.aborted) throw new Error('истекло время ожидания');
        throw error;
      }
    }, controller.signal);
  }

  private async connect(provider: Provider, port: number, signal: AbortSignal) {
    const target = '127.0.0.1:' + port;
    const ssh = ['-T', '-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=NUL',
      '-o', 'BatchMode=yes', '-o', 'ServerAliveInterval=30', '-o', 'ExitOnForwardFailure=yes'];
    const bin = provider === 'cloudflared' ? await cloudflaredBinary(this.binDir, signal) : 'ssh.exe';
    const args = provider === 'cloudflared' ? ['tunnel', '--url', 'http://' + target, '--no-autoupdate']
      : provider === 'pinggy' ? [...ssh, '-p', '443', '-R0:' + target, 'free.pinggy.io']
      : [...ssh, '-R', '80:' + target, 'nokey@localhost.run'];
    signal.throwIfAborted();
    const child = spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    this.child = child;
    return new Promise<string>((resolve, reject) => {
      let output = '';
      let ready = false;
      const abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      const read = (data: Buffer) => {
        if (ready) return;
        output = (output + data.toString()).slice(-16000);
        const url = parsePublicUrl(output, provider);
        if (!url) return;
        ready = true;
        signal.removeEventListener('abort', abort);
        resolve(url);
      };
      child.stdout?.on('data', read);
      child.stderr?.on('data', read);
      child.once('error', reject);
      child.once('exit', () => {
        signal.removeEventListener('abort', abort);
        if (this.child === child) {
          this.child = undefined;
          if (ready) this.onExit();
        }
        reject(new Error(/permission denied/i.test(output) ? 'SSH отклонил вход' : 'туннель закрыт'));
      });
    });
  }
}
