import { Api } from 'telegram'
import type { AuthCodeType } from '../api/service'

export interface SentCodeInfo {
  type: AuthCodeType
  length: number | null
  hint: string | null
}

/** Maps auth.SentCodeType* to a stable string we can store and show in the panel. */
export function describeSentCodeType(t: Api.auth.TypeSentCodeType | undefined): SentCodeInfo {
  if (t instanceof Api.auth.SentCodeTypeApp) return { type: 'app', length: t.length, hint: null }
  if (t instanceof Api.auth.SentCodeTypeSms) return { type: 'sms', length: t.length, hint: null }
  if (t instanceof Api.auth.SentCodeTypeFirebaseSms) return { type: 'sms', length: t.length, hint: null }
  if (t instanceof Api.auth.SentCodeTypeSmsWord || t instanceof Api.auth.SentCodeTypeSmsPhrase) return { type: 'sms', length: null, hint: null }
  if (t instanceof Api.auth.SentCodeTypeFragmentSms) return { type: 'fragment', length: t.length, hint: t.url }
  if (t instanceof Api.auth.SentCodeTypeCall) return { type: 'call', length: t.length, hint: null }
  if (t instanceof Api.auth.SentCodeTypeFlashCall || t instanceof Api.auth.SentCodeTypeMissedCall) return { type: 'missed_call', length: 'length' in t ? t.length : null, hint: 'prefix' in t ? t.prefix : null }
  if (t instanceof Api.auth.SentCodeTypeEmailCode) return { type: 'email', length: t.length, hint: t.emailPattern }
  if (t instanceof Api.auth.SentCodeTypeSetUpEmailRequired) return { type: 'email_setup_required', length: null, hint: null }
  return { type: 'unknown', length: null, hint: null }
}

export function describeNextType(t: Api.auth.TypeCodeType | undefined): AuthCodeType | null {
  if (t instanceof Api.auth.CodeTypeSms) return 'sms'
  if (t instanceof Api.auth.CodeTypeCall) return 'call'
  if (t instanceof Api.auth.CodeTypeFlashCall || t instanceof Api.auth.CodeTypeMissedCall) return 'missed_call'
  if (t instanceof Api.auth.CodeTypeFragmentSms) return 'fragment'
  return null
}

export const CODE_TYPE_LABEL: Record<AuthCodeType, string> = {
  app: 'в приложение Telegram (чат «Telegram» на других устройствах)',
  sms: 'по SMS',
  fragment: 'через Fragment',
  call: 'звонком',
  missed_call: 'пропущенным звонком (код — последние цифры номера)',
  email: 'на email',
  email_setup_required: '— Telegram требует привязать email для входа',
  qr: 'через QR-код',
  unknown: 'неизвестным способом',
}
