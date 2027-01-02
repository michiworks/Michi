# Bots

更新：2026-12-28 · 阶段：实现中

实现位置：分支 `bots/model`。开关：Settings › Experimental › Bots，默认关。

## 目标

一个 Bot 管一个方面。它把要做的事变成任务，自己做或分出去。人只看两样：需要他定的，和做成了什么；想看过程再点开。

三样东西：**Bot 是职责，不会结束；任务是有终点的事，步骤也是任务；决定是只有人能答的问题。** 对话、回合、消息沿用现有的表，只是干活的地方。

代码里的唯一来源：类型、状态函数、选择器在 `shared/src/botWork.ts`；服务接口在 `backend/src/services/bots/work/contract.ts`；建改 Bot 只在 `work/profiles.ts`；对话回合和这套东西只在 `backend/src/agents/botTurnPort.ts` 相接。表在迁移 `0149_bot_work.sql`、`0150_bot_routines.sql`、`0152_work_edits.sql`、`0154_work_suggestions.sql`；`0151_bot_work_only.sql` 删掉旧的任务、步骤、账本表。

每台机器一份快照，各读各的，在 `frontend/src/state/bots/workStore.ts` 合成一份；远程的请求走连接的代理，id 在 `botWork.ts` 进出时换成窗口里的写法（`botIdentity.ts`）。

窗口读一次 `GET /bots/snapshot` 就画得出来：Bot、没关的任务和刚关的、决定、它提议的（`suggestions`）、正在做什么，外加两样查出来的：Bot 做的页面（`made`，看页面第 1 版是谁写的；在任务里做的带上那件顶层任务的 id 和名字）和 Bot 之间说的话（`talk`）。`GET /bots/conversations/:nodeId` 说一个对话属于哪个 Bot、哪件任务，通知和链接靠它落到对的地方。

## 规则

### 任务和决定
- R1 Bot 之间平级，层级只长在任务上。交给别的 Bot = 建一个 `bot_id` 是对方的子任务。
- R2 步骤 `place=inline`，在父任务的对话里做；分出去的 `place=own`，有自己的对话。
- R3 只存开还是关（`outcome`）。别的状态由 `withWorkState` 算。
- R4 没关的事必须说得出在等谁。回合结束后算出来是 `nobody`，就叫醒负责的 Bot 一次；再一次还是说不出，变成一条决定「Stopped here. Go on?」。用户自己取消的不叫醒。
- R5 花钱、对外、删除、发布（`stakes` 不是 `none`）一定由人答。其余的，能反悔且在它的职责之内，Bot 可以自己定，记 `answered_by=bot`，人随时能改。
- R6 问题问完不等，先做不依赖答案的步骤；回答后用 `wakes` 开新回合。工具审批和回合里的提问跟着回合走，回合结束就 `expired`，回答走它原来的路径。
- R7 默认只露出：要人定的、关掉的顶层任务、失败、Bot 替他定的。步骤在卡片和任务页上，原始过程要点「Open conversation」。
- R8 「做了什么」是查询，不是模型写的总结。没有新东西时 `result` 留空，不显示。
- R9 Bot 每回合开头带上没关的任务，和上一回合之后变过的任务、决定。没有账本，没有游标表。
- R11 `detail` 是 Bot 的改写，可能漏掉人定的限制。所以任务每回合开头另带人的原话：开这件任务的那条消息（连同插进那次回复的话）、之后说过的最近 20 句、Bot 从主对话转达时的那条消息；子任务带整件任务的。附件列出路径，第一次读到时直接交给它。人没改口的限制都算数。只查现有的消息，不另存（`work/asked.ts`）。
- R10 任务和决定只有这两张表，不写进 Pages 的任务库。普通对话里等人的事仍在首页和 Today，不进 `decisions`。

### 几个 Bot
- C1 没有「群」。顶层任务的子任务里有两个以上 Bot，它的页面就画成图：一列一个 Bot，一行一步，线是 `after_id`。
- C2 负责的只有一个，就是顶层任务的 `bot_id`。
- C3 页面里只有三种话：Bot 问 Bot，交接，人说的。
- C4 人的话有一个收件人，默认是负责的 Bot；点脸换人。
- C5 做砸了退回去：那一步 `failed`，后面加「修」和「再试」，原来等它的改成等「再试」。不改写历史。
- C7 一步先自己换一个办法，最多一次；还不行变成决定，`why` 写试过什么。
- C8 停：`halted_at`。它下面的都停，正在跑的回合取消，它的决定先收起来。接着做 = 清掉它，叫醒负责的 Bot。停不是失败，不通知。
- C13 停用一个 Bot：没关的任务一起停，决定收起来。能撤回。
- 内置的 Michi 第一次打开时建好，名字和脸不能改，不能停用（owner 2026-12-18）。
- 换了模型或权限，这个 Bot 的对话下一回合起都用新的；没关的任务用开始时的，关了再换（owner 2026-12-18）。

### 干活时说话
- D1 说一句，先停手：取消这一回合，带着这句话开新回合。例外：只问进度或只是问一句（`onlyAsks`），折进正在跑的回合；人刚批准的那个动作还在跑，等它跑完马上读（`after_action`）；任务已经被停住，任务照改，但不接着做（`kept_stopped`）。
- D2 `detail` 就是目标，只在目标真的变了时才改（京都换成金泽），要不要改由 Bot 判断，名字不合适了也一起改（`title`，它的对话跟着改名，人改过名的不动）；补充、限制、换一处做法都不改它，原话会跟着每一回合走（owner 2027-01-02）。它是写给干活的对话的：进行中的任务页不显示它，做完以后收在 `N steps` 里，点那段话看到他说过的每一句（`words`）（owner 2027-01-02）。平时不标改了什么；只有人开着这一页说了话、由此改的那一次，受影响的步骤亮约 1.4 秒后淡掉。
- D3 每一步重新过一遍：留着、重做（写 `why`）、不用做了（划掉，写 `why`）、新加。
- D4 有没读的话，不能收工。做完以后再说话，同一件任务重新打开。
- D5 在问题下面打的字，由 Bot 判断是不是答案。只有答案会关掉问题；用不上的问题由它收回。
- D6 等外面：写在等谁、什么时候再问（`waits_for`、`check_at`）。灰的，不进 Needs you。
- D7 定时没跑成：先自己再试一次。还不行，看原因：自己会好的（登录或凭证失效、用量或限流、断网）不问，到下个时间照常跑，一天没有一次跑成才问；下个时间在一天以后的，和其他原因一样马上问（owner 2026-12-31）。问就是变成一件任务加一条决定。同一个原因只问一次。处理完，漏掉的那次马上补跑。没读到算没跑成，不算「没有新东西」。
- D8 「正在做什么」取自最近一次动作和它的次数，不靠它自己报。

### 在它做的东西上写评论（owner 2026-12-22）

只管 Bot 做的、有文件的页面（HTML、Markdown；图片能写评论，没有版本）。原生页面有自己的改动记录。

- E1 人只做一件事：选中一处，写一句。就是查看器里的 Pin 和选中文字后的 Note，存成页面上的一条笔记；在 Bot 的页面上，写完就交给它（`comment`），不用再点发送。
- E2 评论是一句话，说给做出这张页面的那件任务（D1、D4 照旧，做完的会重新打开）。页面不是在任务里做的，第一句评论开一件新的，后面的都说给它。`WorkWord.on` 记着是哪张页面、哪条笔记、钉在哪。交过的不再交第二次。
- E3 Bot 用 `edit_place` 改那一处：原来的字、它选的、至多两种别的写法。有几种写法时，每种给一个名字让人挑：改字就是那几个字，改样子就是两三个词（Warm grey），因为那时写法本身是代码。存进 `work_edits`。那条笔记打 ✓，那一处的钉子换成 `1/3`。用别的办法改也行，只是没有版本；任务做完时，读过的评论打 ✓。只是问一句的不打：Bot 的回答写在那条笔记下面，钉子是它的脸和一个气泡，看过了由人打 ✓。
- E4 点 `1/3`：那句评论、每个版本、Before，再写一句。指着就在画面上预览，点了才换，移开还原。换版本只改那几个字（`shared/src/workEdits.ts` 的 `withEditVersion`，前后端同一个函数），不叫模型。
- E5 那几个字后来又被改过，就不换，说一声（409）。同样的字有好几处又分不出是哪一处，也不换。
- E6 版本留 7 天（`WORK_LIMITS.editWindowMs`），到期删掉，文件停在最后选的那个。
- `work_edits` 随页面或任务删除级联清除；完整 data.db 备份会保留它，便携 JSON 备份不导出这些临时版本（和任务、原生页面历史一样）。
- 标记钉在评论的地方，不去算「源文件的这一段画在哪」：Bot 可能改的是样式或脚本，评论在哪，人就在哪看。

### 它提议的（owner 2026-12-24）

没人叫它做、但它做事时看出来值得做的下一件事。只在 Tasks 里列着，人按 Start 才变成任务。

- S1 只有两个来源：一件做完的任务，一次有发现的定时运行。就在那一次里顺手写（`suggest_task`），不为提议另外跑一次。任务没做成（`outcome` 不是 `done`）就不露出。
- S2 一个 Bot 最多留 2 条，满了就不收新的。
- S3 按 × 就不再提：标题一样的不收，最近 10 条被拒的写进它任务和定时运行的回合开头。× 之后能 Undo。
- S4 过了它写的时间就自己消失；没写时间的留 14 天。
- S5 不通知，不进 Needs you，左栏和栏目图标都不计数。
- S6 Start 只是同意开始做；花钱、对外、删除、发布照样问（R5）。写提议的那一回合读过外面的内容，开出来的任务也算读过。

### 它记得什么（C12）

「What Travel remembers」是一页，不随笔记变长：最多 4 个主题，每个最近的 3 句，装不下的主题只点名，最后写一共几条。来源是这个 Bot 的对话留下的 Michi Memory（`work/memory.ts`）。你说的、你改过的是正文色，它学的淡一档，上次看过以后新学的有底色。点一句：去那次对话、写一句对的、忘掉（走 Michi Memory 现有的接口）。句子就是笔记原文，不另外叫模型重写。

## 工具

除了 `suggest_task`、`change_routine` 和 `stop_task`，说明文字用实测过的（claude-sonnet-5-6，3 件任务 × 3 种做法 × 2 次）。加了 `task_change` 又先停手之后，改目标后照旧打勾的旧步骤从 6 降到 0，没读就收工从 1/6 降到 0/6。`task_change` 的说明 2027-01-02 改短后又测过一次：同一件行程任务说 6 种话，新旧各 24 次（claude-sonnet-5-6 每种 3 次，claude-opus-5-6 每种 1 次），只测说完那一回合。不该改目标的 20 次里，改了目标的从 16 次降到 0；换目的地的 4 次都改了，要求一条没丢；该重做和该去掉的步骤两版都找对了。同一天加了 `title` 再测 24 次：换目的地的 4 次都改了名字，其余 20 次没有一次改名，有 1 次（不要费用表）改了目标。

| 工具 | 主对话 | 任务对话 | 说明（给模型的原文） |
|---|---|---|---|
| `open_task {title, detail, bot?, after?, workspace?}` | ✓ | ✓ | Start one piece of work with a conversation of its own. In a task, it becomes a part of that task; name another Bot to hand it over. |
| `say_to_task {task, text}` | ✓ | ✓（只对它分出去的） | Say something to a task that is going on. |
| `task_steps {steps:[{title}]}` | | ✓ | Write down the steps of this task, before you start. 3 to 6, each a few words, in the user’s language. The user sees them. Call it again to add steps at the end. |
| `task_step {id, state, result?, did?}` | | ✓ | Say where a step stands: working when you begin it, done with a one-line result when it is finished, failed, or dropped when it is not needed any more. `did`: up to five short lines of what you did for it. |
| `task_change {title?, detail?, redo, drop, add, withdraw, answers, reply}` | | ✓ | Call this first when the user says something while the task is going on, with what it changes. `title` and `detail` only when the goal itself is another one now: their own words stay with the task anyway. A step you do not name still holds; `redo` has to be done again or differently, `drop` is not needed any more, `add` is new. `withdraw` names questions you asked that no longer matter. `answers`: only when what they said answers an open question. |
| `edit_place {comment, old, new, options?, names?}` | | ✓ | Change one place in the file of a page comment. old must be an exact passage that occurs once. If several ways are right, or a value comes from your guess rather than the user or the file, always give options: up to two other complete replacements, each with a name. Leave options out when only one way is right. The file comes from the comment, never from a path you choose. |
| `task_ask {step?, question, why?, options, pick?, act?, stakes, decide, due?}` | | ✓ | Ask the user something only they can decide. It does not wait: go on with the steps that do not depend on the answer. The answer comes as a message. Anything that costs money, goes to other people, deletes or publishes something is always theirs. `decide: "me"` records a choice you make yourself, only when it can be undone and lies within your duty; the user sees it and can change it. |
| `task_wait {step?, who, check_at?}` | | ✓ | You wait for someone or something outside: say who, and when to look again. |
| `task_finish {result, answer, outcome?}` | | ✓ | The whole task is done. `result` and `answer` are all the user gets: they do not read this conversation. |
| `suggest_task {title, why, detail, until?}` | | ✓ | **没有实测过。** Leave the user one suggestion: a task you could do next, that nobody asked for and that this work showed is worth doing. It starts only if they say so. Only something concrete that you can do and that lies within your duty; never a question, a reminder or a part of this task. Most work leaves none. |
| `ask_bot {bot, question}` | ✓ | ✓ | Ask another Bot one question. The answer comes back here. |
| `create_routine {name, schedule, prompt}` | ✓ | | Create a scheduled routine you run. |
| `change_routine {routine, state?, name?, schedule?, prompt?}` | ✓ | | **没有实测过。** Pause a routine of yours, turn it on again, or change its name, times or instructions, when the user asks. Pausing takes effect at once; every other change waits for the user’s yes on a card. Pass only what changes; with the id alone it gives the routine as it is, instructions included. |
| `stop_task {task, state}` | ✓ | | **没有实测过。** Stop a task of yours, or let a stopped one go on, when the user asks. It takes effect at once, for the parts of the task too. |

主对话另外有普通工具里的 `list_tasks`、`michi_docs`、`memory_search` / `save` / `update` / `delete`、`read_settings`、`update_settings` 和 `edit_bot`（`MAIN_ORDINARY_TOOLS`）。

### 在对话里改设置（owner 2026-12-30）

- 只在人刚发的那一回合里改，而且只在主对话：任务和定时运行里没有这些工具。
- 停下来的马上生效：定时的暂停、任务的停和继续。定时的重新打开、改时间、改内容出卡片。
- `edit_bot`（`botEditTool.ts`）普通对话也有：名字、脸、颜色、模型直接改；职责、Where、新建、归档、恢复出卡片；读过外面的内容以后都出卡片。
- 权限不能在对话里改，工具会拒绝并说去哪里改。Workflows、Claude Code mode 和 Bots 的开关也只在 Settings。
- 普通对话里 `list_scheduled_jobs` 写明一条定时是哪个 Bot 的。

`ask_bot` 只问同一个 workspace 里的 Bot；别的 workspace 用 `open_task` 交过去。Bot 的对话里没有 `steps`、`ask_user`、`show_blocks` 的提问卡：同一件事只有一条路。

## 界面

长相和位置按 2026-12-23 定稿的 Mock。界面文字英文，尽量少字。

- **左栏**：上面 Needs you，下面 Bots。Needs you 一条：Bot 的脸、问题（最多两行）、任务名、期限（今天是强调色）。点开的是那个 Bot 的对话，问题在任务卡那一步上原地打开；对话里没有这张卡时才打开任务页。眼睛图标 = 只看 Needs you。Bots 下面只有 Bot，一个两行（owner 2026-12-26，mock `mocks/bots-sidebar/` A）：名字和时间，下面一句话。这句话先后是：`Waiting for you`、做完或没做成还没看过的结果、正在做的动作（只写动作，不写任务名和次数，至少停 5 秒再换）、在等谁、`Stopped`；闲着时是最近一件任务的结果，7 天里没有就写它的职责（`botLine.ts`）。脸跟着变，右下角的记号说还有什么开着：实心点、转圈、虚线圈。6 个以内脸 40px、那句话最多两行；多于 6 个脸 34px、一行，闲着的只剩名字。位置不变。只有 Michi 一个时下面留一行 New Bot。**不放任务，不放进度，不放竖条，不放未读点**。
- **和 Bot 的对话**：最上面 Since you left（做完的、失败的、它替你定的，后者右边有 Change）；任务卡：名字、`2 of 6`、每一步一行：状态图形、名字、右边一句话；做完以后只剩名字，和名字下面完整的一句结论（owner 2026-12-24）；最下面是这件任务做的东西，图标加名字，最多 3 个，再多就 2 个和 `+N`（打开任务页）（owner 2026-12-28）。运行中的回合也不显示 working、thinking 和工具行。有问题的那一步右边写的是问题本身，按下去在卡里打开（原因、选项、按钮），不去别的页。输入框只有一行：`Message Travel` 和发送，图和文件直接拖进来，没有模型和权限。回复还在跑时发的话默认 Steer 进去（owner 2026-12-24），runtime 不收就留在队列里。
- **在对话里回答**：一次只打开一个问题；开着时输入框是 `Or say it your way`，写的字回答它。答完，这个对话里下一个问题自己打开；输入框里有没发的字时不自动打开。看不到任何一个在问的步骤，或者打开的那个滚出去了，输入框上面浮一行：黄点、问题、不止一个时的个数、箭头；按下去滚回去并打开。审批不能在这里答，卡里只有 Open conversation。
- **右边一栏**：文件、任务、Bot 详情共用一个宽度，记在 `panelWidths` 的 `bot-side`；没拖过时占一半。拖左边的线，它至少 360、对话至少 400，拖到头就停住；单击在最宽和最窄之间换，双击回到一半。放不下 360 + 400 时这一栏盖住对话，关掉就回来。文件、对话、Tasks 和 Artifacts 可以 Zoom（⤢ 或 ⇧⌘↵）：在 Bots 里占满，再按一次或 Esc 回到原来的宽度。文件顶上只有一行：标题还看得见时写它放在哪，滚过去以后写标题；去 Pages 在 ⋯ 里。手机铺满。
- **Bot 详情**（owner 2026-12-28，mock `mocks/bots-task-artifacts/`，`BotDetails.tsx`）：Bot 顶上只有一个按钮，在右边一栏打开它，再按关掉；三个标签 Tasks、Artifacts、Settings，打开时是上次看的那个；换一个 Bot 时跟着换。Every Bot 是两个列表共用的：列所有 Bot 的。Zoom 时左边是列表（460），右边是打开的那一件，那一件自己不再有 Zoom 和 Close。手机是单独一页。
- **Tasks**：Needs you（问题一条一行，点开就在这里答，答完下一个自己打开）、Working、Waiting（停住的也在）、Suggested、Scheduled、Done（收着），没有东西的组不出现。一件任务：名字、现在的一步和它在做什么、`1 of 5`，按数字在原地展开步骤，按名字在同一栏打开任务页，Back 回来；Every Bot 时名字后面是脸。Scheduled 的一条在原地展开：最后说了什么、最近几次、Run now 和开关。Add a task 直接开一件任务，写的字就是目标，不经过对话。
- **Artifacts**：Bot 做的所有页面和文件，按日期分组：缩略图、名字、类型和来源任务、时间。搜名字、任务名和类型。点开在同一栏，Back 回来；名字下面是来源任务，按下去打开它。只列存成 Artifact 的，没存的文件不在这里；任务和定时运行的说明里要它做完就存（`botInstructions.ts`）。
- **任务页**：名字、在这一页上刚说的话和回复、步骤一条一条（不显示任务原文，owner 2027-01-02），点开看做了什么；有问题的那一步自动打开，选项是单选卡，最后一个主按钮用 `act` 的字，右边 Open conversation。底下输入框 `Or say it your way`。右上：停、开分支、关（手机没有关，用外壳的 Back）。做完以后（owner 2026-12-24，mock `mocks/bots-task-result/`）换成：完整回答（`answer`，没有就用 `result`）、这件任务做的东西、`N steps` 一行，任务原文和步骤都收在里面。做的东西（owner 2026-12-28）：能预览的里面最新的一个是大图，其余一行一个；另外的多于 3 个时先列 2 个和 `N more`。点了在右边原地打开，Back 回来，标题右边 `‹ 2 / 3 ›` 换到这件任务的下一个。在进行中列在步骤下面，写着多久前更新。重新打开时回到步骤，回答留着，下次收工不给新的就还是它。
- **几个 Bot**：步骤画成图，下面是它们之间的话，输入框右边是收件人的脸。
- **Settings**：脸、名字、职责，都在原处改，改了就生效，没有 Save；Where、Model、Permissions、Memory、Archive。定时的在 Tasks 里，做的东西在 Artifacts 里。
- **记忆一页**：Settings › Memory 打开，右边是主题名，一条都没有就没有这一行。脸、`What Travel remembers`、每个主题一段话；点一句：Open conversation、Correct、Forget。Forget 先从页面上拿掉，Undo 的提示过去以后才真的删（删了的笔记接口还原不了），这段时间里关窗口就马上删。
- **Where 怎么选**：Every project 和最近用的 4 个项目直接点，其余和文件夹在 `N more` 里搜，可以连着选几个；建的时候和 Settings 里是同一个（`BotPlaces.tsx`）。
- **建一个**：只要名字。脸由名字算出来，避开已有的。连着别的机器时多一行 Runs on，Where 和 Model 跟着换成那台机器的。
- **别的机器上的 Bot**（owner 2026-12-26）：一个 Bot 只在一台机器上，不复制。窗口里有哪台远程机器的 workspace，就读那台的 Bot。左栏一台机器一组，Needs you 合在上面；对话顶上名字后面写机器名。断线满 5 分钟才说（和 Pages 一样）：组名右边 Offline，脸闭眼、只剩名字（断线前在做什么已经不作数），输入框换成一行「Build box is offline」和 Reconnect；还没读到过那台的 Bot 时马上说。
- **状态图形**：`needs_you` 黄色实心点；`working` 转圈；`waiting` 虚线圈，字淡；`done` 灰勾；`failed` 灰叉，不用红；`stopped` 两竖；`dropped` 名字划掉。
- 复用：`frontend/src/components/ui`、`ComposerShell`、`StepsCard` 的行、`chatBubbles.css`、`BottomSheet`、`HoverTip`、`Segmented`。新样式先看 `docs/design/ux-guidelines.md`。

## 还没做

- 在任务页上直接批准工具调用（现在要点 Open conversation）。
- 把一个 Bot 搬到另一台机器；Dev 的窗口看 Mac 上的 Bot（连接只有 Mac → Dev 一个方向）。
- 远程 Bot 的记忆在别处改了，开着的记忆页不会自己更新，重新打开才读到。

## 没试过

用真实 agent 只在 Claude 上跑过；定时的建、停、恢复另外在 Kiro 上跑过（2026-12-30）。没试过：Codex 上的这些、Codex 和 Kiro 上的先停手，几个 Bot 一起做一件任务，十分钟以上的任务，`suggest_task` 会不会提得太多或太少，停在一条长命令中间，真手机和 WebKit。
