# syntax=docker/dockerfile:1

ARG NODE_VERSION=26
ARG LITESTREAM_VERSION=0.5.17

FROM litestream/litestream:${LITESTREAM_VERSION} AS litestream

# --- Base: Node with the pnpm version from package.json ---
FROM node:${NODE_VERSION}-bookworm-slim AS base
WORKDIR /app
# Native modules (better-sqlite3) compile here when no prebuilt binary fits.
RUN apt-get update \
	&& apt-get install -y --no-install-recommends python3 make g++ \
	&& rm -rf /var/lib/apt/lists/*
COPY package.json ./
RUN npm install -g "$(node -p "require('./package.json').packageManager")"

# --- Build: install everything, build the web app ---
FROM base AS build
COPY . .
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store \
	pnpm install --frozen-lockfile
RUN pnpm build

# --- Production dependencies: only what the server build imports at runtime ---
FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY apps/web/package.json apps/web/
COPY apps/cli/package.json apps/cli/
COPY apps/extension/package.json apps/extension/
COPY apps/site/package.json apps/site/
COPY packages/core/package.json packages/core/
COPY packages/sdk/package.json packages/sdk/
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store \
	pnpm install --prod --frozen-lockfile --filter "@hotaru/web..."

# --- Runtime: slim Node, non-root user, only what the server needs ---
FROM node:${NODE_VERSION}-bookworm-slim AS runtime
WORKDIR /app/apps/web
# ADDRESS_HEADER: Traefik (Coolify) sets X-Real-Ip to the client address; login rate limits use it.
# BODY_SIZE_LIMIT: an Inoreader OPML export with 1,000 feeds is ~450 KB; the default is 512 KB.
ENV NODE_ENV=production \
	PORT=3000 \
	DATABASE_PATH=/data/hotaru.db \
	DURABLE_DATABASE_PATH=/data/durable.db \
	ADDRESS_HEADER=x-real-ip \
	BODY_SIZE_LIMIT=5M
# curl: Coolify runs its health check with curl or wget inside the container.
RUN apt-get update \
	&& apt-get install -y --no-install-recommends curl ca-certificates \
	&& rm -rf /var/lib/apt/lists/* \
	&& mkdir -p /data && chown node:node /data
COPY --from=litestream /usr/local/bin/litestream /usr/local/bin/litestream
COPY litestream.yml /etc/litestream.yml
COPY --chmod=755 docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
COPY --from=deps --chown=node:node /app/node_modules /app/node_modules
COPY --from=deps --chown=node:node /app/apps/web/node_modules ./node_modules
COPY --from=build --chown=node:node /app/apps/web/package.json ./
COPY --from=build --chown=node:node /app/apps/web/build ./build
COPY --from=build --chown=node:node /app/apps/web/server ./server
# The admin CLI (packages/core/scripts/user.ts) runs from the sources; Node strips the types.
COPY --from=deps --chown=node:node /app/packages/core/node_modules /app/packages/core/node_modules
COPY --from=build --chown=node:node /app/packages/core/package.json /app/packages/core/
COPY --from=build --chown=node:node /app/packages/core/src /app/packages/core/src
COPY --from=build --chown=node:node /app/packages/core/scripts /app/packages/core/scripts
USER node
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
	CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
ENTRYPOINT ["docker-entrypoint.sh"]
