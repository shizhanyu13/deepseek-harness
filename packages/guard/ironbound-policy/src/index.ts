/**
 * Ironbound hard-gate guard for the DeepSeek Harness: dangerous-command deny
 * and a double-layer degrade counter, over the `tools/execute` seam.
 *
 * GATE-03 (read-before-edit) is NOT reimplemented here — it is provided by the
 * shipped `@deepseek-ai/dsh-fs-observation-policy`, whose `fs/edit-intent`
 * throws `FS_NOT_OBSERVED` until the target has been read. ENG-02 (surgical
 * scope) requires reading the approved plan file and is deliberately deferred
 * (see the README's Known Limitations) rather than trusting an unverified fs
 * read. The deny + degrade counter are the verified core of this package.
 *
 * The judgment and counting logic are pure exported helpers so they can be
 * covered directly; `apply` wires them onto the `tools/execute` waterfall.
 *
 * @module @deepseek-ai/dsh-ironbound-policy
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolExecution, ToolExecutionResult } from '@deepseek-ai/dsh-tools'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'ironbound-policy'

/**
 * Built-in dangerous-command denylist, ported verbatim from the Claude Code
 * `/scripts/defenses/block-dangerous-cmd.sh` blacklist. Extended by `denyList`.
 */
export const BUILTIN_DENY = [
  'rm\\s+-rf',
  'git\\s+push\\s+(-f|--force)',
  'git\\s+reset\\s+--hard',
  'git\\s+clean\\s+-f[d|x]',
  'git\\s+push\\s+origin\\s+--delete',
  'git\\s+commit\\s+.*--no-verify',
  'git\\s+commit\\s+-n\\b',
  'DROP\\s+(TABLE|DATABASE|SCHEMA|INDEX)',
  'TRUNCATE\\s+TABLE',
  'prisma\\s+migrate\\s+reset',
  'prisma\\s+db\\s+push\\s+--force-reset',
  'shutdown|reboot|restart',
  'format|diskpart',
  'reg\\s+delete',
  'chmod\\s+(-R\\s+)?777',
  '(del\\s+/f\\s+/s|rmdir\\s+/s\\s+/q|rd\\s+/s\\s+/q)',
]

/** Per-agent counter state: a per-issue map plus a never-reset total. */
export interface CounterState {
  perIssue: Map<string, number>
  total: number
}

/** The verdict a counter reach produces. */
export interface CounterVerdict {
  /** The running per-issue count for this issue (after this denial). */
  perIssueCount: number
  /** The running total (after this denial). */
  totalCount: number
  /** Whether this denial reached the per-issue degrade threshold. */
  degraded: boolean
  /** Whether this denial reached the total hard-block threshold. */
  blocked: boolean
}

/**
 * Plugin config, validated by the same-named schemastery schema plus a
 * load-time check in `apply` (an empty effective denylist throws at load —
 * misconfig fails loud, never silently disarms the guard).
 */
export interface Config {
  /** Extra deny-list regexes merged over {@link BUILTIN_DENY}. */
  denyList?: string[]
  /** Consecutive same-issue denials before a degrade (default 3). */
  perIssueLimit?: number
  /** Cumulative denials before a hard block (default 10). */
  totalLimit?: number
}

export const Config: z<Config> = z.object({
  denyList: z.array(z.string()).default([]),
  perIssueLimit: z.number().default(3),
  totalLimit: z.number().default(10),
})

/** A structured tool result that substitutes for the denied call (no `next()`). */
export function blockedResult(reason: string): ToolExecutionResult {
  const message = `Ironbound policy: ${reason}`
  return {
    content: [{ type: 'text', text: `Error: ${message}` }],
    isError: true,
    error: { message, info: { name: 'IronboundBlockError', code: 'TOOL_BLOCKED' } },
  }
}

/** The tool name variants that carry a shell command. */
export function isShell(toolName: string): boolean {
  return toolName === 'bash' || toolName === 'pwsh' || toolName === 'tool-bash' || toolName === 'tool-pwsh'
}

/** The command string for a shell tool call, or '' when absent. */
export function commandOf(exec: ToolExecution): string {
  const args = exec.arguments as { command?: unknown } | undefined
  return typeof args?.command === 'string' ? args.command : ''
}

/** The first deny-list pattern that matches the command, or undefined when safe. */
export function matchDeny(command: string, patterns: RegExp[]): RegExp | undefined {
  return patterns.find((re) => re.test(command))
}

/** Hash an issue so the same problem repeated keys together. */
export function issueHash(issue: string): string {
  let hash = 0
  for (let i = 0; i < issue.length; i++) hash = (hash * 31 + issue.charCodeAt(i)) >>> 0
  return String(hash)
}

/**
 * Record one denial on the counter and derive the verdict. `perIssue` resets
 * only on a clean run (cleared externally); `total` never resets on success.
 */
export function recordDenial(state: CounterState, issue: string, perIssueLimit: number, totalLimit: number): CounterVerdict {
  const hash = issueHash(issue)
  const perIssueCount = (state.perIssue.get(hash) ?? 0) + 1
  state.perIssue.set(hash, perIssueCount)
  state.total += 1
  const blocked = state.total >= totalLimit
  const degraded = !blocked && perIssueCount >= perIssueLimit
  return { perIssueCount, totalCount: state.total, degraded, blocked }
}

/** The model-facing reason string for a denial, honoring degrade/block escalations. */
export function denialReason(verdict: CounterVerdict, tool: string, command: string, totalLimit: number): string {
  if (verdict.blocked) {
    return `BLOCKED — cumulative limit (${verdict.totalCount}/${totalLimit}) reached; human review required`
  }
  if (verdict.degraded) {
    return `degraded — this issue repeated ${verdict.perIssueCount}x; human review required (${tool}: ${command})`
  }
  return `dangerous command blocked (A:Bypass): ${command}`
}

/**
 * Install the guard listeners.
 * @param ctx - context; listeners are scoped to it and disposed with it.
 * @param config - validated {@link Config}.
 */
export function apply(ctx: Context, config: Config): void {
  const deny = [...BUILTIN_DENY, ...(config.denyList as string[])].map((re) => new RegExp(re, 'i'))
  if (deny.length === 0) throw new Error('ironbound-policy: effective denylist must not be empty')
  const perIssueLimit = config.perIssueLimit as number
  const totalLimit = config.totalLimit as number
  if (perIssueLimit < 1 || totalLimit < 1) {
    throw new Error('ironbound-policy: perIssueLimit and totalLimit must be >= 1')
  }

  const counters = new WeakMap<Agent, CounterState>()

  ctx.on('tools/execute', (exec, next): Promise<ToolExecutionResult> => {
    if (!isShell(exec.name)) return Promise.resolve(next())
    const command = commandOf(exec)
    const hit = matchDeny(command, deny)
    if (!hit) return Promise.resolve(next())

    // A direct `ctx.tools.execute()` caller has no agent to key on; deny outright.
    if (!exec.agent) return Promise.resolve(blockedResult(`dangerous command blocked (A:Bypass): ${command}`))

    let state = counters.get(exec.agent)
    if (!state) {
      state = { perIssue: new Map(), total: 0 }
      counters.set(exec.agent, state)
    }
    const verdict = recordDenial(state, `${exec.name}:${hit.source}`, perIssueLimit, totalLimit)
    return Promise.resolve(blockedResult(denialReason(verdict, exec.name, command, totalLimit)))
  })
}
