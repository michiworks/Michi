# 页面合一（Artifact 即页面）

| 维度 | 状态 |
|---|---|
| 实现 | 第一版已实现（plan P1–P5）：分支 `feat/unified-pages`，由三条车道（后端、查看器、入口）合并而成 |
| 验证 | 自动化：frontend 全套、相关 backend 测试、11 个相关 e2e spec 和新增的 `e2e/specs/unified-pages.spec.ts` 通过；常开（2026-11-30）另在隔离数据的真实后端上验证过：config.json 留着 `enableUnifiedPages: false` 时启动照样补建页面，capability 是 `v1`；真实 agent、远端连接和打包应用尚未验证 |
| 发布 | 见 git：功能合入提交是 `feat/unified-pages` 的 tip；常开（去掉 Settings › Experimental 的开关）是 `feat/unified-pages-always-on` 的提交 |

最后更新：2026-11-30（常开，没有开关）

## 是什么

保存下来的东西都是一张页面。每个 Artifact（`contexts` 的一行）对应一张已保存页面：`pages.collection = 'saved'`，id 为 `pg-ctx-<contextId>`，第一块（id `saved-source`）是它指向的文件（`file` 块）或网址（`link` 块），后面的块是笔记。`contexts` 留作旧 @名称、路径、墓碑和旧客户端同步的索引，新增 `page_id` 列指向页面。打开时由内容决定样子：HTML 整屏运行，Markdown 整屏渲染（有 Source），图片完整显示，链接和其他文件给出一个动作。

## 怎么打开

不用打开：2026-11-30 起一直开着（owner 决定）。Settings › Experimental 里不再有 Unified pages，服务端偏好 `enableUnifiedPages` 也删掉了。

- 后端每次启动都按现有 Artifact 补建、修正页面（`backend/src/services/pages/savedPages.ts` 的 reconcile），每次 Artifact 写入都在同一个事务里同步；`/persistence/capabilities` 总是返回 `unifiedPages: 'v1'` 和 `pageNoteAnchors: 'v1'`。
- 之前开关关着的后端，升级后第一次启动时只多出数据：每个 Artifact 一张 `pg-ctx-<contextId>` 页面和 `contexts.page_id`，Artifact 的 `rev` 和 `updated_at` 不变；Artifact 已删除、又没有笔记的已保存页面进回收站。
- 前端仍按每个后端连接判断（`frontend/src/state/unifiedPages.ts`）：Artifacts 快捷键（默认 ⇧⌘A）和顶栏打开页面选择器；回复下显示页面结果卡；已保存页面在聊天旁整屏打开，带 Notes；输入框的 @ 按标题列出页面，发送时只给引用，正文由 agent 用 read_page 读取。连到没有这个能力的旧后端（或旧后端上开关没开）时，保持 Artifacts 抽屉。
- config.json 里留下的 `enableUnifiedPages` 不再有用：后端不读它，Settings 和 agent 的 read_settings 也不列它；前端读偏好时把它丢掉。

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

## 笔记：列表和钉在文件上

笔记不再停靠在文件下面或旁边，文件始终占满 pane。

- **列表**：顶栏 Notes 打开一个浮在文件上的列表（`pageview/PageNotes.tsx`），新的在上、输入框在顶；同一人连写的合在一个名字下；只展开最近 3 条，其余收进 Earlier；打了 ✓ 的收进 Done，可以再打开；笔记可编辑（只限自己写的）、删除。Notes 数字和结果卡、目录、工具里的 notesCount 都只数没打 ✓ 的。
- **钉住**：后端声明 `pageNoteAnchors: 'v1'` 时，笔记块（`markdown`）可以带 `anchor` 和 `resolved: true`（`shared/src/pages/noteAnchors.ts`）。Markdown 选中文字后点旁边的 Note；HTML 和图片先点顶栏 Pin，再点要钉的元素或位置。钉子显示这一处有几条笔记，点开是这一处的讨论串，可以回复、打 ✓、编辑、删除；列表里钉住的笔记会写出位置，点它回到钉子。
- **HTML**：原型在沙箱里跑，Michi 进不去，所以查看器给整屏的 iframe 注入一段桥接脚本（`pageview/noteBridge.ts`），通过 postMessage 报告点中的元素（selector、标签、文字、元素内的位置），并在滚动、缩放、DOM 变化时报告钉子位置。缩略图和结果卡不带桥接。
- **文件改了以后**：Markdown 按渲染后的文字找回原文：原位置 → 精确查找（前后文和原位置区分重复）→ 模糊查找（`frontend/src/lib/approxStringMatch.ts`，取自 Hypothesis 用的 approx-string-match，误差 ≤25%，少于 12 个字只做精确查找）；HTML 先按 selector 找、核对文字，再按文字找唯一的同类元素；都找不到就收进列表的 Spot not found，原位置划线显示，不会钉错地方；那里的 Pin again 进入 Pin，下一次点选或选中的文字成为这些笔记的新位置。模糊找到的钉子是虚线，讨论串里写明文件改过。精确找到、但前后文或位置变了的（HTML 元素按文字在别处找到的也算），查看器把新位置悄悄写回笔记（不进撤销记录），下次从那里找。
- **agent**：read_page 读 Artifact 的页面时会说明 `anchor` 和 `resolved: true`；agent 可以用 edit_page 把笔记钉在一段文字（`{kind:'text', exact}`）或一个 HTML 元素上，或打 ✓。agent 改钉住的笔记却没带 `anchor` 时，后端保留原来的钉子（`shared/src/pages/pageEdit.ts`）。
- **发给对话**：列表头的 Add N to chat（`pageview/notesToChat.ts`，owner 2026-12-22）把你写的、没打 ✓ 的笔记放进对话输入框，用的是文件评论那套卡片，每条带着它钉住的原文（HTML 元素带 selector，图片带位置），发送前可以改、可以删，下一条消息一起发出。那个对话里已经有的（在输入框、在排队、已发出）不再列入，改过文字的算新的。目标对话依次是：打开这张页面的对话（还在屏幕上时）、旁边开着的对话、打开它的对话、这个 thread 的第一个对话；页面属于别的 workspace 或不在 thread 里时没有这个按钮。
- **@ 页面**：消息里 @ 一张页面时带上的笔记也写明钉在哪句原文上，打了 ✓ 的不带（`frontend/src/state/pageMentionContext.ts`）。
- **手机**：列表、讨论串和新钉子的输入框都在底部抽屉（BottomSheet）里。
- **撤销**：笔记的增删改走页面编辑的撤销记录，删除会弹出带 Undo 的提示，文案写 note。
- **备份**：钉子和 ✓ 不放在笔记块里，而是放在旁边的 `savedPageNoteMarks`（`backend/src/routes/backup.ts`）；不认识这两个字段的后端照样导入笔记本身，只是变成整页笔记。

## 已知缺口

- 查看器打开时读文件，之后工作区的页面有变化才再读；只有文件自己变了不会重读，也没有刷新按钮。
- 焦点在 HTML 里时，Esc 退不出全屏（按钮可以）。
- 引用（外部路径）和 symlink 类 Artifact 仍按现在的方式打开。
- 结果卡的 Open 不会滚到新加的那条笔记。
- 不存旧版本文件、不做 diff 映射；Bot 做的文件页面只记 `edit_place` 改的那几个字和可选写法，留 7 天（owner 2026-12-22）。图片能评论，没有版本，图片换了也不提示。
- Markdown 的 Source 视图、结果卡和缩略图不显示钉子；只能钉在渲染后的文字上。
- 1.1：page-embed、page-link 显示标题、把已保存页面整理进 Space、在查看器里重命名和删除、退役 Artifacts 抽屉。

## 验证记录（2026-11-21）

- frontend 全套：865 个文件、7,020 个测试通过。
- backend 全套：除 `piSession`（8 个）和 runtime 能力描述 golden 外全部通过，这两处在干净的 dev 上同样失败；`toolOutputTransport` 的解析契约已修。
- runtime：`acpKiroCharacterization` 的 7 个 v3 场景失败，在干净的 dev 上同样失败。
- shared：`test/companion.test.ts` 在 dev 上已有类型错误（缺 `triage`），与本功能无关。
- knip 在 worktree 里的发现与干净的 dev worktree 完全相同（29 / 10）；`check:deps` 通过。
- e2e：`unified-pages.spec.ts` 6 个场景，加上 artifact、文件链接、Pages、mention 等 10 个相关 spec，共 35 个通过。
