import {describe, expect, it} from 'vitest'
import {grokToolLabel} from '../apps/server/src/grokTool'

const KNOWN: Array<[string, string]> = [
  ['Read', 'read'],
  ['Write', 'write'],
  ['Edit', 'edit'],
  ['Grep', 'grep'],
  ['Glob', 'glob'],
  ['Shell', 'shell'],
  ['Bash', 'shell'],
  ['ApplyPatch', 'apply patch'],
]

const TOOL_CALL_KEYS: Array<[string, string]> = [
  ['readToolCall', 'read'],
  ['writeToolCall', 'write'],
  ['editToolCall', 'edit'],
  ['grepToolCall', 'grep'],
  ['globToolCall', 'glob'],
  ['shellToolCall', 'shell'],
  ['bashToolCall', 'shell'],
  ['applyPatchToolCall', 'apply patch'],
]

const LABELS = new Set(['read', 'write', 'edit', 'grep', 'glob', 'shell', 'apply patch', 'tool'])

function assertLabel(event: Record<string, unknown>, expected: string): void {
  const label = grokToolLabel(event)
  expect(label).toBe(expected)
  expect(label).toBe(label.toLowerCase())
  expect(LABELS.has(label)).toBe(true)
}

describe('grokToolLabel', () => {
  it.each(KNOWN)('maps event.name %s to %s', (name, label) => {
    assertLabel({name}, label)
  })

  it.each(KNOWN)('maps event.tool_name %s to %s', (name, label) => {
    assertLabel({tool_name: name}, label)
  })

  it.each(KNOWN)('maps mixed-case name %s to %s', (name, label) => {
    assertLabel({name: name.toUpperCase()}, label)
    assertLabel({name: name.toLowerCase()}, label)
    assertLabel({tool_name: name.slice(0, 1).toLowerCase() + name.slice(1).toUpperCase()}, label)
    assertLabel({tool_call: {function: {name: name.toUpperCase()}}}, label)
  })

  it.each(KNOWN)('maps nested event.tool_call.function.name %s to %s', (name, label) => {
    assertLabel({tool_call: {function: {name}}}, label)
  })

  it.each(TOOL_CALL_KEYS)('maps tool_call key %s to %s', (key, label) => {
    assertLabel({tool_call: {[key]: {path: '/example/path', command: 'example command'}}}, label)
  })

  it('maps Bash to shell and ApplyPatch to apply patch', () => {
    assertLabel({name: 'Bash'}, 'shell')
    assertLabel({tool_name: 'bash'}, 'shell')
    assertLabel({name: 'ApplyPatch'}, 'apply patch')
    assertLabel({tool_name: 'applypatch'}, 'apply patch')
    assertLabel({tool_call: {bashToolCall: {}}}, 'shell')
    assertLabel({tool_call: {applyPatchToolCall: {}}}, 'apply patch')
  })

  it('returns tool for unknown names', () => {
    assertLabel({name:'constructor'}, 'tool')
    assertLabel({name:'__proto__'}, 'tool')
    assertLabel({name: 'Delete'}, 'tool')
    assertLabel({tool_name: 'WebSearch'}, 'tool')
    assertLabel({tool_call: {function: {name: 'CustomTool'}}}, 'tool')
    assertLabel({tool_call: {customToolCall: {path: '/tmp/x'}}}, 'tool')
    assertLabel({name: 'ReadFile'}, 'tool')
    assertLabel({name: 'apply_patch'}, 'tool')
  })

  it('returns tool when fields are missing', () => {
    assertLabel({}, 'tool')
    assertLabel({name: ''}, 'tool')
    assertLabel({tool_name: ''}, 'tool')
    assertLabel({tool_call: {}}, 'tool')
    assertLabel({tool_call: {function: {}}}, 'tool')
    assertLabel({other: 'Read'}, 'tool')
  })

  it('returns tool for non-object or malformed tool_call', () => {
    assertLabel({tool_call: null}, 'tool')
    assertLabel({tool_call: 'Read'}, 'tool')
    assertLabel({tool_call: ['Read']}, 'tool')
    assertLabel({tool_call: 1}, 'tool')
    assertLabel({tool_call: true}, 'tool')
    assertLabel({tool_call: {function: 'Read'}}, 'tool')
    assertLabel({tool_call: {function: null}}, 'tool')
    assertLabel({tool_call: {function: {name: 12}}}, 'tool')
    assertLabel({tool_call: {function: {name: {text: 'Read'}}}}, 'tool')
    assertLabel({name: 1, tool_name: true}, 'tool')
    assertLabel({name: ['Read']}, 'tool')
  })

  it('never includes argument, path, or payload strings from the event', () => {
    const examplePath = '/home/user/example.txt'
    const payload = 'example command text'
    const events: Array<[Record<string, unknown>, string]> = [
      [{name: 'Read', arguments: {path: examplePath}, path: examplePath}, 'read'],
      [{tool_name: 'Write', arguments: payload, file_path: examplePath}, 'write'],
      [{tool_call: {function: {name: 'Grep', arguments: payload}, path: examplePath}}, 'grep'],
      [{tool_call: {readToolCall: {path: examplePath, pattern: payload}}}, 'read'],
      [{name: 'ApplyPatch', arguments: payload, path: examplePath}, 'apply patch'],
      [{name: payload, arguments: examplePath, path: examplePath}, 'tool'],
      [{tool_name: examplePath, tool_call: {function: {name: payload, arguments: examplePath}}}, 'tool'],
      [{tool_call: payload, arguments: examplePath, path: examplePath}, 'tool'],
    ]
    for (const [event, expected] of events) {
      const label = grokToolLabel(event)
      expect(label).toBe(expected)
      expect(label).toBe(label.toLowerCase())
      expect(label).not.toContain(examplePath)
      expect(label).not.toContain(payload)
    }
  })
})
