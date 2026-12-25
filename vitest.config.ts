import {defineConfig} from 'vitest/config'

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    maxWorkers: 2,
    // Temporary Git checkouts and restores on Windows runners regularly exceed 5s.
    ...(process.platform === 'win32' ? {testTimeout: 30000, hookTimeout: 30000} : {}),
  },
})
