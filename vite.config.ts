import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function resolveBuildId(): string {
  const envExplicit = (process.env.VITE_BUILD_ID || '').trim();
  if (envExplicit) {
    return envExplicit.slice(0, 7);
  }
  try {
    // Игнорируем чисто-артефактные коммиты relay-server/public, чтобы .exe, Amvera и GitHub Pages имели 100% единый __BUILD_ID__
    const sourceSha = execSync('git log -n 1 --format=%h -- . ":(exclude)relay-server/public"', {
      cwd: __dirname,
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf8',
    }).trim();
    if (sourceSha) {
      return sourceSha.slice(0, 7);
    }
  } catch {
    // fallback ниже
  }
  const ghSha = (process.env.GITHUB_SHA || '').trim();
  if (ghSha) {
    return ghSha.slice(0, 7);
  }
  try {
    const sha = execSync('git rev-parse --short=7 HEAD', {
      cwd: __dirname,
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf8',
    }).trim();
    if (sha) {
      return sha;
    }
  } catch {
    // Вне git-репозитория используем компактную метку времени
  }
  return Date.now().toString(36).slice(-7);
}

const buildId = resolveBuildId();

function generateVersionJsonPlugin(currentBuildId: string): Plugin {
  const payload = JSON.stringify({ buildId: currentBuildId }, null, 2) + '\n';
  let resolvedOutDir = path.resolve(__dirname, 'dist');
  return {
    name: 'fc27-version-json',
    configResolved(config) {
      resolvedOutDir = path.resolve(config.root, config.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use('/version.json', (_req, res) => {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.end(payload);
      });
    },
    writeBundle() {
      fs.mkdirSync(resolvedOutDir, { recursive: true });
      fs.writeFileSync(path.join(resolvedOutDir, 'version.json'), payload, 'utf8');
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), generateVersionJsonPlugin(buildId)],
  define: {
    __BUILD_ID__: JSON.stringify(buildId),
  },
  resolve: {
    alias: {
      '@shared': path.resolve(__dirname, 'shared'),
      '@src': path.resolve(__dirname, 'src'),
    },
  },
  server: {
    port: 5173,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('@supabase')) return 'vendor-supabase';
          if (id.includes('socket.io-client') || id.includes('engine.io-client')) return 'vendor-socketio';
          if (id.includes('lucide-react')) return 'vendor-icons';
          if (id.includes('react-dom') || id.includes('react/') || id.includes('scheduler')) return 'vendor-react';
          return undefined;
        },
      },
    },
  },
});
