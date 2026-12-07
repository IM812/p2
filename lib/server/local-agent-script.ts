const LABEL = 'app.parser.telegram-agent'

const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

/** The agent itself: plain bash + curl (both ship with macOS and Linux), no installs needed. */
export function agentScript(server: string, token: string, telegramIp: string) {
  return `#!/bin/bash
# Parser · локальный агент my.telegram.org
# Выполняет запросы панели к my.telegram.org с вашего домашнего IP (через ${telegramIp}).
SERVER=${quote(server)}
TOKEN=${quote(token)}
TG_IP=${quote(telegramIp)}
DIR="\${TMPDIR:-/tmp}/parser-agent-$$"
mkdir -p "$DIR"
trap 'rm -rf "$DIR"' EXIT
HOST_INFO="$(hostname 2>/dev/null | cut -c1-40) · $(uname -s)"

hdr() { grep -i "^$1:" "$DIR/task_head" | head -1 | cut -d' ' -f2- | tr -d '\\r'; }

echo "Агент запущен. Не закрывайте это окно, пока получаете API (Ctrl+C — остановить)."
while true; do
  code=$(curl -s -m 45 -o "$DIR/task_body" -D "$DIR/task_head" -w '%{http_code}' \\
    -H "Authorization: Bearer $TOKEN" -H "X-Agent-Info: $HOST_INFO" "$SERVER/api/agent/next")
  if [ "$code" = "401" ]; then echo "Токен не подходит — скопируйте команду в панели заново."; exit 1; fi
  if [ "$code" != "200" ]; then [ "$code" = "204" ] || sleep 3; continue; fi

  id=$(hdr X-Task-Id); method=$(hdr X-Method); path=$(hdr X-Path)
  hdr X-Headers | base64 --decode > "$DIR/req_headers" 2>/dev/null
  : > "$DIR/resp_head"; : > "$DIR/resp_body"
  args=(-s -m 25 -X "$method" --resolve "my.telegram.org:443:$TG_IP" -H @"$DIR/req_headers" -D "$DIR/resp_head" -o "$DIR/resp_body" -w '%{http_code}')
  [ "$method" = "POST" ] && args+=(--data-binary @"$DIR/task_body")
  status=$(curl "\${args[@]}" "https://my.telegram.org$path")
  [ -n "$status" ] || status=0
  cookies=$(grep -i '^set-cookie:' "$DIR/resp_head" | tr -d '\\r' | base64 | tr -d '\\n')

  curl -s -m 20 -o /dev/null -X POST -H "Authorization: Bearer $TOKEN" -H "X-Task-Id: $id" -H "X-Status: $status" \\
    -H "X-Set-Cookie: $cookies" -H "Content-Type: application/octet-stream" --data-binary @"$DIR/resp_body" "$SERVER/api/agent/result"
  echo "$(date +%H:%M:%S)  $method $path → $status"
done
`
}

/** Saves the agent and registers it with launchd so it runs in the background and starts at login (macOS). */
export function installScript(server: string, token: string) {
  const plist = `$HOME/Library/LaunchAgents/${LABEL}.plist`
  return `#!/bin/bash
set -e
AGENT="$HOME/.parser-telegram-agent.sh"
curl -fsSL ${quote(`${server}/api/agent/script?t=${token}`)} -o "$AGENT"
chmod +x "$AGENT"
if [ "$(uname -s)" != "Darwin" ]; then
  echo "Автозапуск настраивается только на macOS. Запустите агент вручную: bash $AGENT"
  exit 0
fi
mkdir -p "$HOME/Library/LaunchAgents"
cat > "${plist}" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>$AGENT</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>/tmp/parser-telegram-agent.log</string>
  <key>StandardErrorPath</key><string>/tmp/parser-telegram-agent.log</string>
</dict></plist>
PLIST
launchctl unload "${plist}" 2>/dev/null || true
launchctl load "${plist}"
echo "Готово: агент работает в фоне и будет запускаться при входе в систему."
echo "Удалить: launchctl unload ${plist} && rm ${plist} $AGENT"
`
}

export const AGENT_LAUNCHD_LABEL = LABEL
