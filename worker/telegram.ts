import { Api, type TelegramClient } from 'telegram'
import { NewMessage, type NewMessageEvent } from 'telegram/events'
import { decryptSession } from '../lib/runtime/crypto'
import { errorText, logEvent, setAccountState, sleep, telegramErrorCode } from '../lib/runtime/events'
import { nodeLog } from '../lib/runtime/node-log'
import { replyInfo, resolveMonitoredChat, senderInfo, storeIncoming } from '../lib/runtime/tg-chats'
import { type ClientProvider, createClient, ephemeralClients, handleConnectionError, safeProxyKey } from '../lib/runtime/tg-client'
import { AccountMovingError, NODE_HANDOVER_SECONDS, NodeUnavailableError, accountNode, accountProxy } from '../lib/runtime/tg-route'
import { TELEGRAM_SERVICE_USER_ID, storeServiceMessages } from '../lib/runtime/tg-service-messages'
import { q } from '../lib/server/db'
import { proxyKey } from '../lib/telegram-proxy'
import type { ID } from '../lib/types'

export { resolveProxy } from '../lib/runtime/tg-client'

interface LiveAccount {
  client: TelegramClient
  connectedAt: number
  proxyKey: string
}

interface Relay {
  client: TelegramClient
  nodeId: string
  lastUsed: number
  close: () => Promise<void>
}

/** A relay connection to an account on another node is kept this long after its last use. */
const RELAY_IDLE_MS = 3 * 60_000

/**
 * Holds one live MTProto connection per authorized account of its scope and stores every new chat message in real time.
 * nodeId null — the primary worker (accounts not pinned to a node); a node id — the agent of that node.
 */
export class TelegramManager {
  private live = new Map<ID, LiveAccount>()
  private connecting = new Set<ID>()
  private relays = new Map<ID, Relay>()
  private opening = new Map<ID, Promise<Relay>>()
  monitoredCount = 0

  constructor(
    private onMessageStored: () => void,
    private nodeId: string | null = null,
  ) {}

  get connectedCount() {
    return this.live.size
  }

  get relayCount() {
    return this.relays.size
  }

  /**
   * Commands and delivery reuse the live connection. An account pinned to another node is reached through that node's
   * relay and the connection is kept for a few minutes: jobs poll the same accounts every 30 s. Others get a short-lived client.
   */
  readonly clients: ClientProvider = async (accountId) => {
    const l = this.live.get(accountId)
    if (l?.client.connected) return { client: l.client, release: async () => {} }
    const nodeId = await accountNode(accountId)
    if (!nodeId || nodeId === this.nodeId) return ephemeralClients(accountId)
    const relay = await this.relay(accountId, nodeId)
    relay.lastUsed = Date.now()
    return { client: relay.client, release: async () => void (relay.lastUsed = Date.now()) }
  }

  private async relay(accountId: ID, nodeId: string): Promise<Relay> {
    const cached = this.relays.get(accountId)
    if (cached && cached.nodeId === nodeId && cached.client.connected) return cached
    const pending = this.opening.get(accountId)
    if (pending) return pending
    const open = (async () => {
      if (cached) await this.closeRelay(accountId, cached.client.connected ? 'node changed' : 'connection dropped')
      const t0 = Date.now()
      try {
        const h = await ephemeralClients(accountId)
        const relay: Relay = { client: h.client, nodeId, lastUsed: Date.now(), close: h.release }
        this.relays.set(accountId, relay)
        void nodeLog({ level: 'info', node: nodeId, scope: 'relay-client', accountId, message: 'connected through the node relay', details: { ms: Date.now() - t0 } })
        return relay
      } catch (err) {
        // A handover in progress is expected and retried later; anything else means the node or its relay is not reachable.
        const moving = err instanceof AccountMovingError
        void nodeLog({
          level: moving ? 'info' : 'error',
          node: nodeId,
          scope: 'relay-client',
          accountId,
          message: moving ? 'account is moving, relay skipped' : `не удалось подключиться через релей ноды: ${errorText(err)}`,
          details: { ms: Date.now() - t0, error: errorText(err), code: telegramErrorCode(err) ?? (err as NodeJS.ErrnoException).code ?? null },
          key: `${nodeId}|relay-client|${err instanceof NodeUnavailableError ? 'unregistered' : errorText(err).slice(0, 80)}`,
        })
        throw err
      }
    })().finally(() => this.opening.delete(accountId))
    this.opening.set(accountId, open)
    return open
  }

  private async closeRelay(accountId: ID, reason: string) {
    const r = this.relays.get(accountId)
    this.relays.delete(accountId)
    if (!r) return
    await r.close().catch(() => {})
    // A relay connection that died on its own is worth a warning: the node, its relay or the route to Telegram dropped it.
    const dropped = reason === 'connection dropped'
    void nodeLog({ level: dropped ? 'warning' : 'info', node: r.nodeId, scope: 'relay-client', accountId, message: dropped ? 'соединение через релей ноды оборвалось' : `relay closed (${reason})`, key: `${r.nodeId}|relay-client|dropped` })
  }

  private async sweepRelays() {
    const now = Date.now()
    for (const [id, r] of [...this.relays]) {
      if (!r.client.connected) await this.closeRelay(id, 'connection dropped')
      else if (now - r.lastUsed > RELAY_IDLE_MS) await this.closeRelay(id, 'idle')
    }
  }

  private attach(accountId: ID, client: TelegramClient, key: string) {
    client.addEventHandler((event: NewMessageEvent) => {
      this.handleMessage(accountId, event).catch((err) =>
        logEvent({ level: 'error', type: 'processing_error', accountId, summary: `Не удалось сохранить сообщение: ${errorText(err)}` }),
      )
    }, new NewMessage({}))
    this.live.set(accountId, { client, connectedAt: Date.now(), proxyKey: key })
  }

  async connect(accountId: ID, sessionEncrypted: string) {
    if (this.live.has(accountId) || this.connecting.has(accountId)) return
    this.connecting.add(accountId)
    let client: TelegramClient | null = null
    const t0 = Date.now()
    try {
      const proxy = await accountProxy(accountId)
      client = await createClient(accountId, proxy, decryptSession(sessionEncrypted), { autoReconnect: true })
      await client.connect()
      if (!(await client.checkAuthorization())) throw Object.assign(new Error('Сессия не авторизована'), { errorMessage: 'AUTH_KEY_UNREGISTERED' })
      // getMe tells Telegram this client wants to receive updates.
      await client.getMe()
      this.attach(accountId, client, proxyKey(proxy))
      if (this.nodeId) void nodeLog({ level: 'info', node: this.nodeId, scope: 'account', accountId, message: 'account connected', details: { ms: Date.now() - t0 } })
      await setAccountState(accountId, 'active', null)
      await logEvent({ level: 'info', type: 'processing_started', accountId, summary: 'Аккаунт подключён, мониторинг запущен' })
    } catch (err) {
      await client?.destroy().catch(() => {})
      // handleConnectionError writes the account's own journal entry; this line ties it to the node in the server log.
      if (this.nodeId) void nodeLog({ level: 'info', node: this.nodeId, scope: 'account', accountId, message: 'account connect failed', details: { ms: Date.now() - t0, error: errorText(err), code: telegramErrorCode(err) } })
      await handleConnectionError(accountId, err)
    } finally {
      this.connecting.delete(accountId)
    }
  }

  async disconnect(accountId: ID) {
    const l = this.live.get(accountId)
    this.live.delete(accountId)
    if (l) await l.client.destroy().catch(() => {})
    await this.closeRelay(accountId, 'disconnect')
  }

  /** Brings live connections in line with the database. Called periodically and on `reload`. */
  async reconcile() {
    await this.sweepRelays()
    const accounts = await q<{ id: ID; status: string; session_encrypted: string | null; proxy_url: string | null; settled: boolean }>(
      `select id, status, session_encrypted, proxy_url,
              (node_assigned_at is null or node_assigned_at < now() - make_interval(secs => $2)) as settled
         from telegram_accounts where node_id is not distinct from $1`,
      [this.nodeId, NODE_HANDOVER_SECONDS],
    )
    // Accounts moved to another host leave this one on the next pass.
    const known = new Set(accounts.map((a) => a.id))
    for (const id of [...this.live.keys()]) if (!known.has(id)) await this.disconnect(id)

    for (const a of accounts) {
      const wantsLive = !!a.session_encrypted && a.settled && (a.status === 'active' || a.status === 'connecting' || a.status === 'error')
      if (!wantsLive) {
        if (this.live.has(a.id)) await this.disconnect(a.id)
        continue
      }
      const l = this.live.get(a.id)
      if (l && (!l.client.connected || l.proxyKey !== safeProxyKey(a.proxy_url))) await this.disconnect(a.id)
      if (!this.live.has(a.id)) await this.connect(a.id, a.session_encrypted!)
      else if (a.status !== 'active') await setAccountState(a.id, 'active', null)
    }
    const monitored = await q<{ n: number }>(
      `select count(*)::int as n from telegram_chats c join telegram_accounts a on a.id = c.account_id
        where c.status = 'active' and a.node_id is not distinct from $1`,
      [this.nodeId],
    )
    this.monitoredCount = monitored[0]?.n ?? 0
  }

  /** Only group/supergroup/channel messages reach the pipeline; private dialogs and own messages are ignored. */
  private async handleMessage(accountId: ID, event: NewMessageEvent) {
    const msg = event.message
    if (!msg?.message?.trim() || msg.out) return
    if (msg.peerId instanceof Api.PeerUser && msg.peerId.userId.toString() === TELEGRAM_SERVICE_USER_ID) {
      await storeServiceMessages(accountId, [{ id: msg.id, text: msg.message, date: msg.date }])
      return
    }
    if (!(msg.peerId instanceof Api.PeerChannel || msg.peerId instanceof Api.PeerChat)) return
    const peerId = msg.chatId?.toString()
    if (!peerId) return
    const chat = await resolveMonitoredChat(accountId, peerId)
    if (!chat) return
    const sender = senderInfo(await msg.getSender().catch(() => undefined))
    if (sender.skip) return
    const stored = await storeIncoming(accountId, chat, {
      messageId: msg.id,
      text: msg.message,
      date: msg.date,
      senderId: sender.id ?? msg.senderId?.toString() ?? null,
      senderAccessHash: sender.accessHash,
      authorName: sender.name,
      authorUsername: sender.username,
      replyTo: await replyInfo(chat.id, msg),
    })
    if (stored) this.onMessageStored()
  }

  async shutdown() {
    for (const id of [...this.live.keys()]) await this.disconnect(id)
    for (const id of [...this.relays.keys()]) await this.closeRelay(id, 'shutdown')
    await sleep(100)
  }
}
