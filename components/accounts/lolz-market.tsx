'use client'

import Link from 'next/link'
import { useState } from 'react'
import useSWR from 'swr'
import { toast } from 'sonner'
import { ShieldAlertIcon, ShoppingCartIcon, StoreIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { EmptyState, ErrorState, TableSkeletonRows } from '@/components/shared/data-states'
import { PageBody, PageHeader, Section } from '@/components/shared/page-header'
import { PlainSelect } from '@/components/shared/plain-select'
import { RelativeTime } from '@/components/shared/primitives'
import { StatusBadge } from '@/components/shared/status-badge'
import { api, errorMessage, revalidate, useCategories, useLolzPurchases, useLolzStatus } from '@/lib/api/hooks'
import type { LolzFilters, LolzItem, LolzPurchase, LolzPurchaseState } from '@/lib/api/insights'
import type { StatusMeta } from '@/lib/labels'
import { formatNumber } from '@/lib/format'

const ORIGIN_LABEL: Record<string, string> = { autoreg: 'Авторег', self_registration: 'Саморег', personal: 'Личный' }
const NONE = '__none'

const STATE_META: Record<LolzPurchaseState, StatusMeta> = {
  buying: { label: 'Покупка…', tone: 'info' },
  purchased: { label: 'Куплен, подключаю', tone: 'info' },
  code_wait: { label: 'Жду код от Lolz', tone: 'info' },
  password_wait: { label: 'Ввожу 2FA', tone: 'info' },
  done: { label: 'Подключён', tone: 'success' },
  failed: { label: 'Ошибка', tone: 'danger' },
}

const active = (s: LolzPurchaseState) => s !== 'done' && s !== 'failed'

function price(v: number, currency: string) {
  return `${v.toLocaleString('ru-RU', { maximumFractionDigits: 2 })} ${currency === 'rub' ? '₽' : currency.toUpperCase()}`
}

function TokenForm() {
  const [token, setToken] = useState('')
  const [saving, setSaving] = useState(false)
  return (
    <form
      className="flex flex-col gap-3 p-4"
      onSubmit={async (e) => {
        e.preventDefault()
        setSaving(true)
        try {
          await api.setLolzSettings({ token })
          await revalidate('lolz')
          toast.success('Токен Lolz сохранён')
        } catch (err) {
          toast.error(errorMessage(err))
        } finally {
          setSaving(false)
        }
      }}
    >
      <Field>
        <FieldLabel htmlFor="lolz-token">Токен Lolzteam Market API</FieldLabel>
        <div className="flex gap-2">
          <Input id="lolz-token" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} placeholder="eyJ0eXAiOiJKV1Qi…" />
          <Button type="submit" disabled={saving || token.trim().length < 20}>
            {saving && <Spinner data-icon="inline-start" />}
            Сохранить
          </Button>
        </div>
        <FieldDescription>
          Создайте токен в настройках Lolzteam (API → токен со scope «market»). Хранится зашифрованным, перед сохранением проверяется запросом профиля.
        </FieldDescription>
      </Field>
    </form>
  )
}

function StatusPanel() {
  const { data, error, mutate } = useLolzStatus()
  const [limit, setLimit] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  if (error) return <ErrorState error={error} onRetry={() => mutate()} />
  if (!data) return <Skeleton className="h-24" />
  if (!data.configured) return <Section title="Подключение">{<TokenForm />}</Section>

  const used = data.dailyLimit ? Math.min(100, (data.spentToday / data.dailyLimit) * 100) : 100
  return (
    <Section
      title="Подключение"
      actions={
        <Button
          size="sm"
          variant="ghost"
          className="text-muted-foreground"
          onClick={async () => {
            await api.setLolzSettings({ token: null })
            await revalidate('lolz')
          }}
        >
          Отключить
        </Button>
      }
    >
      <div className="grid gap-4 p-4 md:grid-cols-3">
        <div className="flex flex-col gap-0.5">
          <span className="text-xs text-muted-foreground">Аккаунт Lolz</span>
          {data.user ? (
            <>
              <span className="font-medium">{data.user.username || '—'}</span>
              <span className="font-mono text-sm tabular-nums">Баланс: {price(data.user.balance, data.user.currency)}</span>
            </>
          ) : (
            <span className="text-sm text-destructive">{data.error ?? 'Нет ответа'}</span>
          )}
        </div>
        <form
          className="flex flex-col gap-1.5"
          onSubmit={async (e) => {
            e.preventDefault()
            if (limit === null) return
            setSaving(true)
            try {
              await api.setLolzSettings({ dailyLimit: Number(limit) })
              await revalidate('lolz')
              setLimit(null)
              toast.success('Лимит сохранён')
            } catch (err) {
              toast.error(errorMessage(err))
            } finally {
              setSaving(false)
            }
          }}
        >
          <label htmlFor="lolz-limit" className="text-xs text-muted-foreground">
            Дневной лимит трат, ₽
          </label>
          <div className="flex gap-2">
            <Input
              id="lolz-limit"
              inputMode="numeric"
              className="h-8 w-28 font-mono"
              value={limit ?? String(data.dailyLimit)}
              onChange={(e) => setLimit(e.target.value.replace(/\D/g, ''))}
            />
            {limit !== null && (
              <Button size="sm" type="submit" disabled={saving}>
                Сохранить
              </Button>
            )}
          </div>
          <div aria-hidden className="h-1 w-full max-w-48 overflow-hidden rounded-full bg-muted">
            <div className={used >= 90 ? 'h-full bg-destructive' : 'h-full bg-primary'} style={{ width: `${used}%` }} />
          </div>
          <span className="text-xs text-muted-foreground tabular-nums">Сегодня потрачено {formatNumber(Math.round(data.spentToday))} ₽</span>
        </form>
        <div className="flex flex-col gap-1.5">
          <span className="text-xs text-muted-foreground">Покупаются только</span>
          <div className="flex flex-wrap gap-1.5">
            {data.allowedOrigins.map((o) => (
              <Badge key={o} variant="secondary">
                {ORIGIN_LABEL[o] ?? o}
              </Badge>
            ))}
          </div>
          <span className="text-xs text-muted-foreground text-pretty">
            Брут, фишинг, стилер-логи и перепродажа отсекаются и в поиске, и на сервере перед оплатой.
          </span>
        </div>
      </div>
    </Section>
  )
}

function BuyDialog({ item, onClose }: { item: LolzItem; onClose: () => void }) {
  const { data: categories } = useCategories()
  const [categoryId, setCategoryId] = useState(NONE)
  const [proxyUrl, setProxyUrl] = useState('')
  const [buying, setBuying] = useState(false)
  return (
    <Dialog open onOpenChange={(o) => !o && !buying && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Купить за {price(item.price, item.currency)}?</DialogTitle>
          <DialogDescription className="text-pretty">
            «{item.title}». После оплаты панель сама добавит аккаунт, заберёт код входа у Lolz и введёт облачный пароль. Деньги списываются сразу и не возвращаются.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          <Field>
            <FieldLabel htmlFor="buy-category">Рабочая категория</FieldLabel>
            <PlainSelect
              id="buy-category"
              className="w-full"
              value={categoryId}
              onChange={setCategoryId}
              items={[{ value: NONE, label: 'Без категории' }, ...(categories ?? []).map((c) => ({ value: c.id, label: c.name }))]}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="buy-proxy">Прокси (рекомендуется)</FieldLabel>
            <Input id="buy-proxy" value={proxyUrl} onChange={(e) => setProxyUrl(e.target.value)} placeholder="socks5://user:pass@host:port" autoComplete="off" />
            <FieldDescription>Лучше страны номера: вход с чужого IP чаще ловит спам-блок и сброс сессии.</FieldDescription>
          </Field>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={buying}>
            Отмена
          </Button>
          <Button
            disabled={buying}
            onClick={async () => {
              setBuying(true)
              try {
                const p = await api.buyLolzAccount({
                  itemId: item.itemId,
                  price: item.price,
                  categoryId: categoryId === NONE ? null : categoryId,
                  proxyUrl: proxyUrl.trim() || undefined,
                })
                await revalidate('lolz', 'lolz-purchases', 'accounts')
                toast.success(p.state === 'failed' ? 'Куплено, но подключение не удалось — см. историю' : 'Куплено, подключаю аккаунт')
                onClose()
              } catch (e) {
                toast.error(errorMessage(e))
              } finally {
                setBuying(false)
              }
            }}
          >
            {buying ? <Spinner data-icon="inline-start" /> : <ShoppingCartIcon data-icon="inline-start" />}
            Купить
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function SearchPanel({ enabled }: { enabled: boolean }) {
  const [form, setForm] = useState<LolzFilters>({ pmax: 150, spam: 'no', premium: 'nomatter', orderBy: 'price_to_up' })
  const [query, setQuery] = useState<LolzFilters | null>(null)
  const [buying, setBuying] = useState<LolzItem | null>(null)
  const { data, error, isLoading, mutate } = useSWR(enabled && query ? ['lolz-search', query] : null, () => api.searchLolz(query!), {
    revalidateOnFocus: false,
    keepPreviousData: true,
  })
  const set = (patch: Partial<LolzFilters>) => setForm((f) => ({ ...f, ...patch }))
  const numField = (key: 'pmin' | 'pmax' | 'minChats', label: string) => (
    <Field className="w-28">
      <FieldLabel htmlFor={`lolz-${key}`}>{label}</FieldLabel>
      <Input
        id={`lolz-${key}`}
        inputMode="numeric"
        className="font-mono"
        value={form[key] ?? ''}
        onChange={(e) => set({ [key]: e.target.value ? Number(e.target.value.replace(/\D/g, '')) : undefined })}
      />
    </Field>
  )

  return (
    <Section title="Поиск аккаунтов Telegram">
      <form
        className="flex flex-wrap items-end gap-3 border-b p-4"
        onSubmit={(e) => {
          e.preventDefault()
          setQuery({ ...form, page: 1 })
        }}
      >
        {numField('pmin', 'Цена от')}
        {numField('pmax', 'Цена до')}
        {numField('minChats', 'Чатов от')}
        <Field className="w-40">
          <FieldLabel htmlFor="lolz-spam">Спам-блок</FieldLabel>
          <PlainSelect
            id="lolz-spam"
            className="w-full"
            value={form.spam ?? 'no'}
            onChange={(v) => set({ spam: v as LolzFilters['spam'] })}
            items={[
              { value: 'no', label: 'Без спам-блока' },
              { value: 'nomatter', label: 'Не важно' },
            ]}
          />
        </Field>
        <Field className="w-36">
          <FieldLabel htmlFor="lolz-premium">Premium</FieldLabel>
          <PlainSelect
            id="lolz-premium"
            className="w-full"
            value={form.premium ?? 'nomatter'}
            onChange={(v) => set({ premium: v as LolzFilters['premium'] })}
            items={[
              { value: 'nomatter', label: 'Не важно' },
              { value: 'yes', label: 'Есть' },
              { value: 'no', label: 'Нет' },
            ]}
          />
        </Field>
        <Field className="w-40">
          <FieldLabel htmlFor="lolz-order">Сортировка</FieldLabel>
          <PlainSelect
            id="lolz-order"
            className="w-full"
            value={form.orderBy ?? 'price_to_up'}
            onChange={(v) => set({ orderBy: v as LolzFilters['orderBy'] })}
            items={[
              { value: 'price_to_up', label: 'Сначала дешёвые' },
              { value: 'pdate_to_down', label: 'Сначала новые' },
              { value: 'price_to_down', label: 'Сначала дорогие' },
            ]}
          />
        </Field>
        <Button type="submit" disabled={!enabled}>
          Найти
        </Button>
      </form>
      {!enabled ? (
        <EmptyState icon={StoreIcon} title="Подключите Lolz" description="Сохраните токен API выше — после этого появится поиск." />
      ) : error ? (
        <div className="p-4">
          <ErrorState error={error} onRetry={() => mutate()} />
        </div>
      ) : !query ? (
        <EmptyState icon={StoreIcon} title="Задайте фильтры и нажмите «Найти»" description="В выдачу попадут только авторег, саморег и личные аккаунты." />
      ) : (
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Лот</TableHead>
                <TableHead>Тип</TableHead>
                <TableHead className="hidden text-right md:table-cell">Чатов</TableHead>
                <TableHead className="hidden md:table-cell">Спам-блок</TableHead>
                <TableHead className="text-right">Цена</TableHead>
                <TableHead className="w-24">
                  <span className="sr-only">Купить</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading && !data ? (
                <TableSkeletonRows cols={6} rows={6} />
              ) : !data?.items.length ? (
                <TableRow>
                  <TableCell colSpan={6} className="py-8 text-center text-sm text-muted-foreground">
                    Ничего не найдено — ослабьте фильтры.
                  </TableCell>
                </TableRow>
              ) : (
                data.items.map((i) => (
                  <TableRow key={i.itemId}>
                    <TableCell className="max-w-80">
                      <div className="flex min-w-0 flex-col">
                        <a href={`https://lzt.market/${i.itemId}`} target="_blank" rel="noreferrer" className="truncate font-medium hover:underline underline-offset-2">
                          {i.title}
                        </a>
                        <span className="text-xs text-muted-foreground">
                          #{i.itemId}
                          {i.country ? ` · ${i.country}` : ''}
                          {i.premium ? ' · Premium' : ''}
                          {i.publishedAt ? ' · ' : ''}
                          {i.publishedAt && <RelativeTime iso={i.publishedAt} />}
                        </span>
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge variant="secondary">{ORIGIN_LABEL[i.origin] ?? i.origin}</Badge>
                    </TableCell>
                    <TableCell className="hidden text-right font-mono tabular-nums md:table-cell">{i.chats ?? '—'}</TableCell>
                    <TableCell className="hidden md:table-cell">
                      {i.spamBlock === null ? '—' : i.spamBlock ? <span className="text-destructive">есть</span> : <span className="text-success">нет</span>}
                    </TableCell>
                    <TableCell className="text-right font-mono tabular-nums">{price(i.price, i.currency)}</TableCell>
                    <TableCell className="text-right">
                      <Button size="sm" variant="outline" onClick={() => setBuying(i)}>
                        Купить
                      </Button>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
          {data?.items.length ? (
            <div className="flex items-center justify-between gap-2 border-t px-4 py-2 text-xs text-muted-foreground">
              <span>{data.total !== null ? `Всего лотов: ${formatNumber(data.total)}` : ''}</span>
              <div className="flex gap-2">
                <Button size="sm" variant="ghost" disabled={(query.page ?? 1) <= 1} onClick={() => setQuery({ ...query, page: (query.page ?? 1) - 1 })}>
                  Назад
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setQuery({ ...query, page: (query.page ?? 1) + 1 })}>
                  Дальше
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      )}
      {buying && <BuyDialog item={buying} onClose={() => setBuying(null)} />}
    </Section>
  )
}

/** Drives one purchase through login: each poll performs at most one step on the server. */
function PurchaseRow({ purchase }: { purchase: LolzPurchase }) {
  const { data } = useSWR(active(purchase.state) ? ['lolz-advance', purchase.id] : null, () => api.advanceLolzPurchase(purchase.id), {
    refreshInterval: (p) => (p && !active(p.state) ? 0 : 4_000),
    revalidateOnFocus: false,
    onSuccess: (p) => {
      if (!active(p.state)) {
        revalidate('lolz-purchases', 'accounts', 'account-health')
        if (p.state === 'done') toast.success(`Аккаунт Lolz #${p.itemId} подключён`)
      }
    },
  })
  const p = data ?? purchase
  return (
    <TableRow>
      <TableCell className="max-w-72">
        <div className="flex min-w-0 flex-col">
          <span className="truncate font-medium">{p.title || `Лот #${p.itemId}`}</span>
          <span className="text-xs text-muted-foreground">
            #{p.itemId}
            {p.phoneMasked ? ` · ${p.phoneMasked}` : ''} · <RelativeTime iso={p.createdAt} />
          </span>
        </div>
      </TableCell>
      <TableCell className="text-right font-mono tabular-nums">{price(p.price, p.currency)}</TableCell>
      <TableCell>
        <div className="flex flex-col gap-0.5">
          <div className="flex items-center gap-1.5">
            {active(p.state) && <Spinner className="size-3" />}
            <StatusBadge meta={STATE_META[p.state]} />
          </div>
          {p.error && <span className="text-xs text-destructive text-pretty">{p.error}</span>}
        </div>
      </TableCell>
      <TableCell className="text-right">
        {p.accountId && (
          <Button size="sm" variant="ghost" render={<Link href={`/accounts/${p.accountId}`} />} nativeButton={false}>
            Аккаунт
          </Button>
        )}
      </TableCell>
    </TableRow>
  )
}

function Purchases() {
  const { data, error, mutate } = useLolzPurchases()
  if (error) return <ErrorState error={error} onRetry={() => mutate()} />
  if (!data?.length) return null
  return (
    <Section title="Покупки" description="Незавершённые подключения продолжаются, пока страница открыта">
      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Лот</TableHead>
              <TableHead className="text-right">Цена</TableHead>
              <TableHead>Статус</TableHead>
              <TableHead className="w-24">
                <span className="sr-only">Аккаунт</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.map((p) => (
              <PurchaseRow key={p.id} purchase={p} />
            ))}
          </TableBody>
        </Table>
      </div>
    </Section>
  )
}

export function LolzMarket() {
  const { data } = useLolzStatus()
  return (
    <>
      <PageHeader
        title="Покупка аккаунтов"
        description="Поиск и покупка Telegram-аккаунтов на Lolzteam Market с автоматическим подключением к панели: код входа и облачный пароль берутся у Lolz."
        crumbs={[{ label: 'Универсальные аккаунты', href: '/accounts' }, { label: 'Покупка' }]}
      />
      <PageBody>
        <div className="flex items-start gap-2 rounded-lg border border-warning/25 bg-warning-soft px-3 py-2 text-sm text-warning">
          <ShieldAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
          <p className="text-pretty">
            Свежекупленный аккаунт первые 2–3 дня лучше только читать: не вступайте массово в чаты и не пишите в личку — так меньше шанс спам-блока.
          </p>
        </div>
        <StatusPanel />
        <SearchPanel enabled={Boolean(data?.configured && data.user)} />
        <Purchases />
      </PageBody>
    </>
  )
}
