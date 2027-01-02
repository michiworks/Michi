# Michi 产品 UX / 交互准则

定位：讲 Michi 的界面该做什么、为什么。实现层（token、时长、过渡、组件状态）以代码和它的测试为准（`frontend/src/motion/tokens.ts`、`frontend/src/index.css` 的 `--t-*`、`frontend/src/designScans.*.test.js` 和 CSS 测试），本文只引用 ID（TK/MO/TR/ST，出自 `4f9c3a4f8` 删除的设计文档，git 历史里可查），不复述数值。
优先级：owner 决定 > 代码与测试 > 本准则 > 书本建议。owner 的决定在 §4；书目、证据、书本与 Michi 的冲突见 [ux-guidelines-sources.md](ux-guidelines-sources.md)。
规则 ID 为 `UX-<域>-<两位数>`。标题行最多两个书目标签，至少有一个已核查书目标签或一个 `[OWNER 日期 ref]`；ref 是 Michi Memory（m: / c:）、DESIGN 的决定 ID 或记录决定的提交 / 文件。「Michi」行只写要求，没做到的写在「差距」行。

## 1. Michi 设计立场

- **P1 试探无损。** 可撤销的立即执行并给 Undo；改写过去（编辑重发、Retry）在原节点截断，owner 2026-11-24 定（§4）。→ UX-RV-01、UX-IN-05
- **P2 一个森林，一套词，一种交互。** 侧栏、Map、pane 标题讲同一个概念模型，名词以 §2.4 为准。→ UX-IA-02、UX-CT-04、UX-PD-02
- **P3 用户是审核者。** 回执、权限卡、Ask 卡是主界面，不是附属品。→ UX-AG-02、UX-AG-08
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
| 开新研究 | Home composer 或 ⌘N → 选 workspace（最近优先）→ 发送 | 一个动作一个名字（UX-CT-04）；各选单排序一致（UX-IA-06） |
| 分支探索 | composer ⌘↩ / follow-up 行 B / 选中文本 Branch / agent 扇出 / Map | 新分支在侧栏与 Map 同步出现（UX-IA-02） |
| 对比多模型 | `/compare` → 直接开跑 → 并排 → 原对话里综合 | 要批准时才出计划卡（UX-AG-05）；并排同尺度（UX-VS-05） |
| 合并结论 | Merge / 存 Artifact / Page | 按 §2.5 选路；结论回链来源（UX-AG-08） |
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
weave：同一 workspace 内选 ≥2 个 chat，生成一个新 thread，其根 chat 用 merge 连线指回各来源
artifact：可复用上下文，用 @ 引用        page：块文档、数据库、看板，可由 Pages upkeep 在后台维护
```

- 已定：Merge 只合同一 thread 的 chat，侧栏选择条不再提供跨 thread 合并（§4，`61f359e8d`）。

### 2.4 术语表

命名规则：一个概念一个词，一个词一个概念 [JOH][MESS]。界面用 sentence case，按钮动词开头。Michi 的实现词（node、project、spaces、contexts、session binding、turn_active、hydration）不进界面，开发者通用词（git、diff、MCP、token、runtime 名）照用 [NIE]。自造词首次出现处用常用词锚定（HoverTip），⌘K 配别名 [SWUX][SUI]。"建议"列 owner 已在 2026-11-24 全部接受（§4，`f37e2ac6a`）。检查：界面字符串里没有 node / nodes。

| 概念 | 一行定义 | 界面用词（建议） | 不说 | 现状不一致 |
|---|---|---|---|---|
| Workspace | 森林的根，指向一个项目文件夹 | Workspace | project, Projects | 侧栏分区叫 "Projects" |
| Thread | 一棵对话树：根 chat 及其分支 | Thread；新建 New thread | conversation, tree | New chat / New thread / New conversation / Start a task |
| Chat | 树里的一个节点 | chat（计数：3 chats） | node | "Merge selected nodes…"、"Archived nodes" |
| Branch | 从某条消息分出的 chat | Branch / Branched | fork | 多模型 Fork/Fresh 与原生 fork 同词 → With context / Fresh |
| Merge | 把同一 thread 的多个 chat 合成一个新 thread | Merge（§4）；HoverTip 按 §2.5 | Weave | 已统一，跨 thread 不再合并（`61f359e8d`） |
| Artifact | 可复用上下文，用 @ 引用 | Artifact；Pages 里的 Sources 是"这一页引用的 artifact 列表"，是视图名，不是另一种对象 | context, material | 两个名字，边界未写明 |
| Page | 块文档、数据库或看板 | Page / Pages | space, Spaces | 注释和类型残留 spaces |
| Home | 问候 + composer 的入口页 | Home | — | 一词三义：Pages Home → Pages；workspace home → Overview |
| Michi（Companion） | 常驻后台 agent，显示为它的名字；⌘J 面板 | 名字（默认 Michi） | your agent, Meta agent, Pages Assistant, Companion | 至少 6 个名字 |
| Michi's work | Home 上 Michi 在做 / 在等 / 今天做完的一条（2026-12-23 起桌面和手机的首页都没有这一条了） | Michi's work（只指 Home 条） | — | 权限文档里还指"Michi 发起的 turn"（`backend/src/docs/permissions.md`）→ 那一义在界面写 Started by Michi |
| Check-in | Michi 定期复查并整理 Today 的一次运行 | check-in | — | — |
| Pages upkeep | Michi 在对话安静后维护 Pages 的后台运行 | Pages upkeep（Settings › Michi 的分区标题是 Pages） | Pages 维护 | — |
| Today | 等你处理的收件箱 | Today；状态词 Needs you | Waiting on you, On your plate | 同一概念四种说法 |
| Ask | 权限模式之一 | Ask（只作权限模式） | — | 五义：Ask User 卡 → Question；Today 左滑、Pages 块 → Ask &lt;名字&gt; |
| Trust | 权限模式之一 | Trust；单次授权 Always allow this tool | Trust this tool | 模式与单次授权同名 |
| Archive | 从侧栏隐藏，只读保留 | Archive / Restore | — | Pages 块的 Archive 实为删除 → Remove |
| Trash | 可撤销删除的去处 | 动作按 ST-35 "Delete thread"；位置 Trash（大写 T） | Bin, trash | Delete thread / Move to Trash / Move to trash 并存；⌘K "Open trash" → Trash |
| Agent | Michi 派出去做一件事的 agent（内部叫 Agent Run） | agent（计数：4 agents） | Agent Run, delegation, worker | 2026-12 的界面里还写 Agent Runs、Delegation（2027-01-02 改掉） |
| Workflow | 存下来、能按名字再跑的步骤 | Workflow；运行写 `/名字` | script, recipe, preset | — |
| Background work | 运行中工作的抽屉 | Background work | — | Settings › Michi › Model 有同名设置行 → 改名 |
| Memory | 自动记住的偏好和事实，可查可删 | Memory | dreaming, consolidation（后台记忆整理的内部名） | "Learn from conversations"、Guesses、Crew Memory 关系不清 |
| Follow-ups | 回复后的建议追问 | Explore further（标签与 aria-label 同） | Suggested follow-ups | 两个名字 |
| Turn | agent 的一次完整回应 | turn（只在 Resume、Retry 等处） | session, turn_active | — |

### 2.5 收敛的三条路

三个入口的 HoverTip 写"产出"列那一句。

| 路 | 产出 | 用在 |
|---|---|---|
| Merge | 一个新 thread，可以继续对话 | 几条线的结论要接着往下聊 |
| Artifact | 一份可复用上下文 | 以后用 @ 引用 |
| Page | 长期维护的文档、数据库或看板 | 要持续更新、给自己或 Michi 反复读 |

## 3. 分领域准则

### IA 信息架构与导航

**UX-IA-01** 每个对象只有一个"家"，其余入口都是指向它的链接。[DI][MESS]
- 已定（owner 2026-11-26）：暂不加侧栏入口，Trash、Archived 从 Settings 进入即可。
- Michi：thread 的家是侧栏 workspace 树；Map、⌘K、Today、Home 卡片只跳过去。Home 是入口页：问候、composer、Start here 卡，再加「N need you」一行、Since you left、Still going（2026-12-23，桌面和手机一样），全部是链接。
- 差距：Trash、Archived 在 ⌘K 已有（Trash、Archived），缺侧栏入口。
- 不要：在 Home、Pages、Companion 各放一份可编辑的同一对象；新 surface 自带一套名词。
- 检查：新 surface 的 PR 填三栏：家（唯一可编辑处）/ 链接入口 / ⌘K 分组名。

**UX-IA-02** 森林按森林呈现：多个根并列，同一关系在三处同形。[DOET][MESS]
- Michi：侧栏、Map、pane 标题用同一套图形表示父子、weave，色相按 TK-05；树归属用 `activeTreeRootNodeId(project)`，不用 `chatIds[0]`（AGENTS.md）。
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
- Michi：⌘K 消息结果按对话分组、带 workspace › thread 路径，每个对话一行、写一句命中的话（owner 2026-12-23）；打了字以后最后一行「Start “…”」一直在；无结果时保留 "Use it anyway" 兜底（Start、Ask Michi）；空、无匹配、失败、未加载按 ST-15 分屏。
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
- Michi：命令名与按钮文案一致；自造词配别名（compare → 多模型对比）；结果保持声明顺序，历史只在同一匹配类内排序。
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
- 已定（owner 2026-12-06）：多个 pane 时打开 ⌘J 面板（Chat 或 Today）不压扁 pane：pane 保持原宽，条横向滚到焦点 pane 完整可见；只有一个 pane 时照旧变窄（MO-21）。
- 已定（owner 2026-12-07）：⌘K 选 workspace 后，侧栏把该 workspace 的标题滚到列表顶部，下面是它的对话；列表顺序不变（UX-IA-06）。靠近列表末尾的 workspace 滚到列表尽头为止（`e2e/specs/palette-workspace-reveal.spec.ts`）。
- 已定（owner 2026-12-11）：Recent 没有 workspace 标题，⌘K 选 workspace 后列表停在原来的滚动位置，不滚到那个 workspace 上次开着的对话。Home 和其他页面上焦点变化都不滚侧栏，只有聊天视图里的焦点才滚（`useSidebarTreeController.ts` 的 reveal，`e2e/specs/palette-workspace-reveal.spec.ts`）。
- 已定（owner 2026-12-10）：侧栏点 workspace 标题（或按 Enter / Space）只展开、收起，不切换 workspace，主区不换页；打开它的对话、⌘K 或行上的 + 才切换（`e2e/specs/sidebar-navigation.spec.ts`）。
- 已定（owner 2026-12-26）：1 个 pane 变成 2 个（开分支、退出放大、拖分隔线）时对话里正在看的内容不动：选中了文字就保住选中的那行，没有选中就保住最上面那行，下面的被挤出去，读到末尾时也一样。只有正在输出并且跟着底部走的回答仍停在底部（`frontend/src/components/terminal/readingPosition.ts`，`e2e/specs/pane-reading-position.spec.ts`）。
- 不要：同一入口这次替换、下次新开。
- 检查：连点同一个 artifact 两次，pane 数不变。

### ST 系统状态与反馈

**UX-ST-01** 只显示与用户下一步相关的状态；正常零 UI，失败立即可见。[NIE][CALM] [OWNER 2026-11-20 m:e1v1；2026-11-12 m:5dv1]
- 已定（owner 2026-11-26）：Authentication 失效不在顶栏加图标，留在 Today 的健康区。
- 已定（owner 2026-12-09）：Michi 面板头部照常 Watching 时不出字，只留名字和点；工作中桌面保留文字（ST-02），手机只留脉动点（2026-12-23 起点换成会动的标志，字的规矩不变，见「Michi 面板顶上」）；来源连续三次检查失败时写 `Can’t check mail ›`（用 Today 的词，多个写 `Can’t check 2 sources`），点开 Today 的健康区；托盘照常写 `Watching · checked 2m ago`（`shared/src/companionStatus.ts`）。
- 已定（owner 2026-12-09）：Pages upkeep 只停了部分 workspace、别的照常更新时，只在 Pages 的 Details 里那个 workspace 的行显示：✕、`Stopped: <原因>`，按原因给 Retry · Change runtime，Open 保留；不出红框，Settings 和侧栏不亮红点。owner 知道这与「失败立即可见」冲突：Details 收起时看不到。全部停了照旧出红框（`frontend/src/state/metaAgent/metaAgentStatus.ts`）。
- 已定（owner 2026-12-10）：面板开着时 ⌘J 一律关闭，焦点在页面上也一样，不再先把焦点移进输入框；⇧⌘J 在 Today 上一律关闭，在 Chat 上切到 Today（`frontend/src/state/companion/companionPanel.ts` 的 `toggleCompanionPanel`）。
- 已定（owner 2026-12-20）：打开 Michi 面板的 Chat 不自动聚焦输入框（手机不弹键盘）：Michi 按钮、⌘J、切 tab、链接、通知、直接发送都不聚焦；⌘J 和 ⇧⌘J 把焦点放在面板的 tab 上。只有留了东西要写的打开才聚焦输入框（草稿、chip、Targeting，或 ⌘K 的 Ask、New conversation、行上的 Ask）。每个请求只用一回，切回 Chat 或重新打开不再聚焦（`companionPanel.ts` 的 `openCompanionPanel`、`toggleCompanionPanel`、`takeCompanionComposerFocus`、`takeCompanionPanelFocus`）。
- 已定（owner 2026-12-20）：Michi 面板的 Chat 照 Bot 的对话：气泡（`frontend/src/components/terminal/chatBubbles.css`，扩大了 2026-12-18「气泡只在 Bot 模式」的范围）、时间隔一段在消息组之间显示一次、输入框没有模型和权限 chip，模型在 Settings › Michi › Model › Conversations 打开的 Runtime & model 里改（`paneCapabilities.ts` 的 `COMPANION_PANE_CAPABILITIES`）。普通 pane 不变。
- 已定（owner 2026-12-11）：Today 的 ✦ Start 在对话建好后就关闭弹窗，不等会话打开和第一轮开始，那一行转圈；会话没打开时对话移除，那一行写 `Couldn’t start: <原因>`、点不开，✦ 重新可用，不弹 toast（`backend/src/services/companion/itemWork.ts`）。
- Michi：同步正常不显示，持续失败出 `WorkspaceSyncNotice`（ST-17）；本机 Auth 失效不在顶栏加图标，留在 Today 的健康区（见上一条已定）；成功的工具调用只留目的行。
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
- Michi：打开时停在首条未读，未读分隔线可见；仍在等你的审批、Ask 留在原位可见。Today 已去掉 brief 和 "Since you left"，pane 里也不加；首页有 Since you left（2026-12-23，桌面和手机一样），列没读的对话。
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
- 已定（owner 2026-12-21）：Today 开的 CR Review、Self-review 对话开在委派策略里 `review` 规则指定的模型上，没有这条规则时用全局设置。`propose_delegation_policy` 一次只改一条规则，默认存在当前生效的那一层，卡片列出会被遮住的规则。
- Michi：权限卡第一行写会发生什么（`Run npm install`、`Write 3 files in src/`），高代价操作显示命令和路径（detail 区）；"只显示 purpose"只用于工具调用行，权限卡先写动作、再写命令和目录（§4，`ef6e8a178`）；默认焦点不在 Allow；选 Always allow this tool / Never allow 后，toast 只写结果和 Undo。审批入口（pane 槽位、workflow 卡、多模型卡、Background work、角落卡）用同一套按钮文案和顺序，桌面和手机一样（Allow once、Deny、小字的持久选项；手机只是排法不同，见 2026-12-23「等你的」一表；顺序和轻重只在 `permissionCopy.ts` 定一次），个别入口只给子集（Michi 发起的 turn 只有 Deny 和 Allow once，`backend/src/docs/permissions.md`）。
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
- 已定（owner 2026-12-21）：agent 生成的 workflow（临时脚本、内置模板、个人模板）直接开跑，不出计划卡；取代 2026-11-15「计划卡 → 跑完再存」和 2026-11-24「没保存的脚本、内置模板出卡」里出卡的部分。仍出计划卡：不是用户自己发的回合（后台、别的对话、读过外部内容）、没信任的 repo 模板、Ask 模式、有模型用不了、配方这次要得比存的多、Settings › Experimental 的「Workflows need approval」打开（2027-01-02 起在 Settings › Agents，叫「Ask before multi-step work」）。不补默认 tokens 上限。保存要批准：`save_workflow` 出批准卡，可以只存不跑；内置模板跑完的 run 也给 Save。
- Michi：计划随执行打勾，完成后折成一行 `5/5`；每一步可点开只看它的工具行；非 Kiro runtime 的 todo/plan 也派生 Step N/M；批量改文件先复述再执行；多模型扇出只在上一条列出的情况下用计划卡复述。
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
- Michi：回执行尾用"未验证"字形标出缺口，悬停或聚焦时显示原因（`Tests not run`、`Read 3/12 files`）。信号只从工具调用派生：最后一次文件编辑之后没有匹配测试命令的工具调用，就是 `Tests not run`；读取比例取 read 调用涉及的文件数与回答引用的文件数之比；不采信 agent 的自然语言声明（这是 Michi 的判断，LS 没有讨论自动化的自我报告）。分支标签显示实际作答的 runtime 和模型，回退时写明。
- 不要：同一个 ✓ 同时表示"agent 说完成"和"检查已通过"；靠流畅的语气和精致的排版提高可信度。
- 检查：未跑测试的改动回执与跑过的看起来不同；agent 在回答里说"测试已通过"而没有测试调用时，仍显示未验证字形。

**UX-AG-09** 后台 agent 能停、留痕、按次撤销。[AF][DTUI] [OWNER 2026-11-13 c:1e5；2026-11-08 m:iv2]
- 已定（owner 2026-11-26）：Home 不列后台改动（实现后撤回）。
- 已定（owner 2026-11-29）：Page history 只留人类编辑。Pages upkeep 的改动只留元数据，不进 Page history，不能撤销，取代 11-26 的「Page history 里撤销 tidy pass」；对话里 agent 的改动和你自己的编辑 7 天内可撤销，之后只留元数据。依据：8,549 条 agent 改动从未被撤销过。
- 差距：Activity 仍只列 check-in；"未覆盖"标记未做。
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
- 已定（owner 2026-12-11）：Agent Run 的权限分四档，由低到高：只读 < Git worktree < Workspace folder（原地改，含 ignored 文件）< Full access（工作目录、home 和临时目录；owner 2026-12-11 实测后改定，四个 runtime 一致，文案 "Edits your home folder and temp files."）。Workspace folder 和 Full access 的 shell 命令点名的路径超出这一档的范围（folder：工作目录和临时目录；full：再加 home）就先问。路由的档位是上限；不指定时用这里最低能写的一档：有 Git 用 worktree，没有 Git 原地改。没有 Git 时，worktree 路由的 Run 只读。限定文件夹只收窄 worktree 和 folder 两档，本身不是一档。旧的 write、scoped_write 读作 folder。Full access 只放宽写文件的位置：发送、推送、发布和删除仍要审批，~/.ssh、~/.aws 仍拦截，~/.michi 只读。它的标记用中性色，不用 YOLO 的危险色。Settings 用阶梯（C）。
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
- Michi：Branch 是 composer 的 ⌘↩（follow-up 行上的 B 只作用于聚焦行）；切 pane ⌃Tab；"用某模型分支"默认上次所选，回车即可；一个命令只有一个快捷键。不可逆命令不配快捷键（AF-08）；可撤销的（移到 Trash、⌘W 关闭 pane）可以配带修饰键的 chord。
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

**UX-PD-02** 折叠块一种开合：整行可点、一个 › 转 90°。[NIE][PICK] [OWNER 2026-11-16 m:8tv1；2026-11-14 TR-Q6；2026-11-30 m:r7v1]
- Michi：Tools、Explore further、推理、Today 分组都整行可点（侧栏和 Today 的行按 ST-20、ST-36 的行契约）。TR-18 列出的块（工具组、payload、推理、回执、长消息）展开时动高度、滚入视野，在对话底部收起时 180ms 滑回底部、不留空白，读到中间收起不动（MO-12）；其余折叠（Explore further、Today 分组、侧栏）按 TR-19 一帧出现、只转 ›、不滚动。transcript 内的节标题用 `<h3><button aria-expanded>`（照 Explore further）。
- 不要：有的只能点 caret、有的整行可点；新代码换 ▸ / ▾ 字形（TR-19）。
- 检查：每个折叠块对得上 TR-18 或 TR-19，Enter 和 Space 都能切换。
- 已定（owner 2026-12-03）：回答卡片后的「↳ Answered …」和来源行（多模型结果、Scheduled prompt、自动续跑、From Today / 父对话、Michi started this turn）不用 Show/Hide 文字，整行可点、行尾一个 › 转 90°（`frontend/src/components/terminal/FoldLine.tsx`）；行里的链接只管跳转。回执、已发送的引用和评论、「N files changed」、Workflows 折叠也都整行可点、› 转 90°（mock `row-disclosure`）。

**UX-PD-03** 高频界面按专家密度，低频功能按中级用户的清晰度。[AF][TUF]
- Michi：侧栏、Map、Today 保持紧凑，行内嵌微数据（状态 glyph、未读）；Scheduled、Merge、Pages 数据库、Settings 用完整标签和就近提示。
- 已定（owner 2026-12-01）：侧栏收起的对话行不显示子分支数，只留 ›；读屏标签仍报分支数。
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
| 大小写 | sentence case，aria-label 首字母大写；桌面的小标题也是 sentence case（owner 2026-12-22），全大写只留给文件类型标签这类数据和缩写；手机布局的小标题也一样（owner 2026-12-23，见第 9 步「手机」一表） |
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
- 已实现（owner 2026-12-07）：失败 turn 的那一行（`frontend/src/components/terminal/MessageBlock.tsx` `ErrorTail`）写成"什么失败 · 影响哪里"加一个中性按钮（Resume、Retry、Check original turn 或 Open plan）；其它恢复方式收进旁边的 ▾，说明和原文收进 Details；回复的操作行和发送键不重复这个动作。
- 差距：其余原位失败（WarmFailedBanner、MCP 失败行等）仍直接显示原文。
- Michi：只管原位失败（目标不在屏幕上按 ST-17 的 toast）。每段几个词，如 `Rate limited · this turn · Switch model`；放在出错处（ST-17）；Michi 自己的故障直说并给 Retry 或 Open logs；`WorkspaceSyncNotice` 的 "The server said: …" 降到展开层。H9 只给"问题 + 解决办法"，"影响哪里"一段是 Michi 补充。
- 不要：Something went wrong、Oops；把错误码或 JSON-RPC 字段当主文案。
- 检查：ApiKeyGate、Scheduled 的回退文案不再是 Something went wrong。

**UX-CT-04** 自造词在第一次出现处用常用词锚定。[MESS][SWUX]
- 已定（owner 2026-11-26）：不做。
- Michi：Merge、check-in 的 HoverTip 用一句常用词解释（§2.5）；"开新研究"只叫一个名字（现有四种）。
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
- Michi：组内间距明显小于组间间距（工具组贴所属回复，label 贴输入框，follow-up 贴回复）；层次先用空间，再用填色，不画线和框（owner 2026-12-31；表格线和 pane 之间的线除外）；流内卡片只用一种区分手段，不加阴影（TK-24）。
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
- 已定（owner 2026-12-10）：`/compare` 的回答分支沿用发起对话的权限模式，可写文件、运行命令和发布。各分支在独立 Git 工作树里并行；无法创建工作树时，在共享工作目录内加锁串行。综合角色 `synth` 保持只读。
- 已实现（owner 2026-11-26）：多模型对比在所有分支结束后默认并排（综合失败、停止、中断也一样），每列结构相同，不画条形。
- Michi：多模型对比每列结构相同，默认只显示结论和分歧点，耗时、token、改动文件、工具次数展开再看；条形共用一个从 0 开始的尺度；编辑重发前后的分支可以并排。
- 不要：用 tab 切换比较长回答；并排的 Spark 各按自己的最小最大值缩放。
- 检查：同一指标在各列的条长可直接比较。

**UX-VS-06** 图只服务拓扑任务；找东西用列表。[VAD][TUF]
- Michi：Map Graph 看分支、weave 关系；按名字找 thread、按词找消息交给侧栏和 ⌘K；通读用 Map Doc；父子、weave 两种连线可区分。
- 不要：把搜索结果或 Artifacts 画成图；边线上加不传信息的箭头和网格。
- 检查：Map 上每条边都对应一种数据关系。

**UX-VS-07** 同类元素完全一致；醒目只留给需要突出的那一个。[NDD][DVI] [OWNER 2026-11-14 TK-Q5]
- 已定（owner 2026-12-20）：对话气泡（Bot 模式、Michi 面板的 Chat）在桌面和手机都圆 12px：三个 4px，即紧凑气泡 8px 的内边距加里面代码块的 4px。它是唯一比 4px 圆的一族，只对气泡推翻 `eff30fc26`；卡片、composer、普通 pane 仍是 4px。同一段 run 里前一条以气泡结尾、后一条以气泡开头时连成一组：相隔 4px，相接的两个角 4px；中间隔着 Work、工具行、卡片或 joint 就不连。用户自己的消息不成组（`frontend/src/components/terminal/chatBubbles.css`）。
- 已定（owner 2027-01-01，`mocks/bubble-lift/` 的 B）：这些气泡的颜色比原来深一档，六个配色一条规则：回答混 8% 的文字色（原来 4%，Black 上对 pane 只有 1.08:1），用户的混 24% 的强调色（原来 18%，Gruvbox 的两种气泡会分不开）。Bone 的回答用卡片的米色 `--term-alt`，不用灰。气泡里的链接在这两种底上仍 ≥ 4.5:1（`--term-chat-accent-text`），普通 pane 的链接不变（`tokens.ts` `chatBubblesFor`）。普通 pane 的用户气泡、卡片和输入框不变。
- Michi：回执、caption、卡片、各 runtime 的工具行各一种结构，做成 primitive（ST-01、TR-01）；同屏突出只给需要你的那一个（UX-ST-07）；危险按钮按 ST-01 的 danger 行和 ST-35。
- 不要：每种新回执发明一种新布局；Claude 和 Kiro 的工具行排版不同。
- 检查：新组件的 PR 说明它复用哪个 primitive。

### MO 动效的目的

**UX-MO-01** 每个动效说得出目的：方位、因果、反馈或注意力；说不出就删。[DIA][UPD] [OWNER 2026-11-14 MO-Q4、MO-Q11]
- Michi：新分支从父行长出（方位）；TR-18 的块展开滚入视野（因果）；复制后原地 ✓（反馈）；后台到达一次性标记（注意力，TR-23）。时长和曲线取 MO-04、MO-05、TK-29；循环只动 opacity / transform（MO-13）；减弱动效两个触发一个状态，移动、出现和消失都一帧到位（§4 2026-12-13，Map 镜头按 TR-44）。
- 不要：confetti、庆祝动画；为"愉悦"加动画；高频面板分段编排入场。
- 检查：motion.md 的动效清单每项写得出目的；DESIGN.md 自查清单里的两次减弱动效切换结果一致。

### AT 注意力与打扰

**UX-AT-01** 打扰分四级，逐级只用于更急的事。[AF][CALM]

| 级别 | 现有信号 | 何时用 | Settings › Notifications |
|---|---|---|---|
| ① 外围 | 未读点、rail 点、attention chip、侧栏等待点 | 默认 | 不受档位影响 |
| ② 同窗口 | toast（多为可撤销的结果，TR-15）；角落卡（AskUserNotice、InterruptedTurnsNotice、FailedTurnsNotice）；持续状况的横幅（WarmFailedBanner、WorkspaceSyncNotice，ST-17） | 用户在场 | 不受档位影响 |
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
- 已定（owner 2026-12-26）：两个以上没看过的对话失败时，角落卡 Failed 列出它们，Retry all 原地全部重试，不打开对话（`frontend/src/components/terminal/FailedTurnsNotice.tsx`）；只有一个时仍只靠侧栏的 Failed。手机先收成小标签。Dismiss 等于看过。级别 ②，不受 Notifications 档位影响。

**UX-AT-05** Home 问候实时但安静：有新内容才原地替换。[IFT] [OWNER 2026-11-12 m:6pv1]
- Michi：问候是 Michi 最近写的 headline，过了新鲜窗口就用时段问候（`frontend/src/state/home/homeGreeting.ts`）；一帧原地替换（TR-41），不挪布局；问候里不放计数，等你的数在问候下面「N need you」那一行（Michi's work 条 2026-12-23 去掉了）。
- 已定：问候跟着当前状态，Today 有条目变化或完成就退回时段问候，没有固定窗口（§4，`66283bb51`）。
- 不要：按 token 流式改写；每次刷新换一种说法；恢复 brief（2026-11-17 已删）。
- 检查：后台没有变化时 Home 的文字不变；Home 和 Today 的组件不再读任何 brief 数据（`backend/src/db/migrations/0097_companion_no_brief.sql` 之后已无来源）。

**UX-AT-06** 自动开始的并列更新可以停：跟随、冻结都在用户手里。[WCAG 2.2.2][PICK]
- Michi：向上滚即停止自动跟随，滚回底部恢复；移出窗格条的 pane 冻结（MO-25）；Scheduled 触发的 turn、agent 扇出的分支同样适用；Home 问候按 UX-AT-05 只在变化时替换（Michi's work 条 2026-12-23 去掉了）。
- 不要：只能靠 Stop（取消 agent）才能让旁边的更新停下。
- 检查：三类自动开始的更新都有停止跟随的办法。

**UX-AT-07** 等你的事一个队列、一个键。[NIE][DI]
- 已实现（owner 2026-11-26）：角落卡是一个队列：问题和工具审批按等待时长排并标出等了多久，头条是审批时直接给 Allow once / Deny（owner 2026-12-23，桌面和手机同一个顺序）；Today 的 Needs you 先放打断类，其余按等待时长；在角落回答后 Today 同帧收起。
- 差距：workflow 和多模型的审批、Agent Run 的提问还不在队列里。
- Michi：所有待审批和 Ask 按等待时长排进一个队列，Today 的 Needs you 组是它的视图；不配快捷键（§4）；从 Today 打开等得最久的一项时聚焦那张卡（焦点不落在 Allow，UX-AG-02）；在任一入口回答，其余入口同帧收起（UX-AG-04、UX-IA-09）。
- 不要：审批分散在 pane 槽位、workflow 卡、多模型卡、Background work、角落卡，各有各的次序。
- 检查：两个可见 pane 各等一个审批时，未聚焦但可见的 pane 不重复显示角落卡；pane 隐藏或滚出屏幕后显示角落卡；在角落卡里回答后，pane 槽位和 Today 同帧消失。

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
- 现状：⌘K 的 Settings 组用 Settings 自己的搜索找设置，选中即打开 Settings 并定位到该项；Keyboard shortcuts 页不进此组，快捷键已是命令（`frontend/src/components/terminal/CommandPalette.settings.test.tsx`）。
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
- 已定（owner 2026-12-24）：删掉 Digest（Pages 代替；原话「按勾选的删下一批」，勾了 Digest）。
- Michi：每个实验开关在 [docs/features](../features/README.md) 有状态页，写清默认值、毕业条件或删除条件；核心概念不长期藏在 Experimental；文档写的入口路径与界面一致。
- 不要：每个想法都落成一个用户可见开关；文档指向已经搬走的设置位置。
- 检查：每个 Experimental 开关都能在 docs/features 索引里找到。

**UX-SE-06** ACP Registry 的 agent 由用户自己装成 runtime `acp-<id>`，装、更新、删都只在用户请求时发生。
- 已定（owner 2026-12-10）：目录取自 `https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json`。只有两种可装：本平台带 sha256 的二进制，或钉死在目录版本上的 npx；其余列出但不可装，原因写 `uvx_unsupported`、`no_sha256`、`no_build_for_platform`。kiro、antigravity、claude-acp、codex-acp、pi-acp 不列（目录里 Antigravity 的 id 是 `antigravity-acp`，一并不列）。
- 已定（owner 2026-12-10）：首次安装要确认，确认里写明它会把代码发给自己的模型提供方；更新时下载主机或分发方式变了，再确认一次。
- 已定（owner 2026-12-10）：打开 Registry 时检查更新，一天最多一次，只标 updateAvailable，不自动装。更新不打断正在跑的回合，下一回合用新版本。
- 已定（owner 2026-12-10）：能力取自 ACP initialize 的回答，不做 probe（`agent-skills/runtime-probe/SKILL.md` 的例外）；装在跑这个对话的 Backend 所在的机器上，远程 workspace 就装在远程机器上。
- 已定（owner 2026-12-10）：删掉 agent 后，它的旧对话照样能读；继续这个对话时给出明确的错误（`runtime_not_installed`），不崩。
- 已定（owner 2026-12-10）：入口在 Settings › Runtime & model 的 Runtimes 组，最后一行进 Registry 页（mock `mocks/acp-registry-settings`）；有新版本只在 Runtimes 那一行提示，不点亮 Settings 入口或侧栏。
- 现状：phase 1 只有后端（`backend/src/routes/acpRegistry.ts`、`runtime/src/adapters/acpRegistry/`），Settings 的界面在 phase 2。

### LR 学习、空状态与可发现性

**UX-LR-01** 帮助放在使用处，不做导览。[KRUG][DI]
- Michi：空状态一句话加一个动作（ST-15）；新能力在第一次用得上时出现在已有入口里（命令名、菜单项），不加说明行；Michi 能回答"怎么做"，但不主动教学；Get started 卡完成后永久消失。
- 不要：多页 onboarding、"What's new" 大弹窗、覆盖全界面的教程卡、"新"徽章。
- 检查：首次运行到第一个回复之间没有说明页。

**UX-LR-02** 在日常入口教快捷键：菜单、HoverTip、⌘K 行尾显示同一个键。[AF][CG]
- 已定（owner 2026-11-26）：不做。
- Michi：⌘K 行显示命令自身的快捷键，与 ⌘1–9 位置键并列，或只在按住 ⌘ 时显示位置键（owner 2026-12-23 起用后一种）；Undo 按钮的 HoverTip 带 ⌘Z，toast 正文不放键帽。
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
- Michi：⌘K 空查询时，在 recents 外另列一组与当前上下文相关的命令（多分支的树里列 Merge），固定命令位置不动；节点菜单完整列出可用操作；24 小时内第 2 次把同一首条消息发到新 thread 时，在已有反馈位置露出一次多模型对比的命令名，此后不再出现。
- 不要：常驻横幅推荐功能；把低频能力只放在 Settings 或文档里。
- 检查：不读文档能发现 Merge 和多模型对比。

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
| Settings 窗口与 ⌘K 的大小 | Settings 960×820（高不超过屏高减 96px）；⌘K 宽 720，高上限 min(78vh, 720px)。屏宽不到 1504px 时 Appearance 预览收进窗口 | UX-VS-03 | 已定 · 2026-12-21 |
| 从 ⌘K、通知、侧栏打开对象 | 新开 pane（现状） | UX-IA-11 | 已定 · 2026-11-24 |
| 对话里点 Page 链接 | 在右侧新开 pane，不再全屏跳转；已经开着就聚焦那一个。Page pane 里的子页面和数据库行的页面也一样。手机、Michi 面板和 Pages 里照旧打开整页（`frontend/src/state/pages/pageBeside.ts`，`e2e/specs/page-link-beside.spec.ts`） | UX-IA-11 | 已定（owner 2026-12-23）、已实现 |
| 多个 pane 时打开 ⌘J 面板 | pane 保持原宽，条滚到焦点 pane；单个 pane 照旧变窄 | UX-IA-11、MO-21 | 已定 · 2026-12-06 |
| 面板开着时按 ⌘J | 一律关闭，不管焦点在哪；⇧⌘J 在 Today 上一律关闭 | UX-IN-06 | 已定 · 2026-12-10 |
| 图标加文字与少字的边界 | 全部只留图标（加 HoverTip） | UX-CT-01、UX-PD-03 | 已定 · 2026-11-24 |
| Undo toast 的时长 | 维持现状（6 秒，过期后从 Trash 恢复） | UX-RV-01、UX-PH-04 | 已定 · 2026-11-24 |
| §2.4 "建议"列的改名 | 14 行全部接受；已实现 `f37e2ac6a`，例外见下两行 | §2.4 | 已定 · 2026-11-24 |
| 正文字体与 UI 字体的组合 | 正文跟随 UI 字体，去掉 Message font 设置 | tokens | 已定、已实现 · `1bdf0a7c2` |
| Today 的 "On your plate" 改不改成 Needs you | 保留 On your plate：它放你自己可推进、没人在等的事，不计入 Needs you 的数字；Needs you 只指有人在等你的那一组 | §2.4 | 已定 · 2026-11-24 |
| 任务数据库里存的状态 "Waiting on you" | 不动：它是存进用户数据库的选项标签，Pages 里的显示跟着它 | §2.4 | 已定 · 2026-11-24 |

2026-11-29 owner 看完书本审查的 B/A（`mocks/ux-book-ba/`）后定了下表：

| 待定项 | 决定 | 涉及 | 状态 |
|---|---|---|---|
| 你在场时，后台对话完成怎么提醒 | 只弹 toast，不响铃；needs-input 和 failed 照旧响，离开时不变 | UX-AT-03、UX-AT-04 | 已定 · 2026-11-29 |
| 旧消息上的 Retry | 截断不变；非最新一条先在消息下出编辑态同一行脚注（Replaces this message and everything after it），确认才执行；最新一条仍一键 | UX-IN-05 | 已定 · 2026-11-29 |
| Pages Home 首段的行宽 | 首段限 75ch；对话正文仍不限宽 | UX-VS-03 | 已定 · 2026-11-29 |
| 数据保留期限 | upkeep 工具输出任务结束 1 天、对话工具输出 7 天后只留头尾 1 KB、Page 撤销 7 天、修订第一版整页其余只留标题和来源、维护回执 1 天、Agent Run 事件结束 7 天（Run 记录保留） | UX-AG-09 | 已定 · 2026-11-29 |
| 流回放事件 | 按 turn 存进 data.db（`turn_stream_events`），只为断线重连回放，保留 1 天；过期后回放回到读 turn 记录 | UX-AG-09 | 已定 · owner 2026-12-10 |
| 回合改动记录 | 存运行时报告的改动，30 天后只留文件清单，单个回合超过 1 MB 只存文件清单，随对话一起删除；按回合的 Review 读这份记录 | UX-AG-09 | 已定 · 2026-12-02 |
| Michi 按钮首次打开前的「新」点 | 去掉，徽章只在有数时出现（**owner 2026-12-23**：桌面连数字也不显示，手机照旧，见 2026-12-23 侧栏和顶栏一表） | UX-LR-01 | 已定 · 2026-11-29 |
| Scheduled 新任务默认开 Notify；默认通知档 All | 都保留 | UX-AT-01 | 已定 · 2026-11-29 |

2026-12-07 owner 看完界面审查的 B/A（`mocks/ui-review-1207/`、`mocks/ui-review-1207-r2/`、`mocks/ui-review-1207-r3/`）后定了下表；审查里另外 47 条按建议改了，实现在 dev `aba760835`…`374b9c74c`：

| 待定项 | 决定 | 涉及 | 状态 |
|---|---|---|---|
| backend 重启中断的 turn | 自动续跑（reason `restart`，同一条 auto-continue 来源行），不看「Auto-continue your chats」开关；Stop 过的不续，3 次连续、5 分钟内 3 次封顶 | UX-CT-03 | 已定 · owner 2026-12-10 |
| 失败 turn 的恢复动作放哪 | 只在失败那一行：一个按钮，其它恢复方式进 ▾，说明和原文进 Details；发送键一直是发送，回复的操作行不再有 Retry | UX-CT-03、UX-AG-07、ST-21 | 已定、已实现 · `b3bf8f54d` |
| 顶栏的两个加号 | New pane 用方框加号；New thread 和输入框的加号不变；仍不加字（**owner 2026-12-22**：桌面看得到对话列表时，New thread 的加号在侧栏「By workspace / Recent」那一行，不在顶栏，见 2026-12-23 侧栏和顶栏一表） | UX-CT-01、UX-PD-03 | 已定、已实现 · `909e8fa20` |
| Home 输入框的 workspace chip 悬停变 ×、点一下清空 | 保留，是有意做的 | ST-20 | 已定 · 2026-12-07 |
| 打开的 pane 比窗口宽时 pane 条的横向滚动条 | 保留定时隐藏 | — | 已定 · 2026-12-07 |
| 跑完的单个 workflow | 折成一行，改动数留在行里；两个以上仍是汇总行 | UX-PD-01、UX-PD-05 | 已定、已实现 · `f527e3456` |
| 窄 pane 里的模型名 | 只留图标，名字在 HoverTip 里 | UX-CT-01、UX-PD-03 | 已定、已实现 · `8650f6605` |
| 列表底部的按键提示 | 统一成 ⌘K 那一种（`KeyHints`） | UX-LR-02 | 已定、已实现 · `bce6c4a89` |
| Pages 的 Add database | 菜单加对话框，不用浏览器输入框 | ST-17 | 已定、已实现 · `93548e231` |
| Pages 页眉的 PAGE · MICHI | 去掉 | UX-CT-01 | 已定、已实现 · `66d2cdab9` |

2026-12-08 owner 看完顶栏 Agents 的 B/A（`mocks/topbar-agents/`）后定了下表：

| 待定项 | 决定 | 涉及 | 状态 |
|---|---|---|---|
| 顶栏 Agents 横跨 focused 和 unfocused pane | 归 pane：每个 caption 的徽章说自己 pane 的后台工作（和抽屉同一份统计）；Dashboard 上右簇不压 caption（最右 caption 的标题和徽章在右簇前结束）；右簇不另成一格、不画分隔线；**owner 2026-12-21 改为**：顶栏在 caption 底色后面露出边框色（pane 之间的分界一直通到窗口顶；分界当时是 4px 间隙，**owner 2026-12-23 改为** 1px 细线，见下表），最右 caption 的底色不再淡出、一直铺到右簇下面，右簇落在最右 pane 的颜色上（那个 pane 变暗时也跟着变暗）；横向滚动停在某处时，两个 pane 之间的分界可能落在图标下面，owner 接受（取代 2026-12-08 的“底色在右簇前 96px 淡出，右簇底下是顶栏自己的底色”，那次在 `mocks/topbar-cluster-seamless/` 的 7 个方案里选了 1a · 96px）。Agents 按钮只留在没有 caption 的地方（手机、Tabs、Map、Digest） | UX-AT-03、UX-AT-04 | 已定（owner 2026-12-21）、已实现 · `d57ce3e87`、`61056bd15`、`e7871bd6f`、`927cb4eae` |
| 不在焦点的 pane 等你时，顶栏不再有全局的等待计数 | 算满足 UX-AT-03（阻塞事件立即进侧栏点和后台计数）：那个 pane 的 caption 徽章、侧栏点和 Michi 铃铛都显示（**owner 2026-12-23**：桌面的 Michi 铃铛不再显示数字，caption 徽章和侧栏点照旧；手机的铃铛照旧） | UX-AT-03 | 已定 · 2026-12-08 |
| 只显示一个对话时（手机、Tabs、放大的 pane）顶栏后台按钮说谁 | 只说屏幕上这个对话；别的 pane 的后台工作不再借用它，免得它们的短命令让按钮一出一没。Map 和 Digest 上没有对话，仍说打开的 pane；手机 ≡ 菜单里的 Background work 行不变 | UX-AT-03、UX-AT-04 | 已定 · 2026-12-19 |
| caption 上 Restricted 的写法 | `🔒 1`，Restricted 一词放 HoverTip | UX-CT-01、UX-PD-03 | 已定、已实现 · `d57ce3e87` |
| caption 上几个转圈 | 最多一个：对话在回答时标题前的点转，徽章是静止的 `◆ 3`；答完了后台还在跑，徽章转；等你时徽章照旧是 `⏸ 1 · Needs you`。这是「运行中的点和图标换成 spinner」的例外，只在 caption 里 | UX-AT-04、UX-MO-01 | 已定（owner 2026-12-23）、已实现 |

2026-12-21 owner 看完 mock 后定了下表：

| 待定项 | 决定 | 涉及 | 状态 |
|---|---|---|---|
| 桌面停靠布局里区域之间、pane 之间的分隔线 | 侧栏、顶栏、阅读区之间六个配色都不画线，只靠色调区分；底色和图层颜色不变。Settings › Appearance 的 Pane dividers 开关删除，存着的 `paneRules` 值读到即丢。**owner 2026-12-23 改了 pane 之间这一处**：pane 之间、浏览器停靠栏左边、停靠的 Michi 面板左边各画一条 1px 细线，从窗口顶到窗口底，颜色是 `--term-pane-line`（配色自己的 line 54% 混 surface，Black `#1f1f1f`、Bone `#eae7df`）；`--term-dashboard-gap` 从 4px 改成这 1px（取代 2026-12-21 的“pane 之间留 4px 间隙、露出边框色、不画线”；owner 在 `mocks/michi-float/` 看了现在、细线和三档浮起后选了细线：粗细 1、颜色淡、底边同色）。别处仍不画线 | UX-VS-02 | 已定（owner 2026-12-21，pane 之间 owner 2026-12-23）、已实现 |
| 停靠的 Michi 面板（⌘J） | 平的、占位、贴住窗口右边：外框宽度不变（pane 让出的空间不变），面板直接画自己的底色（弹窗的底色 `.ui-raised-grounds`，只有 Black 抬亮，沿用 2026-12-08 的 `DIALOG_LIFT`），左边一条 1px 细线（一直通到顶栏顶），底下一条 1px 细线，两条和 pane 之间的线同色（`--term-pane-line`）；上边和右边不画线，没有阴影和圆角（**owner 2026-12-23**，取代 2026-12-21 的“浮起成卡片：四周留 4px 间隙、4px 圆角、`--term-float-shadow`、不画边框”，那张卡片的阴影把左边和底下的间隙压成了两种颜色）。Black 下面板比线亮（`#242424` 对 `#1f1f1f`），线很淡，owner 接受 | UX-VS-02 | 已定（owner 2026-12-23）、已实现 |
| 侧栏 Recent 行第二行的 summary | 去掉：第二行只留 workspace 名、远程的云和 `Needs you` / `Turn failed`，不显示 branch overview 的第一句，行上也不再带它的 aria-description；不做成可选项，也不做两行、三行（owner 在 `mocks/sidebar-summary-ba/` 看了现在、去掉、两行、三行四种：两行、三行每行高 73 / 90px，一屏 8 个对话只看得到 6 / 4 个，内容仍是过程）。**owner 2026-12-23 改了等你的那几个字**：`Needs you` 换成它在等的具体事，也就是问题的第一句，或审批的用途、命令、文件（`Run git worktree prune`），几件一起等时写等得最久的那件；一行放不下就省略，行高不变，workspace 名最多占这一行的 45%；手机同桌面。问题只在后端或 Agent Run 手里、窗口里没有原文时仍写 `Needs you`，`Turn failed` 不变（owner 在 `mocks/bots-ask/` 看了前后对照）。首页 2026-12-23 起桌面和手机都没有 Jump back in 卡片，Since you left 只写 overview 的第一句（原来写的「手机首页的卡片照旧显示整条 overview」被同一天「手机同桌面」取代） | UX-PD-03、UX-CT-01 | 已定（owner 2026-12-21，等你的写法 owner 2026-12-23）、已实现 · `d2ca554f5` |

2026-12-23 owner 看完排版页（`mocks/michi-layout/`）后定了下表：

| 待定项 | 决定 | 涉及 | 状态 |
|---|---|---|---|
| 桌面侧栏的字从哪开始 | 齐一条线：workspace 名、对话标题、「Show more」「No threads」、Recent 的日期小标题和它下面的标题，都从侧栏内 x=12 开始；分支每深一层再进 14px（第一层 26）。行的底色块从 x=4 开始（原来 10），右边不变（离侧栏右边 10）。为此桌面的 workspace 名前不再有文件夹图标，名字改成 `--term-muted`、13px，折起的 workspace 名字后面的 `›` 平时也显示（展开的仍是移上去才显示）；「Earlier · N」和 Recent 的「Scheduled」的 `›` 挪到文字后面；置顶星星从标题左边的空处挪到标题行末尾、状态字之前，`⋯` 出现时让位。Pages、Scheduled 等别的侧栏：内容位置不动，只有底色块跟着从 x=4 开始。手机抽屉（含窄窗口的浮层）当时保持原样，**第 9 步改为**和桌面一样（见手机一表「抽屉里的行」）。已定（owner 2026-12-23），取代原来“对话和分支按 workspace 的文件夹图标一层层缩进（桌面 31 / 51 / 71）” | UX-VS-02 | 已定（owner 2026-12-23）、已实现 |

2026-12-23 owner 看完颜色和字的 mock（`mocks/michi-color/`）后定了下表。手机同桌面（owner 2026-12-23），例外见第 9 步：

| 待定项 | 决定 | 涉及 | 状态 |
|---|---|---|---|
| 青色留在哪、输入框底色、首页问候、时间的颜色 | 都保持现在：提示符、右上角数字、回答里的文件名、Michi 的点仍是强调色；输入框仍是最深的底（2026-12-17 的决定不变）；问候 34；时间和说明一样灰。（同一天稍后，只有桌面输入框里的 `›_` 被下面「对话和输入框」表里的「输入框的 15 个元素」取代；Digest、Ask 弹窗里的提示符仍是强调色，新建 workspace 的同一天晚些去掉了，见「弹窗和抽屉的标题」一表；⌘K 的提示符同一天去掉了，见「⌘K 的样子」；手机的 `›_` 同一天跟了桌面的颜色，见「输入框的 15 个元素」） | UX-VS-07 | 已定（owner 2026-12-23），不用改 |
| 最小的字 | 12 → 13：`--fs-2xs`、`--fs-xs`、`--fs-sm`、`--fs-md` 都是 13px，名字留着；手机也是 13（`mobile.css` 里钉回 12px 的那条规则已删，手机字号档见第 9 步一表）。放不下的固定框给出 1px：Today 标签和右上角数字的小圆角块是字高加 2px（15），Pages 菜单类型列 80px | UX-VS-07 | 已定（owner 2026-12-23）、已实现，取代 2026-12-13「12px 及以上不动」 |
| 对话的标题 | 14px、600：pane 顶上的标题（只有标题，旁边的徽章、锁、Review 开关照旧）、顶栏面包屑的最后一段、Michi 面板的名字。手机一样；只有手机顶栏的标题仍跟手机字号档走（小 14、中 15、大 16，都是 600） | UX-VS-07 | 已定（owner 2026-12-23）、已实现 |
| 小标题 | 都是灰的：13px、500、`--term-muted`。Home 的 Start here、Jump back in（同一天稍后随卡片去掉）和 Today 的 On your plate 本来就是这样，随最小字号到 13px；mock 里 Today 的 Needs you 等分组标题在产品里没有对应元素 | UX-VS-07 | 已定（owner 2026-12-23）、已实现 |
| 没读的对话 | 标题 600 → 500，手机抽屉也是 500 | UX-AT-03 | 已定（owner 2026-12-23）、已实现 |
| 全大写的小标题 | 桌面的小标题、分区标签、kicker、列头、抽屉和弹窗的标题不再全大写，也不加字距：句首大写，13px、500、`--term-muted`（带状态的颜色照旧，如 Stale 标签、工作流状态；抽屉和弹窗的标题 2026-12-23 改为 16px、600、正文色，见「弹窗和抽屉的标题」一表）。源码里写成大写的字也改成句首大写（PINNED → Pinned、THREAD DIGEST → Thread digest、NEW WORKSPACE → New workspace，顶栏的 MAP、PAGES、SCHEDULED 等）。缩写保持大写（CR、API、TL;DR）；文件类型标签（MARKDOWN、JSON）是数据，不改；Landing page 不改。Map 的缩放条上 FIT 也改成 Fit、不加字距，上传进度那一行（uploading 1/2 · 文件名 · 40%）不加字距（owner 2026-12-23 补定，原来这两处没把握先留着）；Map 其它地方不变。手机布局一样：`mobile.css` 里保持全大写、字距、字重和颜色的那块规则已删（第 9 步）。owner 2026-12-22 定 | UX-VS-07 | 已定（owner 2026-12-22）、已实现 |
| 主按钮的颜色 | 主按钮（`<Button variant="primary">`、输入框的 Send，以及照它画的 Apply、便签的 Send、Settings 预览里的 Send）不用强调色：正文色做底、页面底色做字（`--term-primary-btn-*`，tokens.ts `primaryButtonFor`），六个配色一样，悬停和按下往字色走 12%。颜色只留给状态。Stop、危险按钮、焦点环、开着的开关、勾选框、计数等仍用强调色；手机布局的主按钮一样，不再用强调色（第 9 步）。owner 2026-12-22 定，取代 2026-12-13「主按钮仍用强调色」 | UX-VS-07 | 已定（owner 2026-12-22）、已实现 |

2026-12-23 owner 看完侧栏和顶栏的 mock（`mocks/michi-side/`，D、E 两处是 2026-12-22 在 `mocks/michi-v2/` 的 75 处里选的 11、12 号）后定了下表。手机同桌面（owner 2026-12-23），例外见第 9 步：

| 待定项 | 决定 | 涉及 | 状态 |
|---|---|---|---|
| 左上角的光、一行的状态、分支的字、太长的标题 | 都保持现在：侧栏角上那一点青色的光；行尾发光的竖线；分支 14px；标题太长时渐渐淡掉 | UX-VS-07 | 已定（owner 2026-12-23），不用改 |
| 最左边的图标 | 选中的那个不再用强调色：底 `--term-alt2`、图标 `--term-fg`；没选中的、悬停的不变。手机没有这一列，抽屉顶上那排标签本来就不用强调色（选中的是 `--term-alt` 底、`--term-fg` 字），没有改 | UX-VS-07 | 已定（owner 2026-12-22）、已实现 |
| 左上角的标志 | 去掉方块，小字：不再用 `/favicon.png` 的 26px 方块，改成没有底的兔子标记（就是 `CompanionGlyph`），颜色 `--term-fg`，占原来 26px 的位置；「Michi」18px/700 → 15px/600（`--fs-brand`，像首页问候一样是它自己的一档），字距 0，平时不透明度 1。悬停和按下抬起和旁边收起侧栏按钮一样的底。点它回首页不变。手机布局本来就不显示这个标志 | UX-VS-07 | 已定（owner 2026-12-23）、已实现 |
| 右上角 Michi 按钮上的数字 | 桌面不显示，也不换成点；读屏标签仍报「Michi, N new」，有事等你时点开仍落在 Today，计数的逻辑保留。手机也不显示（见首页和 Michi 面板一表里「右上角 Michi 按钮上的数字（手机）」）。取代 2026-11-29「徽章只在有数时出现」和 2026-12-08「Michi 铃铛也显示」在桌面的部分 | UX-AT-03、UX-LR-01 | 已定（owner 2026-12-23）、已实现 |
| 侧栏的行距 | 默认档（Comfortable）里相邻两条对话从 37 变成 34：上 6、一行 21、下 7，行与行之间不留 1px 外边距，所以悬停的底和当前行的底紧挨着。Recent 的两行式条目跟着用同样的内边距（一条 57.5 → 55.5，相邻 67.5 → 65.5），里面的 Scheduled 任务行 34。分支行（27 + 1）、workspace 之间的距离、Pages 和 Scheduled 侧栏的行、Compact（31）和 Airy（39）不变；手机抽屉不变（行高是手机的触摸高度，第 9 步的例外） | UX-VS-07 | 已定（owner 2026-12-23）、已实现 |
| 列表的标题和加号 | 桌面去掉「Workspaces … All N ›」那一行，列表直接从第一个 workspace 开始；Workspaces 页仍用 ⌘O 和 ⌘K 打开。置顶的和没置顶的两组都没有小标题（Pinned 的小标题 owner 2026-12-26 去掉，取代 2026-12-22 的「留着」）：置顶的排在最前，名字后面的星标说明它是置顶的，两组之间只靠 workspace 名上方的 14px 分开。New thread 的 + 从顶栏挪到「By workspace / Recent」那一行的右边，26 × 26，离侧栏右边 12，平时 `--term-faint`（和顶栏其它图标一样），悬停和按下照旧；提示、快捷键、读屏标签照旧。看不到对话列表时（侧栏收起、在 Pages / Scheduled / Bots、workspace 还没准备好）+ 留在顶栏原来的位置，任何时候只有一个。取代代码里「+ 在侧栏开关时位置不变」的做法（没有对应的 已定 行）。手机抽屉照旧（第 9 步的例外）：「Workspaces … All N ›」那一行留着，总在最上面（有置顶的也一样，抽屉里也没有 Pinned 小标题），All N › 是手机去 Workspaces 页的入口；抽屉那一行自己的 Search 和 New thread 也留着。**手机的图标颜色跟桌面（owner 2026-12-23「手机直接按照电脑的版本做就行了」）**：顶栏的图标（≡、标题旁的 ⌄、New thread、Temporary chat、页面的三个按钮、Michi、收起的工具菜单）平时 `--term-faint`，抽屉这一行的 Search 和 New thread 也是；抽屉里对话行的 › 是 `--term-muted`（原来这些都是 `--term-mid`）。抽屉开着时 ≡ 仍是 `--term-fg`。触摸大小不变。抽屉顶上那排带字的标签不变（没选中的仍是 `--term-mid`，见「最左边的图标」）：它的字和图标一个颜色，13px 的字用 `--term-faint` 对比度不够 | UX-VS-02 | 已定（owner 2026-12-22、2026-12-23、2026-12-26）、已实现 |

2026-12-23 owner 看完对话和输入框的 mock（`mocks/michi-chat/`）后定了下表。手机同桌面（owner 2026-12-23），例外见第 9 步和各行（没有悬停，所以最新回答的 meta 行常显；输入框只跟颜色和线粗）：

| 待定项 | 决定 | 涉及 | 状态 |
|---|---|---|---|
| 做完以后、表格的字、输入框里的提示、输入框的大小 | 都保持现在：做完收成一行，写做了什么；表格的字 13；输入框里没有提示；输入框两行，按钮一直在 | UX-VS-07 | 已定（owner 2026-12-23），不用改 |
| 我说的话 | 桌面上用户气泡的底色和卡片一样：在聚焦的 pane 上合成出来正好是 `--term-alt`（Bone `#efece5`，原来是文字色 4% 的 `#f6f6f6`；Black 只差一级，看不出）。画的是半透明的墨（`tokens.ts` `bubbleLiftFor`，`--term-user-bubble-alt`，透明度 16%），不是不透明的 `--term-alt`：未聚焦的 pane 只沉底色（owner 2026-11-17），不透明的气泡不会跟着沉，浅色配色沉到底时反而比 pane 亮。手机布局一样（owner 2026-12-23「手机直接按照电脑的版本做就行了」，原来留着 4% 的底）；Bot 的气泡照旧 | UX-VS-02 | 已定（owner 2026-12-23）、已实现 |
| 复制、重试、分支（owner 2026-12-22 选的） | 桌面上用鼠标时，每条回答下面的 meta 行（复制、重试、分支，时间 · tokens · `◇ N agents`）平时都不显示，最新一条也一样；鼠标移到那条回答上、或键盘焦点进到回答里才显示。位置一直留着，显示时什么都不挪。图标不换。例外：最新回答的 meta 行里有 `◇ N agents`（2026-12-15 定的常显）时，整行照旧常显，三个按钮也在（owner 2026-12-23 定：留着）。触屏和手机布局照旧：最新回答常显。「Explore further」不在这一行里，照旧常显 | UX-PD-01 | 已定（owner 2026-12-22）、已实现 |
| 输入框里的字 | 工具条上的 chip（Ask、模型名、首页的 workspace 名，以及 +、@、话筒这些图标）平时都是 `--term-muted`、字重 400；悬停、按下、菜单开着仍是 `--term-fg`，禁用仍是 `--term-faint`，YOLO 仍是危险色。字距和输入框的其它元素见下一行。手机布局一样用 `--term-muted`、400（owner 2026-12-23「手机直接按照电脑的版本做就行了」；输入框只跟颜色和线粗），触摸高度 40 和字距是手机自己的 | UX-VS-01 | 已定（owner 2026-12-23）、已实现 |
| 输入框的 15 个元素（owner 逐个选的，`mocks/michi-first/`） | 桌面上所有 ComposerShell（pane、Home、Manage、Michi 面板）一起改。手机只跟颜色和线粗（owner 2026-12-23「手机直接按照电脑的版本做就行了」）：图标和 Branch 一样画 1px 的线，`›_` 平时 `--term-faint`、在用时 `--term-fg`（原来是强调色、平时 65% 透明度）；字体字号（跟输入的字，不小于 16）、盒子高 40、两行排法、手机模型选择器不变。**换成第一版的**：`›_` 是 `--font-mono`、13px、500，平时 `--term-faint`，输入框在用（焦点在里面或它的菜单开着）时 `--term-fg`，行高仍是正文那一行，所以多行时停在第一行；排队的消息用同样两个字撑那一列，跟着变。工具条上每个 chip 的图标和 Branch 都画 1px 的线（＋、@、话筒，以及 owner 同一天补定的盾牌、模型的线条图标、effort、闪电、文件夹、Branch），画出来仍是 12.5；模型的品牌标是实心的，不受影响；发送的箭头和上下文圆环不变。chip 的字距 0。`›_` 和 ＋ 画出来的左边都在框内 15（原来 22）；chip、＋ @ 话筒、Branch 的盒子高 28，宽度不变，所以图标之间仍隔 21.5。Branch 的颜色跟着 chip 变灰。**保持现在的**：底色最深；点进去边框不变、加阴影；Ask 前有图标；发送按钮 30、离右边和底边各 15；框高不变（两行，上下留白照旧）；宽度占满；离底边 12；打的字 15；没有提示。别处的图标不动 | UX-VS-01、UX-VS-07 | 已定（owner 2026-12-23）、已实现 |

2026-12-23 owner 看完首页和 Michi 面板的 mock（`mocks/michi-home/`）后定了下表。手机同桌面（owner 2026-12-23），例外见第 9 步：

| 待定项 | 决定 | 涉及 | 状态 |
|---|---|---|---|
| Chat 和 Today；几个 CR | 都保持现在：两个标签；几个 CR 合成一行、带头像（2026-11-22 的决定不变） | UX-PD-03 | 已定（owner 2026-12-23），不用改 |
| 首页，输入框下面；写不写「等你的」 | 首页默认布局里不再有 Michi's work 那一条和 Jump back in 的三张卡片（桌面和手机一样），换成三段，没内容的那一段不出现，三段都空时输入框下面什么都没有：①「● N need you … Open Today ›」一行，只在 Michi 开着且有事等你时出现，N 和 Today 的等你的是同一个数，整行点开 Today；② Since you left 和总数：你自己的对话里做完了还没读的（和侧栏 Recent 标签上的未读数是同一批，同一个遍历 `visitProjectUnread`，不含 Scheduled 那几行和临时对话），最新三条，每条灰勾、标题、右边时间，第二行是它的 overview 第一句，没有 overview 就只有一行；多出的写「N more」，点了在原地展开，焦点落在新出现的第一行，不跳去侧栏；选哪些行只在 `state/home/homeNow.ts` 的 `selectHomeSinceYouLeft` 定；③ Still going：正在跑、没在等你的，最多三条，转圈加标题（对话上没有「正在做什么」的数据，所以没有第二行）。不列后台任务和 Michi 自己的改动（2026-11-26）；Bots 的对话照旧不出现。推荐、Page、自定义和隐藏这几种首页不变。侧栏预读改成读首页真正列出的未读行（上限 3）。取代 2026-11-12「首页 = 一行工作 + 3 张最近对话的卡片」和 2026-12-22「不去掉 Jump back in」。手机同桌面（owner 2026-12-23「手机直接按照电脑的版本做就行了」，mock `mocks/michi-phone/`）：同样的三段、同样的字和顺序，没有日期那一行；Michi's work 条和卡片两种布局都没有了，代码也删了（`HomeWorkStrip`、`HomeRecent`），侧栏预读在手机上也只读未读行。手机只留触摸高度：「need you」一行、每一行和「N more」至少 44px，只有一行字的行在 44px 里居中；桌面上没有悬停才出现的东西，所以手机上不用另外显示什么。这取代 2026-12-22 手机首页的「等你的在最上面」和「不去掉 Jump back in」，以及之前「卡片只留在手机上」的说明 | UX-PD-03、UX-IA-01 | 已定（owner 2026-12-23）、已实现 |
| 首页的日期 | 首页不再有「Wed, Dec 23」那一行，手机也一样（同一天「手机同桌面」，取代之前「手机留着日期」）；问候和输入框的位置不变（问候区最小高度没改，只有三行以上的问候会跟着上移）。临时对话的「Temporary chat」不是日期，照旧。取代 owner 2026-12-22 选的「要」 | UX-VS-07 | 已定（owner 2026-12-23）、已实现 |
| Today 最上面 | 大字「7 need you」换成小标题「Needs you 7」：`.t-small-heading`（13px、500、`--term-muted`），数字同字号同色、等宽数字；读屏读「Needs you, 7」。没有等你的时仍写原来那句，同样是小标题。右边的刷新和时间、Expand all 照旧。手机一样（owner 2026-12-23「手机直接按照电脑的版本做就行了」，表头的「手机照旧」不再管这一行）：不再有大字「7 need you」 | UX-VS-07 | 已定（owner 2026-12-23）、已实现 |
| Today 的一组 | 去掉外框和行与行之间的线，分组靠小标题和间距。行、折叠行（Tucked away 等）、Remind me 和行内小图标都去掉底色块，只画 `--term-muted` 的图标，图标的盒子大小不变，文字不挪。打断类的条目（severity now）原来靠黄色的图标底块标出，现在改成它的时间是黄色（`--term-waiting-text`）；有检查标记（排队、批量）的行仍用标记自己的颜色。手机一样（owner 2026-12-23「手机直接按照电脑的版本做就行了」，表头的「手机照旧」不再管这一行）：没有外框、分隔线和图标底色块，行高仍是手机的触摸高度（行 60，折叠行和行内条目 48） | UX-VS-02、UX-VS-07 | 已定（owner 2026-12-23）、已实现 |
| 右上角 Michi 按钮上的数字（手机） | 手机也不显示数字，也不换成点，和桌面一样；读屏标签仍报「Michi, N new」，有事等你时点开仍落在 Today，计数的逻辑保留。取代 2026-11-29「徽章只在有数时出现」和 2026-12-08「Michi 铃铛也显示」在手机上的部分，以及 2026-12-23 侧栏和顶栏一表里的「手机布局照旧显示数字」 | UX-AT-03、UX-LR-01 | 已定（owner 2026-12-23）、已实现 |
| Today 的左边 | 最上面的小标题、分组的小标题（On your plate）、行的图标、折叠行和 Remind me 的图标从同一条线开始：Today 的内边距里再进 20px。行没有动，两个小标题右移（原来是 4px 和 6px）；折叠行的图标 14px，原来在盒子里居中，比行的 16px 图标靠右 1px，改成和它从同一处开始。图标的盒子大小不变，文字不挪。行内的 12px 小图标仍在行图标正下方居中。桌面和手机一样 | UX-VS-07 | 已定（owner 2026-12-23）、已实现 |
| 数到 1 时的「need you」 | 数字后面跟这两个词的地方，1 写「1 needs you」，其余仍是「N need you」：首页那一行和它的读屏标签、Today 标签上数字的读屏标签、Today 里的「N more need you」、Pages 的 topic-map 上数字的读屏标签。动词只在 `frontend/src/lib/needYou.ts` 写一次 | §2.4 | 已定（owner 2026-12-23）、已实现 |

2026-12-23 owner 看完「等你的」的 mock（`mocks/michi-wait/`）后定了下表。手机同桌面（owner 2026-12-23），例外见第 9 步和各行：

| 待定项 | 决定 | 涉及 | 状态 |
|---|---|---|---|
| CR、任务失败从哪看到；批准一条命令在哪 | 都保持现在：打开 Michi 才看到；批准在对话底部。后者取消了 2026-12-22 选的「批准命令单独一页」 | UX-AG-02 | 已定（owner 2026-12-23），不用改 |
| 批准的按钮 | 一个主按钮：Allow once 是主按钮（`<Button variant="primary">`，和别的主按钮同一套 `--term-primary-btn-*`），Deny 是它右边的次按钮，会持续的选项（Always allow、Trust、Never allow）是这一排最右边的小字按钮，平时 `--term-muted`、400，悬停、按下、键盘焦点时 `--term-fg`；放不下时小字换到下一行。Always allow 写成「Always allow this tool in this chat」，下面那行「Always allow covers this tool in this chat only.」去掉；Trust 那行说明照旧。pane 底部、workflow 卡、多模型卡、Background work、角落卡一起改，顺序和轻重只在 `permissionCopy.ts`（`permissionChoices`、`permissionDecisionLook`）定一次；只有 Deny 和 Allow once 的地方不多出 Always。默认焦点仍不在 Allow（横幅、角落卡、workflow 按钮和 Background work 的单测都检查渲染后焦点不在任何按钮上）。Michi 自己问的批准（角落卡里的，和对话里的那张卡）是同一个顺序和轻重：批准的那个在最前、是主按钮（删除类的仍是危险色），拒绝是它右边的次按钮，别的选项（比如「Send, and stop asking」）是最右边的小字；样子取自 `permissionCopy.ts`（`approvalChoices`、`permissionWeightLook`），没有第二套。对话里那张卡的这一组按钮仍靠右，左边是为什么要问的那句。焦点仍不落在批准上。**手机同桌面**（owner 2026-12-23「手机直接按照电脑的版本做就行了」，mock 在 `mocks/michi-phone/`）：顺序、轻重、文字都一样，组件里不再按手机分支，`permissionCopy.ts` 只剩一个排序（`permissionChoices`）和一套文字（Always allow 在手机上也写「Always allow this tool in this chat」，那行说明也去掉）。手机只有排法不同，只写在 CSS 的手机条件里：Allow once 和 Deny 并排各占半行（只有其中一个时占整行），小字的持久选项各占下面一行；按钮仍是手机上决定类按钮的触控高度（`--btn-decision-h`，触屏 40px），没有变矮。这个排法用在 pane 底部的批准条、角落卡和对话里 Michi 自己问的那张卡（手机上为什么要问的那句在按钮上面，不在左边）；workflow 卡、多模型卡、Background work 的行照它们原来的排法，只换顺序和轻重。Michi 自己问的批准在手机上也是批准在前、主按钮，删除类仍是危险色。焦点仍不落在任何按钮上。取代 2026-12-13 的 C「手机上三个按钮一样重、主按钮用强调色」（桌面和手机都不再用），也取代本表原来「手机仍是拒绝在前、一样重，Michi 自己问的批准在手机上也照旧」的说法；旧样子的 CSS（`.t-permission-group`、`.t-permission-choice`）已删 | UX-AG-02、UX-VS-07 | 已定（owner 2026-12-23）、已实现 |
| 批准的按钮刚出现时 | 按钮出现在原位后的 400ms 内不接点击，键盘按键也一样；只有单击算数，双击的第二下不算。计时按每一条请求算：下一条请求顶上来，重新等 400ms。这样本来点输入框的那一下不会批准命令，双击也不会连着批准下一条。桌面和手机都这样。规则只在 `approvalArm.ts`（`useApprovalArm`）写一次，pane 底部的批准条、角落卡、对话里 Michi 自己问的批准、workflow 卡、多模型卡、Background work 都用它；对话里重新载入时已经在的批准卡不等（原来就这样）。单测里这个等待是 0（`setupTests.ts`），`approvalArm.test.tsx` 用真实的 400ms；e2e 在点之前等 `approvalArmed(page)` | UX-AG-02 | 已定（owner 2026-12-23）、已实现 |
| 状态的记号 | 「● Needs you」只用在说「现在要不要你」的地方：Scheduled 侧栏里失败的任务（黄色 `--term-waiting-text`，原来是红色的 Failed），和 Scheduled 列表里还没有运行历史时的「Last run」那一格（黄点 `--term-waiting` 加 Needs you，原来是红叉加 Failed）。超时和失败一样算 Needs you；登录过期仍写它自己的话。读屏在词后面读出「: last run failed / timed out」。同一格里做完的画 `--term-muted` 的勾，词仍是 Succeeded。最近几次运行的那一串点是历史，和任务详情、运行页一样仍用绿点、红叉（owner 在第 8 步选了「时间，几个点」；一串点里混一个只差颜色的黄点违反 UX-ST-07）。Today 里做完的行画的是来源图标，没有状态点，没东西可改。手机一样（owner 2026-12-23「手机直接按照电脑的版本做就行了」）：抽屉里 Scheduled 的列表写黄色的 Needs you；「Last run」那一格在窄页面上本来就不显示，横屏的手机上和桌面一样 | UX-ST-07、UX-AT-04 | 已定（owner 2026-12-23）、已实现 |
| 一件一页（C） | 选第 1 种（owner 2026-12-23）：不加新的一页。从 Today 的 Needs you 点开一件事，照旧打开它（owner 2026-11-23 Q6 不变：Michi 看过的 CR 先开它的对话，CR 在旁边的浏览器里），上面多一行：「2 of 4」、上一件、下一件、Reviewed。数字和顺序就是 Today 的 Needs you（`companionTodaySteps`：折在「N more need you」里的也算，一组里的按组里的顺序）。上一件、下一件和点那一行走同一条路（`useOpenCompanionItem`）。Reviewed 用的是那一行的 Done（`dismiss`），然后打开下一件，这一行留下「Reviewed <标题> · Undo」，Undo 用原来的 `restore`；最后一件 Reviewed 之后只剩这一句。这些只记在内存里，重新载入就没了，不存，后端不改。从 Today 点开的对话里答了批准或提问，也算做完、跳到下一件（owner 之前选的「答完一件：自动下一件」），这一行写「Answered <标题>」，没有 Undo；批准选的是 Allow 还是 Deny 前端没有记，所以不分开写。最后一件答完留在原地；不是从 Today 点开的对话答完不动。关掉这件事的对话、或者它的位置换成了别的对话，这一行就没了。mock 里每件事的那句「要做什么」不显示：条目上没有这样的数据。这一行放在顶栏下面、单独一行（owner 2026-12-23 选 A）：不盖顶栏里各个 pane 的标题，也不挤进 Michi 面板；只占内容那一列，下面的页面跟着变矮；底色 `--term-surface`，下面一条 1px 的 `--term-pane-line`，桌面高 36、手机 44。左边是「← 2 of 4 → Reviewed」，右边是上一件的那句。手机上两样同时在时放不下标题，那句只写「Reviewed · Undo」（标题照旧读给读屏）；只剩那句时写全。关掉 Michi 时这一行也不出现 | UX-AT-07 | 已定（owner 2026-12-23）。已实现 |

2026-12-23 owner 看完 Pages 的 mock（`mocks/michi-pages/`）后定了下表。手机同桌面（owner 2026-12-23「手机直接按照电脑的版本做就行了」），例外写在各行里：

| 待定项 | 决定 | 涉及 | 状态 |
|---|---|---|---|
| 组件库放哪 | 进 Settings › Michi 的 Pages 分区：一行「Components」，按 Browse 在这一行里展开组件库，再按 Done 收起；⌘K 和设置搜索里输入 Components 能找到。Pages 侧栏底部不再有「Pages settings」一行，桌面和手机都没有（那一页原来只有 Pages upkeep 和组件库，前者本来就在 Settings › Michi；那一页也删了）。每个 Page 自己的 Page settings 里的「Browse components」照旧。这是 line 629「Pages settings 与 Settings › Michi 的 Pages 分区合一」的做法；也取代 `96629efb`「组件库从 Settings 移到 Pages settings」 | UX-IA-01 | 已定（owner 2026-12-23）、已实现 |
| 侧栏最上面的 Overview、All tasks 和底部的 Pages settings | 只留 All tasks，排在最后（Databases 下面，隔 14px）。最上面是一行小标题「Pages」，右边是 New page 的 ＋（`--term-faint`）。桌面去掉 Overview 一行：左边 rail 的 Pages 图标一直打开它（`entryPageForArea`）。手机留着这一行，排在「Pages」标题下面：手机没有 rail，抽屉顶上的 Pages 标签虽然也回到 Overview，但抽屉不会收起。第一次读取时的转圈从 Overview 那一行移到「Pages」旁边。没有任何 Page 时只有标题上的 ＋ 和一句「No pages yet.」，不再另有一行 New page。底部的 Pages settings 去掉（见上一行）。Databases 一段不变 | UX-IA-01、UX-VS-07 | 已定（owner 2026-12-23）、已实现 |
| 页面那一列 | 图标留着，不再阶梯缩进。「Pages」、workspace 名、页面图标、数据库图标、All tasks 的图标都从同一条线开始（侧栏 x=12，和对话列表一样；行的底色从 x=4 开始）。workspace 名是 13px、`--term-muted`、400，行高 26，上面隔 14px，没有圆点；页面行 34px 一行；子页面每层缩进 14px。workspace 的 › 平时不占位置，鼠标或键盘在这一行、或 workspace 折起来时出现在名字后面，和对话列表一样；名字的按钮只有名字那么宽，行的其余部分用鼠标点也打开这个 workspace。当前页面的图标是 `--term-mid`，靠底色表示选中。这些规则桌面和手机共用；只有行高（34、26、28）在桌面的媒体查询里（手机条件取反），手机保留自己的行高。手机没有悬停，› 一直显示（`@media (hover: hover)` 之外不隐藏） | UX-VS-07 | 已定（owner 2026-12-23）、已实现 |
| 右上角的按钮 | 三个图标一直显示，在顶栏右边、Michi 按钮的左边：Start a task（带加号的对话气泡）、Open beside chat、⋯（Page actions）。26px 的按钮、间隔 4px，每个有 HoverTip，读屏标签是原来的（「Start a task from this page」「Open beside chat」「Page actions」）。标题那一行不再有齿轮和 ⋯：⋯ 移到顶栏，Page settings 是它菜单里的第一项。菜单仍由页面自己画，挂在顶栏的按钮下面；菜单打开的面板关掉后，焦点回到这个 ⋯。在 Page settings 里再点 ⋯，先回到页面再开菜单。只读和归档的页面：菜单项照旧禁用。手机：同样的图标，40px 的触摸大小，没有 Open beside chat（手机一次只显示一格）；面包屑因此更短，页面标题在下面的大标题里看全。Pages 的 Overview 和 workspace 首页只有 Start a task | UX-IA-01、UX-VS-07 | 已定（owner 2026-12-23）、已实现 |
| 刚改过的标记 | 只写时间（标题下面那一行「Updated just now」，现在就是这样）：不加底色，不在那一句旁边放 Undo。Undo 仍在 Activity 和块的工具条里。取代 2026-12-22 选的「刚改过的那一句：要」 | UX-AG-08 | 已定（owner 2026-12-23），不用改 |

2026-12-23 owner 看完 Scheduled、Settings 和 ⌘K 的 mock（`mocks/michi-tools/`）后定了下表。手机同桌面（owner 2026-12-23）：

| 待定项 | 决定 | 涉及 | 状态 |
|---|---|---|---|
| Scheduled 的页头 | 只有标题「Scheduled」。去掉任务数、「Runs while Michi is open」那一行和齿轮。「Run in background」的提示条照旧。Settings › Scheduled jobs 从 Settings 和 ⌘K 进。取代 line 627 里 owner 2026-11-26 定的页头齿轮。页头右边的「Create with agent」和「New job」两个按钮也去掉了，换成页面底部的一行（见下面「新建任务」）；只有 Michi 用不了时 New job 还在页头 | UX-SE-03、UX-VS-07 | 已定（owner 2026-12-23）、已实现 |
| 调色板怎么选 | Settings › Appearance 的 Palette：一行三个，占满这一段的宽度，间隔 14px，缩略图高 92px。上面 Theme 那一组的缩略图不变。选中的那圈从强调色改成 `--term-fg`（owner 2026-12-24，见下面 Settings 那张表） | UX-VS-07 | 已定（owner 2026-12-23）、已实现 |
| ⌘K 找得到什么 | 输入文字后，在 Chats 后面多两组：Pages 和 Scheduled。Pages 是当前 workspace 的页面目录，用选页面和 @ 同一个匹配（`pageMatchesQuery`：标题、旧的 @名字、路径、地址），新的在前；Scheduled 按任务名匹配，不搜提示词和步骤。每组最多 5 行，行尾写它是什么：页面写「Page」，任务写多久跑一次（「Every hour」；原来写 workspace 名，同一天稍后改，见「⌘K 的样子」）。输入框空着时两组都不列，也不去读页面目录。选页面在对话旁边打开它；选任务打开 Scheduled 里的那个任务 | UX-IA-01 | 已定（owner 2026-12-23）、已实现 |
| ⌘K 打字后的分组顺序 | Workspaces 最上面，然后 Chats、Messages，再是 This chat、Navigate、Actions、Settings、Pages、Scheduled。Workspaces 最多 5 行，和输入的字完全同名的排第一；其余的在 ⌘O。默认选中：列出了 workspace 就选第一个 workspace；没有才按 owner 2026-12-24 的规则，先是名字含全部输入的对话，再是第一条消息（有命令名含这些字时选命令）。输入框空着时照旧，不列 Workspaces。取代 owner 2026-12-24「Chats、Messages 排在最上面」里的顺序 | UX-IA-05 | 已定（owner 2026-12-26）、已实现 |
| ⌘K 每行前面的图标 | 每行一个 16px 线条图标，和最左边那一栏同一套（对话、Bots、Pages、Scheduled、Settings 用同样的图），离字 12px，左边对齐分组标题；平时 `--term-muted`，选中的行 `--term-fg`。只说这一行是哪种东西，不显示状态。Messages 和最后一行 Start 也有；选页面和 Move thread 的列表没有。手机同桌面。Mock：`mocks/michi-k-icons/` 的 A。取代下面「⌘K 的样子」里的「前面的图标：不要」 | UX-VS-07 | 已定（owner 2026-12-26）、已实现 |
| ⌘K 底下的按键提示 | 去掉（↑↓ move、↵ open、esc close 那一行）。别处的 `KeyHints` 照旧 | UX-VS-07 | 已定（owner 2026-12-23）、已实现 |
| ⌘K 的样子（owner 2026-12-23 13:49，`mocks/michi-k/` 的 `#k2`：「2 分组，有标题（前面不显示状态）」「前面的图标：不要」「也搜步骤：不要」「最后一行 Start：要」「每个对话显示一条匹配而不是多条」） | 位置、宽 720、高度上限、分组的顺序和每组上限、搜索和排序不变。**输入框**高 58、字 17（`--fs-palette`，它自己的一档），没有 `›_`，下面没有线，提示语「Find or do anything」。**分组标题**留着：13、`--term-muted`，上面空 14。**行**高 40、字 14、字重 400、`--term-mid`，前面没有图标（命令也没有），字和标题、输入的字左边对齐（框内 20）；选中的行只换底色。命中的词加粗（600）、`--term-fg`，不用强调色。**行尾**用界面字体、13、`--term-muted`（mock 里 workspace 和上级更浅一档；产品的 `--term-faint` 在 Bone 上 13px 的字只有 3.6:1，所以用 `--term-muted`）：对话（Recent、Chats、Messages）写 workspace，再写 Running、Needs you（`--term-waiting-text`）或时间，状态读侧栏那一套（`nodeAttention` 的 waiting、`nodeOpenState` 的 streaming；Recent 的一行是一个 thread，像侧栏折起的 thread 一样算上分支），先 Needs you 后 Running，其余写时间；页面写 Page，任务写多久跑一次；This chat、Workspaces、Settings 照旧。**快捷键**：命令自己的键一直显示；⌘1–9 平时不显示，打了字以后按住 ⌘ 或 Ctrl 时写在前九行的行尾、代替原来的字，松开或窗口失焦就收回（line 663 的后一种）。**Messages**：标题仍是「Messages · N chats」；每个对话一行、两排、只选中一次：上一排是「上级 / 上级 / 名字」（上级 `--term-muted`，太长时先缩上级，名字最后才截）加 workspace 和状态或时间，下一排是一句命中的话（后端给的最多三句里关键词最靠前的一句），右边「+N more」（总数减 1，为 0 不写）；Enter 和点击直接到那一句。**最后一行「Start “…”」**：打了字就在，固定在列表下面，列表在它上面 18px 渐隐；动作是把这些字放进 Home 的输入框、不发送（原来的 New thread 兜底），没有当前 workspace 时不出。搜索还没回来、列表里只有它时，它不带选中的底色，Enter 不触发，点击仍然可以。什么都没搜到时照旧是「Use it anyway」标题，下面 Start 和 Ask Michi。**手机**：对话的行不写上级和 workspace，行高 46，输入框高 54，容器照旧。取代：line 762「⌘K 的提示符仍是强调色」（只取代 ⌘K）；2026-12-22「⌘K 拿这句话开始：不要」；本表「⌘K 找得到什么」里页面和任务的行尾 | UX-IA-05、UX-LR-02、UX-VS-07 | 已定（owner 2026-12-23）、已实现 |
| Michi 面板顶上（owner 2026-12-23 13:49，`mocks/michi-k/` 的 `#p2`：「2 合成一行」） | 只有一行：标志、名字（14/600）、Chat、Today、状态的字、⋯、×。**桌面停靠时**这一行高 44，画在顶栏里面板那一列上（`data-companion-caption-host`），面板内容从顶栏下面开始，原来 36 的标签行没有了；它仍算面板的一部分（焦点和指针在里面算在面板里：Esc、⌘W、归还焦点都认它）。没有那一列时（窄窗口、手机）同一行画在面板自己里面。行下面不画线。**标志**是 `CompanionGlyph` 的形状、26，眼睛用底色画在上面（`CompanionFace`），代替原来的点：平时不动；工作中眼睛左右看（2.4s 一个来回，减弱动效时不动、停在看向一边）；连不上时闭眼、身子压扁一点；Off 时用 `--term-faint`。读屏的状态句照旧。**标签** 13，没有下划线：选中的 `--term-fg`、500，没选中的 `--term-muted`；标签的宽度一直按 500 留好，选中时别的东西不挪（ST-23）；键盘操作不变。标签后面的数字是强调色的字，没有底：Chat 是新消息数，Today 是等你的条数（`waiting.length`，看过还没处理的也算）。**「Needs you (N)」按钮去掉**，由 Today 后面的数字代替。**状态的字**照 line 173：平时没有；工作中「Checking in… · Stop」；连不上「Can’t check mail ›」；放不下时先截状态，再截名字，标签不截。**顶栏右边那一组**（Temporary、新 pane、Artifacts、页面的按钮、更新提示等）在面板停靠时整组移到面板那一列的左边，和面板关着时一样贴着最右的 pane，最右 pane 的标题照旧给它让位（`captionFade.ts`）；Michi 按钮这时不显示，× 在它的位置；关上以后按钮回来，焦点还给它（从别处打开的，焦点仍回原处）。⌘J 照旧。**手机**：一行高 46，⋯ 和 × 各 40；有要说的状态（Stop、连不上、Off）时在名字下面多一小行，名字和标签不缩；只是在工作时不写字（line 173）；手机顶栏的 Michi 按钮照旧。面板仍是平的，左边和底边的线不变（line 749）。取代：标签下面的下划线和那一行 36 的标签栏；标签上的数字药丸；line 173 里的「点」 | UX-ST-01、UX-ST-02、UX-VS-07 | 已定（owner 2026-12-23）、已实现 |
| 页面底部的一行输入框 | 每个 Page 底部固定一行输入框，提示语「Say what to change」，和正文一样宽、左右对齐。样子取对话输入框的：同一个底色（`--term-composer-bg`）、边框和阴影，左边是灰色的 `›_`（`--term-faint`，光标在里面时变成文字色），右边是 30px 的发送按钮（`.t-action-btn.is-primary`，和对话输入框的 Send 是同一套）。只有一行纯文本，没有附件、模型和 @。按 Enter 或点发送，这句话交给 Michi 面板直接发出，说的是整页（面板里写「Targeting: 页面标题」，不带 block），然后输入框清空并让出焦点；空的不发，输入法选字的那一下 Enter 不发。页面在它下面滚动，快到输入框时渐隐到页面的底色；页面底部照旧留 120px（手机再加安全区），最后一块不会被挡住，内容不满一屏时输入框也在最下面。不显示：页面只读（workspace 已归档、连接断开、还没读到）；Michi 关着，或这个 backend 没有 Michi；远程机器上的页面（⌘J 面板读不到远程页面，见 UX-IA-10 的差距，所以不给这个入口，也没有另写原因）；All tasks、Overview、workspace 首页和 Page settings。手机同桌面，只有这几处不同：输入框高 52px、发送按钮 40px；输入的字至少 16px；键盘弹起时输入框升到键盘上面（`useKeyboardLift`，和手机对话输入框用同一个读数），底部一直留安全区，发送后键盘收起。组件是 `AskBar`（`frontend/src/components/terminal/AskBar.tsx`），提示语、读屏名称和发送都是参数，Scheduled 页以后用同一个 | UX-IA-10、UX-VS-07 | 已定（owner 2026-12-23）、已实现 |
| 点开一个任务 | 不再弹窗。桌面：任务在 Scheduled 页右边的一格里打开，宽 560px，左边一条 1px 的线（`--term-pane-line`，和 pane 之间那条同色）；列表留在左边、变窄，打开的那一行有底色（`--term-fg` 6%）。这一格从上到下：右上角一排图标（铅笔是 Edit、运行或 Stop run、开关、⋯、关闭）；任务名 22px / 600；一行什么时候跑（「Every hour · in 24m」，没有下一次时写原因：Paused、Workspace archived 等）；提示词（长的在自己那几行里滚动）；Runs，每次带结果；Details 折叠行（下一次运行的日期和各项设置）。上次的错误（`lastError`）、只在 Scheduled 显示的任务保留多少次运行的说明、Stop run、运行被拦住时的提示都留着；Delete 在 ⋯ 里。一次运行在哪打开不变。从侧栏、对话里的回执、运行页、⌘K 进来的都落在这一格。打开时焦点进这一格；Esc 和 × 关闭，焦点回到列表里那一行（正在输入框里打字、菜单或弹窗开着时 Esc 不关它）。页面宽度不到 920px 时（窗口窄，或 Michi 面板停靠在旁边）点开任务仍用原来的弹窗：920 = 列表 360 + 这一格 560，列表再窄，任务名就只剩十来个字母。已经在这一格里打开的任务不会变成弹窗：页面在它下面变窄时（在它底部那一行说完话，Michi 面板停靠到旁边），这一格占掉列表的位置，× 回到列表，地方够了列表再回到左边；弹窗会盖住面板和面板里的确认卡。手机：任务占整屏，顶栏的「<」回列表，没有关闭；动作排在提示词下面一排：运行、Edit、开关、⋯。另外，窄列表里一行的时间放不下时换到第二行，不再压到运行按钮上（行里别的不变）。取代原来的任务详情弹窗（只在窄页面保留） | UX-IA-01、UX-PD-02 | 已定（owner 2026-12-23）、已实现 |
| 改一个任务 | 打开的任务那一格底部固定一行输入框（`AskBar`），提示语「Change when or what」。这句话交给 Michi 面板直接发出。面板的请求只带得了页面或 block，带不了任务，所以发出的话前面写明任务名和 id（「Change the scheduled job “名字” (job id …): 你写的话」），Michi 靠它知道改哪个。改动照旧先过 Michi 自己的确认卡（`update_scheduled_job`），这一行不直接存任何东西。Edit 表单从铅笔和 ⋯ 进，样子见下一行。不显示这一行、只留 Edit：Michi 关着，或这个 backend 没有 Michi；远程机器上的任务（Michi 只改这台电脑上的任务）。窄页面的弹窗里没有这一行。手机同桌面，键盘弹起时这一行升到键盘上面 | UX-IA-10、UX-VS-07 | 已定（owner 2026-12-23）、已实现 |
| 任务的表单（Edit、New job、复制） | 两栏，宽 980：左边名字和占满高度的 prompt，右边是时间和全部设置，一屏放得下，不用滚动；窄窗口和手机变成一列：名字、prompt、时间、设置。Daily、Weekdays、Weekly 合成一排星期按钮，时间写 24 小时制；选项的说明只在菜单里出现；Unattended 固定的三项留在原位、不能点。Notify 仍是勾选框，按 Save 才生效。取代 2026-12-23「Edit 表单不变」（mock `mocks/sched-edit/` 的 B） | UX-VS-01、UX-VS-07 | 已定（owner 2027-01-01）、已实现（`ScheduledJobEditor.tsx`） |
| 新建任务 | Scheduled 页底部固定一行输入框（`AskBar`），提示语「What should run, and when?」，和列表一样宽；列表在它下面滚动，底部留出它的位置。它取代页头的「Create with agent」和「New job」两个按钮，发出的方式和原来的 Create with agent 一样：这句话交给 Michi 面板直接发出，新任务默认放进 New job 预选的那个 workspace。New job 表单从 ⌘K 的「New scheduled job」打开（Actions 一组）。没有这一行、New job 仍在页头：Michi 关着，这个 backend 没有 Michi，这台电脑没有能排任务的 workspace，或这个服务器不跑定时任务（Michi 只在这台电脑上建任务）。还没有任务时，空状态的图标和那句话照旧，按钮按同一条：有底部这一行就不放按钮。手机同桌面，键盘弹起时这一行升到键盘上面 | UX-IA-10、UX-VS-07 | 已定（owner 2026-12-23）、已实现 |

2026-12-23 owner 定了第 9 步「手机」：「手机直接按照电脑的版本做就行了」。mock 在 `mocks/michi-phone/`。颜色、字重、线的粗细、大小写、按钮的顺序和轻重、一屏有哪几段、文字，手机和桌面一样；下表写手机留着什么，和这一步改了什么：

| 待定项 | 决定 | 涉及 | 状态 |
|---|---|---|---|
| 手机留着什么 | 只留这几样：① 触摸高度：按钮和行保持手机的高度（原来 44 的仍是 44），桌面侧栏 34px 的行距和输入框 28px 的 chip 不搬到手机；② 输入框里打的字至少 16px（否则 iOS 会放大页面）；③ 手机没有悬停，桌面悬停才出现的东西（复制、重试、分支，行尾的开关和 ⋯）在手机上一直显示；④ 放不下两栏，桌面在旁边打开的东西在手机上占满整屏；⑤ 手机没有别的路可走的入口留着（抽屉里的「All N ›」，桌面用 ⌘O；抽屉自己的 Search 和 New thread；Pages 抽屉的 Overview）；⑥ 单独定过的留着：PhoneModelPicker（2026-12-22）、手机输入框的两行排法、首页输入框里的提示。手机布局的条件仍是 `@media (max-width: 700px), (pointer: coarse) and (max-height: 500px)`，对应 `usePhoneLayout()`。不再为了恢复旧样子加 `usePhoneLayout()` 分支或只给手机的 CSS | UX-VS-07、UX-PD-03 | 已定（owner 2026-12-23） |
| 最小的字和全大写 | 手机最小的字 13px，和桌面一样：`mobile.css` 里把四个小档钉回 12px 的规则删了。手机字号档（小 / 中 / 大）跟着走，每一档的每一级都不小于 13：小、中两档的界面字就是桌面的那套；大档从 `--fs-md` 起各加 1px（13 / 13 / 13 / 14 / 14 / 15 / 17 / 19）；副标题和抽屉标签（`--pt-sub`、`--pt-tab`）12 → 13；抽屉里的小字三档都是 13（大档的 `--fs-sm` 14），正文那几级不变。没有东西全大写：顶栏的「Pages」、Today 的「On your plate」、Settings 和 Workspaces 手机列表的分组标题都是句首大写、不加字距、13px、500、`--term-muted`（带状态的颜色照旧；抽屉和弹窗的标题同一天晚些改为 16px、600、正文色）；文件类型标签（MARKDOWN、PAGE）是数据，和桌面一样仍大写。pane 标题和 Michi 面板的名字在手机上也是 14px、600。取代 2026-11-29、2026-12-08「手机最小的字 12」、2026-12-13「界面字号下限」在手机上的部分，以及 2026-12-23 颜色和字一表里「手机钉回 12px」「手机保持全大写」的说法 | UX-VS-07 | 已定（owner 2026-12-23）、已实现 |
| 主按钮 | 手机的主按钮和桌面同一个：正文色做底、页面底色做字（`--term-primary-btn-*`），不用强调色；`index.css` 里手机条件下把强调色放回去的规则删了。`<Button variant="primary">`、输入框和页面底部那一行的 Send、Apply、便签的 Send、Settings 预览里的 Send 一起变。Stop、危险按钮、开着的开关、计数照旧。取代 2026-12-13「手机主按钮用强调色」和 2026-12-23 颜色和字一表里「手机布局的主按钮暂时仍是强调色」 | UX-VS-07 | 已定（owner 2026-12-23）、已实现 |
| 抽屉和顶栏 | 没读的对话标题在抽屉里也是 500（原来 600）。抽屉顶上那排标签选中时本来就是 `--term-alt` 底、`--term-fg` 字，不用强调色，没有改。行高、「Workspaces … All N ›」那一行、抽屉自己的 Search 和 New thread 属于上面「手机留着什么」。图标的颜色见「列表的标题和加号」那一行，抽屉里的行见下一行 | UX-VS-07、UX-AT-03 | 已定（owner 2026-12-23）、已实现 |
| 抽屉里的行 | 和桌面一样（2026-12-23 排版一表「桌面侧栏的字从哪开始」）：workspace 名、对话标题、Recent 的小标题和标题都从 x=12 开始，底色块从 x=4 开始；workspace 名前没有文件夹图标，名字 13px、`--term-muted`；「Earlier · N」和「Scheduled」的 `›` 在文字后面；置顶星星在标题行末尾。原来是文件夹图标、标题在 31（Recent 24）、星星在左边空处。每行仍是 44px 的触摸高度；手机没有悬停，workspace 名后面的 `›` 和 + 一直显示。桌面和抽屉用同一份 `sidebarRowGeom()`，不再各有一份 | UX-VS-02、UX-VS-07 | 已定（owner 2026-12-23「手机直接按照电脑的版本做就行了」）、已实现 |
| 抽屉里的分支 | 抽屉不列分支：每个对话只占一条，没有 `›`，当前对话也不自己展开；桌面上展开着的，抽屉里也不展开（`sidebarExpanded` 里对话那一部分，抽屉不读也不写）。点一条打开这个对话的开头，分支从对话顶上的标题菜单去。这一条替它的分支说话：任何一个分支没读、在跑、Needs you、Failed 都画在这一条上，读屏的名字带「N branches」；正在看的是分支时，标出它所属的对话。取代 ST-36 原来的抽屉规则（2026-11-15：当前对话自己展开，所有分支只缩一级，行尾 40×40 的 `›`），和 owner 2026-12-08 说的「手机版的 side panel 不再显示树结构」一致 | UX-VS-02、UX-PD-03 | 已定（owner 2026-12-23）、已实现 |
| 标题菜单里的分支 | 点对话顶上的标题打开的那张列表，现在是手机上唯一列分支的地方，所以每一条说自己的状态（不替下面的分支说），规则、词和颜色同桌面的分支行：没读是标题前 6px 的绿点加 500 的标题，等你是「Needs you」，要重新登录是「Paused」，失败是「Failed」（看过或过了时限就不再说，不再另有红点），在跑是标题后面转的点；读屏的名字里带同样的词。正在看的那条不算没读。别的分支在等你时，关着的标题后面那个 `⌄` 变成 `--term-waiting-text`，读屏多一句「another conversation needs you」。长按一条打开它自己的菜单（Open、Rename、Pin、Branch、Extract、Trim、Archive、Delete，没有 Select），原来在抽屉的分支行上；树以外的 pane 仍是 Close、Close others | UX-AT-03、UX-AT-04、UX-PD-03 | 已定（状态 owner 2026-12-08，菜单随抽屉去掉分支移过来）、已实现 |
| Page 的面包屑 | 手机上打开一个 Page 时，顶栏只写这一页的名字，不写「Pages › workspace ›」：右边有三个按钮时名字被挤得只剩一个字。名字仍是标题那一档（600），太长时省略，完整的名字在下面的大标题里；页面还没报出名字时先写「Pages」，顶栏不会空着。Pages 的 Overview（「Pages」）和 workspace 首页（「Pages › workspace」）不变；桌面的面包屑不变 | UX-IA-01 | 已定（owner 2026-12-23）、已实现 |
| 批准按钮的触摸高度 | 保持 40px（`--btn-decision-h`，ST-21），不抬到 44：owner 2026-12-23 选了不改 | UX-AG-02 | 已定（owner 2026-12-23），不用改 |

2026-12-23 owner 看完弹窗和 Workspaces 页面的 mock（`mocks/michi-modal/`，每个单独选）后定了下表。桌面和手机一样，例外写在行里：

| 待定项 | 决定 | 涉及 | 状态 |
|---|---|---|---|
| 弹窗和抽屉的标题 | 16px、600、正文色（`--term-fg`），从左边 20px 开始；没有 `▸`、图标、强调色或危险色，标题下面没有线；右上角 × 32px（手机 44px）。例外：Bot 的表单标题前留着它的头像。所有带标题的 ModalShell 和 DrawerShell 都一样。取代 2026-12-22「弹窗标题的强调色照旧」 | UX-VS-07 | 已定（owner 2026-12-23「正文色」）、已实现 |
| 弹窗的玻璃 | 留着：底色、模糊、Black 抬亮一档都不变。弹窗里的填色都是半透明的（正文色 6%），玻璃从填色下面透出来 | UX-VS-02 | 已定（owner 2026-12-23「把玻璃效果都给我去了」指 mock 里漏画，不许去掉） |
| Pages（页面选择） | 选 B：⌘K 的样子加预览。宽 960，左边 400 是列表（分组标题、一行一个、类型只在不是普通 page 时写、时间对齐成一列），右边是选中那一页的标题、一行说明和内容；文件名和 notes 数只在预览里写。没有标题栏、图标、计数、×、按键提示。打开就能打字。没有匹配、出错、还没有 page 时只剩一栏。手机一栏，没有预览 | UX-VS-01 | 已定（owner 2026-12-23「B 加预览」）、已实现 |
| Move thread | 宽 480，和 ⌘K 同一个样子；标题并进输入框的提示语（Move “名字” to…），行尾是那个 workspace 上次用的时间 | UX-VS-01 | 已定（owner 2026-12-23）、已实现 |
| New workspace、New page、页面的改名和移动 | 同一种行（`ui/FormRows`）：左边 88px 灰色标签，右边 36 高的填色框（手机 44），没有边框；菜单都用 `MenuField`，不用浏览器自带的下拉框。New workspace 仍是 Name、Machine、Folders 三行，去掉 `▸`、`›_`、横线、按键提示和 Folders 下面的说明。New page 的 Name 在第一行，「Keep up to date from threads」是开关，按 Create 才生效（开关一动就生效这条规则的唯一例外） | UX-VS-01 | 已定（owner 2026-12-23）、已实现 |
| 确认框 | 宽 400：标题就是问题（Delete “名字”?），正文一句后果（Its 465 threads go to Trash. You can restore them.），然后 Cancel 和动作；没有 ×。Esc 和点外面仍是取消。所有 `confirmDialog` 都这样写 | UX-CT-01 | 已定（owner 2026-12-23）、已实现 |
| 表格放大 | 标题 Table，右边 Copy、Download、× 三个图标；没有外框和竖线，行之间一条 1px 线，列头灰 | UX-VS-01 | 已定（owner 2026-12-23）、已实现 |
| Export | 宽 560，Save as… 在标题那一行，底下的按钮条和 Close 去掉；预览第一块是对话名和一行说明。存出的文件不变 | UX-VS-01 | 已定（owner 2026-12-23）、已实现 |
| 页面的名字和返回 | Workspaces 列表和 workspace 页：名字只写一次，写在页面里，不写在顶栏；返回只有一个，桌面是顶栏的「Workspaces」，手机是顶栏的 ‹。Scheduled 的顶栏没改 | UX-VS-01 | 已定（owner 2026-12-23「两个Workspace」「出现了两层返回」）、已实现 |
| Workspaces 列表 | 一行一个，不是卡片也不是表格：首字母方块（workspace 的颜色调淡）、名字、下面一行灰字是最近的对话（搜索时写为什么命中），右边是状态（Needs you 压过 Running，再是 Failed）和时间。置顶的在最前，没有小标题；按 Last used 或 Name 排；Archived N 在最后就地展开。手机同一种行，状态只画点 | UX-VS-01 | 已定（owner 2026-12-23「B2的主界面」）、已实现 |
| Workspace 页 | 左边一栏：名字、输入框、Threads / Pages（或 Artifacts）/ Digests、正在跑和等你的对话做成卡片（最多 4 张，列表里不重复），下面按 Pinned / Today / Yesterday / Earlier 分组，一行是标题加一句最近结果。右边一栏三张卡片：Instructions、Folders、Workspace（改名、归档、删除），滚动时留在原位；放不下两栏时和手机一样，三张卡片进 Settings 标签。卡片只有填色，没有边框和阴影。选择对话时只有一条操作条，侧栏不再另出一条 | UX-VS-01 | 已定（owner 2026-12-23「B2的主界面+ B1的右侧设计」「Workspace的设置」不能少）、已实现 |

2026-12-24 owner 定了第 10 步「对话里的模块」（mock `mocks/michi-cards/`，22 题逐个选）。对话里要你回答的卡片、workflow、agent 和命令都用步骤卡（`StepsCard`）那一套：灰底、没有框、状态用行首的记号说。桌面和手机一样，手机只留触摸高度。表里的灰底是 `--term-alt`、`--ui-radius`、内边距 14 / 16，填色是 `--term-field`（深色主题比灰底再亮一档，浅色主题是 `--term-surface`）；灰底和行的共用实现是 `WorkRow.tsx/.css`（`.chat-ground`、`WorkRow`、`WorkFold`），灰底在 pane 里画的是同一个颜色的半透明墨（`--term-user-bubble-alt`），所以跟着不在焦点的 pane 一起沉（owner 2026-11-17）；记号是 16px 一格：做完灰勾、在跑 `--term-run` 的静止的点（和步骤卡一样，一张卡里不转好几个圈）、等你 `--term-waiting` 的点、没开始空圈、失败 `--term-danger-text` 的叉。侧边栏（Background work）不在这张表里，见下一张。

| 待定项 | 决定 | 涉及 | 状态 |
|---|---|---|---|
| 要你回答的卡片，外框 | 灰底，没有框。取代 2026-11-25「方框加左边黄条」（TK-05 的条、kicker、右上角的 Needs you 牌子都去掉）：标题前不画记号，标题和内容都从卡片左边的内边距开始，读屏仍读「Needs you」；标题 14 / 600。黄点只用来在几行里指出等你的那一行，整张卡片都在等你时不画；权限条、workflow 和 multi-model 的卡片头、委派策略卡、右上角通知也一样。取代 2026-12-24 的「标题前黄点、内容左 24」。没发出去的回答仍有黄色记号，已回答、已跳过的不变。`show_blocks` 的 form、poll、choice 和 `ask_user` 是同一个外框 | UX-AG-03、UX-VS-07 | 已定（owner 2027-01-01）、已实现 |
| 定时任务的批准卡片（新建、运行、删除） | 只写和默认不同的设置；权限和 workspace 总是写。顺序：时间一行（每天写「Every day 09:00」，不是每天才画星期条；时区和这台电脑不同才写；首次运行是灰字）、小牌子、prompt（先露三行，空行不算）、按钮。间距 12。取代「每个设置一个牌子」 | UX-AG-03 | 已定（owner 2027-01-01）、已实现（`ApprovalBody.tsx`、`scheduledJobTools.ts`） |
| 选项 | 每个选项一格填色，没有边框，前面仍是方的或圆的勾选框（选中时强调色）；选中的字 500。「Other…」没有填色和虚线，单独剩一格时占满一行。列数照旧由 `cardTiles` 定（窄于 600px 一列，每格至少约 250px），短选项也排成等宽的格 | UX-VS-07 | 已定（owner 2026-12-24）、已实现 |
| 填写的地方 | 下拉、输入框、日期、数字没有边框，只有填色，高 36（手机 44，字 16）；标签在上面，13、400、`--term-muted`，说明在下面。卡片不窄于 560px 时排两列，多行文字、多选占满一行，剩单独一格时也占满。滑块的轨道和圆点用 `--term-fg`，不用强调色。勾选框仍是强调色 | UX-VS-07 | 已定（owner 2026-12-24）、已实现 |
| 提交的按钮 | 位置不变：Skip 和主按钮在右下角，主按钮在最右 | UX-AG-02 | 已定（owner 2026-12-24），不用改 |
| 提问卡的快捷键提示 | 去掉「↑↓ Move · 1–3 Pick · ↵ Send」这一行，按键照样能用。Other… 的位置、Waiting for you、Used AskUserQuestion 暂时不改 | UX-VS-07 | 已定（owner 2026-12-24）、已实现 |
| 答完以后 | 灰底，答案都列着：第一行灰勾、标题（600）、右边时间；下面是「标签 → 答案」，卡片不窄于 560px 时两列。只有一个答案的（choice、poll、ask_user）是灰底里的一行：灰勾、问题 → 答案、时间。取代「一行 40px 带框」 | UX-PD-01 | 已定（owner 2026-12-24）、已实现 |
| 数字（stat） | 没有框，占满一行、等宽分列（最多 4 列，窄时换行）：标签 13 灰，数字 20 / 500，变化写在数字后面、13 灰，不用颜色也不带箭头图标的颜色；小折线用 `--term-muted` | UX-VS-05、UX-VS-07 | 已定（owner 2026-12-24）、已实现 |
| 图表 | 第一组数据用强调色，第二组 `--term-line-s`；三组以上仍用 `--term-chart-*`。标题 13 / 500 灰，图例在标题那一行右边；柱上直接写数字（放得下时），没有虚线网格，只有底下一条线 | UX-VS-05 | 已定（owner 2026-12-24）、已实现 |
| 别的内容块（keyvalue、progress、milestones、pros-cons、leaderboard 等） | 每块一个灰底，块之间 10。标题 13 / 500 灰，内容 14 / 400，没有等宽字、彩色上边线和行线：进度是 4px 的灰轨道和 `--term-fg` 的条，数字写在标题那一行右边；milestones 是步骤的行（勾或空圈、名字、右边日期）；pros、cons 前面是灰的 +、−；leaderboard 是名字、灰条、数字。只改对话里的样子，Pages 里不变 | UX-VS-07 | 已定（owner 2026-12-24）、已实现 |
| 下一步（actions） | 一排按钮，没有卡片：第一个是主按钮，其余次按钮，放不下时换行；点了就发。没有 Skip，也没有「Next step」和 Needs you：发了别的消息就算不选，对话也不算在等你（Home、Today、侧栏、通知都不算；自动继续和 Michi 自己的跟进仍然不替你选）。按钮带的那句话和字不一样时，悬停或长按能看到全文 | UX-AG-02 | 已定（owner 2026-12-24）、已实现 |
| 开始前的计划（workflow plan） | 灰底，标题前不画黄点（取代 2026-12-24 的黄点，同「要你回答的卡片，外框」），按下 Start 后是空圈；每一步一行空圈、写做什么，右边灰字是模型，点了换；底下 Start（主）、Cancel（次），最右小字 View script | UX-AG-05 | 已定（owner 2026-12-24，标题 2027-01-01）、已实现 |
| 跑着的 workflow | 灰底：第一行 workflow 图标、名字（600）、右边总时间；每个阶段一行：记号、名字、时间，正在做的那一步第二行写现在在做什么（一行，13 灰）。没有描述、彩色进度条、等宽的「现在」一条、runtime 圆点、tokens 和「Started from」：这些在侧边栏。卡片就代表那次调用，不再有「Used run_workflow」一行（计划也一样） | UX-AG-03、UX-PD-01 | 已定（owner 2026-12-24）、已实现 |
| workflow 中途要你批准 | 按钮在对话底部，和批准一条命令是同一个位置、同一种条，写明是哪个 workflow；卡片里那一步是黄点，第二行黄字「Waiting for you: …」。这个对话自己的批准先出，然后按等的时间排。左侧栏那一行同时写 Needs you | UX-AG-02、UX-AG-04 | 已定（owner 2026-12-24）、已实现 |
| workflow 跑完 | 一行：灰勾（失败是红叉）、名字、灰字结果（「14 files, not applied yet」）、时间、›。没有方块图标和竖线。两个以上仍合成一行计数 | UX-PD-01 | 已定（owner 2026-12-24）、已实现 |
| 几个 agent 和后台命令 | 合成一张灰底：每个 agent、每条命令一行：记号、名字、时间，在跑的第二行写现在在做什么，失败的第二行红字写原因。取代三种样子的三行（「Started N agents」「Subagents … Details」、命令那一行）。全部做完时照 2026-12-15：收成 meta 行里的「◇ N agents」 | UX-AG-03、UX-PD-01 | 已定（owner 2026-12-24）、已实现 |
| 点开这些行 | 在对话里原地展开，不开侧边栏：agent 是最近三步或结果，workflow 的阶段是里面的 agent 和结果，跑完的 workflow 是改动和 Apply。侧边栏仍从顶上的徽章打开，展开的最后有一个小字「View details」（原「Open in Background work」，owner 2026-12-28 改） | UX-PD-01 | 已定（owner 2026-12-24）、已实现 |
| 白色主题「正在跑」的颜色 | Bone 的 `--term-run` 从砖红改成蓝灰（`#4a5f86`，底 `#e9eef5`，比 White 的 `#3e5c84` 略蓝，蓝黄色盲也能和完成的绿分开）：砖红的点和失败的红叉太像 | TK-05 | 已定（owner 2026-12-24）、已实现 |

2026-12-26 owner 看完「席位」的可点 mock 后定了下表（「那么帮我开始并行实现」），取代上表里同一处的样子；没写到的照旧。共用实现是 `Seat.tsx/.css`：谁、名字、时间，状态固定在右上角，第二行写现在在做什么、在等什么或为什么失败。

| 待定项 | 决定 | 涉及 | 状态 |
|---|---|---|---|
| 状态记号的位置 | 从行首移到右边：agent、模型、workflow 的步骤和 `StepsCard` 的步骤都在右边同一列；左边是小脸或模型头像 | UX-VS-01、UX-VS-02 | 已定（owner 2026-12-26）、已实现 |
| 几个 agent 和后台命令 | 一个一席，两列，窄时一列；回合在等的 agent（wait、同步 Agent）也在卡里，不再是步骤里的几行（owner 2026-12-28），只跟着启动它的那条回复；多于 6 个时没做完的最多 6 席，做完的收成一行灰色小脸，点开全部显示；只有一个时没有内层的底。全部做完时 meta 行的「◇」换成小脸，点了仍开 Background work | UX-AG-03、UX-PD-01 | 已定（owner 2026-12-26）、已实现 |
| workflow 的计划和运行 | 一个阶段一列，不再一个阶段一行；超过 4 列时收起做完的和还没开始的阶段；一个阶段多于 4 个 agent 时是一格小脸。窄时一个阶段一行。跑完仍是一行 | UX-AG-05、UX-PD-01 | 已定（owner 2026-12-26）、已实现 |
| 收起跑着的 workflow 卡 | 标题行整行可点，行尾 › 转 90°（和别的折叠行一样），默认展开；收起后是一行：名字、做完几个 agent、总时间，等你时下面留一行「Waiting for you: …」。自己打开的那一席（失败、等你）手动关掉后，切走再回来仍是关的 | UX-PD-01 | 已定（owner 2026-12-30「Workflow无法收回」）、已实现 |
| 同时开几个 | 同一排只开一个，开另一个时前一个收起；不同排可以都开着 | UX-PD-01 | 已定（owner 2026-12-26）、已实现 |
| 多模型和 Compare | 从选模型到出答案是同一席；答案先显示最多 4 行，原地看全文；点卡片不再打开 Background work，那是展开后的一个链接。抽屉里的样子不变 | UX-PD-01 | 已定（owner 2026-12-26）、已实现 |
| 对话里卡片的宽度 | 打开的步骤卡和别的卡片一样宽，都和正文列左右对齐，图标和字收进灰底里；取代原来左右各伸出 8px（宽松密度左边 32px）。只有一席时，状态记号离右边 24px，和步骤、多席时同一列 | UX-VS-02 | 已定（owner 2026-12-28「卡片大小没有统一」）、已实现 |
| 打开的步骤卡写什么 | 标题行只留时间；整轮做了什么、几个失败只在折起时写。打开后失败数是灰字，写在出错的那一步的时间前面，一起做完的几步共用时只写一次。「Ran N commands」那一行没有图标，字号和步骤一样（mock `mocks/step-card-info/` 选 A） | UX-VS-02、UX-PD-01 | 已定（owner 2026-12-28「信息是不是没有统一或者过多」）、已实现 |
| 展开步骤的工具记录 | 短的按内容高度展开，长的在卡里滚；桌面约 5 行，手机约 3 行。展开单条输出也用同一高度。点开的标题、耗时和状态记号留在原位；向上翻时停在所读的记录，滑到底后继续跟随。页脚不显示失败入口、回到最新或条数 | UX-PD-01、UX-AG-02 | 已定（owner 2026-12-28「OK就这么做」，mock `step-window`） |
| 展开一席后的按钮 | 打开抽屉的小字叫「View details」，agent、命令、workflow、多模型都一样；agent 那一席只有 Stop 和它，「Open as chat」只在抽屉里 | UX-CT-01、UX-PD-01 | 已定（owner 2026-12-28「直接view details 然后open as chat不要」）、已实现 |
| Codex 的思考概要 | 展开的步骤和工具行里，它是一行思考，不是下面几行的小标题：从工具名那一列开始，不和步骤标题同一条线；13px、400、`--term-mid`，行距和工具行一样，前面没有图标。连续几条仍合成一行，用 · 隔开。取代 2026-11-17 的「概要当小标题」（mock `mocks/step-heading-align/` 的 C） | UX-VS-01、UX-VS-02 | 已定（owner 2026-12-28）、已实现 |
| 改动清单和派活规则 | 「N files changed」照旧默认收起，打开后每个文件有加减行数和五格条，6 个以上收成「N more」；派活规则一条一席，点开看何时用、权限和改了什么 | UX-PD-01 | 已定（owner 2026-12-26）、已实现 |

2026-12-31 owner 把 Settings 的灰底和填色用到所有页面（mock 和逐页对照在 `mocks/bot-settings-v2/`）：公共控件、Bots、聊天、面板、Pages、Scheduled 和首次启动。

| 待定项 | 决定 | 涉及 | 状态 |
|---|---|---|---|
| 底色和控件 | 一组内容是一块灰底（`--ui-ground`，正文色 6%），按钮、输入框、下拉、分段选择、搜索框只有填色（`--ui-fill` 10%，指着时 `--ui-fill-hover` 15%），都没有边框；圆角 `--ui-radius` | UX-VS-02、UX-VS-07 | 已定（owner 2026-12-31）、已实现 |
| 线 | 行和行之间、标题下面、页脚上面都不画线，用空白分开。只留 pane 和左右两栏之间的 1px（`--term-pane-line`）和表格线 | UX-VS-02 | 已定（owner 2026-12-31）、已实现 |
| 选中和状态 | 选中只加深填色或用强调色的底，不用左边的竖条或外框；等你、出错用字和图标说 | UX-VS-07、UX-AT-04 | 已定（owner 2026-12-31）、已实现 |
| 照旧的 | Map 的卡片、Home 的推荐卡片、Background work 抽屉里的多模型、代码块、浮层（菜单、提示、toast） | UX-VS-07 | 已定（owner 2026-12-31）、保持现状 |

2027-01-01 owner 看完 File pane 的 mock（`mocks/file-pane/`，A 现状、B 一个标题、C 一行工具条）后选 B，定了下表：

| 待定项 | 决定 | 涉及 | 状态 |
|---|---|---|---|
| File pane 的标题 | 只有 pane 标题这一行：图标、文件名、文件夹（从左边截断）、有渲染视图时的 `</>`；内容从标题下面开始，没有路径行和页脚。对文件做的事在 ⋯ 和右键菜单里，行数、大小、时间写在菜单最下面；手机在标题菜单的最上面 | UX-PD-01、UX-CT-01 | 已定（owner 2027-01-01）、已实现（`filePaneBar.ts`、`FileBarParts.tsx`） |
| 文件在磁盘上改了 | 自动重读，正在看的那一行不动，改了的地方染色一会儿，标题写几秒「Updated」。选中文字或写评论时不换，写「Updated · Reload」，写完自动换。删掉的文件内容留着，名字划掉，写「Deleted」。取代「不自动替换，点 Changed on disk 才刷新」 | UX-ST-01 | 已定（owner 2027-01-01）、已实现（`FilePane.tsx`、`filePlace.ts`） |
| 源码折不折行 | 跟 Review 的折行设置，在 File 的菜单里也能改，改的是同一个设置 | UX-IA-06 | 已定（owner 2027-01-01）、已实现 |
| 标出 agent 改过的行 | 不做 | UX-PD-01 | 以后再说（owner 2027-01-01） |
| Files 面板里的预览 | 和 File pane 是同一个内容区（`FileFrame.tsx`），上面一行是文件名、`</>` 和 ⋯；不自动重读，用 Reload | UX-IA-02 | 已定（owner 2027-01-01）、已实现 |
| 不是对话的 pane，标题前的记号 | 一个灰色图标，说它是什么；圆点只给对话，说它在做什么。取代「圆点加字符」两个记号 | UX-VS-07 | 已定（owner 2027-01-01）、已实现（`paneKindIcon.tsx`） |

2026-12-24 owner 定了 Background work 抽屉（mock `mocks/michi-agents/`）：少字、多图，能进到一个 agent 里看，能把它变成对话，看得到 workflow 的阶段，等你的在最上面。抽屉里最小 13px，颜色只表示状态，分组没有框。

| 待定项 | 决定 | 涉及 | 状态 |
|---|---|---|---|
| 列表 | 三段：Needs you 是卡片（问你的在前、等得最久的最前，然后是失败），按钮就在卡片上，点别处进到里面；Running 一项一行，workflow 那行有阶段条和「2 of 4」，超过 6 行收进「N more」，它启动的 Run 缩进在下面；做完的收成「✓ N done ›」，打开抽屉时还在跑的那些做完后留在原位。谁算 Needs you 只由 `state/needsYou.ts` 定 | UX-AT-03、UX-PD-01 | 已定（owner 2026-12-24）、已实现 |
| 点开一项 | 换成这一项自己的一页，左上「‹ All」回到列表原来的位置；workflow 里的 agent 再进一层。agent 是一段对话：任务、每一步、现在在做什么、结果、改动；workflow 是竖着的阶段，正在做的那个展开，一个 agent 一格。取代行内展开 | UX-PD-01、UX-IA-06 | 已定（owner 2026-12-24）、已实现 |
| 子代理改的文件谁合入 | 启动它的主 agent 看过后自己合入，人不用点。Agent Run 没有 Apply 和 Discard，也不因为有改动进 Needs you；里面照旧列出改了哪些文件。workflow 结束时自己应用，不变 | UX-AG-01、UX-AT-03 | 已定（owner 2026-12-26，重申 2026-11-25）、已实现 |
| 把 agent 变成对话 | 「Open as chat」，跑着时也有，失败的在卡片上就有；取代只在结束后有的「Continue as branch」。它成为原对话下的一个分支，第一条是它的任务，步骤实时出现；Enter 排队、Steer 立刻送给它，Stop 停它，结果仍回原对话。同一个 agent 只有一个这样的对话 | UX-AG-03 | 已定（owner 2026-12-24）、已实现 |
| agent 的样子 | 小脸（`BotFace`，由它的 Run id 生成）：抽屉里、它变成的对话在侧栏和 pane 标题前（代替圆点）都是同一张；workflow 阶段里的小脸用颜色说状态 | UX-VS-01 | 已定（owner 2026-12-24）、已实现 |
| 手机 | 同样几页占满屏幕，触摸高度 44，系统的返回退一层 | UX-IA-06 | 已定（owner 2026-12-24）、已实现 |

2026-12-24 owner 定了 Settings 的样子（mock `mocks/michi-settings/`）：灰底分组、没有框和线、少字，几页最上面有一张图。18 页、分组和顺序不变，设置、状态和搜索目标一个不少。手机同桌面，触摸高度 44，输入的字 16。

| 待定项 | 决定 | 涉及 | 状态 |
|---|---|---|---|
| Settings 的底色和线 | 窗口仍是 960×820 和它的玻璃（2026-12-21 不变）。一段的行放在一块灰底上（`--term-fg` 6%，半透明），没有边框；段和段之间空 32，行之间、导航和内容之间都不画线。输入框、下拉、分段选择、次按钮只有填色（10%），没有边框。取代 Settings 里用线分段和带框控件的旧样子 | UX-VS-02、UX-VS-07 | 已定（owner 2026-12-24）、已实现 |
| Settings 的字 | 页标题 16 / 600，在最上面一行；New skill、Add route 是同一行的次按钮，手机在抽屉的标题行。组标题仍是 13 / 500 `--term-muted`。行名 14 / 500，值 14 `--term-mid`，说明 13 `--term-muted`。只重复行名的说明删掉；写了后果、限制或为什么不能用的留着。组标题和第一行同名时只写一次（Delegation 的「Applies to」），取代「只有一行时才不重复」 | UX-CT-01、UX-VS-07 | 已定（owner 2026-12-24）、已实现 |
| Settings 的导航 | 选中的一项只换底色和字色，没有强调色和左边的竖条；搜索框只有填色。图标、Trash 和 Archived 的数字照旧。手机列表每行不再有 › | UX-VS-07 | 已定（owner 2026-12-24）、已实现 |
| Settings 里的强调色 | 开着的开关仍用强调色，危险按钮仍是危险色的字；滑块、选中的缩略图外框用 `--term-fg`。取代 2026-12-23「调色板怎么选」里选中框的颜色 | UX-VS-07 | 已定（owner 2026-12-24）、已实现 |
| Memory 停止学习 | 「Learn from conversations」下面一行等你色的字，右边开关旁是 Try again；原因和最后一次错误收在 Details 里，键盘和触摸都能打开。导航里 Memory 那一行有 7px 的等你色圆点（读屏读「learning stopped」），手机写「Learning stopped」 | UX-CT-03、TK-05 | 已定（owner 2026-12-24）、已实现 |
| Michi 页的图 | 第一块是 Michi 的脸、状态（20 / 600，`--fs-state`）、上次检查的时间和开关。Watching 是两列小格：图标、名字、选项按钮、开关；窄时一列，选项在格子下面展开 | UX-VS-01 | 已定（owner 2026-12-24）、已实现 |
| Memory、Skills、Delegation 最上面的图 | 一个大数字（32，`--fs-count`）、一条 12px 的分段条（从深到浅的正文色，不用别的颜色）和带数字的图例：Memory 按话题（最大的 5 个加 Other），整块点开就是 Your memories；Skills 按来源，还没答的 runtime 先占位写 …；Delegation 按 route，算 7 天，没有用量时不出 | UX-VS-05 | 已定（owner 2026-12-24）、已实现 |
| Routes 列表 | 对齐的几列：名字和什么时候用、模型头像加模型和 effort、7 天的小柱子和数字。取代箭头加带框的模型 chip。「Change with agent」是列表的最后一行 | UX-VS-07 | 已定（owner 2026-12-24）、已实现 |
| Workflows 的列表 | 最上面没有图，也不写上次跑得怎样：列表、点开的详情和它的步骤图都不写 Done / Failed，也没有 Open run。步骤是一行：头像加步骤名，中间 ›，轮到你是菱形，运行时才选 runtime 的仍是空圈。取代 2026-12-24 最上面每个 workflow 一条上次结果颜色的条 | UX-VS-05、UX-AG-05 | 已定（owner 2026-12-31「没必要显示最近的Workflow成功失败」）、已实现 |
| Appearance 的图 | Dim strength 旁边两块小 pane，第二块跟着数值变暗（和真的变暗同一个算法）；Pane width mode 从下拉改成三张图的单选组，选中的有 2px `--term-fg` 框，方向键能选，单页模式下不能用 | UX-VS-01 | 已定（owner 2026-12-24）、已实现 |
| 不加图的地方 | New chats、Permission mode、Each job runs in、Notify me、Open links in、Machines、Trash、Archived、Time 的总计、Density | UX-VS-01 | 已定（owner 2026-12-24），不做 |

2027-01-02 owner 看完「一个入口」的 mock（`mocks/one-entry/`）后定了下表（「那么就按照你的Mock改好了」）：

| 待定项 | 决定 | 涉及 | 状态 |
|---|---|---|---|
| 派 agent 的开关 | 四个变两个，都在 Settings › Agents 最上面：「Use agents」管 Agent Runs 和 workflow（server pref `enableAgentRuns`，`enableScriptWorkflows` 删掉，存着的值不再读），「Ask before multi-step work」就是原来的「Workflows need approval」。取代 2026-12-21 把它放在 Experimental。两个都只有 Michi 应用能改，因为前一个现在也打开 workflow | UX-SE-03、UX-SE-04 | 已定（owner 2027-01-02）、已实现 |
| Delegation 页 | 改名 Agents，一直列出，关着时只有两个开关；排在 Memory 和 Skills 之间。「Delegate tasks」改叫「Use these routes」，只在 This workspace 和 This chat 出现；Your defaults 存着「关」的旧值时也出现，好再打开 | UX-SE-03、UX-CT-01 | 已定（owner 2027-01-02）、已实现 |
| Workflows 页 | 去掉，列表成为 Skills 页最上面的一组「Workflows」，跟着那一页选的 workspace、搜索和来源；点开的详情、信任、撤销照旧。Settings 从 20 页变 19 页。列表照旧不写上次跑得怎样 | UX-SE-03、UX-IA-01 | 已定（owner 2027-01-02）、已实现 |
| 叫什么 | 临时派出去的叫 agents，存下来能再跑的叫 workflow；界面不再写 Agent Run 和 Delegation，对话里批准派活规则的卡片除外 | UX-CT-01 | 已定（owner 2027-01-02）、已实现 |
| agent 的改动合没合（mock 里的「3 files merged」） | 不写：Michi 不知道主 agent 合没合。workflow 照旧写「3 files, not applied yet」和 Apply | UX-AG-01 | 没做，等 owner 决定 |

2026-12-08 owner 看完 Black 弹窗边界的 B/A（`mocks/black-modal-edge/`）后定了下表：

| 待定项 | 决定 | 涉及 | 状态 |
|---|---|---|---|
| Black 上弹窗（⌘K、Settings、确认框）和遮罩后的页面分不开（1.05:1） | 弹窗里的底色、行、填色和线一起提亮一档（每通道 +0x13，面板 #111 → #242424），仍不画边；其他配色不变（`tokens.ts` `DIALOG_LIFT`，`tokens.test.ts` 要求每个配色 ≥ 1.2:1） | UX-VS-02 | 已定、已实现 · `e0683d40e` |

2026-12-08 owner 看完侧栏 Recent 的 mock（`mocks/sidebar-automatic/` v4.1）和真实界面对照（`mocks/recent-sections-review/`）后定了下表：

| 待定项 | 决定 | 涉及 | 状态 |
|---|---|---|---|
| Recent 里自动开的对话和你的混在一起 | 按谁开的分三类（`state/conversationOrigin.ts`）：你的进时间分组；定时运行进 Scheduled；Michi 自己开的不进 Recent，从 Today 那一项打开。你在里面写一句就算你的（`claimed_at`） | UX-IA-01、UX-IA-06 | 已定、已实现 · `e1aaa08cf`、`def893f07`、`2ec8cc50d` |
| Scheduled 放哪、怎么列 | Unread 下面、Today 上面；每个任务一行、指向最新一次运行，靠边不缩进，不带 workspace 名；只在 Scheduled 页显示的任务不列 | UX-IA-06 | 已定、已实现 · `def893f07` |
| Scheduled 开合 | 默认折叠，只在点标题行时展开，每次重启或刷新重新折起；折叠时只说要你看的（未读、Needs you、Failed），不显示数字 | UX-AT-03、UX-PD-02 | 已定、已实现 · `def893f07` |
| Scheduled 展开后有多少行 | 行与行之间不留空（和 By workspace 的对话一样紧）；先显示最新的 5 个任务，其余在「Show N more」后，每次多 10 个，只多 1 个就直接显示；未读、Needs you、运行中和正打开的那一行不收进 Show more；每次开合都从 5 个重来 | UX-IA-06、UX-AT-03 | 已定、已实现 · `efeaf3ff7` |
| 你在某次运行里回复后 | 这次运行也进你的时间分组，任务行照旧指向最新一次运行 | UX-IA-01 | 已定、已实现 · `e1aaa08cf`、`2ec8cc50d` |

2026-12-08 owner 看完 pane 开关动效的 B/A（`mocks/pane-motion-ba/`）后定了下表：

| 待定项 | 决定 | 涉及 | 状态 |
|---|---|---|---|
| 开关 pane 时的滑动和变宽 | 去掉：布局一帧到位；新 pane 只让内容淡入 120ms（EASE.out，不位移，pane 底色不淡）；关闭一帧消失，不淡出 | UX-MO-01 | 已定、已实现 · `d8ae4e410` |
| ⌘J 停靠面板开关 | 和 pane 一样：一帧到位，面板内容淡入 120ms，关闭一帧；多个 pane 时条照样 220ms 滚到焦点 pane | UX-MO-01、MO-21 | 已定、已实现 · `d8ae4e410` |
| 新开 pane 时 pane 条的横向滚动 | 保留 220ms 平滑滚动；关闭、切焦点等其余情况一帧到位 | UX-MO-01 | 已定、已实现 · `d8ae4e410` |
| 减弱动效时 | 布局和滚动一帧到位，内容照样淡入 120ms | UX-MO-01、MO-14 | 已被 2026-12-13 的「减弱动效时」取代 |

2026-12-08 owner 看完 Background work 里展开的 subagent 的 mock（`mocks/bg-subagent-default/`，Before / S / M / L）后定了下表：

| 待定项 | 决定 | 涉及 | 状态 |
|---|---|---|---|
| 展开的 subagent 默认显示多少 | L：运行中显示最近 3 步（最新在上，只读）；Steps、Task 各一条折叠行，Task 露出 2 行；等你处理时请求排最前，不显示最近 3 步；页脚一行，左边 runtime，右边 Stop 或 Continue as branch | UX-PD-01、UX-PD-02 | 抽屉里已被 2026-12-24 的「点开一项」取代；对话里仍用，按钮是 Stop 和 Open as chat |
| Done 时 Result 默认多长 | 8 行，超出才有折叠行，点开显示全文 | UX-PD-01 | 已定、已实现 · `c3b22d94c` |
| runtime 那一行放哪 | 留在页脚；放不下的项整项不显示（手机上只剩 runtime） | UX-PD-03 | 已定、已实现 · `c3b22d94c` |

2026-12-08 owner 看完同一详情紧凑版的真实界面原型（`mocks/bg-subagent-default/dense.css`、`real3/`）后定了下表：

| 待定项 | 决定 | 涉及 | 状态 |
|---|---|---|---|
| Task、Result、Error 的标题行 | 去掉：箭头放在正文第一行右侧，超出才有；Task 和停止原因开头带行内标签；展开后只有箭头能收起 | UX-PD-01、UX-PD-02 | 已定、已实现 · `5e437a1ed` |
| Result 的字号 | 和详情其他文字同字号，仍是 8 行 | UX-PD-03 | 已定、已实现 · `5e437a1ed` |
| 运行中的 Steps 行 | 最近几步下面一行 `N earlier`；最近几步就是全部时不显示；展开列表里的 `N earlier` 同一种行 | UX-PD-01 | 已定、已实现 · `5e437a1ed` |
| 提问卡片的回复 | 输入框和 Send reply 同一行 | UX-PD-03 | 已定、已实现 · `5e437a1ed` |
| 手机折叠行 40 → 32px、Changes 和 Steps 并一行 | 不做 | ST-21 | 已定 · 2026-12-08 |

2026-12-09 owner 看完 Today 评审行的 B/A（`mocks/today-review-turn/`，commit `7fc29c8ab`）后定了下表：

| 待定项 | 决定 | 涉及 | 状态 |
|---|---|---|---|
| CR 又回到你时怎么说原因 | 写在原来的标签位：有人回了你的评论写 `↩ Replied`，你评过的版本之后出了新版写 `rev 1→2`，没评过不加；一句完整说明放在标签的悬停里 | UX-PD-05 | 已定、已实现 · `9da4713ad`、`73c43f204` |
| 上一版的 Michi 结论 | 不在行里显示；行菜单的 See Michi's work 和手机 sheet 里还在 | UX-PD-05 | 已定、已实现 · `9da4713ad` |
| Michi 评了这一版、评审里还没你的评论 | 标签写 `Draft`（琥珀色，在 Older 的位置） | UX-PD-05 | 已定、已实现 · `9da4713ad` |
| 每个评论线程一个点（A2） | 不做 | UX-PD-05 | 已定 · 2026-12-09 |
| Today 行上的作者名 | 保留（CR 悬停卡片不放人名是另一项决定） | UX-PD-05 | 已定 · 2026-12-09 |

2026-12-09 owner 看完工作折叠块里后台 Agent 的 B/A（`mocks/fold-detached-agents/`）后定了下表：

| 待定项 | 决定 | 涉及 | 状态 |
|---|---|---|---|
| 回合不等的 agent 在折叠块里那一行（spawn_agent 的 wake、notify、detach，Claude 的 `run_in_background`） | A：一启动就落定，叠行写 `Started 4 agents`，单行写任务和 `started`；不转 spinner，之后的运行、完成、失败、停止都不改它；和回合在等的 agent 并排时记作 `N started`。回合在等的（wait、同步 Agent）照旧（2026-12-28 起跑着时也在卡片里，见 2026-12-26 的表） | UX-AG-03 | 已定、已实现 · `40427685f` |
| 它们的实时状态和结果 | 回复下面现有的 Subagents 行（`MessageSubagents`）和 Background work；不扩展后台命令那条线 | UX-AG-03 | 已定、已实现 · `40427685f`；全部 Done 时按 2026-12-15 的表 |

2026-12-09 owner 看完桌面 Comment 弹窗的 B/A（`mocks/comment-composer-redesign/`，A 现状、B 回复条、C 一行、D 批注卡）后定了下表：

| 待定项 | 决定 | 涉及 | 状态 |
|---|---|---|---|
| 桌面 Comment / Branch 弹窗的样子 | C：一行，类型图标、随内容变高的输入框、↑；不要标题、×、引用块和 Cancel / Save 那一排。Enter 保存，Esc 或点外面关掉 | UX-CT-01、UX-VS-01 | 已定、已实现 · `145b471ce` |

2026-12-17 owner 看完 CR 链接图标的方案（`mocks/cr-link-icons/`，A–E 类型图标、M1–M9 Merged）后定了下表：

| 待定项 | 决定 | 涉及 | 状态 |
|---|---|---|---|
| Merged 的状态 glyph | M7：空心环加 ✓，回到环和盘那一套；不用 git-merge 图（和前面的 CR 图标同形同色） | UX-ST-07 | 已定、已实现 · `7ecb919bf` |
| CR 链接前面的类型图标 | E：链接文字里已经写了 CR 号时不放；其他文字、裸 URL、task 和 ticket 照旧 | UX-ST-07 | 已定、已实现 · `af7004e79` |
| 引用要不要在弹窗里再写一遍 | 不写：页上亮着的选区就是引用。只有页上没亮（文件里恢复的草稿、文件重载、选区滚出视野）时，在输入框上面补一行截断的引用 | UX-PD-01 | 已定、已实现 · `145b471ce` |
| 选区高亮的颜色 | 按回复类型：Comment 琥珀（`--term-select`）、Branch 淡紫（`--term-mauve`），和存好后的点状下划线同色 | UX-VS-01 | 已定、已实现 · `145b471ce` |
| 输入框聚焦的提示 | 弹窗外框亮成类型色，替换 `287bfa5b3` 那条 2px 线 | UX-A11Y-05 | 已定、已实现 · `145b471ce` |
| 文件预览的 Send to 行 | 放在输入行下面，同一个框里 | UX-PD-03 | 已定、已实现 · `145b471ce` |
| 手机底部 sheet | 不改，留着标题和引用 | UX-PH-01 | 已定 · 2026-12-09 |
| 选区栏的 Quote | 去掉入口：选区栏只有 Branch、Comment，⌘' 不再引用；旧消息里已存的 Quote 下划线和卡片照常显示（owner 2026-12-10） | UX-PD-01 | 已定、已实现 |

2026-12-10 owner 看完 composer 评论卡的字号调整（`mocks/comment-chip-tune/`，现状加 5 个只调尺寸的版本）后定了下表：

| 待定项 | 决定 | 涉及 | 状态 |
|---|---|---|---|
| composer 评论卡的字号、图标和高度 | 评论为主 + 随内容高：布局不变（三张一排、横滚）；评论用输入框正文字号（`--composer-body-size`），引用一行 `--fs-sm` 弱色、去掉灰底，气泡 14px；卡高随内容，一排对齐最高那张 | UX-VS-01 | 已定、已实现 · `31935cd8c` |
| 引用的标记 | 评论卡里的引用加评论色的点状下划线，和页面上已存段落的下划线一致 | UX-VS-01 | 已定、已实现 · `31935cd8c` |

2026-12-11 owner 看完原地运行 shell 代码块的 mock（`mocks/inplace-run/`）后定了下表：

| 待定项 | 决定 | 涉及 | 状态 |
|---|---|---|---|
| 哪些代码块能原地运行、▷ 放哪 | 回答里语言是 bash、sh、zsh、shell、console 的代码块；▷ 放在复制旁边（`.michi-code-actions`），跟复制一样悬停出现、触屏常显；运行中 ▷ 换成 ■，一直显示；回答还在写、归档的对话不给 ▷ | UX-AG-01、UX-PD-01 | 已定、已实现 · `768a4da23` |
| 跑在哪、谁能触发 | 这个 workspace 的 Backend：`$SHELL -lc`，目录是 workspace 文件夹，环境不带 Backend 的机密，stdin 关着；只有人点 ▷ 才跑，agent 触发不了；断线不停，重连按 seq 补回；同一块正在跑时再点不会再跑一遍 | UX-AG-01 | 已定、已实现 · `768a4da23` |
| 输出放哪、存哪 | 接在代码块下面，重跑替换；底栏左边 ✓ / ✕、退出码和用时，右边引用到输入框、复制输出、在 Terminal 打开、清除；你停的写 Stopped，不算失败；输出只在 Backend 内存里，不进模型上下文、不写 data.db | UX-ST-01、UX-CT-01 | 已定、已实现 · `768a4da23` |
| 什么时候先确认 | 看不全才问：多行、横向被截断、含隐藏字符（bidi、零宽、控制字符，标成 `U+202E` 这样的红块）时先弹出完整命令、目录和机器，点 Run 才跑；一行看得全就直接跑；同一块确认过再跑不问 | UX-RV-01 | 已定、已实现 · `768a4da23` |
| 手机和浏览器 | 跟 Settings › Browser access › Terminal 同一个开关；关着时 ▷ 换成锁，点按说明去电脑上打开 | UX-PH-01 | 已定、已实现 · `768a4da23` |
| 远程 workspace | 代码块标题栏标出跑命令的机器 | UX-ST-01 | 已定、已实现 · `768a4da23` |
| 侧栏里远程 workspace 的标记 | 名字后面紧跟一朵 faint 色的云（2026-12-15 改，原来是服务器图标，和中文名挨着像「吕」）；云是自己画的：约 x 高、底边平、落在基线上，宽约为高的 1.6 倍；手机 workspace 列表的机器名前也用它，机器标题（Scheduled、Connections、Today）仍用服务器图标；去掉 `REMOTE` 字样；机器名在 HoverTip 和行的无障碍名里；不放行尾，悬停时的 › ⋯ + 会把它挤走（owner 在 `mocks/remote-ws-icon/` 选了位置 B1，在 `mocks/remote-ws-mark-v2/` 选了云 M2） | UX-CT-01、UX-PD-03 | 已定、已实现 · `92ad2b9a0`、`70edfa5ef` |

2026-12-13 owner 看完 One Theme 取舍的 mock（`mocks/one-theme-pick/`）后定了下表。没采用的：磨砂玻璃照旧，主按钮仍用强调色（**owner 2026-12-22 改为**不用强调色，2026-12-23 实现，见 2026-12-23 颜色和字一表），时长不收成 3 档，抽屉入场和菜单入场（0.97→1、120ms）不变。

| 待定项 | 决定 | 涉及 | 状态 |
|---|---|---|---|
| 胶囊形 | 芯片、胶囊按钮、tab、分段控件、标签改成 4px；计数 Badge、点、开关、头像保持圆 | UX-VS-07 | 已定、已实现 · `eff30fc26` |
| 大圆角 | 桌面 8px → 4px；手机上和 composer 一起圆的那一族仍是 8px（TK-Q4）；对话气泡 2026-12-20 起桌面和手机都是 12px（UX-VS-07 已定） | UX-VS-07 | 已定、已实现 · `eff30fc26`、`7d49e77c4` |
| 线条图标描边 | 1.25px → 1.5px（空状态 30px 图标仍是 1.3） | UX-VS-07 | 已定、已实现 · `eff30fc26` |
| 界面字号下限 | 9–11px 一律抬到 12px，12px 及以上不动；`--fs-2xs`、`--fs-xs`、`--fs-sm` 留着，手机字号档按它们分档。**owner 2026-12-23 改了**：最小的字 12 → 13（四个小档 `--fs-2xs`…`--fs-md` 都是 13px），手机也是 13，见 2026-12-23 颜色和字一表和第 9 步「手机」一表 | UX-VS-07 | 已定、已实现 · `530c871c8`、`9d22e08d2`；2026-12-23 取代 |
| 文字画的符号 | `›`、`±`、`↑↓↵`、InfoTip 的 `?`、单字符键帽也跟着到 12px，不开例外；2026-12-23 起桌面和手机都跟着 token 到 13px，仍不开例外 | UX-VS-07 | 已定（owner 2026-12-13）、保持现状 · `530c871c8` |
| 离开动效 | 模态框、toast、notice、列表项离开：165ms，Sticky 曲线 `cubic-bezier(1, 0, 0.83, 1)`；菜单淡出 80ms 不变 | UX-MO-01 | 已定、已实现 · `fdc23119e` |
| 分支飞行 | 250ms，Expressive 曲线 `cubic-bezier(0.84, 0, 0.16, 1)` | UX-MO-01 | 已定、已实现 · `fdc23119e` |
| 回弹 | 任务完成 ✓ 和看板卡片重排不再用弹簧：✓ 165ms Expressive，卡片 250ms Responsive `cubic-bezier(0, 0, 0, 1)`；Map 卡片和 caption 圆点入场的过冲照旧（MO-Q3） | UX-MO-01 | 已定、已实现 · `fdc23119e`、`94b3efd67` |
| 运行中的指示 | 不再呼吸：运行中的点和图标换成 spinner，live 标签静止；Map 卡片光晕改成静止的强调色边框；侧栏的运行条和 workflow 进度段是静止的运行色；骨架屏、打字点、听写麦克风、终端重连点、Map 的流动虚线照旧（取代 MO-Q4 的呼吸） | UX-MO-01、UX-AT-04 | 已定、已实现 · `fdc23119e` |
| 失败到达 | 不再红色淡出，状态图标左右抖一次（-5 → 5 → 0px，165ms）；Settings 提示的失败闪烁照旧 | UX-MO-01 | 已定、已实现 · `fdc23119e` |
| 停留高亮 | 去掉查找、跳转、引用的闪烁和新 pane 的光晕；跳转和滚动照旧，选区、查找命中、评论下划线这类持久标记照旧 | UX-MO-01 | 已定、已实现 · `fdc23119e` |
| 其余高亮 | 照旧，不归「停留高亮」：Page 块定位和被改写、引用进输入框、Today 检查有变和从通知打开、设置搜索命中、时间轴拖动目标及松手淡出、侧栏新分支行的底色、@ 提及变 chip（对照见 `mocks/one-theme-followup/`） | UX-MO-01 | 已定（owner 2026-12-13）、保持现状 |
| 减弱动效时 | 两个触发同一结果：所有动画和过渡 0ms，淡入淡出也没有；spinner 静止；流式文字照旧按块出现（MO-Q5） | UX-MO-01、MO-14 | 已定、已实现 · `fdc23119e` |

2026-12-14 owner 定了任务看板的 Done 列（owner 的看板 595 个任务里 440 个是 Done，Board 每列先画 200 张卡，页面又慢又乱）：

| 待定项 | 决定 | 涉及 | 状态 |
|---|---|---|---|
| 任务看板的 Done 列 | 默认折成一行：状态、数量和一个 ›，不画卡片；整行可点、› 转 90°（UX-PD-02，`FoldLine.tsx`），不加 Show/Hide 文字。点开后照旧先画 200 张，其余在 `N more` 后；再点收起，下次点开从第一页重来。开合只属于正显示的这个视图，不保存，每次打开或换视图都重新折起。折起时照样接卡片（鼠标和键盘都行），数量跟着变，键盘放下后焦点落在这一行。All tasks 的看板、窄 pane 里画成表格的看板同样折起；另建的按 Status 分组的 Table、List 不折。和 Scheduled 折叠时不显示数字不同，这一行 owner 要数量 | UX-PD-01、UX-PD-02 | 已定（owner 2026-12-14）、已实现（`dbModel.ts` `foldedGroupKey`，`BoardView.fold.test.tsx`） |

2026-12-15 owner 看完 Subagents 全部 Done 的 B/A（`mocks/subagents-done-recede/`，现状、A 原位变淡、B 收进 meta 行）后定了下表（近 14 天 579 个 Run 以 wake 完成，结果都写进了随后的回复）：

| 待定项 | 决定 | 涉及 | 状态 |
|---|---|---|---|
| 全部 Done 时的 Subagents 行 | B：不画这一行；回复 meta 行的时间后面加一段 `◇ N agents`（手机只写 `◇ N`，放不下字），同色同字号，点开 Background work。跟 meta 行一起出现：最新回复常显，更早的回复悬停或点一下才显示。（2026-12-23：桌面上最新回答的 meta 行改成移上去才显示后，带 `◇ N agents` 的这一行仍常显）回复接着同一轮时放在这一轮最后一段的 meta 行。有 Running（含 In background）、Failed 或 Stopped 时照旧整行；Stopped 不收，因为分不清你停的和被打断的 | UX-AG-03、UX-PD-01 | 已定、已实现 · `03ae971f5` |

2026-12-21 owner 看完 New branch 列表的 B/A（`mocks/branch-arrivals-unify/`，A 现状、B 照右上角通知卡、C 是 B 加宽到 372）后定了下表：

| 待定项 | 决定 | 涉及 | 状态 |
|---|---|---|---|
| pane 条右边缘的 New branch 列表 | B：和右上角通知卡同一张边缘卡（`.shell-notice` 的底色、细线、右侧不画边、左侧两个角圆、同样的阴影），卡头是分支图标、句首大写的 New branch(es) 和数量；去掉 2px 强调竖条和全大写标题；宽度仍是 264，位置、动效和消失方式不变。它是通知，不是 Popover：没有锚点，点别处不关 | UX-VS-07 | 已定、已实现 · `166432caa` |

2026-12-22 owner 看完模型选单的三个方案（`mocks/model-picker-v4/`，A 左侧竖栏、B 顶部图标、C 按 runtime 分列，另看了 11 个 runtime 时的样子）后选 A，取代 2026-12-21「一条竖向列表、顶部图标索引、宽约 420px」：

| 问题 | 决定 | 准则 | 状态 |
|---|---|---|---|
| 换 runtime 要点两下，排版挤 | 左侧竖栏：★ 常用、各 runtime、一条细线、Pi 的各 provider，点一下只显示那一组；放不下时竖栏自己滚，边缘淡出。搜索横跨列表和思考档两列，搜全部模型。右列顶上写所指模型的名字，Ultracode、Ultrafast 在列底。区域和上下文后缀（US、Global、1M）写成灰色小字。宽 456px、高 404px 不随内容变，行高 34px，手机 44px。**owner 2026-12-23 改了**：竖栏带名字，右列的思考档和开关移到右下，宽 480px，见下表 | UX-VS-02、UX-PD-03 | 已定、已实现；2026-12-23 部分取代 |
| 打开时停在哪一组 | 正在用的模型在常用里就停在常用，否则停在它的 runtime；↑↓ 到头接着进下一组 | UX-IA-11 | 已实现 |
| 沿用 2026-12-21 | ★ 在最前、⌘1–5、实心 ★ 表示钉住、常用里只画彩色图标不写 runtime 名；点模型行不关，点思考档才关（只在桌面；**owner 2026-12-23 改为**点思考档也不关） | UX-IA-06 | 已定；2026-12-23 部分取代 |
| 手机用哪一版 | 桌面才用竖栏。手机回到 2026-12-21 之前那一版：Runtime、Provider、Model 三行摘要，各点进自己的列表，下面是思考档滑杆和 Ultracode、速度开关；没有常用、⌘1–5 和搜索模型（`PhoneModelPicker.tsx`）。取代上面「行高手机 44px」和 2026-12-21 的手机抽屉 | UX-PD-03 | 已定（owner 2026-12-22）、已实现 · `40883a395` |

2026-12-23 owner 看完模型选单的新排法（`mocks/model-picker-v5/`，A 左栏带名字、B 只有图标；滑杆 1 去掉点、2 断开成段、3 不用滑杆）后选 A + 1，只改桌面：

| 问题 | 决定 | 准则 | 状态 |
|---|---|---|---|
| 三块怎么排 | 左边选 runtime，右上选模型，右下是思考档和开关。左栏是图标加名字（★ Favorites、各 runtime、一条细线、Pi 的各 provider），点一下只换右边的列表，不换模型（**owner 2026-12-24 改为**同时换模型，见下一行）。宽 480px、高 404px 不随内容变 | UX-VS-02、UX-PD-03 | 已定（owner 2026-12-23）、已实现 · `ae8d6eb84` |
| 点左栏的 runtime | 直接换到它列表里的第一个模型，不用再点一次；这次打开里用过它的，换回当时的模型和思考档。还在加载的，等模型到了再换。点 ★ Favorites 和 ↑↓ 只看不换 | UX-IA-06 | 已定（owner 2026-12-24）、已实现 |
| 右下写什么 | 始终是正在用的模型：图标、名字，同一行右边是它有的开关（Ultracode；Fast、Ultrafast 只能开一个），下面是思考档滑杆。鼠标指着别的模型时不跟着变。没有思考档的写 No effort levels，高度不变 | UX-ST-01、UX-VS-02 | 已定（owner 2026-12-23）、已实现 · `ae8d6eb84` |
| 滑杆 | 没有点，档名写在下面，拖动或点档名都行；搜索框里 ← → 换档。手机的滑杆不变 | UX-VS-07 | 已定（owner 2026-12-23）、已实现 · `ae8d6eb84` |
| 什么时候关 | 选模型、选思考档都不关；Esc、点外面、在正在用的模型上按 Enter 关，⌘1–5 选完就关 | UX-IA-06 | 已定（owner 2026-12-23）、已实现 · `ae8d6eb84` |

2026-12-23 owner 看完数据库表格的 mock（`mocks/db-table-notion/`，A 视图和工具跟标题同一行、B 单独一行）后选 A，长文字「可以自己调节」：

| 问题 | 决定 | 准则 | 状态 |
|---|---|---|---|
| 标题、筛选、表头和表格怎么对齐 | 都从正文那条线开始，表头和工具后面没有底色；行的勾选框悬在左边页边。视图和工具跟标题同一行，工具只留图标，鼠标或键盘在数据库里时才出现；手机上一直在，放不下就换行 | UX-VS-02、UX-VS-07 | 已定（owner 2026-12-23）、已实现 · `9e212b66b` |
| 筛选怎么显示 | 标题下面一行，每个条件一个胶囊：点开就改，× 去掉，中间的 and / or 点一下互换。工具栏里不再另写一遍 | UX-ST-01、UX-VS-02 | 已定（owner 2026-12-23）、已实现 · `9e212b66b`（`FilterRow.tsx`） |
| 长文字和列宽 | 列宽按类型定，长文字占剩下的宽度、显示两行。拖列边改宽度；列菜单的 Lines 选 1、2 或 All | UX-VS-04 | 已定（owner 2026-12-23）、已实现 · `9e212b66b`（`tableLayout.ts`、`useColumnResize.ts`） |
| 列之间的竖线 | 要，同 Notion | UX-VS-02 | 已定（owner 2026-12-23）、已实现 · `9e212b66b` |

2026-12-23 owner 看完 Bots 的新界面（`mocks/bots-work/`）后定了下表，规则全文在[状态页](../features/bots.md)：

| 问题 | 决定 | 准则 | 状态 |
|---|---|---|---|
| Bot 的对话里显示什么 | 只显示任务卡，不显示 working、thinking 和工具行；想看过程点 Open conversation | UX-PD-01、UX-ST-01 | 已定（owner 2026-12-23） |
| 做完的任务卡写什么 | 名字，下面是完整的一句结论，换行显示、不截断，桌面和手机一样 | UX-PD-01 | 已定（owner 2026-12-24） |
| 需要我定的事放哪 | 左栏的 Needs you；点开的是那个 Bot 的对话，问题在任务卡那一步上原地打开，没有单独的一页。取代同一天早些时候的「点开的是那件任务的页面」（mock `mocks/bots-ask/`「放进 Michi」） | UX-IA-11、UX-AT-03 | 已定（owner 2026-12-23） |
| Bot 的回复下面 | 不显示 token、费用和 context 占比；普通对话照旧 | UX-PD-01 | 已定（owner 2026-12-28）、已实现（`paneCapabilities.ts` `usage`） |
| 左栏的任务和 Bot | 不显示进度，不画竖条 | UX-PD-03 | 已定（owner 2026-12-23） |
| 和 Bot 说话的输入框 | 一行，没有模型和权限 | UX-IN-04 | 已定（owner 2026-12-23） |
| Bot 正在回复时发消息 | 默认 Steer，直接进正在跑的回复；runtime 不收时留在队列，回复结束再发，不弹报错。普通对话照旧先排队 | UX-AG-04 | 已定（owner 2026-12-24）、已实现 |
| 任务进行中说一句话 | 先停下这一步来读；目标只在真的变了时才改，任务名不合适了也一起改，由 Bot 判断（owner 2027-01-02，取代「目标按他说的重写」）；做完以后再说，同一件任务重新打开。进行中「点开看原话」由下面「进行中的任务页显示什么」取代 | UX-AG-04 | 已定（owner 2026-12-23） |
| 任务的目标改写后标不标 | 平时完全不标改了什么；只有人在这一页上现场说话引起的改动，亮一两秒就淡掉。取代「新的字有底色，下次打开才没」。2027-01-02 起亮的只有步骤 | UX-AG-04、UX-ST-01 | 已定（owner 2026-12-24）、已实现 |
| 进行中的任务页显示什么 | 名字，下面直接是步骤；Bot 写给干活对话的那段任务原文（`detail`）不显示，停住的也一样。在这一页上刚说的话和 Bot 的回复显示在名字下面，读过以后也留着，离开这一页才收。做完以后原文照旧收在 `N steps` 里 | UX-PD-01 | 已定（owner 2027-01-02）、已实现（`TaskPage.tsx`） |
| Bot 自己能定什么 | 能反悔、在它职责之内的它定，记下来让人改；花钱、对外、删除、发布一定问人 | UX-AG-01 | 已定（owner 2026-12-23） |
| 定时任务没跑成 | 先自己再试一次，还不行才问人，同一个原因只问一次 | UX-AT-03 | 已定（owner 2026-12-23） |
| Bot 的记忆 | 不逐条列出来 | UX-PD-01 | 已定（owner 2026-12-23） |
| Bot 的任务在哪看全 | Bot 顶上的 Tasks，在右边一栏：Needs you、Working、Waiting、Suggested、Made、Done，加 Scheduled 和 Every Bot；问题在行里直接答；占满时列表和任务并排（mock `mocks/bots-tasks/`）。取代「右边不放任务列表」。单独的 Tasks 按钮和 Made 组由下一行取代 | UX-IA-11、UX-PD-01 | 已定（owner 2026-12-24）、已实现 |
| Bot 的任务、做的东西和设置从哪打开 | Bot 顶上一个按钮，打开右边的 Bot 详情，三个标签：Tasks、Artifacts、Settings，记住上次看的那个。Artifacts 是这个 Bot 做的所有东西，按日期，能搜，写着来源任务；Scheduled 是 Tasks 里的一组；Every Bot 管两个列表；占满时列表和打开的那一件并排（mock `mocks/bots-task-artifacts/`） | UX-IA-11、UX-PD-01 | 已定（owner 2026-12-28）、已实现（`BotDetails.tsx`） |
| 左栏还放不放任务 | 不放，只留 Needs you 和 Bot | UX-PD-03 | 已定（owner 2026-12-24）、已实现 |
| 左栏的 Bot 只有脸和名字，太单调 | 每个 Bot 两行：名字和时间，下面一句它在做什么、做成了什么、在等谁；脸随状态变，右下角一个记号。仍然没有任务名、进度、竖条和未读点；Needs you 照旧在上面，Bot 的位置不变；多于 6 个时闲着的只剩名字（owner 在 `mocks/bots-sidebar/` 看了两行、分组、气泡三种，选两行） | UX-PD-03、UX-ST-01 | 已定（owner 2026-12-26）、已实现（`botLine.ts`、`BotListRow.tsx`） |
| Bot 自己提议下一件事 | 只来自做完的任务和有发现的定时运行，每个 Bot 最多 2 条；拒绝过的不再提，过期自己消失；不通知、不计数、不进 Needs you；按了 Start 才做，花钱和对外照样问 | UX-AG-01、UX-AT-03 | 已定（owner 2026-12-24）、已实现 |
| 右边一栏多宽 | 没拖过时和对话各占一半；左边的线能拖，拖到头停住，不会因此占满或关闭。全部页面共用一个宽度并记住（mock `mocks/bots-side-width/`，A）。⤢ 在 Bots 里占满，不再跳去 Pages | UX-VS-04 | 已定（owner 2026-12-24）、已实现 |
| 任务做完以后，任务页先显示什么 | 完整回答，下面是这件任务做的页面和 Artifacts（点了在右边原地打开），任务原文和步骤收成一行 `N steps`。进行中和停了时照旧先显示步骤，做的东西列在下面（mock `mocks/bots-task-result/`） | UX-PD-01 | 已定（owner 2026-12-24）、已实现（`TaskPage.tsx`） |
| 任务做的东西怎么显示 | 任务页：最新的一个是大图，其余一行一个带缩略图，另外的多于 3 个时收成 `N more`；打开后用 `‹ 2 / 3 ›` 换下一个。对话里的任务卡最下面列名字，最多 3 个，再多就 `+N`（mock `mocks/bots-task-artifacts/`，A） | UX-PD-01 | 已定（owner 2026-12-28）、已实现（`MadeRow.tsx`、`TaskCard.tsx`） |
| 项目多了，Where 怎么选 | Every project 和最近用的 4 个直接点，选中的别的也各占一格；其余和文件夹在 `N more` 里搜，可以连着选几个。New Bot 和 Bot 的一页是同一个（mock `mocks/bots-where/`，C） | UX-IA-06、UX-PD-01 | 已定（owner 2026-12-26）、已实现（`BotPlaces.tsx`） |
| 别的机器上的 Bot 怎么用 | 不在机器之间复制：一个 Bot 只在一台机器上，窗口连着的每台机器的 Bot 都能看、能聊、能答。左栏按机器分组，Needs you 合在最上面；断线的机器组名右边写 Offline，输入框换成一行「Build box is offline」和 Reconnect；New Bot 用 Runs on 选机器（mock `mocks/bots-remote/`，A） | UX-IA-11、UX-ST-01 | 已定（owner 2026-12-26）、已实现（`WorkSidebar.tsx`、`botMachines.ts`） |
| Bot 的 Settings 和 New Bot 长什么样 | 脸 96px 居中，点脸才在下面展开选脸，再下面是名字和它看什么；Where、Model、Permissions、Memory 是同一块灰底上的行，Where 点右边的值，在行下面展开，没有铅笔和 Done；Archive 单独一块，按钮在右边。New Bot 是同一种样子（mock `mocks/bot-settings-v2/`，B） | UX-VS-02、UX-VS-07 | 已定（owner 2026-12-31）、已实现（`BotPage.tsx`、`NewBot.tsx`） |

2026-12-22 owner 看完整个界面和交互的 Review（`mocks/ui-review-1222/`，34 处 Before / After）后逐项定了下表，其余 28 处照 After 改：

| 待定项 | 决定 | 涉及 | 状态 |
|---|---|---|---|
| 从提醒卡点 Answer 打开对话后，按 1–4 选答案 | 不改：焦点不移到第一个选项 | UX-IN-06、UX-AG-02 | 已定（owner 2026-12-22）、保持现状 |
| 提醒卡盖住打开着的 Michi 面板 | 不改：卡片位置照旧 | UX-AT-07 | 已定（owner 2026-12-22）、保持现状 |
| 表单里长的选项怎么显示 | 最长的选项放不下时，这个下拉框占整行；不改成 chip | UX-VS-04 | 已定（owner 2026-12-22）、已实现 · `549170372` |
| 手机上读对话时提醒卡占多大 | 收成标签，来了新的只加数字，点开才展开；Home 照常展开（取代 2026-11-11「手机上提问照常展开」） | UX-PH-01、UX-AT-03 | 已定（owner 2026-12-22）、已实现 · `14ad74e60` |
| 改了哪些文件放哪 | 答案下面、时间行上面；顺序是答案、± N files changed、Subagents、时间行、Explore further 的问题 | UX-VS-02 | 已定（owner 2026-12-22）、已实现 · `e3487e241` |
| 最后一轮折成「Talked with …」时，Explore further 的开关放哪 | 折叠行下面单独一行，文字和右边的 ⌄ 接在页脚那一列上；折叠行的气泡和时间行的图标一样大（14px）。那一轮用 show_to_user 发出的回复自己带时间行时，开关仍在时间行 | UX-VS-02 | 已定（owner 2026-12-23）、已实现 |
| 14px 和 16px 图标怎么分 | 「⋯」和手机列表行尾的 › 用 14px；Page 标题旁的「⋯」跟设置图标一起用 16px，手机 Workspaces 卡片的「⋯」仍是 20px；大图查看器的关闭和工具栏都用 16px。回复下方的折叠行和后台命令行跟时间行的图标一样大：桌面 14px、触屏 16px，中线相同；后台命令行的 › 和对话里其他可展开的行用同一个画法（`TurningChevronRightIcon`）。发送按钮不跟这一列对齐：它在输入框里离右边和下边一样远 | UX-VS-02 | 已定（owner 2026-12-23）、已实现 |
| 打开对话后光标放哪 | 直接进输入框；有问题或审批在等时、键盘走到侧栏行时、手机上和 Michi 面板里都不动焦点 | UX-IN-04 | 已定（owner 2026-12-22）、已实现 · `5d2fc5806` |
| agent 列出的步骤怎么显示 | 一张卡片代替零散的工具行，步骤在卡片里原地展开，不另开 pane；开始前的调用收成第一行「Ran N commands」。做完折成一行，有步骤卡住（blocked）时不折：灰色实心点，第二行灰字写在等什么，因为多半不是等你；黄色只给真的等你批准的那一步（取代「黄字写在等什么」）。小活不列步骤，由 agent 判断。Settings › Experimental 的开关，默认关 | UX-PD-01、UX-AG-02 | 已定（owner 2026-12-23，卡住的步骤 2027-01-01）、已实现（`StepsCard.tsx`，[状态页](../features/steps-card.md)） |

## 5. 设计评审清单

1. 此刻轮到谁？用户在不在看？这是第几级提醒？（UX-AG-03、UX-AT-01、UX-AT-02）
2. 能撤销吗？不能撤销的有没有写着动作名的确认？（UX-RV-01）
3. 每个名词都在 §2.4 里、一词一义吗？（§2.4、UX-CT-04）
4. 先用了字形、计数、颜色吗？留下的每句字会改变决定吗？（UX-CT-01）
5. 拔掉鼠标、关掉颜色、开着读屏，还能完成吗？（UX-A11Y-01、UX-A11Y-03、UX-A11Y-04）
6. 手机、第二个窗口、远程 workspace 上有等价表现吗？（UX-PH-01、UX-IA-09、UX-IA-10）
7. 后台做的事留痕了吗？能停、能按次撤销吗？（UX-AG-09）
8. 新增了设置吗？能用默认值代替吗？它只有一个家吗？（UX-SE-01、UX-SE-03）
