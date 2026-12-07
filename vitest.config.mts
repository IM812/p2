import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { alias: { '@': import.meta.dirname } },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    env: {
      SESSION_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
      TELEGRAM_API_ID: '12345',
      TELEGRAM_API_HASH: 'test-hash',
    },
  },
})
