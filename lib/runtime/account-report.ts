import bigInt from 'big-integer'
import { Api, type TelegramClient } from 'telegram'
import { botCall } from './bot'
import { errorText, telegramErrorCode } from './events'

/** Group peers resolved once per account: resolving walks the dialog list, which is far too slow for every report. */
const peers = new Map<string, Api.TypeInputPeer>()

const NOT_A_MEMBER = new Set(['CHANNEL_PRIVATE', 'CHAT_ID_INVALID', 'PEER_ID_INVALID', 'USER_NOT_PARTICIPANT', 'CHANNEL_INVALID'])

async function findPeer(client: TelegramClient, chatId: string) {
  try {
    return await client.getInputEntity(bigInt(chatId))
  } catch {
    await client.getDialogs({ limit: 500 }).catch(() => [])
    return client.getInputEntity(bigInt(chatId)).catch(() => null)
  }
}

/** Puts the account into the group through an invite link from the group's bot; a fresh extra link keeps the owner's link valid. */
async function joinGroup(client: TelegramClient, chatId: string, botToken: string) {
  const link = await botCall<{ invite_link: string }>(botToken, 'createChatInviteLink', { chat_id: chatId, name: 'accounts' })
  const hash = link.invite_link.split('/').pop()!.replace(/^\+/, '')
  try {
    await client.invoke(new Api.messages.ImportChatInvite({ hash }))
  } catch (err) {
    if (telegramErrorCode(err) !== 'USER_ALREADY_PARTICIPANT') throw err
  }
  await client.getDialogs({ limit: 100 }).catch(() => [])
  return findPeer(client, chatId)
}

/**
 * The account itself posts the HTML report into the group, so the operator sees who did the work rather than a bot.
 * Joins the group through the bot when it is not a member yet. Throws when the account cannot post, so the caller
 * can fall back to the bot.
 */
export async function sendAsAccount(client: TelegramClient, accountId: string, chatId: string, html: string, botToken: string) {
  const key = `${accountId}:${chatId}`
  let peer = peers.get(key) ?? (await findPeer(client, chatId))
  if (!peer) peer = await joinGroup(client, chatId, botToken)
  if (!peer) throw new Error('аккаунт не видит группу даже после вступления')
  const send = (to: Api.TypeInputPeer) => client.sendMessage(to, { message: html, parseMode: 'html', linkPreview: false })
  try {
    await send(peer)
  } catch (err) {
    peers.delete(key)
    const code = telegramErrorCode(err)
    if (!code || !NOT_A_MEMBER.has(code)) throw err
    peer = await joinGroup(client, chatId, botToken)
    if (!peer) throw new Error(`аккаунт не видит группу после вступления (${errorText(err)})`)
    await send(peer)
  }
  peers.set(key, peer)
}
