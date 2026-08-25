# dsh-waom

`@deepseek-ai/dsh-waom` — Ironbound WAOM 自治运维服务插件（宿主级）。

## What it does
把 `scripts/waom/waom-orchestrator.py` 平移到 DSH：监控 target → 决策(含回退) →
**驱动修复子代理(不再 `claude -p`)** → 独立验证(GAN) → 通知。关键执行层移植：
`runCycle` 用 `ctx.subagents.start(provider, request)` 驱动修复 agent，
`prompt` 用真实 `ContentBlock[]`，`parent` 由本服务**内部解析**（见下）。

## Parent-agent design (Option B)
宿主级服务没有天然 `Agent`。本插件通过 `resolveParent()` **懒解析一个种子父 agent**：
优先采用 live root agent（`ctx.agents.roots()[0]`），否则用 `seedSessionId`。
**创建专用常驻种子 agent（经 agent 工厂 seam）暂缓**（见 Known Limitations）。
因此对外 API 是 `run(monitor)`（不再需要调用方传 `parent`）。

## Configuration
```yaml
- id: waom
  name: '@deepseek-ai/dsh-waom'
  config:
    subagentProvider: spawn     # default 'spawn'
    intervalMs: 0               # 0 disables the host ticker
    seedSessionId: ''           # optional; default '' (adopt a live root instead)
    monitors:
      - {id: my-service, url: https://your/health, fixable: true}
```

## Model experience
A service, not a tool: it never appears in the model's tool catalog, so it has no
request-cache effect. The fix prompt it builds reaches a child agent as that
child's user message.

## Known Limitations and Deferred Work
- **Dedicated seed parent creation is deferred.** `resolveParent` adopts a live
  root agent or errors; mapping a `seedSessionId` to its `Agent` via the
  agent-factory seam is not yet wired (`[[verify=source]]`).
- **Host-level autonomous scheduling is deferred.** `dsh-schedule` is
  agent-scoped and unsuitable for a host background operator; the `intervalMs`
  ticker is a skeleton pending a host-level driver decision
  (`[[verify=source]]`).
- **Probe `fetch` seam is host-dependent** (`[[verify=source]]`); it is injectable
  per test, and a plain global `fetch` is used at runtime.
- **Full GAN evaluate + notify + self-evolve are not yet wired** — the ported
  path is the monitor → decide → fix → evaluate(health) main chain.
- **Deployment via local-copy injection is a stopgap** (removed by the next
  `npm i -g @deepseek-ai/dsh`); the durable path is a proper release/contribution.

## License
MIT
