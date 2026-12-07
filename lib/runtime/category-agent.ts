import { z } from 'zod'
import { q, q1 } from '../server/db'
import type { AppSettings, ID } from '../types'
import { generateJson } from './ai-runner'
import { DEFAULT_LOSS_THRESHOLD, getChatLossReport } from './chat-health'
import { errorText } from './events'

const DAYS = 7

/** Catalog titles that are almost never worth monitoring; Telegram admins also kick parsers from them most often. */
const JUNK_PATTERN =
  'крипт|crypto|usdt|btc|биткоин|nft|airdrop|p2p|обменник|арбитраж|трейд|forex|форекс|казино|casino|ставк|беттинг|барахолк|adult|18\\+|xxx|интим|эскорт|знакомств'

const STAGE_LABELS: Record<string, string> = {
  no_keyword: 'нет ключевых слов',
  stop_word: 'стоп-слова',
  duplicate: 'дубли',
  limit: 'лимиты',
  config: 'настройки категории',
  filter_other: 'другие фильтры',
  passed: 'прошли фильтр',
  ai1_rejected: 'отклонил AI № 1',
  operator: 'отклонил оператор',
  applications: 'заявок',
  error: 'ошибки обработки',
}

export interface AgentFacts {
  category: { name: string; description: string; status: string }
  rules: { keywords: number; keywordSample: string[]; stopWords: number }
  funnel: Record<string, number> & { received: number }
  aiRejections: { chat: string; text: string; reason: string }[]
  chats: { active: number; silent: number }
  topByVolume: { title: string; received: number; passed: number; rejected: number; applications: number }[]
  topByPassed: { title: string; passed: number; rejected: number; applications: number }[]
  losses: { lost24: number; usualPerDay: number; spike: string | null; accounts: { name: string; lost24: number; kicked24: number; chats: number }[] }
  catalog: { kicked: number; junk: number; junkExamples: string[] }
  brokenAccounts: { name: string; status: string; error: string }[]
}

export async function collectAgentFacts(categoryId: ID, tz: string, lossThreshold: number): Promise<AgentFacts> {
  const window = [categoryId, DAYS]
  const [cat, rules, stages, rejections, chats, byVolume, byPassed, losses, kicks, catalog, junkTitles, broken] = await Promise.all([
    q1<{ name: string; description: string; status: string }>('select name, description, status from categories where id = $1', [categoryId]),
    q<{ type: string; values: string[] }>(`select type, "values" from filter_rules where category_id = $1 and active`, [categoryId]),
    q<{ stage: string; n: number }>(
      `select case
         when r.outcome = 'application' then 'applications'
         when r.outcome = 'error' or r.status = 'failed' then 'error'
         when r.outcome = 'ai1_rejected' and r.rejection_reason = 'Оператор отметил 👎' then 'operator'
         when r.outcome = 'ai1_rejected' then 'ai1_rejected'
         when r.filter_passed then 'passed'
         when r.rejection_reason like 'Стоп-слово%' then 'stop_word'
         when r.rejection_reason like 'Повтор%' then 'duplicate'
         when r.rejection_reason like 'Достигнут лимит%' then 'limit'
         when r.rejection_reason like 'Нет обязательных слов%' or r.rejection_reason = 'Не найдено ни одного ключевого слова' then 'no_keyword'
         when r.rejection_reason = 'Для категории нет активных правил фильтрации' or r.rejection_reason like '%приостановлена'
           or r.rejection_reason = 'Чату не назначена категория' then 'config'
         when r.outcome is null then 'pending'
         else 'filter_other' end as stage,
         count(*)::int as n
       from incoming_messages m join processing_results r on r.message_id = m.id
       where m.category_id = $1 and m.received_at >= now() - make_interval(days => $2)
       group by 1`,
      window,
    ),
    q<{ chat: string; text: string; reason: string }>(
      `select coalesce(c.title, '') as chat, left(m.text, 220) as text, r.rejection_reason as reason
       from incoming_messages m join processing_results r on r.message_id = m.id left join telegram_chats c on c.id = m.chat_id
       where m.category_id = $1 and m.received_at >= now() - make_interval(days => $2)
         and r.outcome = 'ai1_rejected' and r.rejection_reason like 'AI № 1:%'
       order by m.received_at desc limit 8`,
      window,
    ),
    q1<{ active: number; silent: number }>(
      `select count(*)::int as active,
              count(*) filter (where not exists (
                select 1 from incoming_messages m where m.chat_id = c.id and m.received_at >= now() - make_interval(days => $2)))::int as silent
       from telegram_chats c where c.category_id = $1 and c.status = 'active'`,
      window,
    ),
    q<{ title: string; received: number; passed: number; rejected: number; applications: number }>(
      `select coalesce(c.title, 'Без названия') as title, count(*)::int as received,
              count(*) filter (where r.filter_passed)::int as passed,
              count(*) filter (where r.outcome = 'ai1_rejected')::int as rejected,
              count(*) filter (where r.outcome = 'application')::int as applications
       from incoming_messages m join processing_results r on r.message_id = m.id join telegram_chats c on c.id = m.chat_id
       where m.category_id = $1 and m.received_at >= now() - make_interval(days => $2)
       group by c.id, c.title order by received desc limit 12`,
      window,
    ),
    q<{ title: string; passed: number; rejected: number; applications: number }>(
      `select coalesce(c.title, 'Без названия') as title, count(*) filter (where r.filter_passed)::int as passed,
              count(*) filter (where r.outcome = 'ai1_rejected')::int as rejected,
              count(*) filter (where r.outcome = 'application')::int as applications
       from incoming_messages m join processing_results r on r.message_id = m.id join telegram_chats c on c.id = m.chat_id
       where m.category_id = $1 and m.received_at >= now() - make_interval(days => $2) and r.filter_passed
       group by c.id, c.title order by passed desc limit 8`,
      window,
    ),
    getChatLossReport(tz, lossThreshold),
    q<{ name: string; n: number }>(
      `select a.display_name as name, count(*)::int as n
       from catalog_assignments ca join telegram_accounts a on a.id = ca.account_id
       where ca.state = 'kicked' and ca.left_at >= now() - interval '24 hours'
       group by a.display_name`,
    ),
    q1<{ kicked: number; junk: number }>(
      `select count(distinct cc.id) filter (where not exists (
                select 1 from catalog_assignments x where x.catalog_chat_id = cc.id and x.state in ('joined', 'pending')))::int as kicked,
              count(distinct cc.id) filter (where coalesce(cc.title, '') || ' ' || coalesce(cc.username, '') ~* $1)::int as junk
       from catalog_chats cc join catalog_assignments ca on ca.catalog_chat_id = cc.id`,
      [JUNK_PATTERN],
    ),
    q<{ title: string }>(
      `select coalesce(nullif(title, ''), username, link) as title from catalog_chats
       where coalesce(title, '') || ' ' || coalesce(username, '') ~* $1 order by updated_at desc limit 8`,
      [JUNK_PATTERN],
    ),
    q<{ name: string; status: string; error: string | null }>(
      `select display_name as name, status, last_error as error from telegram_accounts
       where status not in ('active', 'paused') order by display_name`,
    ),
  ])
  if (!cat) throw new Error('Категория не найдена')

  const funnel: AgentFacts['funnel'] = { received: 0 }
  for (const s of stages) {
    funnel[s.stage] = s.n
    funnel.received += s.n
  }
  // "Passed" counts everything that got through the filters, whatever AI decided afterwards.
  funnel.passed = (funnel.passed ?? 0) + (funnel.ai1_rejected ?? 0) + (funnel.operator ?? 0) + (funnel.applications ?? 0)

  const keywords = rules.filter((r) => r.type !== 'exclude_any').flatMap((r) => r.values)
  const kicked = new Map(kicks.map((k) => [k.name, k.n]))

  return {
    category: { name: cat.name, description: cat.description.slice(0, 600), status: cat.status },
    rules: { keywords: keywords.length, keywordSample: keywords.slice(0, 25), stopWords: rules.filter((r) => r.type === 'exclude_any').flatMap((r) => r.values).length },
    funnel,
    aiRejections: rejections.map((r) => ({ chat: r.chat, text: r.text.replace(/\s+/g, ' '), reason: r.reason.replace(/^AI № 1:\s*/, '').slice(0, 160) })),
    chats: chats ?? { active: 0, silent: 0 },
    topByVolume: byVolume,
    topByPassed: byPassed,
    losses: {
      lost24: losses.lost24,
      usualPerDay: Math.round(losses.usualPerDay),
      spike: losses.spike,
      accounts: losses.accounts
        .filter((a) => a.lost24 > 0 || kicked.has(a.name))
        .slice(0, 6)
        .map((a) => ({ name: a.name, lost24: a.lost24, kicked24: kicked.get(a.name) ?? 0, chats: a.chats })),
    },
    catalog: { kicked: catalog?.kicked ?? 0, junk: catalog?.junk ?? 0, junkExamples: junkTitles.map((t) => t.title) },
    brokenAccounts: broken.map((b) => ({ name: b.name, status: b.status, error: (b.error ?? '').slice(0, 120) })),
  }
}

const pct = (n: number, total: number) => (total > 0 ? ` (${((n / total) * 100).toFixed(n / total < 0.01 ? 2 : 0)}%)` : '')
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

function funnelLines(f: AgentFacts['funnel']) {
  const order = ['no_keyword', 'stop_word', 'duplicate', 'limit', 'config', 'filter_other', 'passed', 'ai1_rejected', 'operator', 'applications', 'error']
  return [
    `Воронка за ${DAYS} дней · пришло ${f.received}`,
    ...order.filter((k) => f[k] || k === 'passed' || k === 'applications').map((k) => `  ${STAGE_LABELS[k]}: ${f[k] ?? 0}${pct(f[k] ?? 0, f.received)}`),
  ]
}

function factLines(f: AgentFacts) {
  const lines: string[] = []
  if (f.topByVolume.length) {
    lines.push('', 'Откуда идёт трафик (пришло / прошло / заявок):')
    f.topByVolume.slice(0, 6).forEach((c) => lines.push(`  ${cut(c.title, 40)} — ${c.received} / ${c.passed} / ${c.applications}`))
  }
  lines.push('', `Чатов в мониторинге: ${f.chats.active}, молчали ${DAYS} дн.: ${f.chats.silent}`)
  const l = f.losses
  lines.push(`Потеряно чатов за сутки: ${l.lost24} (обычно ~${l.usualPerDay})`)
  l.accounts.slice(0, 4).forEach((a) => lines.push(`  ${a.name}: −${a.lost24}${a.kicked24 ? `, исключений ${a.kicked24}` : ''}`))
  if (f.catalog.kicked || f.catalog.junk) lines.push(`Каталог: исключены отовсюду ${f.catalog.kicked}, мусорных по названию ${f.catalog.junk}`)
  if (f.brokenAccounts.length) lines.push(`Аккаунты с проблемами: ${f.brokenAccounts.map((a) => `${a.name} (${a.status})`).join(', ')}`)
  return lines
}

const Analysis = z.object({
  verdict: z.string().describe('Одна фраза: главное, что сейчас мешает заявкам'),
  findings: z.array(z.string()).max(5).describe('Пронумерованные выводы с цифрами и названиями чатов'),
  actions: z.array(z.string()).max(5).describe('Конкретные действия для администратора'),
})

const INSTRUCTIONS = `Ты агент-аналитик системы, которая читает Telegram-чаты, отсеивает сообщения фильтрами (ключевые и стоп-слова),
проверяет прошедшие через AI № 1 и превращает подходящие в заявки для категории. Каждый день ты получаешь факты по одной категории
и пишешь администратору короткий разбор на русском.

Как рассуждать:
- Сравни этапы воронки: где теряется больше всего и нормально ли это. Если AI № 1 отклоняет почти всё прошедшее — посмотри на примеры
  отказов: это значит, что ключевые слова ловят нерелевантные сообщения или чаты не по теме.
- По списку чатов с трафиком оцени, тематические ли это источники для категории или общие региональные/флудилки. Называй чаты.
- Потери чатов сравни с обычным уровнем; назови аккаунты с аномалией и долю исключений. Мусорные чаты каталога (крипта, барахолки,
  adult, арбитраж) предложи убрать.
- Аккаунты со статусом auth_required/error требуют повторного входа.
Правила: опирайся только на переданные факты, ничего не выдумывай, указывай цифры. Каждый пункт — одно-два предложения, без воды
и без markdown. Если всё в норме — так и скажи и не придумывай проблем.`

export async function buildAgentReport(categoryId: ID, tz: string) {
  const s = await q1<{ data: AppSettings }>('select data from app_settings where id = 1')
  const facts = await collectAgentFacts(categoryId, tz, s?.data?.alertLostChatsPerDay ?? DEFAULT_LOSS_THRESHOLD)
  const date = new Intl.DateTimeFormat('ru-RU', { timeZone: tz, day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date())
  const head = [`Агент-аналитик · ${facts.category.name} · ${date}`, '', ...funnelLines(facts.funnel)]

  let analysis: string[]
  try {
    const a = await generateJson(Analysis, {
      stage: 'report_agent',
      categoryId,
      instructions: INSTRUCTIONS,
      prompt: JSON.stringify(facts),
      temperature: 0.3,
      timeoutMs: 90_000,
    })
    analysis = [
      '',
      a.verdict,
      ...(a.findings.length ? ['', 'Выводы:', ...a.findings.map((s, i) => `${i + 1}. ${s}`)] : []),
      ...(a.actions.length ? ['', 'Что сделать:', ...a.actions.map((s) => `• ${s}`)] : []),
    ]
  } catch (err) {
    analysis = ['', `Выводы не сформированы: ${cut(errorText(err), 200)}`]
  }

  const text = [...head, ...analysis, ...factLines(facts)].join('\n')
  return text.length > 4000 ? `${text.slice(0, 3990)}…` : text
}
