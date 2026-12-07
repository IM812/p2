'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { api, revalidate } from '@/lib/api/hooks'
import { ServiceError } from '@/lib/api/service'

const TRANSLIT: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
}

export function toSlug(name: string) {
  return name
    .toLowerCase()
    .split('')
    .map((ch) => TRANSLIT[ch] ?? ch)
    .join('')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
}

export function CreateCategoryDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const router = useRouter()
  const [name, setName] = useState('')
  const [slug, setSlug] = useState('')
  const [slugTouched, setSlugTouched] = useState(false)
  const [description, setDescription] = useState('')
  const [errors, setErrors] = useState<{ name?: string; slug?: string }>({})
  const [pending, setPending] = useState(false)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const errs: typeof errors = {}
    if (!name.trim()) errs.name = 'Укажите название категории'
    if (!/^[a-z0-9-]+$/.test(slug)) errs.slug = 'Только латиница в нижнем регистре, цифры и дефис'
    setErrors(errs)
    if (Object.keys(errs).length) return
    setPending(true)
    try {
      const cat = await api.createCategory({ name, slug, description })
      await revalidate('categories', 'overview')
      toast.success(`Категория «${cat.name}» создана`, { description: 'Добавьте ключевые слова, настройте промпты и активируйте категорию.' })
      onOpenChange(false)
      router.push(`/categories/${cat.id}?tab=keywords`)
    } catch (err) {
      if (err instanceof ServiceError && (err.field === 'name' || err.field === 'slug')) setErrors({ [err.field]: err.message })
      else toast.error(err instanceof Error ? err.message : 'Не удалось создать категорию')
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !pending && onOpenChange(o)}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Новая категория</DialogTitle>
          <DialogDescription>Категория создаётся приостановленной: сначала настройте правила и промпты, затем активируйте.</DialogDescription>
        </DialogHeader>
        <form id="create-category" onSubmit={submit}>
          <FieldGroup>
            <Field data-invalid={!!errors.name || undefined}>
              <FieldLabel htmlFor="cat-name">Название</FieldLabel>
              <Input
                id="cat-name"
                autoFocus
                value={name}
                onChange={(e) => {
                  setName(e.target.value)
                  if (!slugTouched) setSlug(toSlug(e.target.value))
                }}
                placeholder="Например, Клининг"
                aria-invalid={!!errors.name || undefined}
              />
              {errors.name && <FieldError>{errors.name}</FieldError>}
            </Field>
            <Field data-invalid={!!errors.slug || undefined}>
              <FieldLabel htmlFor="cat-slug">Идентификатор</FieldLabel>
              <Input
                id="cat-slug"
                value={slug}
                onChange={(e) => {
                  setSlug(e.target.value)
                  setSlugTouched(true)
                }}
                className="font-mono text-[13px]"
                placeholder="cleaning"
                aria-invalid={!!errors.slug || undefined}
              />
              {errors.slug ? <FieldError>{errors.slug}</FieldError> : <FieldDescription>Используется в API и журнале событий. Должен быть уникальным.</FieldDescription>}
            </Field>
            <Field>
              <FieldLabel htmlFor="cat-desc">Описание</FieldLabel>
              <Textarea id="cat-desc" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Какие запросы нужно находить" />
              <FieldDescription>Доступно в промптах через переменную {'{category_description}'}.</FieldDescription>
            </Field>
          </FieldGroup>
        </form>
        <DialogFooter>
          <Button variant="outline" disabled={pending} onClick={() => onOpenChange(false)}>Отмена</Button>
          <Button type="submit" form="create-category" disabled={pending}>
            {pending && <Spinner data-icon="inline-start" />}
            Создать категорию
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
