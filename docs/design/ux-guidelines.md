# Michi 产品 UX / 交互准则

定位：讲 Michi 的界面该做什么、为什么。实现层（token、时长、过渡、组件状态）以 [DESIGN.md](../../DESIGN.md) 和 [tokens](tokens.md)、[motion](motion.md)、[transitions](transitions.md)、[states](states.md) 为准，本文只引用其 ID（TK/MO/TR/ST），不复述数值。
优先级：owner 决定 > DESIGN.md > 本准则 > 书本建议。owner 的决定在 §4；书目、证据、书本与 Michi 的冲突见 [ux-guidelines-sources.md](ux-guidelines-sources.md)。
规则 ID 为 `UX-<域>-<两位数>`。标题行最多两个书目标签，至少有一个已核查书目标签或一个 `[OWNER 日期 ref]`；ref 是 Michi Memory（m: / c:）、DESIGN 的决定 ID 或记录决定的提交 / 文件。「Michi」行只写要求，没做到的写在「差距」行。

## 1. Michi 设计立场

- **P1 试探无损。** 可撤销的立即执行并给 Undo；改写过去（编辑重发、Retry）在原节点截断，owner 2026-11-24 定（§4）。→ UX-RV-01、UX-IN-05
- **P2 一个森林，一套词，一种交互。** 侧栏、Map、pane 标题讲同一个概念模型，名词以 §2.4 为准。→ UX-IA-02、UX-CT-04、UX-PD-02
- **P3 用户是审核者。** 回执、权限卡、Ask 卡、Digest 是主界面，不是附属品。→ UX-AG-02、UX-AG-08
- **P4 外围优先，平静。** 正常运转不出声，只有需要人时才进注意中心。→ UX-ST-01、UX-AT-01、UX-AT-04
- **P5 少字，但不丢意符和决策信息。** 先用字形、计数、颜色表达；文字只留会改变决定的那一句。→ UX-CT-01、UX-SE-02、UX-A11Y-06
- **P6 专家的速度，可发现的加速器。** 高频路径按 KLM 优化，chord 在菜单、HoverTip、⌘K 显示同一个键。→ UX-IN-06、UX-LR-02
- **P7 后台能干，也能查、能停、能撤。** 例外：后台记忆整理自动且不可见。→ UX-AG-01、UX-AG-09
- **P8 时间和进度说实话。** 报已完成的量，剩余量不增加，"完成"就是完成。→ UX-ST-02、UX-ST-03、UX-ST-04

## 2. 用户与心智模型

### 2.1 主用户

- **Owner（persona）**：开发者兼产品负责人。每天同时开多个 pane 和后台 agent，做长时间研究和编程。键盘为主，鼠标并重；手机只在离开桌面时处理 Today、审批、回答问题、读结果。
- **目标**：推进研究和代码而不丢上下文；平静、不被打断、能信任 agent 的产出。
- **熟练度**：对高频路径（发送、分支、切 pane、审批、Stop）是专家；对低频功能（Scheduled、Merge、Pages 数据库、Settings）是 perpetual intermediate。高频路径按 KLM 优化，低频功能按识别优于回忆优化 [AF][CMN]。
- **另一类"写作者"**：Michi 的大量文案由编码 agent 会话写成。规则必须可查、可测 [SWUX]。
- **暂不设计**：首次接触 Michi 的其他用户。若开放，另设引导层，不改专家默认路径 [DI]。

### 2.2 核心任务流

| Job | 主路径 | 守住 |
|---|---|---|
| 开新研究 | Home composer 或 ⌘T → 选 workspace（最近优先）→ 发送 | 一个动作一个名字（UX-CT-04）；各选单排序一致（UX-IA-06） |
| 分支探索 | composer ⌘↩ / follow-up 行 B / 选中文本 Quote / agent 扇出 / Map | 新分支在侧栏与 Map 同步出现（UX-IA-02） |
| 对比多模型 | `/compare` → 计划卡 → Start → 并排 → 原对话里综合 | 先复述再执行（UX-AG-05）；并排同尺度（UX-VS-05） |
| 合并结论 | Merge / Digest / 存 Artifact / Page | 按 §2.5 选路；结论回链来源（UX-AG-08） |
| 找回旧内容 | ⌘K 全文 / Recent / Map Timeline / Trash | 结果带路径（UX-IA-05）；Trash、Archived 直达（UX-IA-01） |
| 处理审批与提问 | pane 槽位 / 回复内的 Ask 卡 / Today / 角落卡 / 通知 | 一个队列（UX-AT-07）；答一处、处处收起（UX-AG-04） |
| 后台完成后回来 | 通知 → pane 首条未读 | 一处主信号（UX-AT-04）；落点可定位（UX-IA-03） |
| 手机处理 Today | 点 Michi 图标（有待处理时直接进 Today）→ 整行点开或滑动 | 手势有可见等价（UX-PH-02） |
| 定时与自动维护 | Scheduled / Settings › Michi | 设置只有一个家（UX-SE-03）；能停、留痕（UX-AG-09） |

### 2.3 概念模型

```
workspace（指向一个本地或远程项目文件夹；workspace 是森林）
└─ thread（一棵树，侧栏一行）
   ├─ chat（树里的一个节点：一段对话）
   │  └─ branch（从某条消息分出的 chat）
   └─ digest（总结若干 chat 的节点）
weave：同一 workspace 内选 ≥2 个 chat，生成一个新 thread，其根 chat 用 merge 连线指回各来源
artifact：可复用上下文，用 @ 引用        page：块文档、数据库、看板，可由 Pages upkeep 在后台维护
```

- 已定：Merge 只合同一 thread 的 chat，侧栏选择条不再提供跨 thread 合并（§4，`61f359e8d`）。

### 2.4 术语表

命名规则：一个概念一个词，一个词一个概念 [JOH][MESS]。界面用 sentence case，按钮动词开头。Michi 的实现词（node、project、spaces、contexts、session binding、turn_active、hydration）不进界面，开发者通用词（git、diff、MCP、token、runtime 名）照用 [NIE]。自造词首次出现处用常用词锚定（HoverTip），⌘K 配别名 [SWUX][SUI]。"建议"列 owner 已在 2026-11-24 全部接受（§4，`f37e2ac6a`）。检查：界面字符串里没有 node / nodes。

| 概念 | 一行定义 | 界面用词（建议） | 不说 | 现状不一致 |
|---|---|---|---|---|
| Workspace | 森林的根，指向一个项目文件夹 | Workspace | project, Projects | 侧栏分区叫 "Projects" |
| Thread | 一棵对话树：根 chat 及其分支和 digest | Thread；新建 New thread | conversation, tree | New chat / New thread / New conversation / Start a task |
| Chat | 树里的一个节点 | chat（计数：3 chats） | node | "Merge selected nodes…"、"Archived nodes" |
| Branch | 从某条消息分出的 chat | Branch / Branched | fork | 多模型 Fork/Fresh 与原生 fork 同词 → With context / Fresh |
| Merge | 把同一 thread 的多个 chat 合成一个新 thread | Merge（§4）；HoverTip 按 §2.5 | Weave | 已统一，跨 thread 不再合并（`61f359e8d`） |
| Digest | 总结若干 chat 的节点 | Digest | summary node | 文档写在 Appearance › Features，代码在 Experimental |
| Artifact | 可复用上下文，用 @ 引用 | Artifact；Pages 里的 Sources 是"这一页引用的 artifact 列表"，是视图名，不是另一种对象 | context, material | 两个名字，边界未写明 |
| Page | 块文档、数据库或看板 | Page / Pages | space, Spaces | 注释和类型残留 spaces |
| Home | 问候 + composer 的入口页 | Home | — | 一词三义：Pages Home → Pages；workspace home → Overview |
| Michi（Companion） | 常驻后台 agent，显示为它的名字；⌘J 面板 | 名字（默认 Michi） | your agent, Meta agent, Pages Assistant, Companion | 至少 6 个名字 |
| Michi's work | Home 上 Michi 在做 / 在等 / 今天做完的一条 | Michi's work（只指 Home 条） | — | 权限文档里还指"Michi 发起的 turn"（`backend/src/docs/permissions.md`）→ 那一义在界面写 Started by Michi |
| Check-in | Michi 定期复查并整理 Today 的一次运行 | check-in | — | — |
| Pages upkeep | Michi 在对话安静后维护 Pages 的后台运行 | Pages upkeep（Settings › Michi 的分区标题是 Pages） | Pages 维护 | — |
| Today | 等你处理的收件箱 | Today；状态词 Needs you | Waiting on you, On your plate | 同一概念四种说法 |
| Ask | 权限模式之一 | Ask（只作权限模式） | — | 五义：Ask User 卡 → Question；Today 左滑、Pages 块 → Ask &lt;名字&gt; |
| Trust | 权限模式之一 | Trust；单次授权 Always allow this tool | Trust this tool | 模式与单次授权同名 |
| Archive | 从侧栏隐藏，只读保留 | Archive / Restore | — | Pages 块的 Archive 实为删除 → Remove |
| Trash | 可撤销删除的去处 | 动作按 ST-35 "Delete thread"；位置 Trash（大写 T） | Bin, trash | Delete thread / Move to Trash / Move to trash 并存；⌘K "Open trash" → Open Trash |
| Background work | 运行中工作的抽屉 | Background work | — | Settings › Michi › Model 有同名设置行 → 改名 |
| Memory | 自动记住的偏好和事实，可查可删 | Memory | dreaming, consolidation（后台记忆整理的内部名） | "Learn from conversations"、Guesses、Crew Memory 关系不清 |
| Follow-ups | 回复后的建议追问 | Explore further（标签与 aria-label 同） | Suggested follow-ups | 两个名字 |
| Turn | agent 的一次完整回应 | turn（只在 Resume、Retry 等处） | session, turn_active | — |

### 2.5 收敛的四条路

四个入口的 HoverTip 写"产出"列那一句。

| 路 | 产出 | 用在 |
|---|---|---|
| Merge | 一个新 thread，可以继续对话 | 几条线的结论要接着往下聊 |
| Digest | 树里一个只读的总结节点 | 回头看一棵树讲了什么 |
| Artifact | 一份可复用上下文 | 以后用 @ 引用 |
| Page | 长期维护的文档、数据库或看板 | 要持续更新、给自己或 Michi 反复读 |

## 3. 分领域准则

### IA 信息架构与导航

**UX-IA-01** 每个对象只有一个"家"，其余入口都是指向它的链接。[DI][MESS]
- 已定（owner 2026-11-26）：暂不加侧栏入口，Trash、Archived 从 Settings 进入即可。
- Michi：thread 的家是侧栏 workspace 树；Map、⌘K、Today、Home 卡片只跳过去。Home 是入口页：问候、composer、Jump back in、Michi's work 条、Start here 卡，全部是链接。
- 差距：Trash、Archived 在 ⌘K 已有（Open trash、Open archived），缺侧栏入口。
- 不要：在 Home、Pages、Companion 各放一份可编辑的同一对象；新 surface 自带一套名词。
- 检查：新 surface 的 PR 填三栏：家（唯一可编辑处）/ 链接入口 / ⌘K 分组名。

**UX-IA-02** 森林按森林呈现：多个根并列，同一关系在三处同形。[DOET][MESS]
- Michi：侧栏、Map、pane 标题用同一套图形表示父子、weave、digest，色相按 TK-05；树归属用 `activeTreeRootNodeId(project)`，不用 `chatIds[0]`（AGENTS.md）。
- 不要：把其他树藏进二级菜单；Map 与侧栏对同一关系用不同连线或图标。
- 检查：一次 weave 在侧栏、Map、caption 三处的图形一致；状态 glyph 只用 ST-19 的家族。

**UX-IA-03** 任何深链落点都回答：我在哪、这里有什么、能去哪。[DI][IA4]
- 已定（owner 2026-11-26）：不做。
- Michi：从通知、⌘K、Today 进入某条消息时，caption 临时显示 workspace › thread › branch（每段可点），目标按 MO-24 高亮，Map 定位到该节点，底部可跳到最新；平时 caption 只显示最短一段。
- 不要：深链打开一个看不出属于哪棵树的孤立消息；落点 pane 从顶部开始加载。
- 检查：点开后台 pane 的桌面通知，第一眼能说出 workspace 和 thread。

**UX-IA-04** 高频动作留在 pane 内；在哪里显示就在哪里改。[DI][AF]
- Michi：分支、编辑重发、切模型、复制、存 Artifact 在消息行或 composer 工具栏完成；caption 上直接改名；模型、权限在 composer chip 上切换。
- 不要：为改模型、看 diff、批权限跳到另一页或 Settings。
- 检查：列出一个 surface 的前 5 个动作，每个都不离开当前 pane。

**UX-IA-05** 搜索与导航是一个系统：结果放回结构，并能在当前范围内再搜。[SUI][IFT]
- 已定（owner 2026-11-26）：不做。
- Michi：⌘K 消息结果按对话分组、带 workspace › thread 路径；无结果时保留 "Use it anyway" 兜底（New thread、Ask Michi）；空、无匹配、失败、未加载按 ST-15 分屏。
- 差距：排第一的对话下列 2–3 个关键节点直达；Map 或侧栏选中范围后"在此范围内搜索"，命中在 Map 上高亮。
- 不要：平铺一串脱离结构的结果；因为有 ⌘K 就削弱侧栏树和 Map 的逐层可达。
- 检查：⌘K 每条消息结果带 workspace › thread；在 Map 选中子树后搜索，结果只来自该子树。

**UX-IA-06** 列表排序只用一条精确规则，同类选单一致。[MESS][SUI] [OWNER 2026-11-23 m:gcv1]
- 已实现（owner 2026-11-26）：⌘K 的 workspace 组按最近使用，打开期间冻结顺序。
- Michi：workspace 选单按最近使用，Home chip、NewChatSheet、Move 对话框、⌘K workspace 组共用一个最近使用时间戳；选单打开期间冻结顺序；Workspaces 页（⌘O）默认按 last 排、可手动换；侧栏保持手动顺序。
- 不要：每个选单各用一套排序；固定命令列表按使用频率自动重排。
- 检查：同一组 workspace 在 Home chip、NewChatSheet、Move 对话框、⌘K 四处的相对顺序相同。

**UX-IA-07** ⌘K 是全局扁平命令空间：每个按钮命令都在里面，同名，带别名。[CG][SUI]
- 已定（owner 2026-11-26）：不加别名。
- Michi：命令名与按钮文案一致；自造词配别名（summarize → Digest，compare → 多模型对比）；结果保持声明顺序，历史只在同一匹配类内排序。
- 不要：面板叫 Fork conversation、按钮叫 Branch；首项随时间无规律变化。
- 检查：输入 merge、summarize 都有命令结果；`frontend/src/state/commands.ts` 的匹配覆盖别名。

**UX-IA-08** 前进后退和切换恢复位置，不只恢复页面。[DI][SUI]
- Michi：Back/Forward 恢复页面、pane 和滚动；回到 pane 停在首条未读；切 workspace 或树后草稿、已填的 Ask 值都在。跨重启是否恢复布局另议（pane 状态在 sessionStorage，AGENTS.md）。
- 不要：后退后从顶部重新加载；切换丢草稿。
- 检查：切走再回来，草稿、表单值、滚动位置不变。

**UX-IA-09** 一个对象在几个窗口里是同一个对象。[DOET]
- Michi：两个窗口开着同一 thread 时，消息、审批、Ask 状态同一帧一致；在任一窗口回答，其余窗口的槽位同帧收起；一条事件只出一条 OS 通知（现有：`frontend/src/services/attention/policy.ts` 由一个窗口认领）；点通知时聚焦已开着该 thread 的窗口，不新开；New Window 不继承别的窗口的 pane（pane 状态按窗口存在 sessionStorage），从 Home 开始。
- 不要：同一审批在两个窗口各答一次；两个窗口各弹一条通知。
- 检查：两个窗口开同一 thread，在 A 里 Allow 后 B 的槽位同帧消失；点两次通知，窗口数不变。

**UX-IA-10** 远程看得出来，差异在点之前说。[IA4][DOET]
- 已定（owner 2026-11-26）：不做。
- Michi：有两个及以上 backend 时，workspace 行、caption 和 ⌘K 用同一个 host 短名作 meta（⌘K 已有 `remoteNote`）；只有一个 backend 时不显示；远程不支持的入口按 UX-RV-02 用 `aria-disabled` 加原因；连接失败和 Authentication 过期按 backend 分开报告，只标受影响的 workspace，本地 workspace 不出任何新 UI。
- 差距：Pages 已按连接读取远程 workspace 的首页、数据库和任务，远程机器名标在侧栏分组上，离线时整组灰显并标 Offline（`frontend/src/components/terminal/spaces/SpacesSidebar.tsx`）；⌘J 面板仍读不到远程页面，Pages 里在远程页面上只是不给建议，没有提前说明原因（`frontend/src/state/metaAgent/remoteSpaces.ts` 的 `companionReadsConnection`）。
- 不要：选完才报不支持；一个远程 gateway 断开时整个界面出横幅。
- 检查：断开一个远程 gateway，本地 workspace 无变化；远程 workspace 的 Pages 入口在点击前就能读到不可用的原因。

**UX-IA-11** 打开位置可预测。[DI][CG]
- Michi：对象已在某个 pane 打开时聚焦那个 pane，不再开第二份；从 pane 内打开的对象在其右侧新开 pane 并聚焦；后台产生的东西不开 pane（TR-23）。
- 已定：从 ⌘K、通知、侧栏打开时新开 pane（现状，§4）。
- 不要：同一入口这次替换、下次新开。
- 检查：连点同一个 artifact 两次，pane 数不变。

### ST 系统状态与反馈

**UX-ST-01** 只显示与用户下一步相关的状态；正常零 UI，失败立即可见。[NIE][CALM] [OWNER 2026-11-20 m:e1v1；2026-11-12 m:5dv1]
- 已定（owner 2026-11-26）：Authentication 失效不在顶栏加图标，留在 Today 的健康区。
- Michi：同步正常不显示，持续失败出 `WorkspaceSyncNotice`（ST-17）；本机 Authentication 失效直接在顶栏显示图标，不藏在设置第二层；成功的工具调用只留目的行。
- 理由：H1 要求有后果的动作必须告知；正常同步对用户没有后果，失败时才有（Michi 对 H1 的引申，见附录）。[CALM] 只支持一半：Case 说指示灯只在相关时亮，也主张明确告诉人一切正常；正常零 UI 成立的前提是失败信号可靠，即本条的检查项。
- 不要：显示 WebSocket、hydration、心跳这类内部状态；同步真失败时继续静默。
- 检查：让后端拒绝保存，横幅出现；恢复后自动消失。

**UX-ST-02** 按 0.1 / 1 / 10 秒三档反馈；Michi 的交互响应以 400ms 为预算。[NIE][LAWS]
- Michi：发送后用户消息立即进列表、composer 清空（nodesRef 同步，AGENTS.md），回复占位立即淡入（TR-33）；超过约 10 秒用带 purpose 的工具行、Step N/M、子 agent k/n 报已完成的量，Stop 始终在原位。400ms 只指从按键到首帧的响应延迟（切 pane、开 ⌘K、@ 补全），动画时长按 MO-04、MO-05、TK-31。
- 不要：给 agent turn 百分比进度条；2–10 秒的操作闪一套完整进度 UI；只用循环动画覆盖 10 秒以上的等待。
- 检查：长 turn 任一时刻截图都能读出当前步骤名；e2e 里 ⌘K、切 pane、@ 补全从按键到首帧都小于 400ms。

**UX-ST-03** 进度只往前走；"完成"出现后不回到运行。[SEOW]
- Michi：计划追加步骤时以当前步骤名为主、分母为辅，分母稳定后才显示；写回执、写记忆这类收尾计入最后一步。
- 不要：Step 3/7 跳成 3/9；先显示 ✓ 再回到运行态；人为进度（附录：不采纳 lawsofux.com 的这条 takeaway）。
- 检查：在会追加计划项的 turn 里连续截图，分母不跳、状态不回退。

**UX-ST-04** 时间文案用锚点：预估给范围，上限是承诺；不用模糊词。[SEOW]
- Michi：预估只用这几档：`<1 min`、`1–3 min`、`3–5 min`、`5–10 min`、`10–30 min`、`under 1 h`；确定时刻（凭证到期）可写精确时间（Michi 推论，样章无此句）；长 turn 计时保持逐秒（§4）。
- 不要：shortly、a moment、a while；档位之外的范围；每次回复后附耗时。
- 检查：界面字符串里搜不到 shortly / a moment / a while；预估文案只取上面的档位常量。

**UX-ST-05** 每个 turn 有清楚的结尾：运行指示停下，留一行回执。[DTUI][LAWS]
- Michi：回执写"对象 · 度量"，如 `tokens.ts +12 −3`，后接 follow-up；runtime 清理在不可见层（AGENTS.md）；换态与折叠按 TR-34，只播报一次。
- 不要：回答完还在转圈；错误堆栈成为最后一个画面（原文收进展开层）；庆祝动画。
- 检查：turn 结束时 pane、侧栏、后台抽屉同一帧变为完成态（ST-19）。

**UX-ST-06** 回到后台跑过的 pane，用未读位置定位，不加摘要页。[JOH] [OWNER 2026-11-17 `backend/src/db/migrations/0097_companion_no_brief.sql`]
- 已实现（owner 2026-11-26）：回到有新消息的对话时停在首条未读，不加分隔线（owner 2026-11-27 去掉 New · N）；未读判断和侧栏同一来源（viewedAt）。
- Michi：打开时停在首条未读，未读分隔线可见；仍在等你的审批、Ask 留在原位可见。Today 已去掉 brief 和 "Since you left"，pane 里也不加。
- 不要：把用户扔到 200 条消息的最底部；回来时弹一张摘要卡。
- 检查：后台完成后切回，首屏有未读分隔线。

**UX-ST-07** 状态不只靠颜色：一个 glyph、一个色相、一个词。[DOET][PICK]
- Michi：沿用 ST-19 的状态家族；多个 pane 并行时，只有需要你的那个用等待点加等待词突出，其余低调。
- 不要：为单个组件另造状态 glyph；把用户主动 Stop 显示成红色错误（ST-16）。
- 检查：灰度截图仍能分出运行、等待、完成、失败、停止。

**UX-ST-08** 运行中的工作有一个家，卡住时看得出来。[SEOW][NIE]
- 已定（owner 2026-11-26）：不做卡住检测。
- Michi：Background work 抽屉是所有运行中工作的家：每行"对象 · 当前步骤（purpose）"，等你的行置顶，每行有 Stop，有两个及以上运行时抽屉有 Stop all。卡住判定用一个命名常量（按各 runtime 的事件间隔校准，不在组件里写数字）：距上次事件超过它时，工具行尾和抽屉行加 `No output · 3 min` 并突出 Stop；平时不显示距上次事件的时间。
- 不要：所有 runtime 用同一个写死的超时；卡住和正常运行看起来一样。
- 检查：把阈值调低，mock 一个无事件的 turn，pane 和抽屉都出现 No output 标签。

### AG Agent 协作

**UX-AG-01** 自动化按"可逆 × 影响"分档：直接做、做了可撤、先问。[DTUI·SH-10][HOR] [OWNER 2026-11-08 m:iv2]
- Michi：直接做、不显示：后台记忆整理（内部名 dreaming），不需要 Approve，没有回执、标记或徽章。直接做、事后可查：线程命名、Home 问候刷新。自动执行、可追溯可回退：文件编辑、子 agent 扇出、Scheduled 运行。先问：离开本机或不可逆的副作用（push、发消息、删远端）；YOLO 下全部放行（§4）。
- 理由：按动作类型固定档位，是 [HOR] 允许的由设计者直接设定阈值（HOR-02）。可逆 × 影响只近似错误行动的代价；Horvitz 的阈值还看对用户意图有多大把握、随专注和赶时间等情境变化，这两点没有吸收。"直接做、不显示"一档只依据 owner 决定 m:iv2，书里没有依据（附录）。
- 不要：把权限模式讲成一根"越往右越省心"的滑杆；对第二档逐步弹审批。
- 检查：新的后台能力在 PR 描述里写明属于哪一档。

**UX-AG-02** 审批少而准：卡上是真实动作；所有入口一套按钮。[KRUG][NIE]
- Michi：权限卡第一行写会发生什么（`Run npm install`、`Write 3 files in src/`），高代价操作显示命令和路径（detail 区）；"只显示 purpose"只用于工具调用行，权限卡先写动作、再写命令和目录（§4，`ef6e8a178`）；默认焦点不在 Allow；选 Always allow this tool / Never allow 后，toast 只写结果和 Undo。审批入口（pane 槽位、workflow 卡、多模型卡、Background work、角落卡）用同一套按钮文案和顺序，个别入口只给子集（Michi 发起的 turn 只有 Deny 和 Allow once，`backend/src/docs/permissions.md`）。
- 不要：一天里在同一位置批几十次同样的请求；"输入 DELETE 以确认"；看不到命令就批 rm、git push。
- 检查：不展开任何东西，权限卡上能读出命令或目标路径；五处入口的按钮文案来自同一组常量。

**UX-AG-03** 一个 pane 同时只有一种轮次信号：agent 在做，或在等你。[HALL][AF]
- 已实现（owner 2026-11-26）：等审批的步骤写 Waiting for you，不转圈、不计时。
- Michi：在做：运行色活动行（TK-05）加 Stop。在等你：权限请求占 composer 槽位（TR-16）；`ask_user` 卡和 `show_blocks` 卡在回复内，composer 保持可用；侧栏同色点。
- 不要：等审批时活动行仍写 Working；在可见回答已完成的收尾窗口显示等待或排队（AGENTS.md）。
- 检查：等待态截图里没有运行动画。

**UX-AG-04** 提问一次一个、好答、可忽略；答一处，处处收起。[HALL][AF] [OWNER 2026-11-16 c:1ru]
- Michi：每次回复最多一个交互块，表单最多 `CHAT_BLOCK_LIMITS.formFields` 个字段，字段默认可不填、不严肃标必填；优先 2–5 个选项加 Other…，默认安全项；长任务开始前一次问完再自主跑；`show_blocks` 卡在本人发出别的消息后收成 "Answered in chat"。
- 已定：`ask_user` 卡也收成 Answered in chat：提问等待时发消息，提问跳过，支持 steer 的 runtime 让消息立刻进本轮（§4，`5c18de352`）。
- 不要：开放大文本框问"你想怎么做"；后台 turn 跑了很久才问第一个问题；问 agent 读文件就能知道的事。
- 检查：同一个 Ask 在 pane、角落卡、Today 任一处回答，另外两处同帧收起；`shared/src/pages/chatBlocks.ts` 的上限有测试；工具说明写明这些约束。

**UX-AG-05** 计划常驻为清单，随执行打勾，完成后折叠；代价高的先复述再执行。[ID][LAWS]
- 已定（owner 2026-11-26）：不做从某一步重跑。
- Michi：计划随执行打勾，完成后折成一行 `5/5`；每一步可点开只看它的工具行；非 Kiro runtime 的 todo/plan 也派生 Step N/M；多模型扇出、批量改文件先用计划卡复述，再执行。
- 目标（据 [NOE] NOE-05，作者书外文章）：从某一步分支重跑；生成新 chat、不覆盖原分支是 P1 的要求，不来自 NOE。
- 不要：计划只出现在可折叠的推理里；turn 结束后清空计划状态。
- 检查：Claude、Codex 的计划同样出现 Step N/M。

**UX-AG-06** 工具调用行只写目的；失败、异常和反复重试时露出真实内容。[NIE][DOET] [OWNER 2026-11-13 m:76v1；2026-11-17 m:blv1；2026-11-15 m:8fv1]
- 已定（owner 2026-11-26）：不做。
- Michi：有 purpose 只显示 purpose，命令和输出在展开层，工具行和 Workflow 进度行都适用；失败行自动展开错误；展开后下方没有更多内容时底部不渐隐；agent 说改了文件而 diff 为空时打标记。
- purpose 规格：动词开头，约 8 个英文词以内，渲染为一行，超长截断、全文放 HoverTip；缺 purpose 时回退到命令前 60 个字符；工具说明写同样的约束。
- 计数（据 [IRO] IRO-03 的引申）：工具组显示 `Tests failed ×4`、`Same file edited ×6` 这类计数并进入回执。Bainbridge 说自动纠偏会掩盖故障，自动系统应当明显地失败；计数文案、阈值和进入回执是 Michi 的设计。
- 不要：把反复失败折成一个平静的 Working；让 purpose 与实际命令不符却无处可查。
- 检查：120 字符的 purpose 渲染只占一行；连续失败三次的命令，工具组上有计数。

**UX-AG-07** 中断与取消：Stop 原位、一键；取消不是错误；结果不明时不重发。[NIE][SEOW]
- 已定（owner 2026-11-26）：不做。
- Michi：Stop 与 Send 同位；用户取消不显示错误（ST-19 的 ■）；取消一次因忙被拒的发送，不取消前一个 turn（AGENTS.md）；静默过久按 UX-ST-08 突出 Stop；被打断的 turn 用 Resume 续（不重发请求）；结果不明的失败，Retry 先查原 turn 的结果（`frontend/src/state/chatStore.tsx` `retryLastTurn`）；用户在明确失败后点的 Retry 保留。
- 差距：多模型对比已有 Stop all，`spawn_branches` 扇出缺。
- 不要：在网络中断等结果不明的失败后自动或静默重发同一请求（只有 409 `turn_active` 可以静默重试，AGENTS.md）。
- 检查：Stop 后侧栏、pane、抽屉都显示停止而非失败。

**UX-AG-08** "完成"要可核对：区分已验证、未验证、部分完成、等你。[HALL][LS]
- 已定（owner 2026-11-26）：不做未验证标记。
- Michi：回执行尾用"未验证"字形标出缺口，悬停或聚焦时显示原因（`Tests not run`、`Read 3/12 files`）。信号只从工具调用派生：最后一次文件编辑之后没有匹配测试命令的工具调用，就是 `Tests not run`；读取比例取 read 调用涉及的文件数与回答引用的文件数之比；不采信 agent 的自然语言声明（这是 Michi 的判断，LS 没有讨论自动化的自我报告）。分支标签显示实际作答的 runtime 和模型，回退时写明；Digest 写明覆盖了哪些源分支，每个结论块回链原消息。
- 不要：同一个 ✓ 同时表示"agent 说完成"和"检查已通过"；靠流畅的语气和精致的排版提高可信度。
- 检查：未跑测试的改动回执与跑过的看起来不同；agent 在回答里说"测试已通过"而没有测试调用时，仍显示未验证字形。

**UX-AG-09** 后台 agent 能停、留痕、按次撤销。[AF][DTUI] [OWNER 2026-11-13 c:1e5；2026-11-08 m:iv2]
- 已定（owner 2026-11-26）：Home 不列后台改动（实现后撤回）；Page history 里撤销 tidy pass 的移动，块回到首页。
- 差距：Activity 仍只列 check-in；Pages upkeep 的改动只能在 Page history 里逐批撤销；"未覆盖"标记未做。
- Michi：Scheduled job 用已有的启用开关停；check-in 和 Pages upkeep 由 Michi 总开关停，不做临时暂停；把 CompanionActivity 的"改了什么 + Undo all"扩成统一活动记录；用户手改过的 Page 块，下次维护保留用户版本，回执里用一个"未覆盖"标记；后台记忆整理不进活动记录，结果只按普通条目出现在 Settings › Memory。
- 不要：只有"删除任务"没有停用；一闪而过的 toast 是后台改动唯一的记录。
- 检查：任挑一个 check-in 或 Pages upkeep 的改动，两步内找到并撤销。

**UX-AG-10** 记忆透明：来源、范围、删除，就在用到它的地方。[DTUI][PAIR]
- 已定（owner 2026-11-26）：不做。
- Michi：每条 Memory 显示来源（点回原消息）、范围（全部 / 本 workspace）、删除；回答用到某条记忆时在上下文托盘列出，可就地纠正；Memory toast 的 Review 直接定位到那一条。
- 不要：只能在 Settings 整体浏览记忆，看不出哪条影响了哪次回答；纠正后看不出生效。
- 检查：删掉一条记忆，下一个回答的托盘里不再出现它。

### IN 输入与 Composer

**UX-IN-01** Composer 永远可输入：流式时排队，懒加载时缓冲按键。[CMN][SEOW]
- Michi：agent 流式期间 composer 不禁用，新消息排队；只有前一个 turn 仍在可见流式时才显示 queued；⌘K 打开瞬间敲的字进入查询。
- 不要：流式时禁用输入；懒加载期间丢按键。
- 检查：按 ⌘K 后立刻打字，第一个字符也进入查询。

**UX-IN-02** 模式显示在注意焦点上：权限模式、编辑重发、临时对话一眼可辨。[RAS][DOET]
- 已实现（owner 2026-11-26）：Ask、Approve for me、Trust、YOLO 各一个图形，YOLO 生效时 chip 用危险色。
- Michi：YOLO 有独有图形，生效时 chip 或边框用危险色（ST-16）；编辑重发至少两个信号（边框色 + 原位编辑标记），Esc 退出。切换 runtime 时权限 chip 的选项集合和顺序不变，不支持的项灰显并写原因（ST-12），不移除；当前模式在新 runtime 上不可用时显式降级，chip 上显示降级后的模式。
- 不要：模式只在设置时出现一次；icon-only 时两种模式看起来一样；静默换成别的模式。
- 检查：紧凑模式下四种权限模式截图可区分；从 Claude 切到 Kiro，chip 选项数不变。

**UX-IN-03** @ 引用靠识别：候选带类型、来源树、时间；本线程最近的产出排最前。[NIE][DTUI]
- Michi：@ 一打开就列出最近的 diff、子 agent 结果、Artifact；跨树 chip 标来源树；跨 pane 传值用 @、引用 chip 或拖拽。
- 不要：要求记住 artifact 名或节点 ID；在候选里写整句预览（只在高亮时显示）。
- 检查：在 pane B 不复制粘贴就能引用 pane A 的一段话。

**UX-IN-04** 草稿和已答内容不丢。[DI][WCAG 3.3.7]
- Michi：发送失败保留草稿和附件；切树、切 workspace 恢复各自草稿；收起的 Ask 卡保留已填值；同一线程再弹表单时预填已答的值。
- 不要：出错后清空 composer；context 压缩后让用户重说偏好。
- 检查：断网发送，恢复后草稿原样在。

**UX-IN-05** 编辑重发和 Retry 在原节点截断。[DOET][DI] [OWNER 2026-11-24 §4]
- Michi：`editAndResend` 和 `retryLastTurn` 在原节点截断后重发（`frontend/src/state/chatStore.tsx` `trimForRerun`）；只有结果不明时的显式 rerun 保留旧输出；想留旧回答，先 Branch 再改；编辑态按 UX-IN-02 可辨。
- 不要：把 composer 换模型说成分支（它只影响下一轮）。
- 检查：编辑重发后 Map 的节点数不变。

**UX-IN-06** 一个命令一个认知单元：助记、一个 chord、带参数时有好默认。[CMN][AF]
- Michi：Branch 是 composer 的 ⌘↩（follow-up 行上的 B 只作用于聚焦行）；切 pane ⌃Tab；Digest ⇧⌘D（Experimental 打开时）；"用某模型分支"默认上次所选，回车即可；一个命令只有一个快捷键。不可逆命令不配快捷键（AF-08）；可撤销的（移到 Trash、⌘W 关闭 pane）可以配带修饰键的 chord。
- 已定：Merge 和"跳到等得最久"不配 chord（§4）。
- 不要："前缀键 + 选模式 + 确认"的多段链；高频命令每次都要输入可变参数。
- 检查：用 KLM 估算高频流程，chord 路径快于菜单路径。

**UX-IN-07** 可多选的列表用同一套键。[DTUI][NIE]
- Michi：侧栏、Today、Pages 列表、Scheduled 里 ↑↓ 移动、Enter 打开、Space 或 ⌘ 点击选中、⇧ 点击选范围、Esc 退出多选，语义按 ST-20；多选后的批量动作与单项动作同名同键（侧栏 `TreeSelectionBar` 的批量 Archive）。⌘K 和菜单只用 ↑↓、Enter、Esc。
- 不要：一个列表用 Space 打开、另一个用 Space 选中。
- 检查：在侧栏、Today、Scheduled 里只用键盘完成"选两项 → 归档 → Undo"。

### RV 防错、可逆与恢复

**UX-RV-01** 可撤销的立即执行，给写明对象的 Undo；只有不可撤销的才确认。[DOET][RAS] [OWNER 2026-11-14 ST-Q8；2026-11-23 8e6b444bf]
- Michi：移到 Trash、归档、移动线程、关闭 pane、收卡都不确认（ST-35）；Undo toast 写明是哪一项（`Moved “Title” to Trash`），批量记为一组（ST-35 的 `recordUndoGroup`）；toast 过期后 ⌘Z 和 Trash 仍可恢复；永久删除、清空 Trash、删 workspace 用 `confirmDialog`，按钮命名动作（ST-35）。
- ⌘Z 撤销用户最后做的那件事：光标所在字段的最后一次编辑比 app 最近一条动作新时撤销文本，否则撤销 undoStack 最近一条，toast 写明撤销了什么（`frontend/src/hooks/useUndoShortcut.ts` `undoTarget`）。
- 不要：可撤销的操作弹确认；Undo 只在 toast 显示时有效。
- 检查：移一个或几个 thread 到 Trash 不弹确认、只出一条带 Undo 的 toast（ST-35 的 Check）；在 Pages 块里打字后按 ⌘Z，不会恢复刚移到 Trash 的 thread。

**UX-RV-02** 用约束代替事后报错：不能做的事选之前就不能选，并说出原因。[DOET][ID]
- 已实现（owner 2026-11-26）：Map 多选时，Merge 会拒的卡片变暗并说原因；选择条上不可用的 Merge、Digest 仍可聚焦并读到原因。
- Michi：Merge 不可用时用 `aria-disabled` 加原因（ST-12），Map 选择条照改；Map 多选时不可合并的其他树节点置灰；拖拽一开始，非法目标就变暗；过滤 chip 显示条数，必为零的组合事先置灰。
- 不要：选完、拖完才弹"不允许"；用原生 `disabled` 把原因藏进 `title`。
- 检查：键盘能聚焦到每个不可用控件，并读到原因。

**UX-RV-03** 归档是只读，不是删除；恢复入口就在原处。[DOET][DI]
- Michi：归档树去掉 composer，换成一个 Restore（ST-31）；Archived、Trash 从 ⌘K 直达。
- 不要：输入后才报"只读"；用 Archive 指删除（Pages 块改 Remove，§2.4）。
- 检查：打开归档树即见 Restore。

**UX-RV-04** 不丢数据：后端不可达是"未加载"，不是空工作区。[MESS][CALM]
- Michi：守住 hydration 屏障（AGENTS.md）；Today 把"空"和"看不到"分开，逐条列原因并给动作；缓存内容继续显示（ST-17）。
- 不要：后端不可达时显示空列表或"全部完成"；允许在未加载状态下覆盖已保存的数据。
- 检查：停掉 backend 后刷新，界面显示 not loaded（ST-15）。

**UX-RV-05** 失败后可续：被打断的工作原位续上，凭证恢复后被挡的发送自动继续。[NIE][SEOW]
- Michi：InterruptedTurnsNotice 的 Resume 不重发请求；Authentication 重新登录后被挡的 turn 续上；某个 runtime 明确失败时就地提供"换 runtime 重试"（UX-AG-07）。
- 不要：失败后要求重新粘贴上下文；隐藏"turn 已在后台中断"，直到用户自己发现输出缺失。
- 检查：断开 runtime 再恢复，工具不会被重复执行。

**UX-RV-06** 危险动作离高频动作远：菜单末尾、分隔线后、不可逆的不配快捷键。[AF][CMN]
- Michi：Delete permanently、跨 workspace 移动、切 YOLO、清空 Trash 放菜单最后一组；消息悬停条不放删除；危险词按 ST-16。
- 不要：Delete 与 Rename、Copy 同尺寸并排；给不可逆命令配任何快捷键。
- 检查：每个菜单的危险项都在最后一组；不可逆命令在 ⌘K 里没有 keys。

### PD 渐进披露与密度

**UX-PD-01** 默认折叠过程，展开后的第一行放最有价值的信息。[UPD][NIE]
- Michi：推理、计划、工具组、子 agent 名册默认一行目的；diff 回执展开先显示文件数和增删行数；turn 结束后按 TR-34 折成一行。
- 不要：把需要你决定的东西（权限、Ask）藏进折叠层；折叠嵌套超过两层。
- 检查：长 turn 结束后，首屏只剩回答、回执和 follow-up。

**UX-PD-02** 折叠块一种开合：整行可点、一个 › 转 90°。[NIE][PICK] [OWNER 2026-11-16 m:8tv1；2026-11-14 TR-Q6；2026-11-13 m:74v1]
- Michi：Tools、Explore further、推理、Today 分组都整行可点（侧栏和 Today 的行按 ST-20、ST-36 的行契约）。TR-18 列出的块（工具组、payload、推理、回执、长消息）展开时动高度、滚入视野，收起不回滚（MO-12）；其余折叠（Explore further、Today 分组、侧栏）按 TR-19 一帧出现、只转 ›、不滚动。transcript 内的节标题用 `<h3><button aria-expanded>`（照 Explore further）。
- 不要：有的只能点 caret、有的整行可点；新代码换 ▸ / ▾ 字形（TR-19）。
- 检查：每个折叠块对得上 TR-18 或 TR-19，Enter 和 Space 都能切换。

**UX-PD-03** 高频界面按专家密度，低频功能按中级用户的清晰度。[AF][TUF]
- Michi：侧栏、Map、Today 保持紧凑，行内嵌微数据（状态 glyph、未读、子分支数）；Scheduled、Merge、Pages 数据库、Settings 用完整标签和就近提示。
- 不要：把侧栏行做成一屏三张的大卡；做"专家模式"开关，或按熟练度隐藏功能。
- 检查：低频功能能从可见入口完成，不靠记忆。

**UX-PD-04** 先概览，再缩放过滤，细节按需；大树可以省略，关键节点保证可见。[DTUI][VAD]
- 已定（owner 2026-11-26）：不做。
- Michi：Home 和 Map 给全貌；大 workspace 的 Map 折叠非焦点子树并带计数，但等你、出错、运行中的节点永不被聚合；缩小时保留位置和状态色。
- 不要：鱼眼变形；把有待办的分支折进 "+12"。
- 检查：缩到最小，仍能看出哪一支在等你。

**UX-PD-05** 收起的分组要有计数；看不见不等于忘了。[VAD][IFT] [OWNER 2026-11-22 c:2g3]
- 已定（owner 2026-11-26）：不做。
- Michi：Today 分组默认收起，组标题带条数和最近的截止标签；Michi 的理由文字收起，截止做标签；Map 隐藏归档节点时在边缘留 "N archived" 入口。
- 不要：静默过滤；聚合计数掩盖其中的失败项。
- 检查：每个默认收起的组都显示数量。

### CT 内容与微文案

Voice chart（写作时逐行自查）[SWUX]：

| 维度 | Michi 规则 |
|---|---|
| 词汇 | 按 §2.4，一词一义，不用同义词 |
| 篇幅 | 按钮 1–3 个词；状态 6 个词以内；说明最多一行 |
| 语法 | 按钮以动词开头；状态用名词或过去分词（Saved、Stopped） |
| 标点 | ’ 和 … 用单个字符；标签和名称末尾不加句号 |
| 大小写 | sentence case，aria-label 首字母大写；caps 只用于 TK-15 的标签 |
| 失败 | 目标不在屏幕上：ST-17 的 `Couldn’t <verb> <object>: <reason>` toast；原位失败：按 UX-CT-03 三段，位置按 ST-17 |

**UX-CT-01** 先删整句，再压短；说明只留会改变决定的那一句。[KRUG][SWUX] [OWNER 2026-11-12 m:5av1；2026-11-20 m:dsv1]
- 已实现（owner 2026-11-26）：Settings 删掉复述标签的说明，Appearance、Runtime & model 只留改变决定的那句。
- Michi：先用字形、计数或颜色表达，文字只留会改变决定的那一句，Settings、卡片、回执、Workflow 视图和 mock 都适用；Settings 逐行过"目的 → 简短 → 口语 → 清楚"四步；Temporary chat 的说明压到一句；toast 只写结果加 Undo。
- 不要：happy talk（"Welcome to Michi! Here you can…"）；描述复述标签；把删掉的说明挪进 InfoTip 或 `title`。
- 检查：Settings 的 description 数逐版下降（现 57 处）。

**UX-CT-02** 按钮写它触发的动作。[HALL][SWUX]
- 已实现（owner 2026-11-26）：卡片主按钮 Submit 改 Send；`frontend/src/vagueCopy.test.js`（`npm run test:copy`，在 `npm run check` 里）只减不增，拦 Click here、Oops、Something went wrong、Could not、Failed to 和小写开头的 aria-label。
- Michi：卡片默认主按钮 Submit 改 Send，与进行中的 Sending… 对齐；agent 给 `submitLabel` 时用具体动词（Start review、Run job）；无障碍名称同此规则（Copy message、Retry turn）。
- 不要：Submit、OK、Proceed、Continue?、Click here、My …。
- 检查：仿 `frontend/src/dangerText.css.test.js` 加只减不增的 ratchet，拦新增的 Submit、Oops、Click here、Something went wrong、Could not、Failed to。

**UX-CT-03** 原位失败三段：什么失败、影响哪里、一个动作；原文收进展开层。[NIE][WID]
- 已实现（owner 2026-11-26）：WorkspaceSyncNotice、ApiKeyGate、Scheduled、Settings › Workflows 的原位失败写成"什么失败 · 为什么 · 一个动作"，服务器原文收进 Details。
- 差距：其余原位失败（WarmFailedBanner、MCP 失败行等）仍直接显示原文。
- Michi：只管原位失败（目标不在屏幕上按 ST-17 的 toast）。每段几个词，如 `Rate limited · this turn · Switch model`；放在出错处（ST-17）；Michi 自己的故障直说并给 Retry 或 Open logs；`WorkspaceSyncNotice` 的 "The server said: …" 降到展开层。H9 只给"问题 + 解决办法"，"影响哪里"一段是 Michi 补充。
- 不要：Something went wrong、Oops；把错误码或 JSON-RPC 字段当主文案。
- 检查：ApiKeyGate、Scheduled 的回退文案不再是 Something went wrong。

**UX-CT-04** 自造词在第一次出现处用常用词锚定。[MESS][SWUX]
- 已定（owner 2026-11-26）：不做。
- Michi：Merge、Digest、check-in 的 HoverTip 用一句常用词解释（§2.5）；"开新研究"只叫一个名字（现有四种）。
- 不要：为了少字让自造词只剩一个图标，哪里都找不到解释。
- 检查：§2.4 "不说"列在新代码中零新增。

**UX-CT-05** 大小写和格式全站一致。[SWUX][APG]
- 已实现（owner 2026-11-26）：按钮名和提示统一句首大写（Allow once、Copy message、No workspace 等）。
- Michi：修正 "new chat"、"search"、"Allow Once"、`copy message`；终端风格的小写空状态（"— no workspace —"、"▂ all threads archived"）改为句首大写。
- 不要：同一屏 Title Case 与 sentence case 混用；同一种失败这里 Couldn’t、那里 Failed to。
- 检查：UX-CT-02 的 ratchet 覆盖小写开头的 aria-label。

**UX-CT-06** 声音不变，语气随情境换。[WID][HALL]
- Michi：分例行、等你、失败、不可逆四档（Michi 的划分；WID 第 7 章正文未读）。例行不用感叹号、不评价（Saved）；等你用直接问句、一次一问；失败说事实和下一步；不可逆先说后果、不开玩笑。chrome 中性、不用第一人称；"I’ll remember this" 只在真的写入后出现。
- 不要：在运行时错误里说俏皮话；Michi 自称理解用户情绪，用表情和语气词拉近距离。
- 检查：chrome 字符串不以 "I " 开头（以用户名义发出的 pick 句除外）。

**UX-CT-07** 中英混排：chrome 用英文，agent 写的内容跟随对话语言，语言可被程序判定。[WCAG 3.1.2][SWUX] [OWNER 2026-11-18 `frontend/src/components/terminal/chatBlocks/chatBlockLocale.ts`]
- 已实现（owner 2026-11-26）：消息容器按内容标 zh / ja / ko，`[lang|=zh]`、`[lang|=ja]`、`[lang|=ko]` 在元素上重设 CJK 字体变量。
- Michi：卡片 chrome 英文，标题、选项随对话语言；CJK 内容的容器按内容标 zh / ja / ko；英文文案的长度预算不照搬到中文。
- 换行：会折成两行以上的标题和卡片文字（Today 的 sheet、Home 卡片、Pages 卡片、页面标题）包在 `CjkWrap`（`frontend/src/components/ui/CjkWrap.tsx`）里，中文在词与词之间换行，不把一个词拆到两行；消息正文、Markdown、composer 和单行截断的行不用。
- 根 `lang`：仍按浏览器语言设（`frontend/src/index.tsx`）；消息正文的 CJK 字体已由消息容器的 lang 决定，标题、Home 和 Pages 卡片、composer 还没标，标完再把根 `lang` 固定为 en。
- 不要：字体选择迁移前改根 `lang`；中文句子里给英文术语单独标语言。
- 检查：VoiceOver 读一段中文回复用中文语音；ja / ko 浏览器语言下正文字体栈不变。

### VS 视觉层级、版式与数据呈现

**UX-VS-01** 前景只有正文、用户消息和等你回答的事；其余都是背景。[RUI][DVI]
- Michi：transcript 四层：① 等你回答的卡和错误；② 正文和用户消息；③ 工具行、推理、回执；④ chrome（caption、时间、token）。每层一种文字角色（TK-04），层内不再细分；焦点 pane 靠 veil 让其余后退（TR-21、MO-17），不加粗框、不改字重（ST-23）。
- 不要：顶栏或 caption 的图标比正文显眼；同一组件用三种灰表示同一层。
- 检查：眯眼测试（模糊截图）只剩 ① 和 ②。

**UX-VS-02** 先用空白和接近性分组，边框最后才用。[RUI][NDD]
- Michi：组内间距明显小于组间间距（工具组贴所属回复，label 贴输入框，follow-up 贴回复）；层次按 ST-26 的顺序（空间 → hairline → 填色）；流内卡片只用一种区分手段，不加阴影（TK-24）。
- 不要：卡套卡、框套框；相邻 pane 双线；看板列既有边框又有底色。
- 检查：每个回执离自己那条消息比离下一条近。

**UX-VS-03** 正文列不限宽。[OWNER 2026-11-20 m:dwv1；2026-11-20 m:dxv1]
- Michi：transcript 正文列不加 `max-width` 或 `ch`；单窗格和放大时默认 676px，Full width 是 Appearance 选项（owner 2026-11-24 定，§4）；多窗格时正文列不限宽；对话内卡片跟随正文宽度，按卡宽分 1–4 列（55fd1f3b8，早先的"最宽 560px"作废）；不两端对齐（[WCAG 1.4.8] AAA；[BPT] justified-text 页：网页上左对齐）；行高按 TK-13，任何调整先用中英文回复截图对比，不再加大（transcript 的值已高于 BPT-10 的上限，`frontend/src/index.css` 注释说是为整列长行和 CJK 放宽的）。
- 冲突：与 BPT-02、RUI p.99 的限行长相反（附录）。
- 不要：给正文列加 `max-width` 或 `ch`；把行高一路加大来"补偿"。
- 检查：diff 中正文列的 CSS 没有新增 `max-width` 或 `ch`。

**UX-VS-04** 数据就地、词大小：值本身当标签，去掉不承载信息的墨水。[TUF][VAD] [OWNER 2026-11-22 c:2g3]
- Michi：回执写"对象 · 度量"；Today 截止直接写 Fri、2h；看板卡写 `3 tasks`；Scheduled 行尾放最近几次运行的成败点阵；ContextRing 用弧长表示量，颜色只表阈值。
- 不要：`Status: running`、`Model:` 前缀；用 3D、渐变、背景网格、装饰插画充当"可视化"。
- 检查：行和卡片里没有"标签: 值"对（规格表除外）。

**UX-VS-05** 比较靠并排，同构、同尺度。[TUF][VAD]
- 已实现（owner 2026-11-26）：多模型对比在所有分支结束后默认并排（综合失败、停止、中断也一样），每列结构相同，不画条形。
- Michi：多模型对比每列结构相同，默认只显示结论和分歧点，耗时、token、改动文件、工具次数展开再看；条形共用一个从 0 开始的尺度；编辑重发前后的分支可以并排。
- 不要：用 tab 切换比较长回答；并排的 Spark 各按自己的最小最大值缩放。
- 检查：同一指标在各列的条长可直接比较。

**UX-VS-06** 图只服务拓扑任务；找东西用列表。[VAD][TUF]
- Michi：Map Graph 看分支、weave、digest 关系；按名字找 thread、按词找消息交给侧栏和 ⌘K；通读用 Map Doc；父子、weave、digest 来源三种连线可区分。
- 不要：把搜索结果或 Artifacts 画成图；边线上加不传信息的箭头和网格。
- 检查：Map 上每条边都对应一种数据关系。

**UX-VS-07** 同类元素完全一致；醒目只留给需要突出的那一个。[NDD][DVI] [OWNER 2026-11-14 TK-Q5]
- Michi：回执、caption、卡片、各 runtime 的工具行各一种结构，做成 primitive（ST-01、TR-01）；同屏突出只给需要你的那一个（UX-ST-07）；危险按钮按 ST-01 的 danger 行和 ST-35。
- 不要：每种新回执发明一种新布局；Claude 和 Kiro 的工具行排版不同。
- 检查：新组件的 PR 说明它复用哪个 primitive。

### MO 动效的目的

**UX-MO-01** 每个动效说得出目的：方位、因果、反馈或注意力；说不出就删。[DIA][UPD] [OWNER 2026-11-14 MO-Q4、MO-Q11]
- Michi：新分支从父行长出（方位）；TR-18 的块展开滚入视野（因果）；复制后原地 ✓（反馈）；后台到达一次性标记（注意力，TR-23）。时长和曲线取 MO-04、MO-05、TK-29；循环只动 opacity / transform（MO-13）；减弱动效两个触发一个状态，移动直接到位、出现和消失最多淡入淡出（MO-14、MO-15，Map 镜头按 TR-44）。
- 不要：confetti、庆祝动画；为"愉悦"加动画；高频面板分段编排入场。
- 检查：motion.md 的动效清单每项写得出目的；DESIGN.md 自查清单里的两次减弱动效切换结果一致。

### AT 注意力与打扰

**UX-AT-01** 打扰分四级，逐级只用于更急的事。[AF][CALM]

| 级别 | 现有信号 | 何时用 | Settings › Notifications |
|---|---|---|---|
| ① 外围 | 未读点、rail 点、attention chip、侧栏等待点 | 默认 | 不受档位影响 |
| ② 同窗口 | toast（多为可撤销的结果，TR-15）；角落卡（AskUserNotice、InterruptedTurnsNotice）；持续状况的横幅（WarmFailedBanner、WorkspaceSyncNotice，ST-17） | 用户在场 | 不受档位影响 |
| ③ 离开时 | 桌面通知 | 不在场时：需要处理的审批和 Ask、长任务完成、阻塞性失败 | All：全部；Only when something needs me：只发审批、提问、Today 里等你的事和你的任务失败；Off：不发 |
| ④ 阻断 | 模态 | 只用于不可逆确认（ST-35） | — |

- Today 是持久项的家，不算一级打扰；③ 的每一条都对应 Today 或线程里的一项。
- 理由：四级是 Michi 的划分。[CALM] 支持的是提醒强度与紧急程度匹配，以及弹窗只用于删除重要内容、紧急情况或用户明确订阅的内容。
- 冲突：③ 的长任务完成按 Case 要以用户订阅为前提，Notifications 的默认档却是 All（`shared/src/prefs.ts`），比 Case 宽（附录）。
- 不要：每个子 agent 完成都发桌面通知；用模态报告后台完成。
- 检查：新增的提醒在 PR 里写明级别和受哪一档控制。

**UX-AT-02** 只通知可行动、而用户此刻没在看的事。[HALL][IFT]
- Michi：窗口失焦或该 pane 不可见时才发桌面通知；只投递给最近活跃的一端（手机或桌面）；每条通知对应 Today 或线程里的一个持久项；经 `presentAttention`（`frontend/src/services/attention/policy.ts`）合并。
- 不要：用户正看着的 pane 还发通知；"Something needs you" 这类不说是什么的标题。
- 检查：通知标题带 thread 名和需要的动作。

**UX-AT-03** 在边界时刻打断，不在读写中途；后台的事不动前台。[SAF][HOR]
- Michi：非阻塞事件（记忆更新、check-in 结果、后台完成）排到用户发送后、turn 结束时或空闲时；阻塞事件立即进侧栏点和后台计数；用户在 composer 打字时 check-in 不出现；后台到达不抢焦点、不切树、不滚动（TR-23）；两个 pane 同时流式时，前台阅读位置不动。
- 理由：[HOR] 只支持前半句，非阻塞事件推迟到不那么分心的时候；"后台的事不动前台"按 TR-23，书本依据是 [CALM] CALM-02（Weiser & Brown：由人自己把东西从外围移到中心）。
- 不要：用户正在读长回答或打字时弹无关 toast；在正在流式的回答中插入别的 pane 的提示。
- 检查：打字时让一个后台 turn 完成，toast 推迟到发送之后；两个 pane 同时流式时，前台的 `scrollTop` 不变。

**UX-AT-04** 一次后台完成只亮一处主信号，其余只留外围痕迹。[UPD][CALM]
- Michi：未读点和 rail 是外围痕迹；Today 只收需要你的事；通知只在你离开时；Home 卡只在打开 Home 时看到。
- 不要：每个运行中的侧栏行都在 pulse；运行、完成、未读、等待全用高饱和色。
- 检查：一个不需要你的后台 turn 完成：在场时只有外围痕迹，离开时多一条通知，Today 不新增条目。

**UX-AT-05** Home 问候实时但安静：有新内容才原地替换。[IFT] [OWNER 2026-11-12 m:6pv1]
- Michi：问候是 Michi 最近写的 headline，过了新鲜窗口就用时段问候（`frontend/src/state/home/homeGreeting.ts`）；一帧原地替换（TR-41），不挪布局；问候里不放计数，在做、在等的计数在 Michi's work 条。
- 已定：问候跟着当前状态，Today 有条目变化或完成就退回时段问候，没有固定窗口（§4，`66283bb51`）。
- 不要：按 token 流式改写；每次刷新换一种说法；恢复 brief（2026-11-17 已删）。
- 检查：后台没有变化时 Home 的文字不变；Home 和 Today 的组件不再读任何 brief 数据（`backend/src/db/migrations/0097_companion_no_brief.sql` 之后已无来源）。

**UX-AT-06** 自动开始的并列更新可以停：跟随、冻结都在用户手里。[WCAG 2.2.2][PICK]
- Michi：向上滚即停止自动跟随，滚回底部恢复；移出窗格条的 pane 冻结（MO-25）；Scheduled 触发的 turn、agent 扇出的分支同样适用；Home 问候和 Michi's work 条按 UX-AT-05 只在变化时替换。
- 不要：只能靠 Stop（取消 agent）才能让旁边的更新停下。
- 检查：三类自动开始的更新都有停止跟随的办法。

**UX-AT-07** 等你的事一个队列、一个键。[NIE][DI]
- 已实现（owner 2026-11-26）：角落卡是一个队列：问题和工具审批按等待时长排并标出等了多久，头条是审批时直接给 Deny / Allow once；Today 的 Needs you 先放打断类，其余按等待时长；在角落回答后 Today 同帧收起。
- 差距：workflow 和多模型的审批、Agent Run 的提问还不在队列里。
- Michi：所有待审批和 Ask 按等待时长排进一个队列，Today 的 Needs you 组是它的视图；不配快捷键（§4）；从 Today 打开等得最久的一项时聚焦那张卡（焦点不落在 Allow，UX-AG-02）；在任一入口回答，其余入口同帧收起（UX-AG-04、UX-IA-09）。
- 不要：审批分散在 pane 槽位、workflow 卡、多模型卡、Background work、角落卡，各有各的次序。
- 检查：两个 pane 各等一个审批，按两次跳转键依次落到两张卡上；在角落卡里回答后，pane 槽位和 Today 同帧消失。

### A11Y 无障碍与包容

**UX-A11Y-01** 每个手势、悬停、拖拽都有可见或键盘的等价路径。[WCAG 2.5.7][APG]
- Michi：hover 才出现的动作另有一条路径（ST-04：右键或长按菜单、键盘焦点时显示），只有没有其他路径时才在静止态留一个意符；拖动重排配 Move 菜单项（ResizeHandle 已有点击和方向键）；分隔条补 Enter 折叠（APG Window Splitter）。
- 不要：只能拖、只能滑、只能悬停才能完成的操作。
- 检查：拔掉鼠标，把新功能走一遍。

**UX-A11Y-02** 无障碍名称：说功能、区别词在前、1–3 个词、包含可见文字。[APG][YIF]
- 已实现（owner 2026-11-26）：每条消息的 Copy、Retry、Edit、Branch 按钮名带消息开头（如 `Copy message: “起草周报”`）；Explore further 的数字与文字分开。
- Michi：`FollowUpRow` 续写按钮用问题文字本身作名称，"按 B 分支"放 `aria-describedby`；Branch 显示 Branched 时名称跟着变（[WCAG 2.5.3]）；每条消息上的 Branch 名称带区分信息。
- 不要：名称里塞操作说明和句号；Close button、Settings icon。
- 检查：VoiceOver 按钮列表里，一条长对话的每个按钮名都能区分。

**UX-A11Y-03** 状态靠内容区分：字形和颜色旁有词。[WCAG 1.4.1][PICK]
- Michi：■ ✕ ✓ 旁边（或其无障碍名称里）有 Stopped / Failed / Done；未读点、等待点在行的名称里补 unread、waiting for you；关键状态用可被翻译的隐藏文本，不只放 `aria-label`。
- 不要：只用红框表示出错；只用一个色点表示状态。
- 检查：灰度显示和读屏各走一遍状态。

**UX-A11Y-04** 播报只限当前上下文。[PICK][WCAG 4.1.3]
- Michi：只有焦点 pane 的活动行是活跃 live region；后台 pane 在完成或开始等你时，经一个 shell 级 live region 说一次；窗口隐藏时静音；转录容器不放 live region，聚焦 pane 的回复完成时说一次（ST-27）。
- 不要：三个 pane 同时流式时读屏轮流念 Thinking、Working；逐 chunk 播报。
- 检查：用 VoiceOver 或 NVDA 实测两个 pane 同时流式（尚未实测）。

**UX-A11Y-05** 焦点不丢、不被挡。[WCAG 2.4.11][PICK]
- Michi：按 ST-10 处理将要卸载的焦点（移到 Trash 后到下一行，Undo 后回到恢复的行，收卡后到 composer）；固定的 composer、手机底部 toast、非模态抽屉不完全盖住焦点控件（TR-43）。
- 不要：焦点掉到 `<body>`；Tab 经过的消息操作被 composer 挡住。
- 检查：用 Tab 穿过整条长对话，焦点始终可见。

**UX-A11Y-06** 决策所需的信息在决策点之前：标题 → 约束 → 字段 → 按钮。[WID][WCAG 3.3.2] [OWNER 2026-11-16 c:1ru]
- Michi：卡片、表单、权限横幅按这个 DOM 顺序；"Sends your pick" 在按钮之前并关联到主按钮；提交出错时焦点到第一个无效字段（ST-17）；字段默认可不填，确实必填的少数字段在标签里说出。
- 不要：把格式要求或后果只放在按钮下方或悬停提示里。
- 检查：读屏从卡片顶部读到按钮，按钮前已听到全部约束。

**UX-A11Y-07** 用不匹配清单自测，无障碍不做单独模式。[HOL]
- Michi：新卡片或 pane 合入前，用 VoiceOver、手机布局、中文对话各走一遍；IME 组字时 Enter 不发送（保留 `isComposing` 的测试）；问题记入 [POLISH_AUDIT.md](../../POLISH_AUDIT.md) 并标规则 ID。
- 不要：只在桌面 Chrome 用鼠标验收；把"我自己用着没问题"当标准。
- 检查：PR 描述列出走过的三种环境。

### PH 手机与触控

**UX-PH-01** 手机是补充入口：只做处理，不复制桌面密度；名词和状态与桌面相同。[AF][HOL] [OWNER 2026-11-23 m:gyv1]
- Michi：Today、审批、回答、阅读；同一套名词、Today 分组、workspace 排序；Companion 和 Today 一个视图，打开回到上次位置；例外：有新的待审条目时点 Michi 图标直接进 Today（`frontend/src/components/terminal/companion/CompanionTopbarButton.tsx`），图标上的数量让结果可预测。
- 不要：手机另起名词（Inbox 对 Today）或状态（pending 对 waiting）；把桌面级的密集控件塞进 Today。
- 检查：在桌面回答的 Ask，手机 Today 同时收起。

**UX-PH-02** 手势词汇全局固定，每个手势都有可见等价。[DOET][KRUG] [OWNER 2026-11-22 c:2g3]
- Michi：Today 方案保持：收件箱、整行点开、无主按钮、右滑 Done、短左滑露 Ask &lt;名字&gt; 和 Tomorrow、长左滑 snooze；条目 sheet 和长按菜单给同名同序的按钮；其他列表若加滑动，含义不得与此冲突。
- 不要：别的列表让左滑表示删除；用 "Swipe left to Ask" 这类说明代替意符。
- 检查：新增滑动时对照本条。

**UX-PH-03** 手机不依赖桌面才有的东西：没有 hover、没有快捷键。[KRUG][WID]
- Michi：HoverTip 里的说明在手机由长按或展开行承载；键帽浮层（UX-LR-03）不上手机；文案写 Select、Open，不写 Click；触控目标、按压和点击顺序按 ST-21、ST-02、ST-04。
- 不要：桌面的 "Click …" 字符串在手机复用；把 hover 才出现的控件原样搬到手机。
- 检查：界面字符串里没有 "Click "（教手势的拖拽手柄提示除外）。

**UX-PH-04** 底部是拇指区：toast 和关键动作在底部，但不挡输入。[WCAG 2.4.11] [OWNER 2026-11-23 8e6b444bf]
- 已定（owner 2026-11-26）：维持现状，不把 Trash 放进手机抽屉。
- Michi：手机 toast 在底部、composer 之上（TR-15）；sheet 和长按菜单走 BottomSheet、PhoneContextMenu（TR-10、TR-11）；手机没有 ⌘Z：toast 过期后两步内能到 Trash 恢复（入口见 UX-IA-01 的差距；toast 时长见 §4）。
- 不要：toast 盖住正在输入的 composer 或焦点行（TR-43）。
- 检查：手机上移到 Trash 后，单手能点到 Undo。

### SE 设置与个性化

**UX-SE-01** 默认优先：先找能用的默认值，不行才加设置。[AF][LAWS]
- Michi：复杂度由系统吸收（同步、会话恢复、`turn_active` 静默重试、记忆整理）；新线程继承上次的 runtime 和模型（权限模式不静默继承 YOLO）；每个新开关在 PR 里回答"为什么默认值不够"。
- 不要：把同步策略、会话池大小这类内部复杂度变成设置；为"以防万一"给每种行为加开关。
- 检查：设置项总数只在删掉一项时才能加一项。

**UX-SE-02** 设置行的说明只为三种情况保留：效果看不见、不可逆、影响别的 runtime。[KRUG][SWUX] [OWNER 2026-11-12 m:5av1]
- 已实现（owner 2026-11-26）：Notifications 不再提 morning brief；Appearance 删掉复述标签的三条说明。
- Michi：先处理 Appearance（24 条）和 Runtime & model（12 条）；删掉 Notifications 里过期的 "morning brief"。
- 不要：描述复述标签。
- 检查：Settings 里搜不到 morning brief。

**UX-SE-03** 一个设置只有一个家；别处用链接，不复制。[MESS][DI]
- 已实现（owner 2026-11-26）：Scheduled 页头的齿轮打开 Settings › Scheduled jobs。
- 差距：⌘K 还不能搜设置。
- Michi：Scheduled 的设置收拢到一处（现在分在 Scheduled、Settings › Scheduled jobs、Settings › Michi）；Pages settings 与 Settings › Michi 的 Pages 分区合一；在 ⌘K 输入设置名可直达该项。
- 不要：同名设置在两处各一份；同一个名字指抽屉又指设置行。
- 检查：每个设置在 ⌘K 里只有一个结果。

**UX-SE-04** 后台范围的家是 Settings › Michi。[MESS][HAX] [OWNER 2026-11-20 c:2e2；2026-11-08 m:iv2]
- Michi：Michi 开关（说明 "Check-ins, Pages upkeep and checks of your sources."）、Watching（各来源开关）、Pages 分区就是后台范围的全部入口（`frontend/src/components/terminal/companion/CompanionSettings.tsx`）；不新增页面；后台记忆整理不列（与 G17 的冲突见附录）。后台能力有变化时按 UX-LR-01 在已有入口里露出。
- 理由：[HAX] G17 支持在这里全局关掉 Michi 监看什么、做什么；一屏看全、唯一入口按 [MESS] 和 owner，不来自 G17。
- 不要：另起一页"后台活动"；用弹窗或更新日志通知能力变化（Michi 的取舍，G18 的正例用了弹窗）。
- 检查：在 Settings › Michi 一屏之内能关掉 check-in、Pages upkeep 和各来源的监看。

**UX-SE-05** Experimental 有入口也有出口。[EUX][DOET]
- 已定（owner 2026-11-26）：不做。
- Michi：每个实验开关在 [docs/features](../features/README.md) 有状态页，写清默认值、毕业条件或删除条件；Digest 这类核心概念不长期藏在 Experimental；文档写的入口路径与界面一致。
- 不要：每个想法都落成一个用户可见开关；文档指向已经搬走的设置位置。
- 检查：每个 Experimental 开关都能在 docs/features 索引里找到。

### LR 学习、空状态与可发现性

**UX-LR-01** 帮助放在使用处，不做导览。[KRUG][DI]
- Michi：空状态一句话加一个动作（ST-15）；新能力在第一次用得上时出现在已有入口里（命令名、菜单项），不加说明行；Michi 能回答"怎么做"，但不主动教学；Get started 卡完成后永久消失。
- 不要：多页 onboarding、"What's new" 大弹窗、覆盖全界面的教程卡、"新"徽章。
- 检查：首次运行到第一个回复之间没有说明页。

**UX-LR-02** 在日常入口教快捷键：菜单、HoverTip、⌘K 行尾显示同一个键。[AF][CG]
- 已定（owner 2026-11-26）：不做。
- Michi：⌘K 行显示命令自身的快捷键，与 ⌘1–9 位置键并列，或只在按住 ⌘ 时显示位置键；Undo 按钮的 HoverTip 带 ⌘Z，toast 正文不放键帽。
- 差距：直接用 HoverTip 的 26 处中 7 处有 `kbd`，另有 TopbarIconButton 的 6 处 `tooltipKbd`。
- 不要：快捷键只写在 Settings › Keyboard shortcuts；对已经在用快捷键的人继续提示。
- 检查：任一有快捷键的命令，三个入口显示同一个键。

**UX-LR-03** 按住修饰键显示键帽浮层，松开即消失（提案，现无）。[CG][RAS]
- 已定（owner 2026-11-26）：不做。
- Michi：桌面按住 ⌘ / Ctrl 超过一个命名常量（初值 500ms）才在可见按钮上叠加键帽；按其他键或松开立即消失；浮层显示时按字母直接执行；不挡流式正文；手机不提供。
- 不要：做成需要开关的"显示快捷键模式"。
- 检查：按 ⌘C、⌘K 等组合时不出现浮层；按住 ⌘ 不足阈值就松开，不出现浮层。

**UX-LR-04** 在相关时刻露出低频能力，露出的是命令名本身，不是推荐语。[CG][IFT]
- 已定（owner 2026-11-26）：不做。
- Michi：⌘K 空查询时，在 recents 外另列一组与当前上下文相关的命令（多分支的树里列 Merge、Digest），固定命令位置不动；节点菜单完整列出可用操作；24 小时内第 2 次把同一首条消息发到新 thread 时，在已有反馈位置露出一次多模型对比的命令名，此后不再出现。
- 不要：常驻横幅推荐功能；把低频能力只放在 Settings 或文档里。
- 检查：不读文档能发现 Merge、Digest 和多模型对比。

## 4. Owner 决定

已定的书本冲突和取舍理由在附录。2026-11-24 owner 逐项定了下表（Before / After 对照：`mocks/owner-decisions/`），实现在 dev `61f359e8d`…`c0f488507`。

| 待定项 | 决定 | 涉及 | 状态 |
|---|---|---|---|
| 编辑重发和 Retry 是否保留旧回答 | 维持原节点截断 | P1、UX-IN-05、UX-AG-07 | 已定 · 2026-11-24 |
| `ask_user` 卡是否也收成 Answered in chat | 是：提问等待时发消息，提问跳过、消息立刻进本轮（支持 steer 的 runtime），卡片写 Answered in chat | UX-AG-04 | 已定、已实现 · `5c18de352` |
| 权限卡是否适用"只显示 purpose" | 不适用：第一行写动作，detail 区写命令和目录 | UX-AG-02 | 已定、已实现 · `ef6e8a178` |
| YOLO 下离开本机或不可逆的动作是否仍要问 | 全部放行 | UX-AG-01 | 已定 · 2026-11-24 |
| Weave 的名称与输入范围 | 名称 Merge；只限同一 thread（侧栏选择条不再提供跨 thread 合并） | §2.3、§2.4、UX-CT-04 | 已定、已实现 · `61f359e8d` |
| 还缺的 chord | Weave（Merge）和"跳到等得最久"都不配 | UX-IN-06、UX-AT-07 | 已定 · 2026-11-24 |
| 长 turn 计时写法 | 保持逐秒 | UX-ST-04、UX-ST-08 | 已定 · 2026-11-24 |
| Home headline 的新鲜窗口 | 跟着当前状态：Today 有变化就退回时段问候，没有固定窗口 | UX-AT-05 | 已定、已实现 · `66283bb51` |
| 单窗格默认宽度 | 676px，Full width 作为 Appearance 选项（现状） | UX-VS-03 | 已定 · 2026-11-24 |
| 从 ⌘K、通知、侧栏打开对象 | 新开 pane（现状） | UX-IA-11 | 已定 · 2026-11-24 |
| 图标加文字与少字的边界 | 全部只留图标（加 HoverTip） | UX-CT-01、UX-PD-03 | 已定 · 2026-11-24 |
| Undo toast 的时长 | 维持现状（6 秒，过期后从 Trash 恢复） | UX-RV-01、UX-PH-04 | 已定 · 2026-11-24 |
| §2.4 "建议"列的改名 | 14 行全部接受；已实现 `f37e2ac6a`，例外见下两行 | §2.4 | 已定 · 2026-11-24 |
| 正文字体与 UI 字体的组合 | 正文跟随 UI 字体，去掉 Message font 设置 | tokens | 已定、已实现 · `1bdf0a7c2` |
| Today 的 "On your plate" 改不改成 Needs you | 保留 On your plate：它放你自己可推进、没人在等的事，不计入 Needs you 的数字；Needs you 只指有人在等你的那一组 | §2.4 | 已定 · 2026-11-24 |
| 任务数据库里存的状态 "Waiting on you" | 不动：它是存进用户数据库的选项标签，Pages 里的显示跟着它 | §2.4 | 已定 · 2026-11-24 |

## 5. 设计评审清单

1. 此刻轮到谁？用户在不在看？这是第几级提醒？（UX-AG-03、UX-AT-01、UX-AT-02）
2. 能撤销吗？不能撤销的有没有写着动作名的确认？（UX-RV-01）
3. 每个名词都在 §2.4 里、一词一义吗？（§2.4、UX-CT-04）
4. 先用了字形、计数、颜色吗？留下的每句字会改变决定吗？（UX-CT-01）
5. 拔掉鼠标、关掉颜色、开着读屏，还能完成吗？（UX-A11Y-01、UX-A11Y-03、UX-A11Y-04）
6. 手机、第二个窗口、远程 workspace 上有等价表现吗？（UX-PH-01、UX-IA-09、UX-IA-10）
7. 后台做的事留痕了吗？能停、能按次撤销吗？（UX-AG-09）
8. 新增了设置吗？能用默认值代替吗？它只有一个家吗？（UX-SE-01、UX-SE-03）
