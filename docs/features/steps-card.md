# 步骤卡

更新：2026-12-28 · 阶段：已合入，默认关闭

实现位置：`refactor(terminal)` 拆出共用部分，`feat(agents)` 加工具、规则和开关，`feat(terminal)` 画卡片；三个提交都在本地 dev（`git log --grep "Steps for longer work"`）。

## 目标与当前结论

长一点的活，agent 先用 `steps` 工具列出步骤再动手；回复把它们画成一张卡片，每一步原地展开成它自己的调用和中间说明。小活和一句话的问题不列。

- 一个开关管三件事：工具、提示词里的规则、卡片（`enableSteps`，Settings › Experimental › Steps for longer work，默认关）。
- 不新增事件类型：卡片全从回复自己的 blocks 和工具调用算出来（`stepParts.ts`），所以实时、断线重连和重新打开走同一条路。
- 打开时标题行只写时间，失败数写在出错的那一步；折起时标题行写整轮的总数和失败数（owner 2026-12-28）。
- 某个调用归哪一步，按它发生时哪一步在进行。agent 提前做了后面的活时会归在前一步里，步骤名和状态不受影响。

## 状态

| 能力 | 实现 | 验证及环境 | 证据 |
|---|---|---|---|
| `steps` 工具、规则、开关 | 已实现 | 单元；隔离实例里 Claude、Codex、Kiro 真实端到端 | `backend/test/stepsTool.test.ts` |
| 卡片：实时、原地展开、行吸顶、做完折起、卡住不折 | 已实现 | 单元、E2E（桌面和手机宽度，Chromium） | `stepParts.test.ts`、`MessageBlock.steps.test.tsx`、`e2e/specs/steps-card.spec.ts` |
| 回合中途打开对话 | 已实现 | 隔离实例，Kiro 真实回合 | 2026-12-23 手测 |
| Crew | 不提供 | Crew 经 `michi_call_tool` 调 Michi 的工具，画不出卡片 | `preamble.ts` `stepsRule` |

## 实测（2026-12-23，规则放到提示词末尾以后）

| 任务 | 列了步骤 |
|---|---|
| 小修改、一句话的问题（Claude、Codex、Kiro） | 0 / 12 |
| 长调查，只要答案（补上「先看一圈、再列」以后；之前 Kiro 1 / 5） | 6 / 6 |
| 功能 + 测试 + 文档 + 发布检查 | 10 / 15；没列的 5 次都只用 2–5 个调用，约一分钟做完 |

- 规则必须是提示词的最后一段：放在中间时 Claude 和 Kiro 4 次都没列。
- 列出的步骤都早于第一次改文件。

## 剩余工作与完成条件

- [ ] 毕业条件：打开用两周，列步骤的回合里没有「小活也列」的抱怨，再决定默认打开；没人开就删掉。
- [ ] 没测过：Pi、Haiku、GPT-6.3 Astra（当时 429）；中途追加步骤；真 iPhone。

下一步：owner 打开开关日常使用，看归类错的步骤多不多。
