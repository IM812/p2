/** Groups the panel posts into (notifications, bot delivery streams, reply tests) — reading them back would loop. */
export function serviceChatClause(alias: string) {
  return `exists (select 1 from categories n where n.notify_chat_id = ${alias}.id
    or ${alias}.telegram_id in (nullif(n.bot_chat_id, ''), nullif(n.bot_keywords_chat, ''), nullif(n.bot_applications_chat, ''),
                                nullif(n.bot_replies_chat, ''), nullif(n.reply_test_chat, '')))`
}
