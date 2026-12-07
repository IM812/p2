'use client'

import { useState } from 'react'
import { ExternalLinkIcon, RotateCwIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Spinner } from '@/components/ui/spinner'
import { RelativeTime } from '@/components/shared/primitives'
import { StatusBadge } from '@/components/shared/status-badge'
import { FilterSelect } from '@/components/shared/table-controls'
import { api, errorMessage, revalidate } from '@/lib/api/hooks'
import { useCategoryOptions } from '@/lib/api/options'
import type { CatalogChatView } from '@/lib/api/service'
import { catalogStateMeta } from '@/lib/labels'
import type { ID } from '@/lib/types'
import { AccountPicker } from './account-picker'

export function CatalogSheet({ chat, onOpenChange }: { chat: CatalogChatView | null; onOpenChange: (o: boolean) => void }) {
  return (
    <Sheet open={chat !== null} onOpenChange={onOpenChange}>
      <SheetContent className="w-full gap-0 overflow-y-auto p-0 sm:max-w-lg">
        {chat && <CatalogSheetBody key={chat.id} chat={chat} onClose={() => onOpenChange(false)} />}
      </SheetContent>
    </Sheet>
  )
}

function CatalogSheetBody({ chat, onClose }: { chat: CatalogChatView; onClose: () => void }) {
  const categories = useCategoryOptions()
  const [categoryId, setCategoryId] = useState<ID | undefined>(chat.categoryId ?? undefined)
  const [note, setNote] = useState(chat.note)
  const [accountIds, setAccountIds] = useState<ID[]>(chat.assignments.map((a) => a.accountId))
  const [saving, setSaving] = useState(false)
  const [retrying, setRetrying] = useState<ID | null>(null)

  async function save() {
    setSaving(true)
    try {
      await api.updateCatalogChat(chat.id, { categoryId: categoryId ?? null, note, accountIds })
      await revalidate('catalog', 'chats')
      toast.success('Чат каталога сохранён')
      onClose()
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  async function retry(accountId: ID) {
    setRetrying(accountId)
    try {
      await api.retryCatalogJoin(chat.id, accountId)
      await revalidate('catalog')
      toast.success('Вступление поставлено в очередь')
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setRetrying(null)
    }
  }

  return (
    <>
      <SheetHeader className="border-b px-5 py-4">
        <SheetTitle className="pr-8">{chat.title ?? chat.link}</SheetTitle>
        <SheetDescription className="flex items-center gap-1.5">
          {chat.link.startsWith('http') ? (
            <a href={chat.link} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-mono text-xs underline-offset-2 hover:underline">
              {chat.link}
              <ExternalLinkIcon aria-hidden className="size-3" />
            </a>
          ) : (
            <span className="text-xs">Чат без публичной ссылки</span>
          )}
        </SheetDescription>
      </SheetHeader>

      <div className="flex flex-col gap-6 px-5 py-5">
        <section aria-labelledby="catalog-status" className="flex flex-col gap-2">
          <h3 id="catalog-status" className="text-sm font-medium">
            Состояние по аккаунтам
          </h3>
          {chat.assignments.length === 0 ? (
            <p className="text-sm text-muted-foreground">Аккаунты не назначены — система не будет вступать в этот чат.</p>
          ) : (
            <ul className="flex flex-col divide-y rounded-md border">
              {chat.assignments.map((a) => (
                <li key={a.accountId} className="flex flex-col gap-1.5 px-3 py-2.5">
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-sm font-medium">{a.accountName}</span>
                    <StatusBadge meta={catalogStateMeta[a.state]} />
                    {a.state !== 'joined' && (
                      <Button size="icon-sm" variant="ghost" aria-label={`Повторить вступление для ${a.accountName}`} disabled={retrying === a.accountId} onClick={() => retry(a.accountId)}>
                        {retrying === a.accountId ? <Spinner /> : <RotateCwIcon />}
                      </Button>
                    )}
                  </div>
                  {a.lastError && <p className="text-xs text-muted-foreground">{a.lastError}</p>}
                  <p className="text-xs text-muted-foreground">
                    {a.state === 'joined' && a.joinedAt && (
                      <>
                        В чате с <RelativeTime iso={a.joinedAt} />
                        {' · '}
                      </>
                    )}
                    {a.state === 'kicked' && a.leftAt && (
                      <>
                        Исключён <RelativeTime iso={a.leftAt} />
                        {' · '}
                      </>
                    )}
                    {a.state === 'pending' && (
                      <>
                        Попытка <RelativeTime iso={a.nextAttemptAt} />
                        {' · '}
                      </>
                    )}
                    Проверено {a.checkedAt ? <RelativeTime iso={a.checkedAt} /> : 'ещё не проверялось'}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>

        <FieldGroup>
          <Field>
            <FieldLabel>Аккаунты, которые должны состоять в чате</FieldLabel>
            <AccountPicker value={accountIds} onChange={setAccountIds} />
            <FieldDescription>Снятие аккаунта только прекращает контроль — из самого чата он не выходит.</FieldDescription>
          </Field>
          <Field>
            <FieldLabel>Категория</FieldLabel>
            <FilterSelect label="Категория" value={categoryId} onChange={setCategoryId} options={categories} allLabel="Без категории" className="w-full" />
          </Field>
          <Field>
            <FieldLabel htmlFor="catalog-edit-note">Заметка</FieldLabel>
            <Input id="catalog-edit-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
          </Field>
        </FieldGroup>
      </div>

      <SheetFooter className="border-t px-5 py-4">
        <Button onClick={save} disabled={saving}>
          {saving && <Spinner />}
          Сохранить
        </Button>
      </SheetFooter>
    </>
  )
}
