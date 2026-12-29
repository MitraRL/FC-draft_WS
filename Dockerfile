FROM node:22-alpine

WORKDIR /app

# Устанавливаем ТОЛЬКО лёгкие зависимости релея (socket.io) — без Electron/Vite
COPY relay-server/package.json ./
RUN npm install --omit=dev --no-audit --no-fund

# Копируем сервер релея и предсобранную веб-версию (relay-server/public/)
COPY relay-server/ ./

ENV NODE_ENV=production
ENV PORT=80

EXPOSE 80

CMD ["node", "server.mjs"]
