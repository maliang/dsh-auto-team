# r75 竖向阶段流程 · 发布记录（v0.3.1）

| 项 | 内容 |
|---|---|
| 版本 | `dsh-auto-team` 0.3.0 → **0.3.1**（patch，`package.json#version` 唯一来源） |
| 日期 | 2026-12-16 |
| 任务夹 | `docs/teamflow/2026-12-16-r75-vertical-stage-flow/` |
| 依据 | `01-design.md`（UI/UX 设计 v1）、`02-qa-report.md`（QA 独立验收 v4，结论通过） |
| 记录人 | devops-v5-hiyf65（DevOps 工程师） |
| 状态 | **本地发布就绪（工作树）**：版本号与文档已改，typecheck、全量测试、双产物构建、node import、pack 校验通过。未执行 `git commit`/`push`、未安装到任何 profile、未发布 npm；提交与真机灰度由队长/主 agent 执行。 |

## 1. 变更点（相对 v0.3.0）

- **流程画布改为纵向阶段分组**（替代 r70/r71 的「横向时间轴 + 角色泳道」）：阶段头 = 序号徽标 + 图标 + 阶段名 + 数量徽标 `×N`（N>1 才显示），阶段内为任务卡栈，相邻阶段间唯一一条竖向连接线 + 8×8 箭头（上一阶段全部完成亮绿实线，否则中性虚线）；任务级依赖连线删除，收敛为卡片 `↑N` 徽标与上游摘要 title/aria。图例说明「实线 = 上一阶段全部完成 / 虚线 = 上一阶段未全部完成」。
- **任务卡**：可见角色名前缀（r71 保留）· 任务标题（单行截断）、时长、状态胶囊、`↗` 跳转、`↑N`；阶段头/任务标题两行结构、原生 `button`、Tab 顺序 = 阶段 → row-major 展平顺序、`focus-visible` 2px 轮廓。
- **单一布局真值**：`src/client/viewmodel.ts` 的纯函数 `flowLayoutOf(flow, width)` 拥有阶段分组/排序/坐标/高度/连线几何；`src/client/views/FlowCanvas.tsx` 只量宽、渲染、派发点击。高度随内容决定（`12 + Σ阶段高 + 28×(阶段数-1) + 12`），取消固定 600px 画布、平移与复位；`<240px` 按 240 画并横向滚动，`240–509px` 单列，`≥510px` 多列（每列 ≥240px）。
- **退化路径**：空 plan 只留空态文案；单阶段无连线/无图例；全取消阶段按「未全部完成」处理（虚线、不误判 done）；无 `startAt` 排在同阶段已计时任务之后按计划序（不产生 NaN/undefined）；无角色信息 → 单阶段「角色未记录」。
- **挂载面契约不扩大**：`HistoryTab.tsx` / `TasksTab.tsx` / `LibraryPage.tsx` 的 `<FlowCanvas flow onSelectTask />` 只传 `flow`、`onSelectTask`，无 `width`/`height` prop。
- **测试**：新增 `test/r75-vertical-flow-layout.test.ts`（布局纯逻辑 15 例）、`test/r75-vertical-stage-flow.test.ts`（QA 独立验收 10 例）；既有 flow 测试（`test/r16-flow-canvas.test.ts`、`test/r52-flow-clarity.test.ts`、`test/r70-flow-timeline.test.ts`、`test/r71-flow-timeline-fix.test.ts`、`test/r16-styles.test.ts`、`test/r19-flow-height.test.ts`、`test/r54-library-drawer-jump.test.ts`、`test/r57-run-scoped-jump.test.ts`、`test/client-ui.test.ts`、`test/r33-jump-to-member.test.ts`、`test/viewmodel.test.ts` 等）按新契约替换旧断言、未删覆盖。QA 变异自检 M1–M5（阶段顺序反转、卡宽 +20px、`z-index: 3→1`、角色 hook 改名、`allDone` 写死 true）均被独立验收测试判红并已恢复。
- **文档/元数据**：`package.json` 版本 `0.3.1`；`README.md`、`README.en.md` 顶部版本与第 181 行测试基线更新；`AGENTS.md` 第 56 行用例数与 §5 追加 v0.3.1 变更记录；本发布记录（`03-release-notes.md`）。

## 2. 产物清单与入口

- 包：`dsh-auto-team@0.3.1`；`package.json#files` = `lib`、`cordis.patch.yml`、`README.md`、`locale/*.json`（`LICENSE`、`README.en.md` 由 npm 自动收录）。
- 入口：
  - `lib/index.js`：宿主入口（ESM，node22 目标），本次宿主侧无改动（工作树未修改）。
  - `lib/client.js`：client 入口（CJS + `__ModuleLoader__` 套壳，保留 `typeof window !== "undefined" && window.__ModuleLoader__` 守卫）；v1–v3 改动后已随 `pnpm build` 重新生成为当前工作树内容。
  - `cordis.patch.yml`：`name: dsh-auto-team`（包根名，未变）。
- `npm pack --dry-run` 实测 9 个文件：`LICENSE`(1.1kB)、`README.en.md`(22.2kB)、`README.md`(19.5kB)、`cordis.patch.yml`(646B)、`lib/client.js`(674.2kB)、`lib/index.js`(817.7kB)、`locale/en.json`(264B)、`locale/zh.json`(283B)、`package.json`(3.2kB)。必需三件 `lib/index.js` / `lib/client.js` / `cordis.patch.yml` 均在包内。包大小 458.7 kB，解包 1.5 MB，tarball 名 `dsh-auto-team-0.3.1.tgz`。

## 3. 环境与兼容性

- 实测环境：macOS，Node `v26.11.1`，pnpm `10.34.7`。pnpm 输出既有告警 `WARN Unsupported engine: wanted: {"node":"^24.22.3 || >=26.13.1"} (current: {"node":"v26.11.1","pnpm":"10.34.7"})`：当前 Node 低于 `>=26.13.1` 的声明范围，但测试、构建、双产物 import 均通过；`engines` 声明本次未改，留给队长发布前知悉。
- 兼容声明（README，本次未改）：Node `^24.22.3 || >=26.13.1`、DSH `>=0.3.0-rc.2 <0.4.0`、client 运行时 React 19（peer `^19.3.1`，由宿主提供）。
- 环境差异：无新增/变更环境变量、端口、权限、时钟/时区依赖。无数据迁移、无存储 schema 变更（改动集中在 `src/client`、测试与文档；宿主产物 `lib/index.js` 未变），因此回滚不需要数据兼容处理或降级迁移。
- 依赖：`package.json` 仅 `version` 字段变更（`0.3.0` → `0.3.1`），lockfile 未动，依赖锁版本不变。
- 本任务未启动常驻进程、未监听端口、未建临时目录；只有一次性命令与 `/tmp/r75-v5-*.log` 日志。

## 4. 验证命令与结果（实际执行）

| 命令 | 退出码 | 结果 |
|---|---|---|
| `pnpm test > /tmp/r75-v5-probe.log 2>&1`（基线实测，改写 README/AGENTS 前的一次全量） | 0 | `tests 1901` / `pass 1899` / `fail 0` / `cancelled 0` / `skipped 2` / `todo 0`，`duration_ms ≈ 13380`；跳过的是 `R24_REAL_RUN`、`R65_REAL_RUN` 两个缺省不跑的真机可选钩子。README 第 181 行与 `AGENTS.md` 第 56 行基线据此更新。 |
| `pnpm build > /tmp/r75-v5-build.log 2>&1` | 0 | 双产物构建完成：`lib/index.js` 817.7 kB、`lib/client.js` 674.2 kB。 |
| `node --input-type=module -e "await import('./lib/index.js')"` | 0 | 无输出。 |
| `node --input-type=module -e "await import('./lib/client.js')"` | 0 | 无输出（`window` 守卫生效，Node 下可直接 import）。 |
| `npm pack --dry-run > /tmp/r75-v5-pack.log 2>&1` | 0 | `dsh-auto-team@0.3.1`，`total files: 9`，含 `lib/index.js` / `lib/client.js` / `cordis.patch.yml`（清单见 §2）；`shasum` b4a2e0d3e00ebeaccad724fb08a25d1d22c36286。 |

### 4.1 收尾组合门禁（任务卡原文）

```bash
pnpm typecheck && pnpm test > /tmp/r75-v5-full.log 2>&1 && tail -3 /tmp/r75-v5-full.log && pnpm build && node --input-type=module -e "await import('./lib/index.js')" && node --input-type=module -e "await import('./lib/client.js')" && npm pack --dry-run | grep -E 'lib/index.js|lib/client.js|cordis.patch.yml' && grep -q '"version": "0.3.1"' package.json && test -f docs/teamflow/2026-12-16-r75-vertical-stage-flow/03-release-notes.md
```

**实际执行结果：退出码 1，卡在 `npm pack --dry-run | grep -E ...` 一步（命令写法与 npm 输出通道不匹配，不是产物缺失）。**

- 同一轮组合中，该步之前均已依次通过：`pnpm typecheck`（无输出）、`pnpm test`（`tests 1901 / pass 1899 / fail 0 / skipped 2 / todo 0`，`duration_ms 13620.35`）、`pnpm build`（双产物完成）、两产物 node import（无输出）。完整输出见 `/tmp/r75-v5-gate.log` 与 `/tmp/r75-v5-full.log`。
- 失败点定位：npm 11.20.0 的 `npm pack --dry-run` 把 tarball 清单以 `npm notice ...` 写到 **stderr**，stdout 只有 1 行 tarball 文件名 `dsh-auto-team-0.3.1.tgz`。因此未合并 stderr 的 `npm pack --dry-run | grep -E 'lib/index.js|lib/client.js|cordis.patch.yml'` 无匹配，grep 退出 1。实测：`npm pack --dry-run 2>/dev/null | wc -l` = 1，该管道 grep 退出 1。
- 等价的修正管道：`npm pack --dry-run 2>&1 | grep -E 'lib/index.js|lib/client.js|cordis.patch.yml'` → 退出码 **0**，输出 3 行：`npm notice 646B cordis.patch.yml`、`npm notice 674.2kB lib/client.js`、`npm notice 817.7kB lib/index.js`。
- 原组合中因上述 grep 非 0 被 `&&` 短路的两步，已单独执行确认：`grep -q '"version": "0.3.1"' package.json` 退出 0；`test -f docs/teamflow/2026-12-16-r75-vertical-stage-flow/03-release-notes.md` 退出 0。
- 建议：由队长把验收命令中该段改成 `npm pack --dry-run 2>&1 | grep -E 'lib/index.js|lib/client.js|cordis.patch.yml'`（或改用 `npm pack --dry-run --json`）后重跑；其余段落、其余判定不变。发布内容（9 文件，含必需三件）本身已按 §2/§4 核对通过。
- **修正后整链复跑（仅把 pack 段的 `|` 前加 `2>&1`，其余同任务卡原文）：退出码 0**。`tests 1901 / pass 1899 / fail 0 / skipped 2 / duration_ms 13619.31`；pack 输出 `npm notice 646B cordis.patch.yml`、`npm notice 674.2kB lib/client.js`、`npm notice 817.7kB lib/index.js` 三行；`grep -q` 版本与 `test -f` 发布记录两步均通过。日志见 `/tmp/r75-v5-gate-fixed.log` 与 `/tmp/r75-v5-full.log`。
- **需求修订后（验收命令 pack 段正式带 `2>&1`）按修订版原文重跑：退出码 0**。`tests 1901 / pass 1899 / fail 0 / skipped 2 / duration_ms 14149.51`；pack 三行命中。日志 `/tmp/r75-v5-gate-revised.log`。此前返回的 exit 1 返工证据产生于修订前的旧命令，已被修订版结果取代。

## 5. 发布步骤（队长/主 agent 执行；带超时预算与失败退出码）

以下命令在仓库根执行，逐条非 0 即失败停止（不使用 `|| true` 掩盖失败）。超时为执行预算，超过即按失败处理并先止损。

```bash
cd /Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team
# 1) 类型检查：超时 120s；退出码非 0 即失败停止
pnpm typecheck
# 2) 全量测试：超时 180s；退出码非 0 即失败；期望 tests 1901 / pass 1899 / fail 0 / skipped 2
pnpm test > /tmp/r75-v5-release-test.log 2>&1 && tail -8 /tmp/r75-v5-release-test.log
# 3) 重建双产物：超时 120s；退出码非 0 即失败
pnpm build
# 4) 两产物 node import：各超时 30s；退出码非 0 即失败；无输出即通过
node --input-type=module -e "await import('./lib/index.js')"
node --input-type=module -e "await import('./lib/client.js')"
# 5) 打包内容核对：超时 60s；退出码非 0 即失败；必须打印 lib/index.js、lib/client.js、cordis.patch.yml 三行
npm pack --dry-run --cache /tmp/npm-pack-cache | grep -E 'lib/index.js|lib/client.js|cordis.patch.yml'
```

- **提交/发布**：由队长审阅工作树（含 `lib/client.js`）后 `git commit` / `git push`，再按团队发布通道发布；若要给外部用户安装，在目标 profile 安装 `dsh-auto-team@0.3.1`；本地安装按 README「安装」节：`cd ~/.dsh/profiles/desktop && pnpm add "file:$REPO"` 并确认 `dsh.profile.bundles` 含 `dsh-auto-team`（超时 120s，非 0 即失败停止）。本任务不执行这些步骤。
- **灰度（先小范围验证再全量）**：本插件是本地桌面插件，「小流量」= 先在隔离克隆 profile（`HOME` 与 `DSH_HOME` **同时**指向临时隔离根，端口 51890）加载本版本，确认通过后再切到真实的 `desktop` profile。
  - 只读预检：`node scripts/real-host-smoke.mjs --dry-run`（超时 120s；exit 0 通过，exit 3 前置拒绝）。
  - 隔离真机 smoke（仅队长）：`node scripts/real-host-smoke.mjs --execute`（超时 180s；exit 0 全通过，1 断言失败，2 用法错误，3 前置拒绝，4 宿主 60s 内未就绪，5 收尾残留）。失败原因看末行 `[r72-smoke] FAIL code=<n> <一句话>`；脚本会断言真实 `~/.dsh/auto-team` 指纹未变并自行清理。
  - 手工健康检查（REAL-HOST-VERIFY §3，仅主 agent）：第二宿主启动日志不得含 `did not activate` / `without inject`；带 cookie 的 `curl -b <cookie> 'http://127.0.0.1:51890/api/auto-team/snapshot?sessionId=r72-smoke'` 返回 200 且含 `roles`；右栏面板可打开、任务页/历史/库三处流程画布显示竖向阶段（阶段头 → 卡片栈 → 实/虚连线和箭头）、卡片可点跳转并有 `↗`、Tab 焦点可见、控制台无异常。
  - 灰度观察项：失败率（控制台错误/接口非 200）、关键路径（流程画布渲染、卡片点击跳转成员会话）、资源占用（页面与宿主内存/CPU 无明显异常）；确认无异常后再全量使用。异常时**先止损（回滚）再定位**。

## 6. 回滚预案（发布前已写清）

- **目标版本**：回退到 v0.3.0（git 提交 `8686e58`；或 npm 上 `dsh-auto-team@0.3.0`）。
- **数据兼容**：本版本无存储 schema/迁移/环境变量变更，宿主产物 `lib/index.js` 未改、仅 client 渲染与版本/文档变化 → 回滚无需改数据、无需清缓存、无需降级迁移。**不要删除**用户 `~/.dsh/auto-team` 数据。
- **需要停掉的进程**：仅目标宿主（desktop Electron 宿主 / 克隆 profile 的第二宿主），重启该宿主并重新加载页面；不要杀无关进程。
- **回滚命令**（仅队长/主 agent 执行；超时：`pnpm add` 120s，非 0 即失败并保留现场）：

  方式 A（本地安装源回退到 v0.3.0 提交产物）：

  ```bash
  git worktree add /tmp/dsh-auto-team-v030 8686e58
  cd ~/.dsh/profiles/desktop && pnpm add file:/tmp/dsh-auto-team-v030
  # 重启目标宿主并重新加载页面
  cd /Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team && git worktree remove /tmp/dsh-auto-team-v030
  ```

  方式 B（npm 发布后的安装源回退）：

  ```bash
  cd ~/.dsh/profiles/desktop && pnpm add dsh-auto-team@0.3.0
  # 重启目标宿主并重新加载页面
  ```

  回滚后核对版本：`grep '"version"' ~/.dsh/profiles/desktop/node_modules/dsh-auto-team/package.json` 期望 `"version": "0.3.0"`；`dsh.profile.bundles` 仍含 `dsh-auto-team`（同包名，无需改）；重跑 snapshot 校验（200 且含 `roles`）确认面板可打开、旧时间线渲染正常。若建了 worktree 必须执行 `git worktree remove /tmp/dsh-auto-team-v030`（退出码 0）清理，避免后来者验到旧版本。
- **异常止损顺序**：出现宿主未激活、流程画布空白/报错、卡片不可点、接口非 200 任一项 → 停止继续推广，先执行回滚并重启宿主，保留日志（控制台/宿主输出）再定位；定位修复前不恢复本版本。

## 7. 已知限制与未验证项

- 真机安装/灰度验证未在本任务执行（成员不跑 `--execute`、不动 profile、不安装）；由队长在发布时按 §5 执行并记录结果。
- 本机 Node `v26.11.1` 触发既有 `Unsupported engine` WARN；`engines` 声明未改。
- 未执行 `git commit` / `git push`；工作树由队长统一提交。
