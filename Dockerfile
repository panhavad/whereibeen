# syntax=docker/dockerfile:1.7

# ---------------------------------------------------------------- build stage
FROM node:24-alpine AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY . .

# Version info shown in the app (login page, footer, menu, About). Pass these as build
# args; the .git folder is not part of the build context.
ARG APP_VERSION=""
ARG GIT_SHA=""
ARG BUILD_NUMBER=""
ARG BUILD_DATE=""
ENV APP_VERSION=$APP_VERSION \
    GIT_SHA=$GIT_SHA \
    BUILD_NUMBER=$BUILD_NUMBER \
    BUILD_DATE=$BUILD_DATE

# Unit tests + security checks gate the build: a failing commit never produces an image.
RUN npm test && npm run audit && npm run build

# -------------------------------------------------------------- runtime stage
# Same base image as the build stage; the server only uses Node built-ins (http, sqlite,
# crypto), so no node_modules are shipped.
FROM node:24-alpine AS runtime

ARG APP_VERSION=""
ARG GIT_SHA=""
ARG BUILD_DATE=""
LABEL org.opencontainers.image.title="WhereIBeen" \
      org.opencontainers.image.description="Animated travel globe built from Gmail flight confirmations and Google Maps Timeline" \
      org.opencontainers.image.version="$APP_VERSION" \
      org.opencontainers.image.revision="$GIT_SHA" \
      org.opencontainers.image.created="$BUILD_DATE" \
      org.opencontainers.image.licenses="MIT"

WORKDIR /app
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/server ./server
COPY --from=build /app/dist ./dist

# Accounts database and encryption key live in /data (mount a volume to keep them).
RUN mkdir -p /data && chown node:node /data

# PORT: port the server listens on inside the container (default 80).
# Google OAuth settings are normally saved by an administrator in Settings; the env vars
# below are only defaults until then.
ENV NODE_ENV=production \
    PORT=80 \
    DATA_DIR=/data \
    TRUST_PROXY=true \
    GOOGLE_CLIENT_ID="" \
    GOOGLE_CLIENT_SECRET="" \
    GOOGLE_REDIRECT_URI=""

USER node
VOLUME ["/data"]
EXPOSE 80

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT:-80}/api/health" >/dev/null || exit 1

CMD ["node", "--disable-warning=ExperimentalWarning", "server/index.js"]
