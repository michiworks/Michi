# 页面合一（Artifact 即页面）

| 维度 | 状态 |
|---|---|
| 实现 | 第一版已实现（plan P1–P5）：分支 `feat/unified-pages`，由三条车道（后端、查看器、入口）合并而成 |
| 验证 | 自动化：frontend 全套、相关 backend 测试、11 个相关 e2e spec 和新增的 `e2e/specs/unified-pages.spec.ts` 通过；真实后端、真实 agent、远端连接和打包应用尚未验证 |
| 发布 | 见 git：功能合入提交是 `feat/unified-pages` 的 tip |

最后更新：2026-11-21（回收站恢复旧 @名称）

## 是什么

保存下来的东西都是一张页面。每个 Artifact（`contexts` 的一行）对应一张已保存页面：`pages.collection = 'saved'`，id 为 `pg-ctx-<contextId>`，第一块（id `saved-source`）是它指向的文件（`file` 块）或网址（`link` 块），后面的块是笔记。`contexts` 留作旧 @名称、路径、墓碑和旧客户端同步的索引，新增 `page_id` 列指向页面。打开时由内容决定样子：HTML 整屏运行，Markdown 整屏渲染（有 Source），图片完整显示，链接和其他文件给出一个动作。

## 怎么打开

Settings › Experimental › Unified pages（服务端偏好 `enableUnifiedPages`，默认关）。打开后：

- 后端立刻按现有 Artifact 补建页面（`backend/src/services/pages/savedPages.ts` 的 reconcile），以后每次 Artifact 写入都同步；`/persistence/capabilities` 返回 `unifiedPages: 'v1'`。
- 前端按每个后端连接判断（`frontend/src/state/unifiedPages.ts`）：⇧⌘A、⌘; 和顶栏打开页面选择器；回复下显示页面结果卡；已保存页面在聊天旁整屏打开，带 Notes；输入框的 @ 按标题列出页面，发送时只给引用，正文由 agent 用 read_page 读取。连到没有这个能力的后端时，保持现在的 Artifacts 抽屉。
- 关掉开关：界面回到现在的样子；已保存页面留在库里，但不出现在任何列表里；下次打开时 reconcile 补齐。

## 代码在哪

- 共享约定：`shared/src/pages/directory.ts`。
- 后端：迁移 `backend/src/db/migrations/0107_unified_pages.sql`，同步层 `backend/src/services/pages/savedPages.ts`，页面目录 `backend/src/services/pages/pageDirectory.ts`（路由 `GET /workspaces/:workspaceId/page-directory`，只接受 `q` 和 `cursor`），备份 v3 在 `backend/src/routes/backup.ts`。
- 前端：`frontend/src/components/terminal/pageview/`（查看器、笔记、渲染器、选择器、结果卡），`frontend/src/lib/pageMentionTokens.ts`，`frontend/src/state/pages/pageDirectory.ts`。
- e2e：`e2e/fixtures/unifiedPagesFixtures.ts`、`e2e/specs/unified-pages.spec.ts`。

## 回收站

已保存页面和它的 Artifact 一起进出回收站：

- 删除 Artifact（抽屉、delete_artifact、`context.delete`）：没有笔记的页面进回收站，有笔记的页面留下。墓碑里记下 Artifact 原来的样子（迁移 0108）。
- 把已保存页面移进回收站：它的 Artifact 也删掉，各窗口立刻从 Artifacts 里去掉，所以同步不会再把页面拉出回收站。
- 从回收站恢复页面：Artifact 用原来的 id、@名称、路径、来源和收藏重新登记，墓碑删掉，各窗口立刻加回。@名称已被占用时改用 `名称-2`，接口的 `renamedArtifacts` 会写明。0108 之前删除的、没有快照的，用文件名生成 @名称。

## 和方案不同的地方

- 页面标题用 Artifact 名称，不读 HTML 的 `<title>`。
- 系统工作区里的 Artifact，以及不是 https 的链接，不建页面。
- 备份只有存在笔记时才写成 version 3，其余仍是 version 2，旧后端可以照常导入；导出的笔记去掉来源信息，指向备份里没有的东西的块会被丢掉。
- 全屏是覆盖整个窗口的一层（Esc 退出），不是 pane 放大：pane 放大只有两个以上 pane 时才生效，手机上也不可用。
- 结果卡单独排在回执列表上方，不和回执行交错；每条回复只运行一个 HTML 缩略图。
- 只有聊天 pane 和 Companion 里的输入框按页面列 @；首页、Digest 和新建对话的输入框仍按 Artifact 名称列。

## 已知缺口

- 查看器每次打开只读一次文件，没有刷新按钮。
- 焦点在 HTML 里时，Esc 退不出全屏（按钮可以）。
- 引用（外部路径）和 symlink 类 Artifact 仍按现在的方式打开。
- 结果卡的 Open 不会滚到新加的那条笔记。
- 1.1：page-embed、page-link 显示标题、锚定到选区的笔记、把已保存页面整理进 Space、在查看器里重命名和删除、退役 Artifacts 抽屉。

## 验证记录（2026-11-21）

- frontend 全套：865 个文件、7,020 个测试通过。
- backend 全套：除 `piSession`（8 个）和 runtime 能力描述 golden 外全部通过，这两处在干净的 dev 上同样失败；`toolOutputTransport` 的解析契约已修。
- runtime：`acpKiroCharacterization` 的 7 个 v3 场景失败，在干净的 dev 上同样失败。
- shared：`test/companion.test.ts` 在 dev 上已有类型错误（缺 `triage`），与本功能无关。
- knip 在 worktree 里的发现与干净的 dev worktree 完全相同（29 / 10）；`check:deps` 通过。
- e2e：`unified-pages.spec.ts` 6 个场景，加上 artifact、文件链接、Pages、mention 等 10 个相关 spec，共 35 个通过。
