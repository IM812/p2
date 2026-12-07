#!/usr/bin/env bash
# Setup of a node (extra server with its own IP) on a clean Ubuntu 22.04/24.04:
# node agent + SOCKS5 relay for the primary worker, ufw, fail2ban, auto-updates from main.
#
#   curl -fsSL -H "Authorization: token <GITHUB_TOKEN>" \
#     https://raw.githubusercontent.com/IM812/parser/main/deploy/install-node.sh | sudo GITHUB_TOKEN=<GITHUB_TOKEN> bash
#
# Every question can be answered in advance with a variable (for running over SSH without a terminal):
#   NODE_ID=eu-1 PRIMARY_IP=203.0.113.10 DATABASE_URL=... SESSION_ENCRYPTION_KEY=... [DATABASE_SSL_SERVERNAME=...]
#   [NODE_SOCKS_PORT=1080] [NODE_PUBLIC_IP=auto] [SSH_ALLOW_FROM="ip ip"]
# Safe to run again: it keeps the existing .env and only updates code, services and firewall rules.
set -euo pipefail

REPO=${REPO:-IM812/parser}
BRANCH=${BRANCH:-main}
APP_DIR=/opt/telegram-parser
APP_USER=tgworker

say() { printf '\n\033[1;32m==> %s\033[0m\n' "$*"; }
die() { printf '\n\033[1;31m[ошибка] %s\033[0m\n' "$*" >&2; exit 1; }
ask() { # ask VAR "Вопрос" [secret] — skipped when VAR is already set
  [ -n "${!1:-}" ] && return 0
  local __v
  if [ "${3:-}" = secret ]; then read -r -s -p "$2: " __v </dev/tty; echo; else read -r -p "$2: " __v </dev/tty; fi
  printf -v "$1" '%s' "$__v"
}
env_get() { [ -f "$APP_DIR/.env" ] && sed -n "s/^$1=//p" "$APP_DIR/.env" | head -1; }

[ "$(id -u)" -eq 0 ] || die "Запустите через sudo."
[ -e /etc/systemd/system/telegram-worker.service ] && die "Здесь стоит основной воркер. Нода ставится на отдельный сервер."
ask GITHUB_TOKEN "GitHub токен с доступом на чтение к $REPO" secret
[ -n "$GITHUB_TOKEN" ] || die "Нужен GitHub токен: репозиторий приватный."

say "Системные пакеты"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq git curl ca-certificates openssl >/dev/null
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]; then
  say "Node.js 24"
  curl -fsSL https://deb.nodesource.com/setup_24.x | bash - >/dev/null
  apt-get install -y -qq nodejs >/dev/null
fi
corepack enable >/dev/null 2>&1 || npm install -g corepack >/dev/null && corepack enable
timedatectl set-ntp true 2>/dev/null || true

say "Пользователь и код"
id "$APP_USER" >/dev/null 2>&1 || useradd --system --create-home --home-dir "$APP_DIR" --shell /usr/sbin/nologin "$APP_USER"
as_app() { sudo -u "$APP_USER" -H bash -c "cd $APP_DIR && $*"; }
sudo -u "$APP_USER" -H git config --global credential.helper store
printf 'https://x-access-token:%s@github.com\n' "$GITHUB_TOKEN" | sudo -u "$APP_USER" -H tee "$APP_DIR/.git-credentials" >/dev/null
chmod 600 "$APP_DIR/.git-credentials"
[ -d "$APP_DIR/.git" ] || as_app "git init -q && git remote add origin https://github.com/$REPO.git"
as_app "git fetch -q origin $BRANCH && git reset -q --hard origin/$BRANCH"
as_app "COREPACK_ENABLE_DOWNLOAD_PROMPT=0 pnpm install --frozen-lockfile --reporter=silent"

if [ ! -f "$APP_DIR/.env" ]; then
  say "Настройки ноды"
  ask NODE_ID "ID ноды (латиница, цифры, дефис; например eu-1)"
  NODE_ID=$(printf '%s' "$NODE_ID" | tr 'A-Z' 'a-z')
  printf '%s' "$NODE_ID" | grep -Eq '^[a-z0-9][a-z0-9-]{0,39}$' || die "Некорректный NODE_ID"
  ask PRIMARY_IP "Публичный IP основного сервера (только ему откроется релей)"
  [ -n "$PRIMARY_IP" ] || die "PRIMARY_IP обязателен."
  ask DATABASE_URL "DATABASE_URL (как на основном сервере)" secret
  [ -n "${DATABASE_SSL_SERVERNAME+x}" ] || ask DATABASE_SSL_SERVERNAME "DATABASE_SSL_SERVERNAME (Enter — пропустить)"
  ask SESSION_ENCRYPTION_KEY "SESSION_ENCRYPTION_KEY (ровно как на основном сервере)" secret
  [ -n "$DATABASE_URL" ] && [ -n "$SESSION_ENCRYPTION_KEY" ] || die "DATABASE_URL и SESSION_ENCRYPTION_KEY обязательны."
  if [ -z "${NODE_PUBLIC_IP:-}" ] || [ "$NODE_PUBLIC_IP" = auto ]; then
    NODE_PUBLIC_IP=$(curl -4 -fsS --max-time 10 https://api.ipify.org || curl -4 -fsS --max-time 10 https://ifconfig.me)
  fi
  [ -n "$NODE_PUBLIC_IP" ] || die "Не удалось определить публичный IP — задайте NODE_PUBLIC_IP."
  umask 077
  cat >"$APP_DIR/.env" <<EOF
NODE_ID=$NODE_ID
NODE_PUBLIC_IP=$NODE_PUBLIC_IP
NODE_SOCKS_PORT=${NODE_SOCKS_PORT:-1080}
NODE_SOCKS_PASSWORD=$(openssl rand -hex 24)
NODE_ALLOWED_IPS=$PRIMARY_IP
DATABASE_URL=$DATABASE_URL
DATABASE_SSL_SERVERNAME=${DATABASE_SSL_SERVERNAME:-}
SESSION_ENCRYPTION_KEY=$SESSION_ENCRYPTION_KEY
DATABASE_POOL_MAX=4
EOF
  chown "$APP_USER:$APP_USER" "$APP_DIR/.env"
  umask 022
else
  say ".env уже есть — оставляю как есть"
fi

RELAY_PORT=$(env_get NODE_SOCKS_PORT); RELAY_PORT=${RELAY_PORT:-1080}
RELAY_FROM=$(env_get NODE_ALLOWED_IPS)
RELAY_PORT="$RELAY_PORT" RELAY_FROM="$RELAY_FROM" SSH_ALLOW_FROM="${SSH_ALLOW_FROM:-}" bash "$APP_DIR/deploy/harden.sh"

say "Службы systemd"
# The marker tells update.sh this host is a node: restart the agent, no migrations, no panel.
touch /etc/telegram-parser-node
cp "$APP_DIR/deploy/telegram-node.service" /etc/systemd/system/
cp "$APP_DIR/deploy/telegram-worker-update.service" /etc/systemd/system/
cp "$APP_DIR/deploy/telegram-worker-update.timer" /etc/systemd/system/
chmod +x "$APP_DIR/deploy/update.sh"
systemctl daemon-reload
systemctl enable telegram-node >/dev/null
systemctl restart telegram-node
systemctl enable --now telegram-worker-update.timer >/dev/null

say "Проверка"
sleep 12
if systemctl is-active --quiet telegram-node; then
  journalctl -u telegram-node -n 15 --no-pager
  say "Готово. Нода $(env_get NODE_ID) ($(env_get NODE_PUBLIC_IP)) появилась в панели на странице «Ноды»."
  echo "Логи: journalctl -u telegram-node -f"
else
  journalctl -u telegram-node -n 40 --no-pager
  die "Агент ноды не запустился — смотрите лог выше."
fi
