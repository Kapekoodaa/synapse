export const tools = {
  typescript: 'TypeScript + changed Vitest and Playwright files',
  eslint: 'ESLint on changed source files',
  vite: 'Vite production build',
  playwright: 'Playwright tests',
  python: 'Python · pytest',
  rust: 'Rust · cargo test offline',
  visual: 'Visual check · Vite and Chromium',
  custom: 'Custom check',
}
export type Verification = keyof typeof tools
export type VisualEvidence = {
  width: number
  height: number
  errors: number
  overflow: boolean
  violations: number | null
  image: string
}
