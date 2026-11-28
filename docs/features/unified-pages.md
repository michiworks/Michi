# 页面合一（Artifact 即页面）

| 维度 | 状态 |
|---|---|
| 实现 | 第一版已实现（plan P1–P5）：分支 `feat/unified-pages`，由三条车道（后端、查看器、入口）合并而成 |
| 验证 | 自动化：frontend 全套、相关 backend 测试、11 个相关 e2e spec 和新增的 `e2e/specs/unified-pages.spec.ts` 通过；真实后端、真实 agent、远端连接和打包应用尚未验证 |
| 发布 | 见 git：功能合入提交是 `feat/unified-pages` 的 tip |

最后更新：2026-11-24（钉在文件上的笔记）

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

## 笔记：列表和钉在文件上

笔记不再停靠在文件下面或旁边，文件始终占满 pane。

- **列表**：顶栏 Notes 打开一个浮在文件上的列表（`pageview/PageNotes.tsx`），新的在上、输入框在顶；同一人连写的合在一个名字下；只展开最近 3 条，其余收进 Earlier；打了 ✓ 的收进 Done，可以再打开；笔记可编辑（只限自己写的）、删除。Notes 数字和结果卡、目录、工具里的 notesCount 都只数没打 ✓ 的。
- **钉住**：后端声明 `pageNoteAnchors: 'v1'` 时，笔记块（`markdown`）可以带 `anchor` 和 `resolved: true`（`shared/src/pages/noteAnchors.ts`）。Markdown 选中文字后点旁边的 Note；HTML 和图片先点顶栏 Pin，再点要钉的元素或位置。钉子显示这一处有几条笔记，点开是这一处的讨论串，可以回复、打 ✓、编辑、删除；列表里钉住的笔记会写出位置，点它回到钉子。
- **HTML**：原型在沙箱里跑，Michi 进不去，所以查看器给整屏的 iframe 注入一段桥接脚本（`pageview/noteBridge.ts`），通过 postMessage 报告点中的元素（selector、标签、文字、元素内的位置），并在滚动、缩放、DOM 变化时报告钉子位置。缩略图和结果卡不带桥接。
- **文件改了以后**：Markdown 按渲染后的文字找回原文：原位置 → 精确查找（前后文和原位置区分重复）→ 模糊查找（`frontend/src/lib/approxStringMatch.ts`，取自 Hypothesis 用的 approx-string-match，误差 ≤25%，少于 12 个字只做精确查找）；HTML 先按 selector 找、核对文字，再按文字找唯一的同类元素；都找不到就收进列表的 Spot not found，原位置划线显示，不会钉错地方；那里的 Pin again 进入 Pin，下一次点选或选中的文字成为这些笔记的新位置。模糊找到的钉子是虚线，讨论串里写明文件改过。精确找到、但前后文或位置变了的（HTML 元素按文字在别处找到的也算），查看器把新位置悄悄写回笔记（不进撤销记录），下次从那里找。
- **agent**：read_page 读 Artifact 的页面时会说明 `anchor` 和 `resolved: true`；agent 可以用 edit_page 把笔记钉在一段文字（`{kind:'text', exact}`）或一个 HTML 元素上，或打 ✓。agent 改钉住的笔记却没带 `anchor` 时，后端保留原来的钉子（`shared/src/pages/pageEdit.ts`）。
- **手机**：列表、讨论串和新钉子的输入框都在底部抽屉（BottomSheet）里。
- **撤销**：笔记的增删改走页面编辑的撤销记录，删除会弹出带 Undo 的提示，文案写 note。
- **备份**：钉子和 ✓ 不放在笔记块里，而是放在旁边的 `savedPageNoteMarks`（`backend/src/routes/backup.ts`）；不认识这两个字段的后端照样导入笔记本身，只是变成整页笔记。

## 已知缺口

- 查看器每次打开只读一次文件，没有刷新按钮。
- 焦点在 HTML 里时，Esc 退不出全屏（按钮可以）。
- 引用（外部路径）和 symlink 类 Artifact 仍按现在的方式打开。
- 结果卡的 Open 不会滚到新加的那条笔记。
- 不存旧版本文件、不做 diff 映射，图片换了也不提示（2026-11-24 决定不做）。
- Markdown 的 Source 视图、结果卡和缩略图不显示钉子；只能钉在渲染后的文字上。
- 1.1：page-embed、page-link 显示标题、把已保存页面整理进 Space、在查看器里重命名和删除、退役 Artifacts 抽屉。

## 验证记录（2026-11-21）

- frontend 全套：865 个文件、7,020 个测试通过。
- backend 全套：除 `piSession`（8 个）和 runtime 能力描述 golden 外全部通过，这两处在干净的 dev 上同样失败；`toolOutputTransport` 的解析契约已修。
- runtime：`acpKiroCharacterization` 的 7 个 v3 场景失败，在干净的 dev 上同样失败。
- shared：`test/companion.test.ts` 在 dev 上已有类型错误（缺 `triage`），与本功能无关。
- knip 在 worktree 里的发现与干净的 dev worktree 完全相同（29 / 10）；`check:deps` 通过。
- e2e：`unified-pages.spec.ts` 6 个场景，加上 artifact、文件链接、Pages、mention 等 10 个相关 spec，共 35 个通过。
