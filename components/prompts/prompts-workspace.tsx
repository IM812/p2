'use client'

import { useEffect, useState } from 'react'
import { ArrowRightIcon } from 'lucide-react'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ErrorState } from '@/components/shared/data-states'
import { usePrompts } from '@/lib/api/hooks'
import type { CategoryView } from '@/lib/api/service'
import type { PromptConfiguration, PromptStage } from '@/lib/types'
import { BatchTester } from './batch-tester'
import { FeedbackList } from './feedback-list'

const shortModel = (id: string) => id.split('/').pop() || id
import { PipelineTester } from './pipeline-tester'
import { PromptStageEditor, draftFrom, isDirty, type PromptDraft } from './prompt-stage-editor'

type Drafts = Record<PromptStage, PromptDraft>

function versionKey(prompts: PromptConfiguration[]) {
  return prompts.map((p) => `${p.id}:${p.currentVersion}`).join('|')
}

/** Рабочая область двух независимых промптов категории и их последовательного теста. */
export function PromptsWorkspace({
  category,
  initialTab = 'qualification',
  onDirtyChange,
  onTabChange,
}: {
  category: CategoryView
  initialTab?: string
  onDirtyChange?: (dirty: boolean) => void
  onTabChange?: (tab: string) => void
}) {
  const { data: prompts, error, mutate } = usePrompts(category.id)
  const [drafts, setDrafts] = useState<Drafts | null>(null)
  const [loadedKey, setLoadedKey] = useState<string | null>(null)
  const [tab, setTab] = useState(['qualification', 'routing', 'test', 'batch', 'feedback'].includes(initialTab) ? initialTab : 'qualification')

  const q = prompts?.find((p) => p.stage === 'qualification')
  const r = prompts?.find((p) => p.stage === 'routing')

  // Подхватываем новую сохранённую версию, не затирая черновик другого этапа.
  if (prompts && q && r && versionKey(prompts) !== loadedKey) {
    setLoadedKey(versionKey(prompts))
    setDrafts((prev) => ({
      qualification: prev && loadedKey?.includes(`${q.id}:${q.currentVersion}`) ? prev.qualification : draftFrom(q),
      routing: prev && loadedKey?.includes(`${r.id}:${r.currentVersion}`) ? prev.routing : draftFrom(r),
    }))
  }

  const dirtyQ = !!(q && drafts && isDirty(q, drafts.qualification))
  const dirtyR = !!(r && drafts && isDirty(r, drafts.routing))
  const dirty = dirtyQ || dirtyR

  useEffect(() => {
    onDirtyChange?.(dirty)
    if (!dirty) return
    const handler = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [dirty, onDirtyChange])

  if (error) return <ErrorState error={error} onRetry={() => mutate()} />
  if (!prompts || !drafts) return <Skeleton className="h-[560px] w-full" />
  if (!q || !r) return <ErrorState error={new Error('Для категории не настроены оба этапа AI-проверки')} />

  const change = (v: string) => {
    setTab(v)
    onTabChange?.(v)
  }

  return (
    <Tabs value={tab} onValueChange={(v) => change(String(v))} className="gap-4">
      <div className="-mx-1 overflow-x-auto px-1">
        <TabsList className="h-auto w-full justify-start gap-1 rounded-lg border bg-card p-1 sm:w-fit">
          <TabsTrigger value="qualification" className="h-auto flex-none flex-col items-start gap-0 px-3 py-1.5 data-active:bg-accent">
            <span className="text-[11px] text-muted-foreground">Этап 1 · {shortModel(drafts.qualification.model)}{dirtyQ ? ' · изменён' : ''}</span>
            <span className="text-[13px]">Квалификация</span>
          </TabsTrigger>
          <ArrowRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <TabsTrigger value="routing" className="h-auto flex-none flex-col items-start gap-0 px-3 py-1.5 data-active:bg-accent">
            <span className="text-[11px] text-muted-foreground">Этап 2 · {shortModel(drafts.routing.model)}{dirtyR ? ' · изменён' : ''}</span>
            <span className="text-[13px]">Маршрут заявки</span>
          </TabsTrigger>
          <span aria-hidden className="mx-1 h-6 w-px bg-border" />
          <TabsTrigger value="test" className="h-auto flex-none flex-col items-start gap-0 px-3 py-1.5 data-active:bg-accent">
            <span className="text-[11px] text-muted-foreground">Проверка</span>
            <span className="text-[13px]">Оба этапа подряд</span>
          </TabsTrigger>
          <TabsTrigger value="batch" className="h-auto flex-none flex-col items-start gap-0 px-3 py-1.5 data-active:bg-accent">
            <span className="text-[11px] text-muted-foreground">Проверка AI № 1</span>
            <span className="text-[13px]">Последние 50 сообщений</span>
          </TabsTrigger>
          <TabsTrigger value="feedback" className="h-auto flex-none flex-col items-start gap-0 px-3 py-1.5 data-active:bg-accent">
            <span className="text-[11px] text-muted-foreground">Реакции в группе</span>
            <span className="text-[13px]">Исправления</span>
          </TabsTrigger>
        </TabsList>
      </div>
      <TabsContent value="qualification">
        <PromptStageEditor prompt={q} draft={drafts.qualification} onDraftChange={(d) => setDrafts({ ...drafts, qualification: d })} category={category} />
      </TabsContent>
      <TabsContent value="routing">
        <PromptStageEditor prompt={r} draft={drafts.routing} onDraftChange={(d) => setDrafts({ ...drafts, routing: d })} category={category} />
      </TabsContent>
      <TabsContent value="test">
        <PipelineTester category={category} drafts={drafts} />
      </TabsContent>
      <TabsContent value="batch" keepMounted>
        <BatchTester category={category} draft={drafts.qualification} />
      </TabsContent>
      <TabsContent value="feedback">
        <FeedbackList
          categoryId={category.id}
          onAddExamples={(block) => {
            setDrafts({ ...drafts, qualification: { ...drafts.qualification, systemPrompt: drafts.qualification.systemPrompt.trimEnd() + block } })
            change('qualification')
          }}
        />
      </TabsContent>
    </Tabs>
  )
}
