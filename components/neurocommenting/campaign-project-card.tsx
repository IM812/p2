'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Trash2Icon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { Section } from '@/components/shared/page-header'
import { api, errorMessage, revalidate, useCategories, useNeurocommentCampaigns } from '@/lib/api/hooks'
import { ServiceError } from '@/lib/api/service'
import type { NeurocommentView } from '@/lib/neurocomment'

const NO_CATEGORY = '__none'

/** Name of the project and the category it serves; the rest of the settings live in the form below. */
export function CampaignProjectCard({ view }: { view: NeurocommentView }) {
  const router = useRouter()
  const { data: categories } = useCategories()
  const { data: campaigns } = useNeurocommentCampaigns()
  const [name, setName] = useState(view.campaign.name)
  const [categoryId, setCategoryId] = useState(view.campaign.categoryId ?? NO_CATEGORY)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const dirty = name.trim() !== view.campaign.name || categoryId !== (view.campaign.categoryId ?? NO_CATEGORY)

  // A category serves at most one project, so the ones taken by other projects are hidden.
  const takenBy = new Map((campaigns ?? []).filter((c) => c.id !== view.campaign.id && c.categoryId).map((c) => [c.categoryId!, c.name]))
  const items = [
    { value: NO_CATEGORY, label: 'Без категории' },
    ...(categories ?? []).filter((c) => !takenBy.has(c.id)).map((c) => ({ value: c.id, label: c.name })),
  ]

  async function save(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true)
    setErrors({})
    try {
      await api.updateNeurocomment(view.campaign.id, { name: name.trim(), categoryId: categoryId === NO_CATEGORY ? null : categoryId })
      await revalidate('neurocomment', 'neurocomment-campaigns')
      toast.success('Проект сохранён')
    } catch (err) {
      if (err instanceof ServiceError && err.field) setErrors({ [err.field]: err.message })
      else toast.error(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Section title="Проект" description="Название и категория, для которой работает этот нейрокомментинг">
      <form onSubmit={save} className="flex flex-col gap-4 p-4">
        <FieldGroup className="grid gap-4 sm:grid-cols-2">
          <Field data-invalid={!!errors.name || undefined}>
            <FieldLabel htmlFor="nc-name">Название</FieldLabel>
            <Input id="nc-name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} aria-invalid={!!errors.name || undefined} />
            {errors.name && <FieldError>{errors.name}</FieldError>}
          </Field>
          <Field data-invalid={!!errors.categoryId || undefined}>
            <FieldLabel htmlFor="nc-category">Категория</FieldLabel>
            <Select items={items} value={categoryId} onValueChange={(v) => v && setCategoryId(String(v))}>
              <SelectTrigger id="nc-category" className="w-full">
                <SelectValue placeholder="Без категории" />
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
            {errors.categoryId ? (
              <FieldError>{errors.categoryId}</FieldError>
            ) : (
              <FieldDescription>
                {view.campaign.categoryId ? (
                  <>
                    Настраивается и на вкладке «Нейрокомментинг»{' '}
                    <Link href={`/categories/${view.campaign.categoryId}?tab=neurocommenting`} className="text-primary hover:underline">
                      категории
                    </Link>
                    .
                  </>
                ) : (
                  'Привязка позволяет настраивать проект прямо со страницы категории.'
                )}
              </FieldDescription>
            )}
          </Field>
        </FieldGroup>
        <div className="flex items-center gap-2">
          <Button type="submit" size="sm" disabled={!dirty || saving}>
            {saving && <Spinner data-icon="inline-start" />}
            Сохранить
          </Button>
          <Button type="button" variant="ghost" size="sm" className="ml-auto text-destructive" onClick={() => setConfirmDelete(true)}>
            <Trash2Icon data-icon="inline-start" />
            Удалить проект
          </Button>
        </div>
      </form>
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        destructive
        title={`Удалить проект «${view.campaign.name}»?`}
        description="Удалятся его каналы, очередь, история опубликованных комментариев и журнал. Сами комментарии в Telegram останутся. Действие нельзя отменить."
        confirmLabel="Удалить проект"
        onConfirm={async () => {
          await api.deleteNeurocommentCampaign(view.campaign.id)
          router.push('/neurocommenting')
          await revalidate('neurocomment-campaigns')
          toast.success(`Проект «${view.campaign.name}» удалён`)
        }}
      />
    </Section>
  )
}
