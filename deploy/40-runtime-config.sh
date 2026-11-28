#!/bin/sh
# Runs from the nginx image entrypoint before nginx starts. Writes the runtime config the
# browser app reads from /config.json, so one image works for any domain / OAuth client.
set -eu

CONFIG_FILE=/usr/share/nginx/html/config.json
NGINX_CONF=/etc/nginx/conf.d/default.conf

# Port nginx listens on inside the container (default 80).
port="${PORT:-80}"
case "$port" in
  '' | *[!0-9]*) echo "whereibeen: invalid PORT '$port', using 80"; port=80 ;;
esac
if [ "$port" != 80 ]; then
  sed -i "s/^\([[:space:]]*listen[[:space:]]*\)[0-9]*;/\1$port;/" "$NGINX_CONF"
fi
echo "whereibeen: listening on port $port"

json_escape() {
  printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'
}

client_id="${GOOGLE_CLIENT_ID:-}"
redirect_uri="${GOOGLE_REDIRECT_URI:-}"
printf '{"googleClientId":"%s","googleRedirectUri":"%s"}\n' "$(json_escape "$client_id")" "$(json_escape "$redirect_uri")" > "$CONFIG_FILE"

if [ -n "$client_id" ]; then
  if [ -n "$redirect_uri" ]; then
    echo "whereibeen: Google sign-in enabled (redirect flow, callback $redirect_uri)"
  else
    echo "whereibeen: Google sign-in enabled (pop-up flow)"
  fi
else
  echo "whereibeen: GOOGLE_CLIENT_ID not set - Google sign-in disabled (demo, Timeline import and manual entry still work)"
fi
