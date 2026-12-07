/** Shared by the server and the browser so the add dialog previews exactly what the server will accept. */
export type ChatLinkTarget = { kind: 'username'; value: string } | { kind: 'invite'; value: string }

/** Accepts @username, t.me/username, t.me/+hash, t.me/joinchat/hash. */
export function parseChatLink(input: string): ChatLinkTarget {
  const raw = input.trim()
  const invite = raw.match(/(?:t\.me|telegram\.me)\/(?:\+|joinchat\/)([\w-]+)/i) ?? raw.match(/^\+([\w-]+)$/)
  if (invite) return { kind: 'invite', value: invite[1] }
  const user = raw.match(/(?:t\.me|telegram\.me)\/([a-z]\w{3,31})\/?$/i) ?? raw.match(/^@?([a-z]\w{3,31})$/i)
  if (user) return { kind: 'username', value: user[1] }
  throw new Error('Укажите ссылку вида @username, https://t.me/username или https://t.me/+приглашение')
}

/** Stable identity of a link: the same chat written differently collapses into one key. */
export function chatLinkKey(target: ChatLinkTarget) {
  return target.kind === 'invite' ? `i:${target.value}` : `u:${target.value.toLowerCase()}`
}

export function splitLinks(text: string) {
  return text
    .split(/[\n,;\s]+/)
    .map((l) => l.trim())
    .filter(Boolean)
}
