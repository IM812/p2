'use client'

import { useState } from 'react'
import { FolderInputIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Spinner } from '@/components/ui/spinner'
import { api, errorMessage, revalidate } from '@/lib/api/hooks'
import type { CatalogQuery } from '@/lib/api/service'
import type { ID } from '@/lib/types'

/** Adds every chat currently shown by the catalog filters to a category in one step, keeping chats it already had. */
export function BulkAttachButton({ query, total, categories }: { query: CatalogQuery; total: number; categories: { value: ID; label: string }[] }) {
  const [pending, setPending] = useState(false)

  async function attach(categoryId: ID, name: string) {
    setPending(true)
    try {
      const [chats, current] = await Promise.all([api.listCatalog(query), api.listCategoryCatalog(categoryId)])
      const ids = new Set(current.map((c) => c.id))
      const added = chats.filter((c) => !ids.has(c.id))
      if (!added.length) {
        toast.info(`Все показанные чаты уже в «${name}»`)
        return
      }
      await api.updateCategoryCatalog(categoryId, [...ids, ...added.map((c) => c.id)])
      await revalidate('catalog', 'categories')
      toast.success(`В «${name}» добавлено чатов: ${added.length}`)
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setPending(false)
    }
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="outline" size="sm" disabled={pending || !total || !categories.length} />}>
        {pending ? <Spinner /> : <FolderInputIcon />}
        {`В категорию · ${total}`}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-80 overflow-y-auto">
        <DropdownMenuLabel>Привязать показанные чаты</DropdownMenuLabel>
        <DropdownMenuGroup>
          {categories.map((c) => (
            <DropdownMenuItem key={c.value} onClick={() => attach(c.value, c.label)}>
              {c.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
