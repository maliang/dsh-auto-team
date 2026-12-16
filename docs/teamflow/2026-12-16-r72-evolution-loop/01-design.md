# r72 演进闭环：三振晋升 · 反假绿门禁 · 约束回收 · 真机 smoke（架构设计）

- 状态：定稿，供 s2–s12 实现；本文件是唯一规格来源，实现与测试冲突时以本文为准并回改本文。
- 范围：只设计、不改代码。全部路径相对仓库根（`dsh-auto-team/`）。
- 非目标：修改 `entries.ts` 条目语法；改 `curate.ts` 的「只补不改」纪律；让自动流程产生除「晋升产物」以外的 P0；给端到端测试接真机；新增设置项。

---

## 1. 现状证据（行号即实现起点）

| 事实 | 证据 |
|---|---|
| run 终态沉淀单一入口：`memorySunkAt` 有限即返回 → 仅 `terminated`/`cancelled` 进入 → 自动草稿（最高 P1）→ `applyMemoryMutation` → `writeMemoryFile` → `memorySunkAt = Date.now()`；catch 空（fail-open） | `src/host/bridge.ts:793-857`（`saveState` 在 `:857` 先调 `recordRunMemory`） |
| 自动流程草稿永不 P0，来源 `'系统'` | `src/host/memory/auto.ts:361-450`（`AUTO_SOURCE` 在 `:370`） |
| 条目语法只读解析层与写入层分离；来源串禁空格与中点 `·` | `src/host/memory/entries.ts:211-224`（`ParsedEntry`）、`:273`（`renderEntryBody`）、`:339`（`NEW_ENTRY_RE`）、`:347`（`SOURCE_RE = /^[^ ·（）\n]+(?:\/[^ ·（）\n]+)?$/`） |
| 配额上限 40 早已存在，自动写入共用 | `src/host/config.ts:145 ENTRIES_PER_FILE = 40`；`entries.ts:572 evictForInsert`（先 P2 最旧、再 P1 最旧；P0 不动，全 P0 返回 `MEMORY_QUOTA_FULL`）；`:849 applyMemoryMutation` |
| 自动写入的公开契约 | `entries.ts:237 EntryDraft { track, text, level, topic?, source, at, supersedes? }`；`:256 MutationOutcome`（`ok:true` 带 `entries/touched/evicted/...`；`ok:false` 带 `code/message`）；`:141 entryHash` |
| 项目记忆目录中的点文件被列表/注入/策展跳过 | `src/host/memory/repo.ts:360-386 listMemoryViews`（`safeMemoryName` 要求首字符 `[A-Za-z0-9]`）；`:70 memoryDirOf`；`:389 writeMemoryFile`；README 之外的读写全在 `repo.ts` |
| 自动回执工具不接收红证；计划任务 schema 无红证字段 | `src/host/tools.ts:529-559 TASK_ITEM_SCHEMA`（plan 与 add_tasks 共用）；`:1092-1145 auto_team_receipt`（handler 只把 `taskId/note/plainSummary` 交给 `bridge.act({type:'receipt'})`） |
| 草稿 → `PlanTask` 的三条路径都要透传新字段 | `src/host/plan/plan.ts:8-16 PlanDraftTask`；`:39-53 buildPlan`；`:198-207 extendPlan` 新任务字面量；`:345-420 revisePlan`（unchanged 比较 + `patched`） |
| 收口判定在 bridge，状态写入只在 `applyReceipt` | `src/host/bridge.ts:3292` 调 `deps.applyReceipt`；`:3300-3335` 通知/返工消息；`src/host/team/dispatch.ts:1328 needsReviewOf`、`:1363 applyReceipt`（`evidence = receipt.evidence ?? task.evidence`，`attempts+1`、`giveUp`、`appendMessage(...证据：exit=...)`） |
| 另有两条不经 bridge 通知的收口路径 | `bridge.ts:3094` 悬空 gate watcher 直接 `applyReceipt`；`bridge.ts:3434` reviewTask 直接 `applyReceipt` |
| 共享契约位置 | `src/shared/types.ts:115 PlanTask`（`:130 evidence?`）、`:815 TaskDetailView`、`:1387 PanelAction`、`:1406 receipt action` |
| 客户端证据展示管线 | `src/host/library.ts:465-508 taskDetailOf`；`src/client/viewmodel.ts:2507-2531 TaskDetailPanelView`、`:2534-2582 taskDetailOf`；`src/client/views/TaskTable.tsx:86,270,277,290,347-361,371` |
| 真机隔离约束 | `docs/teamflow/architecture/REAL-HOST-VERIFY.md` §3.1：隔离必须同时设 `HOME` 与 `DSH_HOME`；profile 在 `$DSH_HOME/profiles/desktop`；端口 51890；日志不得出现 `entry did not activate`；只许主 agent 执行真机运行 |

---

## 2. 模块边界表（跨模块只走这组契约）

| 模块 | 输入 | 输出 | 错误 | 调用方 |
|---|---|---|---|---|
| `src/shared/red-proof.ts`（新，纯） | `RedProofEvidence` + `requireRedProof` 标记 + `now` | `null`=有效 / 拒绝码 | 从不抛；非法输入返回拒绝码 | `tools.ts`（仅 Schema 与透传）、`dispatch.ts applyReceipt`、`bridge.ts`（只算通知文案）、`client`（不引用，客户端只展示已落盘数据） |
| `src/host/memory/promote.ts`（新，纯） | `entries`（项目轨）+ ledger 原文 + run 终态快照 + `now` | 新 `entries`、新 `ledger`、`events` | 从不抛；坏 ledger → 空账本；坏尾注 → 未托管条目 | `bridge.ts recordRunMemory`；单测 |
| `src/host/memory/gc.ts`（新，纯） | `entries` + `{ at, idleDays }` | `{ entries, changed, reclaimed[] }` | 从不抛；不可判定一律不动 | `bridge.ts recordRunMemory`；单测 |
| `src/host/memory/repo.ts`（改） | ledger 文本 / roots | `readPromoteLedger` / `writePromoteLedger` | IO 异常向上抛（由 `recordRunMemory` fail-open 接住） | `bridge.ts` |
| `src/host/team/dispatch.ts applyReceipt`（改） | receipt（含 `redProof?`） | 新 `RunState` | 不抛；红证拒绝 = 强制 rework 分支 | `bridge.ts` 三处路径、单测 |
| `src/host/bridge.ts`（改） | run 终态 / 回执动作 | 落盘 run 状态、通知、成员消息 | 记忆段 fail-open；回执段按既有错误处理 | 工具、watcher、面板路由 |
| `scripts/real-host-smoke.mjs`（新） | argv + 环境 | stdout 步骤清单/结论、退出码 | 见 §7 退出码表 | 主 agent；CI 只跑 `--dry-run`/`--help` |

硬边界：
- 纯模块（`red-proof.ts`、`promote.ts`、`gc.ts`）不得 import 任何 `src/host/*` 非纯模块、`node:fs`、宿主 API。`promote.ts` 只 import `node:crypto`、`../../shared/types.ts`、`entries.ts`（纯）。
- `bridge.ts` 仍不直接碰文件系统：记忆写入全走 `repo.ts`，状态机写入全走 `applyReceipt`。
- 新字段全部可选：旧计划、旧快照、旧条目、旧回执行为不变。

---

## 3. 共享契约（`src/shared/types.ts` 增量，唯一形状来源）

```ts
// src/shared/types.ts
/** 红证：先红=无修复时新测试失败的一条证据。exitCode=0 / null（超时、信号）都不是红证。 */
export interface RedProofEvidence {
  command: string        // 执行的红证命令（非空）
  exitCode: number | null // 留下 0/null 以记录真实提交；是否有效由 red-proof.ts 判
  tail: string           // 输出尾部
  at: number             // 证据产生时刻（epoch ms）
}

// PlanTask（:115）
requireRedProof?: boolean      // 只在 true 时出现；缺省=不要求（旧行为）
redProof?: RedProofEvidence    // 该任务已落盘的最后一份有效红证

// TaskDetailView（:815）
requireRedProof?: boolean
redProof?: RedProofEvidence

// PanelAction receipt（:1406 附近）
| { type: 'receipt'; taskId: string; note?: string; plainSummary?: string; redProof?: RedProofEvidence }
```

`src/shared/red-proof.ts`（新，纯，客户端可用）：

```ts
import type { RedProofEvidence } from './types.ts'
export const RED_PROOF_COMMAND_MAX = 2000
export const RED_PROOF_TAIL_MAX = 4000
export const RED_PROOF_FUTURE_SKEW_MS = 5 * 60_000
export type RedProofRejection =
  | 'missing' | 'not-object' | 'bad-command' | 'bad-exit-code' | 'bad-tail' | 'bad-at' | 'future-at'
/** null = 有效（或 not-required）。只判形状，不跑命令。 */
export function redProofRejectionOf(
  requireRedProof: boolean | undefined,
  proof: unknown,
  now: number,
): RedProofRejection | null
export function isValidRedProof(proof: unknown, now: number): proof is RedProofEvidence
export function normalizeRedProof(proof: RedProofEvidence): RedProofEvidence   // 只做 trim（command/tail）与数值截断，不做合法性兜底
export function redProofRejectText(reason: RedProofRejection, taskId: string): string // 中文可见原因，非空
```

### 红证硬条件（applyReceipt 唯一执行）

| # | 条件（`requireRedProof === true` 且回执终判 `done`/`review`） | 违反结果 |
|---|---|---|
| R1 | 待检证据：本次 `action.redProof !== undefined` 时**必须**用本次提交（无效即拒，不回退到 `task.redProof`）；未提交时回退到 `task.redProof` | `missing` / 原因码 |
| R2 | 是对象（非 null、非数组） | `not-object` |
| R3 | `command` 是 string 且 `trim()` 后非空、长度 ≤ 2000 | `bad-command` |
| R4 | `exitCode` 是 number、`Number.isFinite`、`!== 0`（null/0/NaN/∞/字符串/布尔全部无效） | `bad-exit-code` |
| R5 | `tail` 是 string 且长度 ≤ 4000（允许空串） | `bad-tail` |
| R6 | `at` 是 number、有限、`> 0`、`<= now + 5min` | `bad-at` / `future-at` |
| R7 | 任一拒绝 → 等价门禁失败：`attempts+1`；`attempts+1 >= maxAttempts` → `failed`，否则 `rework`；写可见原因；有效绿门禁 `evidence` 仍保存（面板能看到门禁 0 但红证缺失） | 返工/失败 |
| R8 | `requireRedProof !== true` 的任务：verdict 永不被改 | 旧行为不变 |
| R9 | 通过时把 `normalizeRedProof(本次 proof)` 写进 `task.redProof`；无效 proof 永不覆盖已有的有效 `task.redProof` | 落盘事实 |
| R10 | 有效红证在门禁开始前就挂到 `gate` 态任务上（`bridge.ts:3235` 处 `withTask` 时带上），使悬空 gate 兜底（`:3094`）与 `reviewTask` 路径无需重交 | 不误伤 |
| R11 | 判定只在 `applyReceipt` 内发生；bridge 复用 `redProofRejectionOf` 只生成通知/消息文案，不写状态 | 单点真值 |

「先红」的语义边界：`exitCode` 非 0 表示「修复前的验证失败」，主机**不会重跑**这条命令（修复后重跑必然变绿，重跑无法证明先红）。因此主机只能证明「成员提交了一份形状有效、时间合理的先红声明」，不能证明命令真的跑过、输出真的来自这条命令。这是自知局限，见 §5.6。

---

## 4. 机制① 三振晋升（`src/host/memory/promote.ts`）

### 4.1 数据模型（两处真值，各管一段时间）

| 阶段 | 真值位置 | 说明 |
|---|---|---|
| 晋升前（见到的不同本地日期 < 3） | 项目记忆目录的点文件 `<projectDir>/.promote-ledger.json` | 记录候选：指纹、归一命令、错误类别、测试名、已见日期集合、最后证据；`listMemoryViews` 跳过点文件，因此不注入、不显示、不占 40 条配额、`curate.ts` 看不见 |
| 晋升后（≥3 个不同本地日期） | 项目轨 `pitfalls.md` 的 P0 条目正文末尾尾注 | 尾注承载指纹与全部晋升元数据；**晋升成功即从 ledger 删除候选**，不存在两处各记一份 |

```ts
// src/host/memory/promote.ts
export const PROMOTE_THRESHOLD_DAYS = 3
export const PROMOTE_SOURCE = '系统/晋升'           // SOURCE_RE 允许；entries.ts 不改
export const PROMOTE_LEDGER_FILE = '.promote-ledger.json'
export const PROMOTE_LEDGER_VERSION = 1
export const PROMOTE_TAIL_MAX_CHARS = 280
export const PROMOTE_RULE_MAX_CHARS = 219          // 500 - 280 - 1；MEMORY_ENTRY_TEXT_MAX=500

export interface PromoteCandidate {
  fingerprint: string                  // 16 hex
  command: string                      // 归一后命令（≤200）
  errorClass: string                   // ≤16
  testName?: string                    // ≤32（仅展示/指纹输入用原始 ≤120）
  dates: string[]                      // 升序去重 YYYY-MM-DD，晋升前 < 3
  lastRunId: string
  lastTaskId: string
  regression?: string                  // 已配对的绿色同命令证据
}
export interface PromoteLedgerV1 { v: 1; candidates: PromoteCandidate[] }
export interface PromoteMeta {
  fingerprint: string; errorClass: string; testName?: string
  seen: string[]                       // 最近 ≤4 个不同本地日期，升序
  seenCount: number                    // 历史不同日期总数
  runId: string; taskId: string        // 最近一次证据
  command: string                      // 归一命令
  regression?: string                  // 配对回归的归一命令；存在即锁定不回收
  state: 'active' | 'reclaimed'
  reclaimedAt?: string                 // 回收发生日期 YYYY-MM-DD
}
export interface PromoteEvent {
  // ledger-dropped = 孤儿候选被删（条目已存在或上轮写了一半）；candidate = 候选写入/更新
  type: 'candidate' | 'promoted' | 'quota-deferred' | 'updated' | 'revived' | 'regression-paired' | 'ledger-dropped'
  fingerprint: string; date?: string; level?: 'P0' | 'P1'
}
export interface PromoteTransition {
  entries: ParsedEntry[]               // 项目轨新数组（不改入参）
  ledger: PromoteLedgerV1
  entriesChanged: boolean
  ledgerChanged: boolean
  events: PromoteEvent[]
}
```

纯函数清单（全部导出，签名固定）：

```ts
export function normalizeGateCommand(raw: string): string
export function failureSignalOf(ev: { command: string; exitCode: number | null; tail: string }): FailureSignal | null
export function fingerprintOf(s: Pick<FailureSignal, 'command' | 'errorClass' | 'testName'>): string
export function localDateOf(at: number): string                       // 宿主本地时区 YYYY-MM-DD
export function encodePromoteTail(meta: PromoteMeta): string
export function decodePromoteTail(text: string): { rule: string; meta: PromoteMeta } | null
export function composePromotedText(rule: string, meta: PromoteMeta): string   // ≤ 500 字符
export function emptyLedger(): PromoteLedgerV1
export function parsePromoteLedger(text: string | null | undefined): PromoteLedgerV1  // 坏 JSON → emptyLedger()
export function serializePromoteLedger(ledger: PromoteLedgerV1): string                // 排序稳定，末尾换行
export function runObservationOf(run: RunObservationInput): RunObservation
export function transitionPromote(args: {
  entries: readonly ParsedEntry[]      // 只传项目轨、仅 pitfalls.md 条目会被改动
  ledgerText: string | null            // 文件不存在传 null
  run: RunObservationInput
  now: number
  maxPerFile?: number                  // 缺省 ENTRIES_PER_FILE=40
}): PromoteTransition
export interface FailureSignal { fingerprint: string; command: string; errorClass: string; testName?: string }
export interface RunObservationInput {
  runId: string
  status: RunStatus                    // 'running' | 'terminated' | 'cancelled'
  finishedAt?: number
  tasks: readonly { id: string; status: TaskStatus; evidence?: GateEvidence }[]  // 结构子集
}
export interface RunObservation { runId: string; date: string | null; failures: FailureSignal[]; greens: string[] }
```

### 4.2 失败指纹

- **命令归一** `normalizeGateCommand`（按序）：
  1. `String(raw ?? '').normalize('NFKC')`，trim；
  2. 去行首目录前缀：`^(?:cd\s+[^&|;]+?&&\s*)+` → 删（工作区绝对路径变了仍是同一验收命令）；
  3. `pnpm run <script>` → `pnpm <script>`（整词边界）；
  4. 连续空白折叠为一个空格，trim；末尾分号/`&&` 去掉；
  5. 截断到 200 字符（标记 `…` 则去掉标记后硬截 200）。
- **失败测试名** `failureSignalOf`：仅当 `exitCode !== 0`（非 0 数字或 `null`）才是失败信号；`exitCode === 0` 返回 `null`；归一命令为空也返回 `null`。
  - `tail` 行匹配两条（先 TAP 后 spec）：`/^not ok \d+ - (.+?)(?:\s+#\s+\w+)?$/m`、`/^\s*✖\s+(.+?)(?:\s+\(\d+(?:\.\d+)?\s?m?s\))?$/m`；跳过通用汇总词（`tests/pass/fail/canceled/skipped/todo/duration_ms`）与空名；取第一条，去尾空白，指纹输入截断 120。
  - **错误类别** `errorClass`（按序命中）：测试名存在 → `test-failed`；`exitCode === null` 且 tail 命中 `/timed?\s?out|超时/i` → `timeout`；`exitCode === null` → `signal`；`/AssertionError|Assertion failed|expected .* received/i` → `assertion`；`/(TypeError|ReferenceError|SyntaxError|RangeError)\b/` → `exception`；`/ENOENT|command not found|No such file or directory/i` → `env-missing`；`/(?:^|\W)(?:FAIL|failed|error)(?:\W|$)/i` → `command-failed`；否则 `exit-nonzero`。
- **指纹**：`sha256('r72:v1\n' + normalizedCommand + '\n' + errorClass + '\n' + (testName ?? '')).slice(0, 16)`。同命令不同失败测试 = 不同指纹；同命令同测试名跨 run = 同指纹。门禁命令被改写（例如加了 `| tail`）= 新指纹（保守，宁可漏计不可误合）。
- **本地日期**：`localDateOf(at)` 用 `getFullYear/getMonth/getDate`（宿主本地时区），产出 `YYYY-MM-DD`。所有「不同日期」比较都基于它；日期差用 `Date.UTC(y,m-1,d)` 差值除 86400000（DST 安全）。
- 阈值：**同一指纹在 ≥3 个「不同本地日期（YYYY-MM-DD）」出现**才晋升；同日多次、同 run 多任务同指纹 = 只记一个日期。

### 4.3 条目尾注（不改 `entries.ts` 语法）

晋升条目的 `ParsedEntry.text` 末尾追加尾注；`renderEntryBody` 仍按 `[P0] ${text}（来源：系统/晋升 · MM-DD HH:mm · 修正 N）` 渲染，来源串合法（`系统/晋升`）。条目仍落在项目轨 `pitfalls.md`（`topic: 'pitfalls'`）。

```
<规则正文> 〔晋 fp=<16hex>｜类=<errorClass>｜[测=<testName>｜]见=<d1,d2,d3>｜共=<N>天｜证=<runId>/<taskId>｜命令=<command>｜归=<无|regressionCommand>｜态=<active|reclaimed>｜收=<YYYY-MM-DD|->〕
```

- 固定字段顺序；`测` 无测试名时整段省略；`见` 最多最近 4 个日期（升序），`共` 是历史不同日期总数；`证` 是最近一次证据；`收` 仅 `reclaimed` 时有日期，否则 `-`。
- 值清洗：去换行、把 `｜` 与 `〕` 替换为空格、折叠空白；逐字段截断：类 16、测 32、runId 16、taskId 12、命令 48、归 32；日期列表最多 4 个。`encodePromoteTail` 产出 ≤280 字符；`decodePromoteTail` 用 `〔晋 ` 起、`〕$` 止的锚定匹配，从右端反向找「〔晋 」，要求以 `〕` 结尾且每个 `key=` 可识别；**解析失败（旧条目、手写条目、被截断）返回 `null`，调用方一律当作未托管**。
- 规则正文模板（≤ 219 字符，由 `composePromotedText` 截断）：`门禁 `<command>` 反复失败（<测「testName」|类别 errorClass>），共 N 天见。修前先复现根因，不得放宽验收命令。` 其中 command 取归一命令截断 48。
- 托管判定（晋升/GC 共用一个谓词）：
  - 托管 = `track === 'project'`、`file === 'pitfalls.md'`、`!superseded`、`canonical`（保留原格式的旧条目不动）、`source === PROMOTE_SOURCE`（`系统/晋升`）、`decodePromoteTail(text) !== null`。
  - 手写/非晋升 P0（无尾注或来源不是 `系统/晋升`）**一律不动**。
  - 自动流程只产生一种 P0：由 `transitionPromote` 以 `PROMOTE_SOURCE` + P0 写入的晋升产物；`auto.ts` 的 `AUTO_SOURCE='系统'` 及其 P1/P2 不变。
- 原地更新（不新增条目、不占配额）：同 `fingerprint` 的托管条目已存在 → 合并日期、`seenCount+1`、更新证据、`revisions+1`、`text = composePromotedText(旧规则正文, 新 meta)`、重算 `hash = entryHash(text)`、`at` 与 `source` 保持。`reclaimed` 条目再次命中 → 回到 `active`、`level = 'P0'`、去掉 `reclaimedAt`、`revisions+1`（事件 `revived`）。

### 4.4 单次终态迁移 `transitionPromote`（纯，顺序固定）

1. `obs = runObservationOf(run)`：`date = localDateOf(run.finishedAt ?? now)`；`greens` = `status === 'terminated'` 且 `tasks` 中 `evidence.exitCode === 0` 且命令非空的归一命令；`failures` = `status === 'terminated'` 时 `evidence.exitCode !== 0`（数字非 0或 null）且 `failureSignalOf !== null` 的指纹集合（**run 内按指纹去重**）。`cancelled`/`running` → `failures=[]`、`greens=[]`（取消不是失败信号）。
2. 清理孤儿候选：ledger 里出现、且已存在同 `fingerprint` 托管条目的候选 → 直接删（上轮条目写成但 ledger 没写成后的重试收敛）。
3. 配对回归：对每个成功命令 `g`，ledger 中 `command === g` 的候选写 `regression = g`；托管条目中 `meta.command === g && !meta.regression` → `meta.regression = g`、重写尾注、`revisions+1`、事件 `regression-paired`。
4. 失败信号（每个指纹一次）：
   - 已有托管条目（任意 `state`）：合并日期（`dates` 集合加 `obs.date`）、`seen = 最近4个`、`seenCount` 去重计数、更新证据与类别/测试名、`active` 复位、`level='P0'`、重写并重算 hash。
   - 否则写 ledger 候选：`dates` 集合加 `obs.date`（升序去重）、`lastRunId/lastTaskId`、合并 `testName/errorClass/command`。**`dates.length >= 3`** → 晋升：
     - `applyMemoryMutation(entries, { track:'project', text: composePromotedText(规则, meta), level:'P0', topic:'pitfalls', source: PROMOTE_SOURCE, at: run.finishedAt ?? now }, { maxPerFile: maxPerFile ?? 40 })`
     - `ok:true` → 用返回的 `entries`，从 ledger 删候选，事件 `promoted`。
     - `ok:false` 且 `code === 'MEMORY_QUOTA_FULL'`（40 条全是 P0，无可淘汰）→ **不写入、不删候选**、事件 `quota-deferred`；候选保留（`dates` 已有 3 个日期，后续任何新日期再次触发尝试）；不新增用户消息、不重试循环。
   - 其余 `ok:false`（`BAD_TEXT`/`BAD_TOPIC` 等）→ 不晋升、不删候选、不抛、不写条目、不产生事件（候选仍按步骤 4 的候选更新路径保留），留给下一次命中重试。
   - 候选 `dates.length < 3` → 更新候选，事件 `candidate`。
5. `serializePromoteLedger`：`v:1`；候选按 `fingerprint` 升序、`dates` 升序、`evidence`/字段顺序固定，便于 diff 与幂等测试。

`transitionPromote` 纯函数不落盘；落盘由 `bridge.ts recordRunMemory` 顺序执行：**先**（若有变化）`writeMemoryFile('project', 'pitfalls.md', projectEntries, roots)`，**再**（`ledgerChanged`）`writePromoteLedger(roots, serializePromoteLedger(ledger))`，最后写 `memorySunkAt`。任何一步 throw 都由 `recordRunMemory` 外层 catch 接住，`memorySunkAt` 不写：下次 `saveState` 重试。重试收敛性：条目写入成功、ledger 写失败 → 下次条目已按指纹存在（步骤 4 的「已有托管条目」分支，日期同日不再变）+ 步骤 2 删掉孤儿候选 → 只补写 ledger；ledger 写入成功、条目写失败不会发生（写顺序如此）；两步都成功 → 幂等键落地。同一 run 多次 `saveState`：`memorySunkAt` 先返回；即便绕过幂等键，`dates` 是集合、候选证据以最近为准、`transitionPromote` 对同日同指纹输出不变，因此不会重复计数。

#### 自动写入顺序（`recordRunMemory` 内，`bridge.ts:793-857`）

```
1. if (Number.isFinite(state.memorySunkAt)) return
2. if (state.status !== 'terminated' && state.status !== 'cancelled') return
3. roots = 既有 location.roots；entriesByTrack = { project: readTrackEntries('project'), public: readTrackEntries('public') }
4. 现有 autoEntryDraftsOf → applyMemoryMutation（行为不变，最高 P1）
5. now = state.finishedAt ?? Date.now()
   t = transitionPromote({ entries: entriesByTrack.project, ledgerText: readPromoteLedger(roots), run: 终态快照, now })
   entriesByTrack.project = t.entries
6. g = reclaimDue(entriesByTrack.project, { at: now, idleDays: GC_IDLE_DAYS })
   entriesByTrack.project = g.entries
7. 写被改动的条目文件（project/public 各自 writeMemoryFile），再写 ledger（若 t.ledgerChanged）
8. state.memorySunkAt = Date.now()
（抛错 → 外层 catch，不写 memorySunkAt）
```

- 第 5、6 步在任何终态（含 `cancelled`）都跑：
  - `transitionPromote` 在 `cancelled` 下 `failures=[]`、`greens=[]`，不做失败计数，但仍会删孤儿候选（收敛）与保持既有条目不动；
  - GC 是时间驱动，取消的 run 也会触发到期回收（不依赖 run 是否失败）。
- 历史 run 不重算：不扫描历史 run 文件，只处理**本次落盘的终态 run**；`memorySunkAt` 已有值的历史 run 在第 1 步返回。功能上线前已经终态且尚未沉淀（`memorySunkAt` 缺失）的 run 会在下次 `saveState` 被当作本次终态处理——它不是回填扫描，不读旧 run 证据，只按此刻 `state` 的终态快照计一次。
- `runObservationOf` 入参是窄结构：`{ runId, status, finishedAt, tasks: state.tasks.map(t => ({ id, status, evidence })) }`，不把整个 `RunState` 塞进纯模块。

### 4.5 存量兼容

| 数据 | 行为 |
|---|---|
| 无尾注旧条目 | `decodePromoteTail → null` → 未托管：晋升不匹配、GC 不动、渲染/解析/摘要/注入与现在完全一致 |
| 旧 ledger 缺失 | `parsePromoteLedger(null) → emptyLedger()`，第一次晋升尝试时才创建文件 |
| 坏 ledger JSON / 未知 `v` | `emptyLedger()`（不抛）；下次 ledger 变化时覆盖重写为 v1 |
| 手写条目含 `〔晋` 字样但无闭合格 | 解析失败 → 未托管 |
| `entries.ts` | **零改动**；`NEW_ENTRY_RE`、`SOURCE_RE`、500 字符上限、40 条配额、tombstone 逻辑全部原样 |
| 旧计划/旧快照 | `requireRedProof`、`redProof` 缺席 = 不要求/无红证 |

### 4.6 失败路径

| 场景 | 行为 |
|---|---|
| 非法 `run`（缺 runId / tasks 空 / evidence 缺字段） | 空观察，不抛 |
| ledger 不可读/不可写 | 读失败→空账本继续；写失败→抛给 `recordRunMemory` 外层，fail-open 且 `memorySunkAt` 不写，下次重试收敛（§4.4） |
| 配额满 | 延迟晋升，候选保留；不淘汰 P0、不新增 P0 以外的等级 |
| 同日多 run、同 run 多任务 | 日期集合去重，只记一个日期；证据以最近一次为准 |
| 命令被改写 / 测试改名 | 新指纹、重新计数（保守） |
| 尾注被截断/手改坏 | 解析失败 = 未托管，不抛 |
| 并发两个 `recordRunMemory` | 都在 `saveState` 串行路径内（现有 run 锁/单线程状态机）；文件写入顺序保证重试收敛；无跨进程并发前提（与现有记忆写一致） |

### 4.7 测试矩阵（`test/r72-promote-core.test.ts` / `r72-promote-transition.test.ts` / `r72-promote-bridge.test.ts` / `r72-compat.test.ts`）

| # | 用例 | 期望 |
|---|---|---|
| P1 | 归一命令：前导空白/NFKC/`cd /abs && pnpm test`/`pnpm run test` | 同指纹 |
| P2 | 同指纹在 3 个不同本地日期（`2026-12-14/15/16`）各 1 次 | 生成 1 条 project `pitfalls.md` P0，`source='系统/晋升'`，ledger 删该候选 |
| P3 | 同一日期 3 个 run / 同 run 3 个任务 | `dates.length===1`，不晋升 |
| P4 | 只有 2 个不同日期 | 候选保留，无条目 |
| P5 | 同命令两个不同失败测试名 | 两个指纹、各自计数（TAP：`not ok 1 - a`；spec：`✖ b`） |
| P6 | `exitCode===0` / `exitCode===null`（无超时文案） | 绿不计失败 / 计 `signal`；有超时文案记 `timeout` |
| P7 | 同 run 多次 `saveState`；绕过 `memorySunkAt` 重放同 run | 条目/候选/计数都不变（幂等） |
| P8 | 重复命中已有晋升条目 | 原地更新同一条目（数量不变），`revisions+1`，`hash` 变化，`seen`/`共` 更新 |
| P9 | 晋升后条目 `state=reclaimed` 再命中 | 回到 `P0/active`，无 `reclaimedAt`，事件 `revived` |
| P10 | 40 条全 P0 时达到第三次 | 不生成第 41 条、不淘汰 P0、候选仍在、`quota-deferred`；腾出一条后再命中 → 晋升成功 |
| P11 | 39 条（含 P1/P2）+ 晋升 | 由 `evictForInsert` 淘汰 P2→P1，P0 不动，总数 40 |
| P12 | 尾注编解码往返、最坏长度 | `composePromotedText` ≤ 500；`decode → encode` 稳定；含 `｜〕` 值被清洗 |
| P13 | 手写/来源为 `系统` 但带同形尾注 | 未托管；晋升不匹配、GC 不动 |
| P14 | 绿同命令（terminated run，同一归一命令 `exitCode 0`） | 已晋升条目 `归=` 锁定；候选带 regression |
| P15 | 终态 `cancelled` 回执 | 不产生失败候选，不晋升 |
| P16 | `entries.ts` 原有新增/更新/淘汰/截断测试 | 全部照旧通过（未改） |
| P17 | `recordRunMemory` 重试：模拟 ledger 写抛错后再次 saveState | 第一次不写 `memorySunkAt`，第二次无重复条目/计数且 ledger 收敛 |
| P18 | 条目录入后 `parseEntryFile` 再解析 | 正文、来源、等级、修订号往返一致 |

---

## 5. 机制② 反假绿门禁（`requireRedProof`）

### 5.1 字段与透传（唯一形状来源为 `src/shared/types.ts`）

| 位置 | 改动 |
|---|---|
| `src/shared/types.ts:115 PlanTask` | `requireRedProof?: boolean`、`redProof?: RedProofEvidence`（推断放在 `evidence?` 附近） |
| `src/shared/types.ts:815 TaskDetailView` | 同两字段（视图投影，见 §5.4） |
| `src/shared/types.ts:1406 PanelAction receipt` | `redProof?: RedProofEvidence` |
| `src/host/plan/plan.ts:8-16 PlanDraftTask` | `requireRedProof?: boolean` |
| `plan.ts:39-53 buildPlan` | 仅 `=== true` 时写 `built.requireRedProof = true`（旧计划不出现该字段） |
| `plan.ts:198-207 extendPlan` 新任务 | 同上透传 |
| `plan.ts:345-420 revisePlan` | `requireRedProof` 参与 unchanged 比较（`===`，缺省按 false）；`patched` 保留/更新；带 id 且未给该字段时沿用 `existing.requireRedProof`；新任务同 extendPlan 透传 |
| `src/host/tools.ts:529-559 TASK_ITEM_SCHEMA` | 增加 `requireRedProof: { type:'boolean', description:'…先红证明…' }`（不放进 required） |
| `src/host/tools.ts:1092-1145 auto_team_receipt` | parameters 增加 `redProof: { type:'object', properties:{ command:{type:'string'}, exitCode:{type:['number','null']}, tail:{type:'string'}, at:{type:'number'} }, required:['command','exitCode','tail','at'], additionalProperties:false }`（`exitCode` 用可表达 null 的 schema 写法，按本仓既有 provider 兼容写法落地）；handler 末尾 `{ type:'receipt', taskId, note, plainSummary, redProof }` |
| `src/host/bridge.ts:166-175 ReceiptInput` | 增加 `redProof?: RedProofEvidence` |
| `src/host/team/dispatch.ts:1363 applyReceipt` 的 receipt 类型 | 增加 `redProof?: RedProofEvidence` |

`requireRedProof` 只认严格 `=== true`；`false`/缺省/其他值一律按未标注处理。`redProof` 动作字段透传原样（不校验形状），由 `applyReceipt` 判——单一判定点。

### 5.2 判定流（`src/host/team/dispatch.ts:1363 applyReceipt`）

```
applyReceipt(state, taskId, receipt, now = Date.now(), maxAttempts = MAX_ATTEMPTS)
  task = 找任务；若不存在 → 返回 state 不变（现有行为）
  // 1) 有效红证落盘（任何 verdict 都做）
  submitted = receipt.redProof
  if (submitted !== undefined && isValidRedProof(submitted, now)) {
     task.redProof = normalizeRedProof(submitted)      // 真值：任务上最后一份有效红证
  }
  // 2) 仅对“终判 done/review 且 requireRedProof===true”的收口验红证
  const rawVerdict = receipt.verdict
  const proofToCheck = submitted !== undefined ? submitted : task.redProof   // task.redProof 已含本次有效提交
  const rejection = (rawVerdict === 'done' || rawVerdict === 'review')
      ? redProofRejectionOf(task.requireRedProof, proofToCheck, now)
      : null
  // 3) 原 verdict 分支不动；仅 rejection !== null 时走 rework 分支
  if (rawVerdict === 'done' && !rejection)  → done
  if (rawVerdict === 'review' && !rejection) → review
  if (rawVerdict === 'failed')               → failed（既有 attempts+1）
  else /* rework 或 被拒的红证收口 */ {
     nextAttempts = (task.attempts ?? 0) + 1
     giveUp = nextAttempts >= limit
     body = rejection ? `先红证明未通过：${redProofRejectText(rejection, taskId)}` : 既有门禁失败文案
     // 被拒时 evidence = receipt.evidence ?? task.evidence（bridge 传入本次绿门禁证据，保留）
     status = giveUp ? 'failed' : 'rework'
     // attempts / review / silentFinish 清空 / plainSummary 等完全复用既有 rework 分支
  }
  // 4) 既有 appendMessage：证据后缀沿用 `${body}｜证据：exit=${evidence.exitCode ?? 'null'} ${evidence.tail}`；
  //    被拒时证据中会有 exit=0（门禁通过）——不影响，body 已明确是红证未通过
```

- **两处入口一致**：`bridge.ts:3292`（正常回执）、`:3094`（悬空 gate 兜底）、`:3434`（reviewTask pass 时 `verdict:'done'` 不经过此验——review 任务的收口 `review→done` 用 `receipt.verdict === 'done'` 且 `task.redProof` 已是有效红证则过；没有则拒并转 rework）。`applyReceipt` 是唯一把关点。
- **bridge 门禁前落盘**：`bridge.ts:3235-3245` 收到回执后，若 `action.redProof` 有效（`isValidRedProof`）则进入 `gate` 态时 `withTask(..., t => ({ ...t, redProof: normalizeRedProof(action.redProof) }))` 并 `saveState`；无效/缺失不写。这样悬空 gate 兜底（`:3094`）走 `applyReceipt(..., {verdict, evidence})` 时不带 `redProof` 仍能凭 `task.redProof` 通过。
- **bridge 通知/消息分支（`:3300-3335`）**：在 `outcome.ok` 且原终判为 `done`/`review` 时用同一个纯函数预判：
  ```
  const redRejection = redProofRejectionOf(task.requireRedProof, action.redProof !== undefined ? action.redProof : task.redProof, now())
  ```
  `redRejection !== null` 时：
  - 不调用 `sendMessage(..., '门禁未通过（退出码 0）…')` 的既有文案；改为发送 `先红证明未通过：${redProofRejectText(redRejection, taskId)}\n请补齐红证后重新回执（不要重跑门禁前就删掉失败证据）。`
  - notices 追加 `{ level:'warn', text:`先红证明未通过：任务 ${taskId} 转返工（第 ${attempts} 次）：${redProofRejectText(redRejection, taskId)}` }`（giveUp 时用「返工次数用尽转人工」既有通知通道 + 本原因）；
  - 任务终态通知（task-terminal）按 `applyReceipt` 返回后的真实状态触发（rework/failed，不推 done 通知）。
  - 文案与状态一致性由同一函数保证；bridge 不写状态。
- 未标注任务：`rawVerdict` 路径逐字不变；即便带了 `redProof` 也只在有效时落盘 `task.redProof`，不影响 verdict/attempts/通知。

### 5.3 可见文案（`redProofRejectText` 固定模板）

```
missing      先红证明缺失：任务 ${taskId} 标记了 requireRedProof，本次回执未带 redProof，且任务上没有已记录的有效红证。请在没有修复的代码上运行新测试并让退出码非 0，把 {command, exitCode, tail, at} 一起提交。
not-object   redProof 不是对象。
bad-command  redProof.command 为空或超过 2000 字符。
bad-exit-code  redProof.exitCode 必须是非 0 数字（当前 ${描述}；0、null、超时都不算先红）。
bad-tail     redProof.tail 不是字符串或超过 4000 字符。
bad-at       redProof.at 不是有效的毫秒时间戳。
future-at    redProof.at 晚于当前时间 5 分钟以上，不能当作已发生的证据。
```

`描述` 只用固定枚举（`空/0/字符串/null/非有限数`），不回显攻击性大字段。

### 5.4 落盘、快照与 UI

```
PlanTask.redProof (state JSON) → library.ts:465 taskDetailOf 投影 TaskDetailView.redProof/requireRedProof
  → GET /api/auto-team/snapshot 的 tasks[]（taskDetailOf）
  → client/viewmodel.ts:2507 TaskDetailPanelView.requireRedProof? / redProof?: { command; exitText; exitOk; tail; atText }
  → client/views/TaskTable.tsx 详情区渲染
```

- `library.ts taskDetailOf`：`if (task.requireRedProof === true) detail.requireRedProof = true`；`if (task.redProof) detail.redProof = { ...task.redProof }`（深拷贝四字段，防旧快照缺字段）。
- `viewmodel.ts TaskDetailPanelView` 增加 `requireRedProof?: boolean`、`redProof?: { command: string; exitText: string; exitOk: boolean; tail: string; atText: string }`；`tail` 复用现有 `tailLines(evidence.tail, 6)` 口径；`exitText` = ``退出码 ${exitCode ?? 'null'}``；`exitOk` = `exitCode === 0`；`atText` 与门禁证据的时间格式一致；`taskDetailOf` 仅当 `task.redProof` 存在时填 `panel.redProof`，仅当 `task.requireRedProof === true` 时填 `panel.requireRedProof`（缺席不补默认值）。
- `TaskTable.tsx`（详情 `<dl>` 内，紧跟 `data-gate-evidence` 之后，与 `data-detail-*` 并列）：
  ```tsx
  {panel.requireRedProof || panel.redProof ? (
    <dd data-detail-red-proof data-red-proof-missing={panel.requireRedProof && !panel.redProof ? 'true' : 'false'}>
      {panel.redProof ? (<>
        <span data-red-proof-exit data-exit-ok={String(panel.redProof.exitOk)}>{panel.redProof.exitText}</span>
        <code data-red-proof-command>{panel.redProof.command}</code>
        <pre data-red-proof-tail>{panel.redProof.tail}</pre>
        <span data-red-proof-at>{panel.redProof.atText}</span>
      </>) : <span data-red-proof-missing>未提交先红证明</span>}
    </dd>
  ) : null}
  ```
  不新增 CSS 钩子/字号声明（使用既有详情样式）；若确需样式，只允许宿主 token + `font: var(--dsw-font-xs-13, …)`。
- 旧快照：`requireRedProof`/`redProof` 缺席 → 该行不渲染，行为与现在一致。

### 5.5 兼容与测试矩阵（`test/r72-red-proof-contract.test.ts` / `r72-red-proof-gate.test.ts` / `r72-red-proof-ui.test.ts`）

| # | 用例 | 期望 |
|---|---|---|
| R1 | `redProofRejectionOf` 表驱动：valid / missing / 0 / null / NaN / 字符串 exitCode / 空 command / 超长 command / 非字符串 tail / at≤0 / at 未来 6 分钟 / 数组 | 逐项拒绝码；`requireRedProof=false` 永远 `null` |
| R2 | `auto_team_plan` 与 `auto_team_add_tasks` 传 `requireRedProof:true` | 落盘 `PlanTask.requireRedProof === true`；不传则字段缺席 |
| R3 | `extendPlan` 追加带标记任务；`revisePlan` 修改/保持标记（含 `unchanged` 判定） | 透传正确、未改其他字段时不误报变更 |
| R4 | `applyReceipt`：requireRedProof 任务 `done` 无红证 | 返回 rework 或（attempts 达上限）failed；`attempts` 恰 +1；消息正文含 `先红证明未通过` 与 `missing` 文案 |
| R5 | 同上但 `redProof:{command:'node --test test/x.test.ts', exitCode:1, tail:'not ok 1 - x', at:now-1000}` | `done`，`task.redProof` 深等于归一后的提交值 |
| R6 | 仅 `task.redProof` 已有有效红证、本次回执未带 | 允许收口（任务级红证，回退 R1） |
| R7 | 本次带 `exitCode:0` 且任务早有有效红证 | 拒绝（本次提交优先，不回退），`task.redProof` 保留旧有效值（无效不覆盖） |
| R8 | `requireRedProof` 未标任务 veredict done/review 无红证、或带无效红证 | 行为与原测试逐字一致（不增 attempts、不改文案） |
| R9 | 正常回执 + 有效红证但门禁退出码非 0 | 仍走既有门禁失败 rework，`task.redProof` 可见 |
| R10 | 悬空 gate 兜底路径（`:3094`）与 `reviewTask` 路径 | 缺红证 → rework（applyReceipt 一处兜住）；有 `task.redProof` → 正常收口 |
| R11 | bridge 回执分支：`gate` 态落盘含有效 `task.redProof`；无效不写 | 断言 `saveState` 中间态与最终态 |
| R12 | bridge 通知：红证拒绝时 `notices` 含原因、发出成员消息为新文案且不含「门禁未通过（退出码 0）」 | 断言 notices 数组与 `deps.sendMessage` 调用参数 |
| R13 | tools handler：receipt 入参带 `redProof` 透传到 `bridge.act` | 断言捕获的 action 对象 |
| R14 | `taskDetailOf`（host library）投影 `requireRedProof/redProof`，缺席不出现该字段 | deep equal |
| R15 | client `taskDetailOf` 生成 `panel.redProof` 四字段；`TaskTable` 渲染 `data-detail-red-proof`、`data-red-proof-exit/command/tail/at`；缺红证且 require → `data-red-proof-missing` | 静态 JSX 断言 + 渲染字符串断言 |
| R16 | 旧快照（无新字段）渲染 | 不出现 `data-detail-red-proof`，无异常 |

### 5.6 自知局限（必须写进代码注释与 QA 报告）

1. 主机只校验形状与时间，**不重跑红证命令**；无法证明命令确实执行、输出确实来自该命令。恶意成员可以伪造 `exitCode:1` 与 tail。
2. 没有代码状态快照证明红证产生于「修复前」；`at` 只能防未来时间，不能防事后补写一个早于修复的 `at`。
3. `exitCode` 非 0 可能是任意失败（语法错、环境错），不等于「新测试因缺陷而失败」；测试是否新增/是否真的先红不在自动判定内。
4. 任务级红证（回退 `task.redProof`）意味着同一任务早先提交过的有效红证可复用于后续收口。
5. `review` 转待人工验收后，人工通过（`reviewTask`）时 `applyReceipt(done)` 会用 `task.redProof` 复核；人工若绕过状态机直接改状态不在防护范围。
6. 计划修订若把 `requireRedProof` 从 true 改 false 会解除要求（`revisePlan` 允许，属队长/用户显式动作）。

---

## 6. 机制③ 约束回收（`src/host/memory/gc.ts`）

### 6.1 规则（只动「自动晋升且仍 active 的 P0」）

```
候选（必须全部成立，AND）：
  entry.track === 'project' && entry.file === 'pitfalls.md' && entry.canonical && !entry.superseded
  && entry.level === 'P0'
  && entry.source === PROMOTE_SOURCE ('系统/晋升')
  && decodePromoteTail(entry.text) !== null
  && meta.state === 'active'
  && meta.regression === undefined
  && meta.seen.length > 0
  && dayDiff(meta.seen[meta.seen.length - 1], localDateOf(at)) >= idleDays
到期动作（原地降级，不删除）：
  level = 'P1'；meta.state = 'reclaimed'；meta.reclaimedAt = localDateOf(at)
  text = composePromotedText(规则正文, 新 meta)；hash = entryHash(text)；revisions = entry.revisions + 1
  at / source / topic / 文件 不变；条目仍在 pitfalls.md，仍可注入（P1 低优先级）、仍可检索、仍可人工升级
```

- 阈值常量：`export const GC_IDLE_DAYS = 30`（可经参数 `idleDays` 覆盖供测试）；「连续 N 天未复发」= 最近见到日期与今天（宿主本地日期）的日历天数差 `>= idleDays`。
- 锁定：`meta.regression` 存在（有配对回归测试：同归一命令后来绿过，见 §4.4 步骤 3）→ **永不回收**，只能人工处理。
- 手写 / 来源不是 `系统/晋升` / 无尾注 / `canonical=false` / `superseded`（在作废区）→ 一律不动，任何年龄都不动。
- 幂等：降级后 `level==='P1'`、`state==='reclaimed'` 均不满足候选条件 → 第二次 `reclaimDue` 返回 `changed:false`。可逆：晋升命中（`transitionPromote`）或人工把等级改回 P0 并去掉尾注（接管）都行；`reclaimed` 条目下一次失败命中自动回到 P0/active。
- 不删除、不写 tombstone、不占/释放配额（P0→P1 条数不变）。
- 与 `curate.ts` 纪律关系：`curate.ts:1-16`「只补不改」只约束旧流水：GC **不读旧流水、不写 curate、不 supersede、不删除**；它只对带本机制尾注的托管条目做状态机降级，走 `writeMemoryFile` 同一写入路径；`curate.ts` 零改动。

### 6.2 纯函数契约

```ts
export const GC_IDLE_DAYS = 30
export interface GcReclaimed { fingerprint: string; file: string; from: 'P0'; to: 'P1'; date: string }
export interface GcResult { entries: ParsedEntry[]; changed: boolean; reclaimed: GcReclaimed[] }
export function dayDiff(fromDate: string, toDate: string): number     // YYYY-MM-DD → 日历天数差（UTC 解析）
export function gcDueAt(meta: PromoteMeta, at: number, idleDays?: number): boolean
export function reclaimDue(
  entries: readonly ParsedEntry[],
  opts: { at: number; idleDays?: number },
): GcResult                                                          // 不抛；非法日期/空 seen → 不动
```

### 6.3 触发入口

`bridge.ts recordRunMemory` 内、`transitionPromote` 之后（§4.4 写入顺序第 6 步），每次终态（`terminated`/`cancelled`）都执行；`now = state.finishedAt ?? Date.now()`；`idleDays = GC_IDLE_DAYS`。只有 `changed` 才写 `pitfalls.md`；`memorySunkAt` 幂等键与现有流程共用。不改 `bridge.ts:807-860` 之外的任何调用点，不新增定时器/后台任务。

### 6.4 测试矩阵（`test/r72-memory-gc.test.ts`）

| # | 用例 | 期望 |
|---|---|---|
| G1 | 晋升后 `last seen + 29 天` | 不动 |
| G2 | `last seen + 30 天`（恰好） | 降 P1，`态=reclaimed`、`收=<today>`，`revisions+1`，规则正文不变 |
| G3 | 同一天再跑 `reclaimDue` | `changed:false`（幂等） |
| G4 | 手写 P0 / 来源不是 `系统/晋升` 的 P0（即使 text 带尾注）/ 无尾注 / canonical=false / superseded | 全部不动（即使 1000 天） |
| G5 | `meta.regression` 存在 | 永不回收（即使 1000 天） |
| G6 | 降级后再次失败命中（`transitionPromote`） | 升回 P0/active，无 `reclaimedAt`，`seenCount+1`，事件 `revived` |
| G7 | 降级后 `writeMemoryFile` 往返 | 文件里是 `[P1] …（来源：系统/晋升 …）`，尾注可解析 |
| G8 | 条目 `seen=[]`、非法日期 | 不动，不抛 |
| G9 | `recordRunMemory` 在 `terminated` 与 `cancelled` 终态都调用 GC；`memorySunkAt` 已存在时不重复 | 断言条目变化与调用次数 |
| G10 | `curate.ts` 文件与既有 `memory-r23-curate.test.ts` | 未改动、原测试全绿 |
| G11 | `GC_IDLE_DAYS === 30`、`PROMOTE_THRESHOLD_DAYS === 3` | 常量锁定 |

---

## 7. 真机 smoke：`scripts/real-host-smoke.mjs`

依据：`docs/teamflow/architecture/REAL-HOST-VERIFY.md`（以该文件为准，脚本只是把步骤固化；冲突时以该文档为准并回改脚本）。**只有队长主 agent 执行真实运行（`--execute`），成员只跑 `--help`、`--dry-run`、静态检查与单元测试（单元测试用 fake deps，不启动宿主、不连网）。**

### 7.1 CLI 契约

```text
node scripts/real-host-smoke.mjs [--help] [--dry-run] [--execute]
  --help      打印用法与退出码表，exit 0；不读环境、不写盘、不启动进程
  --dry-run   缺省模式（不传参数等同 --dry-run）；只读环境检查 + 打印编号步骤清单；exit 0 或 3
  --execute   真实执行开关；不传则不启动宿主。--execute 与 --dry-run 同给 → exit 2
  其他参数/位置参数 → exit 2，stderr 打用法提示；不产生副作用
```

`--dry-run` 检查项（全部只读）：`node` 版本与当前平台可定位宿主应用二进制、`$HOME/.dsh/profiles/desktop` 存在、`<repo>` 可解析、`src/` 与 `docs/teamflow/architecture/REAL-HOST-VERIFY.md` 存在、端口 51890 当前未被占用（只读探测：`net.connect(127.0.0.1:51890)`，不 `listen`）、目标隔离目录不预建（只计划）。输出必须包含：`mode: dry-run (no side effects)`、每项 `[ok]`/`[would]`、编号步骤清单（安装/克隆 profile、隔离环境、启动、就绪探测、断言、收尾清理），并在清单中出现字面量 `51890`、`HOME`、`DSH_HOME`、`克隆`、`profile`、`--execute`、`~/.dsh`。

`--dry-run` 禁止：任何 `writeFile/mkdir/cp/rm`、任何 `spawn/exec`、任何对宿主的启动、任何 `fetch`/HTTP、任何环境变量 `HOME`/`DSH_HOME` 改写。只允许 `fs.stat/access/readdir`、`net.connect` 只读端口探测与 stdout 输出。测试用临时 `HOME` 快照对比断言零写入。

### 7.2 `--execute` 步骤（写死，不可被参数覆盖）

1. **前置拒绝**（任一不满足 → exit 3，尚未写任何隔离目录）：真实 `$HOME` 与 `$HOME/.dsh/profiles/desktop` 存在；仓库路径可解析；端口 51890 空闲；隔离根尚未存在。
2. **隔离根**：`iso = fs.mkdtempSync(path.join(os.tmpdir(), 'r72-real-host-'))`；记下 `realHome = os.homedir()`（父进程真实 HOME），子进程环境固定 `HOME = iso`、`DSH_HOME = iso`（REAL-HOST-VERIFY §3.1：**两者都必须设**，只设 `HOME` 仍会落到真实 `~/.dsh`）。
3. **严格克隆 profile**：把真实 `$HOME/.dsh/profiles/desktop` 复制到 `<iso>/profiles/desktop`（`cp -a`，约 460M/10s）；在克隆 profile 内安装当前仓库 `file:<repo>` 并同步 `dsh.profile.bundles`（只写 `<iso>` 内，绝不 touch 真实 `~/.dsh`）；`<iso>` 下不复制真实 `auto-team` 数据目录（若 profile 内带 `auto-team` 配置/数据则排除，确保孤立）。
4. **记录真实记忆指纹**：对真实 `$HOME/.dsh/auto-team` 做只读递归 sha256 摘要（不存在记 `absent`），收尾比对，必须不变。
5. **启动宿主**（子进程 cwd = `<iso>`，env 仅替换 HOME/DSH_HOME，不继承父进程的 DSH 相关覆盖）：`ELECTRON_RUN_AS_NODE=1` + 宿主二进制 + `.../app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js --profile <克隆别名> --no-open --port 51890`。
6. **就绪**：从 stdout/stderr 收集带 token 的 URL（超时 60s，轮询 `127.0.0.1:51890` 只读），不硬编码 cookie。
7. **断言**（任一失败 → 收集后 exit 1）：日志**不得**出现 `dsh: warning: N entry did not activate`、`cannot get property "<service>" without inject`；用 cookie 请求 `http://127.0.0.1:51890/api/auto-team/snapshot?sessionId=…` 返回 200 且 `roles` 存在；插件面板路由可取得；本次 smoke 的插件能力探针按 REAL-HOST-VERIFY 逐项检查（具体清单由 s10 按该文档固化）。
8. **收尾（无论断言成败都执行）**：SIGTERM 子进程并等待退出（≤10s，超时 SIGKILL）；确认 51890 不再监听、`pgrep` 无该进程；再次计算真实记忆指纹必须与第 4 步相同；`rm -rf <iso>`（仅删 mkdtemp 返回值且 realpath 在 `os.tmpdir()` 内、不等于 `realHome`）；打印结果。
9. 全程 `--execute` 不允许任何 `--home`/`--port`/`--profile-dir` 覆写参数（没有这些参数），端口与隔离策略写死。

### 7.3 退出码语义

| 码 | 含义 | 副作用 |
|---|---|---|
| 0 | `--help` 成功 / `--dry-run` 检查通过 / `--execute` 全部断言通过且清理完成 | help/dry-run：无；execute：仅临时 iso 内，已清理 |
| 1 | 宿主已启动但断言失败（日志告警、快照 200/roles、能力探针不符） | 已清理 |
| 2 | 用法错误（未知参数、`--execute` 与 `--dry-run` 同给、`--execute` 缺必要开关条件） | 无 |
| 3 | 前置拒绝（组件不存在、profile 缺失、51890 被占用、隔离根不安全） | 无（未建隔离目录或已清理空目录） |
| 4 | 宿主启动失败或 60s 内未就绪 | 已清理 |
| 5 | 收尾残留（进程杀不掉、51890 仍监听、真实 `~/.dsh/auto-team` 指纹变化） | 打印需人工处理线索；不静默成功 |

输出格式：每个检查一行 `[ok]/[FAIL] <name>: <detail>`；末行 `[r72-smoke] PASS`（0）或 `[r72-smoke] FAIL code=<n> <一句话>`（stderr）。不打印 cookie/token 到 stdout 持久文件。

### 7.4 `package.json`

```jsonc
"scripts": {
  // 既有 scripts 不动；新增：
  "smoke": "node scripts/real-host-smoke.mjs --dry-run",          // 安全缺省：只校验+打印清单
  "smoke:real": "node scripts/real-host-smoke.mjs --execute"      // 仅队长主 agent 手工执行
}
```

### 7.5 可测性

`scripts/real-host-smoke.mjs` 导出 `main(argv, deps)`（`deps` 注入 `fs/stat/realdir`、`spawnHost`、`connectPort`、`now/sleep`、`stdout/stderr`），并在 `import.meta.url === pathToFileURL(process.argv[1]).href` 时 `process.exitCode = main(process.argv.slice(2), realDeps)`。这样单测可以 fake 宿主进程验证退出码矩阵、环境变量（HOME/DSH_HOME=iso）与清理顺序，而不真的启动宿主。

### 7.6 测试矩阵（`test/r72-real-host-smoke.test.ts`，不启动真宿主）

| # | 用例 | 期望 |
|---|---|---|
| S1 | `--help` | exit 0，含退出码表与 `--dry-run/--execute`；无写盘/无 spawn（fake deps 计数为 0） |
| S2 | `--dry-run`（临时 HOME fixture） | exit 0；输出含 `mode: dry-run (no side effects)`、步骤含 `51890`/`克隆`/`HOME`/`DSH_HOME`/`~/.dsh`/`--execute`；fixture 目录前后完全一致 |
| S3 | 未知参数 / `--execute --dry-run` | exit 2，无副作用 |
| S4 | `--execute` 前置：HOME 无 profile、51890 被占（fixture listener）、真实 pem 不存在 | exit 3，未 spawn、未建 iso |
| S5 | fake 宿主输出 `entry did not activate` | exit 1，已清理 |
| S6 | fake 宿主 URL 不含 token / 60s 不就绪 | exit 4，已清理 |
| S7 | fake 宿主不退出 / 端口释放失败 | exit 5，打印残留线索 |
| S8 | 成功路径：fake 宿主返回快照 200 带 roles | exit 0；子进程 env `HOME===DSH_HOME===iso`、iso 以 `os.tmpdir()` 为前缀、最终被删除；真实 `~/.dsh/auto-team` 指纹前后相同 |
| S9 | `--execute` 没有任何覆盖端口/目录的参数 | 传 `--port 1234` 等 → exit 2 |
| S10 | `package.json` `scripts.smoke` | 精确等于 `node scripts/real-host-smoke.mjs --dry-run`；`smoke:real` 含 `--execute` |
| S11 | 真机运行 | **仅队长**按 REAL-HOST-VERIFY 执行 `node scripts/real-host-smoke.mjs --execute` 并在 QA 报告贴退出码与输出尾部（成员不跑） |

---

## 8. 选型对比与放弃原因

| 决策 | 候选 | 取舍理由 / 放弃原因 |
|---|---|---|
| 晋升元数据放哪 | A 改 `entries.ts` 增加 `seen` 字段与格式；B 文本末尾尾注（选 B）；C 另建 md 文件 | A 破坏 100% 旧解析往返且改解析器；C 会与条目 ID/注入/策展/界面复制产生两面真值（条目与附加文件都能被判为真）。B 单点真值在条目正文：`parseEntryFile`/注入/策展/ID/渲染原样，尾注只是 text 的一部分；`validateDraft` 的 500 字符上限用上限预算保证。 |
| 晋升前候选放哪 | A `RunState` 字段；B 项目记忆目录点文件 `.promote-ledger.json`（选 B） | A 把跨 run 累计写进每个会话状态，状态复位/克隆/多 workspace 会分裂；B 与项目记忆同生命周期、`listMemoryViews` 跳过点文件所以不注入/不显示/不占配额、`curate` 看不到。 |
| 晋升后候选保留 | 晋升成功后保留 ledger 候选；成功后删除（选删） | 保留=同一事实两处真值，条目与 ledger 各自累计日期必然漂移。晋升成功即 ledger 删除，条目尾注为唯一真值。 |
| P0 何时出现 | 自动草稿可在任意时刻升 P0；仅「晋升产物」可为 P0（选后者） | `auto.ts` 永不产生 P0 的既有不变量必须保留；把 P0 权限收进 `transitionPromote` 的单一出口。 |
| 配额满 | 淘汰手写 P0 / 扩容 / 延迟晋升（选延迟晋升） | P0 永不淘汰是 `entries.ts` 既有承诺；扩容会让 40 条上限形同虚设；延迟晋升不丢证据、不新增用户打扰，下一次失败命中自动重试。 |
| 指纹含什么 | 仅命令归一；仅失败测试名；命令归一 + 测试名/错误类别（选后者） | 仅命令会把「同命令不同测试」误合；仅测试名会跨不同门禁误合。 |
| 三振计次来源 | 读历史 run 文件/消息流水；只读本次终态 run 的 task.evidence（选后者） | 读流水需解析消息文本、与状态两份真值、并重算历史 run；终态状态快照是唯一已有真值。代价见 §8.1。 |
| 回收动作 | 删除；写 tombstone；降级 P1 保留尾注（选降级） | 删除不可逆且破坏既有条目；tombstone 进「已作废」后不再注入，相当于软删除且与 supersede 语义混用；降级 P1 保留可检索/可人工升级、复发自动回 P0。 |
| 回收触发 | 新定时器/后台任务；`recordRunMemory` 内（选后者） | 无新增进程/定时器；终态写入已是单点入口、幂等键共用；不碰 `curate.ts`。 |
| 红证判定位置 | tools handler；bridge 通知分支；`applyReceipt`（选 `applyReceipt`） | 只有 `applyReceipt` 一个状态写入点；`tools` 只透传；bridge 只做文案，因此悬空 gate 兜底与 reviewTask 路径自动覆盖。 |
| 红证字段形状 | 复用 `GateEvidence`；新 `RedProofEvidence` | `GateEvidence` 多出 `taskId/artifacts` 且语义是门禁结果，混用会让「红证」被当成「门禁通过证据」；新类型最小四字段。 |
| smoke 默认模式 | 默认真跑；默认 dry-run、`--execute` 才跑（选后者） | 误跑真机是最高风险；`pnpm smoke` 必须零副作用；真跑只给主 agent 显式开关。 |

### 8.1 三振「只读终态最后一条证据」的代价（自知局限）

- 一次 run 里失败后又被修复为绿的任务，终态 `task.evidence` 是绿，不会计入失败日期；因此「跨 3 天复发但每次当日都已修好」不会被判三振。这是刻意的：不以过程日志为第二真值。
- 终态被取消的 run 不计失败（`cancelled` 仍触发 GC 与孤儿候选收敛）。
- 只在 `terminated` run 的最终快照上计次，`exitCode === null` 视为失败信号（`timeout`/`signal`），可能把超时/环境取消计入某类指纹；类别由 tail 关键词启发式决定，可能误分类——误分类只会影响显示类别与指纹拆分（更保守，不会把不同失败误合）。
- 仅项目轨 `pitfalls.md`；公共轨不晋升；不提供手工触发补计历史 run 的入口（`memorySunkAt` 缺失的历史终态 run 会在下次 `saveState` 被算一次，不是回填算法）。

---

## 9. 改动文件清单

**新增**
- `src/shared/red-proof.ts`
- `src/host/memory/promote.ts`
- `src/host/memory/gc.ts`
- `scripts/real-host-smoke.mjs`
- 测试：`test/r72-red-proof-contract.test.ts`、`test/r72-red-proof-gate.test.ts`、`test/r72-red-proof-ui.test.ts`、`test/r72-promote-core.test.ts`、`test/r72-promote-transition.test.ts`、`test/r72-promote-bridge.test.ts`、`test/r72-memory-gc.test.ts`、`test/r72-compat.test.ts`、`test/r72-real-host-smoke.test.ts`

**修改**
- `src/shared/types.ts`（`PlanTask` / `TaskDetailView` / receipt `PanelAction` + `RedProofEvidence`）
- `src/host/tools.ts`（`TASK_ITEM_SCHEMA`、`auto_team_receipt` schema 与 handler 透传）
- `src/host/plan/plan.ts`（`PlanDraftTask`、`buildPlan`、`extendPlan`、`revisePlan` 透传）
- `src/host/bridge.ts`（`ReceiptInput.redProof`；回执分支门禁前落盘有效红证、通知/消息文案分支；`recordRunMemory` 接入 promote + gc + ledger 读写）
- `src/host/team/dispatch.ts`（`applyReceipt` 红证判定与落盘、收口分支）
- `src/host/memory/repo.ts`（`readPromoteLedger` / `writePromoteLedger`，仅点文件，不改 `listMemoryViews`）
- `src/host/library.ts`（`taskDetailOf` 投影红证字段）
- `src/client/viewmodel.ts`（`TaskDetailPanelView.redProof/requireRedProof` + `taskDetailOf`）
- `src/client/views/TaskTable.tsx`（`data-detail-red-proof` 渲染）
- `package.json`（`scripts.smoke`、`scripts.smoke:real`）

**明确不改**
- `src/host/memory/entries.ts`（语法/解析/写入/淘汰零改动）
- `src/host/memory/auto.ts`（自动草稿永不 P0）
- `src/host/memory/curate.ts`（只补不改纪律）
- `src/host/config.ts`（`ENTRIES_PER_FILE=40`、`MEMORY_ENTRY_TEXT_MAX=500`、`MAX_ATTEMPTS` 复用，不新增配置）
- `src/host/memory/inject.ts`、`store.ts`（新字段可选，无需迁移脚本/schema 版本号）

**迁移/回滚**
- 迁移：无需数据迁移脚本。新字段可选、ledger 懒创建、尾注只对新写入生效。旧条目、旧快照、旧计划、旧回执按 §4.5/§5.5 兼容。
- 回滚代码：旧版本忽略新字段（状态 JSON 中多余键随 `patchTask` 展开保留，无害）；旧版本把含尾注条目当普通正文展示/注入，不崩溃；GC 停止（规则留在 P0/P1，不会自动删）；ledger 点文件被旧代码忽略。无需回滚数据；若要彻底清理，人工删条目尾注（变未托管）或删 `.promote-ledger.json` 即可，不删任何用户条目。
- 回滚单元测试：R16、P16、G10 在回滚后必须仍绿。

---

## 10. s2–s12 拆分与每步验收命令

依赖：s2 →（s3、s4）；s5 → s6 →（s7、s8）；s9 依赖 s2–s8；s10 独立可并行；s11 依赖 s2–s10；s12 依赖 s11。每步只改自己文件清单，写域互不重叠（s3/s4 都改 `src/client` 与 host 不同文件；s4 只改 `library.ts`/`viewmodel.ts`/`TaskTable.tsx`；s2 改 `types.ts`/`plan.ts`/`tools.ts` schema 部分，s3 改 `dispatch.ts`/`bridge.ts`/`tools.ts` handler 部分 → 为避免同文件并行，s3 在 s2 完成后做，s4 在 s2 完成后做且不与 s3 同文件，s2 中 `tools.ts` 的 schema 改动与 s3 的 handler 改动分属不同 hunk，串行执行）。

| 步 | 内容（≤3 文件/卡，>3 拆到子任务） | 验收命令（实际执行，退出码 0） |
|---|---|---|
| **s2** | 契约与透传：`types.ts`（`RedProofEvidence`、三处字段）、`src/shared/red-proof.ts`、`plan.ts` 三路径透传、`tools.ts` `TASK_ITEM_SCHEMA` 加 `requireRedProof` | `pnpm typecheck && node --test test/r72-red-proof-contract.test.ts` |
| **s3** | 执行与落盘：`dispatch.ts applyReceipt` 红证判定/落盘/收口；`bridge.ts` `ReceiptInput`、回执分支门禁前落盘有效红证、通知/消息分支；`tools.ts` `auto_team_receipt` schema + handler 透传 | `pnpm typecheck && node --test test/r72-red-proof-gate.test.ts test/r72-red-proof-contract.test.ts` |
| **s4** | 面板展示：`library.ts` 投影、`viewmodel.ts` 视图模型、`TaskTable.tsx` `data-detail-red-proof` | `pnpm typecheck && node --test test/r72-red-proof-ui.test.ts` |
| **s5** | 纯核心：`promote.ts` 归一/失败信号/指纹/本地日期/尾注编解码/ledger 编解码（不含 transition） | `pnpm typecheck && node --test test/r72-promote-core.test.ts` |
| **s6** | 纯迁移：`promote.ts transitionPromote` + `runObservationOf`；`repo.ts` `readPromoteLedger/writePromoteLedger`（点文件读写，不动 listMemoryViews） | `pnpm typecheck && node --test test/r72-promote-transition.test.ts test/r72-promote-core.test.ts` |
| **s7** | 接线：`bridge.ts recordRunMemory`（草稿→transitionPromote→写条目→写 ledger；fail-open/幂等键不写） | `pnpm typecheck && node --test test/r72-promote-bridge.test.ts test/memory-r23-auto.test.ts` |
| **s8** | 回收：`gc.ts` 纯模块 + `bridge.ts recordRunMemory` 在 promote 之后调用 `reclaimDue`（只写 changed 的 pitfalls） | `pnpm typecheck && node --test test/r72-memory-gc.test.ts test/r72-promote-bridge.test.ts test/memory-r23-curate.test.ts` |
| **s9** | 兼容与回归加固：`test/r72-compat.test.ts`（旧条目无尾注、旧 ledger、手写 P0、quota 满、旧快照/旧计划、R16/P16/G10），必要时只改测试不改实现（若实现缺口→打回对应步骤） | `pnpm typecheck && node --test test/r72-compat.test.ts test/r45-auto-receipt.test.ts test/client-ui.test.ts test/memory-r23-auto.test.ts` |
| **s10** | smoke 脚本与脚本名：`scripts/real-host-smoke.mjs`（`main(argv,deps)`、`--help/--dry-run/--execute`、退出码 0–5、隔离与清理）、`package.json` 加 `smoke`/`smoke:real`、`test/r72-real-host-smoke.test.ts`（全部 fake deps，不启真宿主） | `pnpm typecheck && node --test test/r72-real-host-smoke.test.ts && node scripts/real-host-smoke.mjs --help >/dev/null && node scripts/real-host-smoke.mjs --dry-run >/dev/null` |
| **s11** | 总门禁与变异自检：全量 `pnpm typecheck && pnpm test && pnpm build && node --input-type=module -e "await import('./lib/index.js')" && node --input-type=module -e "await import('./lib/client.js')" && npm pack --dry-run`；逐条执行 §12 变异自检并记录结果；补 `docs/teamflow/architecture/ARCHITECTURE.md` 未完成清单（如需） | 上述命令退出码全 0；变异自检记录写入 QA 报告 |
| **s12** | 真机 smoke（**仅队长主 agent**）：`node scripts/real-host-smoke.mjs --execute`，把退出码、`[r72-smoke] PASS/FAIL` 输出尾部、真实 `~/.dsh/auto-team` 指纹前后一致、端口/进程清理结果写入 QA/验收报告；成员不执行 | 退出码 0；日志无 `entry did not activate`；报告落盘 `docs/teamflow/2026-12-16-r72-evolution-loop/` |

收尾全量门禁（只跑一次）：
```bash
pnpm typecheck && pnpm test && pnpm build \
  && node --input-type=module -e "await import('./lib/index.js')" \
  && node --input-type=module -e "await import('./lib/client.js')" \
  && npm pack --dry-run
```

---

## 11. 改回错误实现会变红的自检清单（变异自检）

| 变异（把正确实现改回错误） | 必须变红的测试 |
|---|---|
| `normalizeGateCommand` 去掉 `cd … &&` 前缀剥离 / `pnpm run` 归一 | P1 |
| 指纹去掉 `testName`（只用命令） | P5 |
| 晋升计数按次数而非不同日期（去掉 `dates` 集合去重） | P3 |
| `localDateOf` 改用 `getUTCFullYear/…` | 在 `TZ=Asia/Shanghai` 下取本地 `00:30` 的时间戳写日期边界用例（P18 的日期断言 / P2 的跨午夜日期夹具） |
| `transitionPromote` 允许 `cancelled` run 计失败 | P15 |
| 晋升等级写成 P1 或来源写回 `'系统'` | P2 |
| 配额满时删除候选 / 抛错 / 淘汰 P0 | P10、P11 |
| 晋升成功后不删 ledger 候选 | P8 同指纹再命中后 ledger 仍含候选（断言） |
| `reclaimDue` 去掉 `source === PROMOTE_SOURCE` 检查（碰手写 P0） | G4 |
| `reclaimDue` 忽略 `meta.regression` | G5 |
| 回收阈值 `>` 30 改为 `>= 31` 或 `< 30` | G2 |
| 回收用删除/tombstone 代替降级 P1 | G2、G7 |
| `applyReceipt` 接受 `exitCode === 0` 或 `null` 为红证 | R1、R4 |
| `applyReceipt` 对 `requireRedProof` 任务不转 rework（只改 bridge） | R4、R10（直接调 `applyReceipt` 的用例红） |
| `applyReceipt` 红证拒绝时 `attempts` 不加 1 | R4 |
| bridge 通知文案仍发「门禁未通过（退出码 0）」或 notices 缺原因 | R12 |
| `auto_team_receipt` handler 不透传 `redProof` | R13 |
| `revisePlan` 不透传/不比较 `requireRedProof` | R3 |
| `taskDetailOf`（library）漏投影 `redProof` | R14 |
| `TaskTable` 不渲染 `data-detail-red-proof` | R15 |
| smoke `--dry-run` 写文件/启动进程 | S2（fake deps 计数与 fixture 快照） |
| smoke 不传 `--execute` 也启动宿主 | S1、S2、S3 |
| smoke 子进程只设 `HOME` 不设 `DSH_HOME`，或指向真实 home | S8 |
| smoke 允许 `--port` 覆盖 51890 | S9 |
| `package.json` `scripts.smoke` 带 `--execute` 或指向别的入口 | S10 |

---

## 12. 交付前自检（架构师）

- 新人只看 §3–§6 的接口能否写出调用方？能：所有新导出都有签名、入参、返回、错误处理；`bridge.ts` 接线点给到行号与顺序；`tools.ts`/`plan.ts`/`dispatch.ts`/`library.ts`/`viewmodel.ts`/`TaskTable.tsx` 接线点逐处列明。
- 是否出现「同一事实两处真值」？没有：晋升前=ledger、晋升后=条目尾注且 ledger 删候选；红证有效性=applyReceipt 一处判定、`task.redProof` 一处落盘、client 只投影；GC 只改托管条目并把状态写回尾注；同一函数 `redProofRejectionOf`/`decodePromoteTail` 在两端只做同一判断。
- 与既有架构冲突吗？`entries.ts`/`auto.ts`/`curate.ts`/`config.ts` 零改动；`bridge` 不碰 fs（新增 IO 走 `repo.ts`）；client/host 仍零直接 import（`red-proof.ts` 放 shared，client 未 import 或可安全 import 纯模块）；宿主 API 零新增。
- 失败路径是否先写？见 §4.6、§5.2、§5.6、§6.1、§7.3。
- 门禁命令可执行？每步验收命令与 §11 变异自检均为实际可跑的 shell/测试；`smoke` 与 `real-host-smoke` 名称全部对齐。
