# dsh-ironbound-policy

`@deepseek-ai/dsh-ironbound-policy` — Ironbound hard-gate guard for the DeepSeek Harness.

## What it does
A guard over the `tools/execute` seam that denies dangerous shell commands and
applies a double-layer degrade counter to repeated denials:

- **A:Bypass — dangerous-command deny.** A built-in denylist (ported from the
  Claude Code `block-dangerous-cmd.sh` blacklist) plus a configurable `denyList`
  of extra patterns. A matching shell call is replaced with a structured
  `TOOL_BLOCKED` result and never reaches the tool.
- **Double-layer degrade counter.** Per agent, repeated denials are counted per
  issue (a same problem repeated `perIssueLimit` times degrades to a human
  review message) and in total (`totalLimit` cumulative denials hard-block).
  `perIssue` resets on a clean run; `total` never resets on success.

GATE-03 (read-before-edit) is deliberately **not** reimplemented here — it is
provided by the shipped `@deepseek-ai/dsh-fs-observation-policy`, whose
`fs/edit-intent` throws `FS_NOT_OBSERVED` until the target has been read.
Compose that plugin alongside this one to get the full Ironbound gate set.

## Configuration

```yaml
- id: ironbound-policy
  name: '@deepseek-ai/dsh-ironbound-policy'
  config:
    denyList: []            # extra regex patterns merged over BUILTIN_DENY
    perIssueLimit: 3        # consecutive same-issue denials before a degrade
    totalLimit: 10          # cumulative denials before a hard block
```

## Why `tools/execute` and not `fs/edit-intent`
The scope check (ENG-02) and command deny run on `tools/execute` rather than
`fs/edit-intent`, because that seam is a **single-decision-slot** waterfall owned
by `fs-observation-policy`; occupying it again would collide. See
`packages/fs/fs-observation-policy/README.md`.

## Model experience
The guard is a listener, not a tool: it never appears in the model's tool
catalog, so it has no effect on request-cache stability. A denied call surfaces
as the tool's own structured error result.

## Known Limitations and Deferred Work
- **ENG-02 surgical scope is deferred.** Reading the approved plan file to
  enforce scope requires the `ctx.fs` read seam, which is not yet wired here;
  scope is instead left to the composer (`fs-observation-policy`) and the model.
  A future version should read the plan and reject out-of-scope writes.
- **The counter is per-agent in-process** (a `WeakMap` keyed by `Agent`). It is
  not persisted, so a process restart resets both counters, and the counter only
  engages when `exec.agent` is present (the agent-loop path), not for direct
  `ctx.tools.execute()` callers, which are denied outright without counting.
- **Deploying via a local-copy injection** (copying the package into a released
  CLI's node_modules) is a stopgap: the next `npm i -g @deepseek-ai/dsh` upgrade
  removes it. The durable path is a proper release/contribution of this package.

## License
MIT
