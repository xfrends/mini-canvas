#!/usr/bin/env bash
# Update Mini Canvas on a server (set up as in DEPLOY.md) with a build made on this computer.
#
# The build is made here because Astro's compiler needs a processor with newer instructions than
# some virtual servers offer: there `npm run build` stops with "Illegal instruction".
#
#   scripts/deploy.sh user@canvas.example.com     # any address or name that `ssh` knows
#
# Deploys the commit that is checked out: it must be the pushed main, without local changes.
# Nothing is touched while a chat or a video is running there. If the new version does not answer
# after the restart, the version from before is put back.
#
# Needs: ssh with a key, and on the server a user with sudo that asks for no password.
# Other than DEPLOY.md? Set APP_USER (canvas), APP_DIR (/home/canvas/mini-canvas), SERVICE
# (mini-canvas) or PORT (4321).
set -euo pipefail

[ $# -eq 1 ] || { echo "Usage: scripts/deploy.sh user@server" >&2; exit 2; }
SERVER=$1
APP_USER=${APP_USER:-canvas}
APP_DIR=${APP_DIR:-/home/$APP_USER/mini-canvas}
SERVICE=${SERVICE:-mini-canvas}
PORT=${PORT:-4321}

fail() { echo "deploy: $*" >&2; exit 1; }
cd "$(dirname "$0")/.."

[ -z "$(git status --porcelain)" ] || fail "there are changes that are not committed."
git fetch --quiet origin main
COMMIT=$(git rev-parse HEAD)
[ "$COMMIT" = "$(git rev-parse origin/main)" ] || fail "this is not the pushed main; check out main, then pull or push."

echo "Building ${COMMIT:0:7} ..."
OUT=node_modules/.cache/deploy
rm -rf "$OUT"
log=$(npx astro build --outDir "$OUT/dist" 2>&1) || { echo "$log" >&2; fail "the build failed; the server was not touched."; }
[ -f "$OUT/dist/server/entry.mjs" ] || fail "the build has no server; the server was not touched."

echo "Uploading to $SERVER ..."
UPLOAD=$(ssh "$SERVER" mktemp /tmp/mini-canvas-build.XXXXXX)
tar -C "$OUT" -czf - dist | ssh "$SERVER" "cat > '$UPLOAD'"

# What runs on the server. It is read in full before it starts (main at the end), as it comes in over ssh.
ssh "$SERVER" "sudo bash -s -- $(printf '%q ' "$UPLOAD" "$COMMIT" "$APP_USER" "$APP_DIR" "$SERVICE" "$PORT")" <<'REMOTE'
set -euo pipefail
main() {
  UPLOAD=$1 COMMIT=$2 APP_USER=$3 APP_DIR=$4 SERVICE=$5 PORT=$6
  NEW=$APP_DIR/dist.new PREVIOUS=$APP_DIR/dist.previous
  before='' swapped=''
  trap finish EXIT

  exec 9> "/run/lock/$SERVICE-deploy.lock"
  flock -n 9 || stop "another deploy is running."
  [ -z "$(as_app git status --porcelain --untracked-files=no)" ] || stop "files were changed in $APP_DIR on the server."
  idle

  rm -rf "$NEW"
  as_app mkdir "$NEW"
  as_app tar -xz --strip-components=1 -C "$NEW" < "$UPLOAD"

  before=$(as_app git rev-parse HEAD)
  as_app git fetch --quiet origin main
  as_app git merge --quiet --ff-only "$COMMIT"
  packages "$before" "$COMMIT"

  idle # installing packages can take a while
  rm -rf "$PREVIOUS"
  swapped=yes
  [ ! -d "$APP_DIR/dist" ] || mv "$APP_DIR/dist" "$PREVIOUS"
  mv "$NEW" "$APP_DIR/dist"
  systemctl restart "$SERVICE"
  answers || stop "the new version does not answer."
  before=''
  echo "Live: ${COMMIT:0:7}. The build from before is in $PREVIOUS."
}

stop() { echo "deploy: $*" >&2; exit 1; }
# </dev/null: this script itself comes in over stdin. Only tar reads something else.
as_app() {
  if [ "$1" = tar ]; then (cd "$APP_DIR" && sudo -H -u "$APP_USER" "$@")
  else (cd "$APP_DIR" && sudo -H -u "$APP_USER" "$@" < /dev/null); fi
}

# Agents and ffmpeg run as children of the service; a restart would end them.
idle() {
  local pid
  pid=$(systemctl show -p MainPID --value "$SERVICE")
  if [ "${pid:-0}" != 0 ] && pgrep -P "$pid" > /dev/null; then stop "a chat or a video is running there. Try again when it is done."; fi
}

packages() {
  if ! as_app git diff --quiet "$1" "$2" -- package.json package-lock.json; then
    echo "Installing packages ..."
    as_app npm ci --no-audit --no-fund
  fi
}

answers() {
  local code
  for _ in $(seq 20); do
    code=$(curl -s -m 5 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/login" || true)
    case $code in 200 | 30?) return 0 ;; esac
    sleep 1
  done
  return 1
}

# Always runs at the end. `before` is still set when the update did not get through.
finish() {
  local status=$?
  trap - EXIT
  set +e
  rm -rf "$UPLOAD" "$NEW"
  if [ -n "$before" ]; then
    echo "Putting back ${before:0:7} ..." >&2
    [ -z "$swapped" ] || journalctl -u "$SERVICE" -n 20 --no-pager >&2
    as_app git reset --quiet --keep "$before"
    packages "$COMMIT" "$before"
    if [ -n "$swapped" ]; then
      if [ -d "$PREVIOUS" ]; then rm -rf "$APP_DIR/dist"; mv "$PREVIOUS" "$APP_DIR/dist"; fi
      systemctl restart "$SERVICE"
      if answers; then echo "The version from before is running again." >&2; else echo "The version from before does not answer either: see journalctl -u $SERVICE" >&2; fi
    fi
    [ "$status" -ne 0 ] || status=1
  fi
  exit "$status"
}

main "$@"
REMOTE
