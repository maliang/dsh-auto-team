# QA 复核报告 · r69「设置里内置角色的默认模型保存无效 / 重开丢失」

- 复核人：qa-role-model（独立复核，只读 + 本报告）
- 复核时间：2026-12-08 17:55 → 18:15（Asia/Shanghai）
- 仓库：`/Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team`，版本 0.2.25，HEAD `5ff34b8`
- 复核对象（两个快照，均为未提交工作区）：
  - **快照 A（17:55，第一轮）**：父任务描述的 4 处修复 + `test/zz-r69-role-model.test.ts` 7 例。
  - **快照 B（18:06，最终交付）**：在 A 之上追加「技能库写入成功门」——`src/client/viewmodel.ts#applySkillMutation`、`RoleEditor.tsx` 五个技能写入口的 `setLibrary` 搬进成功回调、`zz-r69` 扩到 9 例。**最终结论以 B 为准**，A 的结论保留作为第一轮证据。
  - 期间 `test/r65-blocked-semantics.test.ts` 由另一位同事重写（内联化真机夹具 + `R65_REAL_RUN` 可选钩子），**不是本次 r69 代码**，本报告单独归因。

## 0. 结论

**通过（pass），不需要返工。** 修复打在根因上；闸门划分符合「配置是全局单份、推进属于某个团队会话」的语义，且没有把契约放宽到危险区；乐观提示在**渲染路径**上已清干净（字面「已提交」仍有两处非渲染残留，见 §3.3）；9 条新用例**不是恒真**（6 个方向变异全部必红并已还原）；门禁在快照 B 上全绿；既有红 `r65 ④` 已独立确认是**夹具失效**且只在干净树上红。

设计问题（`CONFIG_ACTIONS` 是否过宽）正面回答见 §4：**不应收窄为 `saveRole`/`saveSettings`+`toggle`**，现集合与语义自洽；但 `restoreDefaultRoles` 是该集合里唯一真正破坏性的成员，本次修复把它从「点了没反应」变成「一点就抹掉用户的模型/提示词自定义」，建议按 §6 的三条非阻断项跟进。

## 1. 复核方法与基线

- 起始工作区（`git status --porcelain`，已存 `/tmp/r69-qa/status.start`）：
  `M lib/client.js`、`M lib/index.js`、`M src/client/RoleEditor.tsx`、`M src/client/SettingsPage.tsx`、`M src/client/viewmodel.ts`、`M src/host/bridge.ts`、`M test/bridge.test.ts`、`?? test/zz-r69-role-model.test.ts`。
- 复核期间全程**未写入** `src/`、`test/`、`package.json`：所有编辑只在 `/tmp/r69-qa/` 内做，变异脚本改完立即 `cp` 回备份并比对 sha。
- 变异/还原自检：每个变异还原后与备份 `shasum` 逐字一致；快照 B 冻结副本 `src/client/RoleEditor.tsx`、`src/client/viewmodel.ts`、`test/zz-r69-role-model.test.ts` 在全部变异后与冻结副本 sha 相同（`e9805ed3c711` / `b0f989505e90` / `133fc6e50076`）。

## 2. 验证点 ①：修复是否真的打在根因上

### 2.1 闸门位置（唯一判据点）

`src/host/bridge.ts` 的 `preflightGate`（约 :2240-2252）：

```diff
-  if (action.type !== 'toggle' && flags[sessionId]?.enabled !== true) {
+  if (!CONFIG_ACTIONS.has(action.type) && flags[sessionId]?.enabled !== true) {
     return reject('NOT_ENABLED', NOT_ENABLED_TEXT, sessionId, undefined, runId)
```

新增集合（bridge.ts:570 附近）：

```ts
const CONFIG_ACTIONS: ReadonlySet<PanelAction['type']> = new Set<PanelAction['type']>([
  'toggle',
  'saveRole',
  'deleteRole',
  'restoreDefaultRoles',
  'saveSettings',
])
```

全仓 NOT_ENABLED 判据只有两处（`grep -rn "NOT_ENABLED" src/host/*.ts`）：

- `src/host/bridge.ts:2248` —— `preflightGate`（本轮唯一改动点，全部动作共用）；
- `src/host/bridge.ts:2389` —— `admissionOf`（`dispatch` 专属第二道锁，未启用 → `NOT_ENABLED`），**仍按 `flags[sessionId]?.enabled !== true` 判，未被放宽**。

`executeActionUnlocked`（bridge.ts:2453-2461）第一件事仍调 `preflightGate`，所以 `confirmPending` 的重放同样过闸；`actUnlocked` 里 `confirmPending`/`rejectPending` 在闸门**之前** `resolvePending` 返回 —— 这两条是「确认一条已经存在的待确认动作」，不属于推进，未启用时也不会新增副作用（且它们不在 `CONFIG_ACTIONS` 里，非确认路径仍被拦）。

### 2.2 成员集合与 `PanelAction` 逐一对应（26 个 type 全列）

`src/shared/types.ts:1383` 起共 26 个 `type`，`CONFIG_ACTIONS` 的 5 个名字全部命中真实联合成员，无拼写漂移、无多余名字：

| 放行（5） | 仍被未启用闸门拦（21） |
|---|---|
| `toggle`（原就放行） | `dispatch`、`cancel`、`resume`、`cancelTask`、`skipTask`、`receipt`、`reviewTask`、`updateAcceptance`、`pauseTask`、`resumeTask`、`pause`、`resumeTeam`、`forceParallel`、`closeRun` |
| `saveRole`、`deleteRole`、`restoreDefaultRoles`、`saveSettings` | `setTaskRole`、`message`、`resume`（成员继续）、`saveMemory`、`deleteMemory`、`curateMemory`、`confirmPending`、`rejectPending` |

语义核对：放行的 5 个**只写全局单份配置**（`~/.dsh/auto-team/roles/*.json`、`settings.json`），没有 `runId`/`taskId` 语义；被拦的 21 个要么推进/收口某个 run，要么写该会话的共享记忆，要么是成员/任务级操作 —— 与「配置是全局一份、推进属于某个团队会话」完全对得上。`setTaskRole` 虽然"改角色"，但改的是 **run 内某个任务卡的角色**（任务级、推进面），留在闸门内是对的。

### 2.3 真实宿主上的根因复现（快照 A 的旧产物 + 真机）

在隔离宿主（见 §6）上先用**旧 build**（`lib/index.js` sha1 `6407e460…`，`grep -c CONFIG_ACTIONS` = 0）验根因：

```
POST /api/auto-team/act  {"sessionId":"current","action":{"type":"saveRole",…model…}}
→ {"rejected":{"code":"NOT_ENABLED","message":"自动团队未启用：请先在输入框内的「自动团队」选项处启用"}}
   磁盘 architect.json 的 model 字段仍缺失
```

同时证明「flags 按会话 id 键控、设置页那个键永远不存在」：

```
POST act {"sessionId":"session-9d8f6a0d-…","action":{"type":"toggle","enabled":true}}
→ notices ["自动团队已启用：队长可以拆解目标并派发成员"]
GET snapshot?sessionId=session-9d8f6a0d-…  → enabled = True
GET snapshot?sessionId=current              → enabled = False
~/.dsh/auto-team/sessions.json → {"session-9d8f6a0d-…":{"enabled":true,…}}   ← 没有 "current" 这一条
```

客户端确凿地只发 `'current'`：`src/client/slots.ts:351` `return typeof binding === 'string' && binding !== '' ? binding : 'current'`、`:366` 「root 座位宿主不传参……统一兜底 'current'」。**根因成立：旧闸门把设置页的每一次写动作都判成 NOT_ENABLED，磁盘一字不改。**

## 3. 验证点 ②：契约没被放宽到危险区

### 3.1 推进类/记忆类仍被拦（真实宿主，快照 B）

用**新 build**（`lib/index.js` sha1 `c33f577b…`，`grep -c CONFIG_ACTIONS` = 4）在隔离宿主上：

```
POST act {"sessionId":"current","action":{"type":"dispatch"}}   → NOT_ENABLED
POST act {"sessionId":"current","action":{"type":"resume"}}     → NOT_ENABLED
POST act {"sessionId":"current","action":{"type":"saveMemory","track":"public","name":"conv","body":"- a"}} → NOT_ENABLED
```

用例守住：`test/zz-r69-role-model.test.ts` 的 ③（dispatch/resume/cancel/saveMemory 逐个断言 NOT_ENABLED）；`test/bridge.test.ts` 的批量用例仍覆盖其余 16 个动作的 NOT_ENABLED。

### 3.2 `validateModel` 语义未放宽

`src/host/roles/repo.ts:343-377` 未改动（`git diff -- src/host/roles/repo.ts src/host/settings.ts package.json` 为空），仍是：

- 两字段全空 = 跟随会话默认（合法）；
- 只填一个 → `模型指定不完整：缺 <missing>（当前只填了 …）。要跟随会话默认请两个都留空`；
- 含空白 → `provider/model 不能包含空白字符（收到「…」）`；`reasoningEffort` 只收 `low|medium|high`；
- `normalizeModel`（宽松、只用于读盘）没有被接到写入路径上。

真实宿主实测（快照 B）：

```
POST act {"sessionId":"current","action":{"type":"saveRole","role":{…,"model":{"provider":"magpie","model":""}}}}
→ {"rejected":{"code":"BAD_REQUEST","message":"模型指定不完整：缺 model（当前只填了 provider=magpie）。要跟随会话默认请两个都留空"}}
   architect.json 与该请求前逐字相同（cmp 通过）→ 失败即不落盘，无静默回退
```

用例：④（半填 + 含空白两条，断言 BAD_REQUEST 且磁盘逐字不变）。

### 3.3 乐观提示是否清干净

- **渲染路径零残留**：`grep -rn "已提交" src/client/` **不是零命中**，共 2 条，且都不是渲染文案：
  - `src/client/RoleEditor.tsx:55` —— 注释，说明旧实现为什么错（「旧实现无条件写已提交」）；
  - `src/client/slots.ts:746` —— 与角色无关的声明同步注释。
  - 构建产物 `grep -c "已提交" lib/client.js` = **0**（字体串不会被摇树掉，说明渲染代码里确实没有了）。
- **必须 await 真实结果**：`save(id)` 改 `async`，`await runSave(id, () => props.onSave(normalized), '已保存「…」')`；`runSave` 内 `try { const outcome = await send(); … } catch`，错误写 `setErrors(prev => ({...prev,[id]: message}))`，成功才 `setHint`。
- **失败原因渲染在卡片内**：`RoleEditor.tsx:618 const problem = errors[role.id] ?? ''`；`:748 <div data-role-error role="alert">{problem}</div>`；卡片另带 `data-error-state`；样式钩子 `src/client/styles.ts:929`。设置页顶部 hint 只承担汇总（`hintOf(feedback)`），不替代卡片错误。
- **返回值链路**：`SettingsPage.roleAction(action, done): Promise<ActFeedback>` → `RoleEditorList onSave` 处 `roleAction(...).then(roleSaveOutcome)`；`viewmodel.roleSaveOutcome(feedback): RoleSaveOutcome`（`ok` + `message`，`hintOf` 失败时给 message 或「动作未生效（宿主未说明原因）」）。
- **技能库同类问题（快照 B 追加）**：`viewmodel.applySkillMutation(send, apply)` 只有 `outcome.ok === true` 才 `apply()`；`submitSkill`/`removeSkill`/`restoreSkill`/`importSystemSkills` 四处的 `setLibrary` 全部挪进成功回调。我**独立解析函数体**（不信它自己的守卫断言）确认：

  ```
  submitSkill:        gate=514  setLibrary_at=[835]   all_after_gate=True
  removeSkill:        gate=188  setLibrary_at=[337]   all_after_gate=True
  restoreSkill:       gate=88   setLibrary_at=[240]   all_after_gate=True
  importSystemSkills: gate=894  setLibrary_at=[1005]  all_after_gate=True
  ```
  四个写入口各一次 `setLibrary`，全部位于 `runSkillSave(...)` 之后（即成功回调内）。

## 4. 验证点 ③：新用例不是恒真（变异自检）

变异方式：临时改 `src/` → 单跑 `node --test test/zz-r69-role-model.test.ts` → `cp` 回备份 → `shasum` 比对（全部 `restored=True`）。快照 A 与快照 B 各做一轮：

| 变异 | 期望红 | 实际 |
|---|---|---|
| A-1 闸门改回 `action.type !== 'toggle'` | ①②④ | ✖①②④（pass 4 / fail 3），③仍绿（正是它的职责） |
| A-2 `CONFIG_ACTIONS` 只留 `toggle` | ①②④ | ✖①②④（pass 4 / fail 3） |
| A-3 `RoleEditor` 改回 `props.onSave(normalized); setHint('已提交「…」')` | ⑦ | ✖⑦（pass 6 / fail 1） |
| A-4 删掉 `SettingsPage` 的 `.then(roleSaveOutcome)` | ⑦ | ✖⑦（pass 6 / fail 1） |
| A-5 往 `CONFIG_ACTIONS` 塞 `'saveMemory'` | ③（防放宽过头） | ✖③（pass 6 / fail 1） |
| B-1 `applySkillMutation` 改成无条件 `apply()` | ⑧ | ✖⑧（pass 8 / fail 1） |
| B-2 `submitSkill` 里在 `runSkillSave` 之前插一次 `setLibrary` | ⑨ | ✖⑨（pass 8 / fail 1） |

结论：9 条用例（快照 B）每一条都有对应的可失败方向，没有恒真断言；还原后与备份逐字一致，工作区未被我的变异污染。

## 5. 验证点 ④：门禁

### 5.1 快照 B（最终交付）——全绿

```
pnpm typecheck        → TYPECHECK_EXIT=0   (tsc --noEmit 无输出)
pnpm test             → ℹ tests 1589 / pass 1588 / fail 0 / skipped 1   TEST_EXIT=0
pnpm build            → ✔ lib/index.js 771.97 kB · lib/client.js  ✔ Build complete   BUILD_EXIT=0
```

- 唯一 `skipped 1` = `test/r65-blocked-semantics.test.ts` 的 `R65_REAL_RUN` 可选真机钩子（缺省不跑）。
- `lib/index.js` 与我在真实宿主上验证过的 build **逐字相同**（`c33f577b85a984ac3af09d9d466e8288f1c8b229`），所以 §2.3/§3.1 的真机结论覆盖最终宿主产物；`lib/client.js` 因 18:06 的技能门扩展而变化（`2d0bb115…`）。

### 5.2 既有红 `r65 ④` 的独立确认

- 快照 A 的树（`test/r65-blocked-semantics.test.ts` 未改动，即 HEAD 版本）跑全量：`tests 1586 / pass 1585 / fail 1`，唯一红 = `✖ r65 ④：真机 run 副本启动自愈（t6–t9 → cancelled、plan 收口、二次零改写）`，`AssertionError: 残留 run 必须被对账收口`，`actual [] expected ['run-mxcqnyyi-mqz']`（:252）。
- **干净树同样红**：`git stash push --include-untracked` → `node --test test/r65-blocked-semantics.test.ts` → `✖ r65 ④`，`tests 14 / pass 13 / fail 1`；随后 `git stash pop` 成功、`git stash list` 为空。
- 根因（我自己的证据，不引用开发者说法）：夹具读 `~/.dsh/auto-team/runs/run-mxcqnyyi-mqz.json`（458944 字节，mtime Dec 7 21:05），该文件已被真实宿主自愈 —— `plan.status=terminated`、`finishedAt=1796631924507`、`tasks=46`，于是 `reconcileStalePlans` 返回 `[]`（幂等零重写），断言「必须收口」落空。**属夹具期望过期，不是产品缺陷。**
- 现状（快照 B）：该同事把夹具内联化，`④` 改成合成 `dispatching` 残留（绿），真机校验降为 `R65_REAL_RUN` 钩子；我手动指到真实文件跑了一次 —— `✔ r65 ④（可选真机夹具）… 同样自愈且幂等`，15/15 绿。即：**原先那条红不是被藏起来，而是被换成了不依赖用户实盘文件的期望，外加一个可选真机钩子。**

## 6. 验证点 ⑤：磁盘 / 真机 API 复跑（隔离克隆宿主）

### 6.1 隔离方式（踩坑记录，REAL-HOST-VERIFY.md 需要补一句）

`resolveDshHome()`（`@deepseek-ai/dsh-home-paths`）取 `process.env.DSH_HOME ?? join(homedir(), '.dsh')`；实测**只设 `HOME` 不生效**（仍解析到 `/Users/maliang/.dsh`），插件自己的数据根才用 `os.homedir()`（`src/host/index.ts:121 const home = homedir()`）。所以正确姿势是**两个都设**：

```bash
# profile 目录：$DSH_HOME/profiles/<name>（cp -a ~/.dsh/profiles/desktop 的副本，268MB，不含真实 auto-team 数据）
cd /tmp/r69-qa
DSH_HOME=/tmp/r69-qa/dshhome HOME=/tmp/r69-qa/home ELECTRON_RUN_AS_NODE=1 \
  "/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness" \
  "/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js" \
  --profile r69qa --no-open --port 51892
# → dsh web: http://127.0.0.1:51892/?token=<占位符>
curl -s -c cookies -L "http://127.0.0.1:51892/?token=<占位符>" -o /dev/null   # 取 dsh-auth cookie
```

- 真实数据护栏：起宿主前 `find ~/.dsh/auto-team -type f -maxdepth 2 -exec shasum` 存 337 条基线；收尾 `diff` **完全一致**（`REAL-DATA-UNTOUCHED (337 files)`），`architect.json` mtime 仍为 2026-11-24、`settings.json` 仍为 2026-11-02。
- 收尾：`lsof -nP -iTCP:51892 -sTCP:LISTEN` 为空、`pgrep -f "profile r69qa"` 无 PID —— 宿主已停、端口已释放。

### 6.2 API 结果（快照 B 的 build）

```
# 未启用（sessionId=current，快照 enabled=false）
POST act {"sessionId":"current","action":{"type":"saveRole","role":{…,"model":{"provider":"magpie","model":"group/deppseekv4.1-flash"}}}}
→ rejected 缺席；notices ["已保存角色 架构师（architect）"]
→ 快照回读 roles[architect].model = {provider:"magpie", model:"group/deppseekv4.1-flash"}
→ 克隆盘 ~/.dsh/auto-team/roles/architect.json 的 model 已落盘（updatedAt=1796724215527）

# 已启用的真实会话（session-9d8f6a0d-…）：行为不变
POST act saveRole → notices ["已保存角色 架构师（architect）"]

# 全局设置同样在未启用时可写
POST act {"sessionId":"current","action":{"type":"saveSettings","settings":{…}}}
→ notices ["设置已保存：并发 6｜记忆预算 2500｜停滞阈值 45000ms｜返工上限 5｜门禁超时 180000ms", "队长模型：跟随会话默认"]
→ settings.json 落盘 concurrencyLimit 6 / memoryBudget 2500 / stallMs 45000 / maxAttempts 5 / gateTimeoutMs 180000 / stepReminderAt 40

# 推进类仍被拦（§3.1 已列）
```

## 7. 设计判断：`CONFIG_ACTIONS` 是否过宽（正面回答）

**我的判断：不应收窄为 `saveRole`/`saveSettings` + `toggle`，现集合保持。** 理由按权重：

1. **语义一致**：闸门的目的是「这个会话的团队运行时保持惰性」——不派发、不推进、不写该会话的共享记忆。`deleteRole`/`restoreDefaultRoles` 与 `saveRole`/`saveSettings` 是同一类东西：写 `~/.dsh/auto-team` 下**全局单份**的配置文件，由用户在设置页显式触发，不产生任何 run/成员/记忆副作用。把它们排除在外，只会让同一个设置页的「删除角色」「恢复出厂」按钮在未启用时再次变成静默无效 —— 那正是用户这次报的症状，等于修一半、留一半。
2. **不会把写权限交给 agent**：agent 侧入口 `auto_team_role`（`src/host/tools.ts:1400-1460`）在调用 `bridge.act(…, {type:'saveRole'|'deleteRole'})` **之前**自带 `if (!deps.bridge.enabled(sessionId)) return { ok:false, error: NOT_ENABLED }`（tools.ts:1432）。所以「未启用时角色可写」只对**用户从设置页发起的已认证 HTTP 请求**成立，对模型/agent 发起的调用仍然关闭 —— 这是本轮最关键的边界，实测代码层面成立。
3. **爆炸半径窄且可逆**：`deleteRole` 拒绝内置角色（`repo.ts:237-240` 只看 `BUILTIN_ROLES`，磁盘上的 `builtin:true` 不可伪造豁免），只能删用户自建；`restoreDefaultRoles` 只重写内置角色、自建角色一字不动（`repo.ts:254-273`，`restored`/`kept` 两个清单都返回）；`saveSettings` 只改数值型配置且带范围校验。全部落在插件自己的数据目录，不碰工作区、不碰宿主其他插件。
4. **开启/未启用的分界本来就是按会话画的**（`flags[sessionId]`），配置却只有一份 —— 把「未启用」解释成「连自己的配置都不许改」在语义上说不通；真正的"惰性"应体现在运行时动作上，而运行时动作确实全部还在闸门里。

**但这套设计有一个真实痛点，值得记成风险而不是返工项**：`restoreDefaultRoles` 是集合里唯一的破坏性成员，而它**没有二次确认**（`src/client/SettingsPage.tsx:419` 一次性调用，行来自 HEAD，不是本次改出来的），并且 `repo.restoreDefaults()` 写的是 `{ ...role, updatedAt: now() }` —— **不保留 `model`**。也就是说：用户在 r69 里刚给某个内置角色选好的默认模型，点一次「恢复出厂」就被抹掉。修复前这个按钮在未启用时是静默无效（挡了一次误触），修复后是立即生效。这不是闸门该不该放行的问题（放行是对的），而是这个动作本身缺确认/缺字段保护的问题，见 §8 建议 B1/B2。

## 8. 风险与未验证项

未验证（本轮没有能力/没有必要覆盖）：

- **真实 provider 点选分支**：模型选择器的 UI 交互（点选 provider/model、搜索、清空）没有在真实 GUI 上点过；本轮只覆盖了「保存这层」——`saveRole` 带 `model` 的服务端校验、落盘、快照回读、失败不落盘。
- **真实 profile 插件组合**：隔离克隆里只跑通了 auto-team 自己的路由与角色/设置写入；与用户 desktop profile 里其他插件（bili proxy、cost-meter、teamflow 等）的同时在场行为未验证。
- **UI 端到端**：`data-role-error` 是否在真实 GUI 里正确显示（DOM/样式）未截图验证；本轮的客户端证据是源码断言 + 构建产物 grep + 变异。
- **`restoreDefaultRoles` 在真实克隆上的破坏性实测**未做（只读了实现 + 用例）；用它做实验会清掉克隆里的自定义角色，价值不如代码证据高。
- `R65_REAL_RUN` 钩子在**其他机器**（没有 `run-mxcqnyyi-mqz.json`）上会 skip —— 这是刻意的，但意味着这条真机回归不会被 CI 默认执行。

风险（按严重度）：

| # | 风险 | 证据 | 建议 |
|---|---|---|---|
| R1 | **工作区在复核期间被并发改动**：17:58 起 `test/r65-blocked-semantics.test.ts` 被他人重写；18:04–18:07 r69 自身被扩到 9 例并重跑 build。任何「跑过门禁」的结论只对快照成立 | 各文件 mtime 与 `git status` 变化 | 已按 lead 指示以稳定后的快照 B 出结论；合并前请再跑一次 `pnpm typecheck && pnpm test && pnpm build` 确认无漂移 |
| R2 | 用户 desktop profile 里**装的是修复前的产物**：`~/.dsh/profiles/desktop/node_modules/dsh-auto-team/lib/index.js` sha1 `6407e460…`（`grep -c CONFIG_ACTIONS` = 0），仓库 build 是 `c33f577b…` | `shasum` 对比 | 发版/验收前必须 `pnpm add file:<repo>` 重装并同步 `dsh.profile.bundles`，否则用户看到的现象依旧是「改了没用」 |
| R3 | `restoreDefaultRoles` 无二次确认 + 不保留 `model`，修复后未启用时也立即生效 | `SettingsPage.tsx:419`（HEAD 既有）、`repo.ts:254` | 建议本节 B1/B2 |
| R4 | 「零命中 `已提交`」的表述不准确：源码仍有 2 条非渲染注释命中 | `grep -rn "已提交" src/client/` | 报告/口径改为「渲染路径零命中、构建产物 0 命中」；无需改代码 |
| R5 | `ROLES_SCHEMA_VERSION` 与技能门改动（快照 B 追加）没经过我的真实宿主复跑 | — | 属于客户端逻辑，已用 ⑧ 行为断言 + 变异覆盖；若要更稳，可在 GUI 上手动点一次「保存技能」看拒绝路径 |

## 9. 必改清单

**无。** 本轮没有发现必须返工的缺陷。

建议（非阻断，择机做）：

- **B1** `restoreDefaultRoles` 加二次确认（与「恢复出厂」的破坏性匹配；`deleteRole` 建议同样带一次确认），并在失败/成功时把「自建角色未受影响（kept）」这类信息带到 hint。
- **B2** `repo.restoreDefaults()` 保留用户设置的 `model`（`write({ ...role, model: existing?.model, updatedAt: now() })` 之类），理由：`model` 是环境绑定而不是出厂内容，且 r69 修的就是「用户刚设的模型」。
- **B3** `docs/teamflow/architecture/REAL-HOST-VERIFY.md` 补一句隔离姿势：`DSH_HOME` 决定 profile 位置，`HOME` 只影响插件的 `~/.dsh/auto-team`；**两个都要设**，否则会 `profile "<name>" does not exist`（本轮实测踩到）。

## 附录：本轮命令与证据文件

- 快照冻结：`/tmp/r69-qa/worktree.start.diff`（A）、`/tmp/r69-qa/worktree.snap3.diff`（B，sha1 `97d2ffdd…`）
- 门禁日志：`/tmp/r69-qa/g3-typecheck.log`、`g3-test.log`、`g3-build.log`
- 变异/还原：`/tmp/r69-qa/mut-vm.bak`、`mut-re.bak`（还原后 sha 与快照一致）
- 真机：`/tmp/r69-qa/host.log`（旧 build）、`host-fixed.log`（新 build）、`act-saveRole.out`、`cookies`、`cookies2`、`realdata.before.sha` / `realdata.after.sha`
