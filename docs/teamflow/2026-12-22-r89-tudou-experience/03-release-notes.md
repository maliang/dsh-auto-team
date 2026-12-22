# r89 发布说明：pstack 纪律入内置角色/队长提示词 + AGENTS.md 瘦身（v0.3.16）

| 项 | 值 |
|---|---|
| 任务夹 | `docs/teamflow/2026-12-22-r89-tudou-experience/` |
| 需求 | r89-tudou-experience（土豆姐 / pstack 工程原则融合） |
| 发布版本 | `dsh-auto-team@0.3.16`（patch，`0.3.15` → `0.3.16`） |
| 发布收口任务 | r89-t6（发布说明、版本/基线同步、双产物重建） |
| 上游 QA | r89-t5 结论 PASS（`02-qa-report.md`，独立测试 8/8 + 3 个变异判红并还原） |
| 日期 | 2026-12-22 |

## 1. 变更内容

- **队长常驻提示词（`src/host/prompt.ts:55-64`）**：保持恰 9 条规则（编号 `[1..9]`）与 `SECTION_MAX = 2600` 不变，只在既有规则内追加 pstack 表述：
  - 规则 2 追加「动手前先用你自己的话复述目标与问题（不对就追问）；多 agent 的前提是每张卡都能独立验证（有可执行验收），否则单 agent」。
  - 规则 6 追加「验收只认真实产物（实跑输出、读回的值、diff），成员自述或「编译通过」不算；断言锁可观察行为，改回错误实现必须变红；返修先定位根因，不靠加守卫或重试掩盖」。
  - 规则 9 追加「每张卡以可验证状态收尾（未过验收不开始下一张依赖卡）；可强制执行的约定写成测试或校验，不追加提示词」。
- **内置角色提示词（`src/host/roles/builtin.ts`）**：5 个目标内置角色（architect / dev / qa / docs / reviewer）的 prompt 末尾各追加 1 条短纪律（encode-lessons / fix-root-causes / test-behavior / no-prose / prove-it-works），其余 6 个内置角色与 12 个内置技能不变（内置角色仍为 11 个）。
- **角色 schema 5（`src/host/roles/builtin.ts`、`src/host/roles/repo.ts:28`）**：`LEGACY_BUILTIN_ROLE_HASHES` 每字段由 `string` 扩为 `readonly string[]`，既有出厂哈希原样数组化并追加 5 个目标角色 r89 前旧 prompt 哈希，`isLegacyBuiltinRoleField` 改 `.includes(hash)`；`ROLES_SCHEMA_VERSION` 4 → 5。未改过的旧出厂角色文件在 `seed()` 时升级到新 prompt；用户改过/清空的字段逐字保留。
- **AGENTS.md 瘦身与 CHANGELOG 迁出**：AGENTS.md 原 §5 的 25 条日期流水整段逐字迁至 `docs/teamflow/CHANGELOG.md`（黄金摘要 SHA-256 `569d4e3873074ddafd73884b3671f380be9b8a14048b21ceb3ce8704171aaa28`），AGENTS.md 约 14,204 字节（≤16000）、无 §5 流水、保留 §1–§4、CHANGELOG 索引指针与 teamflow 托管块；`docs/teamflow/CHANGELOG.md` 顶部追加 R89 条目。
- **版本与文档基线**：`package.json` 版本 `0.3.15` → `0.3.16`；`README.md` / `README.en.md` 顶部当前版本、升级段（旧版 `0.3.15`、确认 `0.3.16`）与测试基线（2358 例 / 2356 通过 / 0 失败 / 2 skipped）同步；`AGENTS.md` §4 验证命令注释计数更新为 2358 例 / 2356 通过 + 2 例缺省 skip。
- **产物重建**：`pnpm build` 重建 `lib/index.js`（844.56 kB）与 `lib/client.js`（707.70 kB）；无新增依赖、无新增运行时机制、无配置项变更、无新增常驻段落。

## 2. 验收要点与测试覆盖

| # | 验收要点 | 可执行覆盖 |
|---|---|---|
| 1 | 5 个目标角色提示词各以 pstack 纪律句结尾且仅出现 1 次；另 6 角色不被污染；内置角色 11 个、技能 12 个不变 | `test/r89-tudou-roles.test.ts`（8 例）＋独立 QA `test/r89-tudou-discipline-qa.test.ts`（`r89-qa-01/02`） |
| 2 | 未改过的 schema=4 旧出厂角色文件可升级到新 prompt 并落 `.seeded.schema=5`；用户改过/清空字段逐字保留 | `test/r89-tudou-roles.test.ts` ＋ `r89-qa-04/05` |
| 3 | legacy 哈希数组含 5 目标角色旧 prompt 摘要与既有最老摘要、不含当前摘要；负例不误命中 | `test/r89-tudou-roles.test.ts` ＋ `r89-qa-03`；`test/roles.test.ts` 同步 schema 5 断言 |
| 4 | 队长提示词含复述目标与多 agent 前提两句、规则恰 9 条 `[1..9]`、最小快照 ≤2600 字符 | `test/r89-prompt-tudou.test.ts`（4 例）＋ `r89-qa-06`；既有 `test/captain.test.ts` 等守卫全绿 |
| 5 | AGENTS.md ≤16000 字节、无 §5 流水正文、保留 §1–§4 与 teamflow 托管块、含 CHANGELOG 指针；CHANGELOG 25 条历史正文逐字同序、含 r88/r83/最早条目 | `r89-qa-07/08`；`test/r33-readme-guard.test.ts` 双语 README 守卫全绿 |
| 6 | 版本号、README 中英版本/基线与构建产物、pack 清单一致 | `pnpm typecheck && pnpm test && pnpm build`、双产物 `node import`、`npm pack --dry-run`、`grep -q '"version": "0.3.16"' package.json`（见 §3） |
| 7 | 断言能变红（变异自检） | QA 报告 §4：M1 删旧 prompt 哈希、M2 把 §5 流水塞回 AGENTS、M3 删 captain 新句均判红并按 sha256 还原 |

## 3. 验证命令与基线（收尾门禁，2026-12-22 实测）

收尾门禁（仓库根一次执行，退出码 0）：

```bash
pnpm typecheck && pnpm test && pnpm build \
  && node --input-type=module -e "await import('./lib/index.js')" \
  && node --input-type=module -e "await import('./lib/client.js')" \
  && npm pack --dry-run >/dev/null \
  && grep -q '"version": "0.3.16"' package.json
```

| 检查 | 退出码 | 结果 |
|---|---|---|
| `pnpm typecheck` | 0 | `tsc --noEmit` 通过（`dsh-auto-team@0.3.16`） |
| `pnpm test` | 0 | 全量一次：**tests 2358 / pass 2356 / fail 0 / skipped 2**（2 例为既有真机可选钩子 `R24_REAL_RUN`、`R65_REAL_RUN`，缺省不跑；较 r88 的 2338 例 / 2336 通过新增 r89 的 20 例） |
| `pnpm build` | 0 | `lib/client.js` 707.70 kB（gzip 180.78 kB）、`lib/index.js` 844.56 kB（gzip 277.10 kB） |
| `node --input-type=module -e "await import('./lib/index.js')"` | 0 | 宿主 ESM 产物可导入 |
| `node --input-type=module -e "await import('./lib/client.js')"` | 0 | 客户端产物可导入（`window` 守卫下不抛错） |
| `npm pack --dry-run` | 0 | `total files: 9`：`package.json`（3.2kB）、`LICENSE`（1.1kB）、`README.md`（20.2kB）、`README.en.md`（22.9kB）、`cordis.patch.yml`（646B）、`lib/index.js`（844.6kB）、`lib/client.js`（707.7kB）、`locale/en.json`（264B）、`locale/zh.json`（283B）；`dsh-auto-team@0.3.16`，package size 475.7 kB |
| `grep -q '"version": "0.3.16"' package.json` | 0 | 版本号匹配 |

说明：本机 Node `v26.11.1`、pnpm `10.34.7`；`pnpm` 会打印既有 `WARN Unsupported engine: wanted: {"node":"^24.22.3 || >=26.13.1"}`（以及 vite 的既有 `external is deprecated` 警告），不影响上述任何命令退出码。QA 的独立定向测试另见 `02-qa-report.md` §3（8/8 通过）。

## 4. 升级与回滚预案

### 4.1 升级

1. `pnpm install && pnpm build` 重建双产物。
2. 本地 profile 不能只硬链 `lib/`（profile 里的 `package.json` 版本不会变）：在 `~/.dsh/profiles/desktop` 执行 `pnpm remove dsh-auto-team && pnpm add "file:$REPO"`，确认 `node_modules/dsh-auto-team/package.json` 版本为 `0.3.16`。
3. 重载宿主并刷新 GUI；常驻提示词在宿主加载/会话创建时固化，**升级后需新开会话**才使用新规则文案（旧会话不刷新）。
4. 既有角色文件在插件 seed 时自动迁移：schema=4 且未改过的旧出厂字段升级为新 prompt，用户改过/清空的字段保留原值，`.seeded.schema` 落为 5。

### 4.2 运行期止血 / 降级

- 本需求无独立运行期开关；如需立即回到旧行为，将 profile 重新安装为上一版 `0.3.15` 产物并重载宿主。
- **schema 回退注意**：升级后 `.seeded.schema=5` 不会由旧代码降级，旧版 `0.3.15` 也不会自动把角色 prompt 改回旧文本；纯代码回退只影响队长提示词与后续 seed 逻辑，已升级的角色 prompt 会保留新纪律句。若要完全回到旧角色 prompt，需在升级前备份 profile 的角色文件或升级后用设置页「恢复默认角色」（重置会覆盖用户修改，先备份）。

### 4.3 代码回滚

1. 按 hunk 回退 r89 源码：`src/host/prompt.ts`（规则 2/6/9 三处追加句）、`src/host/roles/builtin.ts`（5 个角色 prompt 末尾追加行、legacy 哈希数组化与新增 5 个旧哈希、`isLegacyBuiltinRoleField` 改回 `===`）、`src/host/roles/repo.ts`（`ROLES_SCHEMA_VERSION` 5 → 4）。**不要整文件 checkout**：同一工作树还含 r87/r88 未提交改动（`prompt.ts` 内 r88 的 allocation 表述、`roles` 测试迁移等），须保留。
2. 回退测试：`test/roles.test.ts` 的 schema 5 断言改回 4；删除 `test/r89-prompt-tudou.test.ts`、`test/r89-tudou-roles.test.ts`、`test/r89-tudou-discipline-qa.test.ts`。
3. 文档回退：`package.json` 版本改回 `0.3.15`，`README.md` / `README.en.md` 当前版本、升级段（旧版 `0.3.14`、确认 `0.3.15`）与基线改回 2338 例 / 2336 通过，`AGENTS.md` §4 计数改回 2338 例 / 2336 通过；把 `docs/teamflow/CHANGELOG.md` 末尾 R89 条目与 r89 迁入的 25 条流水恢复为 AGENTS.md §5（`docs/teamflow/CHANGELOG.md` 只留其原有 25 条，黄金摘要见 §1；AGENTS.md 会回到约 79 KB 旧形态，与「≤16000 字节」新守卫互斥，回滚须同时移除该守卫断言）；移除本说明（或整夹保留作历史记录时在 §4 注明）。
4. `pnpm build` 重建 `lib/index.js` 与 `lib/client.js`，按 §4.1 重新安装 profile 并重载宿主。
5. 回滚后复核：`pnpm typecheck && pnpm test`、双产物 import、`npm pack --dry-run`（9 文件）。

## 5. 未验证项 / 已知限制

- 未在真实 DSH 宿主界面/真机会话验证新提示词的实际行为效果（本次仅验证源文本、快照、角色 seed 落盘、构建与导入产物）。
- 未在真实用户 `$DSH_HOME` profile 上执行 schema 4 → 5 升级；升级路径仅在隔离临时目录中通过真实 `createRoleRepo(...).seed()` 验证。
- 未真机验证旧版 `0.3.15` 读取升级后 `.seeded.schema=5` 角色文件的降级行为（按设计旧代码不会降级，见 §4.2）；只是代码级推演。
- QA 变异自检仅执行 M1–M3（任务要求 ≥3），02-design §9.2 的 M4–M10 未执行；不在发布任务中重复。
- 全量 `pnpm test` 中 2 例真机可选钩子（`R24_REAL_RUN`、`R65_REAL_RUN`）缺省跳过，未在本次发布收口中运行；不计入通过数。
- 本机 Node `v26.11.1` 与 `package.json#engines` 期望（`^24.22.3 || >=26.13.1`）存在既有 `WARN Unsupported engine` 警告，未在其它 Node 版本上复测。
