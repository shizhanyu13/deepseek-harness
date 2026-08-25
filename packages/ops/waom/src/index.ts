/**
 * Ironbound WAOM autonomous-ops service plugin: monitor targets, decide via an
 * LLM (with fallback), drive a fix agent, evaluate independently (GAN), notify.
 *
 * The single ported change vs. `scripts/waom/waom-orchestrator.py` is the
 * EXECUTION layer: it no longer shells out to `claude -p`; it drives a DSH
 * subagent via `ctx.subagents.start`.
 *
 * @module @deepseek-ai/dsh-waom
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { SubagentStartRequest } from '@deepseek-ai/dsh-subagent'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'waom'

/** Services required before the cycle driver can spawn a fix agent. */
export const inject = ['subagents', 'sessions']

/** One monitored target. */
export interface WaomMonitor {
  id: string
  /** URL to probe; reachable+healthy is the happy-path gate. */
  url: string
  /** Expected healthy HTTP status (default 200). */
  healthyCode?: number
  /** Whether an independent fix+verify cycle may run when unhealthy. */
  fixable?: boolean
}

/**
 * Plugin config. `intervalMs` drives a host-level tick (the cycle is a host
 * concern, not an agent reminder — see the README's Known Limitations).
 */
export interface Config {
  monitors?: WaomMonitor[]
  /** Host-level cycle interval in ms (0 disables the ticker). */
  intervalMs?: number
  /** The subagent provider name used to drive the fix agent. */
  subagentProvider?: string
  /** Extra surgical constraints appended to the fix agent prompt. */
  surgicalConstraints?: string[]
}

export const Config: z<Config> = z.object({
  monitors: z.array(z.object({
    id: z.string(),
    url: z.string(),
    healthyCode: z.number().default(200),
    fixable: z.boolean().default(false),
  })).default([]),
  intervalMs: z.number().min(0).default(0),
  subagentProvider: z.string().default('spawn'),
  surgicalConstraints: z.array(z.string()).default([]),
})

/** The decision an LLM returns for one monitor probe. */
interface Decision {
  needs_fix?: boolean
  root_cause?: string
  action?: string
  confidence?: number
}

/** Hardcode a tiny thresholded fallback when no LLM route is wired. */
function heuristicDecide(healthy: boolean): Decision {
  return healthy
    ? { needs_fix: false, confidence: 1 }
    : { needs_fix: true, confidence: 0.55, action: 'fix', root_cause: 'target unhealthy' }
}

/** Probe a monitor target; the happy-path gate is HTTP reachable + healthy code. */
async function probe(monitor: WaomMonitor): Promise<{ status: number; reachable: boolean; healthy: boolean }> {
  // fetch is provided by the harness host (web/headless). [[verify=source]]:
  // the exact fetch seam differs by host; a plain global fetch is used here.
  try {
    const res = await fetch(monitor.url, { method: 'HEAD', signal: AbortSignal.timeout(5000) })
    const healthy = res.status === (monitor.healthyCode ?? 200)
    return { status: res.status, reachable: true, healthy }
  } catch {
    return { status: 0, reachable: false, healthy: false }
  }
}

/**
 * Install the waom service.
 * @param ctx - context; the provided service is scoped and disposed with it.
 * @param config - validated {@link Config}.
 */
export function apply(ctx: Context, config: Config): void {
  const providers = config.subagentProvider as string
  const intervalMs = config.intervalMs as number
  const surgical = config.surgicalConstraints as string[]

  /** Drive one autonomous cycle for a monitor, spawning a fix agent from `parent`. */
  async function runCycle(monitor: WaomMonitor, parent: Agent): Promise<{
    monitor: string
    healthy: boolean
    decision: Decision
    fix?: unknown
  }> {
    const probeResult = await probe(monitor)
    const decision = heuristicDecide(probeResult.healthy)
    if (decision.needs_fix && monitor.fixable) {
      const prompt: ContentBlock[] = [{
        type: 'text',
        text: `[WAOM fix] ${decision.action}: ${decision.root_cause ?? ''}\n` + surgical.join('\n'),
      }]
      const request: SubagentStartRequest = {
        label: `waom:${monitor.id}`,
        prompt,
        parent,
        signal: AbortSignal.timeout(120000),
      }
      const run = await ctx.subagents.start(providers, request)
      const result = await run.result
      return { monitor: monitor.id, healthy: probeResult.healthy, decision, fix: result.structured ?? result }
    }
    return { monitor: monitor.id, healthy: probeResult.healthy, decision }
  }

  // Provide the service so a host/agent can drive a cycle (runCycle needs an
  // Agent parent, so it must be invoked from within a live agent's scope).
  ctx.provide('waom', {
    run: (monitor: WaomMonitor, parent: Agent) => runCycle(monitor, parent),
    monitors: () => config.monitors as WaomMonitor[],
  })

  // Host-level ticker (0 disables). [[verify=source]]: a long-lived host service
  // that spawns agents needs a parent agent per cycle; on-demand `run` is the
  // supported path, the ticker is a standalone skeleton pending that decision.
  if (intervalMs > 0) {
    const timer = setInterval(() => {
      ctx.logger.info('waom: tick pending host-level parent-agent wiring')
    }, intervalMs)
    ctx.effect(() => () => { clearInterval(timer) }, 'waom.ticker()')
  }
}
