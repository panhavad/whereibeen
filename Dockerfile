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
FROM nginxinc/nginx-unprivileged:1.29-alpine AS runtime

ARG APP_VERSION=""
ARG GIT_SHA=""
ARG BUILD_DATE=""
LABEL org.opencontainers.image.title="WhereIBeen" \
      org.opencontainers.image.description="Animated travel globe built from Gmail flight confirmations and Google Maps Timeline" \
      org.opencontainers.image.version="$APP_VERSION" \
      org.opencontainers.image.revision="$GIT_SHA" \
      org.opencontainers.image.created="$BUILD_DATE" \
      org.opencontainers.image.licenses="MIT"

COPY --chown=101:101 deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY deploy/security-headers.conf /etc/nginx/snippets/security-headers.conf
COPY deploy/40-runtime-config.sh /docker-entrypoint.d/40-runtime-config.sh
COPY --from=build /app/dist /usr/share/nginx/html

USER root
# Normalise line endings (repo may be checked out on Windows) and let the unprivileged
# nginx user write the runtime config file at start-up.
RUN sed -i 's/\r$//' /docker-entrypoint.d/40-runtime-config.sh \
 && chmod 755 /docker-entrypoint.d/40-runtime-config.sh \
 && touch /usr/share/nginx/html/config.json \
 && chown 101:101 /usr/share/nginx/html/config.json
USER 101

# Google OAuth settings are injected at runtime so one image works for any domain.
# PORT is the port nginx listens on inside the container (default 80).
ENV PORT=80 \
    GOOGLE_CLIENT_ID="" \
    GOOGLE_REDIRECT_URI=""
EXPOSE 80

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT:-80}/healthz" >/dev/null || exit 1
