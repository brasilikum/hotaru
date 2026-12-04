# syntax=docker/dockerfile:1
# hotaru.rocks: the static site in apps/site, served by Caddy.
# Build context is the repository root:
#   docker build -f apps/site/Dockerfile .
# apps/site/Dockerfile.dockerignore keeps the context small (BuildKit reads it instead of the
# root .dockerignore, which leaves out docs/ and *.md for the app image).

ARG NODE_VERSION=26

# --- Build: Node and pnpm, install only the site's dependencies, build to dist ---
FROM node:${NODE_VERSION}-bookworm-slim AS build
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
# Node 25+ ships without corepack, so pnpm comes from npm, pinned by packageManager.
RUN npm install -g "$(node -p "require('./package.json').packageManager")"
COPY apps/site/package.json apps/site/
RUN --mount=type=cache,id=pnpm-site,target=/root/.local/share/pnpm/store \
	pnpm install --frozen-lockfile --filter ./apps/site...

# What the build reads outside apps/site: the docs, the changelog and the app's design tokens.
COPY docs docs
COPY CHANGELOG.md CHANGELOG.md
COPY apps/web/src/lib/styles/tokens.css apps/web/src/lib/styles/tokens.css
COPY apps/site apps/site

# Analytics is off unless both are set. Coolify passes build variables as build args.
ARG PUBLIC_UMAMI_SRC=""
ARG PUBLIC_UMAMI_WEBSITE_ID=""
ENV PUBLIC_UMAMI_SRC=${PUBLIC_UMAMI_SRC} \
	PUBLIC_UMAMI_WEBSITE_ID=${PUBLIC_UMAMI_WEBSITE_ID}
# No .git here: the changelog page is built from CHANGELOG.md, not from the history.
RUN test -f docs/self-hosting.md || { echo "docs/ is missing from the build context" >&2; exit 1; } \
	&& pnpm --filter ./apps/site build \
	&& node apps/site/docker/precompress.mjs apps/site/dist

# --- Serve: Caddy with the static files ---
FROM caddy:2-alpine
ARG PUBLIC_UMAMI_SRC=""
COPY apps/site/docker/Caddyfile /etc/caddy/Caddyfile
# The Content-Security-Policy allows the Umami host the build was made with, and nothing else.
RUN origin="$(printf '%s' "$PUBLIC_UMAMI_SRC" | sed -nE 's#^(https?://[^/]+).*#\1#p')" \
	&& sed -i "s#__UMAMI_ORIGIN__#${origin}#g" /etc/caddy/Caddyfile \
	&& caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
COPY --from=build /app/apps/site/dist /srv
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
	CMD wget -q --spider http://127.0.0.1/ || exit 1
