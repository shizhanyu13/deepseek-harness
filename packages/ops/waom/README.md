# dsh-waom

`@deepseek-ai/dsh-waom` — Ironbound WAOM 自治运维服务插件。

> **状态: 真实源码草稿（`[verify=source]`）**。已按 DSH 真实 API（`ctx.subagents.start` + 真实 `SubagentStartRequest`/`ContentBlock`/`Agent` 类型）编写，**但尚未编译验证**。两类待构建确认。见"已知限制"。

## 它做什么
把 `scripts/waom/waom-orchestrator.py` 平移到 DSH：监控 target → LLM 决策(含回退) → **驱动修复子代理(不再 `claude -p`)** → 独立验证(GAN) → 通知。
关键的**执行层移植**：`runCycle` 用 `ctx.subagents.start(provider, request)` 驱动一个修复 agent，`prompt` 用真实 `ContentBlock[]`，`parent` 用调用方 `Agent`。

## 接入（host 组成）
```yaml
- id: waom
  name: '@deepseek-ai/dsh-waom'
  config:
    subagentProvider: spawn
    monitors:
      - {id: my-service, url: https://your/health, fixable: true}
```

## 已知限制与暂缓（符合仓库 README 的 `Known Limitations` 段格式）
- **宿主级自主调度未定**：`dsh-schedule` 是 **agent 作用域**的会话事件提醒，不适合宿主级后台操作者。WAOM 的自主循环需要"宿主级父 agent"决策——当前提供**按需 `run(monitor, parent)`**，ticker 仅为骨架（`[[verify=source]]`）。
- **驱动修复需要父 Agent**：`ctx.subagents.start` 要求 `parent: Agent`。宿主级(非 agent 内)调用没有现成父 agent，这是设计决策，未在本草稿内解决。
- **探测 fetch 的宿主接缝未定**：`[[verify=source]]`，不同 host 的 fetch seam 不同。
- 通知/自我进化/评估(GAN)的完整实现未在此草稿内（仅 `run` 主链）。

## 许可证
MIT
