'use client'

import { useState } from 'react'
import { PencilIcon, ServerIcon, Trash2Icon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { EmptyState } from '@/components/shared/data-states'
import { Section } from '@/components/shared/page-header'
import { Mono, RelativeTime } from '@/components/shared/primitives'
import { StatusDot } from '@/components/shared/status-badge'
import type { NodesOverview, WorkerNode } from '@/lib/api/nodes'
import type { WorkerResources } from '@/lib/api/service'
import { api, errorMessage, revalidate } from '@/lib/api/hooks'
import { formatNumber } from '@/lib/format'
import { useAccess } from '@/lib/use-access'
import { cn } from '@/lib/utils'
import { NodeDialog } from './node-dialog'

const gb = (mb: number) => `${(mb / 1024).toFixed(1)} ГБ`

function Meter({ value, max, label }: { value: number; max: number; label: string }) {
  const share = max > 0 ? Math.min(1, value / max) : 0
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="text-muted-foreground">{label}</span>
        <span className="tabular-nums">
          {formatNumber(value)} / {formatNumber(max)}
        </span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="presentation">
        <div
          className={cn('h-full rounded-full bg-primary', share > 0.95 && 'bg-destructive', share > 0.8 && share <= 0.95 && 'bg-warning')}
          style={{ width: `${share * 100}%` }}
        />
      </div>
    </div>
  )
}

function ResourceLine({ r }: { r: WorkerResources | null }) {
  if (!r) return <span className="text-xs text-muted-foreground">Нет замеров</span>
  return (
    <span className="text-xs text-muted-foreground tabular-nums">
      RAM {gb(r.rssMb)} · CPU {r.cpuPercent}% · свободно {gb(r.hostFreeMb)} из {gb(r.hostTotalMb)}
    </span>
  )
}

function Card({ children, offline }: { children: React.ReactNode; offline?: boolean }) {
  return <div className={cn('flex min-w-0 flex-col gap-3 rounded-xl border bg-background/40 p-4', offline && 'opacity-70')}>{children}</div>
}

function NodeCard({ node, canEdit, onEdit, onDelete }: { node: WorkerNode; canEdit: boolean; onEdit: () => void; onDelete: () => void }) {
  return (
    <Card offline={!node.online}>
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <div className="flex items-center gap-2">
            <StatusDot tone={node.online ? 'success' : 'danger'} />
            <h3 className="truncate text-sm font-medium">{node.title}</h3>
          </div>
          <span className="text-xs text-muted-foreground">
            <Mono>{node.id}</Mono> · {node.publicIp ?? 'IP неизвестен'}
          </span>
        </div>
        {canEdit && (
          <div className="flex shrink-0 gap-1">
            <Button variant="ghost" size="icon-sm" onClick={onEdit} aria-label={`Изменить ноду ${node.title}`}>
              <PencilIcon />
            </Button>
            <Button variant="ghost" size="icon-sm" onClick={onDelete} aria-label={`Удалить ноду ${node.title}`}>
              <Trash2Icon />
            </Button>
          </div>
        )}
      </div>
      <Meter label="Аккаунтов закреплено" value={node.assignedAccounts} max={node.maxAccounts} />
      <div className="flex flex-col gap-1 text-xs">
        <span>
          {node.online ? (
            <>
              Подключено <strong className="tabular-nums">{formatNumber(node.connectedAccounts)}</strong> · слушает{' '}
              <strong className="tabular-nums">{formatNumber(node.monitoredChats)}</strong> чатов
            </>
          ) : (
            <span className="text-destructive">
              Нет связи{node.lastSeenAt ? <> с <RelativeTime iso={node.lastSeenAt} /></> : ' — агент ещё не запускался'}
            </span>
          )}
        </span>
        <ResourceLine r={node.resources} />
      </div>
    </Card>
  )
}

export function NodeCards({ data }: { data: NodesOverview | undefined }) {
  const { can } = useAccess()
  const canEdit = can('accounts', 'edit')
  const [editing, setEditing] = useState<WorkerNode | null>(null)
  const [deleting, setDeleting] = useState<WorkerNode | null>(null)

  return (
    <Section title="Серверы" description="Нода появляется здесь сама после первого запуска агента (deploy/install-node.sh)" bodyClassName="p-4">
      {!data ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-36 rounded-xl" />
          ))}
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          <Card offline={!data.primary.online}>
            <div className="flex flex-col gap-0.5">
              <div className="flex items-center gap-2">
                <StatusDot tone={data.primary.online ? 'success' : 'danger'} />
                <h3 className="text-sm font-medium">Основной сервер</h3>
              </div>
              <span className="text-xs text-muted-foreground">ИИ, доставка, отчёты и действия от имени всех аккаунтов</span>
            </div>
            <div className="flex flex-col gap-1 text-xs">
              <span>
                Свои аккаунты: <strong className="tabular-nums">{formatNumber(data.primary.assignedAccounts)}</strong>, подключено{' '}
                <strong className="tabular-nums">{formatNumber(data.primary.connectedAccounts)}</strong>
              </span>
              <span>
                Открытых релеев к нодам: <strong className="tabular-nums">{formatNumber(data.primary.relayedAccounts)}</strong>
              </span>
              <ResourceLine r={data.primary.resources} />
            </div>
          </Card>
          {data.nodes.map((n) => (
            <NodeCard key={n.id} node={n} canEdit={canEdit} onEdit={() => setEditing(n)} onDelete={() => setDeleting(n)} />
          ))}
          {data.nodes.length === 0 && (
            <div className="sm:col-span-1 xl:col-span-2">
              <EmptyState
                icon={ServerIcon}
                title="Нод пока нет"
                description="Запустите deploy/install-node.sh на сервере с отдельным IP — нода зарегистрируется и появится здесь."
              />
            </div>
          )}
        </div>
      )}

      <NodeDialog node={editing} onOpenChange={(o) => !o && setEditing(null)} />
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title="Удалить ноду?"
        description={
          deleting && deleting.assignedAccounts > 0
            ? `На ноде ${deleting.assignedAccounts} аккаунтов — сначала перенесите их, иначе удалить не получится.`
            : 'Запись о ноде удалится из панели. Если агент на сервере ещё работает, он зарегистрирует ноду заново при следующем запуске.'
        }
        confirmLabel="Удалить"
        destructive
        onConfirm={async () => {
          if (!deleting) return
          try {
            await api.deleteNode(deleting.id)
            toast.success('Нода удалена')
            await revalidate('nodes')
          } catch (err) {
            toast.error(errorMessage(err))
            throw err
          }
        }}
      />
    </Section>
  )
}
