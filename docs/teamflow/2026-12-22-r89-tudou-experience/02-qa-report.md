# r89 QA 独立验收报告：内置提示词 pstack 纪律 + 队长两句 + AGENTS.md 瘦身/CHANGELOG 迁出

- 任务：t5（r89-t5 独立 QA，run-mxy4lxdq-grw）
- 日期：2026-12-22
- 结论：**PASS**（独立测试 8/8 通过；typecheck 退出码 0；全量 `pnpm test` 退出码 0：2358 例 / 2356 通过 / 0 失败 / 2 跳过；3 个变异全部判红并按 sha256 还原）
- 独立测试：`test/r89-tudou-discipline-qa.test.ts`（`r89-qa-01`…`r89-qa-08`，独立夹具，不复用 t2/t4 测试的常量与 helper）
- 依据：`docs/teamflow/2026-12-22-r89-tudou-experience/02-design.md` §2 映射、§3（角色追加行与旧摘要）、§4（schema 5 与 legacy 数组）、§8.3 / §9.2

## 1. 独立验收方式

- **独立夹具**：自行写 `ROLE_IDS` / `SKILL_IDS` / `NEW_LINES` / `PRE_R89_HASHES` / `OLDEST_HASHES` 字面量；临时目录用 `mkdtempSync(join(tmpdir(), 'auto-team-r89-qa-'))` 每例新建并在 `finally` 删除；仓库根用 `new URL(..., import.meta.url)` 锚定，不依赖 cwd；固定 `NOW = 1_700_000_000_000`。
- **旧出厂文本独立还原**：从当前 `BUILTIN_ROLES[id].prompt` 去掉末尾 `\n<追加行>` 得旧 prompt，先断言其 sha256 等于 02-design §3 登记的 r89 前摘要，再据此生成磁盘旧角色文件走真实 `createRoleRepo(...).seed()`。
- **免假绿**：角色升级走真实盘上文件（读回 JSON 断言 prompt/duty/updatedAt 与 `.seeded.schema`）；captain 走真实 `captainSection` 最小快照；文档断言字节数、黄金 sha256、标题与正文片段同时存在且 AGENTS.md 不含回抄流水。

## 2. 任务要点 → 用例与实测

| 要点 | 独立用例与关键断言 | 实测 |
|---|---|---|
| ① 内置提示词含 pstack 纪律要点 | `r89-qa-01`：`BUILTIN_ROLES` 恰 11 个（清单逐项）、`BUILTIN_SKILLS` 恰 12 个（清单逐项）；`r89-qa-02`：5 个目标角色（architect/dev/qa/docs/reviewer）prompt 以 02-design §3 整行纪律句结尾、整句恰出现 1 次，且不混入其它角色的追加行；6 个未改角色不含任何追加行 | 08/08 ✔ |
| ① 未改过的旧文件可升级 / 用户改过不动 | `r89-qa-03`：11 角色 legacy 表覆盖齐、每字段为非空无重复 64 位 hex 数组；5 个目标角色旧摘要命中 `isLegacyBuiltinRoleField`、最老摘要仍保留、当前摘要不在数组（负例：乱码/未知角色为 false）；`r89-qa-04`：仅写 5 个旧 prompt 角色文件 + `.seeded{schema:4}` → `seed()` 后 11 个角色盘上 prompt/duty 等于新出厂值、升级者 `updatedAt=NOW`、`.seeded.schema=5`；`r89-qa-05`：dev 自定义 prompt/duty 逐字保留、docs 清空 prompt 不复活、reviewer 自定义 duty 保留而旧 prompt 升级、qa 旧 prompt 升级、schema=5 | ✔ |
| ② captainSection 新表述 / 9 条 / ≤2600 | `r89-qa-06`：最小快照（enabled=true、空 tasks/members/messages、默认并发、host-default 队长模型、空记忆）`captainSection` 文本规则行恰 9 条、编号 `[1..9]` 连续；规则 2 含「动手前先用你自己的话复述目标与问题（不对就追问）」「多 agent 的前提」「每张卡都能独立验证」「有可执行验收」「否则单 agent」，复述在多 agent 前提之前，末尾两句整句恰出现 1 次；文本长度实测 **2050 ≤ 2600** | ✔ |
| ③ AGENTS.md 瘦身与保留 | `r89-qa-07`：`AGENTS.md` 实测 **14,204 字节 ≤ 16000**；无 `^## 5` 标题、无 `^- 日期：` 流水行；含 `docs/teamflow/CHANGELOG.md` 指针与 §2 索引行；§1–§4 四个标题存在、顺序正确、正文非空；`<!-- teamflow:begin -->`/`<!-- teamflow:end -->` 保留且块内含「TeamFlow 托管区」、`docs/teamflow/`、`logs/teamflow/`；不包含 r88 流水正文（无回抄） | ✔ |
| ③ CHANGELOG 迁出正文 | `r89-qa-08`：`docs/teamflow/CHANGELOG.md` 实测 **65,229 字节**，以 `# 变更记录（CHANGELOG）` 开头；日期流水 25 条；前 25 条按原顺序拼接的 sha256 = `569d4e3873074ddafd73884b3671f380be9b8a14048b21ceb3ce8704171aaa28`（与设计黄金摘要一致，证明逐字同序）；首条逐字为 `- 2026-10-30：创建本文件（TeamFlow 脚手架）。`；r83 条目在首条之后、r88 条目在 r83 之后，r83 正文含 `src/host/prompt.ts:57`、r88 正文含 `src/host/plan/allocation.ts` | ✔ |

## 3. 门禁命令与退出码（实测）

| # | 命令 | 退出码 | 结果摘要 |
|---|---|---|---|
| 1 | `pnpm typecheck` | 0 | `tsc --noEmit`，无错误输出 |
| 2 | `node --test test/r89-tudou-discipline-qa.test.ts` | 0 | 8 tests / 8 pass / 0 fail / 0 skipped（`r89-qa-01..08` 全 ✔） |
| 3 | `pnpm test` | 0 | 全量一次：**tests 2358 / pass 2356 / fail 0 / cancelled 0 / skipped 2 / todo 0**，duration 91,331 ms；2 例 skip 为既有的真机可选钩子（日志：`/tmp/r89-full-test.log`） |
| 4 | 验收判定：`pnpm typecheck && node --test test/r89-tudou-discipline-qa.test.ts && test -s docs/teamflow/2026-12-22-r89-tudou-experience/02-qa-report.md` | 0 | 见回执（提交前以实跑退出码为准；报告文件非空） |

注：本任务只新增 QA 测试与本报告，未改动产品实现与门禁脚本；测试临时目录均在 `finally` 中清理，未启动常驻进程或监听端口。

## 4. 变异自检（3/3 判红并按 sha256 还原）

命令统一为变异后 `node --test test/r89-tudou-discipline-qa.test.ts` 并记录退出码与首条失败断言，再 `cp` 原备份恢复并核对 `shasum -a 256` 与变异前一致。

| 变异 | 改动位置与方式 | 变异后退出码 | 首条判红断言 | 恢复后 sha256（= 变异前） |
|---|---|---|---|---|
| M1 删旧 prompt 哈希 | `src/host/roles/builtin.ts` 删 dev 的 r89 前 prompt 哈希行 | 1 | `r89-qa-03`：`dev 旧出厂 prompt 摘要必须命中 isLegacyBuiltinRoleField`（actual false / expected true）；`r89-qa-04` 同时红 | `ab3103c305c65764db1a79a7f5c56563a1095edf6a543658654c93bed70c7290` ✔ |
| M2 把 §5 流水塞回 AGENTS | `AGENTS.md` 末尾追加 `## 5. 变更记录` + 40 行日期流水，实测 18,266 字节 | 1 | `r89-qa-07`：`AGENTS.md 必须 ≤16000 字节，实际 18266` | `743298e3ad79865ebe11dd7d431c5cd1236acf8130b819d3acba9ed4437b5f49` ✔ |
| M3 删 captain 新句 | `src/host/prompt.ts` 删规则 2 中「多 agent 的前提…否则单 agent」整段 | 1 | `r89-qa-06`：`规则 2 必须含「多 agent 的前提」表述` | `648202648c1d8645c94f3ab8d2bc57caabbcc30da866a55db3b3480b2426fbbc` ✔ |

## 5. 缺陷与边界观察

- **缺陷：无**。实现侧产物满足 r89 验收要点，未发现需打回的实现问题。
- **边界观察（非缺陷）**：上游 t4 交接文字列出的 `captain.test.ts` / `r30-member-self-service` / `r38` / `r39` / `r49` / `r83` 测试相对 HEAD 无 diff；读取其断言为 token 式，不锁旧整句文案，t4 门禁 54/54 已绿，故不影响本次结论。
- **自检中的测试夹具问题（已修，不属于交付缺陷）**：初版夹具误写「先用自己的话复述目标」少一个「你」字，另快照类型断言需经 `unknown`；已改为逐字 `动手前先用你自己的话复述目标与问题` 并修正类型转换，之后 typecheck 与新测试均绿。

## 6. 未验证项 / 环境限制

- 本次按任务卡只跑 `pnpm typecheck` + 全量 `pnpm test`；未跑 `pnpm build`、`npm pack --dry-run` 与双产物 import，也未在真机宿主上打开面板验证（属发布/真机验证范围，不在本 QA 任务内）。
- 全量 `pnpm test` 有 2 例既有 skip（真机可选钩子），本环境未执行这两项，故不计入通过数。
- 独立 QA 测试只走 `captainSection` 直接调用，未重复覆盖 `registerCaptainPrompt` 真实注册路径（t4 的 `r89-prompt-tudou.test.ts` 已覆盖）；角色升级走隔离临时目录的真实 `seed()`，未对用户真实 `$DSH_HOME` profile 做升级。
- 变异自检仅执行 M1–M3（任务要求 ≥3），未执行 02-design §9.2 的 M4–M10。
