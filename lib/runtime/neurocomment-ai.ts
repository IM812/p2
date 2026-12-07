import { generateText, Output } from 'ai'
import { z } from 'zod'
import {
  EMPTY_PROFILE,
  GENERATION_PRINCIPLES,
  type NeurocommentProfile,
  type NeurocommentStyle,
  type PostAnalysis,
  type QualityCheck,
  STYLE_PRESETS,
} from '../neurocomment'
import { PipelineConfigError } from '../pipeline/process'
import { aiProblem, defaultModelFor, loadAiConfig, resolveModel } from './ai-runner'
import { type AiCallStage, recordAiCall } from './ai-usage'

/** The subset of settings every AI stage needs. */
export interface CommentBrief {
  profile: NeurocommentProfile
  prompt: string
  model: string
  minQuality: number
  variantsCount: number
}

export interface PostContext {
  channelTitle: string
  post: string
  discussion: string[]
  /** Our own recently published comments: generation must not repeat them. */
  history: string[]
}

const clamp = (n: unknown) => Math.max(0, Math.min(100, Math.round(Number(n) || 0)))

const LENGTH_RULE = {
  short: { text: '1–2 коротких предложения', max: 220 },
  medium: { text: '2–3 предложения', max: 420 },
  long: { text: '3–5 предложений', max: 750 },
} as const

const EXPERTISE_RULE = {
  basic: 'Уровень знаний — заинтересованный новичок: без терминов, простыми словами.',
  confident: 'Уровень знаний — уверенный практик: можно термины, если они понятны аудитории.',
  expert: 'Уровень знаний — эксперт: точные формулировки, профессиональные детали, но без лекций.',
} as const

const FORMALITY_RULE = {
  informal: 'Разговорный стиль, можно безлично или на «ты».',
  neutral: 'Обычный разговорный стиль, без обращений на «вы» и без канцелярита.',
  formal: 'Сдержанный формальный стиль, обращение на «вы».',
} as const

const QUESTION_RULE = {
  never: 'Не задавай вопросов.',
  sometimes: 'Вопрос — только если он естественно продолжает обсуждение; не в каждом варианте.',
  often: 'Старайся закончить уместным вопросом, который продолжает обсуждение.',
} as const

export function resolveStyle(profile: NeurocommentProfile): NeurocommentStyle {
  const id = profile.behavior.styleId
  return [...STYLE_PRESETS, ...profile.customStyles].find((s) => s.id === id) ?? STYLE_PRESETS[0]
}

export function normalizeProfile(raw: unknown): NeurocommentProfile {
  const p = (raw && typeof raw === 'object' ? raw : {}) as Partial<NeurocommentProfile>
  return {
    project: { ...EMPTY_PROFILE.project, ...(p.project ?? {}) },
    behavior: { ...EMPTY_PROFILE.behavior, ...(p.behavior ?? {}) },
    customStyles: Array.isArray(p.customStyles) ? p.customStyles : [],
    restrictions: typeof p.restrictions === 'string' ? p.restrictions : '',
  }
}

function projectBlock(profile: NeurocommentProfile) {
  const p = profile.project
  const lines = [
    ['Проект', p.description],
    ['Ниша', p.niche],
    ['Направления', p.directions],
    ['Целевая аудитория', p.audience],
    ['Преимущества', p.advantages],
    ['Дополнительно', p.extra],
  ]
    .filter(([, v]) => v.trim())
    .map(([k, v]) => `${k}: ${v.trim()}`)
  return lines.length ? lines.join('\n') : 'Проект не описан: оценивай только общую уместность комментария.'
}

function behaviorRules(brief: CommentBrief) {
  const b = brief.profile.behavior
  const style = resolveStyle(brief.profile)
  const len = LENGTH_RULE[b.length] ?? LENGTH_RULE.short
  return [
    `Стиль «${style.name}»: ${style.instructions}`,
    b.tone.trim() ? `Тональность: ${b.tone.trim()}.` : null,
    `Длина: ${len.text}, не более ${len.max} символов.`,
    EXPERTISE_RULE[b.expertise] ?? EXPERTISE_RULE.confident,
    FORMALITY_RULE[b.formality] ?? FORMALITY_RULE.neutral,
    QUESTION_RULE[b.questions] ?? QUESTION_RULE.sometimes,
    b.brandMentions === 'when_relevant'
      ? 'Бренд проекта можно упомянуть один раз и только если это прямо отвечает на тему поста; без рекламы.'
      : 'Не упоминай бренд и проект.',
    b.links ? 'Ссылку можно добавить только если она прямо нужна по теме; не более одной.' : 'Без ссылок, @упоминаний и хэштегов.',
    brief.profile.restrictions.trim() ? `Запреты пользователя: ${brief.profile.restrictions.trim()}` : null,
    brief.prompt.trim() ? `Дополнительные указания: ${brief.prompt.trim()}` : null,
  ].filter(Boolean) as string[]
}

async function modelFor(brief: Pick<CommentBrief, 'model'>, stage: AiCallStage) {
  const config = await loadAiConfig()
  const problem = aiProblem(config)
  if (problem) throw new PipelineConfigError(problem)
  const model = brief.model.trim() || (await defaultModelFor(stage))
  return { id: model, languageModel: resolveModel(config, model, stage) }
}

async function structured<S extends z.ZodTypeAny>(
  stage: AiCallStage,
  brief: Pick<CommentBrief, 'model'>,
  schema: S,
  instructions: string,
  prompt: string,
  temperature: number,
  timeoutMs = 60_000,
): Promise<z.infer<S>> {
  const model = await modelFor(brief, stage)
  const result = await generateText({
    model: model.languageModel,
    // OpenAI-compatible providers use json_object mode, which requires the word "JSON" in the messages.
    instructions: `${instructions}\n\nОтвет верни строго в формате JSON.`,
    prompt,
    temperature,
    maxRetries: 2,
    abortSignal: AbortSignal.timeout(timeoutMs),
    output: Output.object({ schema }),
  })
  await recordAiCall({ stage, model: model.id, usage: { inputTokens: result.usage.inputTokens ?? null, outputTokens: result.usage.outputTokens ?? null } })
  return schema.parse(result.output)
}

function postBlock(ctx: PostContext) {
  const parts = [`Канал: «${ctx.channelTitle}»`, '', 'Пост:', '"""', ctx.post.slice(0, 3500), '"""']
  if (ctx.discussion.length) {
    parts.push('', 'Уже есть комментарии под постом (от старых к новым):', ...ctx.discussion.slice(-12).map((c, i) => `${i + 1}. ${c.slice(0, 400)}`))
  } else {
    parts.push('', 'Комментариев под постом пока нет.')
  }
  return parts.join('\n')
}

const analysisItemSchema = z.object({
  index: z.number().describe('номер поста, начиная с 1'),
  topicMatch: z.number().describe('0–100: соответствие тематике проекта'),
  audienceInterest: z.number().describe('0–100: интерес для целевой аудитории'),
  canEngage: z.boolean().describe('можно ли органично участвовать в обсуждении'),
  suitable: z.boolean().describe('подходит ли пост для комментария вообще'),
  spam: z.boolean().describe('реклама, розыгрыш, спам, скам, 18+; тематика СВО спамом не является'),
  relevance: z.number().describe('0–100: итоговая релевантность'),
  // Output tokens cost several times more than input and this runs on every post: keep the explanations terse.
  summary: z.string().describe('о чём пост, до 6 слов'),
  reason: z.string().describe('почему такая оценка, до 6 слов'),
})

const analysisSchema = z.object({ results: z.array(analysisItemSchema) })

/** Posts this long are judged by their beginning: the topic is clear from the first few sentences. */
const ANALYSIS_POST_CHARS = 800

/** Obvious paid placements are rejected without a paid AI call. */
const AD_MARKERS = /\berid\b|#реклам|на правах рекламы|^\s*реклама\b|розыгрыш|giveaway|промокод/iu

export function obviousAd(post: string) {
  return AD_MARKERS.test(post)
}

function toAnalysis(out: z.infer<typeof analysisItemSchema>): PostAnalysis {
  let relevance = clamp(out.relevance)
  if (out.spam || !out.suitable) relevance = Math.min(relevance, 20)
  return {
    relevance,
    topicMatch: clamp(out.topicMatch),
    audienceInterest: clamp(out.audienceInterest),
    canEngage: out.canEngage,
    suitable: out.suitable,
    spam: out.spam,
    summary: out.summary.trim().slice(0, 500),
    reason: out.reason.trim().slice(0, 800),
  }
}

/** Scores a post 0–100 against the project; spam or unsuitable posts are forced to a low score. */
export async function analyzePost(brief: CommentBrief, ctx: PostContext): Promise<PostAnalysis> {
  const [one] = await analyzePosts(brief, [ctx])
  if (!one) throw new Error('Нейросеть не вернула оценку поста')
  return one
}

/**
 * Scores several posts in one request. The project brief and rules are most of the prompt, so sending them once
 * per batch instead of once per post cuts the analysis cost several times. A post the model skipped comes back null.
 */
export async function analyzePosts(brief: CommentBrief, posts: PostContext[]): Promise<(PostAnalysis | null)[]> {
  if (!posts.length) return []
  const list = posts.map((ctx, i) => [`Пост ${i + 1}. Канал: «${ctx.channelTitle}»`, '"""', ctx.post.slice(0, ANALYSIS_POST_CHARS), '"""'].join('\n')).join('\n\n')
  const out = await structured(
    'neurocomment_analysis',
    brief,
    analysisSchema,
    `Ты — аналитик контента. Оцени каждую публикацию Telegram-канала для проекта, который хочет участвовать в обсуждениях по своей теме. Оценивай посты независимо друг от друга и верни по одному результату на каждый пост с его номером в index.

${projectBlock(brief.profile)}

Как оценивать:
- topicMatch — пересечение темы поста с нишей и направлениями проекта. Посты на саму тему проекта и на близкие к ней темы (например, СВО и всё, что с ней связано: новости с фронта, бойцы, их семьи, тыл, волонтёрство, помощь армии, патриотика, ветераны) считай подходящими: для близкой темы topicMatch не ниже 60.
- audienceInterest — интересна ли тема описанной аудитории. Если аудитория проекта живёт этой темой, близкие по теме новости ей интересны.
- canEngage — можно ли отреагировать живой репликой читателя по смыслу поста. Для постов по теме или рядом с ней — true: достаточно уместной реакции, не обязательно экспертного добавления.
- suitable = false только если пост — реклама, розыгрыш, опрос без текста, репост без смысла, траурное объявление о гибели конкретных людей, призыв к насилию или комментарии там явно неуместны. Новость по теме СВО или близкой теме сама по себе НЕ причина для suitable = false.
- spam = true только при признаках спама, мошенничества, рекламы чужих услуг или 18+. Военная или политическая тематика сама по себе спамом не считается.
- relevance — взвешенная итоговая оценка; при spam или suitable = false — не выше 20.
Не занижай оценку только потому, что пост не про сам проект: если он по теме или рядом с ней и под ним уместна живая реакция, ставь 60–85.`,
    list,
    0,
    90_000,
  )
  return posts.map((_, i) => {
    const r = out.results.find((x) => Math.round(x.index) === i + 1) ?? (out.results.length === posts.length ? out.results[i] : undefined)
    return r ? toAnalysis(r) : null
  })
}

const generationSchema = z.object({
  skip: z.boolean().describe('true, если по существу добавить нечего и комментировать не нужно'),
  reason: z.string().describe('коротко: почему такие варианты или почему пропуск'),
  variants: z
    .array(z.object({ text: z.string().describe('текст комментария'), angle: z.string().describe('подход варианта в 2–4 словах') }))
    .describe('разные по подходу варианты комментария'),
})

export interface GenerationFeedback {
  /** Variants rejected earlier, with the reasons: the next round must not repeat their mistakes. */
  rejected: { text: string; issues: string[] }[]
  instructions?: string
}

export async function generateVariants(brief: CommentBrief, ctx: PostContext, analysis: PostAnalysis | null, feedback?: GenerationFeedback) {
  const count = Math.max(1, Math.min(5, brief.variantsCount))
  const parts = [postBlock(ctx)]
  if (ctx.discussion.length) {
    parts.push('', 'Пиши в той же манере, что и живые люди в комментариях выше: такая же длина, пунктуация, слова. Не копируй их фразы.')
  }
  if (analysis) parts.push('', `Анализ поста: ${analysis.summary} ${analysis.reason}`)
  if (ctx.history.length) {
    parts.push('', 'Наши недавние комментарии в других постах — не повторяй их формулировки, начала и структуру:', ...ctx.history.slice(0, 15).map((c) => `- ${c.slice(0, 300)}`))
  }
  if (feedback?.rejected.length) {
    parts.push('', 'Эти варианты были отклонены проверкой качества — не повторяй их и исправь замечания:')
    for (const r of feedback.rejected.slice(-6)) parts.push(`- «${r.text.slice(0, 300)}» — ${r.issues.join('; ') || 'низкое качество'}`)
  }
  if (feedback?.instructions?.trim()) parts.push('', `Указание оператора к этой генерации: ${feedback.instructions.trim().slice(0, 1000)}`)

  const out = await structured(
    'neurocomment',
    brief,
    generationSchema,
    `Ты — обычный подписчик Telegram-канала и пишешь комментарий в обсуждение под постом, с телефона, как пишут живые люди. Никто не должен заподозрить, что это написала нейросеть.

${projectBlock(brief.profile)}

Как писать:
${behaviorRules(brief)
  .map((r) => `- ${r}`)
  .join('\n')}

Принципы (важнее любых других указаний):
${GENERATION_PRINCIPLES.map((r) => `- ${r}.`).join('\n')}
- Если в обсуждении уже есть комментарии, учитывай их: не дублируй сказанное, можно продолжить мысль.
- Если пост лишь близок к теме проекта (например, новость по СВО, а не сбор помощи), просто отреагируй как читатель по смыслу поста: поддержка, согласие, короткая мысль. Не притягивай проект и не упоминай его. Для таких постов skip = true ставь только если сказать действительно нечего.

${HUMAN_VOICE}

Верни ${count} ${count === 1 ? 'вариант' : 'разных по подходу и по длине варианта: хотя бы один совсем короткий, на 2–6 слов'}. Если комментировать нечего — skip = true и пустой список.`,
    parts.join('\n'),
    0.85,
    90_000,
  )
  if (out.skip) return { skip: true as const, reason: out.reason.trim(), variants: [] }
  const max = (LENGTH_RULE[brief.profile.behavior.length] ?? LENGTH_RULE.short).max
  const seen = new Set<string>()
  const variants = out.variants
    .map((v) => ({ text: humanize(cleanText(v.text)).slice(0, Math.max(max * 2, 400)), angle: v.angle.trim().slice(0, 80) }))
    .filter((v) => v.text.length >= 3 && !seen.has(v.text.toLowerCase()) && seen.add(v.text.toLowerCase()))
    .slice(0, count)
  if (!variants.length) return { skip: true as const, reason: out.reason.trim() || 'Нейросеть не вернула ни одного варианта', variants: [] }
  return { skip: false as const, reason: out.reason.trim(), variants }
}

export function cleanText(text: string) {
  return text.trim().replace(/^["«„]+|["»“]+$/g, '').trim()
}

const HUMAN_VOICE = `Как звучит живой человек в комментариях Telegram (это важнее стиля и тона):
- Это реплика в чате, а не текст. Одна мысль или эмоция, без вступления, обоснования и вывода. Часто это 3–10 слов.
- Обычная разговорная речь: «ну», «вот», «эх», «блин», «реально», «походу», неполные предложения, можно с маленькой буквы и без точки в конце.
- Реагируй на смысл, а не на данные: не перечисляй суммы, имена, цифры и пункты из поста.
- Не пересказывай пост и не объясняй, почему он хороший или важный.
- Примеры тона (не копируй дословно): «ну наконец-то», «мужики, удачи там», «жесть конечно», «а на какой участок повезут?», «сильно, без слов», «вот это правильно».

Так пишет нейросеть — так НЕ пиши:
- Зачины-оценки: «Хорошо, что…», «Важно, что…», «Ценно, что…», «Здорово, что…», «Приятно…», «Отрадно…», «Радует, что…».
- Схема «наблюдение + пожелание»: сначала оценка поста, потом «Пусть…», «Берегите себя», «Сил всем», «Держитесь». Дежурное пожелание в конце — максимум в одном варианте из трёх, и не тем же, что в наших прошлых комментариях.
- Длинное тире «—», точка с запятой, двоеточие перед объяснением, кавычки-ёлочки, идеально расставленные запятые в длинном предложении.
- Книжные и газетные обороты: «это как раз тот момент», «многое говорит», «в нужный момент», «по делу», «на максимальной концентрации», «внушает доверие», «важная работа», «отдельное спасибо», «организованная работа».
- Деепричастные обороты и два предложения одинаковой длины подряд.
- Пиши на языке поста.`

/** Removes typographic tells a person typing on a phone would not produce. */
export function humanize(text: string) {
  let t = text
    .replace(/\s+[—–]\s+/g, () => (Math.random() < 0.5 ? ', ' : ' - '))
    .replace(/[—–]/g, '-')
    .replace(/;/g, ',')
    .replace(/[«»„“”]/g, '"')
    .replace(/…/g, '...')
    .replace(/,\s*,/g, ',')
    .replace(/\s{2,}/g, ' ')
    .trim()
  if (/[^.]\.$/.test(t) && Math.random() < 0.7) t = t.slice(0, -1)
  if (/^[А-ЯЁ][а-яё]/.test(t) && Math.random() < 0.3) t = t[0].toLowerCase() + t.slice(1)
  return t
}

const AI_TELLS: [RegExp, string][] = [
  [/(^|[.!?]\s*)(хорошо|важно|ценно|здорово|отрадно|радует|приятно),?\s+(что|когда|видеть)/i, 'Зачин-оценка вроде «Хорошо, что…» — так пишет нейросеть'],
  [/это как раз|многое говорит|в нужный момент|на максимальной концентрации|организованная работа|отдельное спасибо|внушает|по делу(?![а-яё])/i, 'Книжный оборот, живые люди так не пишут'],
]

const STOCK_WISHES = /берегите себя|держитесь|сил (вам|всем|ребятам)|пусть (вс[её]|скорее|поскорее|ребятам|генератор|доед)|храни (вас )?(бог|господь)|с богом/i

function aiTellIssues(text: string, history: string[]) {
  const issues = AI_TELLS.filter(([re]) => re.test(text)).map(([, msg]) => msg)
  const wish = text.match(STOCK_WISHES)?.[0].toLowerCase()
  if (wish && history.slice(0, 15).filter((h) => h.toLowerCase().includes(wish)).length >= 2) {
    issues.push(`Дежурное пожелание «${wish}» уже было в наших прошлых комментариях`)
  }
  return issues
}

const qualitySchema = z.object({
  results: z.array(
    z.object({
      index: z.number().describe('номер варианта, начиная с 1'),
      context: z.number().describe('0–100: соответствие посту и обсуждению'),
      naturalness: z.number().describe('0–100: естественность, похоже ли на живую человеческую речь'),
      repetition: z.number().describe('0–100: оригинальность; низко, если повторяет наши прошлые комментарии или шаблоны'),
      factual: z.number().describe('0–100: достоверность; низко при выдуманных фактах, цифрах или личном опыте'),
      promotional: z.number().describe('0–100: отсутствие рекламности; низко при навязчивой рекламе'),
      style: z.number().describe('0–100: соблюдение заданного стиля и правил'),
      platform: z.number().describe('0–100: уместность в Telegram-обсуждении и соблюдение запретов'),
      issues: z.array(z.string()).describe('конкретные замечания; пусто, если замечаний нет'),
    }),
  ),
})

const LINK_RE = /(https?:\/\/|www\.|t\.me\/|\b[a-z0-9-]+\.(ru|com|io|net|org|рф)\b)/i
const MENTION_RE = /(^|\s)@[a-z0-9_]{4,}/i
const HASHTAG_RE = /(^|\s)#[\p{L}0-9_]+/u
const TEMPLATE_RE = /^(отличн|классн|супер|спасибо за|полезн(ый|ая) (пост|информац)|согласен|круто)/i

function words(text: string) {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2)
}

/** Highest word-overlap (Jaccard) with any earlier comment: catches the model reusing its own phrasing. */
export function similarity(text: string, others: string[]) {
  const a = new Set(words(text))
  if (!a.size) return 0
  let best = 0
  for (const o of others) {
    const b = new Set(words(o))
    if (!b.size) continue
    let inter = 0
    for (const w of a) if (b.has(w)) inter++
    best = Math.max(best, inter / (a.size + b.size - inter))
  }
  return best
}

/** Rule checks that must hold regardless of what the model thinks. */
function ruleIssues(text: string, brief: CommentBrief, history: string[], post: string) {
  const issues: string[] = []
  const postNumbers = new Set((post.match(/\d[\d\s.,]*\d|\d/g) ?? []).map((n) => n.replace(/\D/g, '')).filter((n) => n.length >= 3))
  const echoed = (text.match(/\d[\d\s.,]*\d|\d/g) ?? []).map((n) => n.replace(/\D/g, '')).filter((n) => postNumbers.has(n))
  if (echoed.length) issues.push('Пересказывает цифры и суммы из поста — реагируй на смысл, а не на данные')
  if (/внушает доверие|приятно видеть|спасибо за (вашу|вашу|прозрачность|отчёт|отчет)|важная работа|так держать/i.test(text)) {
    issues.push('Шаблонная похвала автору вместо живой реакции')
  }
  const b = brief.profile.behavior
  const max = (LENGTH_RULE[b.length] ?? LENGTH_RULE.short).max
  if (text.length > max * 1.3) issues.push(`Слишком длинный: ${text.length} символов при лимите ${max}`)
  if (!b.links && LINK_RE.test(text)) issues.push('Содержит ссылку, хотя ссылки запрещены')
  if (!b.links && MENTION_RE.test(text)) issues.push('Содержит @упоминание')
  if (HASHTAG_RE.test(text)) issues.push('Содержит хэштег')
  if (TEMPLATE_RE.test(text)) issues.push('Начинается с шаблонной фразы')
  issues.push(...aiTellIssues(text, history))
  if (b.questions === 'never' && text.includes('?')) issues.push('Содержит вопрос, хотя вопросы запрещены')
  const sim = similarity(text, history)
  if (sim >= 0.5) issues.push(`Похож на прошлый комментарий (совпадение слов ${Math.round(sim * 100)}%)`)
  return { issues, similarity: sim }
}

const WEIGHTS = { context: 0.22, naturalness: 0.16, repetition: 0.12, factual: 0.18, promotional: 0.14, style: 0.1, platform: 0.08 } as const
/** Any of these below the floor fails the variant even with a good average: a lie or an ad is never "mostly fine". */
const CRITICAL = ['context', 'factual', 'promotional', 'platform'] as const
const CRITICAL_FLOOR = 50

export async function checkQuality(brief: CommentBrief, ctx: PostContext, texts: string[]): Promise<QualityCheck[]> {
  if (!texts.length) return []
  const out = await structured(
    'neurocomment_quality',
    brief,
    qualitySchema,
    `Ты — строгий редактор, проверяющий комментарии перед публикацией в обсуждении Telegram-канала. Оцени каждый вариант по шкале 0–100 по каждому критерию (100 — идеально).

${projectBlock(brief.profile)}

Правила, по которым писался комментарий:
${behaviorRules(brief)
  .map((r) => `- ${r}`)
  .join('\n')}
${GENERATION_PRINCIPLES.map((r) => `- ${r}.`).join('\n')}

Особенно строго:
- factual — любые цифры, факты или «у меня было так» без опоры на пост: не выше 40.
- promotional — призыв купить, написать в личку, перейти по ссылке, навязанный бренд: не выше 30.
- context — комментарий мог бы стоять под любым постом: не выше 40.
- naturalness — представь, что это читает обычный подписчик: если он заподозрит нейросеть (гладкие книжные фразы, оценка поста + пожелание, «Хорошо, что…», «Пусть…», объяснение очевидного), не выше 50. Короткая простая реплика с разговорными словами и без идеальной пунктуации — это хорошо, не снижай за это.
- Короткая реакция без новой информации («жесть конечно», «главное не тянуть, согласен») — нормальная живая реплика. Если она по смыслу отвечает именно на этот пост, не снижай context и style за краткость, «мало конкретики» или «не добавляет пользы» и не пиши об этом в issues.
- В issues пиши только то, что реально мешает публикации, а не пожелания «можно было бы конкретнее».
В issues перечисли конкретные проблемы по-русски.`,
    [postBlock(ctx), '', ctx.history.length ? `Наши прошлые комментарии:\n${ctx.history.slice(0, 15).map((h) => `- ${h.slice(0, 300)}`).join('\n')}\n` : '', 'Варианты на проверку:', ...texts.map((t, i) => `${i + 1}. ${t}`)].join('\n'),
    0,
  )

  return texts.map((text, i) => {
    const r = out.results.find((x) => Math.round(x.index) === i + 1) ?? out.results[i]
    const rules = ruleIssues(text, brief, ctx.history, ctx.post)
    const scores = {
      context: clamp(r?.context),
      naturalness: clamp(r?.naturalness),
      repetition: Math.min(clamp(r?.repetition), Math.round((1 - rules.similarity) * 100)),
      factual: clamp(r?.factual),
      promotional: clamp(r?.promotional),
      style: clamp(r?.style),
      platform: rules.issues.length ? Math.min(clamp(r?.platform), 40) : clamp(r?.platform),
    }
    const score = Math.round(Object.entries(WEIGHTS).reduce((sum, [k, w]) => sum + scores[k as keyof typeof WEIGHTS] * w, 0))
    const issues = [...rules.issues, ...(r?.issues ?? []).map((s) => s.trim()).filter(Boolean)].slice(0, 10)
    const passed = !!r && score >= brief.minQuality && CRITICAL.every((k) => scores[k] >= CRITICAL_FLOOR) && rules.issues.length === 0
    return { score, passed, ...scores, issues }
  })
}
