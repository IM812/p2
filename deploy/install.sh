#!/usr/bin/env bash
# One-shot setup of the always-on Telegram Worker on a clean Ubuntu 22.04/24.04 (or Debian 12) VPS.
#
#   curl -fsSL -H "Authorization: token <GITHUB_TOKEN>" \
#     https://raw.githubusercontent.com/IM812/parser/main/deploy/install.sh | sudo GITHUB_TOKEN=<GITHUB_TOKEN> bash
#
# Safe to run again: it keeps the existing .env and only updates code and services.
set -euo pipefail

REPO=${REPO:-IM812/parser}
BRANCH=${BRANCH:-main}
APP_DIR=/opt/telegram-parser
APP_USER=tgworker

say() { printf '\n\033[1;32m==> %s\033[0m\n' "$*"; }
die() { printf '\n\033[1;31m[ошибка] %s\033[0m\n' "$*" >&2; exit 1; }
ask() { # ask VAR "Вопрос" [secret]
  local __v
  if [ "${3:-}" = secret ]; then read -r -s -p "$2: " __v </dev/tty; echo; else read -r -p "$2: " __v </dev/tty; fi
  printf -v "$1" '%s' "$__v"
}

[ "$(id -u)" -eq 0 ] || die "Запустите через sudo."
[ -n "${GITHUB_TOKEN:-}" ] || ask GITHUB_TOKEN "GitHub токен с доступом на чтение к $REPO" secret
[ -n "$GITHUB_TOKEN" ] || die "Нужен GitHub токен: репозиторий приватный."

say "Системные пакеты"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq git curl ca-certificates >/dev/null

if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]; then
  say "Node.js 24"
  curl -fsSL https://deb.nodesource.com/setup_24.x | bash - >/dev/null
  apt-get install -y -qq nodejs >/dev/null
fi
corepack enable >/dev/null 2>&1 || npm install -g corepack >/dev/null && corepack enable
node -v

say "Пользователь и код"
id "$APP_USER" >/dev/null 2>&1 || useradd --system --create-home --home-dir "$APP_DIR" --shell /usr/sbin/nologin "$APP_USER"
as_app() { sudo -u "$APP_USER" -H bash -c "cd $APP_DIR && $*"; }
# The token lives only in the app user's git credential store (mode 600), used by the auto-update timer.
sudo -u "$APP_USER" -H git config --global credential.helper store
printf 'https://x-access-token:%s@github.com\n' "$GITHUB_TOKEN" | sudo -u "$APP_USER" -H tee "$APP_DIR/.git-credentials" >/dev/null
chmod 600 "$APP_DIR/.git-credentials"
if [ ! -d "$APP_DIR/.git" ]; then
  as_app "git init -q && git remote add origin https://github.com/$REPO.git"
fi
as_app "git fetch -q origin $BRANCH && git reset -q --hard origin/$BRANCH"
as_app "COREPACK_ENABLE_DOWNLOAD_PROMPT=0 pnpm install --frozen-lockfile --reporter=silent"

if [ ! -f "$APP_DIR/.env" ]; then
  say "Настройки (возьмите значения в v0 → Settings → Vars)"
  ask DATABASE_URL "DATABASE_URL (как в Vercel)" secret
  ask DATABASE_SSL_SERVERNAME "DATABASE_SSL_SERVERNAME (xxxxxxxx.twc1.net из панели Timeweb, нужно если в URL IP; Enter — пропустить)"
  ask SESSION_ENCRYPTION_KEY "SESSION_ENCRYPTION_KEY (ровно как в Vercel, иначе сессии не расшифруются)" secret
  ask AI_GATEWAY_API_KEY "AI_GATEWAY_API_KEY (Vercel → AI Gateway → API keys; Enter — если ключ сохранён в панели)" secret
  ask TELEGRAM_PROXY "Прокси по умолчанию для Telegram (Enter — без прокси)"
  [ -n "$DATABASE_URL" ] && [ -n "$SESSION_ENCRYPTION_KEY" ] || die "DATABASE_URL и SESSION_ENCRYPTION_KEY обязательны."
  umask 077
  cat >"$APP_DIR/.env" <<EOF
DATABASE_URL=$DATABASE_URL
DATABASE_SSL_SERVERNAME=${DATABASE_SSL_SERVERNAME:-}
SESSION_ENCRYPTION_KEY=$SESSION_ENCRYPTION_KEY
AI_GATEWAY_API_KEY=$AI_GATEWAY_API_KEY
TELEGRAM_PROXY=$TELEGRAM_PROXY
DATABASE_POOL_MAX=5
EOF
  chown "$APP_USER:$APP_USER" "$APP_DIR/.env"
  umask 022
else
  say ".env уже есть — оставляю как есть"
fi

# Firewall and fail2ban: SSH plus the panel behind Caddy. SKIP_HARDEN=1 leaves the server's firewall untouched.
if [ "${SKIP_HARDEN:-0}" != 1 ]; then
  ALLOW_TCP="80 443" bash "$APP_DIR/deploy/harden.sh"
fi

say "Службы systemd"
cp "$APP_DIR/deploy/telegram-worker.service" /etc/systemd/system/
cp "$APP_DIR/deploy/telegram-worker-update.service" /etc/systemd/system/
cp "$APP_DIR/deploy/telegram-worker-update.timer" /etc/systemd/system/
chmod +x "$APP_DIR/deploy/update.sh"
systemctl daemon-reload
systemctl enable --now telegram-worker >/dev/null
systemctl restart telegram-worker
systemctl enable --now telegram-worker-update.timer >/dev/null

say "Проверка"
sleep 12
if systemctl is-active --quiet telegram-worker; then
  journalctl -u telegram-worker -n 15 --no-pager
  say "Готово. Worker работает постоянно, перезапускается сам и обновляется с main каждые 5 минут."
  echo "Логи: journalctl -u telegram-worker -f"
else
  journalctl -u telegram-worker -n 40 --no-pager
  die "Worker не запустился — смотрите лог выше."
fi
