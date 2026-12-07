import type { TelegramClient } from 'telegram'
import { z } from 'zod'
import { isWithinSchedule, nextScheduleOpening, normalizeSchedule } from '../category-settings'
import { q, q1 } from '../server/db'
import type { ID } from '../types'
import { generateJson } from './ai-runner'
import { errorText, floodWaitSeconds, logEvent } from './events'
import { joinByLink } from './tg-chats'
import { type ClientProvider, inputPeerFor } from './tg-client'

const MAX_ATTEMPTS = 3

export const provocationSchema = z.object({
  question: z.string().describe('Вопрос провокатора в чат: живой, от первого лица, без рекламы'),
  answer: z.string().describe('Ответ второго участника с рекомендацией, как личный опыт'),
})

interface Scenario {
  id: ID
  name: string
  category_id: ID | null
  brief: string
  asker_account_ids: ID[]
  answerer_account_ids: ID[]
  answer_delay_min: number
  answer_delay_max: number
  chat_cooldown_days: number
  daily_limit: number
  model: string
  enabled: boolean
  category_name: string | null
  schedule: unknown
}

interface Task {
  id: ID
  scenario_id: ID
  chat_link: string
  chat_title: string
  chat_telegram_id: string | null
  status: 'scheduled' | 'asked'
  asker_account_id: ID | null
  answerer_account_id: ID | null
  question: string | null
  answer: string | null
  asked_message_id: string | null
  attempts: number
}

/** Writes a matching question and answer at once, so the recommendation always fits the question it replies to. */
export async function writeProvocation(s: Pick<Scenario, 'brief' | 'model' | 'category_id' | 'category_name'>, chatTitle: string, samples: string[] = []) {
  const out = await generateJson(provocationSchema, {
    stage: 'provocation',
    categoryId: s.category_id,
    model: s.model,
    temperature: 0.9,
    instructions: `Ты пишешь короткую сценку для Telegram-чата: участник А задаёт вопрос, участник Б отвечает рекомендацией.

Задача сценария:
${s.brief.trim()}

Правила:
- Вопрос А — как у обычного жителя: конкретная бытовая ситуация, 1–3 предложения, без названий брендов и ссылок.
- Ответ Б — как личный опыт («мы недавно…», «я обращался…»), естественно упоминает то, что нужно порекомендовать по задаче сценария, 1–3 предложения.
- Пиши в тоне чата, простым языком, без смайликов, хештегов и восклицательных знаков подряд.
- Не повторяй дословно формулировки из задачи сценария — перескажи своими словами.`,
    prompt: [
      `Чат: «${chatTitle}»${s.category_name ? ` · тема: ${s.category_name}` : ''}`,
      ...(samples.length ? ['', 'Как пишут в этом чате (для тона):', ...samples.map((t) => `— ${t.replace(/\s+/g, ' ').slice(0, 200)}`)] : []),
    ].join('\n'),
  })
  const question = out.question.trim()
  const answer = out.answer.trim()
  if (!question || !answer) throw new Error('Нейросеть вернула пустой вопрос или ответ')
  return { question: question.slice(0, 1500), answer: answer.slice(0, 1500) }
}

async function loadScenario(id: ID) {
  return q1<Scenario>(
    `select s.*, c.name as category_name, c.schedule from provocation_scenarios s left join categories c on c.id = s.category_id where s.id = $1`,
    [id],
  )
}

async function claim(status: 'scheduled' | 'asked') {
  const due = status === 'scheduled' ? 'p.scheduled_at' : 'p.answer_due_at'
  return q1<Task>(
    `update provocations set locked_at = now(), attempts = attempts + 1
     where id = (
       select p.id from provocations p join provocation_scenarios s on s.id = p.scenario_id
       where p.status = $1 and ${due} <= now() and s.enabled and (p.locked_at is null or p.locked_at < now() - interval '5 minutes')
       order by ${due} for update of p skip locked limit 1)
     returning id, scenario_id, chat_link, chat_title, chat_telegram_id, status, asker_account_id, answerer_account_id,
               question, answer, asked_message_id::text, attempts`,
    [status],
  )
}

/** Least recently used active account of the list, optionally excluding one. */
async function pickAccount(ids: ID[], exclude: ID | null) {
  const row = await q1<{ id: ID }>(
    `select a.id from telegram_accounts a
     where a.id = any($1::uuid[]) and a.id is distinct from $2 and a.status = 'active' and a.session_encrypted is not null
     order by (select max(coalesce(p.answered_at, p.asked_at)) from provocations p where p.asker_account_id = a.id or p.answerer_account_id = a.id) nulls first, a.created_at
     limit 1`,
    [ids, exclude],
  )
  return row?.id ?? null
}

/** The chat as `accountId` sees it; joins through the link when the account is not a member yet. */
async function chatPeer(client: TelegramClient, accountId: ID, task: Pick<Task, 'chat_link' | 'chat_telegram_id'>) {
  if (task.chat_telegram_id) {
    const own = await q1<{ telegram_id: string; access_hash: string | null }>(
      `select telegram_id, access_hash from telegram_chats where account_id = $1 and telegram_id = $2 and status in ('active', 'stopped') limit 1`,
      [accountId, task.chat_telegram_id],
    )
    if (own) return { peer: inputPeerFor(own), telegramId: own.telegram_id }
  }
  const joined = await joinByLink(client, accountId, task.chat_link)
  if (!joined) throw new Error('Не удалось вступить в чат по ссылке — проверьте, что она действует')
  const row = await q1<{ telegram_id: string; access_hash: string | null }>('select telegram_id, access_hash from telegram_chats where id = $1', [joined.chatId])
  if (!row) throw new Error('Чат не найден после вступления')
  return { peer: inputPeerFor(row), telegramId: row.telegram_id }
}

async function retryOrFail(task: Task, err: unknown) {
  const wait = floodWaitSeconds(err)
  const final = wait === null && task.attempts >= MAX_ATTEMPTS
  const column = task.status === 'scheduled' ? 'scheduled_at' : 'answer_due_at'
  await q(
    `update provocations set locked_at = null, error = $2, status = case when $3 then 'failed' else status end,
       ${column} = now() + make_interval(secs => $4) where id = $1`,
    [task.id, errorText(err), final, wait ?? 600 * task.attempts],
  )
  await logEvent({
    level: final ? 'error' : 'warning',
    type: 'provocation_error',
    accountId: task.status === 'scheduled' ? task.asker_account_id : task.answerer_account_id,
    summary: `Провокатор «${task.chat_title || task.chat_link}»: ${errorText(err)}${final ? '' : ' — повторим позже'}`,
  })
}

/** Moves the task to the next working window or a later slot without spending an attempt. */
async function postpone(task: Task, until: Date, why: string) {
  await q(`update provocations set locked_at = null, attempts = attempts - 1, scheduled_at = $2, error = $3 where id = $1`, [task.id, until, why])
}

async function ask(provider: ClientProvider, task: Task, timezone: string) {
  const s = await loadScenario(task.scenario_id)
  if (!s) return
  const schedule = normalizeSchedule(s.schedule)
  if (schedule.enabled && !isWithinSchedule(schedule, timezone)) {
    const opens = nextScheduleOpening(schedule, timezone)
    if (opens) return postpone(task, new Date(opens.getTime() + Math.random() * 20 * 60_000), 'Ждёт рабочего времени категории')
  }
  const today = await q1<{ n: number }>(`select count(*)::int as n from provocations where scenario_id = $1 and asked_at >= now() - interval '24 hours'`, [s.id])
  if (s.daily_limit > 0 && (today?.n ?? 0) >= s.daily_limit) {
    return postpone(task, new Date(Date.now() + (30 + Math.random() * 60) * 60_000), `Лимит ${s.daily_limit} вопросов в сутки — отложено`)
  }
  const recent = await q1<{ id: ID }>(
    `select id from provocations where chat_link = $1 and id <> $2 and asked_at >= now() - make_interval(days => $3) limit 1`,
    [task.chat_link, task.id, s.chat_cooldown_days],
  )
  if (recent) {
    await q(`update provocations set status = 'cancelled', locked_at = null, error = $2 where id = $1`, [task.id, `В этом чате уже был вопрос за последние ${s.chat_cooldown_days} дн.`])
    return
  }

  const asker = await pickAccount(s.asker_account_ids, null)
  const answerer = await pickAccount(s.answerer_account_ids, asker)
  if (!asker) throw new Error('Нет активного аккаунта-провокатора — авторизуйте аккаунты сценария')
  if (!answerer) throw new Error('Нет активного отвечающего аккаунта, отличного от провокатора')

  let { question, answer } = task
  if (!question || !answer) {
    const samples = task.chat_telegram_id
      ? (
          await q<{ text: string }>(
            `select m.text from incoming_messages m join telegram_chats c on c.id = m.chat_id where c.telegram_id = $1 order by m.received_at desc limit 5`,
            [task.chat_telegram_id],
          )
        ).map((r) => r.text)
      : []
    ;({ question, answer } = await writeProvocation(s, task.chat_title || task.chat_link, samples))
    await q('update provocations set question = $2, answer = $3 where id = $1', [task.id, question, answer])
  }

  // The answerer joins first: a fresh member answering a minute after joining looks staged.
  const answererClient = (await provider(answerer)).client
  await chatPeer(answererClient, answerer, task)
  const { client } = await provider(asker)
  const target = await chatPeer(client, asker, task)
  const sent = await client.sendMessage(target.peer, { message: question })
  const delayMin = Math.max(1, s.answer_delay_min)
  const delayMax = Math.max(delayMin, s.answer_delay_max)
  const delaySec = Math.round((delayMin + Math.random() * (delayMax - delayMin)) * 60)
  await q(
    `update provocations set status = 'asked', asked_at = now(), asked_message_id = $2, chat_telegram_id = $3, asker_account_id = $4,
       answerer_account_id = $5, answer_due_at = now() + make_interval(secs => $6), attempts = 0, locked_at = null, error = null where id = $1`,
    [task.id, sent?.id ?? null, target.telegramId, asker, answerer, delaySec],
  )
  await logEvent({ level: 'info', type: 'provocation_sent', accountId: asker, summary: `Провокатор задал вопрос в «${task.chat_title || task.chat_link}» · сценарий «${s.name}»` })
}

async function reply(provider: ClientProvider, task: Task) {
  if (!task.answerer_account_id || !task.answer) throw new Error('У задачи нет отвечающего или текста ответа')
  const { client } = await provider(task.answerer_account_id)
  const target = await chatPeer(client, task.answerer_account_id, task)
  // Message ids are shared only in supergroups; in a basic group the answer goes without a quote.
  const replyTo = target.telegramId.startsWith('-100') && task.asked_message_id ? Number(task.asked_message_id) : undefined
  await client.sendMessage(target.peer, { message: task.answer, ...(replyTo ? { replyTo } : {}) })
  await q(`update provocations set status = 'done', answered_at = now(), locked_at = null, error = null where id = $1`, [task.id])
  await logEvent({ level: 'info', type: 'provocation_sent', accountId: task.answerer_account_id, summary: `Отвечающий порекомендовал в «${task.chat_title || task.chat_link}»` })
}

/** Answers first: they are due at a precise moment after the question, new questions can wait a cycle. */
export async function runProvocations(provider: ClientProvider, opts: { deadline: number }) {
  const errors: string[] = []
  let sent = 0
  const tz = (await q1<{ tz: string | null }>(`select data->>'timezone' as tz from app_settings where id = 1`).catch(() => null))?.tz || 'Europe/Moscow'
  for (const status of ['asked', 'scheduled'] as const) {
    for (let i = 0; i < 10 && Date.now() < opts.deadline; i++) {
      const task = await claim(status)
      if (!task) break
      try {
        if (status === 'asked') await reply(provider, task)
        else await ask(provider, task, tz)
        sent++
      } catch (err) {
        errors.push(`Провокатор: ${errorText(err)}`)
        await retryOrFail(task, err)
      }
    }
  }
  return { sent, errors }
}
