'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import type { WorkerNode } from '@/lib/api/nodes'
import { api, errorMessage, revalidate } from '@/lib/api/hooks'

function NodeForm({ node, onDone }: { node: WorkerNode; onDone: () => void }) {
  const [title, setTitle] = useState(node.title)
  const [max, setMax] = useState(String(node.maxAccounts))
  const [saving, setSaving] = useState(false)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setSaving(true)
    try {
      await api.updateNode(node.id, { title, maxAccounts: Number(max) })
      toast.success('Нода сохранена')
      await revalidate('nodes')
      onDone()
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="node-title">Название</FieldLabel>
          <Input id="node-title" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor="node-max">Лимит аккаунтов</FieldLabel>
          <Input id="node-max" type="number" inputMode="numeric" min={0} max={5000} value={max} onChange={(e) => setMax(e.target.value)} className="w-32 tabular-nums" />
          <FieldDescription>Сколько аккаунтов кнопка «Распределить» кладёт на эту ноду. 0 — не класть новые.</FieldDescription>
        </Field>
      </FieldGroup>
      <DialogFooter>
        <Button type="submit" disabled={saving}>
          {saving && <Spinner data-icon="inline-start" />}
          Сохранить
        </Button>
      </DialogFooter>
    </form>
  )
}

export function NodeDialog({ node, onOpenChange }: { node: WorkerNode | null; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={!!node} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Нода {node?.id}</DialogTitle>
          <DialogDescription>IP и порт релея нода сообщает сама при запуске.</DialogDescription>
        </DialogHeader>
        {node && <NodeForm key={node.id} node={node} onDone={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  )
}
