'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { api, errorMessage } from '@/lib/api/hooks'
import { MIN_NEW_ADMIN_PASSWORD } from '@/lib/api/admins'

export function ChangePasswordDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [repeat, setRepeat] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)

  function close(o: boolean) {
    if (pending) return
    if (!o) {
      setCurrent('')
      setNext('')
      setRepeat('')
      setError(null)
    }
    onOpenChange(o)
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    if (next.length < MIN_NEW_ADMIN_PASSWORD) return setError(`Новый пароль не короче ${MIN_NEW_ADMIN_PASSWORD} символов`)
    if (next !== repeat) return setError('Пароли не совпадают')
    setPending(true)
    try {
      await api.changeMyPassword(current, next)
      toast.success('Пароль изменён')
      setCurrent('')
      setNext('')
      setRepeat('')
      onOpenChange(false)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>Сменить пароль</DialogTitle>
            <DialogDescription>Новый пароль понадобится при следующем входе.</DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="pw-current">Текущий пароль</FieldLabel>
              <Input id="pw-current" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
            </Field>
            <Field>
              <FieldLabel htmlFor="pw-next">Новый пароль</FieldLabel>
              <Input id="pw-next" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
            </Field>
            <Field>
              <FieldLabel htmlFor="pw-repeat">Повторите новый пароль</FieldLabel>
              <Input id="pw-repeat" type="password" autoComplete="new-password" value={repeat} onChange={(e) => setRepeat(e.target.value)} />
            </Field>
            {error && <FieldError>{error}</FieldError>}
          </FieldGroup>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => close(false)} disabled={pending}>
              Отмена
            </Button>
            <Button type="submit" disabled={pending || !current || !next}>
              {pending && <Spinner data-icon="inline-start" />}
              Сменить
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
