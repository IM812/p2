'use client'

import { useState } from 'react'
import { AlertTriangleIcon, EyeIcon, EyeOffIcon } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'

export function LoginForm({ next, configured }: { next: string; configured: boolean }) {
  const [login, setLogin] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const [capsLock, setCapsLock] = useState(false)

  if (!configured) {
    return (
      <Alert variant="destructive">
        <AlertTriangleIcon />
        <AlertTitle>Вход не настроен</AlertTitle>
        <AlertDescription>Задайте переменные окружения ADMIN_LOGIN и ADMIN_PASSWORD (пароль не короче 6 символов) и перезапустите приложение.</AlertDescription>
      </Alert>
    )
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setPending(true)
    setError(null)
    try {
      const res = await fetch('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ login, password }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error ?? 'Не удалось войти')
      window.location.href = next
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось войти')
      setPending(false)
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <Field data-invalid={!!error || undefined}>
        <FieldLabel htmlFor="admin-login">Логин</FieldLabel>
        <Input
          id="admin-login"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          value={login}
          onChange={(e) => setLogin(e.target.value)}
          aria-invalid={!!error || undefined}
          className="h-10"
          autoFocus
        />
      </Field>
      <Field data-invalid={!!error || undefined}>
        <FieldLabel htmlFor="admin-password">Пароль</FieldLabel>
        <div className="relative">
          <Input
            id="admin-password"
            type={showPassword ? 'text' : 'password'}
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            onKeyUp={(e) => setCapsLock(e.getModifierState('CapsLock'))}
            aria-invalid={!!error || undefined}
            className="h-10 pr-10"
          />
          <button
            type="button"
            onClick={() => setShowPassword((v) => !v)}
            aria-label={showPassword ? 'Скрыть пароль' : 'Показать пароль'}
            aria-pressed={showPassword}
            className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-muted-foreground outline-none hover:text-foreground focus-visible:text-foreground"
          >
            {showPassword ? <EyeOffIcon aria-hidden className="size-4" /> : <EyeIcon aria-hidden className="size-4" />}
          </button>
        </div>
        {error ? <FieldError>{error}</FieldError> : capsLock && <p className="text-xs text-warning">Включён Caps Lock</p>}
      </Field>
      <Button type="submit" size="lg" className="h-10" disabled={pending || !login.trim() || !password}>
        {pending && <Spinner data-icon="inline-start" />}
        Войти
      </Button>
    </form>
  )
}
