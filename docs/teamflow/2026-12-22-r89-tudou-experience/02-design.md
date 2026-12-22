# r89-t1 设计：把 pstack 原则融合进自动团队（土豆姐经验 / no-prose 收口）

- 任务：r89-t1 架构设计（只落设计，不写业务代码）
- 依赖调研：`01-research.md`（快照见该文件 §7）
- 目标：把 pstack 中与「验证、修因、测行为、小步可验、教训入结构、砍常驻散文」有关的判断，最小化地落到**内置角色 prompt、队长常驻提示词、AGENTS.md 结构**三处；不新增运行时机制、不新增依赖、不加新的常驻段落。
- 不照搬项见 §7。

## 0. 现状证据（行号以 2026-12-22 11:16 工作树为准）

| 位置 | 现状 | 本设计如何对待 |
|---|---|---|
| `src/host/roles/builtin.ts:323` | `BUILTIN_ROLES` 共 11 个内置角色，prompt 为字符串数组 `join('\n')`；目标 5 个角色 prompt 起点：architect `:348`、dev `:365`、qa `:381`、docs `:397`、reviewer `:413` | 只给这 5 个角色各追加 1 条短 bullet；其余 6 个角色不动 |
| `src/host/roles/builtin.ts:539-588` | `LEGACY_BUILTIN_ROLE_HASHES: Record<string,{duty:string;prompt:string}>`，每字段只能存一个历史哈希 | 类型改为每字段 `readonly string[]`，所有既有哈希原样保留并数组化；目标 5 角色追加 r89 前旧 prompt 哈希 |
| `src/host/roles/builtin.ts:590-596` | `isLegacyBuiltinRoleField` 用 `===` 比单值 | 改为 `.includes(hash)`（找不到返回 false） |
| `src/host/roles/repo.ts:28` | `ROLES_SCHEMA_VERSION = 4`；`:286` 仅当 `schemaOf() < ROLES_SCHEMA_VERSION` 才迁移；`:157` `upgradeBuiltinContent` 按字段哈希命中才替换 | 版本升为 `5`；哈希数组与 schema 升级同一批落地，否则老 profile 永远不升级新 prompt |
| `src/host/prompt.ts:53-63` | 队长规则恰 9 条（编号 1–9），规则 6 收口「完成必须过门禁」、规则 9 收口「任务卡要小」；`:65` 注释预算 ≤2600 字符 | 只在规则 6、9 各追加一句；不新增规则、不换行、不动规则 1–5/7/8 |
| `test/captain.test.ts:29` | `SECTION_MAX = 2600`；`:162` 断言恰 9 条、编号 [1..9] 连续 | 保持成立；新测试追加对两句的断言 |
| `test/r88-allocation-qa.test.ts:656` | 断言规则 1/2/9 的切分口径 token 与总长 ≤2600 | 追加内容不得改动这些已有 token |
| `test/roles.test.ts:223`、`:444` | 硬编码 `.seeded.schema === 4`；`:404` 用例标题「schema=3 → 4」 | 三处同步改成 5 / schema=3 → 5；断言语义保持 |
| `AGENTS.md:93`（文件尾） | 当前 79,137 字节、119 行、UTF-8；1–92 行 = 14,098 字节；§5「变更记录」自第 93 行起，第 95–119 行是 25 条日期条目（合计 65,039 字节） | 整段 25 条逐字迁到 `docs/teamflow/CHANGELOG.md`；AGENTS.md 只留指向与索引行，≤16000 字节 |

与既有架构无冲突：分层不变（prompt/roles 都在 `src/host`，无 client/shared 类型变动），宿主 API 访问仍只在 `adapters.ts`。唯二需要同步的既有契约是 `LEGACY_BUILTIN_ROLE_HASHES` 的形状与 `ROLES_SCHEMA_VERSION`（见 §4）。

## 1. 模块边界与单点真值

| 单元 | 输入 | 输出 | 失败路径 | 调用方 / 守卫 |
|---|---|---|---|---|
| 内置角色 prompt（`src/host/roles/builtin.ts` `BUILTIN_ROLES`） | 无（常量） | 5 个角色的 prompt 末尾新增 1 行；11 个角色 prompt 常量 | 启动长度/内容漂移由新测试红；改错角色由测试锁定具体片段 | `roles/repo.ts` seed / restore / 成员 prompt 构造；`test/r89-builtin-role-prompts.test.ts` |
| 历史哈希表 + 匹配器（`src/host/roles/builtin.ts:539/590`） | `(roleId, field, hash)` | 该字段是否命中任一历史出厂版本 | 非法/空数组：直接 false；数组缺失：false；不抛异常 | `roles/repo.ts:157-166` `upgradeBuiltinContent`；新 legacy 测试 |
| 角色 seed 版本（`src/host/roles/repo.ts:28`） | `.seeded` 中旧 `schema`、磁盘角色文件、内置常量 | 命中旧哈希的字段升级为新内置值；被用户改过的字段原样保留；写 `.seeded={schema:5}` | 写盘失败：`upgradeBuiltinContent` 返回 false、不落新标记，下次启动重试（沿用既有逻辑） | 插件加载 / `repo.seed()`；`test/roles.test.ts` |
| 队长常驻段落（`src/host/prompt.ts:31` `captainSection`） | 会话快照（enabled/memory 等） | 含 9 条规则的段落，规则 6/9 各多一句 | 超 2600 字符 → 测试红；规则行被拆成多行 → 9 条断言红 | `registerCaptainPrompt`（`prompt.ts:119`）注册进宿主；新 captain 测试 |
| AGENTS.md + CHANGELOG.md | 迁移前文档 | AGENTS ≤16000 字节、0 条日期流水；CHANGELOG 含原 25 条逐字流水 | 字节超限、条目缺失/改写、指针失效 → 新文档测试红 | 新成员阅读入口（AGENTS 只留规则与指针）；新文档测试 |

**单点真值声明**
- 角色出厂 prompt 只在 `src/host/roles/builtin.ts` 的 `BUILTIN_ROLES` 存在一份；测试只读它，不另存 fixture 全文。
- 「字段是否未改过」只有 `LEGACY_BUILTIN_ROLE_HASHES` + `isLegacyBuiltinRoleField` 一个判定入口；不新增第二张哈希表或旁路分支。
- 队长规则只在 `src/host/prompt.ts` 的 `captainSection` 一份；`registerCaptainPrompt` 只调用它，不另写文案。
- 历史变更只在 `docs/teamflow/CHANGELOG.md` 一份；`AGENTS.md` 只保留路径指针与索引行，禁止双写。
- 字节预算/规则条数用测试做机器守卫（教训编码进结构），不依赖后续文档口头提醒。

## 2. 原则 → 本产品融合映射（24 条 + no-prose）

动作图例：**新增** = 本设计写进去；**已有** = 现有 prompt/机制已承载，本次不动；**不搬** = 刻意不迁入常驻文本或不做（§7 给理由）。

| # | 原则 | 本产品现有载体 | r89 动作 |
|---|---|---|---|
| 1 | laziness-protocol | dev prompt「改动最小化/只碰任务范围」 | 已有 |
| 2 | foundational-thinking | architect prompt「先定形状与契约」；data-modeling 技能 | 已有 |
| 3 | redesign-from-first-principles | architect「单点真值/失败路径」；本次 §4 单一数组形状 | 已有 |
| 4 | attack-the-premise | 返工三次失败转 rework/failed 的既有账本 | 不搬（判断类，不塞 prompt） |
| 5 | subtract-before-you-add | 本次 AGENTS §5 迁出 | **新增**（文档结构动作） |
| 6 | minimize-reader-load | `CHANGELOG` 按需、AGENTS 只留常驻规则 | **新增**（文档结构动作） |
| 7 | outcome-oriented-execution | 本设计一次改完类型+哈希+schema+测试，不留过渡层 | 已有（应用于 §4） |
| 8 | experience-first | frontend/designer prompt 五态与取值表 | 已有 |
| 9 | exhaust-the-design-space | — | 不搬（不要求每个小改动做原型；本设计做方案对比 §6） |
| 10 | build-the-lever | 门禁命令、测试脚本、`scripts/` | 已有（本次用测试守住结构） |
| 11 | model-the-domain | data-modeling 角色 + 领域模块 | 已有 |
| 12 | boundary-discipline | backend/frontend prompt、`prompt.ts` 外部输入校验 | 已有 |
| 13 | type-system-discipline | TS + `RoleModelRoute` 等结构类型 | 已有（本次把 legacy 值统一为数组，消除 `===` 与多历史值不匹配） |
| 14 | make-operations-idempotent | `seed()` 幂等、`auto_team_receipt` 幂等 | 已有（迁移可按既有 seed 逻辑重跑） |
| 15 | migrate-callers-then-delete-legacy-apis | 本次同批改唯一调用点 `isLegacyBuiltinRoleField`，不增第二张表 | 已有（应用于 §4） |
| 16 | separate-before-serializing-shared-state | 宿主单写者/账本在内存、单点持久化 | 已有 |
| 17 | prove-it-works | captain 规则 6（门禁真实 exit code/输出尾部）；r89 再加「只认真实产物」 | **新增**：captain 规则 6 + reviewer prompt |
| 18 | fix-root-causes | dev prompt 有「不吞异常」但未写根因闭环；captain 返工有证据回发 | **新增**：dev prompt；captain 规则 6 补「返修先定位根因」 |
| 19 | sequence-verifiable-units | captain 规则 9 切卡按变更单元、`requireRedProof` | **新增**：captain 规则 9 补「未过验收不开始下一张依赖卡」 |
| 20 | test-behavior-not-implementation | qa prompt 有「改回错误实现会不会红」但未区分行为/实现 | **新增**：qa prompt + captain 规则 6「断言锁可观察行为」 |
| 21 | explain-the-number | reviewer 有「数字与命令输出对得上」但未写清量的是什么 | **新增**：reviewer prompt 补「引用数字说清量的是什么、受什么限制」 |
| 22 | guard-the-context-window | 自动团队的成员分工、双轨记忆截断、任务卡上下文预算 | 已有 |
| 23 | never-block-on-the-human | 队长受理即结束本轮、可逆动作自动推进 | 已有 |
| 24 | encode-lessons-in-structure | 已有门禁/测试文化 | **新增**：architect prompt + captain 规则 9；本次 AGENTS 字节预算/迁移哈希由测试守卫 |
| — | no-prose（独立 skill） | AGENTS §5 常驻 65 KB 流水是主要散文债 | **新增**：docs prompt 一句 + AGENTS §5 迁 CHANGELOG + 测试锁预算 |

## 3. 精确规格 A：内置角色 prompt（只改 5 个；其他 6 个不动）

前置：实施前重算并核对下表「旧 prompt 哈希（sha256(trim(prompt))）」；不一致说明并行改动已先落地，**停手回设计重基线**，不要覆盖。追加方式：在对应 `prompt` 数组末尾新增一个独立单引号字符串元素（渲染后为末行 bullet），原文前面所有行一字不改。

| 角色 id | 当前 prompt 起点 | 旧 prompt 哈希（r89 前，登记用） | 必须追加的整行文本 |
|---|---|---|---|
| `architect` | `builtin.ts:348` | `ffd6fd3ee7648bc745ce3b0fac597965e318826285ca8aab789bf3dc0050698b` | `- 同一约定若需说两次，就落成类型、校验、测试或脚本，不再加提示词；常驻规则只留检查抓不住的判断。` |
| `dev` | `builtin.ts:365` | `6ee33268442551bc508fd9fbcc1494f6c886ff25fa371e4fcbc1f29e8843e075` | `- 修缺陷先复现到首次出错点再改根因；触发状态本身合法就在出错处处理，不靠加守卫、吞错或重试掩盖，同类模式一并修。` |
| `qa` | `builtin.ts:381` | `5a0e8817c2500b84107b7c4e1ded84889e522226caf424a2671c879d2ecb44b5` | `- 断言只锁调用方/用户可观察的行为（返回值、错误、状态变化、外部效果），不锁私有辅助函数、内部调用顺序或中间数据；一条「从不发生」配一条「确实发生」。` |
| `docs` | `builtin.ts:397` | `49ee14ee3e7e929e2c64095d8a5a483625d22c90b13209b6888f9137a7e401b9` | `- 常驻文档只留检查抓不住的硬规则；能从源码、类型或命令验证的不再抄写；历史变更只进 CHANGELOG 按需查，根文件只留一句指针。` |
| `reviewer` | `builtin.ts:413` | `9a5fcdc3c1f7ed97118d49332df0b4a50553ec5b4fd5e685d866ba7aa24b6f9a` | `- 只认真实产物（实跑输出、读回的值、diff）：自述、时间戳、缓存结果和「编译通过」都不算证明；引用数字必须说清它量的是什么、受什么限制。` |

不动（6 个）：`pm`（需求转验收已要求可判定）、`frontend`（五态/真机路径已覆盖 prove-it-works 的用户侧）、`backend`（幂等/边界/真实调用证据已有）、`designer`（状态矩阵/取值表已有）、`devops`（发布记录/命令退出码已有）、`security`（删防护变红/结论三栏已有）。它们不追加任何行。

不变量与失败路径：
- 5 个角色的 prompt 末尾必须**恰好**出现各自整行一次（测试用完整字符串计数为 1）；6 个不动角色不出现新增文本。
- 追加文本不得含换行；否则 `buildMemberPrompt` 之外的任何按 bullet 解析会被破坏（保持每角色 prompt 行数 +1）。
- duty、skillIds、id、name 均不动。

## 4. 精确规格 B：历史哈希登记 + 角色 schema 5

### 4.1 数据建模（同一事实一处存）

`src/host/roles/builtin.ts` 当前（`:539-588`）`LEGACY_BUILTIN_ROLE_HASHES` 的每个 `duty`/`prompt` 是单字符串，但 `LEGACY_BUILTIN_HASHES`（技能侧 `:513`）已是 `Record<string, readonly string[]>` 且注释要求只增不删。r89 直接向既有口径对齐：

```ts
export const LEGACY_BUILTIN_ROLE_HASHES: Record<
  string,
  { duty: readonly string[]; prompt: readonly string[] }
> = {
  pm: { duty: ['<既有哈希原样>'], prompt: ['<既有哈希原样>'] },
  // ... 10 个角色同形状，既有哈希一个都不删
  architect: {
    duty: ['<既有哈希原样>'],
    prompt: [
      '7ccd1c88fccf2641f8e58a015ce607b947e9b981d0e6996f1dafa6ffd460697d',
      'ffd6fd3ee7648bc745ce3b0fac597965e318826285ca8aab789bf3dc0050698b',
    ],
  },
  dev: { duty: ['<既有>'], prompt: ['<既有>', '6ee33268442551bc508fd9fbcc1494f6c886ff25fa371e4fcbc1f29e8843e075'] },
  qa: { duty: ['<既有>'], prompt: ['<既有>', '5a0e8817c2500b84107b7c4e1ded84889e522226caf424a2671c879d2ecb44b5'] },
  docs: { duty: ['<既有>'], prompt: ['<既有>', '49ee14ee3e7e929e2c64095d8a5a483625d22c90b13209b6888f9137a7e401b9'] },
  reviewer: { duty: ['<既有>'], prompt: ['<既有>', '9a5fcdc3c1f7ed97118d49332df0b4a50553ec5b4fd5e685d866ba7aa24b6f9a'] },
}
```

- 实现细则：既有 11 个角色的每个字段值都包成单元素数组（**放到真实字符串处不要用占位符**；上表 `<既有>` 只是文档简写）。5 个目标角色 prompt 数组追加 §3 表中整 64 位哈希。duty 不新增哈希（duty 未改）。
- 不变量：每个数组非空；每项是 64 位小写 hex；同一角色同一字段内不得重复；旧哈希不得被新哈希覆盖（必须并存）。
- 匹配器（`builtin.ts:590-596`）改为：
```ts
export function isLegacyBuiltinRoleField(
  roleId: string,
  field: 'duty' | 'prompt',
  hash: string,
): boolean {
  return LEGACY_BUILTIN_ROLE_HASHES[roleId]?.[field].includes(hash) ?? false
}
```
- 唯一调用点 `roles/repo.ts:157-166` 不改语义：仍逐字段 `isLegacyBuiltinRoleField(...) && role.<field> !== ''` 才用内置值覆盖；整份角色不比对。

### 4.2 schema 版本

- `src/host/roles/repo.ts:28`：`const ROLES_SCHEMA_VERSION = 4` → `5`。
- `needsBackfill = previous < 3`（`:288`）保持不动：schema 4 老用户不会走「补缺字段」，只走 `upgradeBuiltinContent`；用户清空过的 prompt 不会被复活。
- 为什么必须升：`seed()` 只在 `previous < ROLES_SCHEMA_VERSION` 时遍历升级（`:286`）。若只改 `BUILTIN_ROLES` 不升版本，已有 `schema=4` profile 永远不会把未改过的旧 prompt 升到新 prompt（`test/roles.test.ts` 的升级用例会逼出这一点）。

### 4.3 失败路径逐条

| 场景 | 期望 | 由什么保证 |
|---|---|---|
| 老用户从未改过提示词，磁盘是 2026-11-23 版（r89 前） | `seed()` 后磁盘 prompt = 新 `BUILTIN_ROLES` prompt；`updatedAt` 更新；`.seeded.schema=5` | 新历史哈希含 r89 前哈希；schema 4→5 触发 upgrade |
| 老用户只改过 prompt（与所有历史哈希都不等） | prompt 逐字保留；duty 若未改仍可升级 | 逐字段判断 + `includes` 不会命中自定义文本 |
| 更老 `schema=3`、prompt 为 2026-11-23 前的第一批出厂文本 | 仍识别为旧出厂，直接升到 r89 最新 prompt | 既有旧哈希保留在数组首项；`needsBackfill` 为 false 时不补缺 |
| 用户清空过 prompt（`''`） | 不复活 | `role.prompt !== ''` 条件与 `previous<3` 不动 |
| 磁盘写失败 / JSON 损坏 | 当轮不落 schema 5 标记，下次重试 | 既有 `upgradeBuiltinContent` false → `migrated=false` 路径不改 |
| 找不到 roleId | `false`，不抛异常 | 可选链 + `?? false` |
| 把新内置 prompt 的当前摘要误登记进 legacy 数组 | 以后再次升级时可能把「用户恰好手改成新出厂文本」误当旧出厂覆盖；以测试「当前内置 prompt 摘要不得在 legacy 数组中」守卫 | 新测试 |

### 4.4 回滚注意

- 已写 `.seeded.schema=5` 不会降级（`seed()` 只升不降）；纯代码回滚到 schema 4 后新 prompt 文本不会被自动改回，需用备份或「恢复默认角色」重写。发布说明必须写明；这属于既有迁移机制语义，不新增回滚代码。
- 回滚代码时同一批回退 `ROLES_SCHEMA_VERSION`、5 个 prompt 行、5 个新 legacy 哈希与类型数组化；不要只回退其一，否则 schema 与可识别哈希错配（测试会红）。

## 5. 精确规格 C：队长常驻提示词（`src/host/prompt.ts` `captainSection`）

只在现有规则 6、规则 9 的**同一行末尾**追加；不新增数字条目、不加换行、不改前面任何字与标点。当前最小快照样例（`test/captain.test.ts:39-52` 的 `makeSnapshot()`，会话 `sess-1`）渲染长度实测 `1857` 字符；两处追加共 128 字，目标 **1985 字符**，余量 615（硬上限 2600，见 `test/captain.test.ts:29`）。

- 规则 6（`prompt.ts:58`）在末尾 `…你必须把失败证据发回原成员再改。` 之后紧接（无额外空格）：
```text
验收只认真实产物（实跑输出、读回的值、diff），成员自述或「编译通过」不算；断言锁可观察行为，改回错误实现必须变红；返修先定位根因，不靠加守卫或重试掩盖。
```
- 规则 9（`prompt.ts:63`）在末尾 `…超过 60 步的设计要在派发前改小。` 之后紧接（无额外空格）：
```text
每张卡以可验证状态收尾（未过验收不开始下一张依赖卡）；可强制执行的约定写成测试或校验，不追加提示词。
```

不变量 / 失败路径：
- 规则行恰好 9 条，编号 `[1..9]` 连续；规则 6 行首仍为 `6. **完成必须过门禁**`，规则 9 行首仍为 `9. **任务卡要小**`（`test/captain.test.ts`、`test/r83-prompt-rule5-removed.test.ts`）。
- 规则 1/2/9 的既有切分 token（`test/r88-allocation-qa.test.ts:656`）一个不动；r88 分配判据、r49 禁用路径白名单均不引入。
- `captainSection` 与 `registerCaptainPrompt` 注册文本逐字一致（沿用 r38/r83 路径测试）；段落只在宿主加载/新会话时固化，升级后需重载宿主并开新会话。
- 若实施时 1985 测量值不符（例如并行改动已改过 prompt.ts）：不得硬凑，先重算；任何内容追加后最小快照仍必须 ≤2600，否则删减新增句从简，保规则数与既有 AC token 优先。

## 6. 精确规格 D：AGENTS.md §5 迁移到 CHANGELOG + 字节守卫

迁移前基线（已实测）：`AGENTS.md` 79,137 字节、119 行；1–92 行 14,098 字节；第 93 行 `## 5. 变更记录`；第 95–119 行恰 25 条日期条目，逐行内容拼成 `lines.join('\n') + '\n'` 的 SHA-256 为：

```text
569d4e3873074ddafd73884b3671f380be9b8a14048b21ceb3ce8704171aaa28
```

这条摘要就是「整段逐字迁移」的机器凭证（见下测试）。实施开始时若该摘要已不同（工作树被并行改动），**先重新取基线再设计迁移**，不要覆盖并行改动；r88 及更早条目都必须保留。

### 6.1 目标文件 `docs/teamflow/CHANGELOG.md`

新建，UTF-8、LF，结构固定为：

```markdown
# 变更记录（CHANGELOG）

> 从 `AGENTS.md` §5 整段迁出（r89）；新条目按日期追加在本文件末尾，旧条目只保留不改写。`AGENTS.md` 只保留索引与指针。

## 历史变更

<原 AGENTS.md 第 95–119 行的 25 条，逐字原样，不改标点、不重排、不截断>
```

- 原 25 条必须是 CHANGELOG 中前 25 条以 `- YYYY-MM-DD：` 开头的行，逐字、同序；r89 实现落地时在它们**之后**追加 r89 自身的新条目（然后才是 26 条），故测试取「前 25 条」哈希而不是总条数 25。
- 后续新增变更一律只写 CHANGELOG，绝不再往 AGENTS.md 写变更流水（由测试禁止 AGENTS 出现日期条目）。

### 6.2 目标文件 `AGENTS.md`

1. §2 文档索引表末尾（现有最后一行 `| 运行日志 | logs/teamflow/<runId>/ → … |` 之后、表后的空行之前）增加一行：
```markdown
| 变更记录 | docs/teamflow/CHANGELOG.md | 历史变更按需查阅（§5 只留指针） |
```
2. 将 `## 5. 变更记录` 到文件末尾（当前第 93–119 行）整段替换为固定三行：
```markdown
## 5. 变更记录

- 已迁至 [docs/teamflow/CHANGELOG.md](docs/teamflow/CHANGELOG.md)；新条目只追加到该文件，本文件不再维护变更流水。
```
（保留末尾换行；标题 `## 5. 变更记录` 保留是为了既有链接锚点不漂移。）
3. 其余内容一字不改：§1–§4（除 §2 新行）、`<!-- teamflow:begin -->` 到 `<!-- teamflow:end -->`（当前第 84–91 行）托管区、顶部阅读说明。
4. 预期字节：14,098 + 新索引行（约 70 字节）+ §5 指针段（约 200 字节）≈ **14,370 字节**；验收硬上限 `≤ 16000` 字节（UTF-8 字节数，不是字符数），余量 > 1,600 字节。

### 6.3 迁移步骤与验证（先小样本/全量可回退）

1. 迁移前复制基线：`cp AGENTS.md /tmp/r89-AGENTS.before.md`（安全备份，不入库）。
2. 抽取并校验：`sed -n '95,119p' /tmp/r89-AGENTS.before.md | shasum -a 256` 应等于上述 `569d…a28`；`grep -c '^- 20[0-9][0-9]-' /tmp/r89-AGENTS.before.md` 应为 25。
3. 新建 CHANGELOG 并粘入 25 条原文；按 §6.2 改 AGENTS.md。
4. 一次性比对（证明字节级迁移，不靠肉眼）：
```bash
node -e "const fs=require('fs');const b=fs.readFileSync('/tmp/r89-AGENTS.before.md','utf8').split('\n').slice(94,119).join('\n')+'\n';const c=fs.readFileSync('docs/teamflow/CHANGELOG.md','utf8');if(!c.includes(b))process.exit(1);console.log('verbatim ok',Buffer.byteLength(b))"
test "$(wc -c < AGENTS.md)" -le 16000
! grep -q '^- 20[0-9][0-9]-' AGENTS.md
```
5. 回滚：把 `docs/teamflow/CHANGELOG.md` 的 25 条按原样粘回 AGENTS.md §5 标题之后、删 CHANGELOG 与 §2 新增索引行、删除新文档测试；以 `/tmp/r89-AGENTS.before.md` 或 `git diff` 校验 AGENTS.md 回到 79,137 字节基线（不整文件 checkout，避免丢并行改动）。

## 7. 不照搬项（明确否决，避免上下文/语义污染）

- **不搬运 24 条原则全文或 pstack 的 `SKILL.md` 成新文档/新技能**：那只是把散文债换个文件继续常驻；本案只提炼 6 条进角色/队长 prompt 的短句与文档结构，路径指向一手仓库供按需查。
- **不搬 Cursor 插件形态与专属命令**：`/poteto-mode`、`/correct`、`/deslop`、Cursor hooks/规则目录、`plugin.json` 安装方式均不进入本产品；不新增依赖、不新增插件 bundle。
- **不引入 pstack 的模型/路由配置**（其 playbook 中的模型名、effort 等快照属于对方宿主，照搬会与本产品 `RoleModelRoute`/设置页冲突）。
- **不实现 no-prose 的全自动审计/盲评工具链**：本次只取其结论做一次结构收口（迁 CHANGELOG + 测试锁 16000 字节），不新增 CLI、不新增运行时配置；未来若要复用，另立需求。
- **不把 24 条都写成角色人设**：很多原则已有载体或属判断类（如 attack-the-premise、exhaust-the-design-space、never-block-on-the-human），不往 11 个角色 prompt 堆句子，避免队长/成员上下文膨胀。
- **不新增运行时字段/接口/持久化**：无新 HTTP 路由、无新 client 字段、无新 settings 开关；角色迁移只复用既有 `ROLES_SCHEMA_VERSION`/`LEGACY_BUILTIN_ROLE_HASHES` 机制。
- **不重构 AGENTS.md 其余章节、不重写 memory/ARCHITECTURE**：本任务只迁 §5 + 加 §2 索引行 + §5 指针；未来谁把更多常驻规则编码进测试，另开需求。
- **不在本次修改 README 版本/文案**：版本与测试基线更新属于发布收口流程，另行按仓库惯例同步（若 r89 发布需要升版本，则由发布任务同批改 `package.json`/README，并跑 README 守卫）。
- **不把英文原文/出处段落塞进 prompt**：prompt 仍为中文短句；出处只留在 `01-research.md`。

## 8. 受影响测试清单与新增测试

### 8.1 已有测试：必须修改

| 文件:行 | 现状 | 修改 |
|---|---|---|
| `test/roles.test.ts:223` | 断言迁移后 `.seeded.schema === 4` | 改期望 `5`，描述文案「升到 5」 |
| `test/roles.test.ts:404` | 用例名 `schema=3 → 4`；`:444` 断言 schema 4 | 用例名改 `schema=3 → 5`；`:444` 断言改 `5`；其余断言（旧 pm prompt 被升级、qa 自定义保留、duty 不复活）保持 |

### 8.2 已有测试：预期不改但必须跑（守卫本次改动）

- 队长段落：`test/captain.test.ts`（`SECTION_MAX=2600`、9 条规则、顺序）、`test/r83-prompt-rule5-removed.test.ts`（9 条、旧 token 清零、`registerCaptainPrompt` 与 `captainSection` 一致）、`test/r88-allocation-qa.test.ts:656`（规则 1/2/9 token 与 ≤2600）、`test/r88-allocation-tools.test.ts`、`test/r38-prompt-interpolate.test.ts`、`test/r39-step-budget.test.ts`、`test/r49-convene-parent.test.ts`（旧白名单 token 为 0）、`test/perf-audit-r70.test.ts`（captainSection TTL/性能）。
- 角色与成员 prompt：`test/roles.test.ts:105`（seed 与 `BUILTIN_ROLES` 逐字一致）、`test/roles.test.ts:129-223`（schema 2/3 迁移路径，除 223 外不改）、`test/member-prompt.test.ts`、`test/r28-token-saving.test.ts`、`test/r31-read-discipline.test.ts`、`test/zz-r69-role-model.test.ts:112`、`test/bridge.test.ts:953`、`test/skills-repo.test.ts`（若间接跑角色 seed）。
- 文档守卫：`test/r33-readme-guard.test.ts`（若发布任务改 README 版本则必须绿；本次不动 README expect 不改）。

### 8.3 新增测试（建议 4 个文件，对应 3 个可独立验收单元 + 文档守卫）

1. `test/r89-builtin-role-prompts.test.ts`
   - 对 5 个角色：`BUILTIN_ROLES.find(id).prompt` 结尾恰含 §3 整行新增文本（出现 1 次）；prompt 以该行结尾。
   - 对 6 个不动角色：prompt 不含任一新增文本（旧角色集合不受污染）。
   - 角色集合仍 11 个，新增不改变 duty/skillIds。
2. `test/r89-legacy-role-upgrade.test.ts`
   - `LEGACY_BUILTIN_ROLE_HASHES` 每个角色每个字段值都是非空数组，项均为 `/^[0-9a-f]{64}$/`，无重复；5 个目标角色的 prompt 数组同时包含既有 2026-11-23 哈希与 §3 旧哈希；新内置 prompt 的当前摘要不在任何 legacy 数组中。
   - `isLegacyBuiltinRoleField('dev','prompt', r89前哈希)` / `既有旧哈希` 均 true；未知 roleId/字段不匹配哈希均 false。
   - 隔离临时目录写 `.seeded={schema:4}` + 5 个角色文件（prompt 用 r89 前整段，duty 为出厂值）→ `seed()` → 5 个角色 prompt 等于新 `BUILTIN_ROLES`、`.seeded.schema===5`。
   - 用户改过 prompt 的角色（与任何 legacy 哈希不等）→ `seed()` 后逐字保留，仅未改的 duty 可升级。
   - 回归：`schema=3` + 2026-11-23 前旧 pm 出厂 prompt → 升级到最新内置 prompt；清空字段不复活（沿用/补强 roles.test 的断言）。
3. `test/r89-captain-prompt.test.ts`
   - 用 `test/captain.test.ts` 同形状最小快照调用 `captainSection`：长度 ≤2600，且按实现后实测记下期望值（设计预测 1985；若基线变动以实施时实测为准并在测试注释写实测日期）；包含 §5 两句；恰 9 条编号 1..9。
   - 规则 6、9 仍以 `6. **完成必须过门禁**` / `9. **任务卡要小**` 开头；规则 1–5/7/8 未丢既有关键 token（取 `r83`/`r88` 既有断言的少量代表 token 即可，不复制整段）。
   - 走真实注册路径（`registerCaptainPrompt`）拿到的文本与 `captainSection` 逐字一致且同样含两句。
4. `test/r89-docs-structure.test.ts`
   - `AGENTS.md` 字节数 `Buffer.byteLength(readFileSync(...,'utf8'),'utf8') <= 16000`；不含任何 `/^- 20\d\d-\d\d-\d\d：/` 行；含 `CHANGELOG.md` 指针行与 §2 索引行；§2 索引中的 `docs/teamflow/CHANGELOG.md` 真实存在且非空。
   - `CHANGELOG.md` 日期条目行数 ≥25；取其中前 25 条以 `- ` 开头的日期行拼 `\n`+末尾换行，SHA-256 必须等于 `569d4e3873074ddafd73884b3671f380be9b8a14048b21ceb3ce8704171aaa28`（锁定 25 条原文逐字同序；允许文件末尾追加 r89 之后的条目）。
   - 托管区完整性：AGENTS.md 仍含 `<!-- teamflow:begin -->` 与 `<!-- teamflow:end -->`（本次不触碰托管块）。

## 9. 实施顺序（每个单元以可验证状态收尾）与验证命令

建议切 3 张卡（与本文件 §8 的测试文件对齐）：
1. **卡 A（角色）**：先写测试 `r89-builtin-role-prompts` + `r89-legacy-role-upgrade`（未改实现时红）→ 改 `builtin.ts`（数组类型/5 哈希/5 prompt）+ `repo.ts`（schema 5）+ `test/roles.test.ts` 3 处 → 定向角色测试 + `pnpm typecheck`。
2. **卡 B（队长提示词）**：先写 `r89-captain-prompt`（未加句时红）→ 改 `prompt.ts` 两句 → 定向队长/段落测试。
3. **卡 C（文档）**：先写 `r89-docs-structure`（迁移前 AGENTS 79K + 有日期行必红）→ 按 §6 迁移 → 定向文档测试 + `pnpm typecheck`。

收尾（全量只跑一次）：`pnpm typecheck && pnpm test` + `pnpm build` + 双产物 import + `npm pack --dry-run`（`lib/index.js` 会因 host prompt 变化而变化，必须重建；`lib/client.js` 预期无变化）。所有改动完成后 `git status --short` 确认只含预期文件与 `lib/index.js`（若发布任务改版本则另含其文件）。

### 9.1 可执行门禁命令（全部 exit 0 才算过）

```bash
# 定向（过程用；每个 node --test 单独失败也能定位）
node --test test/r89-builtin-role-prompts.test.ts test/r89-legacy-role-upgrade.test.ts
node --test test/roles.test.ts
node --test test/r89-captain-prompt.test.ts test/captain.test.ts \
  test/r83-prompt-rule5-removed.test.ts test/r88-allocation-qa.test.ts \
  test/r88-allocation-tools.test.ts test/r49-convene-parent.test.ts \
  test/r38-prompt-interpolate.test.ts test/r39-step-budget.test.ts test/perf-audit-r70.test.ts
node --test test/r89-docs-structure.test.ts
node --test test/member-prompt.test.ts test/zz-r69-role-model.test.ts test/bridge.test.ts \
  test/r28-token-saving.test.ts test/r31-read-discipline.test.ts test/skills-repo.test.ts

# 全量收尾
pnpm typecheck
pnpm test
pnpm build
node --input-type=module -e "await import('./lib/index.js')"
node --input-type=module -e "await import('./lib/client.js')"
npm pack --dry-run  # 必须含 lib/index.js / lib/client.js / cordis.patch.yml

# 文档/提示词硬指标（直接可复制）
test -s docs/teamflow/CHANGELOG.md
test "$(wc -c < AGENTS.md)" -le 16000
! grep -q '^- 20[0-9][0-9]-' AGENTS.md
grep -q 'docs/teamflow/CHANGELOG.md' AGENTS.md
grep -q '2026-10-30：创建本文件' docs/teamflow/CHANGELOG.md
node --input-type=module -e "import('./src/host/roles/builtin.ts').then(m=>{if(!m.BUILTIN_ROLES.find(r=>r.id==='dev').prompt.includes('修缺陷先复现到首次出错点再改根因'))process.exit(1)})"
```

说明：`pnpm test` 基线在实施时以当时工作树为准（当前已并行含 r88 与多轮未发布改动，不要在报告里照抄本文件的“当前”数字作为 r89 结果；r89 收尾必须记录最新实测例数/通过/失败/skip）。

### 9.2 「改回错误实现会变红」自检清单（实施/QA 必做，做完恢复并核对 sha256）

| 变异 | 怎么改回错误实现 | 预期变红 |
|---|---|---|
| M1 | 把 `dev`（或任一目标角色）新增行删掉 | `r89-builtin-role-prompts` 对应角色断言失败 |
| M2 | 删掉某个目标角色新 legacy 哈希（只留旧哈希） | `r89-legacy-role-upgrade`：schema 4 升级用例失败；哈希存在性断言失败 |
| M3 | 旧 2026-11-23 哈希删掉只留 r89 前哈希（或匹配器只比数组最后一项） | schema 3 / 既有旧文本用例失败 |
| M4 | `ROLES_SCHEMA_VERSION` 留 4 | schema 4 升级用例失败（prompt 仍旧、schema≠5） |
| M5 | `isLegacyBuiltinRoleField` 改成 `return true` 或忽略哈希 | 用户自定义 prompt 保留用例失败 |
| M6 | 删掉规则 6/9 任一新句；或另起一行写成第 10 条 | `r89-captain-prompt` 句子/9 条规则断言失败；旧 `captain.test.ts`/`r83` 也会红 |
| M7 | 不动 AGENTS.md §5 | `r89-docs-structure`：字节 >16000 与日期行存在两处红 |
| M8 | 迁移时删/改任一条旧流水（如 r85 条目） | `r89-docs-structure` 前 25 条 SHA-256 不等红 |
| M9 | 在 AGENTS.md 新增一条 r89 日期流水（双写） | `r89-docs-structure`：AGENTS 禁止日期行断言红 |
| M10 | 删除 AGENTS.md 中 CHANGELOG 指针/索引行 | `r89-docs-structure` 指针断言红 |

每个变异跑对应 `node --test <file>` 确认非 0 退出码并记录首条失败断言，再恢复文件并 `shasum -a 256` 对照变异前；报告里写「变异 → 命令 → 退出码 → 恢复后摘要一致」。

## 10. 交付前自检

- 新人只看本文件能否写出 5 个 prompt 追加行、哈希数组、schema 号、两句队长文本、CHANGELOG 头与 AGENTS 指针三行？能（§3–§6 已给逐字文本、哈希、行号与边界）。
- 是否出现「同一事实两处真值」？没有：角色出厂文本只在 `BUILTIN_ROLES`；历史哈希只有一张表一个匹配器；队长规则只在 `captainSection`；历史流水只在 CHANGELOG；AGENTS 只有指针与索引。
- 是否有「两边都绿但真机为 0」的风险？已在门禁加入真实 `seed()` 盘上升级 + `captainSection` 两条真实产出路径 + 文档字节与黄金摘要；未把 `lib/` 重建与 import 验证省掉。
- 与既有架构冲突？无（§0 给文件与行号证据；唯一既定契约变更是 legacy map 由单值→数组与 schema 4→5，调用点唯一位于 `roles/repo.ts:157-166`）。
- 未验证项（诚实的边界）：本设计未在真机宿主上跑过（属后续实现/QA 任务）；长度 1985 为目标值，依赖 §3/§5 文本按位落地，实施时需实测。若并行改动先落在同一文件，以重基线后实测为准，不凭本文件数字硬凑。
