FROM node:24-slim

WORKDIR /app

COPY package.json package-lock.json ./
COPY backend/package.json ./backend/
COPY frontend/package.json ./frontend/

RUN npm ci --workspace backend --omit=dev

COPY backend ./backend

ENV ENVIRONMENT=production
EXPOSE 8000

CMD ["node", "backend/scripts/start-web.js"]
