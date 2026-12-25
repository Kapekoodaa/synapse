import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { RoadmapAttentionToolbar } from '../apps/web/src/RoadmapAttentionToolbar'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

function markup(pressed: boolean) {
  return renderToStaticMarkup(
    createElement(RoadmapAttentionToolbar, {
      pressed,
      onNeedsAttention() {},
      onAllSteps() {},
    }),
  )
}

function buttons(html: string) {
  return [...html.matchAll(/<button\b[^>]*>[\s\S]*?<\/button>/g)].map((match) => match[0])
}

describe('RoadmapAttentionToolbar', () => {
  it('renders native Needs attention and All steps buttons', () => {
    const html = markup(false)
    const controls = buttons(html)
    expect(controls).toHaveLength(2)
    expect(controls[0]).toContain('type="button"')
    expect(controls[0]).toContain('class="btn sm"')
    expect(controls[0]).toContain('Needs attention')
    expect(controls[0]).toContain('aria-pressed="false"')
    expect(controls[1]).toContain('type="button"')
    expect(controls[1]).toContain('class="btn sm"')
    expect(controls[1]).toContain('All steps')
    expect(controls[1]).not.toContain('disabled')
    expect(html).not.toContain('disabled')
  })

  it('sets Needs attention aria-pressed from the pressed prop', () => {
    const idle = buttons(markup(false))
    const active = buttons(markup(true))
    expect(idle[0]).toContain('aria-pressed="false"')
    expect(active[0]).toContain('aria-pressed="true"')
    expect(active[1]).toContain('All steps')
    expect(active[1]).not.toContain('disabled')
    expect(active[1]).not.toContain('aria-pressed')
  })

  it('stays independent of the attention filter helpers', () => {
    const src = readFileSync(join(root, 'apps/web/src/RoadmapAttentionToolbar.tsx'), 'utf8')
    expect(src).toContain('pressed')
    expect(src).toContain('onNeedsAttention')
    expect(src).toContain('onAllSteps')
    expect(src).not.toMatch(/from ['"]\.\/roadmapAttention['"]/)
    expect(src).not.toContain('roadmapAttention.ts')
    expect(src).toContain('type="button"')
  })
})

describe('roadmap attention toolbar styles', () => {
  it('wraps within the parent using existing tokens and focus treatment', () => {
    const css = readFileSync(join(root, 'apps/web/src/roadmapAttentionToolbar.css'), 'utf8')
    expect(css).toContain('flex-wrap')
    expect(css).toContain('min-width: 0')
    expect(css).toContain('max-width: 100%')
    expect(css).toContain('--panel')
    expect(css).toContain('--selected')
    expect(css).toContain('--accent')
    expect(css).toContain('--muted')
    expect(css).toContain('--line')
    expect(css).toContain('--type-caption')
    expect(css).toContain('.btn:focus-visible')
    expect(css).toContain('390px')
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}/)
  })
})
