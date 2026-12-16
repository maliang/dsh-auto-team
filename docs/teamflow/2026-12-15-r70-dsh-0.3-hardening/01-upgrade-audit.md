# 01 · DSH 0.3.0-rc.2 升级影响审计（dsh-auto-team 0.2.26）

| 项 | 值 |
|---|---|
| 审计日期 | 2026-12-15 |
| 审计对象 | `dsh-auto-team` 0.2.26（profile 安装源 `file:/Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team`） |
| 目标宿主 | DSH **0.3.0-rc.2**（Cordis 4.2.0、React 19.3、内嵌 Node 24.22.3） |
| 审计性质 | 只读：不改任何产品代码，只写本报告 |
| 依据 | `$DSH_INSTALL_DIR/docs/upgrade-guide/**/guide.zh.md`（v0.2.2 → v0.3.0-rc.2 全部与本插件相关项）+ 宿主源码（app.asar）+ 插件源码 `src/host/**`、`src/client/**`、`cordis.patch.yml`、`package.json`、`tsconfig.json` + `docs/teamflow/architecture/HOST-EVENTS.md`、`UI-SLOTS.md` + `cordis_inspect` + `plugin_manager` + 最小 Cordis 探针 |

## 0. 结论摘要（先看这里）

1. **插件在 0.3.0-rc.2 上已激活**：`plugin_manager list_bundles` 显示 `dsh-auto-team` 0.2.26 `enabled:true` `installed:true`（availability `profile`），rows = `auto-team-host`，`source` 指向本仓 `file:`；`list_plugins` 中 `include:agent-team`、`include:subagent`、`include:ui-slots`、`include:ui-primitives`、`include:ui-dockkit`、`include:ui-renderer` 均 `enabled:true`、`fiberPhase:"active"`；本会话 `auto_team_*` 工具可用（`auto_team_status`、`auto_team_receipt`、`auto_team_memory`…），即 entry 确已激活。
2. **P0（新发现，不在任务卡候选清单里）**：`src/host/adapters.ts:582` 的 `const root = ctx.root`。Cordis 4.2.0 的插件 `ctx` 上读 `root` 直接抛 `cannot get property "root" without inject`（已用已安装 Cordis 实测，见 §1、§5）。`subscribeHostEvent` 第一行就抛，**7 处事件订阅全部被调用方 catch 后静默降级**：工具照常可用、面板照常轮询，但推进信号退回 `watcher.tick`（1.5s 轮询）、noWait 守卫不装配、`tools/result` 留痕不生效、`agent/created` 模型路由不回填、`session/event` token 用量不可得。症状是「激活了、工具在，但事件全哑」。
3. **P0 声明面**：`package.json:15` `engines.dsh` 为 `>=0.2.1-alpha.2 <0.3.0`，把 0.3.0-rc.2 排除在声明兼容范围之外；`package.json:14` `engines.node` `>=22.18` 低于新要求 `^24.22.3 || >=26.13.1`。宿主内嵌 Node 实测为 `24.22.3`，运行时本身满足；差异在 plugin 的引擎声明与开发/CI 环境。
4. **P1 声明面**：React peer `^18.2.0`（`package.json:84`）与 `@types/react` `^18.3.12`（`package.json:72`）过期。代码用法已兼容 React 19（无 `defaultProps`/`propTypes`/`findDOMNode`/`ReactDOM`/`JSX.Element`/无参 `useRef` 等被移除用法，`useSyncExternalStore` 属于 19 仍在的 API），只需改声明。
5. **任务卡候选清单逐条结论**：`tool-registry-roots`、`client-packages-dynamic-plugins`、`theme-standard-prop`、`responsive-standard-props`、`list-item-roots`、`hoc-slot-children-outlet`、`tool-call-parent`、`cordis-emit-error-isolation`、`agent-creation-registry`、`subagent-continuable-provider`、`session-panel-activities-api` —— **全部无需改**（证据见 §3.2）。`node-24-22-3`、`react-19-client-runtime` 为声明必改。真机链路标「待验证」（§3.3）。

## 1. 运行时证据（实测）

| 项 | 实测结果 | 取得方式 |
|---|---|---|
| 宿主版本 | `0.3.0-rc.2` | `cordis_inspect` `{platform:"host", provider:"Runtime", method:"getVersion", input:{}}` → `data.version: "0.3.0-rc.2"`（input 为对象） |
| 内嵌 Node | `24.22.3` | `ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" -p 'process.versions.node'` → `24.22.3` |
| Cordis | `4.2.0` | `$DSH_INSTALL_DIR/../cordis/package.json` 的 `version`；`cordis/src/events.ts:126` 仍有 `global?: boolean` 选项，`:176` 内部以 `{ global: true, prepend: true }` 订阅 |
| 插件注册（profile bundle） | `dsh-auto-team` 0.2.26，`enabled:true`、`installed:true`、`availability:"profile"`、`removable:true`，rows=`auto-team-host`，`source:"file:/Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team"` | `plugin_manager list_bundles`（total 40；profile 段） |
| 宿主配套 entry | `include:agent-team`、`include:subagent`、`include:agent-preset-registry`、`include:ui-slots`、`include:ui-primitives`、`include:ui-dockkit`、`include:ui-renderer`、`include:ui-theme`、`include:ui-responsive` 均 `enabled:true` `fiberPhase:"active"` | `plugin_manager list_plugins`（total 251） |
| 激活判定 | 本会话工具清单含 `auto_team_*`，且本次调用 `cordis_inspect`/`plugin_manager` 成功；若 entry 未激活，队长的 `auto_team_*` 工具不会存在 | 会话工具面 |
| **事件订阅探针** | 已安装 Cordis 4.2.0 里注册最小插件：`typeof ctx.on === "function"`；读 `ctx.root` → 抛 `cannot get property "root" without inject`；`ctx.root?.on` 同抛 | `new Context()` + `root.plugin({apply})` 在 `ELECTRON_RUN_AS_NODE=1` 下实测（复现片段见 §5） |
| Cordis 源码 | `cordis/src/context.ts:18` `[symbols.root]: this`、`:44` `static readonly root: unique symbol = symbols.root`；`cordis/src/reflect.ts:188-213` 对 fiber 上的插件 ctx 读未 inject 的属性抛 `cannot get property "<prop>" without inject`；全仓无名为 `root` 的 accessor | 宿主源码 grep |
| engines.dsh 与加载 | `enabled:true` 说明当前 profile 安装路径未因 engines.dsh 阻塞；但清单/兼容检查按 `engines.dsh` 判定，`<0.3.0` 不能作为 0.3.0 的正式兼容声明 | 结论 + `package.json:15` |

> 注：`list_plugins`/`list_bundles` 输出是本会话内实测；`dsh-auto-team` 在 `list_bundles` 的 profile 段，`source` 为 `file:` 安装源，不是 registry 包。

## 2. 宿主 API 面逐项复核（插件实际用到的调用点）

| 插件调用点（现码） | 0.3.0-rc.2 宿主事实 | 结论 |
|---|---|---|
| 工具注册 `src/host/adapters.ts:750-783`：`toHostToolDefinition(spec)` → `ctx.tools.register(...)` | `dsh-tools/src/contracts.ts`：`ToolDefinition extends ToolSchema { output: { schema, render(args, value) }; execute(args, exec): Promise<unknown> }` 仍在；`ToolExecutionInput.parent?: ToolCallParent = { token; host }` | 无需改 |
| 提示词段落 `src/host/adapters.ts:784-817`：`ctx.systemPrompt.section({name, order, interpolate:false, text})` | `section()` 仍在；`system-prompt-integrations` 只改 `system/message` 更新语义与重复名作用域 | 无需改 |
| HTTP 路由 `src/host/adapters.ts:897` 起：`ctx.get('webServer')` 立即注册，拿不到则 `ctx.inject(['webServer'], cb)` | `ctx.get` / `ctx.inject` 仍在 | 无需改 |
| 会话/agent `src/host/adapters.ts:481`：`ctx.agents?.get?.(sessionId)?.session` | `dsh-agent/src/index.ts:358` `currentInitiator()`、`:371` `requireInitiator()`、`:648` `get(id)` 仍在 | 无需改 |
| 模型清单 `src/host/adapters.ts:621-622` 读 `ctx.llm.listProviders()` | `dsh-llm/src/index.ts:465` `listProviders(): LlmProviderInfo[]` 仍在 | 无需改 |
| 会话默认模型 `src/host/adapters.ts:1320` 读 `ctx.agentDefaultModel.currentSelection()` | `dsh-agent-default-model/src/index.ts:68` `currentSelection(): ModelSelection` 仍在 | 无需改 |
| subagents `src/host/adapters.ts:1435-1449` `startActivation(spec)`、`:1496-1514` `sendMessage(...)`、`:1536-1551` `interrupt(id,{kind:'ancestor',agent:caller})`、`:2159-2170` `namesOf(agent)`（先 `self` 再 `name`，`split('/').pop()` 取末段） | `dsh-subagent/src/types.ts:37-54` `SubagentActivationSpec`（含可选 `name`、必填 `delivery`）、`:57-74` `SubagentActivation { childId, name, messageId?, result, dispose() }`、`:89-91` `SubagentInterruptAuthority`、`:152-199` `SubagentStartRequest { prompt, parent, signal, agentOptions? … }`、`:77-84` `SubagentMemberNames { self, parent? }`；`index.ts:307` `rootOf`、`:328` `namesOf`、`:347` `resolveName`、`:384-391` `sendMessage(sender, targetId, content, options)`、`:408-410` `interrupt(targetSessionId, authority)`、`:465` `listDescendants`、`:626` `getProvider` | 无需改（插件传了 `name`、`delivery:'parent'`，读 `activation.name`/`childId`，均在新形状内；不读 `parent` 的 `environment` 字段） |
| sessionProjections `src/host/adapters.ts:458-470`：`projections.stateOf.call(projections, session, key)`（key `tokenUsage`/`costUsage`） | `dsh-session-projection/src/index.ts:492-497` 保留已废弃双参 `stateOf(session, key)`（每次 warn，stopped 单元抛错）；`:477` 单参 `handle.stateOf(session)` 在 stopped 单元抛错；`dsh-agent/src/model-selection.ts:168` 用 `agent.session.requestHeader()?.config` 仍可读 | 无需改（P2 可迁移，见 §4） |
| 事件订阅 `src/host/adapters.ts:577-612`：`subscribeHostEvent(ctx, event, listener)` → 先读 `ctx.root`，再 `ctx.on(event, listener, {global:true})`，两参兜底 | Cordis 4.2.0 `ctx.on` 存在且 `options.global` 仍支持；但插件 `ctx.root` 读取即抛 | **必改（P0-1）** |

## 3. 逐项核对表（指南项 → 现码 path:line → 结论 → 最小修法）

### 3.1 必改

| 指南项（版本/目录） | 现码 path:line | 结论 | 最小修法 |
|---|---|---|---|
| `v0.2.2-rc.2/cordis-root-and-intercept-metadata` | `src/host/adapters.ts:582`（`const root = ctx.root`）；守卫读取 `:1869`、`:2213`、`:2359`；过时注释 `:573`（「在 `ctx.root` 上注册」） | **必改（P0）**。子插件 ctx 读 `root` 抛 `cannot get property "root" without inject`（Cordis 4.2.0 实测）。`subscribeHostEvent` 是唯一订阅入口，调用点：`:1607`（onAgentCreated）、`:1821`（onCaptainToolResult）、`:1877`（onMemberProgress）、`:2220`（registerAgentCreated）、`:2400`（registerToolGuard）、`:2495`（onHostTriggerEvents）、`:2596`（onSessionEvents）→ 7 处全部在第一行抛错并被各自 try/catch 吞成降级/告警 | 删除 `ctx.root` 读取：`subscribeHostEvent` 内改为 `const target = ctx; const on = ctx.on`；三处守卫只判 `typeof ctx.on === 'function'` / `!ctx.on`；保留 `ctx.on(event, listener, { global: true })`（`events.ts:126` 支持）及两参兜底 |
| `v0.2.3-alpha.1/node-24-22-3` | `package.json:14` `"node": ">=22.18"`；`package.json:71` `"@types/node": "^22.10.2"` | **必改（P0，声明/开发环境）**。新要求 `^24.22.3 \|\| >=26.13.1`；宿主内嵌 Node 实测 24.22.3 已满足运行要求 | `engines.node` 改 `"^24.22.3 \|\| >=26.13.1"`；`@types/node` 升 `^24`；README/CI 里 pinned 的 Node 22.x 同步（若存在） |
| `v0.2.2-rc.2/client-module-metadata`（迁移第 2 步：把重建插件的 `engines.dsh` 最低版本设为包含本变更的宿主版本） | `package.json:15` `"dsh": ">=0.2.1-alpha.2 <0.3.0"` | **必改（P0，声明）**。上界 `<0.3.0` 把目标宿主 `0.3.0-rc.2` 排除；`plugin_manager` 虽显示 `enabled:true`，不能把 `<0.3.0` 当 0.3.0 的兼容声明 | `engines.dsh` 改 `">=0.3.0-rc.2 <0.4.0"`（随本次升级发布一起；若需旧宿主兼容另立兼容层，不在本卡） |
| `v0.2.3-alpha.2/react-19-client-runtime` | `package.json:84` `"react": "^18.2.0"`（peer）；`package.json:72` `"@types/react": "^18.3.12"`；`tsconfig.json` `jsx: "react"` | **必改（P1，仅声明）**。宿主 React 19.3；代码仅用 React 19 仍在的 API（见 §3.2 同行证据） | `peerDependencies.react` → `^19.3.1`（若 peer 含 react-dom 同改）；`devDependencies["@types/react"]` → `~19.3.1`；保留 `react` external；`tsconfig.json` 不动 |

### 3.2 无需改（逐条带证据）

| 指南项（版本/目录） | 现码 path:line / 证据 | 结论 | 最小修法 |
|---|---|---|---|
| `v0.2.3-alpha.2/tool-registry-roots` | `src/host/adapters.ts:750-783` 只走 `ctx.tools.register(toHostToolDefinition(spec))`；全仓无 `setExecutor`/`resolve`/`executable`/`definitions`/`schemas` 使用 | 无需改（2026-12-15 宿主源码已核 `register(tool: ToolDefinition)` 仍在） | 无 |
| `v0.2.3-alpha.2/client-packages-dynamic-plugins` | `src/client/index.ts` 的 client `inject` 只有 `['slots']`；`src/client/**` 只 import `react` 与本地模块，0 个 `@deepseek-ai/dsh-client-*` 导入；`package.json` 的 `dsh.client.inject` 是包级声明，未带来源码导入 | 无需改（`ui-slots`/`ui-primitives`/`ui-dockkit`/`ui-renderer` 在 0.3.0-rc.2 宿主清单里已是 `immediately` 动态包，见 `list_bundles` web-app rows；本插件不依赖其 Node 根导出） | 不新增 `/client` 子路径导入；保持 `dsh.client.platform:"web"`、`immediately:false` |
| `v0.2.3-alpha.2/theme-standard-prop`、`responsive-standard-props`、`slot-class-name-props` | `src/client/slots.ts:41-53` 与 `:462-478` 的注册只传 `key`/`order`/`label`/`inject`；`src/client/**` 0 个 `useTheme`/`useMediaQuery`/`useMobile`/`useDocumentPortal`/`useDocumentViewport`；0 个对宿主 className 的依赖（`contextMenu.button`/`conversation.hero.brand.mark` 均未用） | 无需改：不消费新 standard props 即不受影响 | 不会自动多收 props；将来要用 `uiResponsive` 时必须把 `'uiResponsive'` 加进 client inject（当前没有这些调用） |
| `v0.2.3-alpha.2/list-item-roots`、`hoc-slot-children-outlet` | `src/client/styles.ts` 的 `:last-child`/子选择器都作用在插件自有的 `data-task-row`/`data-memory-row`/`data-history-row`/`data-memory-entry`；`src/client/tabs/rows.ts:432` 的 `querySelectorAll('[data-region="task-list"] [data-task-row]')` 是自有属性；全仓无 `[data-slot-item]`/`[data-slot-children]`/`> li` 等宿主槽位直子选择器 | 无需改 | 无 |
| `v0.2.3-alpha.3/tool-call-parent` | `src/host/adapters.ts:1827-1845` 只读 `exec.name`/`exec.arguments`；`:2428` 读 `exec.agent?.id`；全仓无 `exec.parent` 读取 | 无需改 | 将来若读嵌套调用：取 `exec.parent.token`。宿主 0.3.0-rc.2 实际类型是 `{ token, host }`（`dsh-tools/src/contracts.ts:277-294`），指南写的 `environment` 与源码不一致，以实现为准 |
| `v0.2.3-alpha.3/cordis-emit-error-isolation` | `src/host/**` 无 `ctx.emit` 调用（grep 0） | 无需改 | 无 |
| `v0.2.3-alpha.3/cordis-listener-removal-snapshot` | `src/host/adapters.ts:577-612`、`:1877` 起、`:2495` 起的监听器只注销自己持有的 disposer；没有「同一次分发里 A 注销 B 仍期待 B 执行」 | 无需改 | 无 |
| `v0.2.3-alpha.4/agent-creation-registry` | `src/host/adapters.ts:481` 只读 `ctx.agents?.get?.(sessionId)?.session`；宿主 `dsh-agent/src/index.ts:648` 的 `get` 仍公开；全仓无 `agentLoop`/`configuredAgentIdentities`/`AGENTS.md` 对象访问 | 无需改 | 无 |
| `v0.2.3-alpha.4/subagent-continuable-provider` | `src/host/adapters.ts:1435-1449` `startActivation`、`:1496-1514` `sendMessage`、`:1536-1551` `interrupt`、`:2159-2170` `namesOf` | 无需改：插件是 `subagents` 服务消费方，不实现 provider，不实现 `prepareContinuable`；`SubagentActivation` 新必填 `name` 已传/已读；`childSessionMeta`/`inheritsParentContext` 未使用 | 无；真机回归一次 spawn/续聊/中断（§3.3） |
| `v0.2.3-alpha.4/session-panel-activities-api` | `src/client/**` 无 `sessionActivities`/`sessionPanelActivities`（grep 0）；面板自挂在 `sidebar.right.pane.tab` + `sidebarRightTabs` | 无需改 | 无 |
| `v0.2.2-rc.1/package-export-cleanup`、`v0.2.2-rc.2/package-export-cleanup` | 插件源码只 import 本地 `.ts` 模块与 `react`；无 `@deepseek-ai/*` 值导入，无 `/brand`、`dsh-tools/presentation`、`file-reference-local/search` | 无需改 | 无 |
| `v0.2.2-rc.1/subagent-interrupt-default` | `src/host/adapters.ts:1536-1551` 直接调 `subagents.interrupt`（服务 API），不依赖工具预设的 `config.interrupt=false` | 无需改 | 无 |
| `v0.2.2-alpha.3/subagent-names` | `src/host/adapters.ts:2159-2170` 已按 `{self, parent}` 路径取末段（`self.split('/').pop()`）做成员名；spawn 显式带 `name`（同 run 恒定、跨 run 去冲突，AGENTS.md §5 2026-11-23） | 无需改（新命名契约已对上：宿主 `dsh-subagent/src/types.ts:77-84` 为 `{ self, parent? }`） | 可选单测补一条 `lead/xx` 路径归一化用例（已有 id/name 双通道，非阻塞） |
| `v0.2.2-rc.3/subagent-initial-task-source` | `src/host/**` 无 `user/message`/`source.kind` 读取（grep 0）；`readSessionCallCount`（`src/host/adapters.ts:504-522`）只数 `assistant/message` | 无需改：不把子会话首条 user 来源消息当任务，`$skill` 展开变化不影响插件 | 无 |
| `v0.2.2-rc.3/subagent-model-selection-live-setting` | 全仓无 `SubagentModelSelectionSettings`/`subagentModelSelection*` 使用 | 无需改 | 无 |
| `v0.2.2-rc.5/system-prompt-integrations` | `src/host/adapters.ts:784-817` 只注册 `systemPrompt.section({name, order, interpolate:false, text})`；不消费 `system/message` 更新流 | 无需改（重复章节名最近作用域优先、插值后裁剪空白，对静默段落无副作用） | 无 |
| `v0.2.2-rc.5/session-query-inspect-session-removed` | 全仓无 `inspectSession(` 调用 | 无需改 | 无 |
| `v0.2.3-alpha.3/session-construction-data`、`v0.2.3-alpha.4/session-data-service-binding` | 全仓无 `Session.create`/`fromRestore`/`new ArraySessionData`/`ReadonlyArraySessionData` 使用 | 无需改（插件只读 `agent.session` 的 `snapshotEvents`/`header.cwd`/`requestHeader`，不构造 Session） | 无 |
| `v0.2.3-alpha.4/session-projection-publication`、`session-projection-stopped-units`、`projection-cache-cached-snapshot-options`、`session-state-map` | `src/host/adapters.ts:458-470` 在 `try/catch` 里用双参 `projections.stateOf.call(projections, session, key)`；宿主 `dsh-session-projection/src/index.ts:492-497` 仍保留该废弃重载但每次 warn，stopped 单元会抛错被插件 catch；`cachedPredecessorTitle` 未用 | 无需改（功能可用；读不到返回 `undefined` 而不是伪造 0，符合 `:446-456` 纪律） | P2 可选：迁移到已注册投影句柄或事件 `usage` 求和，消掉每次快照的 deprecation warn（§4 P2 行） |
| `v0.2.3-alpha.2/invalid-tool-arguments-code` | 插件不解析 LLM finish/错误码（无 `MALFORMED_RESPONSE` 判断） | 无需改 | 无 |
| `v0.2.2-rc.3/settings-section-plugins-page`、`session-panel-entries` | `src/client/slots.ts:53` 仍注册 `settings.section`；`src/client/**` 无 `.close()` 调用（`:196`/`:271` 只是注释里讲 `tabActions.close()`）；无 session panel 入口/指标注册 | 无需改（`settings.section` 迁移后仍显示在设置页与插件页；插件不依赖 `close()` 返回语义） | 无 |
| `v0.2.2-rc.2/client-module-metadata`（除 engines.dsh 外） | `src/client/styles.ts:5363-5366` 自建 `<style>` 插入；`tsdown.config.ts` 手写 `window.__ModuleLoader__.load({id:'dsh-auto-team', factory})` 套壳；源码无 `__$dsh_client_module_manifest`/`meta.stylesheets`；无 `[class*="_header_"]` 类名选择器 | 无需改（自用 loader 套壳仍能加载；偏差：禁用/删除插件后注入的 style 不随卸载移除、刷新后消失——可接受） | 无；将来若切宿主 clientBundle 预设再补 `meta.stylesheets` |
| `v0.2.2-rc.3/cordis-loader-entry-validation` | `cordis.patch.yml` 仅 1 条 `insert: - id: auto-team-host, name: 'dsh-auto-team'`（包根名）；host entry `inject` 为字符串数组（合法） | 无需改 | 无 |
| cua-*、office-*、forge-*、archive-*、workspace-write-boundary、web-search、session-status-package、exec-host-rename、declarative-agent-config、session-panel-indicator-removed 等 | 插件无相关服务/工具面接触 | 不适用 | 无 |

### 3.3 待验证（真机项，本次只读审计无法闭环；建议 P1-2 回填本表）

| 项 | 现状 | 验证动作 | 通过判据 |
|---|---|---|---|
| 事件订阅修复后的真实链路 | 探针只证明 `ctx.root` 抛错、`ctx.on` 的 `{global:true}` 选项仍在（`events.ts:126`）；未在 0.3.0-rc.2 上实跑收到 `tools/result`/`tools/execute`/`agent/created`/`session/event` | 打上 P0-1 后在隔离克隆 profile 起 0.3.0-rc.2，调用一次队长工具 + 一次成员 spawn→回执 | 监听器收到事件；无 `宿主未提供事件订阅`/`订阅失败`/`宿主未提供 ctx.on` 告警；成员实际模型路由回填、noWait 守卫装配、usage 有值 |
| 面板渲染（React 19 + slots/parent 变化） | client 不消费标准 props、无 DOM 直子依赖（§3.2），React 代码无被移除 API；真机 0.3.0-rc.2 面板未跑 | 打开右栏页签、设置页、任务展开/列表 | 页签出现、设置页可开、列表布局不破 |
| subagent 名字与续聊 | 源码形状已对上（`{self,parent}`、`sendMessage(sender,targetId,content,{signal})`、authority `{kind:'ancestor',agent}`）；真机 0.3.0-rc.2 未跑 | spawn→`sendMessage`→`interrupt`→`resume`，检查成员名（`lead/...` 取末段）与 binding 对账 | 成员身份名、续聊、中断正常 |
| `{global:true}` 的实际事件可达性 | options 字段存在（`events.ts:126`）；真宿主未跑 | 同第一行 | 根作用域事件能收到；若仍收不到，另查作用域（保留 `{global:true}`，不要退回 `ctx.root`） |

## 4. P0/P1 改动清单（可直接派实现卡；每条 ≤3 文件）

| ID | 级别 | 文件（≤3） | 修什么 | 依据指南 | 验收/自检（改回错误实现会变红） |
|---|---|---|---|---|---|
| **P0-1** | P0 | `src/host/adapters.ts`；`test/host-runtime-contract.test.ts`（新增）；`docs/teamflow/architecture/HOST-EVENTS.md` | 删掉 `adapters.ts:582` 的 `const root = ctx.root`：`subscribeHostEvent` 统一 `ctx.on(event, listener, {global:true})`（两参兜底保留）；`:1869`/`:2213`/`:2359` 守卫只判 `typeof ctx.on === 'function'` / `!ctx.on`；更新 `:566-576`、`:573`、`:1638`、`:2398`、`:2492`、`:2593` 处 root→ctx.on+global 的注释；HOST-EVENTS.md §3.4（`:155` 起）把「root + global」改为「`ctx.on + {global:true}`，Cordis 4.2.0 不许读 `ctx.root`」 | `v0.2.2-rc.2/cordis-root-and-intercept-metadata` | ① `! grep -RIn --include='*.ts' -E 'ctx\.root([^A-Za-z0-9_]\|$)' src/host`（现在红：5 行命中；修后绿）；② 新测试：fake ctx 带 `get root(){ throw new Error('cannot get property "root" without inject') }`，断言 `subscribeHostEvent(ctx,'tools/result',fn)` 返回 disposer 且 `ctx.on` 以 `(event, listener, {global:true})` 被调用；③ 把第 582 行改回 `ctx.root` → ② 红；④ 真机探针（§5） |
| **P0-2** | P0 | `package.json`；`README.md`（若写 Node 版本/兼容范围）；CI 配置（若 pinned Node 22.x，则选 `.github/workflows/*`） | `engines.dsh` → `">=0.3.0-rc.2 <0.4.0"`；`engines.node` → `"^24.22.3 \|\| >=26.13.1"`；`devDependencies["@types/node"]` → `"^24"`；README 兼容说明/Node 版本同步 | `v0.2.3-alpha.1/node-24-22-3`；`v0.2.2-rc.2/client-module-metadata` | `node -e 'const p=require("./package.json"); const ok=p.engines.node==="^24.22.3 \|\| >=26.13.1" && /^>=0\.3\.0-rc\.2/.test(p.engines.dsh); console.log(ok); process.exit(ok?0:1)'`（改回 `<0.3.0` 或 `>=22.18` 即红）；Node 24 下 `pnpm typecheck`；`npm pack --dry-run` 清单不变 |
| **P1-1** | P1 | `package.json` | `peerDependencies.react` → `^19.3.1`（peer 里若有 react-dom 同改）；`devDependencies["@types/react"]` → `~19.3.1`；保留 `react` external；`tsconfig.json` `jsx:"react"` 不动 | `v0.2.3-alpha.2/react-19-client-runtime` | `node -e` 断言 peer react `^19.3.1`、`@types/react` `~19.3.1`（改回 `^18.2.0` 即红）；`pnpm typecheck`；`pnpm build` 后 `lib/client.js` 仍 external react；真机面板渲染（§3.3） |
| **P1-2** | P1（验证，不改产品码） | 本报告（或 `02-*.md` 的闭环区）；可选 `logs/teamflow/<runId>/` | 在 0.3.0-rc.2 真机跑 §3.3 四项：事件链路、面板、subagent spawn/resume/interrupt、全局订阅可达性；结果写回 §3.3 表 | §3.3「待验证」各行 | 记录命令 + 退出码 + 关键输出；任一失败建新卡 |
| **P2-1**（记录，不派卡） | P2 | `src/host/adapters.ts`；对应 token-usage 测试文件 | `adapters.ts:458-470` 的双参废弃 `stateOf(session,key)` 迁移到已注册投影句柄或事件 `usage` 求和，消掉每次快照的 deprecation warn；保持「读不到=undefined、绝不伪造 0、calls 单独计」（`:446-456`） | `v0.2.3-alpha.4/session-projection-publication`、`session-projection-stopped-units`、`projection-cache-cached-snapshot-options` | `grep 'stateOf(session, ' src/host/adapters.ts` 0 命中；token-usage 单测全绿；真机日志无 deprecation warn |

> 文件数核对：P0-1 ≤3（adapters.ts、新测试、HOST-EVENTS.md）、P0-2 ≤3、P1-1 =1、P1-2 不涉及产品码、P2-1 ≤2。

## 5. 门禁命令与「改回错误实现会变红」自检

```bash
cd /Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team

# G0 本报告验收（任务卡给定）
test -s docs/teamflow/2026-12-15-r70-dsh-0.3-hardening/01-upgrade-audit.md \
  && grep -q '0.3.0-rc.2' docs/teamflow/2026-12-15-r70-dsh-0.3-hardening/01-upgrade-audit.md \
  && grep -q 'engines.dsh' docs/teamflow/2026-12-15-r70-dsh-0.3-hardening/01-upgrade-audit.md \
  && grep -Eq ':[0-9]+' docs/teamflow/2026-12-15-r70-dsh-0.3-hardening/01-upgrade-audit.md
echo "G0 exit=$?"

# G1 ctx.root 清除（现状为红：5 行命中）
! grep -RIn --include='*.ts' -E 'ctx\.root([^A-Za-z0-9_]|$)' src/host
echo "G1 exit=$?"

# G2 定向测试（P0-1 的测试落地后）
node --test test/host-runtime-contract.test.ts
echo "G2 exit=$?"

# G3 声明面
node -e 'const p=require("./package.json"); const ok=p.engines.node==="^24.22.3 || >=26.13.1" && /^>=0\.3\.0-rc\.2/.test(p.engines.dsh) && p.peerDependencies.react==="^19.3.1"; console.log(ok); process.exit(ok?0:1)'
echo "G3 exit=$?"

# G4 收尾全量（改完后一次）
pnpm typecheck && pnpm test && pnpm build \
  && node --input-type=module -e "await import('./lib/index.js')" \
  && node --input-type=module -e "await import('./lib/client.js')"
echo "G4 exit=$?"
```

变异自检清单（必须实际看到红/绿变化）：

- **M1**：把 `adapters.ts:582` 改回 `const root = ctx.root` → G1 红（重新出现 `:582` 命中）+ G2 红（fake ctx 的 root getter 抛错，断言订阅失败/未注册）。
- **M2**：把 `subscribeHostEvent` 的 `{global:true}` 去掉 → G2 红（断言 `ctx.on` 第三参为 `{global:true}`）。
- **M3**：`engines.dsh` 改回 `>=0.2.1-alpha.2 <0.3.0` → G3 红。
- **M4**：`engines.node` 改回 `>=22.18` → G3 红。
- **M5**：peer `react` 改回 `^18.2.0` → G3 红。

复现 `ctx.root` 抛错的探针（用已安装 Cordis 4.2.0，`app.asar` 内路径直接可用）：

```js
// 用法: ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" probe.cjs "$DSH_INSTALL_DIR/../cordis"
// 实测输出:
//   plugin apply: typeof ctx.on = function
//   plugin ctx.root THROWS: cannot get property "root" without inject
//   plugin ctx.root?.on THROWS: cannot get property "root" without inject
const { Context } = require(process.argv[2] + '/lib/index.js')
;(async () => {
  const root = new Context()
  let done
  const p = new Promise(r => { done = r })
  root.plugin({
    name: 'probe',
    apply(ctx) {
      console.log('plugin apply: typeof ctx.on =', typeof ctx.on)
      try { console.log('plugin ctx.root =', ctx.root) }
      catch (e) { console.log('plugin ctx.root THROWS:', e.message) }
      try { console.log('plugin ctx.root?.on =', ctx.root?.on) }
      catch (e) { console.log('plugin ctx.root?.on THROWS:', e.message) }
      done()
    },
  })
  await Promise.race([p, new Promise(r => setTimeout(r, 500))])
})()
```

## 6. 本次审计实测记录（摘要）

| 检查 | 命令/工具 | 结果 |
|---|---|---|
| 宿主版本 | `cordis_inspect` Runtime.getVersion（input 对象） | `0.3.0-rc.2` |
| 内嵌 Node | `ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" -p 'process.versions.node'` | `24.22.3` |
| 插件 bundle 状态 | `plugin_manager list_bundles` | `dsh-auto-team` 0.2.26，`enabled:true`、`installed:true`、`availability:"profile"`、rows=`auto-team-host` |
| 宿主 entry 状态 | `plugin_manager list_plugins`（total 251） | `include:agent-team`/`include:subagent`/`include:ui-slots`/`include:ui-primitives`/`include:ui-dockkit`/`include:ui-renderer` 等均 `enabled:true`、`fiberPhase:"active"` |
| 插件已激活 | 会话工具清单 + 本次调用 | `auto_team_*` 可用；`cordis_inspect`/`plugin_manager` 调用成功 |
| `ctx.root` 现状 grep | `grep -RIn --include='*.ts' -E 'ctx\.root([^A-Za-z0-9_]|$)' src/host` | 5 行命中：`src/host/adapters.ts:573`（注释）、`:582`、`:1869`、`:2213`、`:2359` |
| Cordis 探针 | §5 脚本 | `ctx.root` 与 `ctx.root?.on` 均抛 `cannot get property "root" without inject`；`ctx.on` 为 function |
| 现有宿主契约文档 | `docs/teamflow/architecture/HOST-EVENTS.md:155` §3.4 | 仍写「必须 root + `{global:true}`」——对 0.3.0-rc.2 已不成立，随 P0-1 一并更新 |

**验证结果**：G0（本报告验收命令）退出码 **0**（执行见交付回执）。G1 现状为**红**（5 行命中，即 P0-1 的待修证据）；G2/G3/G4 是 P0/P1 修复卡落地后的门禁，本任务只读不执行修复，故未跑。
