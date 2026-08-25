/**
 * Package-owned invariant companion for `@deepseek-ai/dsh-ironbound-policy`.
 * @module @deepseek-ai/dsh-ironbound-policy/invariant
 */

/* jscpd:ignore-start */
import type { Context } from '@deepseek-ai/cordis'
import type { InvariantInstaller } from '@deepseek-ai/dsh-invariants'

const PACKAGE_NAME = '@deepseek-ai/dsh-ironbound-policy'

/** Cordis companion plugin name. */
export const name = 'ironbound-policy-invariant'
/** Service required before the companion can reserve package ownership. */
export const inject = ['invariants']

/**
 * No runtime invariant: this package owns no independent event sequence or
 * mutable data relation beyond the deny/scope decisions it makes at the
 * `tools/execute` seam, which the seam itself enforces. The degrade counter is
 * per-agent in-process state with no durable relation to assert.
 */
const install: InvariantInstaller = () => {}

/**
 * Register this package's invariant companion.
 * @param ctx - Cordis context carrying the invariant service.
 * @returns the installed registration's disposer after setup succeeds.
 */
export const apply = (ctx: Context): Promise<() => void> =>
  Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install))
/* jscpd:ignore-end */
