# One image for the whole app: the container applies migrations, seeds default sources, and runs
# the API (web SSR + REST/RSS) and worker (collection, analysis, reports, backups) together.
# node:24-trixie-slim publishes linux/amd64 and linux/arm64 images (Raspberry Pi needs a 64-bit OS).
# Build arg NPM_REGISTRY switches the npm registry (e.g. https://registry.npmmirror.com in mainland China).
FROM node:24-trixie-slim AS base
WORKDIR /app
# pg_dump for optional backups (Debian's client matches PostgreSQL 17 in compose).
RUN apt-get update \
 && apt-get install -y --no-install-recommends postgresql-client ca-certificates \
 && rm -rf /var/lib/apt/lists/*

FROM base AS build
ARG NPM_REGISTRY=
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY packages/backend/package.json packages/backend/
COPY packages/contracts/package.json packages/contracts/
COPY industry/package.json industry/
COPY site/package.json site/
COPY modules/radar/package.json modules/radar/
RUN npm ci --no-audit --no-fund ${NPM_REGISTRY:+--registry=$NPM_REGISTRY}
COPY . .
RUN npm run build -w @aihot/web && npm prune --omit=dev --no-audit --no-fund

FROM base
ENV NODE_ENV=production \
    API_HOST=0.0.0.0 \
    API_PORT=3000 \
    AIHOT_DATA_DIR=/data \
    COLLECT_ENABLED=true \
    MODEL_CALLS_ENABLED=true \
    DATABASE_URL=postgres://mrr:mrr@postgres:5432/mrr \
    DATABASE_POOL_MAX=6 \
    NODE_OPTIONS=--max-old-space-size=384
COPY --from=build --chown=node:node /app /app
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 3000
CMD ["node", "scripts/start.ts"]
