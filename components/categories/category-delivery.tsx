'use client'

import { useState } from 'react'
import Link from 'next/link'
import { CircleAlertIcon, MessageSquareReplyIcon, RadarIcon, SendIcon, UsersIcon } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Field, FieldContent, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Section } from '@/components/shared/page-header'
import { ModelPicker } from '@/components/shared/model-picker'
import { api, errorMessage, revalidate, useAccounts, useBotChats, useBots, useIntegrations } from '@/lib/api/hooks'
import { BotGroupField, StreamTargetField, streamHasTopics } from './bot-target-fields'
import { type BotChatView, type CategoryView, ServiceError } from '@/lib/api/service'
import type { CategoryBotDelivery, ReplyRoute } from '@/lib/types'
import { ReplyChatsPicker } from './reply-chats-picker'
import { ReplyPreview } from './reply-preview'

const ROUTES: { value: ReplyRoute; label: string; description: string }[] = [
  { value: 'private', label: 'В ЛС от сендера', description: 'Каждой заявке пишет сендер в личные сообщения. AI № 2 не вызывается — быстрее и дешевле.' },
  { value: 'auto', label: 'Как решит AI № 2', description: 'AI № 2 читает сообщение и выбирает: в ЛС пишет сендер, в чат отвечает чаттер.' },
  { value: 'chat', label: 'В чат от чаттера', description: 'Чаттер отвечает на сообщение прямо в чате. AI № 2 не вызывается.' },
]

const PLACEHOLDERS = ['{first_name}', '{name}', '{category}', '{chat}']

type Stream = 'keywords' | 'applications' | 'replies'

const STREAMS: { id: Stream; topic: keyof CategoryBotDelivery; chat: 'keywordsChatId' | 'applicationsChatId' | 'repliesChatId'; label: string }[] = [
  { id: 'keywords', topic: 'keywordsTopicId', chat: 'keywordsChatId', label: 'Все по ключевым словам' },
  { id: 'applications', topic: 'applicationsTopicId', chat: 'applicationsChatId', label: 'Заявки' },
  { id: 'replies', topic: 'repliesTopicId', chat: 'repliesChatId', label: 'Ответы и переписка' },
]

const DEFAULT_PROMPT = `Ты — менеджер, который пишет первым человеку, оставившему заявку в Telegram-чате.
Напиши короткое (2–3 предложения) живое сообщение: поздоровайся по имени, сошлись на его запрос своими словами и предложи помощь.
Без шаблонных фраз, без ссылок, без смайликов, на «вы». Не выдумывай цены и факты.`

const DEFAULT_CHAT_PROMPT = `Ты отвечаешь прямо в Telegram-чате на сообщение человека, которому нужна помощь или услуга.
Напиши одну короткую (1–2 предложения) реплику, как живой участник чата: по делу, без рекламного тона, без ссылок и смайликов.
Предложи написать в личные сообщения. Не выдумывай цены и факты.`

type BotDraft = {
  botId: string | null
  chatId: string
  useTopics: boolean
  topics: Record<Stream, string>
  chats: Record<Stream, string>
  on: Record<Stream, boolean>
}

function toBotDraft(b: CategoryBotDelivery): BotDraft {
  return {
    botId: b.botId,
    chatId: b.chatId,
    useTopics: b.useTopics,
    topics: { keywords: b.keywordsTopicId?.toString() ?? '', applications: b.applicationsTopicId?.toString() ?? '', replies: b.repliesTopicId?.toString() ?? '' },
    chats: { keywords: b.keywordsChatId ?? '', applications: b.applicationsChatId ?? '', replies: b.repliesChatId ?? '' },
    on: { keywords: b.sendKeywords, applications: b.sendApplications, replies: b.sendReplies },
  }
}

function fromBotDraft(d: BotDraft, chats: BotChatView[]): CategoryBotDelivery {
  const own = (s: Stream) => (d.chats[s].trim() === d.chatId.trim() ? '' : d.chats[s].trim())
  const topic = (s: Stream) => (streamHasTopics(chats, own(s), d.useTopics) && d.topics[s].trim() ? Number(d.topics[s].trim()) : null)
  return {
    botId: d.botId,
    chatId: d.chatId.trim(),
    useTopics: d.useTopics,
    keywordsTopicId: topic('keywords'),
    applicationsTopicId: topic('applications'),
    repliesTopicId: topic('replies'),
    keywordsChatId: own('keywords'),
    applicationsChatId: own('applications'),
    repliesChatId: own('replies'),
    sendKeywords: d.on.keywords,
    sendApplications: d.on.applications,
    sendReplies: d.on.replies,
  }
}

/**
 * One form, two tabs: «Бот и группы» edits where the bot posts, «Ответы» edits what sender and spammer write.
 * Hidden fields keep their saved values, so saving one view never changes the other.
 */
export function CategoryDelivery({ category, view, onOpenTab }: { category: CategoryView; view: 'bot' | 'replies'; onOpenTab?: (tab: string) => void }) {
  const { data: integrations } = useIntegrations()
  const { data: bots } = useBots()
  const { data: accounts } = useAccounts()
  const d = category.delivery
  const [bot, setBot] = useState(() => toBotDraft(d.bot))
  const [senders, setSenders] = useState(d.senderAccountIds)
  const [spammers, setSpammers] = useState(d.spammerAccountIds)
  const { data: botChats } = useBotChats(bot.botId)
  const [replyEnabled, setReplyEnabled] = useState(d.replyEnabled)
  const [replyMode, setReplyMode] = useState(d.replyMode)
  const [replyRoute, setReplyRoute] = useState(d.replyRoute)
  const [template, setTemplate] = useState(d.replyTemplate)
  const [prompt, setPrompt] = useState(d.replyPrompt || DEFAULT_PROMPT)
  const [senderDelay, setSenderDelay] = useState(String(d.replyDelaySeconds))
  const [senderLimited, setSenderLimited] = useState(d.replyChatIds.length > 0)
  const [senderChats, setSenderChats] = useState(d.replyChatIds)
  const [spammerMode, setSpammerMode] = useState(d.spammerReplyMode)
  const [spammerTemplate, setSpammerTemplate] = useState(d.spammerReplyTemplate)
  const [spammerPrompt, setSpammerPrompt] = useState(d.spammerReplyPrompt || DEFAULT_CHAT_PROMPT)
  const [spammerModel, setSpammerModel] = useState(d.spammerReplyModel)
  const [spammerDelay, setSpammerDelay] = useState(String(d.spammerReplyDelaySeconds))
  const [spammerLimited, setSpammerLimited] = useState(d.spammerReplyChatIds.length > 0)
  const [spammerChats, setSpammerChats] = useState(d.spammerReplyChatIds)

  // An empty template would block saving, so turning replies on without one switches to AI-written replies.
  function enableReply(on: boolean) {
    setReplyEnabled(on)
    if (on && replyMode === 'template' && !template.trim()) setReplyMode('ai')
    if (on && spammerMode === 'template' && !spammerTemplate.trim()) setSpammerMode('ai')
  }
  const [replyModel, setReplyModel] = useState(d.replyModel)
  const [testMode, setTestMode] = useState(d.replyTestMode)
  const [testChatId, setTestChatId] = useState(d.replyTestChatId)
  const [notifyChatId, setNotifyChatId] = useState(d.notifyChatId)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState<Stream | null>(null)

  const savedBot = JSON.stringify(toBotDraft(d.bot))
  const sameIds = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x))
  const dirty =
    !sameIds(senders, d.senderAccountIds) ||
    !sameIds(spammers, d.spammerAccountIds) ||
    JSON.stringify(bot) !== savedBot ||
    replyEnabled !== d.replyEnabled ||
    replyMode !== d.replyMode ||
    replyRoute !== d.replyRoute ||
    template !== d.replyTemplate ||
    prompt !== (d.replyPrompt || DEFAULT_PROMPT) ||
    replyModel !== d.replyModel ||
    Number(senderDelay) !== d.replyDelaySeconds ||
    !sameIds(senderLimited ? senderChats : [], d.replyChatIds) ||
    spammerMode !== d.spammerReplyMode ||
    spammerTemplate !== d.spammerReplyTemplate ||
    spammerPrompt !== (d.spammerReplyPrompt || DEFAULT_CHAT_PROMPT) ||
    spammerModel !== d.spammerReplyModel ||
    Number(spammerDelay) !== d.spammerReplyDelaySeconds ||
    !sameIds(spammerLimited ? spammerChats : [], d.spammerReplyChatIds) ||
    testMode !== d.replyTestMode ||
    testChatId !== d.replyTestChatId ||
    notifyChatId !== d.notifyChatId

  function reset() {
    setBot(toBotDraft(d.bot))
    setSenders(d.senderAccountIds)
    setSpammers(d.spammerAccountIds)
    setReplyEnabled(d.replyEnabled)
    setReplyMode(d.replyMode)
    setReplyRoute(d.replyRoute)
    setTemplate(d.replyTemplate)
    setPrompt(d.replyPrompt || DEFAULT_PROMPT)
    setReplyModel(d.replyModel)
    setSenderDelay(String(d.replyDelaySeconds))
    setSenderLimited(d.replyChatIds.length > 0)
    setSenderChats(d.replyChatIds)
    setSpammerMode(d.spammerReplyMode)
    setSpammerTemplate(d.spammerReplyTemplate)
    setSpammerPrompt(d.spammerReplyPrompt || DEFAULT_CHAT_PROMPT)
    setSpammerModel(d.spammerReplyModel)
    setSpammerDelay(String(d.spammerReplyDelaySeconds))
    setSpammerLimited(d.spammerReplyChatIds.length > 0)
    setSpammerChats(d.spammerReplyChatIds)
    setTestMode(d.replyTestMode)
    setTestChatId(d.replyTestChatId)
    setNotifyChatId(d.notifyChatId)
    setErrors({})
  }

  async function save(e: React.FormEvent) {
    e.preventDefault()
    const next: Record<string, string> = {}
    const delayOk = (v: string) => /^\d{1,5}$/.test(v.trim()) && Number(v) <= 86_400
    if (replyEnabled && replyRoute !== 'chat') {
      if (replyMode === 'template' && !template.trim()) next.replyTemplate = 'Введите текст ответа сендера'
      if (replyMode === 'ai' && !prompt.trim()) next.replyPrompt = 'Опишите, как нейросеть должна отвечать от сендера'
      if (!delayOk(senderDelay)) next.replyDelaySeconds = 'Целое число секунд от 0 до 86 400'
      if (senderLimited && senderChats.length === 0) next.replyChatIds = 'Отметьте хотя бы один чат или выберите «Во всех чатах»'
    }
    if (replyEnabled && replyRoute !== 'private') {
      if (spammerMode === 'template' && !spammerTemplate.trim()) next.spammerReplyTemplate = 'Введите текст ответа чаттера'
      if (spammerMode === 'ai' && !spammerPrompt.trim()) next.spammerReplyPrompt = 'Опишите, как нейросеть должна отвечать от чаттера'
      if (!delayOk(spammerDelay)) next.spammerReplyDelaySeconds = 'Целое число секунд от 0 до 86 400'
      if (spammerLimited && spammerChats.length === 0) next.spammerReplyChatIds = 'Отметьте хотя бы один чат или выберите «Во всех чатах»'
    }
    const testChat = testChatId.trim()
    if (testChat && !/^-?\d{5,20}$/.test(testChat)) next.replyTestChatId = 'ID группы — число со знаком минус, например -1001234567890'
    else if (testMode && !testChat) next.replyTestChatId = 'Укажите ID тестовой группы'
    const chatId = bot.chatId.trim()
    if (chatId && !/^-?\d{5,20}$/.test(chatId)) next.botChatId = 'ID группы — число со знаком минус, например -1001234567890'
    else if (chatId && bot.useTopics && !chatId.startsWith('-100'))
      next.botChatId = 'Топики бывают только в супергруппе — её ID начинается с -100. Для обычной группы выключите «Супергруппа с топиками».'
    for (const s of STREAMS) {
      const own = bot.chats[s.id].trim()
      if (own && !/^-?\d{5,20}$/.test(own)) next[s.chat] = 'ID группы — число со знаком минус'
      if (bot.topics[s.id].trim() && !/^\d{1,10}$/.test(bot.topics[s.id].trim())) next[s.topic] = 'Целое число'
    }
    setErrors(next)
    if (Object.keys(next).length) return
    setSaving(true)
    try {
      await api.updateCategory(category.id, {
        delivery: {
          notifyChatId,
          replyEnabled,
          replyMode,
          replyRoute,
          replyTemplate: template,
          replyPrompt: prompt,
          replyModel,
          replyDelaySeconds: Number(senderDelay) || 0,
          replyChatIds: senderLimited ? senderChats : [],
          spammerReplyMode: spammerMode,
          spammerReplyTemplate: spammerTemplate,
          spammerReplyPrompt: spammerPrompt,
          spammerReplyModel: spammerModel,
          spammerReplyDelaySeconds: Number(spammerDelay) || 0,
          spammerReplyChatIds: spammerLimited ? spammerChats : [],
          replyTestMode: testMode,
          replyTestChatId: testChatId.trim(),
          senderAccountIds: senders,
          spammerAccountIds: spammers,
          bot: fromBotDraft(bot, botChats ?? []),
        },
      })
      await revalidate('category', 'categories', 'category-changes', 'events', 'bots')
      toast.success('Изменения сохранены', {
        description: 'Группы, аккаунты и ответ автору — новые настройки уже работают.',
      })
    } catch (err) {
      if (err instanceof ServiceError && err.field) setErrors({ [err.field]: err.message })
      else toast.error(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  async function test(stream: Stream) {
    setTesting(stream)
    try {
      await api.testBotDelivery(category.id, stream)
      toast.success('Тестовое сообщение отправлено — проверьте группу')
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setTesting(null)
    }
  }

  const names = (ids: string[]) =>
    ids.map((id) => {
      const a = accounts?.find((x) => x.id === id)
      return a ? (a.username ? `@${a.username}` : a.displayName) : 'аккаунт'
    })
  const previewRoleLabel = (ids: string[]) =>
    ids.length ? `${names(ids.slice(0, 1))[0]}${ids.length > 1 ? ` и ещё ${ids.length - 1} по очереди` : ''}` : 'Аккаунт-парсер'

  const botReady = bots ? bots.length > 0 : (integrations?.bot.configured ?? true)
  const selectedChat = botChats?.find((c) => c.chatId === bot.chatId)
  const topicsMismatch = !!selectedChat && selectedChat.isForum !== bot.useTopics
  const activeBot = bots?.find((b) => (bot.botId ? b.id === bot.botId : b.isDefault))
  const botItems = (bots ?? []).map((b) => ({ value: b.id, label: `@${b.username || b.name}${b.problem ? ' · ошибка' : ''}` }))

  function streamTarget(s: (typeof STREAMS)[number]) {
    return (
      <StreamTargetField
        key={`${bot.botId ?? 'default'}-${s.id}`}
        id={`d-${s.id}`}
        chats={botChats ?? []}
        mainChatId={bot.chatId}
        mainUseTopics={bot.useTopics}
        chatId={bot.chats[s.id]}
        topic={bot.topics[s.id]}
        onChange={(v) => setBot((b) => ({ ...b, chats: { ...b.chats, [s.id]: v.chatId }, topics: { ...b.topics, [s.id]: v.topic } }))}
        chatError={errors[s.chat]}
        topicError={errors[s.topic]}
        action={
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={dirty || !(d.bot[s.chat] || d.bot.chatId) || testing !== null}
            title={dirty ? 'Сначала сохраните изменения' : undefined}
            onClick={() => test(s.id)}
          >
            {testing === s.id && <Spinner data-icon="inline-start" />}
            Проверить
          </Button>
        }
      />
    )
  }

  return (
    <form onSubmit={save} noValidate className="flex flex-col gap-4">
      <div
        className={cn(
          'sticky top-12 z-20 flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-2.5 backdrop-blur transition-colors',
          dirty ? 'border-primary/40 bg-primary/5' : 'bg-background/95',
        )}
      >
        <p className="text-sm text-muted-foreground" aria-live="polite">
          {dirty ? (
            <span className="font-medium text-foreground">Есть несохранённые изменения</span>
          ) : (
            'Все изменения сохранены'
          )}
        </p>
        <SaveActions dirty={dirty} saving={saving} onReset={reset} />
      </div>
      {view === 'bot' && (
      <div className="flex flex-col gap-4">
        <Section
          title={
            <span className="flex items-center gap-2">
              <RadarIcon aria-hidden className="size-4 text-muted-foreground" />
              Как сообщение становится заявкой
            </span>
          }
          description="Категория проверяет все группы всех аккаунтов, кроме остановленных чатов и групп уведомлений. Личные диалоги не обрабатываются."
        >
          <ol className="grid gap-px overflow-hidden bg-border sm:grid-cols-2 xl:grid-cols-4">
            {[
              ['Фильтр', 'Ключевые и стоп-слова → сообщение в группу «Парсер»'],
              ['AI № 1', 'Заявка — 👍 и пересылка в «Заявки», иначе 👎 и остаётся в «Парсере»'],
              ['Ответ', 'Сендер пишет в ЛС, чаттер — в чат. Куда — решает маршрут или AI № 2'],
              ['Переписка', 'Ответ аккаунта и дальнейший диалог в ЛС — в поток «Ответы»'],
            ].map(([title, text], i) => (
              <li key={title} className="flex flex-col gap-1 bg-card px-4 py-3">
                <span className="text-[11px] font-semibold tracking-wide text-primary uppercase">
                  Шаг {i + 1} · {title}
                </span>
                <span className="text-xs leading-relaxed text-muted-foreground text-pretty">{text}</span>
              </li>
            ))}
          </ol>
        </Section>

        <Section
          title={
            <span className="flex items-center gap-2">
              <SendIcon aria-hidden className="size-4 text-muted-foreground" />
              Куда бот присылает
            </span>
          }
          description="Бот-парсер категории и группа, куда он пишет"
        >
          <FieldGroup className="p-4">
            <div className="grid items-start gap-x-6 gap-y-4 lg:grid-cols-2">
            <div className="flex flex-col gap-4">
            {!botReady && (
              <Alert>
                <CircleAlertIcon />
                <AlertTitle>Бот не подключён</AlertTitle>
                <AlertDescription>
                  Создайте бота в @BotFather и добавьте токен в{' '}
                  <Link href="/settings" className="underline underline-offset-2">
                    Настройки → Боты для заявок
                  </Link>
                  .
                </AlertDescription>
              </Alert>
            )}
            {botItems.length > 0 && (
              <Field data-invalid={!!errors.botId || undefined}>
                <FieldLabel htmlFor="d-bot">Бот-парсер</FieldLabel>
                <Select
                  items={botItems}
                  value={activeBot?.id ?? null}
                  onValueChange={(v) => v && setBot((b) => ({ ...b, botId: String(v) }))}
                >
                  <SelectTrigger id="d-bot" className="w-full">
                    <SelectValue placeholder="Выберите бота" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {botItems.map((i) => (
                        <SelectItem key={i.value} value={i.value}>
                          {i.label}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
                {errors.botId ? (
                  <FieldError>{errors.botId}</FieldError>
                ) : (
                  <FieldDescription>
                    {activeBot?.problem
                      ? `Бот не отвечает: ${activeBot.problem}`
                      : `Присылает в группу сообщения по ключам, заявки и переписку этой категории. Ботов можно добавить в `}
                    {!activeBot?.problem && (
                      <Link href="/settings" className="underline underline-offset-2">
                        Настройках
                      </Link>
                    )}
                    {!activeBot?.problem && '.'}
                  </FieldDescription>
                )}
              </Field>
            )}
            <BotGroupField
              key={bot.botId ?? 'default'}
              chats={botChats ?? []}
              value={bot.chatId}
              onChange={(chatId) =>
                setBot((b) => {
                  if (chatId === b.chatId) return b
                  const known = botChats?.find((c) => c.chatId === chatId)
                  const topics = { ...b.topics }
                  for (const s of STREAMS) if (!b.chats[s.id]) topics[s.id] = ''
                  return { ...b, chatId, useTopics: known ? known.isForum : b.useTopics, topics }
                })
              }
              error={errors.botChatId}
              label="Основная группа"
              botUsername={activeBot?.username ?? integrations?.bot.username}
              useTopics={bot.useTopics}
            />
            </div>

            <Field orientation="horizontal" data-invalid={topicsMismatch || undefined} className="rounded-md border bg-muted/30 p-3">
              <FieldContent>
                <FieldLabel htmlFor="d-use-topics">Супергруппа с топиками</FieldLabel>
                <FieldDescription className={topicsMismatch ? 'text-warning' : undefined}>
                  {topicsMismatch
                    ? selectedChat?.isForum
                      ? 'В выбранной группе включены топики — включите, чтобы разложить сообщения по ним.'
                      : 'В выбранной группе нет топиков — выключите, иначе отправка не пройдёт.'
                    : bot.useTopics
                      ? 'Каждый поток можно отправлять в свой топик. Пустой ID топика — общий чат группы.'
                      : 'Обычная группа: все потоки приходят в общий чат, ID топиков не нужны.'}
                </FieldDescription>
              </FieldContent>
              <Switch
                id="d-use-topics"
                checked={bot.useTopics}
                onCheckedChange={(v) => {
                  setBot((b) => {
                    const topics = { ...b.topics }
                    if (!v) for (const s of STREAMS) if (!b.chats[s.id]) topics[s.id] = ''
                    return { ...b, useTopics: v, topics }
                  })
                  setErrors((x) => ({ ...x, botChatId: '' }))
                }}
              />
            </Field>
            </div>

            <ul className="grid items-start gap-3 xl:grid-cols-3">
              <li className="flex flex-col gap-3 rounded-md border p-3">
                <Field orientation="horizontal">
                  <FieldContent>
                    <FieldLabel htmlFor="d-on-keywords">1. Группа «Парсер»</FieldLabel>
                    <FieldDescription>
                      Сюда приходит всё, что прошло ключевые и минус-слова. После проверки AI № 1 бот ставит под сообщением 👍 — заявка, или 👎 — не
                      подходит и остаётся только здесь.
                    </FieldDescription>
                  </FieldContent>
                  <Switch
                    id="d-on-keywords"
                    checked={bot.on.keywords}
                    onCheckedChange={(v) => setBot((b) => ({ ...b, on: { ...b.on, keywords: v, applications: v && b.on.applications } }))}
                  />
                </Field>
                {bot.on.keywords && streamTarget(STREAMS[0])}
              </li>
              <li className="flex flex-col gap-3 rounded-md border p-3">
                <Field orientation="horizontal" data-disabled={!bot.on.keywords || undefined}>
                  <FieldContent>
                    <FieldLabel htmlFor="d-on-applications">2. Группа «Заявки»</FieldLabel>
                    <FieldDescription>
                      {bot.on.keywords
                        ? 'Только сообщения с 👍 из группы «Парсер» — бот пересылает их сюда сразу после проверки AI № 1.'
                        : 'Сначала включите группу «Парсер»: заявки попадают сюда только после неё.'}
                    </FieldDescription>
                  </FieldContent>
                  <Switch
                    id="d-on-applications"
                    checked={bot.on.applications}
                    disabled={!bot.on.keywords}
                    onCheckedChange={(v) => setBot((b) => ({ ...b, on: { ...b.on, applications: v } }))}
                  />
                </Field>
                {bot.on.keywords && bot.on.applications && streamTarget(STREAMS[1])}
              </li>
              <li className="flex flex-col gap-3 rounded-md border p-3">
                <Field orientation="horizontal">
                  <FieldContent>
                    <FieldLabel htmlFor="d-on-replies">3. Ответы и переписка</FieldLabel>
                    <FieldDescription>
                      {replyEnabled
                        ? 'Что аккаунт написал автору — в чате или в ЛС — и дальнейшая переписка в ЛС. Если группа и тема те же, что у заявок, бот присылает это ответом на карточку заявки.'
                        : 'Куда пересылать переписку можно настроить уже сейчас — сообщения пойдут, когда включите ответ автору ниже.'}
                    </FieldDescription>
                  </FieldContent>
                  <Switch id="d-on-replies" checked={bot.on.replies} onCheckedChange={(v) => setBot((b) => ({ ...b, on: { ...b.on, replies: v } }))} />
                </Field>
                {bot.on.replies && streamTarget(STREAMS[2])}
              </li>
            </ul>

            {notifyChatId && (
              <Alert>
                <CircleAlertIcon />
                <AlertTitle>Включена старая отправка через аккаунт</AlertTitle>
                <AlertDescription className="flex flex-col items-start gap-2">
                  Заявки также пересылает аккаунт парсера в выбранный ранее чат. Бот её заменяет.
                  <Button type="button" variant="outline" size="xs" onClick={() => setNotifyChatId(null)}>
                    Отключить отправку через аккаунт
                  </Button>
                </AlertDescription>
              </Alert>
            )}
          </FieldGroup>
        </Section>
      </div>
      )}

      {view === 'replies' && (
      <>
      <Section
        title={
          <span className="flex items-center gap-2">
            <UsersIcon aria-hidden className="size-4 text-muted-foreground" />
            Кто отвечает
          </span>
        }
        description="Аккаунты чередуются: каждый следующий ответ уходит от того, кто писал давнее всех"
        actions={
          onOpenTab && (
            <Button type="button" variant="outline" size="sm" onClick={() => onOpenTab('roles')}>
              Изменить состав
            </Button>
          )
        }
      >
        <dl className="grid gap-px bg-border sm:grid-cols-2">
          {[
            { label: 'Сендеры · пишут в ЛС', ids: senders, empty: 'аккаунт-парсер, который увидел сообщение', used: replyRoute !== 'chat' },
            { label: 'Чаттеры · отвечают в чате', ids: spammers, empty: 'аккаунт-парсер', used: replyRoute !== 'private' },
          ].map((r) => (
            <div key={r.label} className={cn('flex flex-col gap-1 bg-card px-4 py-3', !r.used && 'opacity-60')}>
              <dt className="text-xs text-muted-foreground">
                {r.label}
                {!r.used && ' — не используется текущим маршрутом'}
              </dt>
              <dd className="text-sm text-pretty">{r.ids.length ? names(r.ids).join(', ') : <span className="text-muted-foreground">Не выбраны — пишет {r.empty}</span>}</dd>
            </div>
          ))}
        </dl>
        {!replyEnabled && (senders.length > 0 || spammers.length > 0) && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3">
            <p className="text-xs text-warning">Ответ автору выключен — сендеры и чаттеры молчат, пока он не включён и не сохранён.</p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                enableReply(true)
                document.getElementById('d-reply')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
              }}
            >
              Включить ответ
            </Button>
          </div>
        )}
      </Section>

      <Section
        title={
          <span className="flex items-center gap-2">
            <MessageSquareReplyIcon aria-hidden className="size-4 text-muted-foreground" />
            Ответ автору заявки
          </span>
        }
        description="Как только заявка прошла AI № 1, аккаунт категории сам пишет автору"
      >
        <FieldGroup className="p-4">
          <Field orientation="horizontal">
            <FieldContent>
              <FieldLabel htmlFor="d-reply">Отвечать на заявки</FieldLabel>
              <FieldDescription>Если выключено, заявки только приходят в группу и в раздел «Заявки».</FieldDescription>
            </FieldContent>
            <Switch id="d-reply" checked={replyEnabled} onCheckedChange={enableReply} />
          </Field>

          {replyEnabled && (
            <>
              <Field>
                <FieldLabel>Режим</FieldLabel>
                <ToggleGroup
                  value={[testMode ? 'test' : 'live']}
                  onValueChange={(v) => v[0] && setTestMode(v[0] === 'test')}
                  variant="outline"
                  size="sm"
                  spacing={0}
                  aria-label="Режим ответа"
                >
                  <ToggleGroupItem value="live" className="px-3">
                    Боевой
                  </ToggleGroupItem>
                  <ToggleGroupItem value="test" className="px-3">
                    Тестовый
                  </ToggleGroupItem>
                </ToggleGroup>
                <FieldDescription>
                  {testMode
                    ? 'Сендер или чаттер, который ответил бы автору, вместо этого пишет в тестовую группу: данные автора, ссылку, исходное сообщение и текст своего ответа. Автор ничего не получает.'
                    : 'Выбранные сендеры и чаттеры пишут авторам заявок по-настоящему.'}
                </FieldDescription>
              </Field>

              {testMode && (
                <Field data-invalid={!!errors.replyTestChatId || undefined}>
                  <FieldLabel htmlFor="d-test-chat">ID тестовой группы</FieldLabel>
                  <Input
                    id="d-test-chat"
                    inputMode="numeric"
                    placeholder="-1001234567890"
                    className="font-mono"
                    value={testChatId}
                    onChange={(e) => {
                      setTestChatId(e.target.value)
                      setErrors((x) => ({ ...x, replyTestChatId: '' }))
                    }}
                    aria-invalid={!!errors.replyTestChatId || undefined}
                  />
                  {errors.replyTestChatId ? (
                    <FieldError>{errors.replyTestChatId}</FieldError>
                  ) : (
                    <FieldDescription>
                      Добавьте в эту группу всех сендеров и чаттеров категории — пишут они сами, не бот. Автовыход из «лишних» чатов эту группу не
                      трогает.
                    </FieldDescription>
                  )}
                </Field>
              )}

              <Field>
                <FieldLabel>Куда отвечать</FieldLabel>
                <ToggleGroup
                  value={[replyRoute]}
                  onValueChange={(v) => v[0] && setReplyRoute(v[0] as typeof replyRoute)}
                  variant="outline"
                  size="sm"
                  spacing={0}
                  aria-label="Куда отвечать"
                  className="flex-wrap"
                >
                  {ROUTES.map((r) => (
                    <ToggleGroupItem key={r.value} value={r.value} className="px-3">
                      {r.label}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
                <FieldDescription>{ROUTES.find((r) => r.value === replyRoute)?.description}</FieldDescription>
              </Field>

              <div className={cn('grid items-start gap-4', replyRoute === 'auto' && '2xl:grid-cols-2')}>
              {replyRoute !== 'chat' && (
                <RoleReplyBlock
                  role="sender"
                  categoryId={category.id}
                  title="Сендер · пишет в ЛС"
                  accountNames={names(senders)}
                  accountIds={senders}
                  missing="Сендеры не выбраны — в ЛС напишет аккаунт-парсер. Выберите их на вкладке «Роли аккаунтов»."
                  mode={replyMode}
                  onMode={setReplyMode}
                  template={template}
                  onTemplate={setTemplate}
                  prompt={prompt}
                  onPrompt={setPrompt}
                  model={replyModel}
                  onModel={setReplyModel}
                  delay={senderDelay}
                  onDelay={setSenderDelay}
                  limited={senderLimited}
                  onLimited={setSenderLimited}
                  chatIds={senderChats}
                  onChatIds={setSenderChats}
                  errors={errors}
                  fields={{ template: 'replyTemplate', prompt: 'replyPrompt', model: 'replyModel', delay: 'replyDelaySeconds', chats: 'replyChatIds' }}
                  clearError={(f) => setErrors((x) => ({ ...x, [f]: '' }))}
                  destination="private"
                  previewSender={previewRoleLabel(senders)}
                  chatsHint="Заявки из каких чатов получат личное сообщение от сендера"
                  templateHint="Здравствуйте, {first_name}! Увидел ваше сообщение в «{chat}». Могу помочь — напишите, когда удобно обсудить."
                  promptHint="Нейросеть получает текст заявки, имя автора, название чата и категорию и пишет первое личное сообщение. Текст сохраняется до отправки, поэтому повтор не создаёт другой ответ."
                />
              )}

              {replyRoute !== 'private' && (
                <RoleReplyBlock
                  role="spammer"
                  categoryId={category.id}
                  title="Чаттер · отвечает в чате"
                  accountNames={names(spammers)}
                  accountIds={spammers}
                  missing="Чаттеры не выбраны — в чат ответит аккаунт-парсер."
                  mode={spammerMode}
                  onMode={setSpammerMode}
                  template={spammerTemplate}
                  onTemplate={setSpammerTemplate}
                  prompt={spammerPrompt}
                  onPrompt={setSpammerPrompt}
                  model={spammerModel}
                  onModel={setSpammerModel}
                  delay={spammerDelay}
                  onDelay={setSpammerDelay}
                  limited={spammerLimited}
                  onLimited={setSpammerLimited}
                  chatIds={spammerChats}
                  onChatIds={setSpammerChats}
                  errors={errors}
                  fields={{ template: 'spammerReplyTemplate', prompt: 'spammerReplyPrompt', model: 'spammerReplyModel', delay: 'spammerReplyDelaySeconds', chats: 'spammerReplyChatIds' }}
                  clearError={(f) => setErrors((x) => ({ ...x, [f]: '' }))}
                  destination="chat"
                  previewSender={previewRoleLabel(spammers)}
                  chatsHint="В каких чатах чаттер отвечает на сообщение автора. Чаттер должен состоять в этом чате."
                  templateHint="Здравствуйте, {first_name}! Могу помочь с этим — напишите мне в личные сообщения."
                  promptHint="Нейросеть получает текст заявки, имя автора, название чата и категорию и пишет одну реплику в чат."
                />
              )}
              </div>
            </>
          )}
          <p className="text-xs text-muted-foreground text-pretty">
            Telegram ограничивает сообщения незнакомым людям. Используйте лимит заявок на чат и паузу между запросами, чтобы аккаунт не получил спам-блок.
          </p>
        </FieldGroup>
      </Section>
      </>
      )}

      <SaveActions dirty={dirty} saving={saving} onReset={reset} />
    </form>
  )
}

/** One role's reply settings (sender writes in DM, spammer answers in the chat): chats, text, model, pause. */
function RoleReplyBlock({
  role,
  categoryId,
  title,
  accountNames,
  accountIds,
  missing,
  mode,
  onMode,
  template,
  onTemplate,
  prompt,
  onPrompt,
  model,
  onModel,
  delay,
  onDelay,
  limited,
  onLimited,
  chatIds,
  onChatIds,
  errors,
  fields,
  clearError,
  destination,
  previewSender,
  chatsHint,
  templateHint,
  promptHint,
}: {
  role: 'sender' | 'spammer'
  categoryId: string
  title: string
  accountNames: string[]
  accountIds: string[]
  missing: string
  mode: 'template' | 'ai'
  onMode: (m: 'template' | 'ai') => void
  template: string
  onTemplate: (v: string | ((t: string) => string)) => void
  prompt: string
  onPrompt: (v: string) => void
  model: string
  onModel: (v: string) => void
  delay: string
  onDelay: (v: string) => void
  limited: boolean
  onLimited: (v: boolean) => void
  chatIds: string[]
  onChatIds: (v: string[]) => void
  errors: Record<string, string>
  fields: { template: string; prompt: string; model: string; delay: string; chats: string }
  clearError: (field: string) => void
  destination: 'private' | 'chat'
  previewSender: string
  chatsHint: string
  templateHint: string
  promptHint: string
}) {
  const p = `d-${role}`
  return (
    <section className="flex flex-col gap-4 rounded-lg border p-4" aria-labelledby={`${p}-title`}>
      <div className="flex flex-col gap-1">
        <h3 id={`${p}-title`} className="text-sm font-semibold">
          {title}
        </h3>
        {accountNames.length ? (
          <p className="text-sm">
            <span className="font-medium">{accountNames.join(', ')}</span>
            {accountNames.length > 1 && <span className="text-muted-foreground"> · по очереди</span>}
          </p>
        ) : (
          <p className="text-sm text-warning">{missing}</p>
        )}
      </div>

      <Field data-invalid={!!errors[fields.chats] || undefined}>
        <FieldLabel htmlFor={`${p}-chats`}>В каких чатах</FieldLabel>
        <ReplyChatsPicker
          id={`${p}-chats`}
          accountIds={accountIds}
          limited={limited}
          onLimitedChange={(v) => {
            onLimited(v)
            clearError(fields.chats)
          }}
          value={chatIds}
          onChange={(v) => {
            onChatIds(v)
            clearError(fields.chats)
          }}
          error={errors[fields.chats]}
          roleLabel={role === 'sender' ? 'сендер' : 'чаттер'}
        />
        {!errors[fields.chats] && !limited && <FieldDescription>{chatsHint}</FieldDescription>}
      </Field>

      <Field>
        <FieldLabel>Кто пишет текст</FieldLabel>
        <ToggleGroup value={[mode]} onValueChange={(v) => v[0] && onMode(v[0] as typeof mode)} variant="outline" size="sm" spacing={0} aria-label="Кто пишет текст">
          <ToggleGroupItem value="ai" className="px-3">
            Нейросеть
          </ToggleGroupItem>
          <ToggleGroupItem value="template" className="px-3">
            Шаблон
          </ToggleGroupItem>
        </ToggleGroup>
      </Field>

      {mode === 'ai' && (
        <Field data-invalid={!!errors[fields.model] || undefined}>
          <FieldLabel htmlFor={`${p}-model`}>Модель для ответа</FieldLabel>
          <ModelPicker id={`${p}-model`} value={model} onChange={onModel} invalid={!!errors[fields.model]} />
          {errors[fields.model] ? (
            <FieldError>{errors[fields.model]}</FieldError>
          ) : (
            <FieldDescription>
              {model ? (
                <>
                  Своя модель этой роли.{' '}
                  <button type="button" className="underline underline-offset-2" onClick={() => onModel('')}>
                    Сбросить на модель по умолчанию
                  </button>
                </>
              ) : (
                'Не выбрана — используется модель по умолчанию из настроек.'
              )}
            </FieldDescription>
          )}
        </Field>
      )}

      {mode === 'ai' ? (
        <Field data-invalid={!!errors[fields.prompt] || undefined}>
          <FieldLabel htmlFor={`${p}-prompt`}>Промпт для ответа</FieldLabel>
          <Textarea
            id={`${p}-prompt`}
            rows={7}
            value={prompt}
            onChange={(e) => {
              onPrompt(e.target.value)
              clearError(fields.prompt)
            }}
            aria-invalid={!!errors[fields.prompt] || undefined}
          />
          {errors[fields.prompt] ? <FieldError>{errors[fields.prompt]}</FieldError> : <FieldDescription>{promptHint}</FieldDescription>}
        </Field>
      ) : (
        <Field data-invalid={!!errors[fields.template] || undefined}>
          <FieldLabel htmlFor={`${p}-template`}>Текст сообщения</FieldLabel>
          <Textarea
            id={`${p}-template`}
            rows={5}
            value={template}
            onChange={(e) => {
              onTemplate(e.target.value)
              clearError(fields.template)
            }}
            placeholder={templateHint}
            aria-invalid={!!errors[fields.template] || undefined}
          />
          {errors[fields.template] ? (
            <FieldError>{errors[fields.template]}</FieldError>
          ) : (
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              <span>Подстановки:</span>
              {PLACEHOLDERS.map((ph) => (
                <Button key={ph} type="button" variant="outline" size="xs" className="font-mono" onClick={() => onTemplate((t) => `${t}${ph}`)}>
                  {ph}
                </Button>
              ))}
            </div>
          )}
        </Field>
      )}

      <Field data-invalid={!!errors[fields.delay] || undefined}>
        <FieldLabel htmlFor={`${p}-delay`}>Задержка перед ответом, секунд</FieldLabel>
        <Input
          id={`${p}-delay`}
          type="number"
          inputMode="numeric"
          min={0}
          max={86400}
          step={1}
          value={delay}
          onChange={(e) => {
            onDelay(e.target.value)
            clearError(fields.delay)
          }}
          className="w-32"
          aria-invalid={!!errors[fields.delay] || undefined}
        />
        {errors[fields.delay] ? (
          <FieldError>{errors[fields.delay]}</FieldError>
        ) : (
          <FieldDescription>Сколько ждать после того, как заявка прошла проверку. 0 — отвечать сразу.</FieldDescription>
        )}
      </Field>

      <ReplyPreview categoryId={categoryId} input={{ mode, prompt, model, template, destination }} senderLabel={previewSender} />
    </section>
  )
}

function SaveActions({ dirty, saving, onReset }: { dirty: boolean; saving: boolean; onReset: () => void }) {
  return (
    <div className="flex items-center gap-2">
      <Button type="submit" size="sm" disabled={!dirty || saving}>
        {saving && <Spinner data-icon="inline-start" />}
        Сохранить изменения
      </Button>
      {dirty && (
        <Button type="button" variant="ghost" size="sm" onClick={onReset} disabled={saving}>
          Отменить
        </Button>
      )}
    </div>
  )
}
