'use client'

import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'

export interface ApiCredentialsValue {
  apiId: string
  apiHash: string
}

export const sanitizeApiHash = (v: string) => v.replace(/[^0-9a-fA-F]/g, '').slice(0, 32)

/** API ID + API Hash of the account's own application from my.telegram.org → API development tools. */
export function ApiCredentialsFields({
  idPrefix,
  value,
  onChange,
  errors,
  hashPlaceholder,
  optional,
}: {
  idPrefix: string
  value: ApiCredentialsValue
  onChange: (v: ApiCredentialsValue) => void
  errors: { apiId?: string; apiHash?: string }
  hashPlaceholder?: string
  optional?: boolean
}) {
  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-[minmax(0,9rem)_minmax(0,1fr)]">
        <Field data-invalid={!!errors.apiId || undefined}>
          <FieldLabel htmlFor={`${idPrefix}-api-id`}>
            API ID {optional && <span className="font-normal text-muted-foreground">(необязательно)</span>}
          </FieldLabel>
          <Input
            id={`${idPrefix}-api-id`}
            inputMode="numeric"
            autoComplete="off"
            placeholder="1234567"
            className="font-mono"
            value={value.apiId}
            onChange={(e) => onChange({ ...value, apiId: e.target.value.replace(/\D/g, '').slice(0, 10) })}
            aria-invalid={!!errors.apiId || undefined}
          />
          {errors.apiId && <FieldError>{errors.apiId}</FieldError>}
        </Field>
        <Field data-invalid={!!errors.apiHash || undefined}>
          <FieldLabel htmlFor={`${idPrefix}-api-hash`}>API Hash</FieldLabel>
          <Input
            id={`${idPrefix}-api-hash`}
            autoComplete="off"
            spellCheck={false}
            placeholder={hashPlaceholder ?? '32 символа'}
            className="font-mono text-xs"
            value={value.apiHash}
            onChange={(e) => onChange({ ...value, apiHash: sanitizeApiHash(e.target.value) })}
            aria-invalid={!!errors.apiHash || undefined}
          />
          {errors.apiHash && <FieldError>{errors.apiHash}</FieldError>}
        </Field>
      </div>
      <FieldDescription>
        Войдите в{' '}
        <a href="https://my.telegram.org/apps" target="_blank" rel="noreferrer" className="underline underline-offset-2">
          my.telegram.org
        </a>{' '}
        с номером этого аккаунта → API development tools → скопируйте App api_id и App api_hash.
        {optional && ' Пусто — общие значения из Настроек.'}
      </FieldDescription>
    </div>
  )
}
