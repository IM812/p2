import { describe, expect, it, vi } from 'vitest'

vi.mock('../lib/server/db', () => ({ q: vi.fn(async () => []), q1: vi.fn(async () => null) }))

import { fillReply, messageLink } from '../lib/runtime/delivery'
import { parseChatLink } from '../lib/runtime/tg-chats'
import { inputPeerFor } from '../lib/runtime/tg-client'

describe('chat links', () => {
  it('parses usernames, public links and invite links', () => {
    expect(parseChatLink('@remont_chat')).toEqual({ kind: 'username', value: 'remont_chat' })
    expect(parseChatLink('https://t.me/remont_chat')).toEqual({ kind: 'username', value: 'remont_chat' })
    expect(parseChatLink('https://t.me/+AbCdEf123')).toEqual({ kind: 'invite', value: 'AbCdEf123' })
    expect(parseChatLink('t.me/joinchat/XyZ_9')).toEqual({ kind: 'invite', value: 'XyZ_9' })
  })

  it('rejects garbage', () => {
    expect(() => parseChatLink('hello world')).toThrow()
  })
})

describe('delivery formatting', () => {
  it('fills reply placeholders', () => {
    expect(fillReply('Здравствуйте, {first_name}! По теме «{category}» из {chat}', { author_name: 'Иван Петров', category_name: 'Ремонт', src_title: 'Соседи' }))
      .toBe('Здравствуйте, Иван! По теме «Ремонт» из Соседи')
  })

  it('builds message links for public and private supergroups', () => {
    expect(messageLink({ src_username: 'remont', src_telegram_id: '-1001234', telegram_message_id: '55' })).toBe('https://t.me/remont/55')
    expect(messageLink({ src_username: null, src_telegram_id: '-1001234', telegram_message_id: '55' })).toBe('https://t.me/c/1234/55')
    expect(messageLink({ src_username: null, src_telegram_id: '-987', telegram_message_id: '55' })).toBeNull()
  })

  it('addresses chats by marked id without an entity cache', () => {
    expect(inputPeerFor({ telegram_id: '-1001234', access_hash: '99' }).className).toBe('InputPeerChannel')
    expect(inputPeerFor({ telegram_id: '-987', access_hash: null }).className).toBe('InputPeerChat')
  })
})
