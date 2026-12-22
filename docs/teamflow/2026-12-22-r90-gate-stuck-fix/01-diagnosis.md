# r90-t1 诊断：门禁通过后任务停在 `gate`（不自愈、派发停摆）

- 角色：架构师 · 任务 t1（只写诊断，不改产品代码）
- 范围：对比两处真机现场
  - `run-mxydvzfp-mqz.json`（本会话 15:47–17:35，我称之为 **mqz 现场**）：t5/t6/t13 回执通过后盘上被回退成非终态，t6 停在 `gate` 约 58 分钟；15:57:58.964 成员回执、15:57:59.269 成员消息「门禁通过（退出码 0）：t6 已完成」；16:56:49 队长读快照仍是 `gate`；16:57:12.915 队长手工 `auto_team_receipt` 再跑门禁（`evidence.at=16:57:12.926`）才落 `done`。
  - `~/.dsh/auto-team/runs/run-mxy4lxdq-grw.json`（r89 会话 **grw 现场**，`plan.status='terminated'`，`rev` 已到 256，`runs/mqz` rev 17:35 仍在被写）：t4 停在 `gate` 约 11 分钟且带 `review` 字段；`evidence.at=11:39:06`、`autoReceipt.at=11:27:48.345`；11:39:41 队长消息「t4 已回到 review（状态机已解除 gate：队长重跑回执后 t4 status=review、evidence exit 0）」。
- 结论一句话（根因）：**门禁回执的终态写盘被一条「陈旧整份状态写」回退成 `gate`（回执终态丢失）；随后 1.5s tick 的单飞 `busy` 闸与 `advanceStuckGates` 的「必须有 `evidence`」前提共同导致永不自愈、自动派发停摆。**

---

## 1. 现场证据与时间线

### 1.1 mqz：同一形态连续复发三次（t5 / t6 / t13）

| 任务 | 成员回执时刻 | 成员消息/工具结果 | 盘上最终 evidence.at | 异常观测 | 队长手工重跑 |
|---|---|---|---|---|---|
| t6 | 15:57:58.964 | 15:57:59.269 `门禁通过（退出码 0）：t6 已完成` | 16:57:12.926（队长重跑那次） | 16:56:49 快照 t6 `status='gate'`；`autoReceipt` 缺失、`revisedAt` 缺失、`silentFinish` 缺失（17:29 dump） | 16:57:12.915 队长 `auto_team_receipt`，13ms 后 done |
| t5 | 16:08:48.040（`autoReceipt.at=16:08:09.329` 是**宿主代跑**那次） | 成员回执返回完整门禁结果「已完成」而非「任务 t5 已完成，不重复跑门禁」⇒ 进 `receipt` 分支时盘上**不是** done | 16:08:48.973 | 16:08:09.33–16:08:48.9 之间盘上 `done` 被回退成非终态（否则成员回执会在 `bridge.ts:3401` 的 done 判据直接 accept） | — |
| t13 | 17:04:53.119（队长 17:06:07.824 再提交 `auto_team_receipt`） | 成员回执通过 | 17:06:07.840 | 17:06:07.824 再进 receipt 仍重跑门禁（14s），说明该时刻盘上非 done | 17:06:07 队长重跑 |

要点：`run-mxydvzfp-mqz.json` 在 17:29 快照中 t5/t6/t13 均为 `done`；t6 无 `autoReceipt` 账本，t13 无 `autoReceipt`——说明 t6 的回执是成员直提、且最终落盘证据来自队长手工重跑那次，成员那次写的 `done + evidence(15:57:59)` **整份丢失**。这是「同一份事实两条写链路互相覆盖」，不是展示层 cache 问题。

### 1.2 grw：带 `review` 字段的同类回退

- `run-mxy4lxdq-grw.json`：t4 `status='done'`，保留 `review` 字段与 `autoReceipt:{at:1797910068345(11:27:48.345),exitCode:0}`，`evidence.at=11:39:06`；t2 同样带 `review + autoReceipt`。
- 11:27:46 成员 → captain：「t4 门禁通过，等待人工验收（evidence exit 0）」。
- 11:27:46 captain → verifier：「待验收任务（1 个）…」+「自动召集验收成员失败：创建成员失败：agent name … is already used by another subagent」。
- 11:27:48 captain 消息：「t4 任务 t4：宿主代跑门禁：exit 0 → 已通过」；`autoReceipt.at=11:27:48.345`。**宿主代跑门禁能再次跑，说明在 11:27:46–48 之间盘上 t4 已经不是 `review`（被回退到 `gate`/非终态）**。
- 11:39:16 成员 → captain 再次「t4 门禁通过，等待人工验收…」（11:33 的 `verdict=pass` 提交被桥以 BAD_REQUEST 拒绝——`review` 路径里状态 fall back 成 gate 后，验收提交落不进去）。
- 11:39:41/46 captain → dev-t4-pr1ssc：「t4 已回到 review（状态机已解除 gate：队长重跑回执后 t4 status=review、evidence exit 0）。你 11:33 给出的 pass 结论当时被状态机 BAD_REQUEST 拒绝」。

结论：`review`（代码门禁通过转待验收）与 `done` 走的是**同一段** `bridge.ts:3401` receipt 末尾写盘；`review` 现场独立复现了同一回退，且回退后 `review` 字段仍被保留（旧盘态是「有 review、status=gate」形态，与 `withTask(state,id,{...item,status:'gate'})` 保留旧字段的 spread 形态一致，见 §2）。

---

## 2. `evidence` / `review` 字段怎么落盘（代码事实）

### 2.1 receipt 分支（`src/host/bridge.ts:3401-3582`）

1. 入口：`act()`（`src/host/bridge.ts:2503-2512`）→ `withRunLockOf(lockKey)`（按 `runId` 串行锁）→ `actUnlocked` → `executeAction`（`:2645`）→ receipt 走 `receiptInflight` claim 去重（已 in-flight 直接 reject `BAD_REQUEST`），再 `await withRunLockOf(lockKey, () => executeActionUnlocked(...))`。
2. `executeActionUnlocked`（`:2677+`）：`targetState()` 每次 fresh `store.load(runId)` 并校验 `sessionId`（`:2700`、`:2437-2444`）。
3. 判据：
   - `done` → `accept(['任务 X 已完成，不重复跑门禁'])`（不写盘）；
   - `review` → `reject('BAD_REQUEST', '任务 X 在验收中…')`；
   - `paused` → 拒绝。
4. 前置 `gate` 态：`gateState = withTask(state, id, item => ({ ...item, status: 'gate', ...(合法 redProof 才写) }))`（`:3443-3449`），随后 `saveState(gateState)`（`:3451`）。
   - **spread 保留旧字段**：若该任务此前已有 `evidence`/`review`（例如 r70 t12、grw t4），这份落盘的 `gate` 快照会**同时带着旧 `evidence`/`review`**——这正是「`gate` + `evidence exit 0`」盘面形态的来源。
5. 跑门禁：`outcome = await enqueueGate(() => Promise.resolve(runGate(...)))`（`:3457-3470`，全局门禁队列串行）。
   - 异常 catch（`:3471-3482`）→ `revertGateIfStillHeld`（`:2626-2645`，读**最新**盘态，仅当 `current.status === 'gate'` 才恢复为 `previousStatus`）+ reject。
   - 空验收失败（`:3485-3490`）→ 同样 revert + reject `GATE_FAILED`。
6. 结果判定：`verdict = outcome.ok ? (reviewRequired ? 'review' : 'done') : 'rework'`（`:3494-3495`），`reviewRequired` 来自 `needsReviewOf(task, settings.reviewPolicy)`。
7. 写终态：`next = deps.applyReceipt(gateState, id, {verdict, note, plainSummary, evidence, redProof}, at, settings.maxAttempts)`（`:3505-3513`；`src/host/team/dispatch.ts:1365 applyReceipt` 按 verdict 设 `done/review/rework + evidence`、清 `waitingOn/rework` 等）。`applyReceipt` 是 `review` 字段的唯一写入点。
8. 失败回发（`:3535-3555`）：未通过/红证拒 → `await deps.sendMessage(...)` 回发成员（rework 路径）。
9. `notices.push(...(await deliverPeerHandoffs(gateState, next)))`（`:3560`）——**`applyReceipt` 之后、最终落盘之前还有一个 `await`**。
10. 终态落盘：`:3569-3582`，`if (updated?.status === 'review') { saveState(next); try { await deps.dispatch(next) } catch {...} } else saveState(next, 'task-terminal')`；最后 `return accept(sessionId, notices, runId)`（`accept` 内 `snapshot()` fresh load + `refreshUsage` 写盘，`:2132-2140`、`:2256-2266`、`:2075-2130`）。
11. `saveState(state, cause)`（`:944-962`）：`recordRunMemory(state)` 同步文件写 → `saveWithCas(deps.store, state)` → `try { deps.onRunChanged?.(sessionId, runId, cause) } catch {}`（**通知异常被吞**）。

### 2.2 `saveWithCas` 的语义边界（`src/host/store.ts:690-714`）

- `base = store.baseline(runId)`：`withRunLock` 拿到锁时记下的**盘上原始态**（`:716-744` 的 `RunLockFrame.bases`；`baseline()` `:780-786`）；拿不到才现 `store.load`。
- 循环（最多重试 2 次）：`store.save(current, { expectRev: current.rev })`；遇 `StaleWriteError`（锁外有人写过盘）→ `fresh = store.load(runId)`；`current = base === null ? { ...current, rev: fresh.rev } : mergeRunState(base, current, fresh)`（`:712`）；**超过 2 次抛 `StaleWriteError`，不静默覆盖**。
- `RunsStore.save(state, options)`（`:838+`）：显式 `expectRev` 与 `diskRev` 不等直接抛；锁内且**无**显式 `expectRev` 时只做 `expected = max(stateRev, frame.revs)` 检查后**重基为盘上 rev 并整份覆盖写**（不合并）；写后刷新 `frame.revs`。⇒ 所有「不是经 `withRunLock` + `saveWithCas`」的 `store.save` 都是**整份状态写**，只要手里 `state` 是 `load` 之后跨过任何 `await` 的旧快照，就会把别人写好的终态倒回去。
- `mergeRunState(base, ours, theirs)`（`:660-668`）→ `mergeValue/mergeRecords`（`:611-633`）：`ours === theirs → ours`；`ours === base → theirs`；`theirs === base → ours`；数组按身份（`tasks` 按 `id`）递归；标量冲突 `warnMergeConflict` 后**取 ours**；结果 `{ ...merged, version, rev: theirs.rev }`。
  - **推论（决定排除项）**：凡终态 `ours`（`done`/`review`）经 `saveWithCas` 与 base（拿锁时 `gate`/`running`）合并，`status` 只能是 `ours`（`done`/`review`），**不可能产出 `gate`**（`theirs` 无论是 `running`/`gate` 都落到 `theirs===base → ours`，其余冲突取 ours）。⇒ 「回退成 `gate`」不是 `saveState(next done+evidence)` 的 CAS merge 产生的，而是**有人把一份 `status='gate'` 的整份旧快照直接写回盘**（或终态 `next` 的 `saveState` 根本没落到盘且盘上残留的是 `saveState(gateState)` 那份）。

### 2.3 无锁整份写盘点（候选回退写者清单，均实读）

- `src/host/tools.ts:850`（`auto_team_plan` 新建 plan：直接 `deps.store.save(state)`；随后 `deps.autoDispatch?.(..., 'plan-saved')`）。
- `src/host/tools.ts:1659`（`auto_team_add_tasks`：`deps.store.save({ ...state, plan: extended.plan })`；load 后无 await）。
- `src/host/index.ts:317` `recordProgress`；`:436` `runAutoReceipt` 成功 `store.save(next)`；`:447/:459` `recordSilentFinish`；`:725` `recordMemberIdle`（循环内 load→改→save）；`:1296` 成员退出事件；`:1348` `recordUsage`；`:1394` `auditRoute`。
- `src/host/team/trigger-bus.ts:120` append（`const current = deps.store.load(runId); deps.store.save({ ...current, triggers: [...] })`）。
- `src/host/team/auto-dispatch.ts:265`（锁内 fresh load 后 `deps.store.save(advanced)`，无 `expectRev`）。
- `src/host/team/watcher.ts:732`（自愈后 `deps.store.save(state)`）、`:822`（对账后 `deps.store.save(next)`，均在 `withRunLock` 内）。
- 另：`src/host/tools.ts:760-790` revise 路径只读 `target` 不保存；`src/host/plan/plan.ts:355 revisePlan` 不改任何任务 `status → 'gate'`（只 patch 非冻结任务；done/skipped/cancelled 属 `REVISION_FROZEN_STATUSES`，`:437` 返回失败；`src/host/bridge.ts:1059-1135 reviseRunUnlocked` 作废任务的下游置 blocked、已决任务跳过，`await deps.interruptMember`（`:1110` 附近）在 `saveState(next,'plan-saved')` 之后且不回写任务状态）⇒ **修订路径不是把 done 写成 gate 的来源**（但它在锁内跨 await 后仍用入口快照 saveState，是同类风险模式）。

### 2.4 门禁失败两条回退路径（`revertGateIfStillHeld`，`:2626-2645`）

- 已按 r70 修复：读**最新**盘态，仅当 `current.status === 'gate'` 才恢复 `previousStatus`，不再用调用时快照覆盖已落盘的 `review`/`done`。r70 测试头注释（`test/r70-receipt-race.test.ts:1-19`）记录的历史事故：「r70 实跑 t12 停在 `status=gate` + `evidence exit 0` + `autoReceipt exit 0`，7 分钟无人自愈，队长手工重跑 `auto_team_receipt` 才恢复」，当时三处修复：① `receiptInflight` 并发回执去重；② `revertGateIfStillHeld` 只认最新盘态；③ `runAutoReceipt` 成功判据（本次 act 真跑门禁且任务从 running 推进到非 running 非 gate）。
- r90 复发说明 r70 的三条不变量没有覆盖**锁外整份旧快照回写**这一类写者：r70 事故是「两路 receipt 并发」，r90 是「回执通过后，一条带 `gate` 旧快照的整份写把终态抹掉」。

---

## 3. 根因结论（分「已证实」与「推断」两栏）

### 3.1 已证实（有盘面/消息/代码行证据）

1. **终态丢失是事实**：t5/t6/t13、grw t4 均在回执通过后再次进入 receipt 时被判为「非 done/非 review 而重跑门禁」（成员 t5 回执走出完整门禁结果、两次队长重提都真跑了门禁、grw `autoReceipt.at=11:27:48` 与 `evidence.at=11:39:06` 错位）；mqz 17:29 盘上 t6 的 `evidence.at=16:57:12.926` 只来自队长重跑 ⇒ 成员 15:57:59 写的 `done + evidence` 被覆盖。
2. **能产出「`gate` + 旧字段」盘面的代码只有两处**：`bridge.ts:3443-3451` 的前置 `gateState`（`...item` 保留旧 `evidence`/`review`）——解释了 r70 t12 与 grw t4 的「`gate` + `evidence exit 0` + 保留 `review`」；以及一条 `status='gate'` 旧快照的整份写回（`store.ts:838+` 锁内无显式 `expectRev` 时的重基覆盖，或任何锁外 `store.save(staleState)`）。
3. **`saveWithCas` 的 merge 不会把 `done/review` 改成 `gate`**（§2.2 推论）。故根因在「锁外/跨 await 的整份写」或「终态 `saveState(next)` 未落盘而盘上残留 `gate` 前置态」二者之一；其中**回退时刻盘面被读为非 done** 已被证。
4. **tick 未自愈的判据障碍**：`src/host/team/watcher.ts:599 advanceStuckGates` 只在 `task.evidence !== undefined` 且 `stuckGateOf(task)` 有判定时修复，否则 `continue`（`:617` 附近）；修复动作是 `applyReceipt(... 'done'|'review'|'rework')` + 写一条 `messageId=stuckGateKeyOf(task)` 的 `captain→user` 记录（幂等）；若被回退到的盘面是「`gate` 且无新 evidence」（t6 的形态：成员回执整份丢，盘上只有 `gateState`），**该任务永远被跳过，不可能自愈**。r85 设计文档 `docs/teamflow/2026-12-18-r85-receipt-watchdog/01-design.md:508` 已写明不处理「`status==='gate'` 但无 evidence」残留。r66 的 e2e 固化了「`gate` + `evidence.exitCode=0`」形态下 tick 自愈；r90 现场证明还存在「`gate` 无 evidence」的不可自愈形态。
5. **派发停摆的闸门**：`watcher.ts:681-840 tick` 是单飞 `busy` 守卫（`if (busy) return 0; busy = true; try { ... } finally { busy = false }`）；整轮里依次 `await deps.onDispatchTick()`（`index.ts:975-988`：`autoDispatcher.tick()` + `scanAwaitingReceipts` + `sweepStuckReceipts`）、对每个 run `await store.withRunLock(runId, async () => { ... advanceStuckGates ... reconcileMembers ... await deps.listMembers/sendMemberMessage ... await deps.onPoll(next) ... })`，`onPoll` 是 `await bus.poll(state)`（宿主 HTTP，`index.ts:989-992`）。**任一 await 悬挂（等 run 锁、`dispatchReady` 内部 spawn、`listMembers/sendMemberMessage` 宿主端口、`bus.poll` 网络）都会让 `busy` 永久为 `true`，之后每 1.5s 的 tick 第一行就 `return 0`**——既到不了 `advanceStuckGates`（不自愈），也到不了 `onDispatchTick`（自动派发停）。外层 `catch {}` / `warn` 若未落日志，就表现为「静默停摆」。这正是 t6（15:57:59 卡住）+ 派发停约 58 分钟的机制。
   - 旁证：队长手工 `auto_team_receipt` 走 `bridge.act` 自己的 run 锁路径（与 tick 的 `busy` 无关），所以能立刻跑通并落 done——「人工重跑有效、自动自愈永远无效」正是 `busy` 悬挂而非锁被回执长期占用的特征（若锁被占，手工回执也拿不到锁）。

### 3.2 推断（待红证测试固定，不写成事实）

- **具体回退写者尚未从运行期日志锁定**：所有已列无锁 `store.save` 点本身都是 sync `load→save`（点内无 await）；能把 `gate` 旧快照带过异步间隙的来源候选：
  - (A) `tools.ts:330-380` 等同步块在 `await bridge.snapshot/act` 之前已读出的 `state`，之后在另一条异步链里被 `store.save` 回写（`snapshot → refreshUsage` 的 `store.save(updated,{historyNeutral:true})` 见 §2.1-11，若 `snapshot()` 读取后宿主端口/回调间有重入窗口则可能把旧 status 整份写回）；
  - (B) `bridge.ts:3569-3582` 终态 `saveState(next)` 在 `deliverPeerHandoffs` 的 `await`（`:3560`）之后才调用：期间若有另一写者读了 `gateState` 盘面并写盘，`saveWithCas` 会走 merge（按 §2.2 取 `ours` 终态，安全）；**但**若 `saveWithCas` 重试 2 次仍 `StaleWriteError`，异常抛回工具层——成员工具结果会是 error，而 t5/t6 的成员消息显示成功被接受，说明失败点不在终态 save（或失败发生在 `accept` 返回之后? 不成立）。故 (B) 仅作排除项列出；
  - (C) 桥外直接改写 run JSON（另一实例、测试桩/脚本、旧版本进程）：r90 现场 `run-mxydvzfp-mqz.json` 17:35 仍在被写而面板会话无对应动作，需查是否并发宿主实例写同一目录；
  - (D) `auto-dispatch.ts:265` 锁内 `store.save(advanced)` 无 `expectRev`：`advanced` 来自 fresh load 后 `advancePlanToDispatching`，只动 plan/tasks 的派发字段，理论上不改 status；但若在锁内 await 之后用旧 `advanced` 写盘，可造成整份覆盖（需检查 `dispatchOnceLocked` 内 `await deps.dispatch` 前后是否都用同一 `advanced` 对象）。
- **tick `busy` 悬挂的具体 await 点未拿到运行期栈/日志**：候选见 §3.1-5；红证测试用「卡在 `onPoll`/`listMembers` 的 watcher」即可确定性复现「busy 悬挂 → 64 次 tick 全部 return 0、advanceStuckGates 计数为 0、补派发次数为 0」。
- grw t4 若其 `gate` 盘面确实带 `evidence exit 0`（旧字段），则按 `advanceStuckGates` 判据 1.5s 内就应自愈；实际停了约 11 分钟 ⇒ 该现场要么 `busy` 已悬挂，要么 `stuckGateKeyOf` 命中已有 messageId 被幂等跳过，要么 `task.evidence` 被回退写清掉（盘面最终 `evidence.at=11:39:06` 是重跑后的）。需用 run JSON 的 `messages` 中是否含 `消息键` 对应 key 进一步区分（待 t2 实现时补一条断言）。

---

## 4. 可失败的红证测试设计（每条改回错误实现必红）

> 原则：先在**未修复代码**上跑出非 0 退出码并留 `tail` 证据（先红），再修复转绿。全部用真 `RunsStore` + 真 `watcher.tick`/`bridge` + 临时目录夹具（参照 `test/r66-stuck-gate-e2e.test.ts`、`test/r70-receipt-race.test.ts` 的 harness）。

1. **红证 T1（`gate` 无 evidence 不可自愈 → 必须显式可判）**：夹具 `t1(status:'gate', evidence:undefined) + t2(blocked, dependsOn:['t1'])`，跑真 `tick`。当前实现：t1 仍 `gate`、t2 仍 `blocked`（`advanceStuckGates` 跳过）。修复后期望：按 `gateState` 的前置证据/回退记录可判定「无证据的残留 gate」并给出确定性收口（回 running 供成员重提，或带 `messageId` 幂等记录告警），并断言 t1 不再永久 `gate`。
2. **红证 T2（终态回退写门禁）**：在 `receipt` 进入门禁 await 期间，用「锁外整份旧快照写盘」（模拟 `store.save(staleGateSnapshot)`）写入 `status:'gate'`；当前实现下随后终态 `saveState(next done+evidence)` 依赖 `saveWithCas` 重试/merge，若旧写者的 snapshot 覆盖了 `evidence` 或 `busy` 悬挂则盘上停在 `gate` → 断言盘上最终 `status==='done' && evidence.exitCode===0`（修复前必须能构造出红：在未修的 `bridge.ts:3443-3451` 把 `...item` 改为 `{ ...item, status:'gate', evidence: undefined }` 后 T2 通过；恢复成 spread 保留旧字段则 T2 关于「`gate+旧evidence` 不得被当成已通过」的断言红）。
3. **红证 T3（watcher busy 悬挂 → 自愈与派发停）**：注入 `onPoll`（或 `listMembers`）首次 `await` 永不 resolve；在 3 秒内调用 `tick()` 至少 2 次。当前实现：第 2 次 tick 返回 0（`busy` 为 true），`advanceStuckGates` 未被再次调用，`onDispatchTick` 调用次数停在 1。修复后：加超时/看门狗（如 tick 内 `Promise.race` 超时 + `busy` 在超时后释放，或拆出独立的 1.5s 自愈/派发定时器）→ 第 2 次 tick 必须重新进入（断言 `onDispatchTick` 次数 ≥2 或 `busy` 被超时复位）。**变异**：去掉修复的复位/超时 → 红。
4. **红证 T4（`stuckGateKeyOf` 幂等误跳）**：夹具 `t1(status:'gate', evidence:{exitCode:0,...})` 且 `messages` 已含同 key 的 `captain→user` 记录但 t1 仍 `gate`。当前实现：`advanceStuckGates` 因 key 已存在跳过；修复后：要么 `applyReceipt` 已推进后再无 gate，要么幂等键与「已实际推进」绑定（不存在 gate 但无推进）→ 断言 t1 终态非 gate。**变异**：把幂等改成「只要 messageId 在就信任」→ 红。
5. **红证 T5（终态写失败不得静默）**：让 `saveState(next)` 的 `saveWithCas` 连续 2 次 `StaleWriteError`（并发锁外写者）。当前实现：异常抛回工具层（成员收到 error），但若工具结果被上层吞掉/未告警则表现为静默悬空；修复后：必须写入 `alert`/`notices` 且 `revertGateIfStillHeld` 不得把 `review` 抹回 `gate`（复用 r70 T20② 夹具，断言盘面 `review` 存活）。**变异**：删掉 `revertGateIfStillHeld` 的「只认最新盘态」→ 红。

---

## 5. 修复落点（`path:line`）

| 编号 | 落点 | 修什么 | 回滚方式 |
|---|---|---|---|
| F1 | `src/host/store.ts:690-714`（`saveWithCas`）+ `:838+`（`save` 无 `expectRev` 的锁内重基整份覆盖） | 让**所有** `store.save(state)` 路径带 CAS 或强制经过 `saveWithCas`：无显式 `expectRev` 的整份写若 `diskRev > stateRev` 一律 `StaleWriteError` + merge，而不是静默重基覆盖；`inLock` 重基仅允许 `frame.revs` 与 `stateRev` 一致时发生 | 单提交回滚即可（不改盘面格式） |
| F2 | `src/host/bridge.ts:3443-3451`（`gateState` 构造） | 置 `gate` 时显式清/快照旧 `evidence` 与 `review` 的归属（如把旧 `evidence` 存入 `gateState` 之外的 ledger 字段），避免「`gate` + 旧 evidence」被误判为当前门禁结果；或引入 `gateAttemptAt` 让 `advanceStuckGates` 只认本次 attempt 的证据 | 纯新增字段，旧 runner 忽略即可 |
| F3 | `src/host/team/watcher.ts:599-650`（`advanceStuckGates`） | 处理「`gate` 且无 `evidence`」残留：给出可判定的收口路径（带 `at`/`messageId` 幂等）；`stuckGateKeyOf` 的幂等键纳入 `evidence.at`/attempt 代次，避免旧 key 挡住新证据，或避免只凭 messageId 跳过实际未推进的 gate | 新增分支走 `paused`/`plan 终态` 守卫同款门控，可通过配置关闭 |
| F4 | `src/host/team/watcher.ts:681-840`（`tick` busy 单飞） | tick 内每个 await 加超时/看门狗，超时后复位 `busy` 并告警；或把「自愈（advanceStuckGates）」与「派发（onDispatchTick）」从同一 busy 域拆开，互不拖死；`catch` 一律 `warn` 到可观测日志 | 看门狗超时阈值走设置项，默认关闭即旧行为 |
| F5 | `src/host/index.ts:975-992`（`onDispatchTick`/`onPoll`） | `onPoll` → `bus.poll` 与 `listMembers/sendMemberMessage` 宿主端口调用加超时（`Promise.race`），防止单次宿主端口悬挂永久毒化 watcher | 超时配置化 |
| F6 | `src/host/bridge.ts:3560-3582`（`deliverPeerHandoffs` 在终态落盘前 await） | 先把 `next`（done/review）落盘，再做 `deliverPeerHandoffs`/`deps.dispatch`（`review` 分支的 `await deps.dispatch(next)` 也放到 `saveState(next)` 之后——当前 `:3569` 已是 save 先于 dispatch，保持），消除终态未落盘的 await 窗口 | 调整顺序，纯局部改动 |

---

## 6. 边界、迁移与回归清单

- **不改盘面 schema**：F1/F4/F5 为行为/防御性改动；F2/F3 只新增可选字段（`gateAttemptAt` 等），旧 run JSON 缺省视为 `undefined`（按旧语义），迁移无需回填。
- **边界条件**：多 run 并行（`withRunLock` 按 `runId` 隔离）；`paused`/plan 终态不推进；`reviewPolicy` 为 `code` 时 `src/` 写域走 `review` 而非 `done`（`needsReviewOf`）；`maxAttempts` 用尽转 `failed`；空验收错误走 `revertGateIfStillHeld` 且只认最新盘态；soft delete/`cancelled` 任务不复活。
- **单点真值**：`evidence`/`review` 的写入点收敛为 `applyReceipt` 一个；`gateState` 只表达「正在跑门禁」，不得作为任务证据来源被下游消费。
- **回归命令**：
  - 定向：`node --test test/r66-stuck-gate-e2e.test.ts test/r70-receipt-race.test.ts test/r90-gate-stuck*.test.ts`
  - 全量（收尾一次）：`pnpm typecheck && pnpm test && pnpm build`
  - 验收：`test -s docs/teamflow/2026-12-22-r90-gate-stuck-fix/01-diagnosis.md && grep -q '根因' ... && grep -q 'advanceStuckGates' ... && grep -q '红证' ... && grep -q '修复' ...`
- **改回错误实现会变红**：§4 五条红证逐条给出变异点；另：`grep -c 'store.save(' src/host` 锁外调用点必须有测试覆盖（或用类型/封装把无 CAS 的 `store.save` 限制在锁内）。

## 7. 本卡验收自检

- 本文含：时间线证据（两现场）、根因结论（§3，已证实/推断分栏）、`advanceStuckGates`、红证测试设计（§4）、修复落点（§5）、边界与回归（§6）。
- 未修改任何产品代码（架构师只写诊断）。
