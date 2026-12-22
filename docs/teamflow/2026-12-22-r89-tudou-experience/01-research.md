# r89-t1 调研：土豆姐（Lauren Tan / @poteto）与 pstack 的工程原则

- 任务：r89-t1（架构师）调研与设计前置；需求：`docs/teamflow/2026-12-22-r89-tudou-experience/`
- 日期：2026-12-22
- 方法：只读一手仓库；先读 README 的 24 条索引与 guide，再逐个读 6 条指定原则全文与 `no-prose` 全文。
- 一手快照：`github.com/cursor/plugins` 的 `main`，commit `aa9d1dfec8a1e0a24e6cd71fb4f85d8ce66e75cb`（2026-12-04）；`pstack/plugin.json` 声明版本 `0.15.51`。`main` 会移动，下文一手链接以仓库当前路径为主，快照 commit 用于复核。
- 二手来源：**本次没有采用任何二手来源**（博客/帖子/访谈/搜索摘要都未作为论据）；见 §6 的登记规则。

## 1. 土豆姐是谁（只写一手材料能证实的部分）

- pstack 的 `plugin.json` 作者字段为 **Lauren Tan**；README 自述账号名 `poteto` 并给出 X 主页链接 <https://x.com/poteto>。因此「土豆姐 = Lauren Tan（@poteto）」对应的是 pstack 作者身份，而不是某个外部榜单的称号。
- README 的自述段自报其经历为 Meta、Netflix、Cursor 与 React core team。**这段是作者自述**，本文只记录「一手 README 如此自述」，不把它当独立证实的事实，也不引用任何配套统计数字。
- pstack 装在 Cursor 插件体系里，但它的原则正文是**与编辑器无关的工程判断**；本次只迁移规则与检查方式，不迁移 Cursor 专属入口（见 `02-design.md` §7）。

## 2. pstack 是什么

- 仓库位置：<https://github.com/cursor/plugins/tree/main/pstack>；总览：<https://github.com/cursor/plugins/blob/main/pstack/README.md>。
- 形态：一个 Cursor 插件，核心是一套用于 agent 协作的**原则库 + playbook + 技能**。README 的「twenty-four principles」索引列了 24 条原则；每条原则对应一份独立 `SKILL.md`，既被 skill 内联索引，也能被其他 skill 按名引用。原则只是词汇表，不是背下来就会生效的清单。
- 原文结构（原则索引原文见 <https://github.com/cursor/plugins/blob/main/pstack/docs/guide/08-principles.md>）：
  1. **索引层**：24 条原则按 core / architecture / verification / delegation / meta 分组，每条一两句规则。
  2. **展开层**：每条原则一份 `skills/principle-<slug>/SKILL.md`，给触发时机、做法、反例。
  3. **工作流层**：playbook、`no-prose`、`/correct` 等把原则变成可执行的流程或检查。
- 对本次融合最有价值的是它的**元原则**：`encode-lessons-in-structure`（把教训编码进结构而不是继续加文字）与独立的 `no-prose` 技能——两者自洽：如果一条规则能被 lint/类型/测试/脚本守住，就不该以常驻散文形态占着上下文。

## 3. pstack 24 条原则一览（分组 + 一句话规则，据 README 索引与 guide 摘译）

所有条目的一手索引：<https://github.com/cursor/plugins/blob/main/pstack/README.md#principles> 与 <https://github.com/cursor/plugins/blob/main/pstack/docs/guide/08-principles.md>。各条全文路径为 `pstack/skills/principle-<slug>/SKILL.md`。

| 组 | 原则 slug（全文链接） | 规则一句话（中文摘译） |
|---|---|---|
| core | [laziness-protocol](https://github.com/cursor/plugins/blob/main/pstack/skills/principle-laziness-protocol/SKILL.md) | 偏向删除与能解决问题的最小改动。 |
| core | [foundational-thinking](https://github.com/cursor/plugins/blob/main/pstack/skills/principle-foundational-thinking/SKILL.md) | 写逻辑前先定核心类型、数据结构、先后顺序与并发共享。 |
| core | [redesign-from-first-principles](https://github.com/cursor/plugins/blob/main/pstack/skills/principle-redesign-from-first-principles/SKILL.md) | 把新需求当成第一天就存在的基设重做设计，而不是打补丁。 |
| core | [attack-the-premise](https://github.com/cursor/plugins/blob/main/pstack/skills/principle-attack-the-premise/SKILL.md) | 多个修法共享同一前提且同一门禁失败时，先写下并直接检验该前提。 |
| core | [subtract-before-you-add](https://github.com/cursor/plugins/blob/main/pstack/skills/principle-subtract-before-you-add/SKILL.md) | 先删死重、冗余校验与 stub 引用，再在更简单的底座上构建。 |
| core | [minimize-reader-load](https://github.com/cursor/plugins/blob/main/pstack/skills/principle-minimize-reader-load/SKILL.md) | 数清问题到答案间的层数与读者脑中的隐藏状态；折叠包装、缩小可变作用域。 |
| core | [outcome-oriented-execution](https://github.com/cursor/plugins/blob/main/pstack/skills/principle-outcome-oriented-execution/SKILL.md) | 规划式重写/迁移按明确阶段收敛到目标架构，不用一次性兼容代码保留中间态。 |
| core | [experience-first](https://github.com/cursor/plugins/blob/main/pstack/skills/principle-experience-first/SKILL.md) | 用户愉悦优先于实现便利；宁可少而精，不多而糙。 |
| core | [exhaust-the-design-space](https://github.com/cursor/plugins/blob/main/pstack/skills/principle-exhaust-the-design-space/SKILL.md) | 没有先例时，承诺前做 2–3 个竞争原型并排比较。 |
| core | [build-the-lever](https://github.com/cursor/plugins/blob/main/pstack/skills/principle-build-the-lever/SKILL.md) | 非平凡工作先造工具/脚本/生成器或给子 agent 的 skill，让 reviewer 能重跑证明。 |
| architecture | [model-the-domain](https://github.com/cursor/plugins/blob/main/pstack/skills/principle-model-the-domain/SKILL.md) | 把领域规则编码成结构，而不是散落条件分支。 |
| architecture | [boundary-discipline](https://github.com/cursor/plugins/blob/main/pstack/skills/principle-boundary-discipline/SKILL.md) | 校验集中在系统边界；内部信任类型，业务逻辑放纯函数。 |
| architecture | [type-system-discipline](https://github.com/cursor/plugins/blob/main/pstack/skills/principle-type-system-discipline/SKILL.md) | 让非法状态不可表示；边界解析外部数据、穷尽变体、从权威 schema 派生。 |
| architecture | [make-operations-idempotent](https://github.com/cursor/plugins/blob/main/pstack/skills/principle-make-operations-idempotent/SKILL.md) | 无论前次跑到哪，重试都收敛到同一终态。 |
| architecture | [migrate-callers-then-delete-legacy-apis](https://github.com/cursor/plugins/blob/main/pstack/skills/principle-migrate-callers-then-delete-legacy-apis/SKILL.md) | 同一波迁移调用方并删除旧 API，不留兼容层。 |
| architecture | [separate-before-serializing-shared-state](https://github.com/cursor/plugins/blob/main/pstack/skills/principle-separate-before-serializing-shared-state/SKILL.md) | 先消除共享；只有「单一写者」是真实不变量时才做结构化串行化。 |
| verification | [prove-it-works](https://github.com/cursor/plugins/blob/main/pstack/skills/principle-prove-it-works/SKILL.md) | 宣称完成前验证**真实产物**，而非代理指标、自述或「能编译」。 |
| verification | [fix-root-causes](https://github.com/cursor/plugins/blob/main/pstack/skills/principle-fix-root-causes/SKILL.md) | 追到系统第一次出错处并在那里修；只有被处理的触发状态合法时，守卫才算修复。 |
| verification | [sequence-verifiable-units](https://github.com/cursor/plugins/blob/main/pstack/skills/principle-sequence-verifiable-units/SKILL.md) | 多步工作拆成各自以可验证状态收尾的小单元，逐个通过再前进。 |
| verification | [test-behavior-not-implementation](https://github.com/cursor/plugins/blob/main/pstack/skills/principle-test-behavior-not-implementation/SKILL.md) | 断言用户可观察的行为：行为坏则红，仅改内部则绿。 |
| verification | [explain-the-number](https://github.com/cursor/plugins/blob/main/pstack/skills/principle-explain-the-number/SKILL.md) | 信任/报告任何测量数字前，找出限制它的因素并排除「量错了对象」。 |
| delegation | [guard-the-context-window](https://github.com/cursor/plugins/blob/main/pstack/skills/principle-guard-the-context-window/SKILL.md) | 大批量读取交给子 agent；主线程留摘要不囤原始载荷。 |
| delegation | [never-block-on-the-human](https://github.com/cursor/plugins/blob/main/pstack/skills/principle-never-block-on-the-human/SKILL.md) | 可逆工作继续推进并呈现结果；只有不可逆操作才等确认。 |
| meta | [encode-lessons-in-structure](https://github.com/cursor/plugins/blob/main/pstack/skills/principle-encode-lessons-in-structure/SKILL.md) | 把规则编码成 lint、metadata flag、运行时检查或脚本，不写成更多文本。 |

## 4. 六条指定原则的原文要点

### 4.1 `prove-it-works` — 证明它真的有效（验证真实产物）

- 一手：<https://github.com/cursor/plugins/blob/main/pstack/skills/principle-prove-it-works/SKILL.md>
- 触发：完成任务后、声明 **done** 之前。
- 原文要点：
  - 对**真实产物**验证：运行功能、读实际值、检查 diff；不要拿代理（proxy）、自述或「it compiles」当证明。
  - 检查失败时先怀疑自己的**观察方法**（选择器、mock、缓存、环境），而不是先怀疑功能。
  - 能写确定性脚本就写脚本验证；输出留在人能直接看到的地方。
  - 只有审查确实需要可重跑的留痕时，才把检查提交成脚本。
- 迁移到本产品：门禁 exit code + 输出尾部本就是「真实产物」；补强的是**不把成员自述、编译通过、旧快照当证据**，并让 reviewer 的结论有可观察依据。

### 4.2 `fix-root-causes` — 修根因

- 一手：<https://github.com/cursor/plugins/blob/main/pstack/skills/principle-fix-root-causes/SKILL.md>
- 要点：
  - 根因 = **系统第一次做错的地方**，或第一次未能处理本应被处理的状态之处；不是症状首次出现处。
  - 先复现，沿着 `why` 追问到代码里的错误决策点再改。
  - 判断触发状态是否**合法**：合法 → 在出错处正确支持它；不合法 → 在出错处加的 guard 只是在藏 bug，应继续找到产生该状态的源头。
  - 常见「藏 bug」信号：层层 guard、retry、吞掉异常、把越界值 clamp、把坏状态悄悄丢弃；要修的是模式，不只是单个实例。
  - 若某个判断曾耗费大量排查，考虑补一个便宜、常开的信号/检查。
- 迁移到本产品：成员返修与 captain「返修先定位根因，不靠加守卫/重试掩盖」；设计上体现为不新增兜底层，而是在唯一源头改契约。

### 4.3 `test-behavior-not-implementation` — 测行为，不测实现

- 一手：<https://github.com/cursor/plugins/blob/main/pstack/skills/principle-test-behavior-not-implementation/SKILL.md>
- 要点：
  - 测试是对「代码用户通过接口能观察到的行为」的声明：返回值、抛出的错误、可读回的状态、对子进程/文件系统/外部服务的副作用。
  - **实现细节**包括：私有辅助函数的调用、内部调用顺序、中间数据结构。
  - 两个思想实验：把行为改坏，测试**必须红**；只改内部实现而保持可观察行为，测试**必须绿**。
  - 用具体输入和来自需求的期望值；外部服务实际收到的请求算行为，内部 helper 被调用不算。
  - 「某情况从不发生」要配一条「它确实发生时会怎样」的用例；断言调用方会分支依赖的错误类型/码，不锁完整文案。
- 迁移到本产品：QA 角色 prompt 补这一句；captain 规则 6 补「断言锁可观察行为，改回错误实现必须变红」；与既有 r72 红证门禁对齐。

### 4.4 `sequence-verifiable-units` — 拆成可验证的小单元按序推进

- 一手：<https://github.com/cursor/plugins/blob/main/pstack/skills/principle-sequence-verifiable-units/SKILL.md>
- 要点：
  - 把多步工作拆成**以可验证状态收尾**的小单元；当前单元没过检查，不开始下一个。
  - 扫描/迁移/批量编辑：known-good → 一次只改一个单元 → 跑该单元检查；即使工具批量完成，也要逐单元跑检查。
  - 交付顺序本身要让 reviewer 能跟着验证：先落**会失败的测试**再修复；先做减法再重塑；先取基线再施加处理。
  - 每个单元（提交/PR）单独成立，后续单元不依赖未验证的前置。
- 迁移到本产品：captain 规则 9 补「每张卡以可验证状态收尾（未过验收不开始下一张依赖卡）」；与切卡按变更单元、`requireRedProof` 一致。

### 4.5 `encode-lessons-in-structure` — 把教训编码进结构

- 一手：<https://github.com/cursor/plugins/blob/main/pstack/skills/principle-encode-lessons-in-structure/SKILL.md>
- 要点：
  - 同一指令第二次写、或同一类纠正反复出现时，把规则编码成 **lint / metadata flag / 运行时检查 / 脚本**，而不是再加一段提示文字。
  - 若教训是**判断类**且不能编码成自动检查：让指令更醒目，并附一个失败模式示例，让 agent 知道何时适用。
  - 推论：如果修复本身是结构性的（类型/API/测试），就只用结构性修复；继续追加指令只是症状。
- 迁移到本产品：architect prompt 补「同一约定说两次就落成结构」；captain 规则 6/9 补同款收口；**本设计自身用测试守住 AGENTS.md 字节预算与 prompt 长度**，就是把原则用回原则。

### 4.6 `no-prose` — 砍掉常驻散文（独立技能，不属于 24 条）

- 一手：<https://github.com/cursor/plugins/blob/main/pstack/skills/no-prose/SKILL.md>
- 定位：审计加载进 agent 上下文的散文（AGENTS.md、CLAUDE.md、rules、skills、架构规格），把能由结构/检查守住的内容从「每次都要读的字」里拿走。
- 要点：
  - 先把文件、字节数、加载方式记成清单（改前基线）。
  - 逐条判定：① 复述代码/类型已经表达的内容；② 能机械强制执行的规则；③ 检查抓不住、需要判断的规则。
  - ① 直接删；② 落成类型/API/lint/校验/测试/脚本，且**验证真违规时会红**、再删原文；③ 才保留，并留在最合适的按需位置。
  - 不要凭猜测删除运行/安全规则：先读代码确认是否已被结构守住。
  - 常驻根文件（AGENTS.md/CLAUDE.md）只留检查抓不住的判断；其余放进任务专属的按需技能/文档。删完对残留散文做盲法消融评估，确有收益才收尾。
  - 若同一失败模式反复出现，把它转成测试/lint，而不是把提示词写得更长。
- 迁移到本产品：`AGENTS.md` 的 §5 变更记录是典型「按需历史」却每次全量加载——整段迁 `docs/teamflow/CHANGELOG.md`，根文件只留指针，并用测试锁定字节上限；docs 角色 prompt 补一句「常驻只留检查抓不住的硬规则」。

## 5. 从一手材料提炼的、与本产品直接相关的结论

1. **pstack 的价值不在“多写角色人设”**：24 条大部分在本产品已有等价物（门禁、切卡、任务卡纪律、记忆双轨、写域互斥、红证）。真正的缺口是 6 条指定原则里几条尚未写进**对应角色的动作**，以及常驻散文（`AGENTS.md` §5 约 65 KB）持续膨胀的问题。
2. **最该学的是自洽闭环**：GATE 检查必须是可复跑的真实产物；修完要追根因；测试锁行为；小步可验；教训要沉淀成结构。五件事互相支撑，缺一个就会退化成“两边都绿但真机为 0”。
3. **最小改动**：只改需要改的 5 个内置角色 prompt、队长规则 6/9 两句、以及 `AGENTS.md` 结构；不动运行时逻辑、不新增 HTTP/schema 字段（角色 schema 版本按既有迁移机制递增）。
4. **原则本身不能被搬成新的散文债**：任何新增句子都必须短、可被测试验证，未来能把判断转成检查的就不再加句子。

## 6. 二手来源登记规则（本文件为空）

本次调研未引用二手来源。若后续有人补充博客、X 帖子、访谈、他人总结，必须单独列法：

- 格式：`来源（媒体/作者）｜发布日期｜链接｜它支撑的哪一句话`；
- 未回到一手仓库/原文核实的统计数字（采用率、加速倍数、用户量、排名、收益）**一律不引用**；即使二手来源给了数字，也只做“二手来源声称”，不得写成本文结论。
- 二手转述与一手原文冲突时，以一手快照为准，并在同一节注明冲突点与核实日期。

## 7. 复核入口（只读，不产出）

- 24 条索引（README）：<https://github.com/cursor/plugins/blob/main/pstack/README.md>（section `principles`）
- 原则指南（分组说明）：<https://github.com/cursor/plugins/blob/main/pstack/docs/guide/08-principles.md>
- 六条全文与 `no-prose` 全文：见 §4 各小节链接。
- 快照 commit 核验：`aa9d1dfec8a1e0a24e6cd71fb4f85d8ce66e75cb`（2026-12-04），`pstack/plugin.json` version `0.15.51`。
