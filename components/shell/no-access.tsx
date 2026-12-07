import Link from 'next/link'
import { LockIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/shared/data-states'

export function NoAccess({ section }: { section?: string }) {
  return (
    <div className="p-6">
      <EmptyState
        icon={LockIcon}
        title="Нет доступа к разделу"
        description={`У вашей учётной записи нет прав на просмотр${section ? ` раздела «${section}»` : ' этого раздела'}. Попросите владельца выдать доступ.`}
        action={
          <Button variant="outline" size="sm" render={<Link href="/" />} nativeButton={false}>
            На обзор
          </Button>
        }
      />
    </div>
  )
}
