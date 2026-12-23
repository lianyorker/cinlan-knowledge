# syntax=docker/dockerfile:1.7
# Multi-arch production image for Cinlan Memory Hub (linux/amd64 & linux/arm64)

FROM node:24-slim AS builder
WORKDIR /app

RUN corepack enable && corepack prepare pnpm@10.33.0 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/sdk/package.json packages/sdk/
COPY packages/core/package.json packages/core/
COPY packages/mcp/package.json packages/mcp/
COPY packages/hub/package.json packages/hub/
COPY packages/cli/package.json packages/cli/
COPY packages/panel/package.json packages/panel/

RUN pnpm install --frozen-lockfile

COPY packages ./packages
COPY agents ./agents
COPY scripts ./scripts

RUN pnpm -r build && node scripts/pack-ck.mjs

FROM node:24-slim AS runtime
WORKDIR /app

ENV NODE_ENV=production \
    CK_CONFIG=/data/hub.json \
    CK_DATA_DIR=/data

RUN corepack enable && corepack prepare pnpm@10.33.0 --activate \
    && mkdir -p /data /data/dl /data/backups \
    && chown -R node:node /data /app

COPY --from=builder --chown=node:node /app/package.json /app/pnpm-lock.yaml /app/pnpm-workspace.yaml ./
COPY --from=builder --chown=node:node /app/packages/sdk/package.json ./packages/sdk/
COPY --from=builder --chown=node:node /app/packages/core/package.json ./packages/core/
COPY --from=builder --chown=node:node /app/packages/mcp/package.json ./packages/mcp/
COPY --from=builder --chown=node:node /app/packages/hub/package.json ./packages/hub/
COPY --from=builder --chown=node:node /app/packages/cli/package.json ./packages/cli/
COPY --from=builder --chown=node:node /app/packages/panel/package.json ./packages/panel/

RUN pnpm install --frozen-lockfile --prod

COPY --from=builder --chown=node:node /app/packages/sdk/lib ./packages/sdk/lib
COPY --from=builder --chown=node:node /app/packages/core/lib ./packages/core/lib
COPY --from=builder --chown=node:node /app/packages/mcp/lib ./packages/mcp/lib
COPY --from=builder --chown=node:node /app/packages/hub/lib ./packages/hub/lib
COPY --from=builder --chown=node:node /app/packages/cli/lib ./packages/cli/lib
COPY --from=builder --chown=node:node /app/packages/cli/agents ./packages/cli/agents
COPY --from=builder --chown=node:node /app/packages/panel/dist ./packages/panel/dist
COPY --from=builder --chown=node:node /app/dist/ck.tgz /data/dl/ck.tgz

USER node
EXPOSE 8424
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8424/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["node", "/app/packages/hub/lib/bin.js"]
CMD ["serve", "--config", "/data/hub.json"]
