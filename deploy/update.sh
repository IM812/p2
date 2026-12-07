#!/usr/bin/env bash
# Pulls new commits from main, restarts the Worker when the code changed, and keeps the panel (Next.js behind Caddy) deployed.
# Run by telegram-worker-update.timer every 5 minutes; safe to run by hand: sudo /opt/telegram-parser/deploy/update.sh
# To keep a host Worker-only, create the file /etc/telegram-parser-no-panel.
# On a node (/etc/telegram-parser-node, created by install-node.sh) it restarts the node agent instead: no migrations, no panel.
set -euo pipefail

APP_DIR=/opt/telegram-parser
BRANCH=${BRANCH:-main}
PANEL_FAILED_MARK=/var/tmp/telegram-panel-failed-commit
as_app() { sudo -u tgworker -H bash -c "cd $APP_DIR && $*"; }

# Installs the panel and Caddy when missing, then rebuilds and restarts the panel. Returns non-zero on any failure.
deploy_panel() {
  local first_install=0
  if ! systemctl cat telegram-panel.service >/dev/null 2>&1; then
    first_install=1
    cp "$APP_DIR/deploy/telegram-panel.service" /etc/systemd/system/telegram-panel.service || return 1
    systemctl daemon-reload || return 1
    systemctl enable telegram-panel.service >/dev/null 2>&1 || return 1
  elif ! cmp -s "$APP_DIR/deploy/telegram-panel.service" /etc/systemd/system/telegram-panel.service; then
    cp "$APP_DIR/deploy/telegram-panel.service" /etc/systemd/system/telegram-panel.service || return 1
    systemctl daemon-reload || return 1
  fi

  # Next reads .env itself; sourcing it in bash breaks on values with shell characters such as ")" in a password.
  as_app "COREPACK_ENABLE_DOWNLOAD_PROMPT=0 NODE_OPTIONS=--max-old-space-size=1536 pnpm exec next build" || return 1
  systemctl restart telegram-panel.service || return 1
  echo "[update] panel rebuilt and restarted"

  if ! command -v caddy >/dev/null 2>&1; then
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq caddy || return 1
  fi
  if ! cmp -s "$APP_DIR/deploy/Caddyfile" /etc/caddy/Caddyfile || [ "$first_install" -eq 1 ]; then
    cp "$APP_DIR/deploy/Caddyfile" /etc/caddy/Caddyfile || return 1
    systemctl enable caddy >/dev/null 2>&1 || true
    systemctl restart caddy || return 1
    echo "[update] caddy configured"
  fi
}

run_panel_step() {
  [ -e /etc/telegram-parser-no-panel ] && return 0
  local sha
  sha=$(as_app "git rev-parse HEAD")
  # Do not retry a failed build for the same commit every 5 minutes.
  if [ -e "$PANEL_FAILED_MARK" ] && [ "$(cat "$PANEL_FAILED_MARK")" = "$sha" ]; then
    return 0
  fi
  if deploy_panel; then
    rm -f "$PANEL_FAILED_MARK"
  else
    echo "$sha" > "$PANEL_FAILED_MARK"
    echo "[update] panel deploy failed for $sha, the Worker is unaffected" >&2
  fi
}

if [ -e /etc/telegram-parser-node ]; then
  as_app "git fetch --quiet origin $BRANCH"
  [ "$(as_app "git rev-parse HEAD")" = "$(as_app "git rev-parse origin/$BRANCH")" ] && exit 0
  as_app "git reset --hard --quiet origin/$BRANCH"
  as_app "pnpm install --frozen-lockfile --reporter=silent"
  if ! cmp -s "$APP_DIR/deploy/telegram-node.service" /etc/systemd/system/telegram-node.service; then
    cp "$APP_DIR/deploy/telegram-node.service" /etc/systemd/system/telegram-node.service
    systemctl daemon-reload
  fi
  systemctl restart telegram-node
  echo "[update] node agent restarted on $(as_app "git log -1 --format=%h")"
  exit 0
fi

as_app "git fetch --quiet origin $BRANCH"
LOCAL=$(as_app "git rev-parse HEAD")
REMOTE=$(as_app "git rev-parse origin/$BRANCH")
if [ "$LOCAL" = "$REMOTE" ]; then
  # Nothing new, but the panel may still be missing on this host (first run after a migration).
  if [ ! -e /etc/telegram-parser-no-panel ] && ! systemctl is-active --quiet telegram-panel.service; then
    run_panel_step
  fi
  exit 0
fi

echo "[update] $LOCAL -> $REMOTE"
as_app "git reset --hard --quiet origin/$BRANCH"
as_app "pnpm install --frozen-lockfile --reporter=silent"
# Applies new SQL migrations; a failure is reported but must not keep the Worker on old code.
as_app "pnpm db:migrate" || echo "[update] db:migrate failed, check the logs" >&2
# The unit file may have changed together with the code.
if ! cmp -s "$APP_DIR/deploy/telegram-worker.service" /etc/systemd/system/telegram-worker.service; then
  cp "$APP_DIR/deploy/telegram-worker.service" /etc/systemd/system/telegram-worker.service
  systemctl daemon-reload
fi
systemctl restart telegram-worker
echo "[update] restarted on $(as_app "git log -1 --format=%h")"

# A failed panel step never touches the Worker, which has already been restarted above.
run_panel_step
