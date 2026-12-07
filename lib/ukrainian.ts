/** Letters that exist in Ukrainian but never in Russian. */
const UA_LETTERS = /[іїєґІЇЄҐ]/g
const UA_FLAG = '🇺🇦'
/** Usernames like oko18_ukr, OpenUkraine, kyiv_ua; plain «ukr» inside a word (ukrasheniya) is not a signal. */
const UA_USERNAME = /(ukrain|(^|_)ukr(_|$)|(^|_)ua(_|$))/i

/** A text written in Ukrainian: a couple of Ukrainian-only letters in a short line, or a noticeable share in a long one. */
export function isUkrainianText(text: string | null | undefined) {
  const t = text ?? ''
  const hits = t.match(UA_LETTERS)?.length ?? 0
  if (hits < 2) return false
  const letters = t.match(/[а-яёіїєґ]/gi)?.length ?? 0
  return hits >= 5 || hits / Math.max(letters, 1) >= 0.01
}

/** A Ukrainian chat or channel by its public face: flag or Ukrainian words in the title, or a Ukrainian-looking username. */
export function isUkrainianPeer(title: string | null | undefined, username?: string | null) {
  const name = title ?? ''
  if (name.includes(UA_FLAG)) return true
  if ((name.match(UA_LETTERS)?.length ?? 0) >= 1) return true
  return !!username && UA_USERNAME.test(username.replace(/^@/, ''))
}
