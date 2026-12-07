#!/usr/bin/env bash
# Basic protection of a worker or node server: ufw (deny everything incoming except SSH and the listed ports),
# fail2ban for SSH, automatic security updates and SSH without passwords once a key is installed.
#
#   sudo ALLOW_TCP="80 443" bash deploy/harden.sh                                   # primary server with the panel
#   sudo RELAY_PORT=1080 RELAY_FROM="203.0.113.10" bash deploy/harden.sh             # node: relay only for the primary
#
# Variables:
#   ALLOW_TCP          ports open to everyone, separated by spaces
#   RELAY_PORT         node relay port, opened only for RELAY_FROM
#   RELAY_FROM         IPs allowed to the relay (the primary server), separated by spaces or commas
#   SSH_ALLOW_FROM     if set, SSH is open only for these IPs (otherwise for everyone, rate-limited)
#   KEEP_SSH_PASSWORD  1 — do not disable SSH password login even if a key is installed
# Safe to run again: rules are replaced, not duplicated.
set -euo pipefail

say() { printf '\n\033[1;32m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m[внимание] %s\033[0m\n' "$*"; }
die() { printf '\n\033[1;31m[ошибка] %s\033[0m\n' "$*" >&2; exit 1; }
[ "$(id -u)" -eq 0 ] || die "Запустите через sudo."

ALLOW_TCP=${ALLOW_TCP:-}
RELAY_PORT=${RELAY_PORT:-}
RELAY_FROM=${RELAY_FROM:-}
SSH_ALLOW_FROM=${SSH_ALLOW_FROM:-}
list() { printf '%s' "$1" | tr ',' ' '; }

if [ -n "$RELAY_PORT" ] && [ -z "$RELAY_FROM" ]; then
  die "RELAY_PORT задан без RELAY_FROM: релей не должен быть открыт всему интернету."
fi

say "Пакеты: ufw, fail2ban, unattended-upgrades"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq ufw fail2ban unattended-upgrades >/dev/null

# The port sshd really listens on, so the firewall never locks the current session out.
SSH_PORT=$(sshd -T 2>/dev/null | awk '/^port /{p=$2} END{print p}')
SSH_PORT=${SSH_PORT:-22}

say "Файрвол ufw (SSH на порту $SSH_PORT)"
ufw --force reset >/dev/null
ufw default deny incoming >/dev/null
ufw default allow outgoing >/dev/null
if [ -n "$SSH_ALLOW_FROM" ]; then
  for ip in $(list "$SSH_ALLOW_FROM"); do ufw allow from "$ip" to any port "$SSH_PORT" proto tcp comment ssh >/dev/null; done
else
  # "limit" drops an address after 6 connection attempts in 30 seconds.
  ufw limit "$SSH_PORT"/tcp comment ssh >/dev/null
fi
for p in $(list "$ALLOW_TCP"); do ufw allow "$p"/tcp >/dev/null; done
if [ -n "$RELAY_PORT" ]; then
  for ip in $(list "$RELAY_FROM"); do ufw allow from "$ip" to any port "$RELAY_PORT" proto tcp comment tg-relay >/dev/null; done
fi
ufw --force enable >/dev/null
ufw status verbose

say "fail2ban для SSH"
IGNORE="127.0.0.1/8 ::1 $(list "$RELAY_FROM") $(list "$SSH_ALLOW_FROM")"
cat >/etc/fail2ban/jail.d/telegram-parser.local <<EOF
[DEFAULT]
ignoreip = $IGNORE
bantime = 1h
bantime.increment = true
bantime.maxtime = 1w
findtime = 10m
maxretry = 5
banaction = ufw

[sshd]
enabled = true
port = $SSH_PORT
backend = systemd
mode = aggressive
EOF
systemctl enable fail2ban >/dev/null 2>&1
systemctl restart fail2ban
sleep 2
fail2ban-client status sshd || warn "fail2ban не ответил — проверьте: journalctl -u fail2ban -n 50"

say "Автоматические обновления безопасности"
cat >/etc/apt/apt.conf.d/20auto-upgrades <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
APT::Periodic::AutocleanInterval "7";
EOF
systemctl enable --now unattended-upgrades >/dev/null 2>&1 || true

say "SSH"
has_key=0
for f in /root/.ssh/authorized_keys /home/*/.ssh/authorized_keys; do
  [ -s "$f" ] && grep -qE '^(ssh-|ecdsa-|sk-)' "$f" && has_key=1
done
CONF=/etc/ssh/sshd_config.d/90-telegram-parser.conf
mkdir -p /etc/ssh/sshd_config.d
if [ "$has_key" -eq 1 ] && [ "${KEEP_SSH_PASSWORD:-0}" != 1 ]; then
  cat >"$CONF" <<'EOF'
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin prohibit-password
MaxAuthTries 3
LoginGraceTime 30
X11Forwarding no
EOF
  echo "Вход по паролю отключён: найден SSH-ключ. Входите по ключу."
else
  cat >"$CONF" <<'EOF'
MaxAuthTries 3
LoginGraceTime 30
X11Forwarding no
EOF
  warn "Вход по паролю оставлен: SSH-ключа нет (или KEEP_SSH_PASSWORD=1). Добавьте ключ в ~/.ssh/authorized_keys и запустите скрипт ещё раз."
fi
if sshd -t; then
  systemctl reload ssh 2>/dev/null || systemctl reload sshd 2>/dev/null || true
else
  rm -f "$CONF"
  warn "sshd отверг настройки — файл $CONF удалён, SSH работает как раньше."
fi

say "Защита включена"
