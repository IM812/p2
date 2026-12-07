'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { api, errorMessage, revalidate, useCategories, useNeurocommentCampaigns } from '@/lib/api/hooks'
import { ServiceError } from '@/lib/api/service'
import { campaignBase } from './campaign-context'

const NONE = '__none'

function Picker({ id, value, onChange, items, placeholder }: { id: string; value: string; onChange: (v: string) => void; items: { value: string; label: string }[]; placeholder: string }) {
  return (
    <Select items={items} value={value} onValueChange={(v) => v && onChange(String(v))}>
      <SelectTrigger id={id} className="w-full">
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {items.map((i) => (
            <SelectItem key={i.value} value={i.value}>
              {i.label}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  )
}

export function CreateCampaignDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const router = useRouter()
  const { data: categories } = useCategories()
  const { data: campaigns } = useNeurocommentCampaigns()
  const [name, setName] = useState('')
  const [categoryId, setCategoryId] = useState(NONE)
  const [copyFrom, setCopyFrom] = useState(NONE)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [pending, setPending] = useState(false)

  const taken = new Set((campaigns ?? []).map((c) => c.categoryId).filter(Boolean))
  const categoryItems = [{ value: NONE, label: 'Без категории' }, ...(categories ?? []).filter((c) => !taken.has(c.id)).map((c) => ({ value: c.id, label: c.name }))]
  const copyItems = [{ value: NONE, label: 'Настройки по умолчанию' }, ...(campaigns ?? []).map((c) => ({ value: c.id, label: `Как в «${c.name}»` }))]

  function pickCategory(v: string) {
    setCategoryId(v)
    // The project usually carries the category's name; an already typed name is kept.
    const cat = categories?.find((c) => c.id === v)
    if (cat && !name.trim()) setName(cat.name)
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setPending(true)
    setErrors({})
    try {
      const created = await api.createNeurocommentCampaign({
        name: name.trim(),
        categoryId: categoryId === NONE ? null : categoryId,
        copyFrom: copyFrom === NONE ? null : copyFrom,
      })
      await revalidate('neurocomment-campaigns', 'category')
      toast.success(`Проект «${created.name}» создан`, { description: 'Добавьте аккаунты и каналы на вкладке «Источники».' })
      onOpenChange(false)
      setName('')
      setCategoryId(NONE)
      setCopyFrom(NONE)
      router.push(`${campaignBase(created.id)}/sources`)
    } catch (err) {
      if (err instanceof ServiceError && err.field) setErrors({ [err.field]: err.message })
      else toast.error(errorMessage(err))
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>Новый проект нейрокомментинга</DialogTitle>
            <DialogDescription>У проекта свои каналы, аккаунты, описание продукта и правила публикации.</DialogDescription>
          </DialogHeader>
          <FieldGroup className="flex flex-col gap-4">
            <Field data-invalid={!!errors.categoryId || undefined}>
              <FieldLabel htmlFor="nc-new-category">Категория</FieldLabel>
              <Picker id="nc-new-category" value={categoryId} onChange={pickCategory} items={categoryItems} placeholder="Без категории" />
              {errors.categoryId ? (
                <FieldError>{errors.categoryId}</FieldError>
              ) : (
                <FieldDescription>Проект можно будет настраивать со страницы категории. Описание категории станет описанием продукта.</FieldDescription>
              )}
            </Field>
            <Field data-invalid={!!errors.name || undefined}>
              <FieldLabel htmlFor="nc-new-name">Название</FieldLabel>
              <Input id="nc-new-name" value={name} maxLength={120} placeholder="Например: Горнолыжный клуб" onChange={(e) => setName(e.target.value)} aria-invalid={!!errors.name || undefined} />
              {errors.name && <FieldError>{errors.name}</FieldError>}
            </Field>
            {(campaigns?.length ?? 0) > 0 && (
              <Field>
                <FieldLabel htmlFor="nc-new-copy">Начальные настройки</FieldLabel>
                <Picker id="nc-new-copy" value={copyFrom} onChange={setCopyFrom} items={copyItems} placeholder="Настройки по умолчанию" />
                <FieldDescription>Копируются стиль, лимиты и аккаунты. Каналы не копируются.</FieldDescription>
              </Field>
            )}
          </FieldGroup>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
              Отмена
            </Button>
            <Button type="submit" disabled={pending || !name.trim()}>
              {pending && <Spinner data-icon="inline-start" />}
              Создать проект
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
