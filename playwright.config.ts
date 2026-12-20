import {defineConfig} from '@playwright/test'
export default defineConfig({testDir:'tests',testMatch:'**/*.spec.ts',workers:1, timeout:30000,
  use:{viewport:{width:1536,height:864},trace:'off',screenshot:'only-on-failure'}})
