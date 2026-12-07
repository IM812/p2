'use client'

import { forwardRef, useImperativeHandle, useMemo, useRef } from 'react'
import { cn } from '@/lib/utils'

export interface PromptTextareaHandle {
  insert: (text: string) => void
  goToLine: (line: number) => void
}

const LINE_HEIGHT = 20

/** Моноширинный редактор с нумерацией строк для длинных системных инструкций. */
export const PromptTextarea = forwardRef<
  PromptTextareaHandle,
  { id: string; value: string; onChange: (v: string) => void; invalid?: boolean; describedBy?: string; softWrap?: boolean }
>(function PromptTextarea({ id, value, onChange, invalid, describedBy, softWrap = false }, ref) {
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const gutterRef = useRef<HTMLDivElement>(null)
  const lines = useMemo(() => value.split('\n').length, [value])

  useImperativeHandle(ref, () => ({
    insert(text) {
      const el = textareaRef.current
      if (!el) return
      const start = el.selectionStart
      const end = el.selectionEnd
      const next = value.slice(0, start) + text + value.slice(end)
      onChange(next)
      requestAnimationFrame(() => {
        el.focus()
        el.setSelectionRange(start + text.length, start + text.length)
      })
    },
    goToLine(line) {
      const el = textareaRef.current
      if (!el) return
      const parts = value.split('\n')
      const offset = parts.slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0)
      el.focus()
      el.setSelectionRange(offset, offset + (parts[line - 1]?.length ?? 0))
      el.scrollTop = Math.max(0, (line - 4) * LINE_HEIGHT)
    },
  }))

  return (
    <div
      className={cn(
        'flex min-h-[420px] overflow-hidden rounded-md border bg-card focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/30',
        invalid && 'border-destructive',
      )}
    >
      <div
        ref={gutterRef}
        aria-hidden
        hidden={softWrap}
        className="w-10 shrink-0 overflow-hidden border-r bg-muted/50 py-3 pr-2 text-right font-mono text-[11px] text-muted-foreground/70 select-none"
        style={{ lineHeight: `${LINE_HEIGHT}px` }}
      >
        {Array.from({ length: lines }, (_, i) => (
          <div key={i}>{i + 1}</div>
        ))}
      </div>
      <textarea
        ref={textareaRef}
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onScroll={(e) => {
          if (gutterRef.current) gutterRef.current.scrollTop = e.currentTarget.scrollTop
        }}
        spellCheck={false}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        wrap={softWrap ? 'soft' : 'off'}
        className="min-h-[420px] flex-1 resize-y overflow-auto bg-transparent px-3 py-3 font-mono text-[12.5px] outline-none"
        style={{ lineHeight: `${LINE_HEIGHT}px`, tabSize: 2 }}
      />
    </div>
  )
})
