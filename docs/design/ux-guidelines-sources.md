# Michi UX 准则 · 证据附录

本页是 [ux-guidelines.md](ux-guidelines.md) 的来源记录：每个标签对应的书目、入选理由、用到它的规则、实际读过的材料和证据局限；文末是书本建议与 Michi 选择的冲突、不采纳的建议和推荐阅读顺序。

核查口径：
- 规则只采用核查后 verdict 为 kept 或 corrected 的原则。没有原则仅凭记忆（recall-only）入选。已核查标签必须支持规则的核心主张，不只是相关主题；只有未核查来源支持的部分，正文写成"据 [X] X-NN，未核查"（现无）。
- AI 组（[NOE] [PAIR] [HAX] [HOR] [LS] [CALM] [IRO] [HCAI] [HIG]）与其他组一样经过二次核查：63 条原则 kept 45、corrected 18、dropped 0，所有引文都在原文里逐字找到。改正的要点见"被核查剔除的原则与改正要点"一节，主文档据此收窄了 UX-ST-01、UX-AG-01、UX-AG-05、UX-AG-06、UX-AG-08、UX-AT-01、UX-AT-03、UX-AT-04、UX-SE-04 的措辞。
- 主文档每条规则的标题行最多两个书目标签，至少一个已核查书目标签或一个 `[OWNER 日期 ref]`。WCAG 标签带准则编号，如 [WCAG 1.4.1]。
- 书名标签下混有书外材料：[DTUI] 含 Shneiderman 1996、1997 年论文和 HCAI 2020 预印本（规则里写作 [DTUI·SH-10]）；[SAF] 含 UI for AI Team 2026 年文章；[NOE] 含作者 2024 年文章和 2026 年播客；[HCAI] 含作者 2020 年预印本和 2021 年杂志文章；[CALM] 含 Weiser & Brown 1995 年论文；[CG]、[HAX]、[HOR]、[LS]、[IRO] 本身是论文。
- "primary"指作品本身或作者、出版方发布的原文（全文、授权书摘、样章、规范、目录）；"secondary"指第三方解读、课程材料、书评、百科，以及作者在书外写的文章、论文、讲义和另一本书。
- 页码只写核查时对过的；没有对过的只写章节名。原则 ID（如 DOET-06）是核查记录里的编号。

## 认知与可用性

### [DOET] The Design of Everyday Things
- 书目：Don Norman，*The Design of Everyday Things: Revised and Expanded Edition*，Basic Books，2013-11-05，平装 ISBN 978-0-465-05065-9（版权页另列电子书 ISBN 978-0-465-00394-5；英国版 MIT Press）。
- 入选：意符、映射、反馈、概念模型、slip 与 mistake 是交互设计的基础词汇。MIT 6.831（2011 OCW，无指定教材）列为推荐书；GT CS 6750 书单列为可并行阅读的经典；UW CSE 440 有专讲一节。
- 规则：UX-IA-02、UX-IA-09、UX-IA-10、UX-ST-07、UX-AG-06、UX-IN-02、UX-IN-05、UX-RV-01、UX-RV-02、UX-RV-03、UX-PH-02、UX-SE-05。原则 DOET-01…08。
- 读过：
  - primary：修订版目录 https://jnd.org/books/the-design-of-everyday-things-revised-and-expanded-edition/
  - primary：修订版序言 https://jnd.org/preface-design-of-everyday-things-revised-edition/
  - secondary（作者另文）：https://jnd.org/signifiers-not-affordances/ ；https://jnd.org/apples-products-are-getting-harder-to-use-because-they-ignore-the-principles-of-design/
  - secondary：NN/g https://www.nngroup.com/articles/two-ux-gulfs-evaluation-execution/ ；https://www.nngroup.com/articles/natural-mappings/ ；https://www.nngroup.com/articles/slips/ ；https://www.nngroup.com/articles/modes/
  - secondary（课程书单）：https://ocw.mit.edu/courses/6-831-user-interface-design-and-implementation-spring-2011/pages/syllabus/textbooks/ ；https://omscs6750.gatech.edu/
- 局限：正文未读。DOET-02/03/04/05 依据 NN/g 和读书摘要；DOET-03 的第三方佐证（Medium 摘要、CUNY 课程页）和 UW CSE 440 讲义的 URL 未录入。icon plus label 出自作者 2015 年文章，不是书中原文。序言"好设计难被察觉"一句不用于支持"同步零 UI"，那是引申。七阶段名称按通行表述。

### [JOH] Designing with the Mind in Mind
- 书目：Jeff Johnson，*Designing with the Mind in Mind*，3rd ed.，Morgan Kaufmann，2020-08-14（©2021），ISBN 9780128182024。
- 入选：把各家准则追溯到知觉与认知心理学，准则冲突时可据此取舍；爱丁堡大学 HCI 课件大量引用。
- 规则：§2.4、UX-ST-06。原则 JOH-01…07。
- 读过：
  - primary·目录：https://shop.elsevier.com/books/designing-with-the-mind-in-mind/johnson/978-0-12-818202-4
  - primary（第 1 版样章）：https://booksite.elsevier.com/samplechapters/9780123750303/02~Chapter_3.pdf
  - primary（第 2 版授权样章）：https://www.uxmatters.com/mt/archives/2014/05/designing-with-the-mind-in-mind-simple-guide-to-understanding-user-interface-design-guidelines-secon.php
  - secondary：https://sobrief.com/books/designing-with-the-mind-in-mind ；爱丁堡大学 HCI 课件
- 局限：第 3 版正文未读。JOH-02/03/04 为第三方转述（JOH-03 的 Quizlet 材料 URL 未录入）。JOH-07 的时间数值未读到，Michi 用 Nielsen 的 0.1/1/10 秒。JOH-05 只要求一个概念一个名字，不主张用哪个词；它的机制（熟悉的词自动识别，陌生词占用短时记忆）倾向熟悉的词。

### [KRUG] Don't Make Me Think, Revisited
- 书目：Steve Krug，*Don't Make Me Think, Revisited*，3rd ed.，New Riders，©2014（2013-12-23 发行），ISBN 978-0-321-96551-6。
- 入选：最普及的可用性入门；三条定律、扫描与 satisficing、善意水库。
- 规则：UX-AG-02、UX-CT-01、UX-PH-02、UX-PH-03、UX-SE-02、UX-LR-01。原则 KRUG-01…08。
- 读过：
  - primary：Pearson 样章（目录、第 4 章、索引）https://ptgmedia.pearsoncmg.com/images/9780321965516/samplepages/0321965515.pdf
  - primary（第 1 版）：https://www.oreilly.com/library/view/dont-make-me/0789723107/ch06.html
  - primary（早期版本文字）：Peachpit tipsheet http://ptgmedia.pearsoncmg.com/imprint_downloads/peachpit/peachpit/promo/Dont_Make_Me_Tipsheet.pdf
  - secondary：https://uxpamagazine.org/do-you-trust-me-enough/
- 局限：第 1–3、5–13 章正文未读。KRUG-05/07/08 证据为第三方（Quizlet、livelib、Medium、webtan，URL 未录入）；KRUG-07 关于隐藏手势、扁平设计的具体论断只核到索引主题。KRUG-02 的脚注承认：同一路径要反复走时，点击次数的价值会上升。"可用性即礼貌"是第 2 版新增的章。

### [LAWS] Laws of UX
- 书目：Jon Yablonski，*Laws of UX*，2nd ed.，O'Reilly，186 pp，ISBN 9781098146955（O'Reilly 标 2024-01，作者网站写 2024-03）；配套网站 lawsofux.com。
- 入选：Fitts、Hick、Doherty、峰终、Tesler 等效应的速查来源。
- 规则：UX-ST-02、UX-ST-05、UX-AG-05、UX-SE-01。原则 LAWS-01…10。
- 读过：
  - primary（作者网站）：https://lawsofux.com/ 及 doherty-threshold、hicks-law、fittss-law、peak-end-rule、zeigarnik-effect、teslers-law、jakobs-law、goal-gradient-effect、von-restorff-effect、paradox-of-the-active-user、working-memory、millers-law 各页
  - primary·目录：德国国家图书馆第 2 版目录 https://d-nb.info/1321544243/04
- 局限：书的正文未读，内容来自作者网站。Zeigarnik、目标梯度、主动用户悖论、工作记忆只是网站条目，不是书中章节。LAWS-01、LAWS-06 的网站原文推荐人为进度和刻意延迟（"Purposefully adding a delay…"、"Progress bars help make wait times tolerable, regardless of their accuracy"），主文档只取 LAWS-06 的"清晰进度能激励完成"，不把 [LAWS] 用作"进度只往前走"的依据（见不采纳）。

### [NIE] Usability Engineering 与 10 Usability Heuristics
- 书目：Jakob Nielsen，*Usability Engineering*，AP Professional，1993（Morgan Kaufmann 平装 ISBN 0-12-518406-9）；*10 Usability Heuristics for User Interface Design*，NN/g，1994-04-24，2020 修订措辞，2024-01-30 复审；方法原始论文 Nielsen & Molich，CHI'90 pp.249–256。
- 入选：最通用的启发式评估清单；0.1/1/10 秒响应限值。
- 规则：§2.4、UX-ST-01、UX-ST-02、UX-ST-08、UX-AG-02、UX-AG-06、UX-AG-07、UX-IN-03、UX-IN-07、UX-RV-05、UX-PD-01、UX-PD-02、UX-CT-03、UX-AT-07。原则 NIE-01…11。
- 读过：
  - primary：https://www.nngroup.com/articles/ten-usability-heuristics/
  - primary（书第 5 章节选）：https://www.nngroup.com/articles/response-times-3-important-limits/
  - secondary：https://www.nngroup.com/articles/usability-heuristics-complex-applications/ ；https://www.nngroup.com/articles/how-to-conduct-a-heuristic-evaluation/ ；https://www.nngroup.com/articles/modes/ （NIE-05）
- 局限：书的其他章节未读；MIT 6.831 OCW 书单把它列为三本推荐书之一，评语 "Somewhat dated but still useful"（URL 见 [DOET]）。H1 的 appropriate 修饰反馈的形式和时机，不限定范围；"有后果的动作必须告知"是 H1 页上的 tip。NIE-10（3–5 人独立评估）为 NN/g 转述，未进入规则。

### [SEOW] Designing and Engineering Time
- 书目：Steven C. Seow，*Designing and Engineering Time: The Psychology of Time Perception in Software*，Addison-Wesley，2008，ISBN 978-0-321-50918-5（纸书绝版，有电子版）。
- 入选：Michi 的核心体验是等待；这本书专讲主观时间、进度分类、时间表达和容忍度。
- 规则：UX-ST-03、UX-ST-04、UX-ST-08、UX-AG-07、UX-IN-01、UX-RV-05。原则 SEOW-01…07。
- 读过：
  - primary：Pearson 样章（前言、第 7 章全文、索引）https://ptgmedia.pearsoncmg.com/images/9780321509185/samplepages/0321509188_Sample.pdf
  - primary·目录：https://www.oreilly.com/library/view/designing-and-engineering/9780321562944/toc.html
  - secondary：https://www.dynatrace.com/resources/ebooks/javabook/how-humans-perceive-performance/
- 局限：第 1–6、8–11 章正文未读。p.102 允许事后报告用时用于诊断和性能评估；p.109 说运行中跳秒的计时器等于邀请用户掐表，只留"除非有充分理由"的余地。SEOW-03 的"确定时刻可精确"是研究员推论，样章无此句。SEOW-08（20% 规则）为第三方佐证；SEOW-09 的技巧只核到名称，未进入规则。

### [CMN] The Psychology of Human-Computer Interaction 与 KLM
- 书目：Stuart K. Card、Thomas P. Moran、Allen Newell，*The Psychology of Human-Computer Interaction*，Lawrence Erlbaum，1983，ISBN 9780898592436；"The Keystroke-Level Model for User Performance Time with Interactive Systems"，CACM 23(7)，1980-07，pp.396–410。
- 入选：KLM 和 GOMS 是比较专家操作成本的定量工具，适合键盘为主的 shell。
- 规则：§2.1、UX-IN-01、UX-IN-06、UX-RV-06。原则 CMN-01…06、CMN-08。
- 读过：
  - primary：KLM 论文全文（CMU 档案扫描）https://iiif.library.cmu.edu/file/Newell_box00072_fld05094_doc0001/Newell_box00072_fld05094_doc0001.pdf
  - primary·目录：https://external.dandelon.com/download/attachments/dandelon/ids/DE0043340FD9A7B9B06E8C12578CE003BFCBF.pdf
  - secondary：https://en.wikipedia.org/wiki/Human_processor_model ；https://en.wikipedia.org/wiki/GOMS
- 局限：书的正文未读；MHP 参数来自 Wikipedia；KLM 的 Michi 示例时间是核查员按论文算子推算的。KLM 只适用于专家的例行任务（CMN-05）。

## 交互设计

### [AF] About Face
- 书目：Alan Cooper、Robert Reimann、David Cronin、Christopher Noessel（with Jason Csizmadi、Doug LeMoine），*About Face: The Essentials of Interaction Design*，4th ed.，Wiley，2014-09-02，ISBN 978-1-118-76657-6。
- 入选：行为层的经典教科书；perpetual intermediates、posture、excise、undo 体系都出自这里。
- 规则：§2.1、UX-IA-04、UX-AG-03、UX-AG-04、UX-AG-09、UX-IN-06、UX-RV-06、UX-PD-03、UX-AT-01、UX-PH-01、UX-SE-01、UX-LR-02。原则 AF-01…08。
- 读过：
  - primary·目录：https://search.library.wisc.edu/catalog/9911147356302121
  - secondary（课程幻灯片，转引书中原则句）：https://athena.ecs.csus.edu/~buckley/CSc238/Cooper_Ch10_F2016.pdf 及同目录 Ch8、Ch9、Ch11、Ch12、Ch14、Ch15、Ch16
- 局限：无合法全文；原则句来自幻灯片转引，未对照书页。persona 的 experience / end / life goals 不在 AF-01…08 里，主文档不引。AF-08：破坏性命令不配快捷键，带不带修饰键都一样。第 16 章：用户群习惯分裂时 designers must offer both idioms。

### [ID] Interaction Design: Beyond Human-Computer Interaction
- 书目：Yvonne Rogers、Helen Sharp、Jennifer Preece，*Interaction Design: Beyond Human-Computer Interaction*，6th ed.，Wiley，2023-04，ISBN 9781119901099。
- 入选：使用最广的 HCI 入门教科书；注意、记忆、心智模型、外部认知。
- 规则：UX-AG-05、UX-RV-02。原则 ID-02、ID-05、ID-06、ID-07。
- 读过：
  - primary·目录与章节目标：https://www.oreilly.com/library/view/interaction-design-6th/9781119901099/c03.xhtml 、c04、c06
  - secondary：爱丁堡大学 THF 课件 https://opencourse.inf.ed.ac.uk/sites/default/files/https/opencourse.inf.ed.ac.uk/thf/2026/thf-week4-cognitionprelecture.pdf ；Lueg et al. 2019 摘要 https://experts.illinois.edu/en/publications/close-encounters-of-the-fifth-kind-recognizing-system-initiated-e
- 局限：设计启示多来自基于早期版本的二手材料（课件作者顺序对应第 5 版），与第 6 版是否一致未核实。ID-02（UX-RV-02 在用）只有 UVic 讲义（基于早期版本）一个来源；ID-07（UX-AG-05 在用）依据 IxDF 和 Bath 讲义；这三份的 URL 未录入。

### [DTUI] Designing the User Interface（含 Shneiderman 的三篇论文）
- 书目：Ben Shneiderman、Catherine Plaisant、Maxine Cohen、Steven Jacobs、Niklas Elmqvist、Nicholas Diakopoulos，*Designing the User Interface*，6th ed.，Pearson，2016-04-20（©2017），印刷版 ISBN 978-0-13-438038-4（Pearson+ eText 2021，ISBN 9780137503889，仍为第 6 版）。论文：Shneiderman 1997 IUI（改编自本书第 3 版）；"The Eyes Have It"，IEEE VL 1996，pp.336–343；"Human-Centered Artificial Intelligence"，arXiv 2002.04087（SH-10，已核查）。
- 入选：八条黄金法则、直接操作、信息寻求口诀；作者对 agent 与用户控制立场鲜明。
- 规则：UX-ST-05、UX-AG-01、UX-AG-09、UX-AG-10、UX-IN-03、UX-IN-07、UX-PD-04。原则 SH-01…10。
- 读过：
  - primary：第 6 版 §3.3.4 八条法则 https://www.cs.umd.edu/~ben/goldenrules.html
  - secondary（作者论文）：https://cs.umd.edu/~ben/papers/Shneiderman1997Direct.pdf ；https://www.cs.umd.edu/~ben/papers/Shneiderman1996eyes.pdf
  - secondary（作者预印本，作者称是 HCAI 一书的节选；在本标签下只用于 SH-10，规则写作 [DTUI·SH-10]）：https://arxiv.org/abs/2002.04087
  - primary·目录：https://www.pearson.com/en-us/pearsonplus/p/9780137503889
- 局限：第 7–9、16 章正文未读；直接操作与口诀依据作者论文。SH-10 主张高控制与高自动化同时做到，并先分清必须完全由人控制的情境。SH-06（1997）批评的是自适应界面的自动变化，结论是界面可预测、有控制面板、用户模型可见，不用于支持"免去事前同意"。

### [RAS] The Humane Interface
- 书目：Jef Raskin，*The Humane Interface: New Directions for Designing Interactive Systems*，Addison-Wesley（ACM Press），2000-03，ISBN 0-201-37937-6。
- 入选：注意焦点、模式、quasimode、单一路径、反自适应、通用 undo；对依赖肌肉记忆的键盘流最相关。
- 规则：UX-IN-02、UX-RV-01、UX-LR-03。原则 RA-01…08。
- 读过：
  - primary（授权书摘）：https://ubiquity.acm.org/article.cfm?id=342022
  - primary（预览开头）：https://www.oreilly.com/library/view/humane-interface-the/0201379376/0201379376_ch03lev1sec2.html 及 §2-3、§3-3…§3-6
  - secondary：https://en.wikipedia.org/wiki/The_Humane_Interface ；Brown CS092 读书笔记 http://static.cs.brown.edu/courses/cs092/2005/bell.raskin.pdf ；Aza Raskin https://alistapart.com/article/neveruseawarning/
- 局限：页码未核对；确认框引文在二手来源中措辞不一，已不引；RA-07、RA-08 依据 Wikipedia 和 Aza Raskin。RA-05 明确把菜单项重排算作破坏习惯的自动变化，与最近使用排序冲突（见冲突表）。

### [SAF] Microinteractions
- 书目：Dan Saffer，*Microinteractions: Designing with Details*，O'Reilly，2013-05，ISBN 9781449342760。另：UI for AI Team（Saffer 发布、团队署名），"Design Principles for Future AI"，2026-02-01（书外文章，不代表本书，也不是 Saffer 个人观点）。
- 入选：把细节拆成 trigger、rules、feedback、loops & modes 四部分，可逐项设计。
- 规则：UX-AT-03。原则 SA-01…08。
- 读过：
  - primary（预览开头）：https://www.oreilly.com/library/view/microinteractions/9781449342760/ch05.html 及 ch01–ch04
  - secondary（作者文章）：https://smartdesignworldwide.com/ideas/microinteractions-details-matter/ ；https://medium.com/ux-scotland/can-a-microinteraction-become-a-signature-moment-1c664787038e
  - secondary：https://www.lukew.com/ff/1726/ux-lisbon-microinteractions ；https://medium.com/ui-for-ai/design-principles-for-future-ai-cebc9155745f
- 局限：正文只读到各章开头；SA-02/04/05 的 bootcamp 书评 URL 未录入。SA-06 里只在疑似未授权转载站出现的小节名（Spring-Loaded and One-off Modes 等）不引，其概念也不进规则（UX-LR-03 不带 [SAF]）。Saffer 支持随时间自适应，与 Raskin 冲突（见冲突表）。

### [CG] Supporting Novice to Expert Transitions
- 书目：Andy Cockburn、Carl Gutwin、Joey Scarr、Sylvain Malacria，"Supporting Novice to Expert Transitions in User Interfaces"，ACM Computing Surveys 47(2)，Article 31，pp.1–36，2014-11-12，DOI 10.1145/2659796（论文，不是书）。配读 Scarr et al. CHI 2011；Malacria et al. CHI 2013（ExposeHK）；Goguey et al. IHM 2019。
- 入选：专门讨论新手到专家过渡的系统综述：从菜单和鼠标过渡到快捷键和命令。
- 规则：UX-IA-07、UX-IA-11、UX-LR-02、UX-LR-03、UX-LR-04。原则 CG-01…08。
- 读过：
  - primary·摘要：https://dl.acm.org/doi/10.1145/2659796
  - secondary（同组作者论文）：https://www.csse.canterbury.ac.nz/andrew.cockburn/papers/blur.pdf ；https://www.csse.canterbury.ac.nz/andrew.cockburn/papers/ehk.pdf
  - primary·摘要：https://dl.acm.org/doi/10.1145/3366550.3372247
- 局限：综述全文未读；实质内容来自 2011 年论文。CG-06 的 Blur 在同一匹配类内按使用频率排序，只部分支持重排。

## 模式、信息架构与导航

### [DI] Designing Interfaces
- 书目：Jenifer Tidwell、Charles Brewer、Aynne Valencia，*Designing Interfaces: Patterns for Effective Interaction Design*，3rd ed.，O'Reilly，2020（平台页 2019-12），印刷版 ISBN 9781492051961。配读 Tidwell，*Common Ground*（1999，作者 MIT 个人页）。
- 入选：交互模式最常用的汇编，章节与 Michi 的 pane、Map、列表、命令一一对应。
- 规则：§2.1、UX-IA-01、UX-IA-03、UX-IA-04、UX-IA-08、UX-IA-11、UX-IN-04、UX-IN-05、UX-RV-03、UX-AT-07、UX-SE-03、UX-LR-01。原则 DI-01…09。
- 读过：
  - primary（预览开头）：https://www.oreilly.com/library/view/designing-interfaces-3rd/9781492051954/ch03.html 及 ch01、ch02、ch07、ch08
  - primary（作者前身作品）：https://www.mit.edu/~jtidwell/common_ground_onefile.html
  - secondary：第 2/3 版模式对照 https://note.com/toofu__/n/nf7aaab02660e
- 局限：第 3 版各模式正文未读，模式内容依据 Common Ground。

### [IA4] Information Architecture: For the Web and Beyond
- 书目：Louis Rosenfeld、Peter Morville、Jorge Arango，*Information Architecture: For the Web and Beyond*，4th ed.，O'Reilly，2015-10，印刷版 ISBN 9781491911686。配读 Rosenfeld，*Search Analytics for Your Site*（2011）样章。
- 入选：IA 标准教科书；组织、标签、导航、搜索四系统和不可见组件。
- 规则：UX-IA-03、UX-IA-10。原则 IA4-01…09。
- 读过：
  - primary（官方全文）：https://www.oreilly.com/content/the-problems-that-information-architecture-adresses/ ；https://www.oreilly.com/content/the-anatomy-of-an-information-architecture/
  - primary（预览开头）：https://www.oreilly.com/library/view/information-architecture-4th/9781491913529/ch08.html 及 ch03、ch06、ch07、ch09
  - primary·目录：http://biblio.eci.ufmg.br/wp-content/uploads/novasaq/sumario/v11/n12/information-architecture-web-beyond.pdf
  - secondary（另一本书的样章）：https://www.uxmatters.com/mt/archives/2011/06/search-analytics-for-your-site-conversations-with-your-customers.php
- 局限：第 6–10 章正文未读；第 1、5 章之外只读到开头。

### [EUX] The Elements of User Experience
- 书目：Jesse James Garrett，*The Elements of User Experience*，2nd ed.，New Riders，2010-12（©2011），ISBN 9780321683687。
- 入选：五层模型和"功能 / 信息"二元，用来判断问题出在哪一层。
- 规则：UX-SE-05。原则 EUX-01…08。
- 读过：
  - primary：Pearson 样章（目录、引言、第 4 章全文）https://ptgmedia.pearsoncmg.com/images/9780321683687/samplepages/0321683684.pdf
  - primary（第 1 版第 2 章）：http://www.jjg.net/elements/pdf/elements_ch02.pdf
- 局限：第 5–7 章未读；五层相关页码引自第 1 版。没有"一个对象一个家"的原则，UX-IA-01 改用 [DI]。

### [IFT] Information Foraging Theory
- 书目：Peter Pirolli，*Information Foraging Theory: Adaptive Interaction with Information*，Oxford University Press，2007，ISBN 9780195173321。配读 Pirolli & Card，"Information Foraging"，Psychological Review 106(4):643–675，1999；Raluca Budiu，"Information Scent"，NN/g，2020-02-02。
- 入选：解释人为什么这样找信息：信息气味、斑块、食谱；是搜索、Map、Today 设计的认知基础。
- 规则：UX-IA-05、UX-PD-05、UX-AT-02、UX-AT-05、UX-LR-04。原则 IFT-01…08。
- 读过：
  - primary：第 1 章清样 https://www.peterpirolli.com/ewExternalFiles/31354_C01_UNCORRECTED_PROOF.pdf
  - primary（论文技术报告版）：http://act-r.psy.cmu.edu/wordpress/wp-content/uploads/2012/12/280uir-1999-05-pirolli.pdf
  - secondary：https://www.nngroup.com/articles/information-scent/
- 局限：第 2–9 章未读；第 8 章只核到章名和页码；NN/g 的 information-foraging 原文地址已跳转，未读到。

### [MESS] How to Make Sense of Any Mess
- 书目：Abby Covert，*How to Make Sense of Any Mess*，作者自出版，2014（2024 年 10 周年 Collector's Edition）；作者网站免费在线全文。
- 入选：受控词表、名词与动词、地方与空间、分类形态、facet，篇幅短，可直接用来整理 Michi 的用词。
- 规则：§2.4、UX-IA-01、UX-IA-02、UX-IA-06、UX-RV-04、UX-CT-04、UX-SE-03、UX-SE-04。原则 MESS-01…09。
- 读过：
  - primary（免费全文）：https://www.howtomakesenseofanymess.com/ ，如 https://www.howtomakesenseofanymess.com/chapter/4/page/74/create-a-list-of-words-you-say/
  - primary：https://abbycovert.com/make-sense/
- 局限：在线版没有印刷页码，出处只写章与课节。

### [SUI] Search User Interfaces
- 书目：Marti A. Hearst，*Search User Interfaces*，Cambridge University Press，2009，ISBN 9780521113793；作者网站免费全文。
- 入选：搜索界面的系统综述；查询表述、结果呈现、导航与搜索结合、sensemaking。
- 规则：§2.4、UX-IA-05、UX-IA-06、UX-IA-07、UX-IA-08。原则 SUI-01…11。
- 读过：
  - primary：https://searchuserinterfaces.com/book/sui_ch1_design.html 及 ch3、ch4、ch7、ch8
- 局限：第 5、6 章未细读，第 9–12 章未读。

## 视觉、版式、数据呈现与动效

### [RUI] Refactoring UI
- 书目：Adam Wathan、Steve Schoger，*Refactoring UI*，自出版 PDF，2018。
- 入选：面向开发者的视觉战术书；DESIGN.md 已用 [RUI]。本准则只取层级、标签、边框和动作层级。
- 规则：UX-VS-01、UX-VS-02。原则 RUI-01…08。
- 读过：
  - primary·目录：https://www.refactoringui.com/
  - primary（作者改写的书摘）：https://refactoringui.com/previews/labels-are-a-last-resort ；https://refactoringui.com/previews/line-height-is-proportional ；https://refactoringui.com/previews/building-your-color-palette
  - secondary（作者文章）：https://medium.com/refactoring-ui/7-practical-tips-for-cheating-at-design-40c736799886
- 局限：全书付费，正文未读；RUI-02/03 的 Laravel.io 案例 URL 未录入。p.99 "Keep your line length in check" 与 owner 的宽正文决定冲突，不采纳。

### [BPT] Butterick's Practical Typography
- 书目：Matthew Butterick，*Butterick's Practical Typography*，practicaltypography.com，2013-07 首发在线；第 2 版 2019-03 前已发布（具体日期未核实）。
- 入选：免费、给出数值和理由的排版规则；Michi 主体是长时间阅读的正文。
- 规则：UX-VS-03。原则 BPT-01…10。
- 读过：
  - primary：https://practicaltypography.com/typography-in-ten-minutes.html ；line-length、line-spacing、bold-or-italic、headings、tables、alternate-figures、monospaced-fonts、maxims-of-page-layout 各页；https://practicaltypography.com/justified-text.html
- 局限：规则针对拉丁文本，中文正文的行距规范本轮未核实。BPT-02（每行 45–90 字符）与 owner 的宽正文决定冲突，不采纳。BPT-10 行距 120–145%，transcript 的 TK-13 值已高于此。justified-text 页说两端对齐是个人偏好，只因浏览器的两端对齐引擎粗糙，他在网页上左对齐。

### [TUF] Tufte
- 书目：Edward R. Tufte，*The Visual Display of Quantitative Information*，2nd ed.，Graphics Press，2001，197 pp；*Envisioning Information*，Graphics Press，1990，126 pp。
- 入选：data-ink、small multiples、分层与分离、宏观 / 微观阅读；分清承载信息的可视化和装饰。
- 规则：UX-PD-03、UX-VS-04、UX-VS-05、UX-VS-06。原则 TUF-01…07。
- 读过：
  - primary（作者网站）：https://www.edwardtufte.com/book/envisioning-information/ ；https://www.edwardtufte.com/notebook/sparkline-theory-and-practice-edward-tufte/
  - secondary：https://en.wikipedia.org/wiki/Small_multiple ；https://publish.uwo.ca/~pazner/180/lecture4.html ；https://ux.stackexchange.com/questions/20063/how-is-a-cluttered-layout-quantified
- 局限：两本书都没有合法免费全文，正文未读；具体图形欺骗手法未核实；TUF-01、06、07 用到的 VDQI 书页、sparklines-history 和 jtr13 摘要 URL 未录入。

### [UPD] Universal Principles of Design
- 书目：William Lidwell、Kritina Holden、Jill Butler，*Universal Principles of Design, Updated and Expanded Third Edition*，Rockport，2023-05-23，424 pp，ISBN 9780760375167；Pocket UPOD（2015）。
- 入选：跨学科设计原则百科；高亮、信噪比、渐进披露、图底、连接、共同命运可直接用于检查。
- 规则：UX-PD-01、UX-MO-01、UX-AT-04。原则 UPD-01…08。
- 读过：
  - primary·目录：https://www.quarto.com/books/9780760375167/universal-principles-of-design-updated-and-expanded-third-edition
  - primary（每条开头）：https://www.oreilly.com/library/view/universal-principles-of/9780760375174/xhtml/ch91.xhtml 及 ch170、ch147、ch67、ch189、ch31、ch194、ch92
- 局限：每条只读到定义与第一段；Highlighting 的指南要点来自 Pocket 版，其中"闪烁只用于警报"与 MO-13 的运行态 pulse 冲突（见冲突表）。

### [NDD] The Non-Designer's Design Book
- 书目：Robin Williams，*The Non-Designer's Design Book*，4th ed.，Peachpit，2014-11，ISBN 978-0-13-396615-2。
- 入选：对比、重复、对齐、接近四原则，最普及的视觉组织入门。
- 规则：UX-VS-02、UX-VS-07。原则 NDD-01…05。
- 读过：
  - primary：Pearson 样章（目录 + 第 4 章）https://ptgmedia.pearsoncmg.com/images/9780133966152/samplepages/9780133966152.pdf
  - primary（预览开头）：https://www.oreilly.com/library/view/the-non-designers-design/9780133966350/ch02.html 及 ch03、ch05、ch10
  - secondary：https://www.cs.ubc.ca/~tmm/courses/436V-20/slides/rulesofthumb2.pdf
- 局限：偏印刷品；页码只核到 p.15、p.69。

### [DIA] Designing Interface Animation
- 书目：Val Head，*Designing Interface Animation: Meaningful Motion for User Experience*，Rosenfeld Media，2016-07，240 pp，ISBN 978-1933820-32-3。
- 入选：从目的出发讲界面动效，以及动效的无障碍问题；补 DESIGN.md 没写的"为什么动"。
- 规则：UX-MO-01。原则 DIA-01…07。
- 读过：
  - primary（第 3 章样章）：https://www.uxmatters.com/mt/archives/2016/12/designing-interface-animation.php
  - secondary（作者文章）：https://alistapart.com/article/designing-safer-web-animation-for-motion-sensitivity/ ；https://alistapart.com/article/ui-animation-and-ux-a-not-so-secret-friendship/
- 局限：其他章未读。书中时长下限与 DESIGN.md 的时长冲突，以 DESIGN.md 为准。

### [DVI] Designing Visual Interfaces
- 书目：Kevin Mullet、Darrell Sano，*Designing Visual Interfaces: Communication Oriented Techniques*，SunSoft Press / Prentice Hall，1995（亦记为 1994），304 pp，ISBN 0-13-303389-9。
- 入选：专讲软件 GUI 视觉组织，MIT 6.831 / 6.813 的三本推荐书之一；适合高密度多 pane shell。
- 规则：UX-VS-01、UX-VS-07。原则 DVI-01…07。
- 读过：
  - primary·目录：https://guidebookgallery.org/books/designingvisualinterfaces/
  - secondary（逐字引用的读书笔记）：https://www.cs.cmu.edu/~jeffreyn/controller/mullet_notes.html
  - secondary（课程书单）：https://ocw.mit.edu/courses/6-831-user-interface-design-and-implementation-spring-2011/pages/syllabus/textbooks/
- 局限：archive.org 借阅本未借阅，正文未读。

### [VAD] Visualization Analysis and Design
- 书目：Tamara Munzner，*Visualization Analysis and Design*，A K Peters Visualization Series / CRC Press，2014，ISBN 978-1-4665-0891-0。
- 入选：树与网络、多视图联动、焦点 + 上下文；对应 Map、Dashboard、Pages 数据库。
- 规则：UX-PD-04、UX-PD-05、UX-VS-04、UX-VS-05、UX-VS-06。原则 VAD-01…08。
- 读过：
  - primary·目录：https://www.cs.ubc.ca/~tmm/vadbook/
  - secondary（作者讲义）：https://www.cs.ubc.ca/~tmm/talks/minicourse14/vad15d3unconf.pdf ；https://www.cs.ubc.ca/~tmm/courses/547-15/slides/embed-tj-4x4.pdf ；https://www.students.cs.ubc.ca/~cs-436v/21Jan/slides/rulesofthumb-async.pdf ；https://www.cs.ubc.ca/~tmm/courses/436V-20/slides/rulesofthumb2.pdf （VAD-03）
- 局限：书付费未读，内容依据作者讲义。

## AI / Agent 体验与平静技术

### [NOE] Designing Agentive Technology
- 书目：Christopher Noessel，*Designing Agentive Technology: AI That Works for People*，Rosenfeld Media（Brooklyn），2017-05，280 pp，平装 ISBN 978-1-933820-63-7，电子书 ISBN 978-1-933820-70-5；13 章，第 6–9 章依次为 Ramping Up with an Agent、Everything Running Smoothly、Handling Exceptions、Handoff and Takeback。O'Reilly 平台的预览来自 2026-09 Packt Publishing 再发行版（240 pp），章号与 2017 年目录一致。配读作者 Medium 文章 "Agentive Tech and Agentic AI: Cousins not adversaries"（2024-06-20）；Andy Polaine，Power of Ten 播客 "Chris Noessel – Designing Assistant Technology"（2026-11-11，谈作者的新书，不是本书）。
- 入选：按 agent 生命周期组织设计问题，对应后台 turn、扇出、Scheduled、check-in。
- 规则：UX-AG-05。原则 NOE-01…07；进入规则的只有 NOE-05（UX-AG-05 的"目标"行）。
- 读过：
  - primary（授权书摘，第 2 章节选）：https://alistapart.com/article/fait-accompli-agentive-tech-is-here/
  - primary（第 6、7、9 章预览开头，Packt 再发行版）：https://www.oreilly.com/library/view/designing-agentive-technology/9781808810114/xhtml/ch06.xhtml ；https://www.oreilly.com/library/view/designing-agentive-technology/9781808810114/xhtml/ch07.xhtml ；https://www.oreilly.com/library/view/designing-agentive-technology/9781808810114/xhtml/ch09.xhtml
  - primary·出版信息：https://rosenfeldmedia.com/books/designing-agentive-technology/
  - secondary（作者文章）：https://christophernoessel.medium.com/agentive-tech-and-agentic-ai-cousins-not-adversaries-2a2fa37c3134
  - secondary（作者播客，机器转写稿）：https://www.polaine.com/power-of-ten/chris-noessel-designing-assistant-technology/
- 局限：第 6、7、9 章只读到预览开头，第 8 章未读；NOE-02、NOE-03、NOE-04 只核实到小节标题，mechanism 是推断。NOE-05、NOE-06 出自 2024 年文章，NOE-03 的 agency 释义和 NOE-07 出自 2026 年播客，都不是本书。NOE-03 原话是人 occasionally 介入，不是随时。NOE-05 原文是改过某一步后从那一步重跑；"生成新 chat、不覆盖原分支"是 Michi 的 P1。NOE-05 的 "Expose the plan, in advance, during, and after execution" 也贴近 UX-AG-05 的标题主张，但它是书外文章，标题行不用 [NOE]。NOE-06 说的是迭代输出中"当前阶段的完成"，不支持已验证与未验证之分，UX-AG-08 不引它。"退役"是书中的一个用例，不是单独一章。

### [PAIR] People + AI Guidebook
- 书目：Google PAIR（People + AI Research），*People + AI Guidebook*，pair.withgoogle.com/guidebook，2019-05-08 首发；第二版 2021-05（PAIR 博客 2021-05-20 "Meet the redesigned People + AI Guidebook"）；第三版 2025-04；许可 CC BY-NC-SA 4.0。六章：User Needs + Defining Success、Data Collection + Evaluation、Mental Models、Explainability + Trust、Feedback + Control、Errors + Graceful Failure，另有 patterns 库。
- 入选：信任校准、反馈的时效与范围、失败时交还控制。
- 规则：UX-AG-10。原则 PAIR-01…07；进入规则的只有 PAIR-03。
- 读过：
  - primary：https://pair.withgoogle.com/chapter/explainability-trust/ ；https://pair.withgoogle.com/chapter/feedback-controls/ ；https://pair.withgoogle.com/chapter/errors-failing/
  - primary（第二版路径，引文与上面一致）：https://pair.withgoogle.com/guidebook-v2/chapter/explainability-trust/
  - primary（patterns 页，PAIR-04、PAIR-05、PAIR-06 用到）：https://pair.withgoogle.com/guidebook/patterns/how-do-i-calibrate-user-trust
  - primary：版次记录 https://github.com/PAIR-code/pair-code.github.io/blob/master/Blog/People%20+%20AI%20Guidebook%20-%202025%20Contributors.md
- 局限：六章只读了三章和 patterns 页。网页未标版次，但用到的引文在 /chapter/ 和 /guidebook-v2/chapter/ 两个版本里都有；第二版日期依据 PAIR 博客和 Google codelab，URL 未录入。UX-AG-10 的"来源 / 范围 / 删除"是对 Scope / Reach / Removal 的改写，不是照搬：PAIR 的 Reach 指只为这个用户个性化还是用了全体用户的汇总数据，Michi 的"范围"指适用的 workspace；删除按钮出自同章的 Provide editability；PAIR 写 Whenever possible，Michi 定得更严。PAIR-02：高风险场景要说为什么，所以"只显示 purpose"只用于低风险的常规工具行（见冲突表）。PAIR-04 和 HAX G16 要求反馈说明作用范围和生效时机，UX-AG-02 的 toast 还没有写进去（见不采纳）。PAIR-05 贴近 UX-AG-01，但它按 stakes 和 risk of error 分档，可逆性是 Michi 的替代指标；它的 patterns 反例与后台记忆整理不可见有张力（见冲突表）。

### [HAX] Guidelines for Human-AI Interaction
- 书目：Saleema Amershi、Dan Weld、Mihaela Vorvoreanu、Adam Fourney、Besmira Nushi、Penny Collisson、Jina Suh、Shamsi Iqbal、Paul N. Bennett、Kori Inkpen、Jaime Teevan、Ruth Kikin-Gil、Eric Horvitz，"Guidelines for Human-AI Interaction"，CHI 2019（Glasgow，2019-05-04–09），ACM，13 pp，DOI 10.1145/3290605.3300233（ACM ISBN 978-1-4503-5970-2）；Microsoft HAX Toolkit（Guidelines 页修改于 2023-10-17）。
- 入选：18 条可逐条检查的 AI 指南，经 49 名从业者对 20 款产品验证。
- 规则：UX-SE-04。原则 HAX-01…09（覆盖 G1–G4、G7–G18）；进入规则的只有 HAX-09 的 G17（UX-SE-04 的全局开关）。
- 读过：
  - primary：https://www.microsoft.com/en-us/research/uploads/prod/2019/01/Guidelines-for-Human-AI-Interaction-camera-ready.pdf
  - primary：https://www.microsoft.com/en-us/haxtoolkit/ai-guidelines/ ；https://www.microsoft.com/en-us/haxtoolkit/library/
- 局限：G5（Match relevant social norms）、G6（Mitigate social biases）没有提炼。论文只说 18 条里有 8 条与 Horvitz 1999 对应，没有列出是哪几条；G7、G8 对 Horvitz (6)(7)、G9 对 (9) 是本附录的对照。G17 支持 UX-SE-04 的全局开关，不支持"一屏看全、唯一入口"；G18 的正例用了弹窗（"New features that require my explicit attention are pop-ups"），"不用弹窗通知能力变化"是 Michi 的取舍。后台记忆整理不列开关与 G17 有张力（见冲突表）。G11 是 violations 最多的指南之一，与 G2、G17 同属违反多于应用的一类；它要求的是能拿到解释（access an explanation），按需展开即可。未进入规则标签的对应：G3 几乎就是 UX-AT-03 的前半句；G8 对应 UX-AG-04 的 Answered in chat；G12、G14 对应 UX-IA-06 的最近使用和选单打开期间冻结顺序。

### [HOR] Principles of Mixed-Initiative User Interfaces
- 书目：Eric Horvitz，"Principles of Mixed-Initiative User Interfaces"，CHI '99（Pittsburgh，1999-05-15–20），ACM Press，pp.159–166，DOI 10.1145/302979.303030。
- 入选：何时不做、何时问、何时做的期望效用框架；注意力与时机。Amershi 2019 的 18 条里有 8 条与它对应。
- 规则：UX-AG-01、UX-AT-03。原则 HOR-01…07；进入规则的是 HOR-02、HOR-04。
- 读过：primary（作者 PDF，分页与 ACM 版一致）：https://erichorvitz.com/chi99horvitz.pdf
- 局限：书目经 Crossref、ACM DL 核对。LLM 给不出校准过的概率，UX-AG-01 用可逆性和影响近似错误行动的代价，按动作类型固定阈值（原文允许设计者直接设定阈值，p.165）；对意图的把握和随情境变化的阈值没有吸收，"直接做、不显示"一档在原文里没有依据，靠 owner m:iv2。UX-AT-03 里 [HOR] 只支持前半句，"后台的事不动前台"按 TR-23 和 CALM-02。时机模型是按个人学出的停留时间，数据只来自少数用户；Michi 用发送后、turn 结束、空闲这类边界近似。HOR-07 的"影子模式"是研究员起的名字，原文只描述手动模式下可以显示它本会做什么。Amershi 2019 把原则 (4) 排除在 18 条之外，理由是它属于建模层。未进入规则标签的对应：HOR-03（拿不准时才问，并考虑打扰的代价）与 UX-AG-04 一致；HOR-05（被拒后道歉退场）对应 UX-AG-04 的 Answered in chat。

### [LS] Trust in Automation
- 书目：John D. Lee、Katrina A. See，"Trust in Automation: Designing for Appropriate Reliance"，Human Factors 46(1):50–80，2004，DOI 10.1518/hfes.46.1.50_30392，PMID 15151155。
- 入选：信任校准领域被引最多的综述；校准、分辨率、特异性，以及表面特征抬高信任。
- 规则：UX-AG-08。原则 LS-01…07；进入规则的是 LS-01、LS-03、LS-06。
- 读过：primary（作者的 in-press 稿，38 页，Ohio State CSEL 网站托管）：https://csel.eng.ohio-state.edu/productions/intel/research/trust/Lee%20&%20See%20Trust%20Review.pdf
- 局限：页码以预印本为准，与期刊版不同；卷期页和 DOI 经 Crossref 核实（Crossref 另登记了旧式 10.1518/hfes.46.1.50.30392）。UX-AG-08 的"信号只从工具调用派生、不采信 agent 的自然语言声明"是 Michi 的判断，LS 没有讨论自动化的自我报告；"流畅的语气"是对 LLM 的引申，LS 讨论的是网页视觉、写实图像和合成语音。LS 也主张反过来用表面特征校准信任（降低图像质量、用亮度编码来源可靠性，p.26），支持用视觉结构区分已验证和未验证。LS 不反对拟人，它要求评估拟人是否造成不当信任（见冲突表）。LS-02、LS-04 中"单一基础的信任脆弱""意图与行为不一致对信任格外负面"出自人际信任文献，是作者向自动化的外推。

### [CALM] Calm Technology
- 书目：Amber Case，*Calm Technology: Principles and Patterns for Non-Intrusive Design*，O'Reilly，第 1 版：电子版 2015-12（ISBN 978-1-4919-2587-4，150 pp），平装 2016-02-02（ISBN 978-1-4919-2588-1）；第 2 章由 O'Reilly 于 2016-03-21 在 oreilly.com 刊出。Mark Weiser、John Seely Brown，"Designing Calm Technology"，Xerox PARC，1995-12-21，刊于 PowerGrid Journal v1.01（1996-07）；修订版 "The Coming Age of Calm Technology" 收入 Peter J. Denning、Robert M. Metcalfe 编 *Beyond Calculation: The Next Fifty Years of Computing*，Copernicus / Springer，1997，pp.75–85，DOI 10.1007/978-1-4612-0685-9_6。
- 入选：注意力在外围与中心之间移动；提醒强度与紧急程度匹配。
- 规则：UX-ST-01、UX-RV-04、UX-AT-01、UX-AT-03、UX-AT-04。原则 CALM-01…07；进入规则的是 CALM-01、CALM-02（UX-AT-03 的"后台的事不动前台"）、CALM-04、CALM-05。
- 读过：
  - primary（第 2 章全文，含原则 VIII 和 Conclusions）：https://www.oreilly.com/content/principles-calm-technology-we-are-not-bad-at-technology-technology-is-bad-at-us/
  - primary：https://calmtech.com/
  - primary（Weiser & Brown 1995 全文）：https://calmtech.com/papers/designing-calm-technology.html
- 局限：书的其他章未读；PowerGrid 刊载信息依据修订版的作者脚注，只在转载页和搜索摘要里看到。四级打扰是 Michi 的构造：calmtech.com 的 Calm Communication 列了 8 种模式，没有说是强度分级，只有 Status Shout 明确比 Status Tone 更响、更急；弹窗只用于删除重要内容、紧急情况或用户明确订阅的内容，所以 UX-AT-01 ③ 的长任务完成要以订阅为前提（见冲突表）。Case 也说两路提醒有时有用，UX-AT-04 只要求一处主信号、其余留外围痕迹。UX-ST-01 的"正常零 UI"只有一半依据：原则 III 说指示灯只在相关时亮，原则 II 又主张明确告知一切正常（见冲突表）。UX-RV-04 里 [CALM] 只支持"缓存内容继续显示"（降级到可用状态，原则 VI），"未加载不是空工作区"按 [MESS]。Slack 黄色输入框的例子属于原则 III，不是原则 VI。原则 IV 的 "Machines shouldn't act like humans" 带限定语 at least, not in the current design environment，同一原则还正面讨论了 affective technology（见冲突表）。CALM-03 主张记录和学习时要有可见指示，与后台记忆整理不可见冲突（见冲突表）。

### [IRO] Ironies of Automation / Ironies of Generative AI
- 书目：Lisanne Bainbridge，"Ironies of Automation"，Automatica 19(6):775–779，1983-11，DOI 10.1016/0005-1098(83)90046-8；Auste Simkute、Lev Tankelevitch（两人同等贡献）、Viktor Kewenig、Ava Elizabeth Scott、Abigail Sellen、Sean Rintel，"Ironies of Generative AI: Understanding and Mitigating Productivity Loss in Human-AI Interaction"，International Journal of Human–Computer Interaction，2024-10-15 在线发表，DOI 10.1080/10447318.2024.2405782，刊期 41(5):2898–2919，2025（预印本 arXiv 2402.11364 v1，2024-02-17）。
- 入选：自动化把人变成审核者，留下最难的部分；生成式 AI 的四类生产率损失。
- 规则：UX-AG-06。原则 IRO-01…08；进入规则的只有 IRO-03（UX-AG-06 的"计数"行）。
- 读过：
  - primary（公开托管副本，原刊 pp.775–779）：https://ckrybus.com/static/papers/Bainbridge_1983_Automatica.pdf
  - primary：https://arxiv.org/pdf/2402.11364v1 ；期刊版 https://doi.org/10.1080/10447318.2024.2405782
- 局限：章节号以 arXiv v1 为准，期刊版整体多 1（v1 的 §2.x 对应期刊 §3.x，§3.x 对应 §4.x），v1 的 §3.1 在期刊版改名为 Continuous feedback and explainability；用到的引文在期刊版都在。刊期页码来自 Microsoft Research 出版物页，Crossref 没有卷期。Bainbridge 的语境是工业过程控制，用到 agent 重试是类比；UX-AG-06 的计数文案、阈值和进入回执是 Michi 的设计。IRO-07 的负荷证据是 Simkute 转述 Barke 等和 Weisz 等的研究，条件是用户卡在难任务上或在探索，不能泛化成并排多方案都加重负荷（见冲突表）。IRO-08 也说关于后台任务的打断有价值；UX-AT-03 把后台 toast 推迟到发送后更严，依据是子任务边界。IRO-05 的"离开后摘要"与 owner 决定冲突，不采纳；Simkute 的 place-keeper 是打断时锁住用户自己的任务状态，不是离开后的摘要，目前没有规则覆盖。IRO-06 中"负荷轻时让计算机做、重时插手推翻"是 Bainbridge 引的 Sinaiko 1972。

### [HCAI] Human-Centered AI
- 书目：Ben Shneiderman，*Human-Centered AI*，Oxford University Press，2022（HCIL 书页写 2022-01，HCAI 总览页写 2022-02），ISBN 978-0-19-284529-0；5 部分 28 章，第 8 章 Two-dimensional HCAI framework，第 9 章 Design guidelines and examples，第 14 章 Teammates and tele-bots。相关材料：arXiv 2002.04087 v1（2020-02-10，HCIL Technical Report 2020-01）和 v2（2020-02-23，标注 Extract from forthcoming book by the same title）；Shneiderman，"Human-Centered AI"，Issues in Science and Technology 37(2):56–61，Winter 2021。
- 入选：人的控制与机器自动化是两个独立的轴；审计记录；超级工具而非队友。
- 规则：无（未进入规则）。原则 HCAI-01…06。二维框架由 DTUI 组的 SH-10 核查，规则里写作 [DTUI·SH-10]。
- 读过：
  - secondary（作者预印本；v2 标注为本书节选，即 [DTUI] 下的 arXiv 2002.04087）：https://arxiv.org/pdf/2002.04087v1 ；https://arxiv.org/pdf/2002.04087v2
  - primary（出版社授权第 14 章节选）：https://www.engadget.com/hitting-the-books-human-centered-ai-ben-shneiderman-oxford-university-press-043004090.html
  - primary·目录：https://hcil.umd.edu/human-centered-ai-book/
  - secondary（作者文章）：https://issues.org/human-centered-ai/
- 局限：OUP 页面拒绝访问；书的正文只读到第 14 章节选，第 8、9 章是否沿用预印本的措辞未核实。HCAI-01、02、03、06 出自预印本和杂志文章，是书外材料。后台记忆整理那一档的依据是 owner m:iv2，不是 SH-10：高自动、低控制的象限针对需要快速动作或较可预测的任务，并要求充分测试和使用中的监测（见冲突表）。HCAI-03 的审计记录（flight data recorder）与 P7 的例外冲突（见冲突表）。HCAI-05 的空间稳定只是 Bloomberg 终端的描述性例子，不是准则。HCAI-04 的 "computers are not people" 可作 chrome 不用第一人称的旁证（见冲突表）。

### [HIG] Apple Human Interface Guidelines: Generative AI（补充参考）
- 书目：Apple，*Human Interface Guidelines*：Generative AI 页（2025-06-09 新建；2026-06-08 更新，新增让人修改结果、生成中给反馈的指南）；Machine learning 页（2023-05-02 合并为一页，2023-10-24 更新，2026-06-08 小幅修订）。在线持续更新，读取于 2026-11-23。
- 入选：平台厂商的现行规范，用于交叉印证；不在书单内。
- 规则：无（未进入规则）。原则 HIG-01…05。
- 读过：primary：https://developer.apple.com/design/human-interface-guidelines/generative-ai ；https://developer.apple.com/design/human-interface-guidelines/machine-learning （两页全文，经文档数据接口读取）
- 局限：规范随时更新，以读取日期为准；HIG-01、HIG-03 是 2026-06-08 新增的指南。HIG-04 的引文只在 Best practices › Keep people in control，不在 Transparency。HIG-02 讲 app 该不该自动执行，不回答用户自选 YOLO 后是否保底（§4）。Machine learning › Multiple options 写了选项多会增加认知负荷、要突出差异、最可能的排第一，所以和 IRO 不冲突（见冲突表）。未进入规则标签的对应：HIG-03 的"纠正后给出生效信号"与 UX-AG-10 吻合；HIG-01 的具体进度文案与 UX-ST-02 一致。

## 内容、微文案、无障碍与包容

### [SWUX] Strategic Writing for UX
- 书目：Torrey Podmajersky，*Strategic Writing for UX*，2nd ed.，O'Reilly，2025-07（O'Reilly 条目 ISBN 9781098174323；平装 978-1098174330，2025-09-02）。第 1 版 2019-06，印刷 ISBN 978-1492049395。
- 入选：作者自述为主流出版社的第一本 UX writing 书；第 2 版新增 LLM 内容设计，对应 Michi 的人写文案与 agent 生成文案两类。
- 规则：§2.1、§2.4、CT voice chart、UX-CT-01、UX-CT-02、UX-CT-04、UX-CT-05、UX-CT-07、UX-SE-02。原则 POD-01…08。
- 读过：
  - primary·目录：https://www.oreilly.com/library/view/strategic-writing-for/9781098174323/
  - primary（预览开头）：https://www.oreilly.com/library/view/strategic-writing-for/9781098174323/sw4ux2e_ch06.xhtml 及 ch02–ch05、ch07、索引
  - secondary（作者访谈）：https://knowledgegraphinsights.com/torrey/
- 局限：第 4 章各模式细节未读；作者说明这些模式只在英语中研究过。POD-07：自造词有 prelecting 成本。

### [WID] Writing Is Designing
- 书目：Michael J. Metts、Andy Welfle，*Writing Is Designing: Words and the User Experience*，Rosenfeld Media，2020-01，200 pp，ISBN 978-1-933820-66-8。
- 入选：写作与设计同步迭代；错误与压力情境、无障碍写作、voice 与 tone。
- 规则：UX-CT-03、UX-CT-06、UX-A11Y-06、UX-PH-03。原则 WID-01…08。
- 读过：
  - primary（第 5 章授权节选）：https://alistapart.com/article/standards-for-writing-accessibly/
  - primary（第 3 章样章）：https://www.uxmatters.com/mt/archives/2019/12/sample-chapter-writing-is-designing.php
  - primary（第 4 章预览开头）：https://www.oreilly.com/library/view/writing-is-designing/9781808822919/xhtml/ch04.xhtml
  - secondary（作者访谈）：https://adobe.design/ideas/writing-is-designing
- 局限：第 4 章写错误消息的方法和第 6–8 章正文未读；WID-07 只核到第 7 章的小节名，UX-CT-06 的"四档"是 Michi 的划分。WID-03 原话是 "a simple Yes and No instead of the jargony and mismatched Enable and Cancel"，目的是让按钮回答标题里的问题。

### [YIF] Microcopy: The Complete Guide
- 书目：Kinneret Yifrah，*Microcopy: The Complete Guide*，2nd ed.，Nemala，2019，272 pp，ISBN 9789655727944（英译 Jacqui Licht）。
- 入选：按界面元素组织的微文案手册，含无障碍。
- 规则：UX-A11Y-02。原则 YIF-01…08。
- 读过：
  - primary·目录：https://www.microcopybook.com/
  - secondary（作者文章）：https://blog.prototypr.io/7-guidelines-for-writing-accessible-microcopy-8d52575f5d8e ；https://www.thecontentwrangler.com/p/the-beginner-s-guide-to-microcopy
- 局限：书正文未读（网上全文均为盗版，未使用），证据均来自作者文章。

### [HALL] Conversational Design
- 书目：Erika Hall，*Conversational Design*，A Book Apart（No. 25），2018-03-06，PDF ISBN 978-1-937557-54-6；A Book Apart 停止出版并把版权交还作者后，作者通过 Mule Books 免费提供第 1 版 PDF。
- 入选：把 Grice 的合作原则改写成界面原则；Michi 主界面是对话流。
- 规则：UX-AG-03、UX-AG-04、UX-AG-08、UX-CT-02、UX-CT-06、UX-AT-02。原则 HALL-01…10。
- 读过：
  - primary：https://www.mulebooks.com/conversational-design （页面提供的免费 PDF 全文）
- 局限：第 2 版标注 2027 年，尚未出版。HALL-06 原文 "Always ask 'Are you sure?' before dangerous or consequential actions"；可撤销的操作不算重大，与 owner 的不确认决定不冲突。

### [WCAG] Web Content Accessibility Guidelines 2.2
- 书目：W3C，*Web Content Accessibility Guidelines (WCAG) 2.2*，Recommendation 2023-10-05，现行版本 2024-12-12；ISO/IEC 40500:2025 与 2023 年版相同。
- 入选：无障碍的规范性标准；DESIGN.md 已用 [WCAG]。
- 规则：UX-IN-04、UX-CT-07、UX-VS-03、UX-AT-06、UX-A11Y-01、UX-A11Y-02、UX-A11Y-03、UX-A11Y-04、UX-A11Y-05、UX-A11Y-06、UX-PH-04。原则 W-01…06、W-10、W-11；主文档引用的准则：1.4.1 Use of Color（A）、1.4.8 Visual Presentation（AAA）、2.2.1 Timing Adjustable（A，§4）、2.2.2 Pause, Stop, Hide（A）、2.4.11 Focus Not Obscured (Minimum)（AA）、2.5.3 Label in Name（A）、2.5.7 Dragging Movements（AA）、3.1.2 Language of Parts（AA）、3.3.2 Labels or Instructions（A）、3.3.7 Redundant Entry（A）、4.1.3 Status Messages（AA）。
- 读过：
  - primary：https://www.w3.org/TR/WCAG22/
  - primary：https://www.w3.org/WAI/standards-guidelines/wcag/
- 局限：上面的准则编号和级别由本轮对照 2024-12-12 版补核。3.3.2 只要求提供标签或说明，不要求"可被程序判定"（那是 1.3.1、4.1.2）。减弱动效对应 2.3.3（AAA），由 DESIGN.md MO-14 引用，主文档只指向 MO-14。

### [APG] WAI-ARIA Authoring Practices Guide
- 书目：W3C ARIA Authoring Practices Task Force，*ARIA Authoring Practices Guide*，在线持续更新。
- 入选：WCAG 的官方实现模式：命名、分隔条、折叠、对话框。
- 规则：UX-CT-05、UX-A11Y-01、UX-A11Y-02。原则 W-07…09。
- 读过：
  - primary：https://www.w3.org/WAI/ARIA/apg/practices/names-and-descriptions/ ；https://www.w3.org/WAI/ARIA/apg/patterns/windowsplitter/ ；https://www.w3.org/WAI/ARIA/apg/patterns/disclosure/ ；https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/
- 局限：Window Splitter 的可运行示例仍在开发中。

### [PICK] Inclusive Design Patterns / Inclusive Components
- 书目：Heydon Pickering，*Inclusive Design Patterns*，Smashing Magazine，2016（电子书 2016-09，312 pp，ISBN 978-3-945749-43-2）；*Inclusive Components*，Smashing，2019-12（精装 332 pp，ISBN 978-3-945749-82-1）。另：Swan、Pouncey、Pickering、Watson，*Inclusive Design Principles*。
- 入选：把无障碍落到具体组件（通知、切换、提示、折叠、卡片、待办），与 Michi 的组件化前端对应。
- 规则：UX-ST-07、UX-PD-02、UX-AT-06、UX-A11Y-03、UX-A11Y-04、UX-A11Y-05。原则 PICK-01…09。
- 读过：
  - primary（书的底稿）：https://inclusive-components.design/notifications/ ；toggle-button、tooltips-toggletips、collapsible-sections、cards、a-todo-list
  - primary·目录：https://www.smashingmagazine.com/ebooks/inclusive-design-patterns-ebook/
  - primary：https://inclusivedesignprinciples.info/
- 局限：书版本身未读；*Inclusive Design Patterns* 只读到出版社的章节简介（PICK-10 因此降为 third-party，未进入规则；"不两端对齐"改引 WCAG 1.4.8 和 Butterick）。通知一章示例的 Undo 默认停留 10 秒，并说 "Be very wary of Desktop notifications"（见冲突表）。

### [HOL] Mismatch
- 书目：Kat Holmes，*Mismatch: How Inclusion Shapes Design*，MIT Press，2018（精装 2018-10-16，ISBN 9780262038881；平装 2020-09-01，ISBN 9780262539487）；配读 Microsoft Inclusive Design 工具包。
- 入选：把排斥追溯到人与设计之间的不匹配；persona spectrum。
- 规则：UX-A11Y-07、UX-PH-01。原则 HOL-01、HOL-02、HOL-04。
- 读过：
  - primary·简介：https://mitpress.mit.edu/9780262539487/mismatch/
  - primary（工具包）：https://inclusive.microsoft.design/articles/inclusive-101-guidebook
  - secondary（作者文章）：https://www.linkedin.com/pulse/5-ways-inclusion-fuels-innovation-kat-holmes
- 局限：书正文未读。

## 被核查剔除的原则与改正要点

无剔除。六组核查（cognition、ixd、patterns、visual、ai、content）的 dropped 均为 0。ai 组的二次核查分三组：agentive（NOE、PAIR、HAX）23 条，kept 16、corrected 7；initiative（HOR、LS、CALM）21 条，kept 15、corrected 6；ironies（IRO、HCAI、HIG）19 条，kept 14、corrected 5；dropped 均为 0。

AI 组 corrected 的要点：
- NOE-03：作者原话是人偶尔（occasionally）介入暂停、修改、纠正，不是随时；agency 的释义出自 2026 年播客，是书外材料。
- NOE-06：说的是迭代输出中"当前阶段的完成"；agent 自认完成与已验证之分是研究员的引申。
- PAIR-02："高风险场景不能只说做了什么而不说为什么"出自 ① Account for situational stakes；"完整解释超出注意力预算"是研究员的说法。
- PAIR-05：反例出自 patterns 页，不是章节。
- HAX-02：G3 的 does not apply 讨论来自数名评估者（Several participants），不是很多。
- HAX-03："G7–G9 对应 Horvitz 原则 (6)(7)"不是论文的说法；G9 更接近 Horvitz (9)。
- HAX-09：G18 的正例就用了弹窗，"不用弹窗通知能力变化"不能挂在 HAX 名下；G17 不含"一屏看全"。
- HOR-07："影子模式"是研究员起的名字；原文只描述手动模式下可以显示它本会做什么，没有主张新自动化先这样跑。
- LS-04：意图与行为不一致对信任"格外负面"，不是"最严重"；这一点和"基于动机的信任更不脆弱"都出自人际信任文献。
- LS-06：原文没有"流畅"；LLM 的流畅文字是这类表面线索，是研究员的推论。
- CALM-04：calmtech.com 没有从轻到重的提醒分级，四级梯子是 Michi 的构造；"每封邮件都响"出自第 2 章原则 V。
- CALM-05：Slack 黄色输入框的例子属于原则 III，不是原则 VI。
- CALM-07：原句带限定语 at least, not in the current design environment，同一原则还正面讨论了 affective technology，不能读成无条件的反拟人。
- IRO-05：操作员"可能"提前进控制室，不是"常常"；place-keeper 是打断时锁住用户自己的任务状态，不是离开后的摘要。
- IRO-06："负荷轻时让计算机做、重时插手推翻"是 Bainbridge 引的 Sinaiko 1972，不是 Enstrom 与 Rouse。
- IRO-07：两条负荷证据是 Simkute 转述的 Barke 等和 Weisz 等的研究，条件是用户卡在难任务上或在探索。
- HIG-03：指南标题补全为 "Make it easy for people to refine or revert generated results, and acknowledge when their corrections take effect."
- HIG-04：引文 "Clearly identify when and where you use AI." 在 Best practices › Keep people in control，不在 Transparency。

## 书本建议与 Michi 选择的冲突（已定）

待 owner 定的冲突在主文档 §4。

| 冲突 | Michi 选择 | 理由 |
|---|---|---|
| 每行 45–90 字符（BPT-02）、Keep your line length in check（RUI p.99）、WCAG 1.4.8 vs owner 正文不限宽 | 不限宽（UX-VS-03） | owner 决定（m:dwv1）；1.4.8 是 AAA，不属于 AA 一致性要求；Michi 目前不提供宽度机制，Electron 也没有用户代理可以补上 |
| 别让我思考（KRUG）vs 专家键盘效率（CMN、NIE） | 高频路径按 KLM，低频功能按不言自明；加速器在菜单和 HoverTip 可见 | KLM 只适用于例行专家任务（CMN-05）；KRUG-02 的脚注也承认反复走的路径上点击次数更重要，两者冲突不大 |
| AI 可解释性（HAX、PAIR、LS）vs 少字、工具行只显示 purpose（owner m:76v1） | 解释按需；工具行守 owner 规则；失败和异常时露出真实内容 | G11 要求的是能拿到解释（access an explanation），允许按需展开；LS 说信息量要与可用的决策时间匹配；PAIR 只解释影响信任和决策的部分，但高风险场景要说为什么，所以 purpose 只宜用于低风险的常规行：失败行自动展开（UX-AG-06），权限卡显示命令和路径的推荐也与此一致（UX-AG-02，待 owner）。G11 是被违反最多的指南之一（与 G2、G17 同属违反多于应用的一类）；purpose 是 agent 自述，可能与命令不符 |
| Hall：危险或重大的操作先确认（HALL-06）vs owner：可撤销的不确认（ST-Q8） | 不冲突：可撤销的不算重大；不可逆的照 Hall 确认（ST-35） | — |
| WID：按钮回答标题的问题，Yes/No 代替 Enable/Cancel（WID-03）vs ST-35：按钮写动作名 | 按 ST-35 | 动作名按钮（如 Limit sharing）同样能回答标题的问题，两者未必冲突 |
| 高控制 + 高自动化，并分清必须由人决定的情境（[DTUI·SH-10]，HCAI 2020 论文）vs 持续同意、逐刻协商（UI for AI Team 2026，书外） | 分档（UX-AG-01）；后台记忆整理不需要 Approve（owner m:iv2） | 后台记忆整理那一档依据 owner 决定，不是由 SH-10 推出：SH-10 的高自动、低控制象限针对需要快速动作或较可预测的任务，并要求充分测试和使用中的监测（HCAI-01）。结果作为普通条目在 Memory 里可查可删，让用户模型可见（SH-06） |
| 后台的 AI 行为要能全局关掉（HAX G17）、留审计记录（HCAI-03）、自动化时给撤销或事先选择（PAIR-05 的 patterns 反例）、记录和学习时有可见指示（CALM-03）vs 后台记忆整理自动且不可见（owner m:iv2） | 按 owner：Settings › Michi 不列它，不进活动记录，没有回执和标记（P7、UX-AG-01、UX-AG-09、UX-SE-04） | owner 决定优先于书本；结果作为普通条目在 Settings › Memory 可查可删 |
| H1 状态可见（NIE）、明确告诉人一切正常（CALM 原则 II）vs 同步状态隐藏（owner m:e1v1） | 正常零 UI，失败可见（UX-ST-01） | Michi 的解读：H1 的 tip 要求有后果的动作必须告知；正常同步对用户没有后果，失败时才有。这是对 H1 的引申。Case 也说指示灯只在相关时亮（原则 III），平静来自需要时一定会被提醒；所以正常零 UI 的前提是失败信号可靠（UX-ST-01 的检查项） |
| 隐藏手势丧失可发现性（DOET；KRUG 只核到索引主题）vs 手机 Today 方案（owner c:2g3） | 保留 owner 方案；sheet 和长按菜单给同名同序的按钮；不加说明文字 | owner 决定；用可见等价路径补可发现性 |
| 最近使用排序（owner m:gcv1）vs 空间稳定（RAS、CG） | 选单按最近使用（UX-IA-06）；侧栏手动顺序；固定命令不按频率排 | owner 决定，优先于 Raskin（RA-05 反对任何自动重排）；缓解：选单打开期间冻结（与 HAX G14 一致）、当前项置顶、支持输入过滤。CG-06 只支持在搜索结果的同一匹配类内重排 |
| 随时间自适应（SAF-07、CG）vs 反对自动改界面（RAS、DTUI SH-06） | 只减少辅助文字，不改控件的位置、名称、行为 | 专家依赖空间记忆 |
| 关键功能多入口（AF、DTUI、CG）vs 一个命令一种手势（RAS） | 不同输入方式之间可冗余，但同名、同图标、同键 | Michi 的折中，书中没有直接依据；About Face 第 16 章允许同一输入方式内并存两种习惯用法 |
| 给多个结果增加掌控感（HIG）vs 用户卡在难任务上时，并排多方案加重负荷（IRO，Simkute 转述 Barke 等、Weisz 等） | 不冲突：先看结论和分歧，再看全文（UX-VS-05） | HIG 的 Machine learning › Multiple options 自己也写了选项多会增加认知负荷、要突出差异、最可能的排第一；Simkute §3.3 的分层可见也支持先看结论。这一做法仍待实际使用验证 |
| 社交得体的 agent（HOR 原则 10）vs 慎用拟人（DTUI；LS 要求评估拟人是否造成不当信任；CALM：在当前设计环境下机器不该像人） | 名字只用来署名；chrome 不用第一人称；不加情绪表达 | 拟人会引出错误期望，造成不当信任（LS pp.26–27）；HCAI-04：computers are not people。Horvitz 的得体指默认行为和礼貌（如道歉后退场），不等于拟人，两边冲突不大 |
| 少字 vs "宁可牺牲简短换清楚"（WID、YIF） | 删的是说明；决策信息在决策点之前可得（可见或 `aria-describedby`） | Michi 只有一位专家用户；只回答真实存在的摩擦点 |
| KLM 偏好单键（CMN）vs slip 与模式错误（DOET）；破坏性命令不配快捷键（AF-08） | 不可逆命令不配任何快捷键；可撤销的可以配带修饰键的 chord；follow-up 行的无修饰 B 只作用于聚焦行（UX-IN-06、UX-RV-06） | 采纳 AF-08 的不可逆部分；可撤销的误触由 Undo 兜住 |
| 拉伸覆盖层的整行按钮（ST-20）vs 文字可选（PICK-07） | 保持 ST-20；需要复制的文字局部抬层 | DESIGN.md 优先于书 |
| 详细说明放在选择之后（HALL-09）vs 决策信息在决策点之前（WID-05、YIF-04） | 按 WID / YIF（UX-A11Y-06） | 读屏按 DOM 顺序读，到按钮前要听完约束 |
| Be very wary of Desktop notifications（PICK）；弹窗只用于删除重要内容、紧急情况或用户明确订阅的内容（CALM-04）vs UX-AT-01 的 ③ 桌面通知 | 只用于不在场时可行动的事，受 Notifications 档位控制 | 方向与 Pickering 一致，只是不完全不用。按 Case，长任务完成要以订阅为前提；All 档可以算订阅，但它是默认档（`shared/src/prefs.ts`），这一点比 Case 宽 |
| 高密度、to clarify, add detail（TUF）vs 留白（RUI、DVI） | 高频界面按专家密度，低频功能按清晰度（UX-PD-03） | 两种使用状态各取一边 |
| 闪烁只用于警报（UPD Pocket 版）vs MO-13 允许运行态 pulse | 按 MO-13（owner MO-Q4）；后台行不 pulse（UX-AT-04） | DESIGN.md 优先；pulse 只动 opacity |
| transient 回到上次位置（AF-07）、触发器每次做同一件事（SA-02）vs 有新条目时点 Michi 图标进 Today（owner m:gyv1） | 按 owner（UX-PH-01） | 图标上的数量让结果可预测；待观察是否误点 |

## 核查后改写或本准则不采纳的书本建议

- 人为进度、刻意延迟提升价值、"进度条无论准确与否都有用"、design to delight（Laws of UX 网站）：与 Seow 的"剩余量不增加"和专家对诚实反馈的需要冲突，不采纳（UX-ST-03）。
- 改版时让用户暂时用旧版（Jakob 定律）：Michi 的用户就是做改版决定的 owner，不采纳。
- captive 等待提供 Retry（Seow）：部分采纳。用户在明确失败后点的 Retry 保留；结果不明时 Retry 先查原 turn，不自动重发（AGENTS.md，UX-AG-07）。
- 研究员把 SEOW-05 的"队列信息"引申为 queued 状态：只用于前一 turn 仍在可见流式时，不用于收尾窗口（UX-IN-01）。
- 把 owner 的"只显示 purpose"套到权限卡：建议不套用，待 owner 确认（主文档 §4）。
- 为运行、等待、完成另造新 glyph（研究员对 DOET-02、LAWS-08 的初稿）：与 ST-19 冲突，沿用 ST-19。
- 后台记忆整理的新记忆 fresh 入场（DOET-03 初稿）：与 MO-01 冲突；owner 决定整理不显示（m:iv2），也不加静态标记。
- 用工作记忆容量给 Digest 条数设上限（CMN-07 初稿）：Laws of UX 明确警告这种误用，已删除。
- 宽栏行高加到 2（RUI-06）：与 Butterick 的范围冲突，不采纳。
- 确认框用大红实心按钮（RUI-07）：深色配色按 TK-Q5 用浅红底红字，Bone 和 Slate 保留实心（ST-35）。
- 选中项加粗（RUI-02 的 Laravel.io 案例）：违反 ST-23。
- 流内卡片用阴影或 `--term-float-bg` 作区分（RUI-04、UPD-04 初稿）：违反 TK-24。
- 界面动画 200ms 下限（DIA-04）：以 DESIGN.md 的时长为准。删除与恢复的方位动画、已有行更新时淡入（DIA-05、DIA-06 初稿）：违反 TR-28、TR-41。
- 拖拽时吸附到预设宽度（DVI-06 初稿）：违反 TR-21 的 1:1 跟手，预设宽度走点击步进。
- 危险操作前总要问"确定吗"（HALL-06）：与 owner 一致，不冲突；可撤销的不算重大（见冲突表）。
- 统一用 Move to Trash（WID-01）：ST-35 规定标签为 "Delete thread"；是否改名待 owner。
- 200ms 冗余点击法保留选字（PICK-07）：与 ST-20 的拉伸覆盖层不能叠加，保持 ST-20。
- 把当前线程消息列表做成 live region（PICK-01）：Michi 逐 token 流式，照搬会逐段播报；改为回复完成时播报一次（UX-A11Y-04）。
- "离开后发生了什么"摘要（IRO-05）：owner 2026-11-17 去掉 brief 和 "Since you left"，改用未读位置（UX-ST-06）。
- "不要在 Home 加问候语"（IFT-01 初稿）：owner 要求实时问候（m:6pv1）；改为问候是 Michi 最近的 headline 或时段问候，计数放在 Michi's work 条（UX-AT-05）。
- Today 默认展开等待项（IFT-05 初稿）：owner 定分组默认收起，改为折叠行带计数（UX-PD-05）。
- @ 候选每项一行预览（ID-04 初稿）：与少字冲突，只在高亮时显示（UX-IN-03）。
- 持续同意、逐刻协商自主度（UI for AI Team 2026）、界面自适应（SAF-07）：与预设权限模式、后台记忆整理自动进行和 Raskin 冲突（见冲突表）。
- "人先来"的认知强制函数（NOE-07）：会拖慢专家；书外材料；未进入规则。
- 每个持久 agent 一键暂停（NOE-03 初稿）：owner 定 check-in 和 Pages upkeep 由 Michi 总开关停，不做临时暂停（UX-AG-09）。
- 新自动化先跑影子模式（HOR-07 初稿）：原文没有这个主张，未进入规则。
- 学习记忆时显示指示（CALM-03 初稿）、后台记忆整理进活动记录（HCAI-03 初稿）：与 owner m:iv2 冲突，不采纳（见冲突表）。
- 用弹窗提示需要注意的新能力（HAX G18 的正例）：按 UX-LR-01 在已有入口里露出，不用弹窗（UX-SE-04）。
- 反馈写明作用范围和生效时机（PAIR-04、HAX G16）：UX-AG-02 的 toast 只写"结果和 Undo"，范围还没写进去；改 UX-AG-02 时把作用范围算进结果。
- 生成文案抽检放进 nightly（POD-05）：`scripts/nightly-validate.mjs` 只能以 `--dry-run` 运行，未纳入。
- 3–5 位评估者独立评估、用多模型代替评估者（NIE-10 引申）：只能补充真人评估，未进入规则。

## 推荐阅读顺序

- 入门：[DOET] 意符、反馈、概念模型、slip 与 mistake；[KRUG] 扫描、凑合、删字；[NIE] 十条启发式（评审清单的底子）；[LAWS] 速查卡，注意网站上几条不采纳的 takeaway；[MESS] 用词表与分类，直接用来整理 §2.4；[RUI] 层级和动作金字塔。
- 进阶：[AF] perpetual intermediate、posture、excise、undo；[JOH] 准则冲突时取舍的认知依据；[RAS] 注意焦点、模式、反自适应；[DI] 导航、列表、命令的模式库；[IA4] 新增 surface 前读；[SUI] ⌘K、@ 引用、搜索结果；[SWUX] 文案模式与 voice chart；[HALL] Ask 卡和错误文案；[DTUI] 黄金法则与直接操作；[ID] 注意、记忆、外部认知。
- 专题：等待与时间 [SEOW]；专家效率 [CMN][CG]；信息气味 [IFT]；数据与图 [TUF][VAD]；GUI 视觉 [DVI][NDD][UPD][BPT]；动效目的 [DIA]；结构与范围 [EUX]；无障碍 [WCAG][APG][PICK][HOL]；文案细节 [WID][YIF]；微交互 [SAF]。
- AI 协作：[HAX] 18 条作 AI 评审清单（G5、G6 未提炼）；[HOR] 何时问、何时做；[LS] 信任校准；[IRO] 审核者的代价；[PAIR] 反馈与失败交接；[NOE] agent 生命周期；[HCAI] 高控制与高自动化；[CALM] 外围注意；[HIG] 交叉印证。
