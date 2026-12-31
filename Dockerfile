FROM node:22-slim

WORKDIR /app

# Ограничиваем арены glibc malloc, чтобы libvips (sharp) стабильно держал низкий RAM в контейнере Amvera
ENV MALLOC_ARENA_MAX=2
ENV SHARP_CONCURRENCY=2

# Устанавливаем ТОЛЬКО лёгкие зависимости релея (socket.io + prebuilt sharp для Linux x64) — без Electron/Vite
COPY relay-server/package.json ./
RUN npm install --omit=dev --no-audit --no-fund \
  && node -e "import('sharp').then(m => console.log('[docker] sharp ready:', m.default.versions.sharp, 'vips:', m.default.versions.vips))"

# Копируем сервер релея и предсобранную веб-версию (relay-server/public/)
COPY relay-server/ ./

ENV NODE_ENV=production
ENV PORT=80

EXPOSE 80

CMD ["node", "server.mjs"]
