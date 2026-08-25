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
 * No runtime invariant: this package owns no durable event sequence or mutable
 * data relation. Its deny/scope decisions are enforced inline at the
 * `tools/execute` seam (the seam itself rejects a denied call), and the
 * per-agent degrade counter is transient in-process state with no persistent or
 * replayable source to assert against. The only owned relationship — "every
 * `tools/execute` listener this package installs is removed on disposal" — is
 * a fibre/effect contract the loader already guarantees, not a data relation.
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
