# r64 返工流程回归 · QA 报告（任务卡 t3）

- 日期：2026-11-27
- 范围：返工必须有**理由 / 有人接 / 失败可见**，杜绝「静默 rework」
- 被测实现：`src/host/team/dispatch.ts`（返工卡 / 投递闸门 / 返工用尽）、`src/host/team/watcher.ts`（孤儿兜底）、`src/host/tools.ts`（`reworkTasks` 投影）
- 新增测试：`test/r64-rework-process.test.ts`（8 例，真 `RunsStore` 落盘 + 真 `createBridge()`；无 mock store）

## 1. 本轮要杜绝的三种静默状态

1. **静默返工卡**：返工派发复用通用 `resumeText(task)`（「补齐未完成部分」），成员看不到上次退出码、门禁证据尾部、人工打回理由，只能盲改 → 返工退化成「再跑一遍同样的东西」。
2. **静默投递失败**：`sendMessage` 抛错/返回 `ok:false` 时任务照样被翻成 `running` —— 成员没收到新指令、任务显示在跑，直到 artifact 过期才被发现；或反过来什么都不写，用户看不到「卡在投递」。
3. **静默返工用尽**：`attempts` 达 `maxAttempts` 直接转 `failed`，账本只有 `member → captain`，用户收不到「为什么停下、下一步做什么」。

## 2. AC 与可执行判定

| AC | 判定（测试名） | 反向验证：错误实现下是否变红 |
|---|---|---|
| ① 返工卡文案 | `r64① 返工卡带齐证据…` —— 断言含 `第 2/3 次返工`、`退出码：7`、证据尾部（`AssertionError…`）、两条 review reasons、验收命令原文、`只改失败的部分` | 返回 `resumeText` → 红（变异 A 实测） |
| ① 长证据截断 | `r64① 长证据按码点截断…` —— 1500 个哨兵码点：代码块内恰 1200 码点、等于前 1200、第 1201 个不出现、含 `证据已截断` 与 `原文共 1500 字符` | 不截断/截尾/无标记 → 红 |
| ② 投递失败不翻 running | `r64② 投递抛错…` —— `skipped == [{t1, DELIVERY_FAILED}]`、任务仍 `rework`、`lastDispatchError` 含真实原因、一条 `captain → user` 投递失败提示、**0 条** captain→member 派发记录 | 照样翻 running → 红（变异 B 实测）；不写 lastDispatchError / 不发 skip → 红 |
| ② 成功后唯一派发记录 | `r64② 下一轮投递成功…` —— 状态 `running`、`lastDispatchError` 清除、`attempts` 不变、账本**恰 1 条**带 `【返工派发】` 的记录、不 spawn | 重放/失败那轮也记账 → 红 |
| ③ 返工用尽可见 | `r64③ 返工用尽…` —— `attempts=2/2` → `failed`；一条 `captain → user`（`【返工用尽】`，含 taskId `t1`、`2/2`、`下一步`、`改验收后重跑`）；重放回执通知数仍为 1 | 不补通知 → 计数 0 红；不去重 → 重放后 2 红 |
| ④ 孤儿兜底 | `r64④ 成员已死的 rework…` —— `dispatchTaskIds=['t1']`、任务状态不变、死绑定 `retired:true` 且落盘可读回 | 不判成员死活 → dispatchTaskIds 空，红 |
| ④ 收口提示幂等 | `r64④ terminated 计划里的 rework…` —— 首次 `notifiedTaskIds=['t1']`、不再派发；提示含 taskId / `计划已收口` / `请重开计划`；二次扫描 0 条且账本长度不变 | 提示不去重 → 二次 +1，红 |
| ⑤ reworkTasks 形状 | `r64⑤ reworkTasks 形状逐字段…` —— 只列 `t1(rework)`、`t2(failed)`；键集合恰为 `attempts/maxAttempts/lastExitCode/reasons/lastDispatchError/taskId`；无证据时 `lastExitCode` 缺席、无失败时 `lastDispatchError` 缺席；全 done 时字段**整体缺席** | 过滤放宽 → 任务列表不一致红；写空数组 → `'reworkTasks' in out` 为 true 红 |

## 3. 门禁证据（实际执行，未收窄）

```
pnpm typecheck && pnpm test && pnpm build        →  exit 0
ℹ tests 1549
ℹ pass 1549
ℹ fail 0
ℹ duration_ms 9209.739625

pnpm build → exit 0（lib/index.js 758.80 kB、lib/client.js 655.8 kB）
node --input-type=module -e "await import('./lib/index.js')"  → exit 0
node --input-type=module -e "await import('./lib/client.js')" → exit 0
npm pack --dry-run → 含 lib/index.js / lib/client.js / cordis.patch.yml
```

定向复跑（只跑本卡）：

```
node --test test/r64-rework-process.test.ts
ℹ tests 8   ℹ pass 8   ℹ fail 0
```

基线说明：任务描述写「当前基线 1517」，实测 1549 = 上游 t1/t2 已合入的新增用例 + 本卡 8 例；**以实跑为准**，不是本卡导致基线漂移。

## 4. 变异证据（⑥，逐字节还原）

源文件 `src/host/team/dispatch.ts`，变异前 SHA-256 = `7114f2e5830790f49a50d0cb2dfc85c6705e9347d2ea454c8fce0f0387c49fe0`。

**变异 A：返工卡退回 `resumeText`**（在 `reworkCardText` 函数首行 `return resumeText(task)`）

```
✖ r64① 返工卡带齐证据…
✖ r64① 长证据按码点截断…
✖ r64② 下一轮投递成功…（卡文案不以【返工派发】开头）
ℹ tests 8  ℹ pass 5  ℹ fail 3
```

**变异 B：投递失败照样翻 `running`**（在 `deliveryError` 分支补 `patchTask(..., { status: 'running' })`）

```
✖ r64② 投递抛错…
✖ r64② 下一轮投递成功…
ℹ tests 8  ℹ pass 6  ℹ fail 2
```

还原校验：两次变异后 `cp` 回备份，SHA-256 均与变异前逐字节相等（`RESTORE-OK byte-identical`），`grep -c MUTATION src/host/team/dispatch.ts` = 0，恢复后定向复跑 8/8 绿。`git status` 里 `dispatch.ts` 仍为 M 是上游 t1/t3 的实现改动，不是变异残留。

## 5. 缺陷

本轮**未发现实现缺陷**：AC ①–⑤ 全部通过，两条变异均按预期变红。  
唯一需要在报告中提示的是：`test/r64-rework-orphan.test.ts`（t2 卡）与本卡在 ④/⑤ 上有重叠覆盖，属有意为之（本卡按 t3 验收口径自包含），不是重复缺陷。

## 6. 未验证项（全绿不等于真机可用）

1. **真机面板未验**：返工卡在成员会话中的实际呈现（Markdown 代码块、截断标记）、`reworkTasks` 在 `auto_team_status` 真实模型上下文里的可读性、面板「上次派发未送达」行的真机渲染，均未在 51452 GUI / 第二宿主上验证。
2. **真实宿主 `sendMessage` 失败形态未验**：本测试用「抛错」与「返回 `ok:false`」两种模拟；真实宿主在会话关闭 / spawn 队列满 / 权限拒绝时到底是 resolve `ok:false` 还是 reject、`error` 文案是否可读，未在真机抓取。
3. **真实 `settings.maxAttempts=5` 的端到端未验**：`reworkCardText` 的分母由 `deps.maxAttempts()` 注入，单测走 3/2 两个值；设置页改值 → 落盘 → watcher 读取的整链未在真机跑。
4. **并发/时序未验**：只验证单轮 `dispatchReady` 的幂等与落盘；多任务同时返工、`onDispatchTick` 1.5s 周期内重试、进程重启后 `lastDispatchError` 的可见性未做压力验证。
5. **权限/写域**：本卡写域为 `test/`、`lib/`、`docs/teamflow/2026-11-27-r64-rework-process/`；`lib/` 由 `pnpm build` 重新生成（非手改），未额外验证其他产物。

## 7. 复验方式

```bash
cd /Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team
pnpm typecheck && pnpm test && pnpm build
node --test test/r64-rework-process.test.ts    # 定向，8 例
```
