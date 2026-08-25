/**
 * Ironbound hard-gate guard for the DeepSeek Harness: dangerous-command deny
 * and a double-layer degrade counter, over the `tools/execute` seam.
 *
 * GATE-03 (read-before-edit) is NOT reimplemented here — it is provided by the
 * shipped `@deepseek-ai/dsh-fs-observation-policy`, whose `fs/edit-intent`
 * throws `FS_NOT_OBSERVED` until the target has been read. ENG-02 (surgical
 * scope) requires reading the approved plan file and is deliberately deferred
 * (see the README's Known Limitations) rather than trusting an unverified fs
 * read; the deny + degrade counter are the verified core of this package.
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
const BUILTIN_DENY = [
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
interface Counter {
  perIssue: Map<string, number>
  total: number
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
function blockedResult(reason: string): ToolExecutionResult {
  const message = `Ironbound policy: ${reason}`
  return {
    content: [{ type: 'text', text: `Error: ${message}` }],
    isError: true,
    error: { message, info: { name: 'IronboundBlockError', code: 'TOOL_BLOCKED' } },
  }
}

/** The tool name variants that carry a shell command. */
function isShell(toolName: string): boolean {
  return toolName === 'bash' || toolName === 'pwsh' || toolName === 'tool-bash' || toolName === 'tool-pwsh'
}

/** The command string for a shell tool call, or '' when absent. */
function commandOf(exec: ToolExecution): string {
  const args = exec.arguments as { command?: unknown } | undefined
  return typeof args?.command === 'string' ? args.command : ''
}

/** Hash an issue so the same problem repeated keys together. */
function issueHash(issue: string): string {
  let hash = 0
  for (let i = 0; i < issue.length; i++) hash = (hash * 31 + issue.charCodeAt(i)) >>> 0
  return String(hash)
}

/**
 * Install the guard listeners.
 * @param ctx - context; listeners are scoped to it and disposed with it.
 * @param config - validated {@link Config}.
 */
export function apply(ctx: Context, config: Config): void {
  const deny = [...BUILTIN_DENY, ...(config.denyList as string[])].map(re => new RegExp(re, 'i'))
  if (deny.length === 0) throw new Error('ironbound-policy: effective denylist must not be empty')
  const perIssueLimit = config.perIssueLimit as number
  const totalLimit = config.totalLimit as number
  if (perIssueLimit < 1 || totalLimit < 1) {
    throw new Error('ironbound-policy: perIssueLimit and totalLimit must be >= 1')
  }

  const counters = new WeakMap<Agent, Counter>()

  ctx.on('tools/execute', (exec, next): Promise<ToolExecutionResult> => {
    if (!isShell(exec.name)) return Promise.resolve(next())
    const command = commandOf(exec)
    const hit = deny.find(re => re.test(command))
    if (!hit) return Promise.resolve(next())

    // A direct `ctx.tools.execute()` caller has no agent to key on; deny outright.
    if (!exec.agent) return Promise.resolve(blockedResult('dangerous command blocked (A:Bypass)'))

    let counter = counters.get(exec.agent)
    if (!counter) {
      counter = { perIssue: new Map(), total: 0 }
      counters.set(exec.agent, counter)
    }
    counter.total += 1
    const hash = issueHash(`${exec.name}:${hit.source}`)
    const count = (counter.perIssue.get(hash) ?? 0) + 1
    counter.perIssue.set(hash, count)

    const blocked = counter.total >= totalLimit
    const degraded = !blocked && count >= perIssueLimit
    const reason = blocked
      ? `BLOCKED — cumulative limit (${counter.total}/${totalLimit}) reached; human review required`
      : degraded
        ? `degraded — this issue repeated ${count}x; human review required`
        : 'dangerous command blocked (A:Bypass)'
    return Promise.resolve(blockedResult(reason))
  })
}
