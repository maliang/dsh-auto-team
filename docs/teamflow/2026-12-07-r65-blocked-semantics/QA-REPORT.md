# r65 QA 报告：blocked 语义（「已取消」被覆盖 + 级联终结 + 计数口径）

- 任务：t3「回归 + 真实 run 副本自愈验证」→ t6「把 D1 修正后的口径写进回归（链式作废 + waiting 例外）」（写域 `test/`、`lib/`、`docs/teamflow/2026-12-07-r65-blocked-semantics/`）
- 前置：t1（宿主语义修复）、t2（客户端投影）、t4（failed 级联 + cancelled 投影历史）、t5（D1 修复：候选状态扩到 pending/ready）
- 结论：**通过**。t6 最终门禁三项与双产物 import 全绿（**1563 例 / 0 fail**，见 §7.1）；新增回归 14 例（t3 12 + t6 2），r21 链式用例加固；附 1 条已修复缺陷 D1、1 条卡片口径笔误 S1、5 条未验证项。

## 1. 门禁证据（t3 阶段，17:29；t6 最终一次见 §7.1「D1 复盘」）

| 命令 | 退出码 | 关键输出尾部 |
|---|---|---|
| `pnpm typecheck` | 0 | `tsc --noEmit` 无输出 |
| `pnpm test` | 0 | `tests 1561 / pass 1561 / fail 0 / cancelled 0 / skipped 0` |
| `pnpm build` | 0 | `lib/index.js 764.71 kB`、`Build complete`（`lib/client.js` 与 `lib/index.js` 同为 17:26 重建） |
| `node --input-type=module -e "await import('./lib/index.js')"` | 0 | – |
| `node --input-type=module -e "await import('./lib/client.js')"` | 0 | – |

门禁基线指纹（跑前 / 跑后逐字相同，`SRC_UNCHANGED`）：

```
47f0bd505a5f293d050a23c442b8ca4b  src/host/plan/graph.ts
47ab1ea0696b9ff79b2d04072eafae79  src/host/bridge.ts
5cd24ac3102911be0c4c78dc62eb0b62  src/host/team/dispatch.ts
515d031de11f7abdbacbc522b92e36d5  src/host/store.ts
e9dd92e74d01bd7ebef37f00071b1012  src/host/plan/plan.ts
```

> 说明：`md5` 只覆盖上表五个文件；测试目录的改动见 §6。

## 2. 验收标准 → 可执行判定（全部落在 `test/r65-blocked-semantics.test.ts`）

每条都问过「把实现改回错误版本会不会红」——①、⑥ 由 §5 的两条变异实测证明会红。

| AC | 判定 | 位置 |
|---|---|---|
| ① 修订同时作废上游与下游，下游不降级 blocked | 真 `bridge.revise`（`createHarness` 全链路）：t2 修订前 blocked、本次与 t1 一起作废 → t2 `cancelled` + `cancelledBy='revision'` + `cancelReason` 含「需求修订」+ `cancelledAt=NOW`、`waitingOn=undefined`；链式 t3 → `cancelled`/`upstream`/「上游 t2 已取消」；plan `terminated` + `finishedAt=NOW` | `test/r65-blocked-semantics.test.ts:52` |
| ② settleUnreachable 矩阵 | cancelled 上游 → 直接下游级联（原因写明上游）；**skipped 上游不级联**（`depSatisfied` 视 skipped 为满足，见 S1）；链式 A→B→C 一次调用 `changed=2` 到不动点；failed 上游级联且死因写「已失败」；done 上游不级联；多依赖只死其一不级联；已决任务身份不变；幂等第二次 `changed=0`；**t6 追加**：`pending`/`ready` 且未满足依赖全死 → cancelled、`waiting`（写域等待）即使依赖全死也**不**作废 | 同文件 `:96`–`:169`、`:171`、`:193` |
| ③ progressOf 口径 | `[done,done,cancelled,skipped,pending]` → `{done:2,total:3,ratio:2/3,cancelled:1}`；全取消 → `{0,0,1,2}`（非 NaN、非 0/0 未开始） | `:172`、`:187` |
| ④ 真实 run 副本自愈 | 拷 `~/.dsh/auto-team/runs/run-mxcqnyyi-mqz.json` 到 `mkdtemp`（源文件只读）：`reconcileStalePlans(store,{now:+7d, staleMs:0})` 收口该 run；t4/t5/j9b 仍 cancelled；t6–t9 `cancelled` + `cancelledBy='upstream'` + 原因为「上游 t\d 已取消…」；plan `terminated` 且有 `finishedAt`；`progressOf` = `{done:39,total:39,ratio:1,cancelled:7}`（39+7=46）；二次对账 + `repairClosedRuns` 返回 `[]` 且**文件字节逐字不变** | `:194` |
| ⑥ 收口前先级联 + 客户端同口径 | `applyReceipt(t1,done)` 时场景里只剩「上游 t9 已取消 → t2 blocked → t3 blocked」：t2/t3 变 `cancelled`/`upstream`、plan `terminated`、`finishedAt=NOW`（= 去掉 settle 会停在 blocked，见 §5-b）；`runProgressOf` 与 `progressOf` 逐字段相等、`progressParityGaps()` 返回 `[]` | `:235`、`:259` |

## 3. 真机数据副本细节（④）

- 源文件：`~/.dsh/auto-team/runs/run-mxcqnyyi-mqz.json`（460053 B，46 任务，`plan.status=dispatching`）；**未写、未改真实文件**，只 `copyFileSync` 到临时目录。
- 修复前脏点：t6–t9 同时带 `cancelledBy='revision'` 与 `cancelReason`，`status` 却是 `blocked`；t4/t5/j9b 已 cancelled。
- 修复后：t6–t9 → `cancelled` + `upstream`；plan → `terminated`、`finishedAt` 有值；进度 `39/39`（分母剔除 7 条取消）；`cancelled=7`。
- 幂等：第二次启动路径零 `save`，`readFileSync` 逐字节相等（这是「历史脏 run 启动即自愈、且不每启动改写」的可执行证明）。

## 4. 过程事实（并发窗口，务必读到）

- **17:26 那次全量 `pnpm test`（1561 全绿）跑在 t5 落盘之前**，只能证明那一刻的基线，不能当最终证据；t5 的 `src/host/plan/graph.ts` 于 **17:27** 落盘（见 §7 D1）。
- 17:29 的门禁是 t5 之后的最终一次，五个源文件 md5 在门禁前后一致（`SRC_UNCHANGED`），t5 在门禁期间未再改动。
- 因此本报告的结论基线 = 上表五个 md5 + `test/` 当前内容；t6 若再改测试，验收以 t6 那次为准。

## 5. 变异验证（必须变红；逐字节还原）

用 `cp` 备份到 `/tmp`，改后跑定向用例，再用 `cp` 还原并 `cmp` 验证。

a) **下游循环判据改回旧快照**：`src/host/bridge.ts:974` `next.plan.tasks.filter` → `state.plan.tasks.filter`
   - `node --test --test-name-pattern='r65 ①' test/r65-blocked-semantics.test.ts` → **红**
   - `AssertionError: Expected values to be strictly equal: actual: 'upstream', expected: 'revision'`（下游被旧快照覆盖后丢了本次修订的作废原因）
   - 还原：`cmp src/host/bridge.ts /tmp/r65-bridge.backup.ts` → `BRIDGE_RESTORED`

b) **去掉 allSettled 前的级联终结**：删除 `src/host/team/dispatch.ts:1500-1503` 的 `settleUnreachable` 调用
   - `node --test --test-name-pattern='r65 ⑥：收口前' ...` → **红**
   - `AssertionError: actual: 'blocked', expected: 'cancelled'`（blocked 不在 SETTLED 里，计划永不收口）
   - 还原：`cmp src/host/team/dispatch.ts /tmp/r65-dispatch.backup.ts` → `DISPATCH_RESTORED`

## 6. 旧期望更新（9 条过期断言 → 新语义，align t1/t2/t5）

1. `test/plan.test.ts`：`progressOf([])` 期望 `{done:0,total:0,ratio:1,cancelled:0}`（原 `ratio:0`）。
2. `test/r21-bridge-revise.test.ts:~211`：下游不再转 blocked → 断 t2 `cancelled`/`upstream`/「上游 t1 已取消，依赖无法满足」、`waitingOn/waitReason=undefined`；钉住链式关系：t3 的 `cancelReason` 指向 **t2**（不是 t1），plan `terminated` + `finishedAt=NOW`。
3. `test/task-overview.test.ts`、`test/r18-task-list.test.ts`：13 状态圆心文本按新口径——`cancelled→「取消 1」`、`skipped→「0/0」`、`done→「1/1」`、其余 `0/1`；cancelled+skipped 组合 → 「取消 1」。
4. `test/run-switcher.test.ts:383`、`test/r18-run-cards.test.ts:604`：源码正则 → `title={row.metaTitle ?? row.metaText}`。
5. `test/viewmodel.test.ts:141/155/463`：「已完成 · 2 任务」→「已完成 · 2/2」。

## 7. 缺陷与口径偏差

### D1（已知缺陷 → 已由 t5 修复）

- **症状**：修订只把**直接下游**转 blocked；更下游（修订前是 pending）无人再审视 → 永久 pending，`readyTasks` 不派、`allSettled` 不收，面板永远「运行中」。复现：`node --test test/r21-bridge-revise.test.ts`（t1 取消 → t2 级联 cancelled → t3 停 pending）。
- **根因**：`downstreamOf` 仅取直接子节点（`src/host/bridge.ts:2207`）+ `settleUnreachable` 旧候选集只含 `blocked`（`src/host/plan/graph.ts`）。
- **修复（t5）**：`UNREACHABLE_CANDIDATE_STATUSES = {blocked, pending, ready}`（`src/host/plan/graph.ts:167`，判据 `:204`）；`DEAD_UPSTREAM_STATUSES = {cancelled, failed}`（`:154`）。`waiting` 明确排除（等的是写域锁而不是依赖，不能替用户作废）；其例外用例由 t6 追加。
- **当前断言**：`test/r21-bridge-revise.test.ts` 已按 t5 后现状断言 t3 = cancelled/upstream，原因指 t2。

### D1 复盘（t6 固定口径）

- **现象**：修订只取消 t1 时，直接下游 t2 被转 blocked 并级联 cancelled，但更下游 t3（修订前 pending）**永远停在 pending**：`readyTasks` 因依赖已 cancelled 不派它、`allSettled` 不收它、`settleUnreachable` 也不再审视它 → 面板永远「运行中」。真机 `run-mxcqnyyi-mqz.json` 的 t6–t9 就是这个形状。
- **根因（两处叠加，缺一不可）**：
  1. `settleUnreachable` 旧候选集只含 `blocked`（`src/host/plan/graph.ts` 旧 `UNREACHABLE_CANDIDATE_STATUSES`），而链尾任务在修订路径里**从来不会被转成 blocked**；
  2. revise 的下游遍历只取**直接子节点**（`downstreamOf`，`src/host/bridge.ts:2207`），不会把整条链一次性重判 —— 所以必须靠 `settleUnreachable` 的不动点迭代把链尾穿完，而它又被候选集挡住了。
- **修法（t5，`src/host/plan/graph.ts`）**：候选状态扩为 `{blocked, pending, ready}`（`:167`，判据不变：必须「存在未满足依赖」且「**所有**未满足依赖都已是死上游」）；死上游收敛为 `{cancelled, failed}`（`:154`）；`waiting`/`paused`/`running`/`gate`/`review` 一律不动。`changed===0` 原样返回同一数组，原因文案仍区分「上游 <id> 已取消」/「上游 <id> 已失败」（`:213-220`）。
- **为何 `skipped` 不算死上游**：`depSatisfied(status)` 把 `done` 与 `skipped` 都视为**满足**（`src/host/plan/graph.ts:120-122`）。「跳过」是用户判定这条不必做，下游本就该被解锁并照常推进，不是「永远等不到」。因此 skipped 永远不会出现在 `unmet` 里，也不会触发级联；把它留在 `DEAD_UPSTREAM_STATUSES` 会让人误以为「跳过也会连带下游」，且让 `unmet.every(dead)` 看起来在防御一个不可能的分支。
- **t6 固定的回归**：
  - `test/r21-bridge-revise.test.ts:212`：走真 `bridge.revise` 断 A(t1)→B(t2)→C(t3) **全部** cancelled，B/C 修订前都是 pending，且 C 的 `cancelReason` 指向 **B**（`上游 t2 已取消，依赖无法满足`），plan `terminated` + `finishedAt=NOW`；断言消息保留「修订前是 pending 的任务也会被级联」。
  - `test/r65-blocked-semantics.test.ts:171`：`pending` 与 `ready` 各一条、依赖全为 cancelled → 两条都 cancelled、原因写明上游。
  - `test/r65-blocked-semantics.test.ts:193`：`waiting` 任务（`waitingOn=['lock-holder']`、`waitReason='等待写域 test/ 释放'`）在依赖 a 已 cancelled 时 `changed===0`，状态/等待标记/原因字段全部原样保留（防「修复过头」，写域释放后仍能跑）。
- **变异验证（必红，逐字节还原）**：把 `UNREACHABLE_CANDIDATE_STATUSES` 改回 `new Set(['blocked'])` → `node --test --test-name-pattern='pending/ready|waiting（写域' test/r65-blocked-semantics.test.ts` **红**：`AssertionError: pending 与 ready 都必须被级联（不是只有 blocked）`，`actual: 0, expected: 2`；`waiting` 用例仍绿（说明它锁的是「不作废」而不是候选集）。`cp` 还原后 `cmp` 通过、md5 回到 `47f0bd505a5f293d050a23c442b8ca4b`（`GRAPH_RESTORED`）。
- **t6 最终门禁**：`pnpm typecheck && pnpm test && pnpm build` 退出码 0（`tests 1563 / pass 1563 / fail 0 / skipped 0`，`lib/index.js 765.69 kB`、`lib/client.js 667.19 kB`）；`node --input-type=module -e "await import('./lib/index.js')"` 与 `...('./lib/client.js')"` 均退出 0（`HOST_IMPORT_OK` / `CLIENT_IMPORT_OK`）。

### S1（卡片口径笔误，不是实现缺陷）

原卡「② 上游 skipped 同样级联」与实现冲突：`depSatisfied` 把 `skipped` 当**满足**（跳过 = 用户判定不必做），所以 skipped 的下游应被解锁、不该级联。实现是对的，本报告与用例按「skipped 不级联」断言（`test/r65-blocked-semantics.test.ts:107`）；t5 已把 `DEAD_UPSTREAM_STATUSES` 收敛为 `{cancelled, failed}`，从枚举上杜绝此误判。

## 8. 未验证 / 环境限制

1. **真机面板未渲染**：圆心文本、胶囊「已完成 · 2/2」等只经 `taskOverviewOf/runProgressOf` 纯函数与源码正则验证，未启动第二宿主看真实 DOM。
2. **真实宿主修订路径未端到端**：④ 用真实 run 文件 + 启动对账函数（`reconcileStalePlans`/`repairClosedRuns`），但没有通过宿主 UI 触发一次 `revise`；工具层 `auto_team_revise` 的接线仍靠 t1 证据。
3. **并发窗口已收敛**：t6 最终门禁跑在 t5 落盘之后（`src/host/plan/graph.ts` md5 `47f0bd505a5f293d050a23c442b8ca4b` 在门禁前后一致），本报告结论基线 = §7.1 的 1563 例 + 当前 `test/` 内容。
4. **`waiting` 例外只有纯函数级证据**：t6 断言的是 `settleUnreachable` 不改写 `waiting` 任务；没有端到端验证「写域释放后该任务真的被派发并跑完」（需要真实并发 run + 锁释放事件），属未验证项。
5. **平台**：仅在 macOS + 当前 Node 版本跑过；未在 CI/其他平台复跑。

## 9. 复现命令

```bash
node --test test/r65-blocked-semantics.test.ts        # 14 例（含真机副本用例 + D1 pending/ready/waiting 三态；源文件只读）
node --test test/r21-bridge-revise.test.ts            # 修订下游级联
pnpm typecheck && pnpm test && pnpm build \
  && node --input-type=module -e "await import('./lib/index.js')" \
  && node --input-type=module -e "await import('./lib/client.js')"
```

无临时进程/端口残留：本任务未启动宿主或服务，临时目录由 `mkdtempSync` 建于 `/tmp/r65-real-*`（由系统回收）；变异备份 `/tmp/r65-*.backup.ts` 已用于 `cmp` 还原，可删除。
