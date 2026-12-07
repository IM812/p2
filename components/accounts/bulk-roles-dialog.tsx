'use client'

import { useState } from 'react'
import { UserCogIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { errorMessage } from '@/lib/api/hooks'
import { ACCOUNT_ROLES, type AccountRole, type ID } from '@/lib/types'
import { ROLE_ITEMS, ROLE_META, saveAccountsRole } from './account-role-select'

export function BulkRolesDialog({ accountIds, onDone }: { accountIds: ID[]; onDone: () => void }) {
  const [open, setOpen] = useState(false)
  const [role, setRole] = useState<AccountRole>('sender')
  const [saving, setSaving] = useState(false)
  const n = accountIds.length

  async function apply() {
    setSaving(true)
    try {
      await saveAccountsRole(accountIds, role)
      toast.success(`${n} акк. теперь «${ROLE_META[role].label}»`)
      setOpen(false)
      onDone()
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        <UserCogIcon data-icon="inline-start" />
        Назначить роль
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Роль для {n} акк.</DialogTitle>
            <DialogDescription>Выбранная роль заменит текущую у всех отмеченных аккаунтов.</DialogDescription>
          </DialogHeader>
          <Field>
            <FieldLabel htmlFor="bulk-role">Роль</FieldLabel>
            <Select items={ROLE_ITEMS} value={role} onValueChange={(v) => v && setRole(v as AccountRole)}>
              <SelectTrigger id="bulk-role" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent alignItemWithTrigger={false}>
                <SelectGroup>
                  {ACCOUNT_ROLES.map((r) => (
                    <SelectItem key={r} value={r}>
                      {ROLE_META[r].label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            <FieldDescription>{ROLE_META[role].hint}</FieldDescription>
          </Field>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)} disabled={saving}>
              Отмена
            </Button>
            <Button onClick={apply} disabled={saving}>
              {saving && <Spinner data-icon="inline-start" />}
              Назначить
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
