'use client'

import { useState } from 'react'
import { KeyRoundIcon, PencilIcon, PlusIcon, ShieldCheckIcon, Trash2Icon, UsersIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { EmptyState, ErrorState, TableSkeletonRows } from '@/components/shared/data-states'
import { Mono, RelativeTime } from '@/components/shared/primitives'
import { PermissionEditor } from './permission-editor'
import { api, errorMessage, revalidate, useAdmins } from '@/lib/api/hooks'
import { ADMIN_LOGIN_RE, MIN_NEW_ADMIN_PASSWORD, type AdminAccount } from '@/lib/api/admins'
import { covers, describePermissions, ROLE_PRESETS, type Permissions } from '@/lib/permissions'
import { useAccess } from '@/lib/use-access'

function generatePassword() {
  const alphabet = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  const bytes = crypto.getRandomValues(new Uint32Array(14))
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('')
}

function AdminDialog({ admin, open, onOpenChange }: { admin: AdminAccount | null; open: boolean; onOpenChange: (o: boolean) => void }) {
  const { me } = useAccess()
  const isNew = !admin
  const [login, setLogin] = useState(admin?.login ?? '')
  const [name, setName] = useState(admin?.name ?? '')
  const [password, setPassword] = useState('')
  const [permissions, setPermissions] = useState<Permissions>(admin?.permissions ?? ROLE_PRESETS[1].permissions)
  const [active, setActive] = useState(admin?.active ?? true)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    if (!name.trim()) return setError('Укажите имя администратора')
    if (isNew) {
      if (!ADMIN_LOGIN_RE.test(login)) return setError('Логин: 3–32 символа, латиница в нижнем регистре, цифры, точка, дефис, подчёркивание')
      if (password.length < MIN_NEW_ADMIN_PASSWORD) return setError(`Пароль не короче ${MIN_NEW_ADMIN_PASSWORD} символов`)
    }
    setPending(true)
    try {
      if (admin) await api.updateAdmin(admin.id, { name: name.trim(), permissions, active })
      else await api.createAdmin({ login, name: name.trim(), password, permissions })
      await revalidate('admins', 'audit')
      toast.success(isNew ? `Администратор «${name.trim()}» создан` : 'Изменения сохранены')
      onOpenChange(false)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !pending && onOpenChange(o)}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-2xl">
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>{isNew ? 'Новый администратор' : `Администратор «${admin.name}»`}</DialogTitle>
            <DialogDescription>
              {isNew
                ? 'Он будет входить по своему логину и паролю. Все его изменения попадут в журнал действий.'
                : 'Права применяются сразу: уже открытая сессия обновится при следующем действии.'}
            </DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="admin-name">Имя</FieldLabel>
                <Input id="admin-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Анна, оператор" maxLength={80} autoComplete="off" />
                <FieldDescription>Показывается в журнале действий.</FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="admin-login">Логин</FieldLabel>
                <Input
                  id="admin-login"
                  value={login}
                  onChange={(e) => setLogin(e.target.value.toLowerCase())}
                  placeholder="anna"
                  disabled={!isNew}
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  className="font-mono"
                />
                {!isNew && <FieldDescription>Логин изменить нельзя.</FieldDescription>}
              </Field>
            </div>
            {isNew && (
              <Field>
                <FieldLabel htmlFor="admin-password">Пароль</FieldLabel>
                <div className="flex gap-2">
                  <Input
                    id="admin-password"
                    type="text"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    autoComplete="new-password"
                    spellCheck={false}
                    className="font-mono"
                  />
                  <Button type="button" variant="outline" onClick={() => setPassword(generatePassword())}>
                    Сгенерировать
                  </Button>
                </div>
                <FieldDescription>Не короче {MIN_NEW_ADMIN_PASSWORD} символов. Передайте его администратору — повторно показать пароль нельзя, только сбросить.</FieldDescription>
              </Field>
            )}
            {!isNew && (
              <Field orientation="horizontal">
                <Switch id="admin-active" checked={active} onCheckedChange={setActive} />
                <FieldLabel htmlFor="admin-active">Вход разрешён</FieldLabel>
              </Field>
            )}
            <Field>
              <FieldLabel>Права доступа</FieldLabel>
              <PermissionEditor value={permissions} onChange={setPermissions} maxPermissions={me && !me.isOwner ? me.permissions : undefined} />
            </Field>
            {error && <FieldError>{error}</FieldError>}
          </FieldGroup>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={pending}>
              Отмена
            </Button>
            <Button type="submit" disabled={pending}>
              {pending && <Spinner data-icon="inline-start" />}
              {isNew ? 'Создать' : 'Сохранить'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function ResetPasswordDialog({ admin, onClose }: { admin: AdminAccount | null; onClose: () => void }) {
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!admin) return
    if (password.length < MIN_NEW_ADMIN_PASSWORD) return setError(`Пароль не короче ${MIN_NEW_ADMIN_PASSWORD} символов`)
    setPending(true)
    try {
      await api.resetAdminPassword(admin.id, password)
      await revalidate('audit')
      toast.success(`Пароль для «${admin.name}» изменён, его сессии завершены`)
      setPassword('')
      onClose()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog open={!!admin} onOpenChange={(o) => !o && !pending && onClose()}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>Сбросить пароль</DialogTitle>
            <DialogDescription>
              Новый пароль для «{admin?.name}». Все его текущие сессии будут завершены.
            </DialogDescription>
          </DialogHeader>
          <Field data-invalid={!!error || undefined}>
            <FieldLabel htmlFor="reset-password">Новый пароль</FieldLabel>
            <div className="flex gap-2">
              <Input
                id="reset-password"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value)
                  setError(null)
                }}
                autoComplete="new-password"
                spellCheck={false}
                className="font-mono"
              />
              <Button type="button" variant="outline" onClick={() => setPassword(generatePassword())}>
                Сгенерировать
              </Button>
            </div>
            {error && <FieldError>{error}</FieldError>}
          </Field>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} disabled={pending}>
              Отмена
            </Button>
            <Button type="submit" disabled={pending}>
              {pending && <Spinner data-icon="inline-start" />}
              Сбросить
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function AdminList() {
  const { me, can } = useAccess()
  const canEdit = can('admins', 'edit')
  const { data, error, isLoading, mutate } = useAdmins()
  const [editing, setEditing] = useState<AdminAccount | 'new' | null>(null)
  const [resetting, setResetting] = useState<AdminAccount | null>(null)
  const [deleting, setDeleting] = useState<AdminAccount | null>(null)

  if (error) return <ErrorState error={error} onRetry={() => mutate()} />

  /** Менять можно только тех, чьи права не выше собственных; владельца — никому. */
  const manageable = (a: AdminAccount) => canEdit && !a.isOwner && a.id !== me?.id && (me?.isOwner || (me && covers(me.permissions, a.permissions)))

  return (
    <div className="overflow-hidden rounded-lg border bg-card">
      <div className="flex items-center justify-between gap-3 border-b px-4 py-2.5">
        <span className="text-xs text-muted-foreground">
          {data ? `Администраторов: ${data.length}` : ''}
        </span>
        {canEdit && (
          <Button size="sm" onClick={() => setEditing('new')}>
            <PlusIcon data-icon="inline-start" />
            Добавить администратора
          </Button>
        )}
      </div>
      {data && data.length === 0 ? (
        <div className="p-4">
          <EmptyState icon={UsersIcon} title="Администраторов нет" description="Добавьте сотрудника, чтобы он входил по своему логину и паролю." />
        </div>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Администратор</TableHead>
              <TableHead>Права</TableHead>
              <TableHead>Последний вход</TableHead>
              <TableHead className="text-right">Изменений за 30 дн.</TableHead>
              <TableHead className="w-28">
                <span className="sr-only">Действия</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading && !data ? (
              <TableSkeletonRows cols={5} rows={3} />
            ) : (
              data?.map((a) => (
                <TableRow key={a.id}>
                  <TableCell>
                    <div className="flex flex-col">
                      <span className="flex items-center gap-2 text-sm font-medium">
                        {a.name}
                        {a.isOwner && (
                          <Badge variant="secondary" className="gap-1">
                            <ShieldCheckIcon className="size-3" />
                            Владелец
                          </Badge>
                        )}
                        {a.id === me?.id && <Badge variant="outline">Вы</Badge>}
                        {!a.active && <Badge variant="destructive">Отключён</Badge>}
                      </span>
                      <Mono className="text-xs text-muted-foreground">{a.login}</Mono>
                    </div>
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">{describePermissions(a.permissions)}</TableCell>
                  <TableCell className="text-xs text-muted-foreground">{a.lastLoginAt ? <RelativeTime iso={a.lastLoginAt} /> : 'Не входил'}</TableCell>
                  <TableCell className="text-right text-sm tabular">{a.changes30d}</TableCell>
                  <TableCell>
                    {manageable(a) && (
                      <div className="flex justify-end gap-0.5">
                        <Button variant="ghost" size="icon-sm" aria-label={`Изменить: ${a.name}`} onClick={() => setEditing(a)}>
                          <PencilIcon />
                        </Button>
                        <Button variant="ghost" size="icon-sm" aria-label={`Сбросить пароль: ${a.name}`} onClick={() => setResetting(a)}>
                          <KeyRoundIcon />
                        </Button>
                        <Button variant="ghost" size="icon-sm" aria-label={`Удалить: ${a.name}`} onClick={() => setDeleting(a)}>
                          <Trash2Icon />
                        </Button>
                      </div>
                    )}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      )}
      {editing && (
        <AdminDialog
          key={editing === 'new' ? 'new' : editing.id}
          admin={editing === 'new' ? null : editing}
          open
          onOpenChange={(o) => !o && setEditing(null)}
        />
      )}
      <ResetPasswordDialog key={resetting?.id ?? 'none'} admin={resetting} onClose={() => setResetting(null)} />
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title="Удалить администратора?"
        description={`«${deleting?.name}» больше не сможет войти. Записи о его действиях в журнале сохранятся. Если нужно лишь приостановить доступ, отключите вход при редактировании.`}
        confirmLabel="Удалить"
        destructive
        onConfirm={async () => {
          if (!deleting) return
          await api.deleteAdmin(deleting.id)
          await revalidate('admins', 'audit')
          toast.success('Администратор удалён')
        }}
      />
    </div>
  )
}
