# syntax=docker/dockerfile:1
#
# One Dockerfile, two images (build with --target):
#   api  the Express API and its background workers (rank checks, reports)
#   web  nginx serving the built React app and forwarding /api to the API (one origin)
#
# compose.yaml builds both. See decision 019 in docs/decisions.md.

ARG NODE_VERSION=24

# --- Dependencies for the API: only the server and shared workspaces -------------------------
FROM node:${NODE_VERSION}-slim AS api-deps
WORKDIR /app
# mongodb-memory-server (a test-only dependency) would download a MongoDB binary at install time.
ENV MONGOMS_DISABLE_POSTINSTALL=1
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY client/package.json client/
COPY action/package.json action/
# Exact versions from the lockfile. Dev dependencies are included on purpose: the server runs
# its TypeScript through tsx (a root dev dependency), exactly like `npm start -w server`.
RUN npm ci --workspace=server --workspace=shared --include-workspace-root --no-audit --no-fund

# --- API image ---------------------------------------------------------------------------------
FROM node:${NODE_VERSION}-slim AS api
ENV NODE_ENV=production
WORKDIR /app
COPY --from=api-deps /app/node_modules ./node_modules
COPY package.json tsconfig.base.json ./
COPY shared ./shared
COPY server/package.json server/tsconfig.json ./server/
COPY server/src ./server/src
WORKDIR /app/server
# Never run as root inside the container.
USER node
EXPOSE 4000
# `node --import tsx` runs in this process (no wrapper process), so SIGTERM from `docker stop`
# reaches the server's own handler and it shuts down gracefully.
CMD ["node", "--import", "tsx", "src/index.ts"]

# --- Build the web client ----------------------------------------------------------------------
FROM node:${NODE_VERSION}-slim AS web-build
WORKDIR /app
ENV MONGOMS_DISABLE_POSTINSTALL=1
COPY package.json package-lock.json tsconfig.base.json ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY client/package.json client/
COPY action/package.json action/
RUN npm ci --workspace=client --workspace=shared --include-workspace-root --no-audit --no-fund
COPY shared ./shared
COPY client ./client
# Type-checks, then builds static files into client/dist.
RUN npm run build -w client

# --- Web image: static files + reverse proxy ---------------------------------------------------
FROM nginx:1.29-alpine AS web
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=web-build /app/client/dist /usr/share/nginx/html
EXPOSE 80
