'use client'

import { useState } from 'react'
import Link from 'next/link'
import { ExternalLinkIcon, EyeOffIcon, KeyRoundIcon, PlayIcon, PlusIcon, RotateCcwIcon, Trash2Icon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { ErrorState, TableEmptyRow, TableSkeletonRows } from '@/components/shared/data-states'
import { PageBody, PageHeader, Section } from '@/components/shared/page-header'
import { RelativeTime } from '@/components/shared/primitives'
import { FilterSelect, TablePagination, Toolbar } from '@/components/shared/table-controls'
import { api, errorMessage, revalidate, useCategories, useVkAccounts, useVkLeads, useVkSources } from '@/lib/api/hooks'
import type { VkAccount, VkLeadStatus, VkRole } from '@/lib/api/growth'
import { ServiceError } from '@/lib/api/service'
import { formatNumber } from '@/lib/format'
import { Pill, VK_LEAD_STATUS, VK_ROLE_LABEL } from './labels'

/** VK Admin app, implicit flow: wall + groups + messages + offline. The token is in the address bar after "access_token=". */
const TOKEN_URL =
  'https://oauth.vk.com/authorize?client_id=6121396&scope=339968&redirect_uri=https://oauth.vk.com/blank.html&display=page&response_type=token&revoke=1'

const ROLES: VkRole[] = ['parser', 'sender', 'spammer']

export function VkPage() {
  const [running, setRunning] = useState(false)
  async function runNow() {
    setRunning(true)
    try {
      const r = await api.runVkNow()
      await revalidate('vk-leads', 'vk-sources', 'vk-accounts')
      toast.success(`Групп проверено: ${r.checked}, новых лидов: ${r.found}, ответов: ${r.replied}`, r.errors.length ? { description: r.errors.slice(0, 3).join('\n') } : undefined)
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setRunning(false)
    }
  }
  return (
    <>
      <PageHeader
        title="ВКонтакте"
        description="Парсинг постов и комментариев в группах ВК, ответы сендерами в ЛС и чаттерами в комментариях. Группы и правила задаются в категории."
        actions={
          <Button variant="outline" size="sm" onClick={runNow} disabled={running}>
            {running ? <Spinner data-icon="inline-start" /> : <PlayIcon data-icon="inline-start" />}
            Проверить группы сейчас
          </Button>
        }
      />
      <PageBody>
        <Tabs defaultValue="leads" className="gap-4">
          <TabsList>
            <TabsTrigger value="leads">Лиды</TabsTrigger>
            <TabsTrigger value="accounts">VK-аккаунты</TabsTrigger>
            <TabsTrigger value="sources">Группы</TabsTrigger>
          </TabsList>
          <TabsContent value="leads">
            <LeadsTab />
          </TabsContent>
          <TabsContent value="accounts">
            <AccountsTab />
          </TabsContent>
          <TabsContent value="sources">
            <SourcesTab />
          </TabsContent>
        </Tabs>
      </PageBody>
    </>
  )
}

function LeadsTab() {
  const { data: categories } = useCategories()
  const [categoryId, setCategoryId] = useState<string | undefined>()
  const [status, setStatus] = useState<VkLeadStatus | undefined>()
  const [page, setPage] = useState(1)
  const { data, error, isLoading, mutate } = useVkLeads({ categoryId, status, page })
  async function setLeadStatus(id: string, s: 'new' | 'dismissed') {
    try {
      await api.setVkLeadStatus(id, s)
      await mutate()
    } catch (err) {
      toast.error(errorMessage(err))
    }
  }
  if (error) return <ErrorState error={error} onRetry={() => mutate()} />
  return (
    <Section bodyClassName="p-0">
      <Toolbar>
        <FilterSelect label="Категория" value={categoryId} onChange={(v) => (setCategoryId(v), setPage(1))} options={(categories ?? []).map((c) => ({ value: c.id, label: c.name }))} allLabel="Все категории" />
        <FilterSelect
          label="Статус"
          value={status}
          onChange={(v) => (setStatus(v as VkLeadStatus | undefined), setPage(1))}
          options={(Object.keys(VK_LEAD_STATUS) as VkLeadStatus[]).map((k) => ({ value: k, label: VK_LEAD_STATUS[k].label }))}
          allLabel="Любой статус"
        />
      </Toolbar>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Автор</TableHead>
            <TableHead className="min-w-80">Сообщение</TableHead>
            <TableHead>Статус</TableHead>
            <TableHead>Когда</TableHead>
            <TableHead className="w-10">
              <span className="sr-only">Действия</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {isLoading && !data ? (
            <TableSkeletonRows cols={5} rows={6} />
          ) : !data?.items.length ? (
            <TableEmptyRow cols={5}>Лидов из ВКонтакте пока нет. Включите ВК в категории и добавьте группы.</TableEmptyRow>
          ) : (
            data.items.map((l) => (
              <TableRow key={l.id} className="align-top">
                <TableCell>
                  {l.authorId ? (
                    <a href={`https://vk.com/id${l.authorId}`} target="_blank" rel="noreferrer" className="font-medium hover:underline">
                      {l.authorName || `id${l.authorId}`}
                    </a>
                  ) : (
                    <span className="font-medium">{l.authorName || 'Неизвестно'}</span>
                  )}
                  <div className="text-xs text-muted-foreground">
                    {l.sourceTitle}
                    {l.categoryName ? ` · ${l.categoryName}` : ''}
                  </div>
                </TableCell>
                <TableCell className="max-w-xl">
                  <p className="line-clamp-4 text-sm text-pretty whitespace-pre-line">{l.text}</p>
                  <a href={l.url} target="_blank" rel="noreferrer" className="mt-1 inline-flex items-center gap-1 text-xs text-primary hover:underline">
                    {l.isComment ? 'Комментарий' : 'Пост'} во ВКонтакте
                    <ExternalLinkIcon className="size-3" aria-hidden />
                  </a>
                  {l.replyText && (
                    <p className="mt-2 rounded-md border bg-muted/40 px-2 py-1 text-xs whitespace-pre-line">
                      <span className="font-medium">{l.repliedBy ?? 'Ответ'}:</span> {l.replyText}
                    </p>
                  )}
                </TableCell>
                <TableCell className="max-w-56">
                  <Pill className={VK_LEAD_STATUS[l.status].className}>{VK_LEAD_STATUS[l.status].label}</Pill>
                  {l.reason && <p className="mt-1 text-xs text-pretty text-muted-foreground">{l.reason}</p>}
                </TableCell>
                <TableCell className="text-sm">
                  <RelativeTime iso={l.postedAt ?? l.createdAt} />
                </TableCell>
                <TableCell>
                  {l.status === 'new' || l.status === 'failed' ? (
                    <Button variant="ghost" size="icon-sm" aria-label="Скрыть лид" onClick={() => setLeadStatus(l.id, 'dismissed')}>
                      <EyeOffIcon />
                    </Button>
                  ) : l.status !== 'replied' ? (
                    <Button variant="ghost" size="icon-sm" aria-label="Вернуть в работу" onClick={() => setLeadStatus(l.id, 'new')}>
                      <RotateCcwIcon />
                    </Button>
                  ) : null}
                </TableCell>
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
      {data && data.total > data.pageSize && <TablePagination page={data.page} pageSize={data.pageSize} total={data.total} onPageChange={setPage} />}
    </Section>
  )
}

function RolesPicker({ id, value, onChange, error }: { id: string; value: VkRole[]; onChange: (v: VkRole[]) => void; error?: string }) {
  return (
    <FieldSet data-invalid={!!error || undefined}>
      <FieldLegend variant="label">Роли</FieldLegend>
      <div className="flex flex-wrap gap-4">
        {ROLES.map((r) => (
          <label key={r} htmlFor={`${id}-${r}`} className="flex items-center gap-2 text-sm">
            <Checkbox id={`${id}-${r}`} checked={value.includes(r)} onCheckedChange={(v) => onChange(v ? [...value, r] : value.filter((x) => x !== r))} />
            {VK_ROLE_LABEL[r]}
          </label>
        ))}
      </div>
      {error && <FieldError>{error}</FieldError>}
    </FieldSet>
  )
}

function AccountsTab() {
  const { data, error, mutate } = useVkAccounts()
  const [name, setName] = useState('')
  const [token, setToken] = useState('')
  const [roles, setRoles] = useState<VkRole[]>(['parser'])
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [pending, setPending] = useState(false)
  const [deleting, setDeleting] = useState<VkAccount | null>(null)

  async function add(e: React.FormEvent) {
    e.preventDefault()
    setPending(true)
    setErrors({})
    try {
      await api.addVkAccount({ name, token, roles })
      await mutate()
      setName('')
      setToken('')
      toast.success('VK-аккаунт добавлен')
    } catch (err) {
      if (err instanceof ServiceError && err.field) setErrors({ [err.field]: err.message })
      else toast.error(errorMessage(err))
    } finally {
      setPending(false)
    }
  }

  async function update(a: VkAccount, input: { roles?: VkRole[]; status?: 'active' | 'disabled' }) {
    try {
      await api.updateVkAccount(a.id, input)
      await mutate()
    } catch (err) {
      toast.error(errorMessage(err))
    }
  }

  if (error) return <ErrorState error={error} onRetry={() => mutate()} />
  return (
    <div className="grid items-start gap-4 xl:grid-cols-[24rem_1fr]">
      <Section title={<span className="flex items-center gap-2"><KeyRoundIcon aria-hidden className="size-4 text-muted-foreground" />Добавить токен</span>}>
        <form onSubmit={add} noValidate>
          <FieldGroup className="p-4">
            <ol className="flex list-decimal flex-col gap-1 pl-4 text-sm text-pretty text-muted-foreground">
              <li>
                Войдите во ВКонтакте под нужным аккаунтом и откройте{' '}
                <a href={TOKEN_URL} target="_blank" rel="noreferrer" className="font-medium text-primary underline-offset-4 hover:underline">
                  страницу выдачи токена
                </a>
                .
              </li>
              <li>Разрешите доступ. Откроется пустая страница.</li>
              <li>Скопируйте всю ссылку из адресной строки и вставьте ниже.</li>
            </ol>
            <Field data-invalid={!!errors.token || undefined}>
              <FieldLabel htmlFor="vk-token">Токен или ссылка</FieldLabel>
              <Textarea id="vk-token" rows={3} value={token} onChange={(e) => setToken(e.target.value)} placeholder="https://oauth.vk.com/blank.html#access_token=vk1.a.…" className="font-mono text-xs" aria-invalid={!!errors.token || undefined} />
              {errors.token ? <FieldError>{errors.token}</FieldError> : <FieldDescription>Хранится зашифрованным. Проверяем его запросом users.get.</FieldDescription>}
            </Field>
            <Field>
              <FieldLabel htmlFor="vk-name">Название</FieldLabel>
              <Input id="vk-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Имя из ВК, если пусто" />
            </Field>
            <RolesPicker id="vk-new" value={roles} onChange={setRoles} error={errors.roles} />
            <Button type="submit" disabled={pending || !token.trim()} className="self-start">
              {pending ? <Spinner data-icon="inline-start" /> : <PlusIcon data-icon="inline-start" />}
              Добавить
            </Button>
          </FieldGroup>
        </form>
      </Section>

      <Section title="VK-аккаунты" description="Парсер читает группы, сендер пишет в ЛС, чаттер комментирует" bodyClassName="p-0">
        {!data ? (
          <Skeleton className="m-4 h-24" />
        ) : !data.length ? (
          <p className="p-6 text-sm text-muted-foreground">Аккаунтов нет — добавьте токен слева.</p>
        ) : (
          <ul className="divide-y">
            {data.map((a) => (
              <li key={a.id} className="flex flex-col gap-3 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-col">
                    <span className="flex items-center gap-2 text-sm font-medium">
                      {a.vkUserId ? (
                        <a href={`https://vk.com/id${a.vkUserId}`} target="_blank" rel="noreferrer" className="hover:underline">
                          {a.name}
                        </a>
                      ) : (
                        a.name
                      )}
                      {a.status === 'error' && <Pill className="bg-destructive/10 text-destructive">Токен не работает</Pill>}
                      {a.status === 'disabled' && <Pill className="bg-muted text-muted-foreground">Выключен</Pill>}
                    </span>
                    <span className="font-mono text-xs text-muted-foreground">{a.tokenHint}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-muted-foreground">
                      <RelativeTime iso={a.lastUsedAt} />
                    </span>
                    <Switch
                      size="sm"
                      checked={a.status !== 'disabled'}
                      onCheckedChange={(v) => update(a, { status: v ? 'active' : 'disabled' })}
                      aria-label={a.status === 'disabled' ? 'Включить аккаунт' : 'Выключить аккаунт'}
                    />
                    <Button variant="ghost" size="icon-sm" aria-label={`Удалить ${a.name}`} onClick={() => setDeleting(a)}>
                      <Trash2Icon />
                    </Button>
                  </div>
                </div>
                <RolesPicker id={`vk-${a.id}`} value={a.roles} onChange={(r) => r.length && update(a, { roles: r })} />
                {a.lastError && <p className="text-xs text-pretty text-destructive">{a.lastError}</p>}
              </li>
            ))}
          </ul>
        )}
      </Section>
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Удалить ${deleting?.name ?? ''}?`}
        description="Токен удалится из панели. Ответы, которые уже отправил аккаунт, останутся в истории."
        confirmLabel="Удалить"
        destructive
        onConfirm={async () => {
          if (deleting) await api.deleteVkAccount(deleting.id)
          await mutate()
          setDeleting(null)
        }}
      />
    </div>
  )
}

function SourcesTab() {
  const { data, error, mutate } = useVkSources()
  if (error) return <ErrorState error={error} onRetry={() => mutate()} />
  return (
    <Section title="Все группы" description="Добавлять и удалять группы — в категории, вкладка «ВКонтакте»" bodyClassName="p-0">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Группа</TableHead>
            <TableHead>Категория</TableHead>
            <TableHead>Состояние</TableHead>
            <TableHead className="text-right">Лидов</TableHead>
            <TableHead>Проверена</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {!data ? (
            <TableSkeletonRows cols={5} rows={4} />
          ) : !data.length ? (
            <TableEmptyRow cols={5}>Групп нет</TableEmptyRow>
          ) : (
            data.map((s) => (
              <TableRow key={s.id} className="align-top">
                <TableCell>
                  <a href={`https://vk.com/${s.screenName}`} target="_blank" rel="noreferrer" className="font-medium hover:underline">
                    {s.title ?? s.screenName}
                  </a>
                </TableCell>
                <TableCell>
                  <Link href={`/categories/${s.categoryId}?tab=vk`} className="hover:underline">
                    {s.categoryName}
                  </Link>
                </TableCell>
                <TableCell className="max-w-64">
                  {s.status === 'error' ? <Pill className="bg-destructive/10 text-destructive">Ошибка</Pill> : s.status === 'paused' ? 'На паузе' : 'Читается'}
                  {s.lastError && <p className="mt-1 text-xs text-pretty text-muted-foreground">{s.lastError}</p>}
                </TableCell>
                <TableCell className="text-right tabular-nums">{formatNumber(s.leads)}</TableCell>
                <TableCell className="text-sm">
                  <RelativeTime iso={s.lastCheckedAt} />
                </TableCell>
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
    </Section>
  )
}
