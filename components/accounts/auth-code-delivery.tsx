'use client'

import { useEffect, useState } from 'react'
import type { AccountView, AuthCodeType } from '@/lib/api/service'

const NEXT_LABEL: Partial<Record<AuthCodeType, string>> = {
  sms: 'Отправить по SMS',
  call: 'Позвонить с кодом',
  missed_call: 'Пропущенный звонок',
  fragment: 'Отправить через Fragment',
}

export function describeDelivery(code: NonNullable<AccountView['authCode']>) {
  const len = code.length ? `${code.length}-значный код` : 'Код'
  switch (code.type) {
    case 'app':
      return `${len} отправлен в приложение Telegram — откройте чат «Telegram» (служебные уведомления) на телефоне или компьютере, где этот аккаунт уже открыт. SMS при этом не приходит.`
    case 'sms':
      return `${len} отправлен по SMS на номер аккаунта.`
    case 'call':
      return `Telegram позвонит на номер аккаунта и продиктует ${len.toLowerCase()}.`
    case 'missed_call':
      return `Telegram сделает пропущенный звонок — код это последние ${code.length ?? ''} цифр входящего номера${code.hint ? ` (номер начинается с ${code.hint})` : ''}.`
    case 'email':
      return `${len} отправлен на email ${code.hint ?? 'аккаунта'}. Проверьте также папку «Спам».`
    case 'fragment':
      return `${len} отправлен через Fragment${code.hint ? `: ${code.hint}` : ''}.`
    default:
      return 'Telegram отправил код, но не сообщил куда. Проверьте приложение Telegram и SMS.'
  }
}

/** Seconds until Telegram allows resending; re-renders once per second while counting down. */
export function useResendCountdown(resendAt: string | null) {
  const target = resendAt ? new Date(resendAt).getTime() : 0
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!target || target <= Date.now()) return
    const t = setInterval(() => {
      setNow(Date.now())
      if (Date.now() >= target) clearInterval(t)
    }, 1000)
    return () => clearInterval(t)
  }, [target])
  return target ? Math.max(0, Math.ceil((target - now) / 1000)) : 0
}

export function resendLabel(code: AccountView['authCode']) {
  return (code?.nextType && NEXT_LABEL[code.nextType]) || 'Отправить код повторно'
}
