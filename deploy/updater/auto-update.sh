#!/bin/sh
# Watches a git checkout and redeploys the `web` service whenever HEAD changes:
#  - new commits pushed to the git repository at GIT_URL (fetched and fast-forwarded when
#    FETCH_REMOTE=true; falls back to the checkout's `origin` remote when GIT_URL is empty)
#  - commits made directly in the mounted checkout
# Private repositories authenticate with GIT_USERNAME + GIT_TOKEN (a personal access token).
# The token is handed to git through a credential helper; it is never written to disk,
# stored in the checkout's git config, or printed in logs.
# A failed build (including failing tests) leaves the running version untouched.
set -u

REPO_DIR=${REPO_DIR:-/repo}
COMPOSE_FILE_NAME=${COMPOSE_FILE_NAME:-docker-compose.yml}
SERVICE=${SERVICE:-web}
BRANCH=${BRANCH:-main}
INTERVAL=${INTERVAL:-30}
FETCH_REMOTE=${FETCH_REMOTE:-true}
STATE_FILE=${STATE_FILE:-/state/deployed-sha}
GIT_URL=${GIT_URL:-}
GIT_USERNAME=${GIT_USERNAME:-}
GIT_TOKEN=${GIT_TOKEN:-}
TRACKING_REF="refs/remotes/auto-update/$BRANCH"

# Read by the credential helper below (a child process of git).
WIB_GIT_USERNAME=${GIT_USERNAME:-x-access-token}
WIB_GIT_TOKEN=$GIT_TOKEN
export WIB_GIT_USERNAME WIB_GIT_TOKEN
unset GIT_USERNAME GIT_TOKEN
export GIT_TERMINAL_PROMPT=0

log() { echo "[updater $(date -u +%Y-%m-%dT%H:%M:%SZ)] $*"; }
# Hide credentials embedded in URLs (https://user:token@host/...).
redact() { sed -e 's#://[^/@[:space:]]*@#://***@#g'; }

mkdir -p "$(dirname "$STATE_FILE")"

if [ ! -d "$REPO_DIR/.git" ]; then
  log "ERROR: $REPO_DIR is not a git repository (clone the repo and mount the checkout at $REPO_DIR)"
  exit 1
fi

# Run git as the owner of the checkout so fetches/fast-forwards never leave root-owned
# files behind in the host's working copy.
OWNER=$(stat -c '%u:%g' "$REPO_DIR")
g() { su-exec "$OWNER" env HOME=/tmp git -c safe.directory="$REPO_DIR" -C "$REPO_DIR" "$@"; }

# git with credentials: the empty helper drops any inherited helpers, the second one answers
# from the environment only when a token is configured.
if [ -n "$WIB_GIT_TOKEN" ]; then
  # shellcheck disable=SC2016 # expanded by the helper shell, not here
  gauth() { g -c credential.helper= -c 'credential.helper=!f() { test "$1" = get || exit 0; echo "username=$WIB_GIT_USERNAME"; echo "password=$WIB_GIT_TOKEN"; }; f' "$@"; }
else
  gauth() { g "$@"; }
fi

if [ -n "$GIT_URL" ]; then
  SOURCE=$GIT_URL
else
  SOURCE=origin
fi

deploy() {
  sha=$(g rev-parse HEAD)
  APP_VERSION=$(sed -n 's/^[[:space:]]*"version":[[:space:]]*"\([^"]*\)".*/\1/p' "$REPO_DIR/package.json" | head -n 1)
  BUILD_NUMBER=$(g rev-list --count HEAD)
  BUILD_DATE=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  GIT_SHA=$sha
  export APP_VERSION BUILD_NUMBER BUILD_DATE GIT_SHA

  log "Deploying v$APP_VERSION build $BUILD_NUMBER ($(echo "$sha" | cut -c1-7)): $(g log -1 --format=%s)"
  if docker compose --project-directory "$REPO_DIR" -f "$REPO_DIR/$COMPOSE_FILE_NAME" up -d --build --no-deps "$SERVICE"; then
    echo "$sha" > "$STATE_FILE"
    docker image prune -f >/dev/null 2>&1 || true
    log "Live: v$APP_VERSION build $BUILD_NUMBER"
  else
    log "Build or deploy failed - the previous version keeps running. Will retry on the next commit."
    # Remember the failed SHA so we don't rebuild it in a loop.
    echo "$sha" > "$STATE_FILE"
  fi
}

fetch_updates() {
  if [ "$SOURCE" = origin ] && [ -z "$(g remote)" ]; then
    return
  fi
  if ! out=$(gauth fetch --quiet --no-tags "$SOURCE" "+refs/heads/$BRANCH:$TRACKING_REF" 2>&1); then
    log "git fetch from $(echo "$SOURCE" | redact) failed - checking local commits only: $(echo "$out" | redact | tail -n 1)"
    return
  fi
  if [ "$(g rev-parse HEAD)" != "$(g rev-parse "$TRACKING_REF")" ]; then
    if g merge-base --is-ancestor HEAD "$TRACKING_REF"; then
      log "New commits on $BRANCH - fast-forwarding"
      g merge --ff-only --quiet "$TRACKING_REF" || log "Fast-forward failed (local changes?)"
    fi
  fi
}

auth_mode=anonymous
[ -n "$WIB_GIT_TOKEN" ] && auth_mode="token as $WIB_GIT_USERNAME"
log "Watching $REPO_DIR (branch $BRANCH, every ${INTERVAL}s, fetch: $FETCH_REMOTE from $(echo "$SOURCE" | redact), auth: $auth_mode)"
while true; do
  [ "$FETCH_REMOTE" = "true" ] && fetch_updates

  head=$(g rev-parse HEAD 2>/dev/null || echo "")
  deployed=$(cat "$STATE_FILE" 2>/dev/null || echo "")
  if [ -n "$head" ] && [ "$head" != "$deployed" ]; then
    deploy
  fi
  sleep "$INTERVAL"
done
