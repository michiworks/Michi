# 无人值守（Unattended）的定时任务

更新：2026-12-15 · 阶段：已合入本地 dev（未 push）

实现位置：在 dev `5f0239d6a` 上按原意重做，提交 `27516ed82`（后端、工具、配置包）、`587663001`（Today 打开路径）、`e486e2d88`（编辑器）；备份分支上的 `8186b7a0a` 只作参考，没有 cherry-pick。

## 目标与当前结论

按 owner 2026-11-03 的决定、2026-12-14 的再次确认，每个定时任务有 Interactive / Unattended 两种运行模式。Interactive 保持原行为，新任务默认 Interactive。Unattended 表示没人值守：每次新开线程、只在 Scheduled 显示、权限固定 Trust，拒绝提问和审批，失败要让用户看到。

## 行为

- **存储和校验**：迁移 `0139_scheduled_job_run_mode.sql` 加 `scheduled_jobs.run_mode`，旧任务默认 `interactive`。共享的 `UNATTENDED_JOB_FIELDS` 固定 `sessionMode: fresh`、`permissionMode: trust`、`visibility: scheduled`。创建或改为 Unattended 时，没写的固定字段自动补齐，冲突值报错；之后的修改也不能违反约束。切回 Interactive 保留当前字段值。执行器开始前再校验一次。
- **线程和权限**：复用[只在定时任务中显示](scheduled-only-runs.md)的隐藏、只读查看、保留和移到工作区机制。每次新开线程，不继续之前的运行。
- **提问和审批**：执行器只处理该次运行的 `permission_request` / `user_input_request`。Unattended 自动 Deny / Skip，与 UI 共用 `chatPermissionAnswers.ts`；Skip 保留持久 interaction ID 校验。若 runtime 无法拒绝请求，则停止并将运行记为失败。Interactive 继续通过 `onAttention` 通知。没有修改 runtime 包；scheduled turn 的 Michi 工具限制和 Agent Runs 的 off / ask / allow 设置保留。
- **提示**：发给 agent 的 prompt 末尾说明无人值守、提问和审批会被拒绝；线程里的用户消息仍只有任务原 prompt。
- **工具和配置迁移**：`create_scheduled_job` / `update_scheduled_job` 接受 `runMode`，列表结果和审批卡显示模式。个人配置包导出、导入保留模式，导入后仍暂停；旧配置包默认 Interactive。
- **编辑器**：Run mode 是一行菜单。选 Unattended 后 Permissions、Thread、Runs show 留在原位、不能点，显示固定的 Trust、New thread each run、Only in Scheduled（owner 2027-01-01）。任务详情有 Run mode 一行；列表行只给 Unattended 任务标 `· Unattended`，Interactive 是常态，不标。
- **失败提醒**：复用 Today 的 `michi_scheduled_failed` 和现有 scheduled-run attention，不加 Scheduled 入口红点。Today 原本已显示 failed / timed_out（不依赖 Notify）；补上 Unattended 的 interrupted（文案 “was interrupted”），以及运行后自动停用的一次性 Unattended 任务。暂停的周期任务仍不显示。成功后按原机制清除；在失败那次运行的对话里接着跑（Continue、Resume 或自己发的消息）也算重试：跑的时候显示 Retrying…，跑完即清除，再失败则保留（规则只在 `backend/src/services/scheduledJobs/runContinuation.ts`；Scheduled 页和 agent 的任务工具用同一条：跑完后任务和那次运行都显示 Succeeded，时间和结果取接着跑的那一轮）；用户仍可处理、静音 Today 项。所有定时任务的失败项，“See the error” 都走 scheduled-run opener：隐藏线程进只读查看器，没有线程时进任务详情，移到工作区的线程照常打开。Notify 仍只控制原有运行完成通知。

## 验证

| 检查 | 结果 |
|---|---|
| `npm run shared:build`、`typecheck:tests -w backend`、`typecheck -w frontend` | 通过 |
| 后端 10 个文件（`unattendedScheduledJobs`、`scheduledJobsChatExecutor`、`scheduledJobTools`、`chatPermissionAnswers`、`companionMichiSource`、`profileBundle`、`scheduledOnlyRuns`、`scheduledJobsScheduler`、`schemaSnapshot`、`mcpToolCatalogGolden`） | 155/155 通过 |
| 前端 `scheduleModel`、`Scheduled`、`CompanionPanel`、`companionToday`、`useScheduledRunOpening` | 通过 |
| 回退实现后的红检 | 后端回退 shared、backend 实现并去掉迁移：11 个测试失败；前端回退实现：相关测试文件全部失败 |
| E2E `scheduled-navigation`（1440 / 390）、`scheduled-row-reasons`、`scheduled-only-runs`、`companion-today-retry` | 通过；`scheduled-only-runs:110` 在满载全量时失败一次，单独重跑在本分支和 dev 都通过 |
| `doc-freshness` | 通过 |
| knip | 只报 `e2e/globalSetup.ts`，dev 上同样如此，与本功能无关 |

两个 golden 只更新本功能：schema 加一列；MCP catalog 的八个 create / update schema 加 `runMode`，并去掉把所有模式都叫 unattended 的旧说明。

未验证：真实 runtime 下的 Deny / Skip、远程机器、MCP HTTP catalog 与 golden 是否一致。
