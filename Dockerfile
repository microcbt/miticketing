FROM node:24-slim AS frontend-build

WORKDIR /app

COPY package.json package-lock.json ./
COPY backend/package.json ./backend/
COPY frontend/package.json ./frontend/

RUN npm ci

COPY frontend ./frontend

ARG VITE_API_ORIGIN=
ARG VITE_MAPBOX_ACCESS_TOKEN=
ARG VITE_POSTHOG_KEY=
ARG VITE_POSTHOG_HOST=
ENV VITE_API_ORIGIN=${VITE_API_ORIGIN}
ENV VITE_MAPBOX_ACCESS_TOKEN=${VITE_MAPBOX_ACCESS_TOKEN}
ENV VITE_POSTHOG_KEY=${VITE_POSTHOG_KEY}
ENV VITE_POSTHOG_HOST=${VITE_POSTHOG_HOST}

RUN npm --workspace frontend run build

FROM node:24-slim AS runtime

WORKDIR /app

COPY package.json package-lock.json ./
COPY backend/package.json ./backend/
COPY frontend/package.json ./frontend/

RUN npm ci --workspace backend --omit=dev \
  && mkdir -p /app/uploads \
  && chown -R node:node /app

COPY --chown=node:node backend ./backend
COPY --from=frontend-build --chown=node:node /app/frontend/dist ./frontend/dist

ENV NODE_ENV=production
ENV ENVIRONMENT=production
ENV PORT=8000

USER node
EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 8000) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["node", "backend/scripts/start-web.js"]
