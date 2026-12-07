import type { FilterMatch, FilterRule, ID } from './types'

export interface RuleEvaluation {
  rule: FilterRule
  matchedValues: string[]
  satisfied: boolean
}

export interface FilterEvaluation {
  passed: boolean
  reason: string | null
  matches: FilterMatch[]
  evaluations: RuleEvaluation[]
}

/** Workspace-wide stop words are injected as synthetic rules with ids starting with this prefix. */
export const GLOBAL_RULE_PREFIX = 'global:'

export function normalizeText(text: string) {
  return text.toLowerCase().replace(/ё/g, 'е')
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Combo value "помоч + бойц|фронт": every "+" part must appear somewhere in the message, in any order;
 * "|" lists alternatives inside a part. A plain value is a one-part combo with one alternative.
 */
function parseCombo(value: string) {
  return value
    .split('+')
    .map((part) =>
      part
        .split('|')
        .map((alt) => normalizeText(alt.trim()))
        .filter(Boolean),
    )
    .filter((alts) => alts.length > 0)
}

/** Every word a value can match — used to highlight hits. */
export function comboParts(value: string) {
  return parseCombo(value).flat()
}

/** Keyword mask: `*` — any number of letters or digits, `?` — exactly one. "прод*" matches продам, продаю, продажа. */
export function isMask(value: string) {
  return /[*?]/.test(value)
}

const maskCache = new Map<string, RegExp>()
const wordCache = new Map<string, RegExp>()

function maskRegExp(needle: string, mode: FilterRule['matchMode']) {
  const key = `${mode}:${needle}`
  let re = maskCache.get(key)
  if (!re) {
    const body = needle
      .split('')
      .map((ch) => (ch === '*' ? '[\\p{L}\\p{N}]*' : ch === '?' ? '[\\p{L}\\p{N}]' : escapeRegExp(ch)))
      .join('')
    re = mode === 'substring' ? new RegExp(body, 'u') : new RegExp(`(^|[^\\p{L}\\p{N}])${body}($|[^\\p{L}\\p{N}])`, 'u')
    if (maskCache.size > 2000) maskCache.clear()
    maskCache.set(key, re)
  }
  return re
}

function matchesOne(text: string, needle: string, mode: FilterRule['matchMode']) {
  if (isMask(needle)) {
    const head = needle.split(/[*?]/, 1)[0]
    if (head && !text.includes(head)) return false
    return maskRegExp(needle, mode).test(text)
  }
  if (mode === 'substring') return text.includes(needle)
  // Cheap pre-check: a word can't match if it isn't even a substring. Compiling a regex per word per message
  // dominated filter time on word-mode rules with hundreds of values.
  if (!text.includes(needle)) return false
  let re = wordCache.get(needle)
  if (!re) {
    re = new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(needle)}($|[^\\p{L}\\p{N}])`, 'u')
    if (wordCache.size > 5000) wordCache.clear()
    wordCache.set(needle, re)
  }
  return re.test(text)
}

function matches(text: string, value: string, mode: FilterRule['matchMode']) {
  const parts = parseCombo(value)
  return parts.length > 0 && parts.every((alts) => alts.some((a) => matchesOne(text, a, mode)))
}

/**
 * A short reply like "Перевела 500" under a fundraising post carries the topic only in the post it answers.
 * For combos the parent may supply some parts, but the reply itself must supply at least one — so a bare
 * "Спасибо" under the same post still does not match.
 */
function matchesWithParent(text: string, parent: string, value: string, mode: FilterRule['matchMode']) {
  const parts = parseCombo(value)
  if (parts.length < 2) return false
  const inText = (alts: string[]) => alts.some((a) => matchesOne(text, a, mode))
  return parts.some(inText) && parts.every((alts) => inText(alts) || alts.some((a) => matchesOne(parent, a, mode)))
}

/**
 * Порядок проверки: стоп-слова → обязательные слова → ключевые слова.
 * Правила, привязанные к конкретному чату, применяются только к сообщениям из этого чата.
 * `replyToText` — сообщение, на которое ответил автор: оно дополняет комбинации ключевых слов,
 * но стоп-слова проверяются только по самому сообщению.
 */
export function evaluateFilters(
  text: string,
  rules: FilterRule[],
  options: { categoryId: ID; chatId?: ID | null; replyToText?: string | null },
): FilterEvaluation {
  const normalized = normalizeText(text)
  const parent = options.replyToText?.trim() ? normalizeText(options.replyToText) : null
  const applicable = rules
    .filter((r) => r.active && r.categoryId === options.categoryId)
    .filter((r) => r.chatId === null || r.chatId === options.chatId)
    .sort((a, b) => a.priority - b.priority)

  const evaluations: RuleEvaluation[] = applicable.map((rule) => {
    const useParent = parent !== null && rule.type !== 'exclude_any'
    const matchedValues = rule.values.filter(
      (v) => matches(normalized, v, rule.matchMode) || (useParent && matchesWithParent(normalized, parent, v, rule.matchMode)),
    )
    const satisfied =
      rule.type === 'exclude_any'
        ? matchedValues.length === 0
        : rule.type === 'include_all'
          ? matchedValues.length === rule.values.length
          : matchedValues.length > 0
    return { rule, matchedValues, satisfied }
  })

  const toMatches = (e: RuleEvaluation): FilterMatch[] =>
    e.matchedValues.map((value) => ({ ruleId: e.rule.id, ruleName: e.rule.name, type: e.rule.type, value }))

  const allMatches = evaluations.flatMap(toMatches)

  // Global stop words alone never make a category "configured": without its own rules everything would pass.
  if (!applicable.some((r) => !r.id.startsWith(GLOBAL_RULE_PREFIX))) {
    return {
      passed: false,
      reason: 'Для категории нет активных правил фильтрации',
      matches: [],
      evaluations,
    }
  }

  const excluded = evaluations.find((e) => e.rule.type === 'exclude_any' && !e.satisfied)
  if (excluded) {
    return {
      passed: false,
      reason: `Стоп-слово «${excluded.matchedValues[0]}» в правиле «${excluded.rule.name}»`,
      matches: allMatches,
      evaluations,
    }
  }

  const missingRequired = evaluations.find((e) => e.rule.type === 'include_all' && !e.satisfied)
  if (missingRequired) {
    const missing = missingRequired.rule.values.filter((v) => !missingRequired.matchedValues.includes(v))
    return {
      passed: false,
      reason: `Нет обязательных слов (${missing.join(', ')}) из правила «${missingRequired.rule.name}»`,
      matches: allMatches,
      evaluations,
    }
  }

  const includeRules = evaluations.filter((e) => e.rule.type === 'include_any')
  if (includeRules.length > 0 && !includeRules.some((e) => e.satisfied)) {
    return {
      passed: false,
      reason: 'Не найдено ни одного ключевого слова',
      matches: allMatches,
      evaluations,
    }
  }

  return { passed: true, reason: null, matches: allMatches, evaluations }
}
