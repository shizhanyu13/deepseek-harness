/**
 * Unit + load-path coverage for @deepseek-ai/dsh-ironbound-policy. Pure helpers
 * (matchDeny / recordDenial / denialReason) are covered directly; the
 * `tools/execute` deny + delegate + disposal paths are driven through a real
 * ToolRuntime context, mirroring how the guard runs in the agent loop.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime, { defineContentToolFixture } from '@deepseek-ai/dsh-tools'
import { CallId } from '@deepseek-ai/dsh-llm'
import * as ironbound from '@deepseek-ai/dsh-ironbound-policy'
import {
  BUILTIN_DENY,
  blockedResult,
  commandOf,
  denialReason,
  isShell,
  issueHash,
  matchDeny,
  recordDenial,
  type CounterState,
} from '@deepseek-ai/dsh-ironbound-policy'

const testToolSignal = new AbortController().signal

/** A bash tool that records its command and returns a fixed content result. */
function bashTool(execute?: (command: string) => { type: 'text'; text: string }) {
  return defineContentToolFixture({
    name: 'tool-bash',
    description: 'run a shell command',
    parameters: { command: { type: 'string' } },
    async execute(args) {
      const command = (args as { command?: string }).command ?? ''
      const block: { type: 'text'; text: string } = execute
        ? execute(command)
        : { type: 'text', text: `ran: ${command}` }
      return [block]
    },
  })
}

async function setup() {
  const ctx = new Context()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(ironbound)
  return ctx
}

describe('ironbound-policy pure helpers', () => {
  it('classifies shell tool names', () => {
    expect(isShell('bash')).toBe(true)
    expect(isShell('tool-bash')).toBe(true)
    expect(isShell('tool-pwsh')).toBe(true)
    expect(isShell('read')).toBe(false)
  })

  it('extracts the command from a tool call', () => {
    expect(commandOf({ arguments: { command: 'ls' } } as never)).toBe('ls')
    expect(commandOf({ arguments: {} } as never)).toBe('')
  })

  it('matches the built-in denylist and honors a custom denyList', () => {
    const deny = [...BUILTIN_DENY, 'danger.*'].map(re => new RegExp(re, 'i'))
    expect(matchDeny('rm -rf /', deny)).toBeDefined()
    expect(matchDeny('git push --force origin', deny)).toBeDefined()
    expect(matchDeny('danger something', deny)).toBeDefined()
    expect(matchDeny('ls -la', deny)).toBeUndefined()
  })

  it('produces a stable issue hash keyed on the same text', () => {
    expect(issueHash('tool-bash:rm\\s+-rf')).toBe(issueHash('tool-bash:rm\\s+-rf'))
    expect(issueHash('a')).not.toBe(issueHash('b'))
  })

  it('escalates per-issue to degrade and total to block', () => {
    const state: CounterState = { perIssue: new Map(), total: 0 }
    let v = recordDenial(state, 'issue:1', 3, 10)
    expect(v).toMatchObject({ perIssueCount: 1, totalCount: 1, degraded: false, blocked: false })
    v = recordDenial(state, 'issue:1', 3, 10)
    expect(v.degraded).toBe(false)
    v = recordDenial(state, 'issue:1', 3, 10)
    expect(v).toMatchObject({ perIssueCount: 3, degraded: true, blocked: false })
  })

  it('blocking wins over degrade when the total limit is reached', () => {
    const state: CounterState = { perIssue: new Map(), total: 8 }
    const v = recordDenial(state, 'issue:1', 3, 10)
    expect(v).toMatchObject({ totalCount: 9, degraded: false, blocked: false })
    const v2 = recordDenial(state, 'issue:9', 3, 10)
    expect(v2).toMatchObject({ totalCount: 10, blocked: true })
  })

  it('builds the model-facing reason for deny / degrade / block', () => {
    expect(denialReason({ perIssueCount: 1, totalCount: 1, degraded: false, blocked: false }, 'tool-bash', 'rm -rf /', 10))
      .toContain('dangerous command blocked')
    expect(denialReason({ perIssueCount: 3, totalCount: 3, degraded: true, blocked: false }, 'tool-bash', 'rm -rf /', 10))
      .toContain('degraded')
    expect(denialReason({ perIssueCount: 12, totalCount: 10, degraded: false, blocked: true }, 'tool-bash', 'rm -rf /', 10))
      .toContain('BLOCKED')
  })

  it('stamps a structured TOOL_BLOCKED result', () => {
    const result = blockedResult('dangerous command blocked (A:Bypass): rm -rf /')
    expect(result.isError).toBe(true)
    expect(result.error?.info).toMatchObject({ name: 'IronboundBlockError', code: 'TOOL_BLOCKED' })
    const block = result.content[0]
    if (block?.type !== 'text') throw new Error('expected a text content block')
    expect(block.text).toContain('Ironbound policy')
  })
})

describe('ironbound-policy denial over tools/execute', () => {
  afterEach(() => vi.restoreAllMocks())

  it('denies a dangerous shell command before the tool runs', async () => {
    const ctx = await setup()
    const spy = vi.fn()
    ctx.tools.register(bashTool(spy))
    const result = await ctx.tools.execute({ signal: testToolSignal, callId: CallId('c1'), name: 'tool-bash', arguments: { command: 'rm -rf /' } })
    expect(result.isError).toBe(true)
    expect(result.error?.info).toMatchObject({ code: 'TOOL_BLOCKED' })
    expect(spy).not.toHaveBeenCalled()
  })

  it('delegates a safe shell command unchanged (tool runs)', async () => {
    const ctx = await setup()
    ctx.tools.register(bashTool())
    const result = await ctx.tools.execute({ signal: testToolSignal, callId: CallId('c2'), name: 'tool-bash', arguments: { command: 'ls -la' } })
    expect(result.isError).toBe(false)
    expect(result.content[0]).toMatchObject({ text: 'ran: ls -la' })
  })

  it('delegates a non-shell tool unchanged', async () => {
    const ctx = await setup()
    ctx.tools.register(defineContentToolFixture({ name: 'read', description: 'd', parameters: {},
      async execute() { return [{ type: 'text' as const, text: 'file body' }] } }))
    const result = await ctx.tools.execute({ signal: testToolSignal, callId: CallId('c3'), name: 'read', arguments: {} })
    expect(result.isError).toBe(false)
    expect(result.content[0]).toMatchObject({ text: 'file body' })
  })

  it('honors a custom denyList pattern from config', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(ironbound, { denyList: ['touch forbidden'] })
    ctx.tools.register(bashTool())
    const result = await ctx.tools.execute({ signal: testToolSignal, callId: CallId('c4'), name: 'tool-bash', arguments: { command: 'touch forbidden' } })
    expect(result.isError).toBe(true)
  })
})

describe('ironbound-policy load-path guard', () => {
  it('has no default export and keeps name/apply through unwrapExports', () => {
    expect('default' in ironbound).toBe(false)
    const loader = Object.create(Loader.prototype) as Loader
    const unwrapped = loader.unwrapExports(ironbound) as Record<string, unknown>
    expect(unwrapped).toBe(ironbound)
    expect(unwrapped.name).toBe('ironbound-policy')
    expect(typeof unwrapped.apply).toBe('function')
  })
})

describe('ironbound-policy disposal (HMR safety)', () => {
  it('removes its tools/execute listener when the plugin fiber disposes', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    ctx.tools.register(bashTool())
    const fiber = await ctx.plugin(ironbound)
    const before = await ctx.tools.execute({ signal: testToolSignal, callId: CallId('c1'), name: 'tool-bash', arguments: { command: 'rm -rf /' } })
    expect(before.isError).toBe(true)
    await fiber.dispose()
    // After disposal the guard no longer intercepts: the tool runs.
    const after = await ctx.tools.execute({ signal: testToolSignal, callId: CallId('c2'), name: 'tool-bash', arguments: { command: 'rm -rf /' } })
    expect(after.isError).toBe(false)
  })
})
