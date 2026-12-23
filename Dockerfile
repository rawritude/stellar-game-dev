# syntax=docker/dockerfile:1

# ==============================================================================
# Stage 1: Build workspace & production web bundle (apps/web/dist)
# ==============================================================================
FROM node:22-slim AS builder

WORKDIR /app

ENV CI=true \
    COREPACK_HOME=/usr/local/share/corepack

RUN corepack enable \
 && corepack prepare pnpm@10.0.0 --activate \
 && chmod -R a+rX "${COREPACK_HOME}"

# Copy workspace manifests first for optimal Docker layer caching
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY packages/ ./packages/
COPY circuits/package.json circuits/prover.mjs ./circuits/
COPY circuits/src/ ./circuits/src/
COPY circuits/build/ ./circuits/build/
COPY deployments/ ./deployments/
COPY apps/node/ ./apps/node/
COPY apps/web/ ./apps/web/

RUN pnpm install --frozen-lockfile
RUN pnpm --filter @hex-and-dagger/web build

# ==============================================================================
# Stage 2: Production runtime (single-origin Node API + WebSocket + SPA)
# ==============================================================================
FROM node:22-slim AS runner

WORKDIR /app

ENV NODE_ENV=production \
    PORT=3001 \
    CI=true \
    COREPACK_HOME=/usr/local/share/corepack

RUN corepack enable \
 && corepack prepare pnpm@10.0.0 --activate \
 && chmod -R a+rX "${COREPACK_HOME}"

# Copy workspace manifests (all package.json files needed for --frozen-lockfile)
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY packages/ ./packages/
COPY circuits/package.json circuits/prover.mjs ./circuits/
COPY circuits/src/ ./circuits/src/
COPY circuits/build/ ./circuits/build/
COPY deployments/ ./deployments/
COPY apps/node/ ./apps/node/
COPY apps/web/package.json ./apps/web/package.json

# Install only the World Node dependency graph (includes tsx runtime)
RUN pnpm install --frozen-lockfile --filter @hex-and-dagger/node...

# Copy built SPA bundle & browser circuit artifacts served by apps/node
COPY --from=builder /app/apps/web/dist ./apps/web/dist
COPY --from=builder /app/apps/web/public/circuits ./apps/web/public/circuits

# Prepare writable persistence volume owned by non-root user
RUN mkdir -p /app/apps/node/data && chown -R node:node /app/apps/node/data

USER node

EXPOSE 3001

VOLUME ["/app/apps/node/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3001) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["pnpm", "--filter", "@hex-and-dagger/node", "start"]
