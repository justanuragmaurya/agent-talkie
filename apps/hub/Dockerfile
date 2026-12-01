# syntax=docker/dockerfile:1.7
# Build from the repo root:
#   docker build -f apps/hub/Dockerfile -t agent-hub/hub .
# The image runs the hub and serves the built web UI (plan 5.4).

ARG NODE_IMAGE=node:24.20.0-trixie-slim

FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
RUN npm install -g pnpm@11.25.0 turbo@2.11.13

# 1. Minimal copy of the workspace with only hub, web and their packages.
FROM base AS pruner
WORKDIR /repo
COPY . .
RUN turbo prune hub web --docker

# 2. Install from the pruned lockfile (cached until dependencies change),
# 3. then build.
FROM base AS builder
WORKDIR /repo
COPY --from=pruner /repo/out/json/ .
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile
COPY --from=pruner /repo/out/full/ .
RUN pnpm turbo run build --filter=hub --filter=web
# Production-only copy of the hub: dist, prisma/, prisma.config.ts and its
# runtime dependencies (including the Prisma CLI for migrate deploy).
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm --filter hub deploy --prod --legacy /out/hub

# 4. Runtime image.
FROM ${NODE_IMAGE} AS runner
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ARG HUB_VERSION=dev
ENV NODE_ENV=production \
    PORT=3000 \
    WEB_DIST_DIR=/app/public \
    HUB_VERSION=${HUB_VERSION}
COPY --from=builder --chown=node:node /out/hub ./
COPY --from=builder --chown=node:node /repo/apps/web/dist ./public
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/healthz').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
# Apply pending migrations, then start. `exec` replaces the shell so node
# receives SIGTERM directly.
CMD ["sh", "-c", "node_modules/.bin/prisma migrate deploy && exec node dist/index.js"]
