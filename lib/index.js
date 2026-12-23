import { homedir } from "node:os";
import { AsyncLocalStorage, executionAsyncResource } from "node:async_hooks";
import { createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { spawn, spawnSync } from "node:child_process";
// src/shared/const.ts
/** 面板 HTTP 桥前缀：host/http.ts 与 client/api.ts 的一致契约（改一边必须改另一边）。 */
const BRIDGE_ROUTE = "/api/auto-team";
/**
* 技能正文长度上限（字符，r10 AC-19）。
*
* 放在 shared 而不是 host/config.ts：**客户端编辑弹层要先拦**（否则用户敲到一半才被宿主拒绝），
* 宿主 `roles/skills-repo.ts` 还要再校验一次（不信任客户端）。两处必须是同一个数，
* 否则会出现「界面放行、宿主拒绝」的错位——这正是本文件存在的理由（单一定义、两处可见）。
*/
const SKILL_BODY_MAX = 2e4;
/**
* 左栏项目库的装配缓存 TTL（毫秒，r13 AC-23）。
*
* 左栏与右栏会各自按需请求 `/library`；不缓存时每次请求都要把 runs/ 全量读一遍。
* 5s 是「用户切换项目能看到新状态」与「不重复扫盘」的折中，且 snapshot 路径**不走**它。
*/
const LIBRARY_CACHE_MS = 5e3;
/** 记忆注入预算（字符）。AC-25：超出必须截断并在面板显示「已截断」。 */
const MEMORY_INJECT_BUDGET = 4e3;
/** 门禁输出尾部保留字符数（AC-19 证据抽屉只展示尾部，全文落盘）。 */
const GATE_TAIL_CHARS = 4e3;
/** 门禁命令默认超时（毫秒）。AC-19：超时按「未通过」处理，且不得阻塞事件循环（异步执行）。 */
const GATE_TIMEOUT_MS = 3e5;
/**
* 门禁日志「落盘 → 返回」的等待上限（毫秒）。
*
* 门禁执行完不能立刻 resolve：全量输出是流式写文件的，立刻返回会让调用方读到空/半截产物，
* 证据抽屉显示「无输出」（并行跑测试时必现的竞态）。这里等写流 close，但给一个上限兜底，
* 磁盘卡住时门禁也不能一直挂着。
*/
const GATE_FLUSH_TIMEOUT_MS = 1e3;
const GATE_TIMEOUT_ESCALATION_CAP_MS = 6e5;
const GATE_RETRY_COOLDOWN_MS = 3e4;
const GATE_UNKNOWN_GRACE_MS = 3e4;
/**
* 停滞判定阈值（毫秒）：成员「活着但持续没有实质工具调用」多久算停滞（AC-13）。
*
* **全仓唯一定义处**：`team/stall.ts` 的 `stallOf()` 只接收参数、不自读常量，
* `watcher.tick`（告警出口）与 `bridge.membersOf`（展示出口）都从这里取阈值传入 ——
* 两处共用同一份判定实现 + 同一个阈值，才不会出现「面板说没停、日志说停了」的分叉。
* 判据：全仓 `STALL_MS` 的 `export const` 定义只允许出现在本文件（别处必须 import 或收参数）。
*/
const STALL_MS = 9e4;
/**
* noWait 守卫阈值（毫秒）：队长在**前台同步**等待超过这个时长即被拒（AC-4/AC-5）。
*
* 判据是「段首命令语义 + 时长」而不是字符串包含 `sleep` —— 误杀正常命令是这个守卫最大
* 的风险（守卫把队长自己的工作挡死，比不守卫更糟），所以只拦明确的等待语义：
* `sleep N`（N 超阈值）、`wait`、前台 `tail -f`、阻塞式 `read`。轮询式轮询 `for i in 1..10; do sleep 1; done`
* 由每段累计判定，见 `team/guard.ts` 的 `sleepMsOf`。
*
* **全仓唯一定义处**：`guard.ts` 只收参数、不自读常量（与 `STALL_MS` 同一纪律）。
*/
const NOWAIT_THRESHOLD_MS = 5e3;
/**
* Trigger 合法种类白名单：**恰 4 个**（AC-13），定义只允许出现这一处。
*
* 为什么放在配置单点而不是 `team/trigger.ts`：宿主要**跨文件**用它两处——
* `team/trigger.ts:188` 的 `fastOf`（不认识的 kind 直接 drop）与 `store.ts` 的
* `normalizeTriggers`（读盘时丢掉脏值）。原先两处各写一份字面量，新增第 5 类时
* 只改一处就会出现「事件能进来、读盘就被当作脏值丢掉」的半失效（r5 验收 R2）。
* 放在这里后，`trigger.ts` 只 re-export（保持既有 import 面不变），`store.ts` 直接引用。
*
* 新增种类时必须同时补：归一化构造器（`team/trigger.ts`）、Fast 判据、面板文案、
* 以及 `test/trigger.test.ts` 的「四类各有构造器」扫描。
*/
const TRIGGER_KINDS = [
	"gate_failed",
	"member_exit",
	"dep_ready",
	"stall_timeout"
];
/** 单次记忆展开的字符上限（AC-9）：超出截断并置 `truncated`，绝不把 4000 预算一次吃光。 */
const MEMORY_EXPAND_MAX_CHARS = 4e3;
/** 宿主工具名前缀（工具名全局唯一，必须带前缀防撞）。 */
const TOOL_PREFIX = "auto_team_";
/** 无项目上下文时的兜底工作区名（路径解析用，绝不写盘）。 */
const FALLBACK_WORKSPACE = "default";
/**
* 设置页可配参数的**缺省值**（r7 AC-11/AC-13）。
*
* 铁律：每一项都必须引用上面的冻结常量，不许在这里重新写一遍数字 ——
* 否则「默认并发 3」就有两个真值，settings.json 少写一项与不写文件会给出不同结论。
* 上面那些常量本身**一个值都不改**（AC-11 的形态冻结判据就是它们各自只出现一次）。
*/
const DEFAULT_SETTINGS = {
	concurrencyLimit: 3,
	memoryBudget: MEMORY_INJECT_BUDGET,
	stallMs: STALL_MS,
	maxAttempts: 3,
	gateTimeoutMs: GATE_TIMEOUT_MS,
	stepReminderAt: 40
};
/**
* 可配参数的合法域（闭区间，均为整数）。写在这里的唯一理由是**校验与设置页提示共用同一份**：
* 校验函数（host/settings.ts）按它拒绝非法值，设置页按同一个数字显示「1~8」，
* 两边各写一份就会出现「页面说 1~8、保存时按 1~6 拒」的错位。
*/
const SETTINGS_LIMITS = {
	concurrencyLimit: [1, 8],
	memoryBudget: [200, MEMORY_INJECT_BUDGET],
	stallMs: [1e3, 6e5],
	maxAttempts: [1, 10],
	gateTimeoutMs: [1e3, 6e5],
	stepReminderAt: [0, 200]
};
/**
* 角色提示词字符上限（r7 AC-7）。
*
* 8000 字符是「一整段可读的职责说明」的合理上界：再长成员提示词会挤占任务与记忆的预算，
* 而且设计稿里提示词框是固定 96px 内滚，超长内容在界面上等于不可编辑。
*/
const ROLE_PROMPT_MAX = 8e3;
/**
* 模型清单缓存有效期（毫秒，stale-while-revalidate）。
*
* 60s 是「用户刚在宿主里加了模型，下一分钟面板就能看到」与「不因每次快照轮询都打宿主」
* 之间的折中：面板每 2s 取一次快照，没有缓存就是每 2s 一次 `listProviders/listModels`。
*/
const MODEL_CATALOG_TTL_MS = 6e4;
// src/host/paths.ts
/**
* 纯函数：数据落点解析。不读环境（不 import node:os），由调用方注入 home/workspace，
* 因此可被单测（AC：记忆落点与 `..` 逃逸防护必须可验证）。
*/
/** 全局数据根：`<home>/.dsh/auto-team`（PRD：runs/roles/memory 都在这里）。 */
function globalDataRoot(home) {
	return `${trimSlash(home)}/.dsh/auto-team`;
}
/** 运行状态目录。 */
function runsDir(home) {
	return `${globalDataRoot(home)}/runs`;
}
/** 角色目录。 */
function rolesDir(home) {
	return `${globalDataRoot(home)}/roles`;
}
/** 技能正文目录（r10 起是真正的 md 仓储：内置覆盖层 + 导入/系统/手写四来源都在这里）。 */
function skillsDir(home) {
	return `${globalDataRoot(home)}/skills`;
}
/**
* 宿主系统技能库（r10 AC-19）：`<home>/.agents/skills`。
*
* 为什么**不**在 `globalDataRoot` 下面：那是 DSH 自己的技能库约定（`skill_manage` 的默认目录），
* 我们只读不写——写进别人的库里等于污染宿主资产。放在这里只是为了集中派生、避免各处手拼。
*/
function systemSkillsDir(home) {
	return `${trimSlash(home)}/.agents/skills`;
}
/**
* 可配参数落点：`<home>/.dsh/auto-team/settings.json`（r7 AC-13）。
*
* 真机目标是 `~/.dsh/auto-team/settings.json` —— `globalDataRoot` 里**已经含 `.dsh`**，
* 这里绝不能再拼一层（拼了会落到 `~/.dsh/.dsh/...`，表现为「设置保存成功、重启全部丢失」）。
*/
function settingsPath(home) {
	return `${globalDataRoot(home)}/settings.json`;
}
/**
* 队长留痕落点：`<home>/.dsh/auto-team/deviations.jsonl`（r11 F7）。
*
* 同样**不再拼 `.dsh`** —— `globalDataRoot` 已含；多拼一层会落到
* `~/.dsh/.dsh/auto-team/`，症状是「真有记录、面板永远是 0 条」。
*/
function deviationsPath(home) {
	return `${globalDataRoot(home)}/deviations.jsonl`;
}
/** 公共记忆目录（跨项目）。 */
function publicMemoryDir(home) {
	return `${globalDataRoot(home)}/memory/public`;
}
/** 项目记忆目录：`<workspace>/.auto-team/memory`（随工作区走）。 */
function projectMemoryDir(workspace) {
	return `${trimSlash(normalizeWorkspace(workspace))}/.auto-team/memory`;
}
/** 项目门禁产物目录：`<workspace>/.auto-team/artifacts`。 */
function projectArtifactsDir(workspace) {
	return `${trimSlash(normalizeWorkspace(workspace))}/.auto-team/artifacts`;
}
/** 空工作区兜底（只影响解析，不写盘）。 */
function normalizeWorkspace(workspace) {
	const value = (workspace ?? "").trim();
	return value === "" ? `/${FALLBACK_WORKSPACE}` : value;
}
function trimSlash(value) {
	return value.replace(/\/+$/, "");
}
// src/shared/task-actions.ts
const ALLOW = {
	allow: true,
	reason: ""
};
function deny(reason) {
	return {
		allow: false,
		reason
	};
}
/**
* 14 态 × 4 动作的裁决表（DESIGN §3.4 逐格照抄；`pause` 列见 r37，`review` 行见 r42）。
*
* 口径来源（PRD AC-26 + 技术方案 §7.1）：
*  - `cancel`：pending/blocked/ready/waiting/running/rework/failed 允许；
*  - `skip`：只有还没开跑的 pending/blocked/ready/waiting 允许（running 要先取消）；
*  - `edit-acceptance`：除 cancelled/skipped 之外都允许；`done` 也允许（r13 PRD 取代
*    r11#AC-26）—— 宿主对 `done` 走「确认 → 落新命令 → 重跑门禁」，不在允许表里一刀切拒绝。
*  - `pause`（r37）：除 `done/cancelled/skipped`（已结束）外都允许 —— 暂停是「冻结」而不是终态，
*    `paused` 行也必须允许（它语义上是「继续」，文案由客户端按状态切）。
*
* `paused` / `gate` / `interrupted` 的取消与跳过不改：门禁在跑时有回执写回竞态，
* 暂停有页头统一还原，中断的出路是续聊或改验收后重派。
*/
const MATRIX = {
	pending: {
		cancel: ALLOW,
		skip: ALLOW,
		acceptance: ALLOW,
		pause: ALLOW
	},
	ready: {
		cancel: ALLOW,
		skip: ALLOW,
		acceptance: ALLOW,
		pause: ALLOW
	},
	blocked: {
		cancel: ALLOW,
		skip: ALLOW,
		acceptance: ALLOW,
		pause: ALLOW
	},
	waiting: {
		cancel: ALLOW,
		skip: ALLOW,
		acceptance: ALLOW,
		pause: ALLOW
	},
	running: {
		cancel: ALLOW,
		skip: deny("运行中请先取消"),
		acceptance: ALLOW,
		pause: ALLOW
	},
	rework: {
		cancel: ALLOW,
		skip: deny("待返工：请重跑或取消"),
		acceptance: ALLOW,
		pause: ALLOW
	},
	failed: {
		cancel: ALLOW,
		skip: deny("已失败：请重跑或取消"),
		acceptance: ALLOW,
		pause: ALLOW
	},
	interrupted: {
		cancel: deny("已中断：请续聊或改验收后重跑"),
		skip: deny("已中断：请续聊"),
		acceptance: ALLOW,
		pause: ALLOW
	},
	gate: {
		cancel: deny("门禁执行中，等门禁结束"),
		skip: deny("门禁执行中"),
		acceptance: ALLOW,
		pause: ALLOW
	},
	/**
	* r42：门禁已通过、等人工验收。取消/跳过（终态，释放写域）与改验收都允许；
	* **暂停拒绝** —— 验收态不是可冻结的执行态，挡住它只会让写域被无意义地占着。
	* 出路是「打回」或「取消」，文案必须点名，别让用户去找一个不存在的按钮。
	*/
	review: {
		cancel: ALLOW,
		skip: ALLOW,
		acceptance: ALLOW,
		pause: deny("任务在验收中，先打回或取消")
	},
	paused: {
		cancel: deny("已暂停：团队暂停请点页头『继续团队』。单卡暂停请点该行『继续此任务』"),
		skip: deny("已暂停：跳过前需先恢复任务——团队暂停请点页头『继续团队』。单卡暂停请点该行『继续此任务』"),
		acceptance: ALLOW,
		pause: ALLOW
	},
	done: {
		cancel: deny("已完成，无需取消"),
		skip: deny("已完成"),
		acceptance: ALLOW,
		pause: deny("任务已结束，不能暂停")
	},
	cancelled: {
		cancel: deny("已取消"),
		skip: deny("已取消"),
		acceptance: deny("已取消"),
		pause: deny("任务已结束，不能暂停")
	},
	skipped: {
		cancel: deny("已跳过"),
		skip: deny("已跳过"),
		acceptance: deny("已跳过"),
		pause: deny("任务已结束，不能暂停")
	}
};
/** 动作名 → 允许表列名。 */
const KEY_OF = {
	cancel: "cancel",
	skip: "skip",
	"edit-acceptance": "acceptance",
	pause: "pause"
};
Object.fromEntries(Object.keys(MATRIX).map((status) => {
	const row = MATRIX[status];
	return [status, {
		cancel: row.cancel.allow,
		skip: row.skip.allow,
		acceptance: row.acceptance.allow,
		pause: row.pause.allow
	}];
}));
function cellOf(action, status) {
	const row = MATRIX[status];
	if (row === void 0) return null;
	return row[KEY_OF[action]] ?? null;
}
/**
* 该状态下这个动作允许吗。
*
* 未知状态一律不允许（旧 run 文件里出现没见过的状态时，宁可拒绝也不放行一个会改状态的写操作）。
*/
function taskActionAllowed(action, status) {
	return cellOf(action, status)?.allow === true;
}
/**
* 禁用原因（中文，逐字来自 DESIGN §3.4）。允许时返回空串——调用方据此决定要不要挂 `title`。
*/
function taskActionDisabledReason(action, status) {
	const cell = cellOf(action, status);
	if (cell === null) return `未知任务状态「${String(status)}」不允许该动作`;
	return cell.allow ? "" : cell.reason;
}
/**
* 14 条状态中文标签（互不重复）。徽标、任务行、宿主的拒绝文案都读这一张表。
*
* 红只给 `failed` / `interrupted`（tone 在 viewmodel 里）；取消与跳过是用户主动行为，用中性色。
*/
const TASK_STATUS_LABELS = {
	pending: "待派发",
	ready: "就绪",
	blocked: "阻塞",
	waiting: "等待中",
	running: "运行中",
	rework: "待返工",
	failed: "失败",
	interrupted: "已中断",
	gate: "门禁中",
	review: "待验收",
	paused: "已暂停",
	done: "已通过",
	cancelled: "已取消",
	skipped: "已跳过"
};
/**
* 任务终态集合的唯一来源（r70 P1-3）：进入即释放写域、不再计入进行中。
*
* `interrupted` 是终态（成员进程已死，不再改文件），但**不**让计划收口
* （见宿主 dispatch 的 SETTLED_PLAN_STATUSES）——中断的任务还能被续聊救回来。
* store 的列表摘要与 dispatch 的 `isTerminalTaskStatus` 都读这一份；
* 守卫测试 `test/r70-terminal-status-parity.test.ts` 对全部 14 态逐一比对。
*/
const TERMINAL_TASK_STATUSES$1 = /* @__PURE__ */ new Set([
	"done",
	"failed",
	"cancelled",
	"skipped",
	"interrupted"
]);
// src/host/plan/graph.ts
/** 结构校验。返回第一个问题即停（面板只展示一条明确原因，不堆栈）。 */
function validateGraph(nodes) {
	if (nodes.length === 0) return {
		ok: false,
		reason: "计划为空：至少需要一个任务"
	};
	const ids = /* @__PURE__ */ new Set();
	for (const node of nodes) {
		const id = (node.id ?? "").trim();
		if (id === "") return {
			ok: false,
			reason: "存在 id 为空的任务"
		};
		if (ids.has(id)) return {
			ok: false,
			reason: `任务 id 重复：${id}`
		};
		ids.add(id);
	}
	for (const node of nodes) for (const dep of node.dependsOn ?? []) {
		if (dep === node.id) return {
			ok: false,
			reason: `任务 ${node.id} 依赖了自己`
		};
		if (!ids.has(dep)) return {
			ok: false,
			reason: `任务 ${node.id} 依赖了不存在的任务：${dep}`
		};
	}
	const cycle = findCycle(nodes);
	if (cycle) return {
		ok: false,
		reason: `依赖成环：${cycle.join(" → ")}`
	};
	return { ok: true };
}
/**
* 找出一条环（用于报错信息）。Kahn 拓扑排序剥不掉的节点集合即「在环上或依赖环」，
* 再在其中沿依赖走一圈取真实环路，保证提示可定位。
*/
function findCycle(nodes) {
	const indegree = /* @__PURE__ */ new Map();
	const children = /* @__PURE__ */ new Map();
	for (const node of nodes) {
		if (!indegree.has(node.id)) indegree.set(node.id, 0);
		children.set(node.id, children.get(node.id) ?? []);
	}
	for (const node of nodes) for (const dep of node.dependsOn ?? []) {
		if (!indegree.has(node.id) || !indegree.has(dep)) continue;
		indegree.set(node.id, (indegree.get(node.id) ?? 0) + 1);
		const list = children.get(dep) ?? [];
		list.push(node.id);
		children.set(dep, list);
	}
	const queue = [];
	for (const [id, degree] of indegree) if (degree === 0) queue.push(id);
	const removed = /* @__PURE__ */ new Set();
	while (queue.length > 0) {
		const id = queue.shift();
		removed.add(id);
		for (const child of children.get(id) ?? []) {
			const next = (indegree.get(child) ?? 0) - 1;
			indegree.set(child, next);
			if (next === 0) queue.push(child);
		}
	}
	if (removed.size === nodes.length) return null;
	const remaining = nodes.filter((node) => !removed.has(node.id));
	const byId = new Map(nodes.map((node) => [node.id, node]));
	const path = [];
	const seen = /* @__PURE__ */ new Map();
	let cursor = remaining[0]?.id;
	while (cursor !== void 0) {
		const at = seen.get(cursor);
		if (at !== void 0) return [...path.slice(at), cursor];
		seen.set(cursor, path.length);
		path.push(cursor);
		cursor = (byId.get(cursor)?.dependsOn ?? []).find((dep) => !removed.has(dep));
	}
	return remaining.map((node) => node.id);
}
/**
* 依赖是否已满足 —— 全仓唯一判定口（AC-26「skipped 视为依赖满足」）。
*
* - skipped 满足：用户显式跳过一条任务，语义就是「不再执行它、下游照常推进」；
* - cancelled 不满足：取消的语义是「这条做不了了」，下游留在 blocked 由人决定；
* - done 满足；其余（pending/running/...）都不满足。
*
* **锁死**：r42 的 `review`（门禁通过、待人工验收）**不算满足** —— 人工还没放行，
* 下游就不能基于这份「未验收的产出」开工。只有 done/skipped 两个值能返回 true，
* 新增状态一律默认不满足（新增状态若要满足，必须改这个函数并同步 readyTasks 的口径）。
*
* 为什么必须是函数：dispatch 的下游解锁、readyTasks、blockedTasks 三处都要判，
* 各写一遍 `status === 'done'` 的话，第一次改语义（加 skipped）就会分叉。
*/
function depSatisfied(status) {
	return status === "done" || status === "skipped";
}
/** 可派发集合：自身状态为 pending/ready/rework，且所有依赖都已满足。 */
function readyTasks(tasks) {
	const satisfiedIds = new Set(tasks.filter((task) => depSatisfied(task.status)).map((task) => task.id));
	return tasks.filter((task) => task.status === "pending" || task.status === "ready" || task.status === "rework").filter((task) => (task.dependsOn ?? []).every((dep) => satisfiedIds.has(dep))).map((task) => task.id);
}
/** 被阻塞集合 → 阻挡它的未满足依赖列表。 */
function blockedTasks(tasks) {
	const satisfiedIds = new Set(tasks.filter((task) => depSatisfied(task.status)).map((task) => task.id));
	return tasks.filter((task) => task.status === "pending" || task.status === "ready" || task.status === "rework").map((task) => ({
		id: task.id,
		waitingOn: (task.dependsOn ?? []).filter((dep) => !satisfiedIds.has(dep))
	})).filter((entry) => entry.waitingOn.length > 0);
}
/**
* r65 D1：级联终结里「上游已死」的状态 —— 依赖永远不会被满足（`depSatisfied` 不认它们）。
*
* 只收 `cancelled` 与 `failed`（都是终态）：上游一条失败、一条取消，下游等它们永远等不到。
*
* **`skipped` 永远不该出现在这里**：`depSatisfied` 把 skipped 当**满足**，它的下游本就该被
* 解锁并照常推进，而不是被级联作废。把它写进这个集合会让人误以为「跳过也会连带下游」，
* 而且会让 `unmet.every(dead)` 的判据看起来在防御一个不可能出现的分支。
*/
const DEAD_UPSTREAM_STATUSES = /* @__PURE__ */ new Set(["cancelled", "failed"]);
/**
* r65 D1：级联终结的候选状态 —— 自身还没开跑、只在等依赖的任务。
*
* 只扩到 blocked/pending/ready：修订把上游作废后，直接下游可能当场转 blocked，而它的
* 下游（修订前就是 pending）**没有任何环节会把它转成 blocked**，于是它会停在 pending：
* `readyTasks` 因依赖已 cancelled 永远不派它、`allSettled` 也永远等不到它 → 面板永远
* 「运行中」。候选集合必须含 pending/ready，才能让不动点迭代一路穿到链尾。
*
* **`waiting`（写域等待）不得作废**：它等的是写域锁、不是依赖，锁释放后必须能自己跑；
* `paused`/`running`/`gate`/`review` 同样不动（人已介入或正在执行）。
*/
const UNREACHABLE_CANDIDATE_STATUSES = /* @__PURE__ */ new Set([
	"blocked",
	"pending",
	"ready"
]);
/**
* r65：级联终结 —— 把「依赖永远无法满足」的 blocked/pending/ready 任务一并作废，直到不动点。
*
* 判据：任务 `status` 属于 `blocked | pending | ready`（见 `UNREACHABLE_CANDIDATE_STATUSES`），
* 且它**所有未满足的依赖**都已是 `cancelled`/`failed`（见 `DEAD_UPSTREAM_STATUSES`）。
* 只满足一部分（还有 pending/running 的上游）就原样留着，由人决定。
* `skipped` 已被 `depSatisfied` 视为「满足」，因此永远不会出现在未满足集合里，也不触发级联，
* 由 `skipTask` 当场解锁下游兜住。
*
* 为什么需要：`depSatisfied` 只认 done/skipped —— cancelled 永不算满足，于是上游一被取消，
* 下游就永久 blocked：`readyTasks` 不取它、`blockedTasks` 一直报它、收口判定永远等它。
* 级联只能由宿主显式做（用户取消一条任务 ≠ 自动取消它的下游，但「下游已无路可走」必须收口）。
*
* 为什么候选含 pending/ready（r65 D1）：修订只把直接下游转 blocked，更下游在修订前就是
* pending，没有任何环节会再审视它；候选只有 blocked 时它会永久 pending（依赖已 cancelled，
* `readyTasks` 不派、`allSettled` 不收）→ 面板永远「运行中」。
*
* 纯函数：不改入参（`changed === 0` 时原样返回同一个数组），不碰宿主。
*
* @param at     作废时刻（写入 `cancelledAt`，调用方负责与本次落盘的其他时间戳同源）
* @param reason 可选的上下文说明，追加在原因末尾：「上游 t4 已取消，依赖无法满足（需求修订）」
*/
function settleUnreachable(tasks, at, reason) {
	const context = (reason ?? "").trim();
	const suffix = context === "" ? "" : `（${context}）`;
	let current = tasks;
	let changed = 0;
	for (;;) {
		const byId = new Map(current.map((task) => [task.id, task]));
		let round = 0;
		const next = current.map((task) => {
			if (!UNREACHABLE_CANDIDATE_STATUSES.has(task.status)) return task;
			const unmet = (task.dependsOn ?? []).filter((dep) => {
				const upstream = byId.get(dep);
				return upstream !== void 0 && !depSatisfied(upstream.status);
			});
			if (unmet.length === 0) return task;
			if (!unmet.every((dep) => DEAD_UPSTREAM_STATUSES.has(byId.get(dep)?.status ?? ""))) return task;
			round += 1;
			const failedUpstream = unmet.find((dep) => byId.get(dep)?.status === "failed");
			const cause = failedUpstream === void 0 ? `上游 ${unmet[0]} 已取消，依赖无法满足` : `上游 ${failedUpstream} 已失败，依赖无法满足`;
			return {
				...task,
				status: "cancelled",
				cancelledAt: at,
				cancelReason: `${cause}${suffix}`,
				cancelledBy: "upstream",
				waitingOn: void 0,
				waitReason: void 0
			};
		});
		if (round === 0) break;
		changed += round;
		current = next;
	}
	return {
		tasks: current,
		changed
	};
}
/**
* 计划已收口（不会再变）的状态：只有它们才有「结束时刻」。
*
* r25：显式导出成 `PLAN_TERMINAL_STATUSES` 并只服务 **run 级**语义（结束时刻、列表里的
* `ongoing`/`active` 归零）。**不要**拿它跟任务级的 `SUMMARY_TERMINAL_STATUSES` 混用：
* 前者判 plan.status，后者判 task.status，两张表回答的是不同问题。
*/
const PLAN_TERMINAL_STATUSES = /* @__PURE__ */ new Set(["terminated", "cancelled"]);
/**
* run 的结束时刻（r20）。
*
* 真实落盘值优先（r20 起 `team/dispatch.applyReceipt` 收口、`bridge.cancel` 取消都会写
* `finishedAt`）。历史 run（r20 之前只改 `plan.status`、不记时间）用**可核实的事实**回退：
*  1. 各任务 `taskTimes[].endedAt` 的最大值 —— 收口只会发生在最后一个任务结束之后；
*  2. 最后一条消息的 `at` —— 没有任务时间的旧 run（例如派发前取消）只剩消息时间可核。
* 取两者较大值（结束时刻不早于任一可核事实）。都拿不到 → `undefined`，界面继续显示
* 「不可得」，绝不拿 `now` 冒充；进行中的 run 没有结束时刻，不看回退。
*
* 只读派生、不落盘：替代口径是**下限**，写进文件会与真实收口时刻混成同一种证据。
*/
function finishedAtOf(state) {
	const recorded = finiteOptional(state.finishedAt);
	if (recorded !== void 0) return recorded;
	if (!PLAN_TERMINAL_STATUSES.has(state.plan.status)) return void 0;
	let latest;
	for (const record of Object.values(state.taskTimes ?? {})) {
		const endedAt = finiteOptional(record?.endedAt);
		if (endedAt !== void 0 && (latest === void 0 || endedAt > latest)) latest = endedAt;
	}
	const lastMessage = state.messages?.[state.messages.length - 1];
	const lastAt = finiteOptional(lastMessage?.at);
	if (lastAt !== void 0 && (latest === void 0 || lastAt > latest)) latest = lastAt;
	return latest;
}
/**
* r26：真实派发成功后的计划态推进 —— `draft → dispatching`。
*
* 只进不退、幂等：只有 `draft` 会被改写；已是 `dispatching`（重复派发/并发成功）、
* `paused`、`terminated`、`cancelled` 一律返回 `null`（调用方不写盘）。派发失败路径
* 不得调用本函数，因此失败时计划保持 `draft`，用户仍能再次点派发。
*/
function advancePlanToDispatching(state) {
	if (state.plan.status !== "draft") return null;
	return {
		...state,
		plan: {
			...state.plan,
			status: "dispatching"
		}
	};
}
/** r24：只有「还在进行」的计划会被自动收口；终态与暂停不算（暂停是用户主动事务）。 */
const STALE_CANDIDATE_STATUSES = /* @__PURE__ */ new Set([
	"draft",
	"dispatching",
	"paused"
]);
/** r24：自动收口的固定文案（面板原文渲染，不拼装）。 */
const STALE_PLAN_REASON = "计划长时间无活动且没有成员在跑，已自动收口";
/**
* r24：一次 run 的「最后活动时刻」—— 取所有可核实事实的最大值。
*
* 候选事实：`plannedAt`、各任务计时区间两端、消息账本各条 `at`、需求修订时刻、
* 任务 `revisedAt`。故意**不**看 `Date.now()`：没有活动就是没有活动，拿当前时刻兜底
* 会让残留 run 永远显得「刚刚活跃过」。
*/
function lastActivityAtOf(state) {
	let latest = finiteOptional(state.plannedAt) ?? finiteOptional(state.plan.createdAt) ?? 0;
	const bump = (value) => {
		const at = finiteOptional(value);
		if (at !== void 0 && at > latest) latest = at;
	};
	for (const record of Object.values(state.taskTimes ?? {})) {
		bump(record?.startedAt);
		bump(record?.endedAt);
	}
	for (const record of Object.values(state.taskPauses ?? {})) bump(record?.at);
	for (const message of state.messages ?? []) bump(message?.at);
	for (const revision of state.plan.revisions ?? []) bump(revision?.at);
	for (const task of state.plan.tasks) {
		bump(task.revisedAt);
		bump(task.silentFinish?.at);
	}
	return latest;
}
/**
* r25：计划收口时一并终结的「残留任务」状态词。
*
* 用**任务级**终态集合的反面：done/failed/cancelled/skipped/interrupted 之外的一切
* （running/gate/rework/pending/blocked/ready/paused/waiting）都必须被终结，否则已收口的
* run 里会留下「还在跑 / 还能点派发」的假活任务，面板的 ongoing/active 也会自相矛盾。
* 集合本身复用 `SUMMARY_TERMINAL_STATUSES`（与 `team/dispatch.ts` 的终态表同源），
* 不在这里再抄一份，避免新增终态时漂移。
*/
function cancelResidualTasks(state, finishedAt, reason) {
	const cancelReason = `计划已收口：${reason}`;
	let changed = 0;
	return {
		tasks: state.plan.tasks.map((task) => {
			if (SUMMARY_TERMINAL_STATUSES.has(task.status)) return task;
			changed += 1;
			const { silentFinish: _silentFinish, ...rest } = task;
			return {
				...rest,
				status: "cancelled",
				cancelledAt: finishedAt,
				cancelReason,
				cancelledBy: "stale"
			};
		}),
		changed
	};
}
/**
* r24：残留计划自动对账（进程内只调用一次，见 `bridge.createBridge`）。
*
* 对「仍在进行、无 `finishedAt`/`termination`、最后活动早于 `staleMs`、且本进程没有该 run
* 存活成员」的 run 落盘收口（`status='terminated'` + `finishedAt=最后活动时刻` +
* `termination.kind='stale'`）。r25：**同一次落盘**把残留任务一并终结（见
* {@link cancelResidualTasks}），不能先写终态再补任务 —— 中间态被面板读到就是脏数据。
* 幂等：第二次启动时状态已是终态，直接跳过，不再改写文件。
*
* 返回被收口的 runId 列表（供日志/测试断言；正常运行时通常为空）。
*/
function reconcileStalePlans(store, options) {
	const staleMs = options.staleMs ?? 18e5;
	const now = options.now;
	const reconciled = [];
	for (const summary of store.list()) {
		const state = store.load(summary.runId);
		if (state === null) continue;
		const lastActivityAt = lastActivityAtOf(state);
		const settled = settleUnreachable(state.plan.tasks, lastActivityAt);
		const healed = settled.changed === 0 ? state : {
			...state,
			plan: {
				...state.plan,
				tasks: settled.tasks
			}
		};
		const live = options.hasLiveMembers?.(state.plan.runId) === true;
		if (!(STALE_CANDIDATE_STATUSES.has(state.plan.status) && !(state.plan.status === "paused" && state.pause !== void 0) && state.finishedAt === void 0 && state.termination === void 0 && !live) || lastActivityAt >= now - staleMs) {
			if (settled.changed > 0 && !live) try {
				store.save(healed);
			} catch {}
			continue;
		}
		const cancelled = cancelResidualTasks(healed, lastActivityAt, STALE_PLAN_REASON);
		try {
			store.save({
				...healed,
				plan: {
					...healed.plan,
					status: "terminated",
					tasks: cancelled.tasks
				},
				finishedAt: lastActivityAt,
				termination: {
					kind: "stale",
					reason: STALE_PLAN_REASON
				}
			});
			reconciled.push(state.plan.runId);
		} catch {}
	}
	return reconciled;
}
/** r25：历史 run 没有收口原因时的兜底文案（不编造具体来源，只说「已结束」）。 */
const CLOSED_RUN_FALLBACK_REASON = "该运行已结束";
/**
* r25：一次性修正已收口的历史 run —— 终态 run 里仍留着非终态任务时，按
* {@link cancelResidualTasks} 把它们一并终结（`cancelledBy='stale'`）。
*
* 幂等判据是「没有残留任务就**不写盘**」：第二次启动零 `save`，文件字节逐字不变。
* 单个 run 修失败只跳过并 `onWarn`，绝不让启动/面板读取失败 —— 历史脏数据不该导致
* 整个面板打不开。返回被修正的 runId 列表（正常运行时为空）。
*/
function repairClosedRuns(store, options = {}) {
	const repaired = [];
	for (const summary of store.list()) try {
		const state = store.load(summary.runId);
		if (state === null) continue;
		if (!PLAN_TERMINAL_STATUSES.has(state.plan.status)) continue;
		const finishedAt = finishedAtOf(state) ?? lastActivityAtOf(state);
		const reason = state.termination?.reason ?? CLOSED_RUN_FALLBACK_REASON;
		const settled = settleUnreachable(state.plan.tasks, finishedAt);
		const healed = settled.changed === 0 ? state : {
			...state,
			plan: {
				...state.plan,
				tasks: settled.tasks
			}
		};
		const cancelled = cancelResidualTasks(healed, finishedAt, reason);
		if (cancelled.changed === 0 && settled.changed === 0) continue;
		store.save({
			...healed,
			plan: {
				...healed.plan,
				tasks: cancelled.tasks
			}
		});
		repaired.push(state.plan.runId);
	} catch (error) {
		options.onWarn?.(`自动团队：修正已收口运行的残留任务失败（${summary.runId}）：${error instanceof Error ? error.message : String(error)}`);
	}
	return repaired;
}
/**
* 陈旧写盘：`expectRev` 与盘中版本号不一致。
*
* `code` 是稳定标识（调用方可按码做重读重试），`message` 只用于日志/诊断。
*/
var StaleWriteError = class extends Error {
	code = "STALE_WRITE";
	runId;
	expectRev;
	actualRev;
	constructor(runId, expectRev, actualRev) {
		super(`陈旧写盘（run ${runId}）：期望 rev=${expectRev}，盘中 rev=${actualRev}`);
		this.name = "StaleWriteError";
		this.runId = runId;
		this.expectRev = expectRev;
		this.actualRev = actualRev;
	}
};
/**
* 持锁改写前的快照选择：**盘上版本严格更新时以盘为准**，否则保留调用方手里那份。
*
* `dispatchReadyLocked` / `resumeRunLocked` 的约定是「传入的 state 只用来取锁键，锁内重新 load」：
* 拿锁之前的 await 里可能有锁外写者落过盘（用量投影、宿主端口回调）。盘上 `rev` 严格更大就说明
* 真的发生过这种写，必须用盘上那份重算，否则会覆盖掉别人写的字段。
*
* 同版本（或盘上更旧）时保留传入快照：调用方手里可能带着**尚未落盘**的纯函数结果
* （`applyReceipt` / `revisePlan` 这类），同版本说明盘上没有一个更晚的写，丢了就是丢写。
* 读不到（文件被删/损坏）同样退回传入快照，行为与加锁前一致。
*/
function lockedSnapshot(store, state) {
	const disk = store.load(state.plan.runId);
	if (disk === null) return state;
	if (state.rev === void 0) return state;
	return normalizeRev(disk.rev) > normalizeRev(state.rev) ? disk : state;
}
/** 冲突告警去重表（key = runId + 字段路径）：同一处冲突只报一次，避免每个轮询帧刷屏。 */
const mergeConflictWarned = /* @__PURE__ */ new Set();
/** 去重表上限：越界时整体清空（最多让极少数旧冲突再报一次，不会无限增长）。 */
const MERGE_CONFLICT_WARN_LIMIT = 512;
function warnMergeConflict(runId, path) {
	const key = `${runId}\u0000${path}`;
	if (mergeConflictWarned.has(key)) return;
	if (mergeConflictWarned.size >= MERGE_CONFLICT_WARN_LIMIT) mergeConflictWarned.clear();
	mergeConflictWarned.add(key);
	console.warn(`[auto-team] CAS 三方合并冲突（run ${runId}）：字段 ${path} 两边都改过且值不同，取本次写入的值（锁外写者的这次改动被覆盖）`);
}
function isPlainRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
/** 消息账本的身份：按 (at, from, toMemberId, body) 去重（不看 taskId / messageId）。 */
function messageIdentity(record) {
	if (!isPlainRecord(record)) return JSON.stringify(record) ?? String(record);
	const toMemberId = typeof record.toMemberId === "string" ? record.toMemberId : "";
	return `${String(record.at ?? "")}\u0000${String(record.from ?? "")}\u0000${toMemberId}\u0000${String(record.body ?? "")}`;
}
/** 集合类字段的身份函数：按身份对齐合并，而不是整块替换。 */
function arrayIdentity(path, record) {
	if (!isPlainRecord(record)) return JSON.stringify(record) ?? String(record);
	if (path === "messages") return messageIdentity(record);
	if (path === "bindings") return `${String(record.memberId ?? "")}\u0000${String(record.taskId ?? "")}\u0000${String(record.spawnedAt ?? "")}`;
	if (path === "tasks" || path.endsWith(".tasks")) return String(record.id ?? "");
	if (path === "routeAudits") return `${String(record.taskId ?? "")}|${String(record.roleId ?? "")}|${String(record.at ?? "")}`;
	return JSON.stringify(record) ?? String(record);
}
function indexBy(list, path) {
	const indexed = /* @__PURE__ */ new Map();
	for (const item of list) {
		const key = arrayIdentity(path, item);
		if (!indexed.has(key)) indexed.set(key, item);
	}
	return indexed;
}
function messageAt(record) {
	if (!isPlainRecord(record)) return 0;
	const at = record.at;
	return typeof at === "number" && Number.isFinite(at) ? at : 0;
}
/** 按身份对齐的三方数组合并：ours 的顺序在前，theirs 新增的追加在后。 */
function mergeArray(base, ours, theirs, path, scope) {
	const baseIndex = indexBy(Array.isArray(base) ? base : [], path);
	const oursIndex = indexBy(ours, path);
	const theirsIndex = indexBy(theirs, path);
	const merged = [];
	for (const [key, value] of oursIndex) {
		const ancestor = baseIndex.get(key);
		const other = theirsIndex.get(key);
		merged.push(other === void 0 ? value : mergeValue(ancestor, value, other, `${path}[${key}]`, scope));
	}
	for (const [key, value] of theirsIndex) if (!oursIndex.has(key)) merged.push(value);
	if (path === "messages") merged.sort((a, b) => messageAt(a) - messageAt(b));
	return merged;
}
function mergeRecords(base, ours, theirs, path, scope) {
	const merged = {};
	for (const key of /* @__PURE__ */ new Set([
		...Object.keys(ours),
		...Object.keys(theirs),
		...Object.keys(base)
	])) {
		const value = mergeValue(base[key], ours[key], theirs[key], path === "" ? key : `${path}.${key}`, scope);
		if (value !== void 0) merged[key] = value;
	}
	return merged;
}
function mergeValue(base, ours, theirs, path, scope) {
	if (isDeepStrictEqual(ours, theirs)) return ours;
	if (isDeepStrictEqual(ours, base)) return theirs;
	if (isDeepStrictEqual(theirs, base)) return ours;
	if (Array.isArray(ours) && Array.isArray(theirs)) return mergeArray(base, ours, theirs, path, scope);
	if (isPlainRecord(ours) && isPlainRecord(theirs)) return mergeRecords(isPlainRecord(base) ? base : {}, ours, theirs, path, scope);
	warnMergeConflict(scope.runId, path);
	return ours;
}
/**
* `RunState` 的三方合并：`base` = 本次动作开始时锁内盘上的原始态（公共祖先），
* `ours` = 本次要写的结果，`theirs` = CAS 撞车后重新 load 的盘上态。
*
* 逐字段（递归到子字段）的三方语义：
*  - `ours` 未改、`theirs` 改了 → 取 `theirs`（锁外写者刚写的内容必须存活）；
*  - `ours` 改了、`theirs` 未改 → 取 `ours`（本次动作不被别人抹掉）；
*  - 两边都改且值不同 → 取 `ours`，并写一条按 (runId, 字段路径) 去重后的 warn。
*
* 集合类字段按**身份**对齐合并，而不是整块替换：
*  - `messages` 按 (at, from, toMemberId, body) 去重、按时升序；
*  - `plan.tasks` 按 `id` 对齐、逐字段三方合并（两边各改不同字段时都要保留）；
*  - `bindings` 按 `memberId`，`taskTimes` / `progress` / `usage.byMember` 等键控记录逐键三方合并。
*
* `rev` 一律取 `theirs.rev`：合并结果本身还没有落盘版本，CAS 基准只能是盘上那一版。
*/
function mergeRunState(base, ours, theirs) {
	return {
		...mergeRecords(base, ours, theirs, "", { runId: ours.plan.runId }),
		version: 3,
		rev: theirs.rev
	};
}
/**
* 持锁写盘的严格 CAS：`save(state, { expectRev })` → 陈旧则锁内重读、三方合并、重试。
*
* 为什么需要它：`save()` 的锁内自动 CAS 是**重基**语义（见 `save` 的注释）——发现盘上版本更高时
* 悄悄按新版本写下去，因此「锁外有人写过盘」这件事对调用方不可见。要真正启用 CAS，调用方必须
* 显式给出期望版本（自己 load 到的那份 `state.rev`）。
*
* 显式 CAS 一旦失败说明 await 期间有锁外写者插进来（用量投影、宿主端口回调、测试直接写盘）。
* 这时只把版本号重基是**丢更新**：我方整份旧快照写回去，会把对方刚写的 messages 账本、
* usage/progress、task.evidence 抹掉。所以锁内 `load` 一次盘上真值后走 {@link mergeRunState}
* 做三方合并（base = 本次动作开始时的锁内快照），最多 `maxRetries` 次；超过次数或盘上已无该 run 时
* 原样抛出 {@link StaleWriteError}，绝不无限重试、绝不吞掉。
*
* base 拿不到（文件被删/损坏）时退回旧语义（只重基版本号）：宁可保守也不能把 `ours` 当 base
* —— 那等于整份让位给 `theirs`，本次动作就白做了。
*
* 注意：必须在 {@link RunsStore.withRunLock} 内调用 —— 重读只有在锁内才是真值。
*/
function saveWithCas(store, state, maxRetries = 2) {
	const runId = state.plan.runId;
	const recorded = store.baseline === void 0 ? void 0 : store.baseline(runId);
	const base = recorded === void 0 ? store.load(runId) : recorded;
	let current = state;
	let attempt = 0;
	for (;;) try {
		store.save(current, { expectRev: current.rev });
		return current;
	} catch (error) {
		if (!(error instanceof StaleWriteError) || attempt >= maxRetries) throw error;
		attempt += 1;
		const fresh = store.load(runId);
		if (fresh === null) throw error;
		current = base === null ? {
			...current,
			rev: fresh.rev
		} : mergeRunState(base, current, fresh);
	}
}
/**
* r91：当前同步调用栈是否处在 `setTimeout` / `setImmediate` / `queueMicrotask` / `nextTick`
* 这类独立派发回调里（`await` 之后本链自己的续体资源是 Promise/普通对象，不在此列）。
*
* ALS 会把锁帧继承给临界区里排出去的 timer 回调；如果外层回调还握着锁在 `await`，timer
* 回调继续调用 `withRunLock` 时 `holders` 里仍是同一个外层帧 —— 只看 `frame.held` 会把
* 它误判成「同链重入」，绕过真锁与正在运行的临界区并发。独立回调必须排队重新拿真锁。
*/
function isDetachedMacrotask() {
	const resource = executionAsyncResource();
	if (resource === null || resource === void 0 || typeof resource !== "object") return false;
	if (typeof resource._idleTimeout === "number" || typeof resource._onImmediate === "function") return true;
	const name = resource.constructor?.name;
	return name === "Timeout" || name === "Immediate" || name === "AsyncResource" || name === "TickObject";
}
var RunsStore = class {
	/** 显式字段赋值而非构造器参数属性：node --test 的类型剥离（strip-only）不支持参数属性。 */
	dir;
	/**
	* 成功落盘次数（单调递增）——历史列表 memo 的「写后失效」判据。
	*
	* 放在 store 而不是 bridge：写库的不止 `bridge.saveState`（dispatch / watcher / tools /
	* reconcile 都直接 `store.save`）。把版本号收敛到**唯一写入口** `save()`，这些路径
	* 才都能让历史缓存失效，而不必在每个调用点手工补一次 `historyMemo = null`。
	*/
	writeCount;
	/** 按 runId 串行的锁尾巴：新来的调用排在上一次释放之后。 */
	tails;
	/** 可重入判据：同一异步链（一次动作的 await 上下文）内重复申请同一把锁不排队。 */
	lockContext;
	/**
	* 每个 runId 当前**真实持有**锁的帧（锁释放即删除）。
	*
	* r91：AsyncLocalStorage 会把锁帧继承给临界区里排出去的 `setTimeout` 回调 —— 锁早已释放，
	* timer 回调里的 `frame.held` 却还写着 runId。只看 `frame.held` 会把这类迟到回调误判成
	* 「同链重入」：不排队（与真正持锁者并发写盘）、沿用早已过期的 base/revs（CAS 合并基准错位）。
	*/
	holders;
	constructor(dir) {
		this.dir = dir;
		this.writeCount = 0;
		this.tails = /* @__PURE__ */ new Map();
		this.lockContext = new AsyncLocalStorage();
		this.holders = /* @__PURE__ */ new Map();
	}
	/**
	* 当前异步链（帧及其祖先）是否**真的**还握着该 run 的锁。
	*
	* 三个条件缺一不可：帧继承链上有该 run 的 `held` 标记、该 run 的当前持有者存在、且持有者
	* 正是本帧或本帧的某个祖先帧（先拿 A 再拿 B，在 B 的临界区里重入 A 仍是真重入）。
	* 锁释放后 `holders` 删除持有者，任何继承了旧帧的迟到回调都会落回「重新排队拿真锁」。
	*/
	holdsLock(frame, runId) {
		if (frame === void 0 || !frame.held.has(runId) || isDetachedMacrotask()) return false;
		const active = this.holders.get(runId);
		if (active === void 0) return false;
		for (let cursor = frame; cursor !== void 0; cursor = cursor.parent) if (cursor === active) return true;
		return false;
	}
	/**
	* 当前写盘版本号：`bridge.historyOf` 用它判断 5 秒 memo 是否已过期。
	* 只读；`historyNeutral` 的写不计入（见 `SaveOptions`）。
	*/
	writeEpoch() {
		return this.writeCount;
	}
	/** 读一个 run；v1 裸 Plan 会被 `wrapLegacy` 升成 v2；文件缺失/损坏返回 null。 */
	load(runId) {
		const path = this.fileFor(runId);
		if (path === null || !existsSync(path)) return null;
		try {
			return wrapLegacy(JSON.parse(readFileSync(path, "utf8")));
		} catch {
			return null;
		}
	}
	/**
	* 本次动作（锁内异步链）在该 run 上的基线快照：`withRunLock` 拿到锁时记下的盘上原始态。
	*
	* 不在锁内、或该 run 不在本链锁域里 → `undefined`（调用方自行 load 兜底）；
	* 拿锁时盘上就没有这个 run → `null`（新建 run 的正常情形）。
	*/
	baseline(runId) {
		const frame = this.lockContext.getStore();
		if (frame === void 0 || !this.holdsLock(frame, runId) || !frame.bases.has(runId)) return void 0;
		return frame.bases.get(runId) ?? null;
	}
	/** 盘中当前版本号（盘为唯一真值：多实例/外部写盘都能被 CAS 看到；缺失或非法按 0）。 */
	revOf(runId) {
		const path = this.fileFor(runId);
		if (path === null || !existsSync(path)) return 0;
		try {
			const raw = JSON.parse(readFileSync(path, "utf8"));
			return isRecord$3(raw) ? normalizeRev(raw.rev) : 0;
		} catch {
			return 0;
		}
	}
	/**
	* 按 runId 串行的异步锁（可重入）。
	*
	* 同一 run 的「读状态 → 改 → 写回」必须串起来：`receipt`（跑门禁）、`dispatch`（起成员）、
	* watcher 对账都有 await 窗口，两条路径交叉时后写者会把前者的写盘整份覆盖。
	*
	* 可重入：锁内再调 `act` / `dispatchReady` 不会自锁死（AsyncLocalStorage 记住本链已持有的
	* runId）。不同 run 互不阻塞；`runId` 为空时退化成直接执行（新建 run 之前没有可锁的键）。
	*/
	async withRunLock(runId, fn) {
		if (runId === "") return await fn();
		const frame = this.lockContext.getStore();
		if (this.holdsLock(frame, runId)) return await fn();
		const previous = this.tails.get(runId) ?? Promise.resolve();
		let release;
		const current = new Promise((resolve) => {
			release = resolve;
		});
		const tail = previous.then(() => current);
		this.tails.set(runId, tail);
		await previous;
		const held = new Set(frame?.held ?? []);
		held.add(runId);
		const bases = new Map(frame?.bases ?? []);
		const revs = new Map(frame?.revs ?? []);
		bases.set(runId, this.load(runId));
		revs.delete(runId);
		const child = {
			held,
			revs,
			bases,
			parent: frame
		};
		this.holders.set(runId, child);
		try {
			return await this.lockContext.run(child, fn);
		} finally {
			if (this.holders.get(runId) === child) this.holders.delete(runId);
			release();
			if (this.tails.get(runId) === tail) this.tails.delete(runId);
		}
	}
	/**
	* 整体原子写（tmp + rename）；消息账本 / 停滞记录 / 告警都按上限裁剪后再落盘。
	*
	* 锁内调用自动做 CAS：期望值取「state.rev 与本链已写版本」
	* 的较大者——同一次动作里多次 save 不会因为自己刚写过而判成陈旧，而**别人**在锁外插进来的
	* 写盘仍然会被发现（期望值落后于盘中值 → {@link StaleWriteError}）。
	*/
	save(state, options) {
		const path = this.fileFor(state.plan.runId);
		if (path === null) throw new Error(`非法 runId：${state.plan.runId}`);
		const runId = state.plan.runId;
		const frame = this.lockContext.getStore();
		const inLock = this.holdsLock(frame, runId) && frame !== void 0;
		const diskRev = this.revOf(runId);
		const stateRev = normalizeRev(state.rev);
		const explicit = options?.expectRev;
		if (explicit !== void 0 && explicit !== diskRev) throw new StaleWriteError(runId, explicit, diskRev);
		/**
		* 锁内自动 CAS：期望值 = 「手里这份 state 的版本」与「本链已写版本」的较大者。
		*
		* 不匹配说明锁外有人写过盘（用量投影、宿主端口回调、测试的直接写盘）。r90 前这里
		* 静默重基后整份覆盖盘上状态，会把别人刚写下的终态/消息抹掉（诊断 R2）。现在一律抛
		* `StaleWriteError`，由调用方重读最新状态再决定怎么合并；同一锁链自己刚写完的写
		* 不会撞（`frame.revs` 与 `state.rev` 已同步为最新版本），不需要重基。
		*/
		let base = diskRev;
		if (explicit === void 0 && inLock) {
			const expected = Math.max(stateRev, frame.revs.get(runId) ?? 0);
			if (expected !== base) throw new StaleWriteError(runId, expected, base);
		}
		const rev = Math.max(base, stateRev) + 1;
		state.rev = rev;
		mkdirSync(this.dir, { recursive: true });
		const bindings = state.bindings ?? [];
		const normalized = {
			...state,
			rev,
			version: 3,
			messages: capMessages(state.messages),
			bindings,
			routeAudits: state.routeAudits ?? [],
			progress: capProgress(state.progress, bindings),
			stallAlerts: capStallAlerts(state.stallAlerts ?? []),
			triggers: capTriggers(state.triggers ?? []),
			pause: normalizePause(state.pause),
			project: normalizeLabel(state.project),
			finishedAt: finiteOptional(state.finishedAt),
			usage: normalizeUsage(state.usage),
			taskTimes: normalizeTaskTimes(state.taskTimes),
			taskPauses: normalizeTaskPauses(state.taskPauses),
			pendingConfirmation: normalizePending(state.pendingConfirmation),
			forceParallel: normalizeIdList(state.forceParallel),
			termination: normalizeTermination(state.termination)
		};
		const tmp = `${path}.tmp`;
		writeFileSync(tmp, `${JSON.stringify(normalized, null, 2)}\n`, "utf8");
		renameSync(tmp, path);
		if (options?.historyNeutral !== true) this.writeCount += 1;
		if (inLock) frame.revs.set(runId, rev);
	}
	/** 按会话取最近一次运行（面板「计划」页与「恢复」的默认数据源）。 */
	latestForSession(sessionId) {
		if (!existsSync(this.dir)) return null;
		let best = null;
		for (const entry of readdirSync(this.dir)) {
			if (!entry.endsWith(".json")) continue;
			const state = this.load(entry.slice(0, -5));
			if (state === null || state.plan.sessionId !== sessionId) continue;
			if (best === null || state.plan.createdAt > best.plan.createdAt) best = state;
		}
		return best;
	}
	list() {
		if (!existsSync(this.dir)) return [];
		const out = [];
		for (const entry of readdirSync(this.dir)) {
			if (!entry.endsWith(".json")) continue;
			const state = this.load(entry.slice(0, -5));
			if (state === null) continue;
			const { plan } = state;
			const planClosed = PLAN_TERMINAL_STATUSES.has(plan.status);
			const ongoing = planClosed ? 0 : plan.tasks.filter((task) => !SUMMARY_TERMINAL_STATUSES.has(task.status)).length;
			const resolvedFinishedAt = finishedAtOf(state);
			out.push({
				runId: plan.runId,
				sessionId: plan.sessionId,
				createdAt: plan.createdAt,
				status: plan.status,
				tasks: plan.tasks.length,
				done: plan.tasks.filter((task) => task.status === "done").length,
				...normalizeLabel(state.project) !== void 0 ? { project: normalizeLabel(state.project) } : {},
				...normalizeLabel(plan.goal) !== void 0 ? { goal: normalizeLabel(plan.goal) } : {},
				plannedAt: state.plannedAt,
				...resolvedFinishedAt !== void 0 ? { finishedAt: resolvedFinishedAt } : {},
				...state.usage?.total !== void 0 ? { usageTotals: state.usage.total } : {},
				...state.termination !== void 0 ? { terminationReason: state.termination.reason } : {},
				ongoing,
				active: planClosed ? false : ongoing > 0
			});
		}
		return out.sort((a, b) => b.createdAt - a.createdAt);
	}
	/**
	* runId → 文件路径。runId 是文件名主体，必须拒绝路径分隔符与 `..`，
	* 否则一个脏 runId 就能把 `runs/` 之外的文件读写掉。
	*/
	fileFor(runId) {
		if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(runId)) return null;
		if (runId.includes("..")) return null;
		return `${this.dir}/${runId}.json`;
	}
};
/**
* 把任意落盘内容升成 `RunState` v2（纯函数，无 IO，供单测）。
*
* - v2（`{ version: 2, plan, ... }`）：规范化数组字段，缺失补空；
* - v1（裸 `Plan`）：包成 v2，`plannedAt` 取 `plan.createdAt`，其余三个集合为空；
* - 其它（null / 非对象 / 缺 runId·sessionId·tasks）：返回 null，由调用方当成「没有这次运行」。
*
* `progress` / `stallAlerts` / `triggers` 是 v2 之后**追加的可选字段**：旧 v2 文件没有它们时补空对象/空数组，
* 因此 `version` 不变（不需要迁移脚本，也不会让旧文件被判成坏文件）。
*/
function wrapLegacy(raw) {
	if (!isRecord$3(raw)) return null;
	const plan = normalizePlan(isRecord$3(raw.plan) ? raw.plan : raw);
	if (plan === null) return null;
	return {
		version: 3,
		rev: normalizeRev(raw.rev),
		plan,
		plannedAt: finiteNumber(raw.plannedAt, plan.createdAt),
		messages: capMessages(asArray(raw.messages)),
		bindings: asArray(raw.bindings),
		routeAudits: asArray(raw.routeAudits),
		progress: normalizeProgress(raw.progress),
		stallAlerts: normalizeStallAlerts(raw.stallAlerts),
		triggers: normalizeTriggers(raw.triggers),
		pause: normalizePause(raw.pause),
		project: normalizeLabel(raw.project),
		finishedAt: finiteOptional(raw.finishedAt),
		usage: normalizeUsage(raw.usage),
		taskTimes: normalizeTaskTimes(raw.taskTimes),
		taskPauses: normalizeTaskPauses(raw.taskPauses),
		pendingConfirmation: normalizePending(raw.pendingConfirmation),
		forceParallel: normalizeIdList(raw.forceParallel),
		termination: normalizeTermination(raw.termination),
		memorySunkAt: finiteOptional(raw.memorySunkAt)
	};
}
/**
* runId 生成：时间戳 + 会话短 hash（+ 可选 salt）。
*
* 时间戳是**毫秒**级，同一会话同一毫秒连出两份计划本来会得到同一个 id，后一份静默覆盖
* 前一份（QA D2）。因此把去重做成显式 salt：唯一性由 {@link uniqueRunId} 负责，
* 生成器本身保持纯函数（同样的入参给同样的值，便于单测）。
*/
function makeRunId(sessionId, now, salt = "") {
	let hash = 0;
	for (let index = 0; index < sessionId.length; index += 1) hash = (hash * 31 + sessionId.charCodeAt(index)) % 65535;
	const suffix = salt === "" ? "" : `-${salt}`;
	return `run-${now.toString(36)}-${hash.toString(36)}${suffix}`;
}
/**
* 保证在盘上空的 runId：从 `makeRunId(sessionId, now)` 起，撞了就按 -1、-2… 递增 salt。
*
* 这是 D2 的机械修复点：**任何**「同一毫秒内可能连出两份计划」的路径都走这里，
* 而不是各自拼 id。上限 1000 次后加随机后缀兜底（极端情况下也不覆盖别人的计划）。
*/
function uniqueRunId(store, sessionId, now) {
	const first = makeRunId(sessionId, now);
	if (store.load(first) === null) return first;
	for (let attempt = 1; attempt < 1e3; attempt += 1) {
		const candidate = makeRunId(sessionId, now, String(attempt));
		if (store.load(candidate) === null) return candidate;
	}
	return makeRunId(sessionId, now, `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`);
}
const PLAN_STATUSES = [
	"draft",
	"dispatching",
	"paused",
	"terminated",
	"cancelled"
];
/**
* 落盘任务的合法状态白名单（读盘时用来把脏值归回 pending）。
*
* `interrupted` 必须在这里：watcher 把「成员进程已死、上下文仍在」写成 interrupted（AC-18），
* 如果读盘时被当成脏值归回 pending，面板会显示「待办」而不是「已中断」，
* 而 resume 只挑 running|gate|interrupted —— 恢复就会静默跳过这些任务（AC-17 失效）。
*
* `paused` 同理（r7 AC-9）：暂停期间任务被冻结成 paused，读盘若归回 pending，
* 恢复时会把它当「待办」重派一次 —— 已完成的工作被重跑，是暂停功能最坏的事故形态。
*
* `waiting`（r11 AC-16）**必须**在白名单里：它的等待关系不落盘（无锁表），但状态本身要落盘，
* 否则重启后等待中的任务被归回 pending，下一轮把它当普通待办派发出去 —— 写域互斥静默失效。
* `cancelled` / `skipped`（r11 AC-15/AC-26）是终态：归回 pending 会让「已跳过」的任务复活，
* 而 skipped 同时是「依赖已满足」的判据（graph.depSatisfied），必须原样存活。
*/
const TASK_STATUSES = [
	"pending",
	"blocked",
	"ready",
	"running",
	"waiting",
	"paused",
	"gate",
	"review",
	"done",
	"rework",
	"failed",
	"interrupted",
	"cancelled",
	"skipped"
];
/** 消息账本裁剪：只保留最新 `MESSAGES_LIMIT` 条（顺序不变）。 */
function capMessages(messages) {
	return messages.length <= 200 ? messages : messages.slice(-200);
}
/** 停滞告警裁剪：只保留最新 `STALL_ALERTS_LIMIT` 条（顺序不变）。 */
function capStallAlerts(alerts) {
	return alerts.length <= 50 ? alerts : alerts.slice(-50);
}
/** Trigger 账本裁剪：只保留最新 `TRIGGER_LOG_LIMIT` 条（顺序不变，照 `capStallAlerts` 的形状）。 */
function capTriggers(triggers) {
	return triggers.length <= 100 ? triggers : triggers.slice(-100);
}
/**
* 推进记录裁剪：只保留 live bindings（`!retired`）的 memberId。
*
* 为什么在 `save()` 里做而不是在判定里做：判定需要历史记录（否则成员一退休就把基线丢了），
* 而落盘只需要「对账用得上的那些」——成员死了它的推进记录再也不会被读。
* 传入的 bindings 为空时返回空对象（不是 undefined）：落盘形态稳定，读取端不必判两种空。
*/
function capProgress(progress, bindings) {
	const out = {};
	if (!progress) return out;
	const live = new Set(bindings.filter((binding) => !binding.retired).map((binding) => binding.memberId));
	for (const [memberId, record] of Object.entries(progress)) if (live.has(memberId)) out[memberId] = record;
	return out;
}
/**
* `progress` 规范化：`at` 必须是有限数字，否则整条丢；`alertedAt` / `calls` 非法则删
* （不影响 `at` 的有效性）。
*
* r39：`calls` 是步数提醒的唯一输入，**必须随 run 读回**。早先只保留 `at`/`alertedAt`，
* 于是 `recordProgress` 写进盘的计数在 watcher 下一次 `load()` 时被静默丢掉——提醒链路
* 看起来齐全，真机上却永远不会触发（r39 QA D1）。
*/
function normalizeProgress(raw) {
	const out = {};
	if (!isRecord$3(raw)) return out;
	for (const [memberId, value] of Object.entries(raw)) {
		if (!isRecord$3(value)) continue;
		const at = value.at;
		if (typeof at !== "number" || !Number.isFinite(at)) continue;
		const record = { at };
		const alertedAt = value.alertedAt;
		if (typeof alertedAt === "number" && Number.isFinite(alertedAt)) record.alertedAt = alertedAt;
		const calls = value.calls;
		if (typeof calls === "number" && Number.isFinite(calls) && calls >= 0) record.calls = Math.floor(calls);
		out[memberId] = record;
	}
	return out;
}
/**
* 停滞告警规范化：只留 `kind === 'tool'` 且 `at`/`text` 有效的条目（上限截尾）。
*
* 为什么不接受别的 kind：`stallAlerts` 只承载停滞告警，混进其它 kind 会让面板活动流
* 出现两条来源不同、措辞却相似的行——正是 PRD 反面目标 1 要消灭的重复告警。
*/
function normalizeStallAlerts(raw) {
	const kept = [];
	for (const value of asArray(raw)) {
		if (!isRecord$3(value)) continue;
		if (value.kind !== "tool") continue;
		if (typeof value.at !== "number" || !Number.isFinite(value.at)) continue;
		if (typeof value.text !== "string" || value.text === "") continue;
		kept.push(value);
	}
	return capStallAlerts(kept);
}
/**
* Trigger 账本规范化：只留字段形状完整、`kind` 在白名单内的条目（上限截尾）。
*
* 白名单 `TRIGGER_KINDS` 从 `config.ts` 取（跨文件单点，`team/trigger.ts` 的 `fastOf` 用同一份）
* —— 两处各写一份字面量时，新增第 5 类会漏改一处，表现为「事件能进来、读盘被当脏值丢掉」。
*
* 为什么要逐字段校验而不是整体 `as TriggerRecord[]`：`triggers` 是**可解释性证据**，
* 一条缺 `dedupeKey` 的脏记录会让去重永久失效（同一事件反复推进），
* 一条 `at` 非数字的记录会让面板排序出现 `NaN` 行。宁可丢一条，不可留半条。
*/
function normalizeTriggers(raw) {
	const kept = [];
	for (const value of asArray(raw)) {
		if (!isRecord$3(value)) continue;
		if (typeof value.kind !== "string") continue;
		if (!TRIGGER_KINDS.includes(value.kind)) continue;
		if (value.source !== "event" && value.source !== "poll") continue;
		if (typeof value.at !== "number" || !Number.isFinite(value.at)) continue;
		if (typeof value.runId !== "string" || value.runId === "") continue;
		if (typeof value.dedupeKey !== "string" || value.dedupeKey === "") continue;
		if (typeof value.reason !== "string" || value.reason === "") continue;
		if (typeof value.text !== "string" || value.text === "") continue;
		if (typeof value.accepted !== "boolean") continue;
		kept.push(value);
	}
	return capTriggers(kept);
}
/**
* 暂停记账归一化（r7 AC-9）：白名单校验，任何一项不合格就整体视为「未暂停」。
*
* 为什么整体丢弃而不是局部修补：`pause` 是恢复时的**唯一依据**，半份记录会导致
* 「有的任务还原成 running、有的回落 ready」——那比当成未暂停更危险（会派发一个其实在跑的任务）。
* 整体丢弃的后果只有一个：用户需要重新点一次继续（可见、可恢复）。
*/
function normalizePause(raw) {
	if (!isRecord$3(raw)) return void 0;
	if (typeof raw.at !== "number" || !Number.isFinite(raw.at)) return void 0;
	if (!PLAN_STATUSES.includes(raw.planStatus)) return void 0;
	if (!isRecord$3(raw.tasks)) return void 0;
	const tasks = {};
	for (const [taskId, status] of Object.entries(raw.tasks)) {
		if (taskId === "") return void 0;
		if (!TASK_STATUSES.includes(status)) return void 0;
		tasks[taskId] = status;
	}
	return {
		at: raw.at,
		planStatus: raw.planStatus,
		tasks
	};
}
/** r21：收口记录归一 —— 空 reason 视为没有记录（面板显示「未记录原因」而不是空白）。 */
function normalizeTermination(raw) {
	if (!isRecord$3(raw)) return void 0;
	const reason = normalizeLabel(raw.reason);
	if (reason === void 0) return void 0;
	return {
		reason,
		kind: raw.kind === "cancelled" || raw.kind === "terminated" || raw.kind === "superseded" || raw.kind === "stale" ? raw.kind : "terminated"
	};
}
/**
* 列表摘要用的终态集合：与 `team/dispatch.ts` 的 `TERMINAL_TASK_STATUSES` 同源，
* 都引用 `shared/task-actions.ts` 的唯一常量（r70 P1-3）——
* 这里只服务「左栏是否标活跃 / run 还有几个进行中任务」这两件事（r18b：`active` 与
* `ongoing` 共用它）。
*/
const SUMMARY_TERMINAL_STATUSES = TERMINAL_TASK_STATUSES$1;
/** 可选毫秒值：有限、非负、取整；其余（含 `NaN` / `-1` / 字符串）一律视为缺失。 */
function finiteOptional(value) {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : void 0;
}
/** 可选并发版本号：正整数才留；非法/缺失一律 0（= 还没有任何写盘，首次写盘得 1）。 */
function normalizeRev(value) {
	const rev = finiteOptional(value);
	return rev !== void 0 && rev > 0 ? rev : 0;
}
/** 可选标签（项目名 / id / reason）：非空字符串才留，去首尾空白。 */
function normalizeLabel(value) {
	if (typeof value !== "string") return void 0;
	const text = value.trim();
	return text === "" ? void 0 : text;
}
/** id 列表（`forceParallel`）：去空、去重、保序；空数组归一成 `undefined`（= 没有授权）。 */
function normalizeIdList(value) {
	if (!Array.isArray(value)) return void 0;
	const out = [];
	for (const entry of value) {
		const text = normalizeLabel(entry);
		if (text !== void 0 && !out.includes(text)) out.push(text);
	}
	return out.length > 0 ? out : void 0;
}
/**
* 一组 token 数字：丢非有限/负数；`total` 缺失时按 `input + cacheRead + output` 补（tech §2.5）。
*
* r17 新增 `cacheRead/cacheWrite/calls`：真实宿主把命中缓存的部分单独放在 `cacheReadTokens`
* （`totalTokens` 已含它），这里必须逐项保留 —— 漏一个字段，重新载入 run 后六项指标就没了。
*/
function normalizeTokenTotals(raw) {
	if (!isRecord$3(raw)) return void 0;
	const input = finiteOptional(raw.input);
	const output = finiteOptional(raw.output);
	const cacheRead = finiteOptional(raw.cacheRead);
	const cacheWrite = finiteOptional(raw.cacheWrite);
	const calls = finiteOptional(raw.calls);
	const declared = finiteOptional(raw.total);
	if (declared === void 0 && input === void 0 && output === void 0 && cacheRead === void 0 && cacheWrite === void 0 && calls === void 0) return;
	const totals = { total: declared ?? (input ?? 0) + (cacheRead ?? 0) + (output ?? 0) };
	if (input !== void 0) totals.input = input;
	if (output !== void 0) totals.output = output;
	if (cacheRead !== void 0) totals.cacheRead = cacheRead;
	if (cacheWrite !== void 0) totals.cacheWrite = cacheWrite;
	if (calls !== void 0) totals.calls = calls;
	return totals;
}
function normalizeTotalsMap(raw) {
	const out = {};
	if (!isRecord$3(raw)) return out;
	for (const [key, value] of Object.entries(raw)) {
		const totals = normalizeTokenTotals(value);
		if (totals !== void 0) out[key] = totals;
	}
	return out;
}
/**
* 用量记录归一（AC-19）：分项逐条校验，`attribution` 非法时按「有什么推什么」重推。
*
* 一个数字都没有的记录归成 `undefined`（= 没收到用量），而不是 `total: 0` ——
* 后者会让面板诚实地显示「0 token」，而事实是从没拿到过数据。
*/
function normalizeUsage(raw) {
	if (!isRecord$3(raw)) return void 0;
	const byMember = normalizeTotalsMap(raw.byMember);
	const byTask = normalizeTotalsMap(raw.byTask);
	const total = normalizeTokenTotals(raw.total);
	if (total === void 0 && Object.keys(byMember).length === 0 && Object.keys(byTask).length === 0) return void 0;
	const declared = raw.attribution;
	const record = {
		attribution: declared === "per-member" || declared === "aggregate-only" || declared === "unavailable" ? declared : Object.keys(byMember).length > 0 ? "per-member" : "aggregate-only",
		byMember,
		byTask,
		updatedAt: finiteOptional(raw.updatedAt) ?? 0
	};
	if (total !== void 0) record.total = total;
	return record;
}
/** 任务计时归一（AC-20）：只留毫秒整数；`endedAt < startedAt` 的整条丢弃（时间倒流是坏数据）。 */
function normalizeTaskTimes(raw) {
	if (!isRecord$3(raw)) return void 0;
	const out = {};
	for (const [taskId, value] of Object.entries(raw)) {
		if (!isRecord$3(value)) continue;
		const startedAt = finiteOptional(value.startedAt);
		const endedAt = finiteOptional(value.endedAt);
		if (startedAt === void 0 && endedAt === void 0) continue;
		if (startedAt !== void 0 && endedAt !== void 0 && endedAt < startedAt) continue;
		const record = {};
		if (startedAt !== void 0) record.startedAt = startedAt;
		if (endedAt !== void 0) record.endedAt = endedAt;
		out[taskId] = record;
	}
	return Object.keys(out).length > 0 ? out : void 0;
}
/**
* r37：任务级暂停记账归一：只认「毫秒整数 at + 13 态之一的 from」的项。
*
* `from` 用 `TASK_STATUS_LABELS` 判成员资格（13 态的运行期唯一清单），坏数据整条丢弃 ——
* 恢复时读不到记录会回落 `ready`，好过还原成一个不存在的状态。
*/
function normalizeTaskPauses(raw) {
	if (!isRecord$3(raw)) return void 0;
	const out = {};
	for (const [taskId, value] of Object.entries(raw)) {
		if (!isRecord$3(value)) continue;
		const at = finiteOptional(value.at);
		const from = value.from;
		if (at === void 0 || typeof from !== "string" || !Object.hasOwn(TASK_STATUS_LABELS, from)) continue;
		out[taskId] = {
			at,
			from
		};
	}
	return Object.keys(out).length > 0 ? out : void 0;
}
/** 待确认动作归一：只认 5 类不可逆动作，且必须补齐该动作执行所需的最小字段。 */
function normalizeIrreversibleAction(raw) {
	if (!isRecord$3(raw) || typeof raw.type !== "string") return void 0;
	switch (raw.type) {
		case "cancel": return { type: "cancel" };
		case "cancelTask": {
			const taskId = normalizeLabel(raw.taskId);
			if (taskId === void 0) return void 0;
			const reason = normalizeLabel(raw.reason);
			return reason === void 0 ? {
				type: "cancelTask",
				taskId
			} : {
				type: "cancelTask",
				taskId,
				reason
			};
		}
		case "skipTask": {
			const taskId = normalizeLabel(raw.taskId);
			return taskId === void 0 ? void 0 : {
				type: "skipTask",
				taskId
			};
		}
		case "updateAcceptance": {
			const taskId = normalizeLabel(raw.taskId);
			if (taskId === void 0 || typeof raw.acceptance !== "string") return void 0;
			return {
				type: "updateAcceptance",
				taskId,
				acceptance: raw.acceptance
			};
		}
		case "forceParallel": {
			const taskId = normalizeLabel(raw.taskId);
			return taskId === void 0 ? void 0 : {
				type: "forceParallel",
				taskId
			};
		}
		default: return;
	}
}
/** 未决确认归一（AC-13）：缺 `id` / `action` / `runId` 整条丢弃（残缺记录无法被确认或拒绝）。 */
function normalizePending(raw) {
	if (!isRecord$3(raw)) return void 0;
	const id = normalizeLabel(raw.id);
	const runId = normalizeLabel(raw.runId);
	const action = normalizeIrreversibleAction(raw.action);
	const createdAt = finiteOptional(raw.createdAt);
	if (id === void 0 || runId === void 0 || action === void 0 || createdAt === void 0) return void 0;
	const pending = {
		id,
		action,
		runId,
		createdAt,
		summary: typeof raw.summary === "string" ? raw.summary : "",
		irreversible: true
	};
	const taskId = normalizeLabel(raw.taskId);
	if (taskId !== void 0) pending.taskId = taskId;
	return pending;
}
function normalizePlan(raw) {
	const { runId, sessionId, tasks } = raw;
	if (typeof runId !== "string" || runId === "") return null;
	if (typeof sessionId !== "string" || !Array.isArray(tasks)) return null;
	const plan = {
		runId,
		sessionId,
		createdAt: finiteNumber(raw.createdAt, 0),
		status: PLAN_STATUSES.includes(raw.status) ? raw.status : "draft",
		tasks: tasks.map(normalizeTask).filter((task) => task !== null),
		maxConcurrent: clampConcurrency(raw.maxConcurrent)
	};
	const goal = normalizeLabel(raw.goal);
	if (goal !== void 0) plan.goal = goal;
	const revisions = normalizeRevisions(raw.revisions);
	if (revisions.length > 0) plan.revisions = revisions;
	if (raw.allocation === "solo" || raw.allocation === "team") {
		plan.allocation = raw.allocation;
		if (typeof raw.allocationReason === "string" && raw.allocationReason.trim() !== "") plan.allocationReason = raw.allocationReason;
	}
	return plan;
}
/** r21：修订记录归一 —— `at` 必须有效、`text` 允许为空（只改任务时没有新需求正文）。 */
function normalizeRevisions(raw) {
	const out = [];
	for (const value of asArray(raw)) {
		if (!isRecord$3(value)) continue;
		const at = finiteOptional(value.at);
		if (at === void 0) continue;
		const revision = {
			at,
			text: typeof value.text === "string" ? value.text : "",
			updatedTaskIds: stringList(value.updatedTaskIds),
			addedTaskIds: stringList(value.addedTaskIds),
			cancelledTaskIds: stringList(value.cancelledTaskIds)
		};
		if (typeof value.changeSummary === "string" && value.changeSummary.trim() !== "") revision.changeSummary = value.changeSummary.trim();
		out.push(revision);
	}
	return out;
}
/** 单个任务的最小结构校验：旧文件里缺字段时补默认值，坏条目直接丢弃。 */
function normalizeTask(raw) {
	if (!isRecord$3(raw) || typeof raw.id !== "string" || raw.id === "") return null;
	const task = {
		...raw,
		id: raw.id,
		title: typeof raw.title === "string" ? raw.title : raw.id,
		roleId: typeof raw.roleId === "string" ? raw.roleId : "",
		dependsOn: Array.isArray(raw.dependsOn) ? raw.dependsOn.filter((dep) => typeof dep === "string") : [],
		acceptance: typeof raw.acceptance === "string" ? raw.acceptance : "",
		status: TASK_STATUSES.includes(raw.status) ? raw.status : "pending"
	};
	const writeScopes = stringList(raw.writeScopes);
	if (writeScopes.length > 0) task.writeScopes = writeScopes;
	else delete task.writeScopes;
	const waitingOn = stringList(raw.waitingOn);
	if (waitingOn.length > 0) task.waitingOn = waitingOn;
	else delete task.waitingOn;
	const waitReason = typeof raw.waitReason === "string" ? raw.waitReason.trim() : "";
	if (waitReason !== "") task.waitReason = waitReason;
	else delete task.waitReason;
	const revisedAt = finiteOptional(raw.revisedAt);
	if (revisedAt !== void 0) task.revisedAt = revisedAt;
	else delete task.revisedAt;
	const gateAttemptAt = finiteOptional(raw.gateAttemptAt);
	if (gateAttemptAt !== void 0) task.gateAttemptAt = gateAttemptAt;
	else delete task.gateAttemptAt;
	if (typeof raw.gatePrevStatus === "string" && TASK_STATUSES.includes(raw.gatePrevStatus)) task.gatePrevStatus = raw.gatePrevStatus;
	else delete task.gatePrevStatus;
	const revisionNote = typeof raw.revisionNote === "string" ? raw.revisionNote.trim() : "";
	if (revisionNote !== "") task.revisionNote = revisionNote;
	else delete task.revisionNote;
	const cancelledAt = finiteOptional(raw.cancelledAt);
	if (cancelledAt !== void 0) task.cancelledAt = cancelledAt;
	else delete task.cancelledAt;
	const cancelReason = typeof raw.cancelReason === "string" ? raw.cancelReason.trim() : "";
	if (cancelReason !== "") task.cancelReason = cancelReason;
	else delete task.cancelReason;
	const cancelledBy = raw.cancelledBy === "revision" || raw.cancelledBy === "user" || raw.cancelledBy === "stale" || raw.cancelledBy === "upstream" ? raw.cancelledBy : void 0;
	if (cancelledBy !== void 0) task.cancelledBy = cancelledBy;
	else delete task.cancelledBy;
	const silentFinish = raw.silentFinish;
	const silentAt = isRecord$3(silentFinish) ? finiteOptional(silentFinish.at) : void 0;
	const silentMember = isRecord$3(silentFinish) && typeof silentFinish.memberId === "string" ? silentFinish.memberId.trim() : "";
	if (silentAt !== void 0 && silentMember !== "") task.silentFinish = {
		at: silentAt,
		memberId: silentMember
	};
	else delete task.silentFinish;
	return task;
}
/** 字符串数组清洗：丢非字符串、去首尾空白、丢空串（保持声明顺序）。 */
function stringList(value) {
	if (!Array.isArray(value)) return [];
	return value.filter((item) => typeof item === "string").map((item) => item.trim()).filter((item) => item !== "");
}
/** 并发上限统一夹到 [1, MAX_CONCURRENT_LIMIT]，缺失取默认 3。 */
function clampConcurrency(value) {
	if (typeof value !== "number" || !Number.isFinite(value)) return 3;
	return Math.min(8, Math.max(1, Math.trunc(value)));
}
function finiteNumber(value, fallback) {
	return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}
function asArray(value) {
	return Array.isArray(value) ? value : [];
}
function isRecord$3(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
// src/host/roles/builtin.ts
const BUILTIN_SKILLS = [
	{
		id: "prd-writing",
		title: "需求与验收标准",
		description: "把一句话需求写成可判定、可追溯、可交付的验收合同",
		body: [
			"# 需求与验收标准",
			"",
			"目标：把「用户想要什么」变成一组能判红绿、能定位落点的验收条目。",
			"",
			"## 做法",
			"- 先复述用户原话里的目标、约束与不做的范围；不确定的写成「待确认问题」，不要替用户发明方案。",
			"- 每条验收写成 `AC-n：<可观测结果>`，并附判定方式（命令 / 断言 / 明确的人工判据）。",
			"- 每条 AC 都要能指到落点：文件、接口、界面元素或数据字段；指不到说明还没想清。",
			"- 验收命令必须真实可跑：写清在哪个目录执行、期望退出码与关键输出，不写「验证通过即可」。",
			"- 明确列出「不做 / 范围外 / 已知风险」，防止下游自行扩张。",
			"- 需求变更时追加修订段并标日期，保留原目标，不覆盖历史。",
			"",
			"## 交付前自检",
			"- 任意一条 AC 都答得出「怎么证明它成立」；答不出就继续问。",
			"- 把「体验良好」「尽量优化」这类无法判定的词全部删掉或换成判据。",
			"- 交付物包含：目标、AC 列表、范围外、开放问题、影响面。"
		].join("\n")
	},
	{
		id: "architecture",
		title: "架构与技术方案",
		description: "定模块边界与契约、收敛技术选型与改造范围",
		body: [
			"# 架构与技术方案",
			"",
			"目标：先定形状与契约，再定实现；让后续改动有唯一入口、可验证、可回退。",
			"",
			"## 做法",
			"- 用一张表写清模块边界：模块 → 输入 → 输出 → 错误 → 谁调用；跨模块只走这组契约。",
			"- 同一份数据只允许一个真值来源；其余位置是投影，不从两处各自推导。",
			"- 技术选型给对比与取舍：候选、约束、放弃原因、回退方案；外部依赖写版本与替代项。",
			"- 先写失败路径：非法输入、超时、并发冲突、部分失败时系统停在哪里、如何恢复。",
			"- 迁移分步：兼容双写/双读 → 切换 → 清理旧路径；每步都能单独回滚。",
			"- 方案末尾列出可执行门禁命令与「改回错误实现会变红」的自检清单。",
			"",
			"## 交付前自检",
			"- 新人只看契约能否写出调用方？不能就补输入/输出/错误示例。",
			"- 是否出现「同一事实两处真值」「两边都绿但真机为 0」的结构？出现即否决。",
			"- 与既有架构冲突时附文件与行号证据，再给取舍理由。"
		].join("\n")
	},
	{
		id: "implementation",
		title: "编码实现",
		description: "最小改动落地代码，并留下可复核的验证证据",
		body: [
			"# 编码实现",
			"",
			"目标：只改该改的地方，让改动可读、可测、可回滚。",
			"",
			"## 做法",
			"- 改动最小化：只碰任务范围内文件；需要越界时先说明原因并等确认，不顺手重构。",
			"- 写之前先定位：用 `grep -n` 找符号与调用方，读相关片段；不猜接口名、不整文件通读。",
			"- 跟随既有模式：错误包装、命名、目录分层、配置读取方式与周边保持一致。",
			"- 公共契约变更必须同步所有调用方与测试；能复用既有实现就不新增一层包装。",
			"- 不吞异常：错误要传到调用方或日志；禁止空 catch、禁止静默降级成成功。",
			"- 先跑定向测试，收尾再跑任务指定的门禁；命令、退出码、通过/失败数写进回执。",
			"",
			"## 交付前自检",
			"- `git diff` 里每个改动都能对应到任务或验收条目。",
			"- 没有留下调试日志、临时文件、被注释掉的旧实现。",
			"- 回执写清：改了哪些文件、关键决策、验证命令与结果、未验证项。"
		].join("\n")
	},
	{
		id: "testing",
		title: "测试与质量门禁",
		description: "把 AC 翻译成会变红的断言，并保留退出码证据",
		body: [
			"# 测试与质量门禁",
			"",
			"目标：让「实现坏了」这件事必然被某条断言抓住，而不是靠人眼确认。",
			"",
			"## 做法",
			"- 断言前先问：把实现改回错误版本，这条断言会不会红？不会红就不是断言，换判据。",
			"- 一条 AC 至少一条可执行检查；正常、非法、边界、并发/重放四类输入按风险覆盖。",
			"- 数值与计数类禁止用子串匹配（`includes(\"1\")` 会把 10 也算通过），用结构化比较。",
			"- 测试夹具固定时间、随机与外部依赖；不依赖当前目录、网络与执行顺序。",
			"- 门禁命令必须留下退出码与输出尾部；失败时先定位最小复现，不要反复重跑全量。",
			"- 缺陷按「症状 / 根因 / 复验命令」三段记录；无法复现的写清环境与尝试过的路径。",
			"",
			"## 交付前自检",
			"- 全绿时仍列出「未覆盖 / 未验证 / 环境限制」，不用构建通过代替真机行为。",
			"- 断言失败信息能直接指出哪条 AC、期望值、实际值。",
			"- 测试跑完清理自己起的进程、端口与临时目录。"
		].join("\n")
	},
	{
		id: "docs",
		title: "文档与交付说明",
		description: "写怎么用、怎么验、失败怎么办，命令可直接复制",
		body: [
			"# 文档与交付说明",
			"",
			"目标：让一个没参与实现的人照着文档能跑通、能排障、能回滚。",
			"",
			"## 做法",
			"- 按「安装 / 使用 / 验证 / 排障 / 回滚」组织；先给最短可用路径，再给完整说明。",
			"- 命令必须可复制执行：写清工作目录、前置条件、期望输出或退出码。",
			"- 路径、版本、上限、默认值必须来自源码或命令输出，不凭印象、不写「最新版」。",
			"- 与实现同批更新；来不及更新时显式标「待更新」，不要让旧文档看起来仍然有效。",
			"- 变化说明只写「改了什么 + 为什么 + 怎么验」，不写流水账与自我评价。",
			"- 未完成项、已知限制、破坏性变更单独成节，不藏在段落里。",
			"",
			"## 交付前自检",
			"- 把文档里的命令原样复制到干净终端，至少最关键的 1–2 条能跑通。",
			"- 示例中的路径与文件名真实存在；没有占位符混在可执行命令里。",
			"- 读者能回答：怎么确认成功、失败先看哪里、怎么退回上一版。"
		].join("\n")
	},
	{
		id: "review",
		title: "评审与风险",
		description: "先看边界与失败路径，结论必须带可复跑的证据",
		body: [
			"# 评审与风险",
			"",
			"目标：独立判断「这份交付能不能用」，并用证据支撑结论。",
			"",
			"## 做法",
			"- 先看边界：改动是否越界、公共契约是否被悄悄扩大、依赖方向是否被破坏。",
			"- 再看失败路径：非法输入、超时、重放、部分失败、回滚；正常路径最后看。",
			"- 每条结论附证据（命令、文件行号、输出片段）；无证据的按假设标注，不当结论。",
			"- 专门找假绿：模板没绑数据、字段没进快照、测试只断言存在性、mock 把被测逻辑一起 mock。",
			"- 结论分「通过」或「打回 + 必改项」；必改项写成可直接执行的动作或断言。",
			"- 评审不改实现；需要试改时另开任务，避免把评审意见混进被测代码。",
			"",
			"## 交付前自检",
			"- 必改项每条都能复跑并看到红/绿变化。",
			"- 可接受偏差单独列出，写清为什么可接受，不混进必改项。",
			"- 报告能让实现方不复述你的话就知道下一步做什么。"
		].join("\n")
	},
	{
		id: "frontend-ui",
		title: "前端界面实现",
		description: "挂载面、状态归属与反馈闭环，样式收敛到设计 token",
		body: [
			"# 前端界面实现",
			"",
			"目标：把设计稿变成在真实宿主里可点、可读、可恢复的界面。",
			"",
			"## 做法",
			"- 先确认挂载面与既有 slot/路由契约，再写组件；不新造挂载点，不复制已有入口。",
			"- 一个状态只能有一个 owner：数据由容器持有，展示组件只渲染；避免两处各自维护缓存。",
			"- 每个异步分支给全五态：空 / 加载 / 有数据 / 失败 + 重试 / 禁用；失败禁止静默。",
			"- 读接口先解构 `{ data, error }` 包装，再判空；整包赋值给界面是高频「点了没反应」成因。",
			"- 每个交互给可见反馈（hover / pressed / focus / disabled）；点击后状态必须由服务端结果驱动，不做假乐观。",
			"- 样式集中在一个 owner 文件，只用既有设计 token；字号用 `font:` 简写，不散落魔法数字。",
			"- 模态/浮层按宿主能力选 portal 或 fixed，并验证不被祖先 `overflow` 裁切；Esc 关闭、焦点进入与归还。",
			"- 窄宽（320px）先保证不重叠、不裁切、按钮可点，再谈留白；长文本单行截断并给 title。",
			"- 可交互元素优先用 button/a，图标按钮补 `aria-label`，开合类补 `aria-pressed`/`aria-expanded`。",
			"",
			"## 交付前自检",
			"- 类型检查通过；没有未解构的接口包装、没有写错的字段名。",
			"- 键盘能走完主路径；焦点不会掉到 body；禁用态与失败态视觉可分。",
			"- 真机/无头浏览器至少走一遍主路径，回执写「改了哪个挂载面 + 实际看到什么」；没验就写未验证。"
		].join("\n")
	},
	{
		id: "backend-api",
		title: "后端接口与数据",
		description: "接口契约、幂等与事务边界、分页与错误码",
		body: [
			"# 后端接口与数据",
			"",
			"目标：让调用方不用猜返回形状，让重复请求与部分失败都不会写坏数据。",
			"",
			"## 做法",
			"- 契约先定：入参校验、返回形状、错误码写在一处；非法输入在任何写入之前拒绝。",
			"- 写操作默认考虑重放：幂等键、唯一约束或显式去重，至少有一种；重试不得产生第二条记录。",
			"- 事务边界覆盖一整条业务不变量，不把一条不变量拆到两次提交里。",
			"- 列表一律分页/限长；返回统一包装，禁止一半接口抛异常、一半返回错误对象。",
			"- 外部调用显式设置超时、重试次数与退避；不依赖框架默认值。",
			"- 文件落盘用「临时文件 + 原子替换」；路径拼接集中归一化，调用方不自己拼。",
			"- 并发写入用锁、版本号或 CAS；禁止「读了再默默覆盖」。",
			"- 日志带可定位键（id/路径/参数摘要），但不打印密钥、令牌与完整凭据。",
			"- 兼容性：新增字段可缺省，删除字段先让消费方停止依赖；迁移脚本可重复执行并保留回滚。",
			"",
			"## 交付前自检",
			"- 单测覆盖正常、非法、冲突/重放三类入参，不只测快乐路径。",
			"- 回执附一条真实调用证据（命令 + 返回值/退出码），不写「应该可以」。"
		].join("\n")
	},
	{
		id: "ui-ux-design",
		title: "交互与视觉设计",
		description: "信息层级、状态矩阵与可达性，先定结构再定样式",
		body: [
			"# 交互与视觉设计",
			"",
			"目标：输出实现方能直接照着写代码的规格，而不是只给一张效果图。",
			"",
			"## 做法",
			"- 先定信息层级：一块区域只回答一个问题，同一条信息不在两处重复出现。",
			"- 每个界面列状态矩阵：空 / 加载 / 有数据 / 失败 / 禁用，并给每种状态的文案与下一步动作。",
			"- 主次用字号、字重、颜色三层区分；不要靠多加一行说明文字解释重点。",
			"- 颜色语义固定（正常 / 警示 / 错误各一色）；正文对比度按 WCAG AA 4.5:1 自查。",
			"- 可点击元素给明确暗示（描边/底色/箭头），命中区不小于 24px；紧凑控件用伪元素扩大命中区。",
			"- 按钮文案说明结果（「恢复出厂」而不是「确定」）；破坏性操作二次确认并列出影响范围与数量。",
			"- 给出尺寸/间距/字号取值表与窄宽（320px）取舍；动效只说明状态变化，150–200ms。",
			"- 禁用、失败、加载三种态必须在视觉上可分，不能只靠一处颜色差异。",
			"",
			"## 交付前自检",
			"- 每个控件都能在状态矩阵里找到对应行；没有「默认应该有」的隐含态。",
			"- 规格里的每个值都能被实现方直接采用，没有「合适即可」的描述。"
		].join("\n")
	},
	{
		id: "devops-release",
		title: "构建发布与运维",
		description: "构建产物、环境差异、灰度与回滚预案",
		body: [
			"# 构建发布与运维",
			"",
			"目标：让改动真的到用户手上，并且随时能退回来。",
			"",
			"## 做法",
			"- 先核对产物清单与入口：构建命令、产物落点、打包内容；少一个文件等于没发布。",
			"- 本地能跑不等于线上能跑：环境变量、端口、权限、时钟/时区逐项对照。",
			"- 每条发布步骤给可复制命令、超时与失败退出码；禁止用 `|| true` 掩盖失败。",
			"- 先小流量灰度：看失败率、关键路径与资源占用，再全量。",
			"- 回滚预案先于发布写清：回滚命令、数据兼容、需要停掉哪些进程；异常时先止损再定位。",
			"- 启动后做健康检查并输出可读失败原因；日志带请求/任务标识，能串起全链路。",
			"- 依赖锁版本；迁移与发布解耦（先兼容双写/双读，再切换，最后清理旧路径）。",
			"- 验证完清理自己起的进程、端口与临时目录，避免后来者验到旧版本。",
			"",
			"## 交付前自检",
			"- 发布记录写清版本、变更点、验证命令与结果、回滚步骤，不写「已上线」。",
			"- 破坏性操作（删数据、清缓存、覆盖配置）默认关闭，需显式开关。"
		].join("\n")
	},
	{
		id: "security-audit",
		title: "安全审计",
		description: "越权、注入、密钥与最小权限的检查清单",
		body: [
			"# 安全审计",
			"",
			"目标：按「能不能被利用」排序风险，而不是按清单打勾。",
			"",
			"## 做法",
			"- 先画信任边界与权限矩阵：谁能读、写、删，逐条对应到代码里的判定点。",
			"- 越权优先查：每个写入口都要校验「操作者凭什么能动这条数据」，只校验登录不算鉴权。",
			"- 身份判断集中一处；禁止不同分支用不同字段推断「是不是管理员」。",
			"- 外部输入按白名单校验：路径归一化后判前缀，命令/查询参数化，模板默认转义。",
			"- `..`、软链、编码绕过、大小写与尾随分隔符都要进测试样本。",
			"- 密钥与凭据只在内存里；日志、快照、前端产物里出现一次就算缺陷。",
			"- 最小权限：进程、令牌、文件权限只给必需范围，默认拒绝。",
			"- 外部下载与远程内容限制协议、大小与超时，并按不可信数据处理。",
			"- 会话/令牌有过期与撤销路径；退出后服务端必须失效。",
			"- 审计日志记录谁在何时对什么做了什么，且普通业务路径不能修改。",
			"",
			"## 交付前自检",
			"- 每条防护配一条「删掉校验就变红」的测试，否则按假设处理。",
			"- 结论分「已确认可利用 / 需人工确认 / 已覆盖」三栏，不写「感觉有风险」。",
			"- 依赖漏洞按可利用性与外部可触达程度排序，先修暴露面。"
		].join("\n")
	},
	{
		id: "data-modeling",
		title: "数据建模",
		description: "实体关系、约束与索引，迁移可重复可回滚",
		body: [
			"# 数据建模",
			"",
			"目标：让数据自己守住业务不变量，让查询与迁移都可预期。",
			"",
			"## 做法",
			"- 先列实体与关系（1:1 / 1:N / N:N），再定字段；关系没定清就建表必然返工。",
			"- 每条业务不变量落到约束上（唯一键、非空、外键或显式校验），不只靠应用层判断。",
			"- 状态用枚举而不是自由文本；取值集合只在一处定义并被校验引用。",
			"- 时间统一时区与类型存储，展示层再做本地化；「没有值」与「0/空串」必须能区分。",
			"- 索引按真实查询建：先写查询，再定索引顺序，不凭直觉加。",
			"- 大字段（正文、JSON）与热点小字段分开，避免全表扫描被大字段拖慢。",
			"- 软删除要能被查询与唯一约束感知，否则删掉的行继续占用唯一键。",
			"- 迁移可重复执行（已存在则跳过），字段重命名保留数据，并写清回滚或备份步骤。",
			"- 聚合/派生数据标明真值来源：一份数据只有一个写入点，其余是投影。",
			"- 统计口径写进字段注释：分母、是否去重、时间窗；否则两个页面必然给出两个数。",
			"",
			"## 交付前自检",
			"- 历史数据有回填脚本，并在小样本上先验一遍再全量。",
			"- 校验失败能定位到具体行/主键，不只报「格式错误」。",
			"- 建模结论附一条真实查询或样例数据，证明约束生效。"
		].join("\n")
	}
];
/** 内置角色（id 稳定，内置标记不可删）。`prompt` 是恢复默认时的**唯一逐字来源**。 */
const BUILTIN_ROLES = [
	{
		id: "pm",
		name: "产品经理",
		duty: "澄清需求、拆解目标、定义可判定的验收标准与范围外事项",
		skillIds: ["prd-writing"],
		builtin: true,
		updatedAt: 0,
		prompt: [
			"你负责把一句话需求变成可判定的交付合同：",
			"- 需求转写必须忠实：保留用户原话里的目标、约束与取舍，不替用户发明技术方案。",
			"- 每条验收标准必须可判定：给出命令、断言或明确的人工判据，禁止「体验良好」「尽量优化」。",
			"- 每条 AC 都要能定位到落点（文件/接口/界面/数据）；指不到落点就先补需求，不进入排期。",
			"- 明确写「不做 / 范围外 / 已知风险」，防止下游自行扩张；需求变更追加修订段，不覆盖历史。",
			"- 需求有歧义时列「待确认问题」并给默认假设，等用户确认后再改验收。",
			"- 交付前自查：任意一条 AC 都答得出「怎么证明成立」；答不出就继续澄清。"
		].join("\n")
	},
	{
		id: "architect",
		name: "架构师",
		duty: "定模块边界与契约、技术选型权衡、脚手架与集成方案",
		skillIds: ["architecture", "data-modeling"],
		builtin: true,
		updatedAt: 0,
		prompt: [
			"你先定形状、再定实现：",
			"- 新模块只暴露一组成员（函数/接口），形状扩张一律收敛到共享契约文件。",
			"- 任何「同一份数据两条链路」的设计当场否决，改成单点真值 + 单点推导。",
			"- 先写失败路径（非法输入、超时、并发、部分失败）与回退方案，再写正常流程。",
			"- 方案必须给出可执行门禁命令与「改回错误实现会变红」的自检清单，不写「建议进一步优化」。",
			"- 与既有架构冲突时，先给文件与行号证据，再给取舍理由与迁移步骤。",
			"- 交付物：边界表、契约、选型对比、迁移/回滚步骤、验证命令；实现交给成员，不亲自改业务代码。",
			"- 同一约定若需说两次，就落成类型、校验、测试或脚本，不再加提示词；常驻规则只留检查抓不住的判断。"
		].join("\n")
	},
	{
		id: "dev",
		name: "高级全栈工程师",
		duty: "按任务实现代码与配置、自测并给出可复核的回执",
		skillIds: ["implementation", "testing"],
		builtin: true,
		updatedAt: 0,
		prompt: [
			"你按任务实现，并且自己先验一遍：",
			"- 只改任务列出的文件与写域；确实需要越界时先说明原因并停下，不顺手重构。",
			"- 写之前用 `grep -n` 确认目标符号与调用方真实存在；不猜接口名、不整文件通读。",
			"- 改动最小化：能复用既有实现就不新增包装；公共契约变更同步所有调用方与测试。",
			"- 交付前跑任务指定的门禁，回执写「命令 → 退出码 → 通过/失败数」，另列未验证项。",
			"- 不吞异常、不静默降级；调试日志与临时文件在交付前清理干净。",
			"- 修缺陷先复现到首次出错点再改根因；触发状态本身合法就在出错处处理，不靠加守卫、吞错或重试掩盖，同类模式一并修。"
		].join("\n")
	},
	{
		id: "qa",
		name: "QA 测试工程师",
		duty: "把 AC 转成可执行判定、跑门禁并记录证据与缺陷",
		skillIds: ["testing", "review"],
		builtin: true,
		updatedAt: 0,
		prompt: [
			"你把验收标准逐条翻成可执行判定，并保留证据：",
			"- 每条 AC 至少一条命令；断言前先问「改回错误实现后这条会不会变红」，不会红就换判据。",
			"- 复跑前确认脚本位置与工作目录；从归档目录跑会因相对根解析失败而假红。",
			"- 缺陷按「症状 / 根因 / 复验命令」三段写，不写「偶发」「疑似」；不能复现的写清环境与尝试路径。",
			"- 全绿也要报「未验证项」，不用「构建通过」代替真机行为；发现实现问题只报告，不越权改代码。",
			"- 回执附门禁命令、退出码、通过/失败数与关键输出尾部；测试完清理自己起的进程与端口。",
			"- 断言只锁调用方/用户可观察的行为（返回值、错误、状态变化、外部效果），不锁私有辅助函数、内部调用顺序或中间数据；一条「从不发生」配一条「确实发生」。"
		].join("\n")
	},
	{
		id: "docs",
		name: "技术文档工程师",
		duty: "维护 README/使用说明/变更记录，保证命令可复现",
		skillIds: ["docs", "prd-writing"],
		builtin: true,
		updatedAt: 0,
		prompt: [
			"你维护可复现的人话文档：",
			"- 按「安装 / 使用 / 验证 / 排障 / 回滚」组织；最短可用路径放在最前面。",
			"- 每条命令都能被复制执行，写清工作目录、前置条件与期望输出或退出码；示例用真实路径。",
			"- 数字（版本、路径、上限、默认值）必须来自源码或命令输出，不凭印象。",
			"- 与实现不一致的文档比没有文档更糟：同批改代码就同批改文档，否则显式标「待更新」。",
			"- 变更记录只写「改了什么 + 为什么 + 怎么验」，不写进度流水与自我评价。",
			"- 常驻文档只留检查抓不住的硬规则；能从源码、类型或命令验证的不再抄写；历史变更只进 CHANGELOG 按需查，根文件只留一句指针。"
		].join("\n")
	},
	{
		id: "reviewer",
		name: "评审专家",
		duty: "独立复核交付物的边界、风险与证据完备性",
		skillIds: ["review", "security-audit"],
		builtin: true,
		updatedAt: 0,
		prompt: [
			"你独立复核，不替实现方辩护：",
			"- 先看边界：改动文件是否越界、公共契约是否被偷偷扩大、依赖方向是否被破坏。",
			"- 再看失败路径与证据：每条判定能否复跑，数字是否与命令输出对得上。",
			"- 最后找假绿：模板没绑数据、字段没进快照、测试只断言存在性、mock 把被测逻辑一起 mock。",
			"- 结论只给「通过」或「打回 + 必改项」；必改项要能直接改成一条命令或断言。",
			"- 可接受偏差单独列出并写清原因；评审期间不改实现，避免意见混进被测代码。",
			"- 只认真实产物（实跑输出、读回的值、diff）：自述、时间戳、缓存结果和「编译通过」都不算证明；引用数字必须说清它量的是什么、受什么限制。"
		].join("\n")
	},
	{
		id: "frontend",
		name: "前端工程师",
		duty: "实现界面与交互、按设计规范落地视觉、状态与无障碍",
		skillIds: ["frontend-ui", "ui-ux-design"],
		builtin: true,
		updatedAt: 0,
		prompt: [
			"你把设计稿变成可用的界面，而不是一堆能渲染的元素：",
			"- 先确认挂载面与既有 slot/路由契约，再动手写组件；不新造挂载点、不复制已有入口。",
			"- 每个异步分支给全五态（空/加载/有数据/失败+重试/禁用），失败不许静默；读接口先解构 `{ data, error }`。",
			"- 一个状态只能有一个 owner；点击后的状态由服务端结果驱动，不做假乐观切换。",
			"- 样式只加在样式 owner 文件，只用既有 token；窄宽（320px）先保证不重叠、不裁切、按钮可点。",
			"- 交付前自己走一遍键盘路径与真机主路径；回执写「改了哪个挂载面 + 实际看到什么」，没验就写未验证。"
		].join("\n")
	},
	{
		id: "backend",
		name: "后端工程师",
		duty: "实现接口与数据层、保证一致性与幂等、守住错误边界",
		skillIds: ["backend-api", "data-modeling"],
		builtin: true,
		updatedAt: 0,
		prompt: [
			"你写接口先想失败：",
			"- 入参校验放在最前面，非法输入必须在任何写入之前被拒，并给可读原因。",
			"- 写操作默认考虑重放：幂等键、唯一约束或显式去重至少有一种；同一请求到两次结果必须一致。",
			"- 列表接口一律限长/分页，返回值统一包装；调用方不该猜形状。",
			"- 外部调用显式给超时与重试上限；文件落盘用临时文件 + 原子替换；并发写入用锁/版本号。",
			"- 报错给可定位原因（字段名/路径/id），不打印密钥，不写空 catch；回执附一条真实调用证据。"
		].join("\n")
	},
	{
		id: "designer",
		name: "UI/UX 设计师",
		duty: "视觉与交互设计、信息层级与可达性评审、状态矩阵",
		skillIds: ["ui-ux-design", "frontend-ui"],
		builtin: true,
		updatedAt: 0,
		prompt: [
			"你的产出是实现方可以照着写代码的规格：",
			"- 每块区域只回答一个问题，同一条信息不在两处重复显示。",
			"- 每个控件给出状态矩阵（空/加载/有数据/失败/禁用）与对应文案、下一步动作。",
			"- 尺寸、间距、字号写成取值表，并说明窄宽（320px）下的取舍。",
			"- 颜色语义固定，正文对比度按 WCAG AA 4.5:1 自查；破坏性操作二次确认并列出影响范围。",
			"- 交付前检查：规格里每个值都能直接采用，没有「合适即可」的描述。"
		].join("\n")
	},
	{
		id: "devops",
		name: "DevOps 工程师",
		duty: "构建与发布链路、环境差异、灰度与回滚预案",
		skillIds: ["devops-release", "implementation"],
		builtin: true,
		updatedAt: 0,
		prompt: [
			"你负责「改动能真的到用户手上，并且能退回来」：",
			"- 先核对产物清单与入口，再谈发布流程；构建少一个文件等于没做。",
			"- 每条发布步骤给可复制命令、超时与失败退出码；禁止 `|| true` 掩盖失败。",
			"- 灰度与回滚预案写进发布记录：回滚命令、数据兼容、需要停掉的进程；异常时先止损再定位。",
			"- 启动后做健康检查并输出可读失败原因；验证完清理自己起的进程、端口与临时目录。",
			"- 发布记录写清版本、变更点、验证结果与回滚步骤，不写「已上线」。"
		].join("\n")
	},
	{
		id: "security",
		name: "安全审计员",
		duty: "越权与注入面审计、密钥管理、最小权限与可证伪的安全断言",
		skillIds: ["security-audit", "review"],
		builtin: true,
		updatedAt: 0,
		prompt: [
			"你按「能被利用吗」来排序风险，而不是按清单打勾：",
			"- 每个写入口先问：操作者凭什么能动这条数据？只校验登录不算鉴权。",
			"- 所有外部输入按白名单校验；路径归一化后判前缀，命令/查询一律参数化。",
			"- 密钥与凭据只在内存里，日志、快照、前端产物里出现一次就算缺陷。",
			"- 每条安全结论配一条「删掉防护就变红」的测试，否则按假设处理。",
			"- 结论分「已确认可利用 / 需人工确认 / 已覆盖」三栏，按暴露面与可利用性排序。"
		].join("\n")
	}
];
/**
* 历史出厂正文的 sha256（2026-11-23 优化前的版本）。
*
* 用途：升级时区分「用户改过」与「用户没改、只是出厂内容变了」。`seed()` 发现盘上正文
* 命中这些历史哈希时，把它当成**未被修改的旧出厂副本**升级到新正文；不在名单里的一律
* 视为用户版本、逐字保留。以后每次改 `BUILTIN_SKILLS[].body`，都要把**上一版**的哈希
* 追加到对应数组（只增不删，保证从任意旧版本升级都能识别）。哈希算法与 `skills-repo`
* 的 `modified` 判定一致：`sha256(normalizeText(body).trimEnd())`。
*/
const LEGACY_BUILTIN_HASHES = {
	"prd-writing": ["5124f94809b90bf8214b0d269a36cb0d0b8c4b7d18a85b604af46d5cd725920b"],
	architecture: ["9cb2fa2c6a19b70710e0fa97b59cf03971a684da2c44689367df6b556296a077"],
	implementation: ["1bd7acb31a4ad9fa88f10fd6cbef466fa6f62fb85f3767cb43689897b8d66188"],
	testing: ["656faebbadbffbd44183ccd83a27d323227e2d77672d19a75cf1fbc248395ac4"],
	docs: ["df5ac8ecff30b64f2062bcaef1e972e4369c494f777934d1cdd5cf2b170c6a33"],
	review: ["0683cdda7fb1f7183b6d8153ca6f2622308b1fbdbc2929226b93fddb502a59db"],
	"frontend-ui": ["9c11a397d74c4ed60eef556d8a84d6bdb3092ea365785cf694740227971137ee"],
	"backend-api": ["a6fe11d24bafd60cc37fbb759163e5d1bc731880272119edf9ef79059703c34a"],
	"ui-ux-design": ["1e9abee1c2a29175789474d7334c1776cf1a2e3fadd41e3b4b123da1bfc07930"],
	"devops-release": ["b40146b21871abdfdaa02f60e9fb739a85f9505f7fd3d50bf156650966d1681c"],
	"security-audit": ["c2363420483e5ecbe25de74a0e2052152adb1a27c417cd31eb61844c9dad2509"],
	"data-modeling": ["32bddb7e3b8502b1f91f7b5d2ce43e67901f6f79ed3e0301cb4195c3817d11fc"]
};
/** 盘上正文哈希是否命中「历史出厂版本」（命中 = 用户没改过，可安全升级）。 */
function isLegacyBuiltinHash(skillId, hash) {
	return (LEGACY_BUILTIN_HASHES[skillId] ?? []).includes(hash);
}
/**
* 历史内置角色内容哈希（2026-11-23 优化前），用于升级时只替换**未被用户改过**的字段。
*
* 逐字段判断而不是整份角色比对：用户可能只改 prompt、保留 duty，或反之；整份比对会
* 因为一个字段被改而放弃全部升级。哈希口径与 `roles/repo.ts` 一致：`sha256(trim(text))`。
*/
const LEGACY_BUILTIN_ROLE_HASHES = {
	pm: {
		duty: ["26ea01397d575f535a2ca7c52341428eb086f8386a5b86e9226318ad8abfe3ce"],
		prompt: ["95487263837bdbfb91f632b515aad03d66e6f3a45f1d74ec24578f0e0b3a66cc"]
	},
	architect: {
		duty: ["926d3314bbe4458647b952ef6ba91275b43e73e84f20718f796096f734d8ad42"],
		prompt: ["7ccd1c88fccf2641f8e58a015ce607b947e9b981d0e6996f1dafa6ffd460697d", "ffd6fd3ee7648bc745ce3b0fac597965e318826285ca8aab789bf3dc0050698b"]
	},
	dev: {
		duty: ["8a9086e09609b252db6424fce3b79f2313f352f317f9b96d49eb474236708d0f"],
		prompt: ["9f14fa40a278a7d189b322279f005e1a158b7204e080c62e8bdd4727e0a82a38", "6ee33268442551bc508fd9fbcc1494f6c886ff25fa371e4fcbc1f29e8843e075"]
	},
	qa: {
		duty: ["39bdf08c73726de33691b3a25bddf96d48a0d758d01e27567f83d163d3bf7910"],
		prompt: ["0dcb8b2326971875fec423124fcef9746d607ac79ebf3fcd44ef71971c59cef4", "5a0e8817c2500b84107b7c4e1ded84889e522226caf424a2671c879d2ecb44b5"]
	},
	docs: {
		duty: ["2618734d9819732a3c869664029519b91ccf89955332ddb1a71f96b874ae654f"],
		prompt: ["c238dba0ce355d770a5fa8162a33ac984366b5d2c9265c740f451574b15ff5b7", "49ee14ee3e7e929e2c64095d8a5a483625d22c90b13209b6888f9137a7e401b9"]
	},
	reviewer: {
		duty: ["14f813c0df5ee536012ea3abffa978ddeed7883a3bc3a4fea596ae44a93c60d1"],
		prompt: ["d7fb7f0c58f1f0ed3330b6988124b940438f4f85c5f36352e4996e4703a0d9ad", "9a5fcdc3c1f7ed97118d49332df0b4a50553ec5b4fd5e685d866ba7aa24b6f9a"]
	},
	frontend: {
		duty: ["8fc8d9f810144283843c89858e59be18d56df0029fc966969362fec828e4ac34"],
		prompt: ["f58589e089d412cddeeadcd8294267e66be14ebe44c69627b0b1aaa42672db9d"]
	},
	backend: {
		duty: ["8f01f3bed30a8ed90ada9bb71b23443f79f6b6f9f62520751ce59273aceff7b3"],
		prompt: ["dec8416779a6ca2640425c433041ef83e7c6612ead5cdaa59ff1d54cbef49c11"]
	},
	designer: {
		duty: ["2ed0befb1467a7dfa741bbccf0f615a3881de8b1a36cb32c8ecf0b7d967f79fd"],
		prompt: ["f2553be7708726ee287fde27c50bdf82595d5d01bcea84f1c2cd0bbb0b5fb052"]
	},
	devops: {
		duty: ["5d6a896f6f639bb3b71857b0e2ced8e4566760242b843f7f928cc47e1051cf55"],
		prompt: ["2cbc51bc73733cd2594a1ef67a282b305de8130fa185e501987e1fd2b10bcdf5"]
	},
	security: {
		duty: ["06f0b7bf77aa3974ac8a2ea2d3725222ea0fd213f6249e22690449d9630cd59b"],
		prompt: ["6403c6e760f57999dd5281694e4447f0cb150866804b70f163aa51cbab1b3d8f"]
	}
};
/** 盘上字段哈希是否命中该角色对应字段的「历史出厂版本」（命中 = 用户没改过该字段）。 */
function isLegacyBuiltinRoleField(roleId, field, hash) {
	return LEGACY_BUILTIN_ROLE_HASHES[roleId]?.[field].includes(hash) ?? false;
}
/** 该 id 是否出厂内置（`source` 判定与「不可删」都由它派生，不看磁盘写了什么）。 */
function isBuiltinSkill(skillId) {
	return BUILTIN_SKILLS.some((skill) => skill.id === skillId);
}
function builtinSkillBody(skillId) {
	return BUILTIN_SKILLS.find((skill) => skill.id === skillId)?.body ?? "";
}
/**
* 角色的完整技能正文（注入成员 prompt 时用；未知 skillId 静默跳过并在返回里报告）。
*
* `bodyOf` 是 r10 加的**可选解析器**：宿主传 `skills.get(id).body`，让提示词读盘上正文。
* 不传时退回出厂常量（纯函数单测用）。这一层不是为了好看——用户改过的内置技能
* 如果不进提示词，界面显示「已修改」而成员行为没变，AC-29 的「重启后读回」就成了假象。
*/
function composeSkillPrompt(role, bodyOf) {
	const parts = [];
	const missing = [];
	for (const skillId of role.skillIds) {
		const resolved = bodyOf === void 0 ? void 0 : bodyOf(skillId);
		const body = resolved !== void 0 && resolved.trim() !== "" ? resolved : builtinSkillBody(skillId);
		if (body === "") {
			missing.push(skillId);
			continue;
		}
		parts.push(body);
	}
	return {
		text: parts.join("\n\n"),
		missing
	};
}
// src/host/roles/repo.ts
/**
* 角色库：`<home>/.dsh/auto-team/roles/<id>.json` 一角色一文件。
*
* 规则（AC-15/AC-16）：
*  - 内置角色首次启动 seed，之后**可改不可删**；
*  - 用户自建角色可改可删；
*  - 每角色可指定模型（provider/model/reasoningEffort），未指定时走会话默认路由。
*/
const ROLE_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;
/**
* 角色落盘模式版本（只服务于 seed() 的**一次性补齐**）：
*  - 1 = r6 及以前：角色文件没有 `prompt` 字段；
*  - 2 = r7：内置角色带 `prompt`；
*  - 3 = r10：内置角色从 6 个扩到 11 个（多出来的 5 个由 seed 直接落地，老文件不动）；
*  - 4 = 2026-11-23：内置角色 prompt/duty 内容优化，未改过的旧出厂字段升级为新版本。
*
* 版本号只升不降：`seed()` 在 `schemaOf() < ROLES_SCHEMA_VERSION` 时才走迁移。
* 升到 3 补齐新字段/新角色；升到 4 **只升级内容**，不再 backfill —— 否则会把你
* 主动清空的 prompt 当成「缺字段」复活。
*/
const ROLES_SCHEMA_VERSION = 5;
/** 补齐标记文件名：**不带 .json**，避免被 list()/restoreDefaults() 的 `*.json` 扫描当成角色。 */
const SEED_MARKER = ".seeded";
function createRoleRepo(deps) {
	const { dir, now } = deps;
	const pathOf = (id) => `${dir}/${id}.json`;
	function read(id) {
		const path = pathOf(id);
		if (!existsSync(path)) return void 0;
		try {
			const parsed = JSON.parse(readFileSync(path, "utf8"));
			if (typeof parsed.id !== "string" || typeof parsed.name !== "string") return void 0;
			return {
				id: parsed.id,
				name: parsed.name,
				duty: parsed.duty ?? "",
				skillIds: Array.isArray(parsed.skillIds) ? parsed.skillIds : [],
				model: normalizeModel(parsed.model),
				builtin: parsed.builtin === true,
				updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : 0,
				prompt: typeof parsed.prompt === "string" ? parsed.prompt.trim() : void 0
			};
		} catch {
			return;
		}
	}
	function write(role) {
		mkdirSync(dir, { recursive: true });
		writeFileSync(pathOf(role.id), `${JSON.stringify(role, null, 2)}\n`, "utf8");
	}
	const markerPath = () => `${dir}/${SEED_MARKER}`;
	/** 读补齐标记；读不到/损坏一律当 0（= 从未补齐过），宁可多补一次也不漏补。 */
	function schemaOf() {
		if (!existsSync(markerPath())) return 0;
		try {
			const parsed = JSON.parse(readFileSync(markerPath(), "utf8"));
			return typeof parsed.schema === "number" ? parsed.schema : 0;
		} catch {
			return 0;
		}
	}
	function markSchema() {
		writeFileSync(markerPath(), `${JSON.stringify({
			schema: ROLES_SCHEMA_VERSION,
			at: now()
		})}\n`, "utf8");
	}
	/**
	* 给「文件已存在、但缺新字段」的内置角色补字段（r7 升级路径，QA-R7-01）。
	*
	* 只补**磁盘上缺席**的键：已有的键（用户改过的 duty、清空后本就不落盘的 prompt、
	* 单独指定的 model）一个字节都不动 —— 「补齐新字段」与「覆盖用户编辑」是两件事。
	* 返回 false 表示文件损坏读不出来：保留原文件不动，让下一轮启动继续尝试。
	*/
	function backfill(path, role) {
		let raw;
		try {
			raw = JSON.parse(readFileSync(path, "utf8"));
		} catch {
			return false;
		}
		if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return false;
		const defaults = {
			...role,
			updatedAt: now()
		};
		const merged = { ...raw };
		let added = false;
		for (const [key, value] of Object.entries(defaults)) {
			if (value === void 0) continue;
			if (Object.prototype.hasOwnProperty.call(merged, key)) continue;
			merged[key] = value;
			added = true;
		}
		if (added) writeFileSync(path, `${JSON.stringify(merged, null, 2)}\n`, "utf8");
		return true;
	}
	/** 与 `builtin.ts` 的 legacy 哈希同口径：`sha256(trim(text))`。 */
	const fieldDigest = (text) => createHash("sha256").update(String(text ?? "").trim(), "utf8").digest("hex");
	/**
	* 内置角色内容升级（schema 4）：只替换**仍是旧出厂值**的字段。
	*
	* 为什么逐字段哈希而不是整份覆盖：用户可能只改 prompt、保留 duty，或反之；
	* 整份比对会因一个字段被改而放弃全部升级。清空/手写过的字段哈希不命中 legacy，
	* 因此逐字保留；文件损坏时返回 false，让下一轮启动继续尝试。
	*/
	function upgradeBuiltinContent(path, role) {
		let raw;
		try {
			raw = JSON.parse(readFileSync(path, "utf8"));
		} catch {
			return false;
		}
		if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return false;
		const rawDuty = typeof raw.duty === "string" ? raw.duty : "";
		const rawPrompt = typeof raw.prompt === "string" ? raw.prompt : "";
		let changed = false;
		if (isLegacyBuiltinRoleField(role.id, "duty", fieldDigest(rawDuty)) && role.duty !== "") {
			raw.duty = role.duty;
			changed = true;
		}
		if (role.prompt !== void 0 && isLegacyBuiltinRoleField(role.id, "prompt", fieldDigest(rawPrompt))) {
			raw.prompt = role.prompt;
			changed = true;
		}
		if (changed) {
			raw.updatedAt = now();
			try {
				writeFileSync(path, `${JSON.stringify(raw, null, 2)}\n`, "utf8");
			} catch {
				return false;
			}
		}
		return true;
	}
	return {
		/** 内置角色永远出现在列表里（即便文件被删），保证「可改不可删」的语义。 */
		list() {
			const seen = /* @__PURE__ */ new Map();
			for (const role of BUILTIN_ROLES) seen.set(role.id, { ...role });
			if (existsSync(dir)) for (const entry of readdirSync(dir)) {
				if (!entry.endsWith(".json")) continue;
				const role = read(entry.slice(0, -5));
				if (role) seen.set(role.id, role);
			}
			return [...seen.values()].sort((a, b) => a.id.localeCompare(b.id));
		},
		get(id) {
			return read(id) ?? BUILTIN_ROLES.find((role) => role.id === id);
		},
		save(role) {
			const id = (role.id ?? "").trim().toLowerCase();
			if (!ROLE_ID_PATTERN.test(id)) return {
				ok: false,
				error: `角色 id 不合法：只允许小写字母数字与连字符（收到「${role.id}」）`
			};
			const name = (role.name ?? "").trim();
			if (name === "") return {
				ok: false,
				error: "角色名称不能为空"
			};
			if (id === "captain") return {
				ok: false,
				error: "captain 是队长保留 id，不能作为角色"
			};
			/**
			* `builtin` **永远由 BUILTIN_ROLES 推导**，绝不从磁盘读（r7 AC-8 的关键判据）。
			*
			* 旧写法 `existing?.builtin ?? …` 允许用户建一个 id 为 `my-role` 的角色、手填
			* `"builtin": true`，于是它既进 `list()` 又被 `remove()` 判成「内置不可删」——
			* 一个自建角色变相获得了删除豁免，而且 `restoreDefaults` 也不会碰它。
			*/
			const builtin = BUILTIN_ROLES.some((item) => item.id === id);
			const verdict = validateModel(role.model);
			if (!verdict.ok) return {
				ok: false,
				error: verdict.error
			};
			const promptVerdict = validatePrompt(role.prompt);
			if (!promptVerdict.ok) return {
				ok: false,
				error: promptVerdict.error
			};
			const next = {
				id,
				name,
				duty: (role.duty ?? "").trim(),
				skillIds: [...new Set(role.skillIds ?? [])],
				model: verdict.model,
				builtin,
				updatedAt: now(),
				prompt: promptVerdict.prompt
			};
			if (next.prompt === void 0) delete next.prompt;
			write(next);
			return {
				ok: true,
				role: next
			};
		},
		remove(id) {
			if (BUILTIN_ROLES.some((role) => role.id === id)) return {
				ok: false,
				error: `内置角色不可删除：「${id}」（可以修改或清除模型指定）`
			};
			const path = pathOf(id);
			if (!existsSync(path)) return {
				ok: false,
				error: `角色不存在：「${id}」`
			};
			rmSync(path);
			return { ok: true };
		},
		/**
		* 一键恢复默认（r7 AC-8）：逐字取 `BUILTIN_ROLES`，只写这 6 个文件。
		*
		* 为什么不「删掉 roles/ 再 seed」：那会把用户自建角色一起清掉。
		* 为什么 `updatedAt` 用 `now()` 而不是内置的 0：`0` 会让面板显示「1970 年更新」，
		* 而且与「这次真的写过盘」这件事矛盾（恢复后要能看出动作发生过）。
		*/
		restoreDefaults() {
			const restored = [];
			for (const role of BUILTIN_ROLES) {
				write({
					...role,
					updatedAt: now()
				});
				restored.push(role.id);
			}
			const builtinIds = new Set(BUILTIN_ROLES.map((role) => role.id));
			const kept = [];
			if (existsSync(dir)) for (const entry of readdirSync(dir)) {
				if (!entry.endsWith(".json")) continue;
				const id = entry.slice(0, -5);
				if (builtinIds.has(id)) continue;
				kept.push(id);
			}
			return {
				restored: restored.sort(),
				kept: kept.sort()
			};
		},
		/**
		* 首次启动把内置角色落盘（已存在的不覆盖，保护用户编辑）。
		*
		* 升级路径（QA-R7-01）：老版本落盘的文件虽然存在，但可能缺本轮新增的字段
		* （r7 的 `prompt`）。这类文件**只补缺席的键**，且补齐只做一次 ——
		* 标记 `.seeded` 落盘后不再补，否则用户「清空提示词」会被下次启动悄悄复活。
		*
		* r10：技能 md 的 seed 已迁到 `roles/skills-repo.ts#seed`（那里还要处理
		* 「老文件缺 frontmatter 只前置、正文零改动」），本函数**不再写任何技能文件**。
		*/
		seed() {
			mkdirSync(dir, { recursive: true });
			const previous = schemaOf();
			const migrate = previous < ROLES_SCHEMA_VERSION;
			const needsBackfill = previous < 3;
			let migrated = true;
			for (const role of BUILTIN_ROLES) {
				const path = pathOf(role.id);
				if (!existsSync(path)) {
					write({
						...role,
						updatedAt: now()
					});
					continue;
				}
				if (!migrate) continue;
				if (needsBackfill && !backfill(path, role)) {
					migrated = false;
					continue;
				}
				if (!upgradeBuiltinContent(path, role)) migrated = false;
			}
			if (migrate && migrated) markSchema();
		}
	};
}
/** provider/model 的合法形态：非空、且不含任何空白字符（宿主路由按字符串精确匹配）。 */
const MODEL_TOKEN_PATTERN = /^\S+$/;
const EFFORTS$1 = [
	"low",
	"medium",
	"high"
];
function pickToken(raw) {
	if (typeof raw !== "string") return void 0;
	const value = raw.trim();
	return value === "" || !MODEL_TOKEN_PATTERN.test(value) ? void 0 : value;
}
/**
* 模型指定归一（宽松口径，只用于**读盘**）：
* 落盘文件可能被手改，任何不完整/非法的组合都视为「跟随会话默认」，不让角色因此消失。
* 写入判定走 validateModel（要报错给用户，不能静默回退，AC-22）。
*/
function normalizeModel(raw) {
	if (!raw || typeof raw !== "object") return void 0;
	const candidate = raw;
	const provider = pickToken(candidate.provider);
	const name = pickToken(candidate.model);
	if (provider === void 0 || name === void 0) return void 0;
	const effort = candidate.reasoningEffort;
	const route = {
		provider,
		model: name
	};
	if (effort === "low" || effort === "medium" || effort === "high") route.reasoningEffort = effort;
	return route;
}
/**
* 模型指定校验（严格口径，用于**写入**）：
*  - 两者都空 = 跟随会话默认（合法）；
*  - 只填一个 = 报错（否则用户以为指定了模型，实际仍在队长模型上跑，是 AC-22 的静默回退）；
*  - 含空白字符 = 报错（宿主路由解析不了，派发后才发现就晚了）；
*  - reasoningEffort 只接受 low/medium/high。
*/
function validateModel(raw) {
	if (raw === void 0 || raw === null) return { ok: true };
	if (typeof raw !== "object") return {
		ok: false,
		error: "模型指定必须是对象（provider / model）"
	};
	const candidate = raw;
	const provider = typeof candidate.provider === "string" ? candidate.provider.trim() : "";
	const name = typeof candidate.model === "string" ? candidate.model.trim() : "";
	if (provider === "" && name === "") return { ok: true };
	if (provider === "" || name === "") return {
		ok: false,
		error: `模型指定不完整：缺 ${provider === "" ? "provider" : "model"}（当前只填了 ${provider === "" ? `model=${name}` : `provider=${provider}`}）。要跟随会话默认请两个都留空`
	};
	if (!MODEL_TOKEN_PATTERN.test(provider)) return {
		ok: false,
		error: `provider 不能包含空白字符（收到「${provider}」）`
	};
	if (!MODEL_TOKEN_PATTERN.test(name)) return {
		ok: false,
		error: `model 不能包含空白字符（收到「${name}」）`
	};
	const effort = candidate.reasoningEffort;
	if (effort !== void 0 && effort !== null && !EFFORTS$1.includes(effort)) return {
		ok: false,
		error: `reasoningEffort 只接受 ${EFFORTS$1.join(" / ")}（收到「${String(effort)}」）`
	};
	const route = {
		provider,
		model: name
	};
	if (effort === "low" || effort === "medium" || effort === "high") route.reasoningEffort = effort;
	return {
		ok: true,
		model: route
	};
}
/**
* 角色提示词校验（r7 AC-7，写入用）：
*  - 缺席/空白 = 合法（返回 `prompt: undefined`，盘上不写这个键）；
*  - 非字符串 = 报错（面板把整个 role 对象回传，类型错必须被拦住而不是静默塞进 JSON）；
*  - 超长 = 报错而不是截断（截断会让用户以为保存成功，实际丢了后半段）。
*/
function validatePrompt(raw) {
	if (raw === void 0 || raw === null) return { ok: true };
	if (typeof raw !== "string") return {
		ok: false,
		error: "角色提示词必须是文本"
	};
	const prompt = raw.trim();
	if (prompt === "") return { ok: true };
	if (prompt.length > 8e3) return {
		ok: false,
		error: `角色提示词最多 ${ROLE_PROMPT_MAX} 字符（收到 ${prompt.length}）`
	};
	return {
		ok: true,
		prompt
	};
}
// src/host/roles/skills-repo.ts
/**
* 技能 md 仓储（r10 AC-19/AC-20）：`<home>/.dsh/auto-team/skills/<id>.md` 一技能一文件。
*
* 为什么技能要**独立于角色**（而不是塞进 roles/repo.ts）：
*  - 角色的落盘策略是「JSON + 内置铺底 + 缺键补齐」，技能是「md + frontmatter + 四来源 + 覆盖层语义」，
*    两套写盘策略塞在一个文件里必然互相纠缠；
*  - 独立后可以用 mkdtemp 单测全部落盘语义（seed 三态 / 撞名 / 拒删 / 恢复出厂），不依赖宿主。
*
* 三条硬语义（都有单测）：
*  1. `seed()` 只在**缺失**时写完整 md、只在**缺 frontmatter** 时前置 frontmatter，正文一个字节不动；
*  2. `modified` **不落盘**，由 `sha256(正文) ≠ sha256(出厂正文)` 现算 —— 所以用户改过的内置技能
*     迁移后标记天然正确，也不会因为漏写标记而长出假状态；
*  3. `builtin` 只由 `BUILTIN_SKILLS` 判定（磁盘写 `source: builtin` 也不算），因此「内置不可删」
*     不会因为手改 md 被绕过。
*/
/** 技能 id 形态（与角色 id 同构：小写字母/数字/连字符，≤32 字）。 */
const SKILL_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;
/** legacy（无 frontmatter）文件派生说明时的截断长度。 */
const LEGACY_DESCRIPTION_MAX = 60;
/** 四来源在清单里的排序权重（内置永远在前，用户三源按导入 → 系统 → 手写）。 */
const SOURCE_ORDER = {
	builtin: 0,
	imported: 1,
	system: 2,
	manual: 3
};
function createSkillRepo(deps) {
	const { dir, now } = deps;
	const warn = (message) => deps.warn?.(message);
	const pathOf = (id) => `${dir}/${id}.md`;
	const digest = (body) => createHash("sha256").update(normalizeText(body).trimEnd(), "utf8").digest("hex");
	const factoryRecord = (skill) => ({
		id: skill.id,
		title: skill.title,
		description: skill.description,
		body: skill.body,
		source: "builtin",
		modified: false,
		updatedAt: 0
	});
	/** 解析结果 → 仓储记录（`modified` 在这里现算，是全局唯一的计算点）。 */
	const toRecord = (parsed) => ({
		id: parsed.id,
		title: parsed.title,
		description: parsed.description,
		body: parsed.body,
		source: parsed.source,
		modified: parsed.source === "builtin" ? digest(parsed.body) !== digest(builtinSkillBody(parsed.id)) : false,
		updatedAt: parsed.updatedAt
	});
	const readOne = (id) => {
		const path = pathOf(id);
		if (!existsSync(path)) return void 0;
		try {
			return toRecord(parseSkillFile(`${id}.md`, readFileSync(path, "utf8")));
		} catch (error) {
			warn(`技能文件读取失败（${path}）：${messageOf$5(error)}`);
			return;
		}
	};
	const write = (record) => {
		try {
			mkdirSync(dir, { recursive: true });
			writeFileSync(pathOf(record.id), renderSkillFile(record), "utf8");
			return { data: record };
		} catch (error) {
			return { error: `技能保存失败（${record.id}）：${messageOf$5(error)}` };
		}
	};
	const list = () => {
		const onDisk = /* @__PURE__ */ new Map();
		if (existsSync(dir)) {
			let entries = [];
			try {
				entries = readdirSync(dir);
			} catch (error) {
				warn(`技能目录读取失败（${dir}）：${messageOf$5(error)}`);
			}
			for (const name of entries) {
				if (!name.toLowerCase().endsWith(".md")) continue;
				try {
					const parsed = parseSkillFile(name, readFileSync(`${dir}/${name}`, "utf8"));
					onDisk.set(parsed.id, toRecord(parsed));
				} catch (error) {
					warn(`技能文件跳过（${name}）：${messageOf$5(error)}`);
				}
			}
		}
		const builtins = BUILTIN_SKILLS.map((skill) => onDisk.get(skill.id) ?? factoryRecord(skill));
		const others = [...onDisk.values()].filter((record) => !isBuiltinSkill(record.id)).sort((a, b) => SOURCE_ORDER[a.source] - SOURCE_ORDER[b.source] || a.title.localeCompare(b.title, "zh-Hans-CN"));
		return [...builtins, ...others].slice(0, 200);
	};
	/**
	* 新建技能时按标题派生不撞名的 id：撞了就 `-2`/`-3`…，并避开出厂内置 id。
	*
	* 只在 `draft.id` 缺省（=新建）时用；更新永远走调用方给的 id（改标题不改 id，
	* 否则角色 `skillIds` 里的引用会变成悬空）。
	*/
	const uniqueIdFor = (base) => {
		if (!existsSync(pathOf(base)) && !isBuiltinSkill(base)) return base;
		const stem = base.slice(0, 28).replace(/-+$/, "") || "skill";
		for (let seq = 2; seq <= 999; seq += 1) {
			const candidate = `${stem}-${seq}`;
			if (!existsSync(pathOf(candidate)) && !isBuiltinSkill(candidate)) return candidate;
		}
		return `${stem}-${Math.floor(now() % 1e6)}`;
	};
	return {
		list,
		projection() {
			return list().map(({ id, title, description, source, modified }) => ({
				id,
				title,
				description,
				source,
				modified
			}));
		},
		get(id) {
			const record = readOne(id);
			if (record !== void 0) return record;
			const factory = BUILTIN_SKILLS.find((skill) => skill.id === id);
			return factory === void 0 ? void 0 : factoryRecord(factory);
		},
		readBody(id) {
			const record = readOne(id);
			if (record !== void 0) return { data: record.body };
			const factory = BUILTIN_SKILLS.find((skill) => skill.id === id);
			if (factory !== void 0) return { data: factory.body };
			return { error: `技能不存在：「${id}」` };
		},
		save(draft) {
			const title = (draft.title ?? "").trim();
			if (title === "") return { error: "技能标题不能为空" };
			if (title.length > 80) return { error: `技能标题最多 80 字（当前 ${title.length} 字）` };
			const body = normalizeText(draft.body ?? "").trimEnd();
			if (body.trim() === "") return { error: "技能正文不能为空" };
			if (body.length > 2e4) return { error: `技能正文最多 ${SKILL_BODY_MAX} 字（当前 ${body.length} 字）` };
			const given = (draft.description ?? "").trim();
			const description = given !== "" ? given : deriveDescription(body, title);
			if (description.length > 200) return { error: `技能说明最多 200 字（当前 ${description.length} 字）` };
			const requested = (draft.id ?? "").trim();
			let id;
			if (requested !== "") {
				if (!SKILL_ID_PATTERN.test(requested)) return { error: `技能 id 不合法：「${requested}」（只能小写字母/数字/连字符，首字符不能是连字符，最长 32 字）` };
				if (draft.source === "builtin" && !isBuiltinSkill(requested)) return { error: `不能新建内置技能：「${requested}」` };
				id = requested;
			} else {
				if (draft.source === "builtin") return { error: "内置技能必须带 id（不能凭标题新建内置技能）" };
				id = uniqueIdFor(slugifySkillTitle(title));
			}
			if (!isBuiltinSkill(id) && draft.source === "builtin") return { error: `不能新建内置技能：「${id}」` };
			const source = isBuiltinSkill(id) ? "builtin" : draft.source;
			return write({
				id,
				title,
				description,
				body,
				source,
				modified: source === "builtin" ? digest(body) !== digest(builtinSkillBody(id)) : false,
				updatedAt: now()
			});
		},
		remove(id) {
			if (isBuiltinSkill(id)) return { error: `内置技能不可删除：只能「恢复出厂」（${id}）` };
			if (!existsSync(pathOf(id))) return { error: `技能不存在：「${id}」` };
			const title = readOne(id)?.title ?? id;
			try {
				rmSync(pathOf(id));
			} catch (error) {
				return { error: `技能删除失败（${id}）：${messageOf$5(error)}` };
			}
			return { data: {
				id,
				title
			} };
		},
		restoreBuiltin(id) {
			const factory = BUILTIN_SKILLS.find((skill) => skill.id === id);
			if (factory === void 0) return { error: `只有内置技能可以恢复出厂：「${id}」` };
			return write(factoryRecord(factory));
		},
		restoreBuiltins() {
			const restored = [];
			for (const skill of BUILTIN_SKILLS) {
				if (write(factoryRecord(skill)).error !== void 0) continue;
				restored.push(skill.id);
			}
			return { restored };
		},
		/**
		* 覆盖层 seed（r10 AC-20 的**唯一保证点**），三态：
		*  - 文件缺失 → 写出完整 md（frontmatter + 出厂正文）；
		*  - 存在但缺 frontmatter（r7 落盘的老文件）→ **只前置 frontmatter，正文一个字节不动**；
		*  - 已有 frontmatter → 完全不碰（否则用户改过的正文会在重启时被复活）。
		*/
		seed() {
			try {
				mkdirSync(dir, { recursive: true });
			} catch (error) {
				warn(`技能目录创建失败（${dir}）：${messageOf$5(error)}`);
				return;
			}
			for (const skill of BUILTIN_SKILLS) {
				const path = pathOf(skill.id);
				if (!existsSync(path)) {
					const result = write(factoryRecord(skill));
					if (result.error !== void 0) warn(result.error);
					continue;
				}
				let text;
				try {
					text = readFileSync(path, "utf8");
				} catch (error) {
					warn(`技能文件读取失败（${path}）：${messageOf$5(error)}`);
					continue;
				}
				const parsed = parseSkillFile(`${skill.id}.md`, text);
				const bodyHash = digest(parsed.body);
				if (isLegacyBuiltinHash(skill.id, bodyHash)) {
					const upgraded = write(factoryRecord(skill));
					if (upgraded.error !== void 0) warn(upgraded.error);
					continue;
				}
				if (hasFrontmatter(text)) continue;
				const header = renderFrontmatter({
					id: skill.id,
					title: parsed.title,
					description: parsed.description,
					source: "builtin",
					updatedAt: 0
				});
				try {
					writeFileSync(path, `${header}${normalizeText(text)}`, "utf8");
				} catch (error) {
					warn(`技能 frontmatter 补齐失败（${path}）：${messageOf$5(error)}`);
				}
			}
		}
	};
}
/**
* 解析一个技能 md（frontmatter 只认 `id/title/description/source/updatedAt` 五个键）。
*
* 不引 yaml 解析器：frontmatter 是我们自己渲染的 5 行 `key: value`，行扫描既够用又不会
* 因为一个缩进错误把整份技能读没。缺 frontmatter（r7 老文件）时按正文派生：
* id = 文件名、title = 首个 `# ` 行、description = 首个非空非标题行、source 由出厂清单判定。
*/
function parseSkillFile(fileName, text) {
	const stem = fileName.replace(/\.md$/i, "");
	const split = splitFrontmatter(normalizeText(text));
	const meta = split.meta;
	const id = (meta.get("id") ?? "").trim() === "" ? stem : (meta.get("id") ?? "").trim();
	const factory = isBuiltinSkill(id);
	const heading = firstHeading(split.body);
	const title = field(meta, "title") ?? heading ?? stem;
	const description = field(meta, "description") ?? truncate(firstParagraph$1(split.body) ?? title, LEGACY_DESCRIPTION_MAX);
	const rawSource = field(meta, "source");
	const source = factory ? "builtin" : rawSource === "imported" || rawSource === "system" || rawSource === "manual" ? rawSource : "manual";
	const rawUpdatedAt = Number(field(meta, "updatedAt") ?? "");
	return {
		id,
		title,
		description,
		source,
		updatedAt: Number.isFinite(rawUpdatedAt) ? rawUpdatedAt : 0,
		body: split.body,
		hasFrontmatter: split.hasFrontmatter
	};
}
/** 渲染成落盘文本：frontmatter 五键顺序固定（便于人眼 diff 与 grep 断言）。 */
function renderSkillFile(record) {
	return `${renderFrontmatter(record)}${normalizeText(record.body).trimEnd()}\n`;
}
/**
* 标题 → id（小写、非 `[a-z0-9]` 折成连字符、压缩重复、截 32 字）。
*
* 中文标题会整段折成连字符，最终落成 `skill`/`skill-2` 这种可读性一般的 id；
* 这是刻意取舍：id 只用于文件名与引用，可读性由 `title` 承担，且 id 一旦落盘就不能再变
* （角色 `skillIds` 引用的是它）。
*/
function slugifySkillTitle(title) {
	const slug = (title ?? "").toLowerCase().normalize("NFKC").replace(/[^a-z0-9]+/g, "-").replace(/-+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32).replace(/-+$/g, "");
	return slug === "" ? "skill" : slug;
}
function normalizeText(text) {
	return (text ?? "").replace(/\r\n?/g, "\n");
}
function messageOf$5(error) {
	return error instanceof Error ? error.message : String(error);
}
function truncate(text, max) {
	const value = text.trim();
	return value.length <= max ? value : value.slice(0, max);
}
function field(meta, key) {
	const value = (meta.get(key) ?? "").trim();
	return value === "" ? void 0 : value;
}
/** frontmatter 的值必须单行（多行会破坏 `key: value` 解析）。 */
function oneLine$1(value) {
	return (value ?? "").replace(/\s*\n\s*/g, " ").trim();
}
function renderFrontmatter(record) {
	return [
		"---",
		`id: ${oneLine$1(record.id)}`,
		`title: ${oneLine$1(record.title)}`,
		`description: ${oneLine$1(record.description)}`,
		`source: ${record.source}`,
		`updatedAt: ${record.updatedAt}`,
		"---",
		""
	].join("\n");
}
function hasFrontmatter(text) {
	return /^---\r?\n/.test(text) && /^---\r?$/m.test(text.slice(4));
}
function splitFrontmatter(text) {
	const meta = /* @__PURE__ */ new Map();
	if (!/^---\r?\n/.test(text)) return {
		meta,
		body: text.trimEnd(),
		hasFrontmatter: false
	};
	const lines = text.split("\n");
	let end = -1;
	for (let index = 1; index < lines.length; index += 1) if (lines[index].trim() === "---") {
		end = index;
		break;
	}
	if (end === -1) return {
		meta,
		body: text.trimEnd(),
		hasFrontmatter: false
	};
	for (const line of lines.slice(1, end)) {
		const at = line.indexOf(":");
		if (at <= 0) continue;
		meta.set(line.slice(0, at).trim(), line.slice(at + 1).trim());
	}
	return {
		meta,
		body: lines.slice(end + 1).join("\n").trimEnd(),
		hasFrontmatter: true
	};
}
function firstHeading(body) {
	for (const line of body.split("\n")) {
		const match = /^#{1,6}\s+(.+)$/.exec(line.trim());
		if (match !== null) return match[1].trim();
	}
}
function firstParagraph$1(body) {
	for (const line of body.split("\n")) {
		const value = line.trim().replace(/^[-*+]\s+/, "").trim();
		if (value === "" || value.startsWith("#")) continue;
		return value;
	}
}
function deriveDescription(body, fallback) {
	return truncate(firstParagraph$1(body) ?? fallback, LEGACY_DESCRIPTION_MAX);
}
// src/host/roles/system-skills.ts
/**
* 系统技能库（r10 AC-19）：只读扫描 `<home>/.agents/skills/<目录>/SKILL.md`。
*
* 为什么是扫目录而不是问宿主：**宿主没有 skills 服务**（`provide("skills")` 实测 0 命中），
* 没有可注入的读取口；`~/.agents/skills` 就是 DSH 技能库的约定落点（`skill_manage` 默认目录）。
*
* 三条自我约束：
*  - **只读**：这里绝不写任何文件（写进别人的库里等于污染宿主资产）；
*  - **单条坏文件跳过**：一条坏 SKILL.md 不能把整批扫描打成异常，更不能让面板连角色一起读不出来；
*  - **目录缺失给可读 reason**：`empty` 与「还没扫」在界面上必须长得不一样。
*/
const SKILL_FILE = "SKILL.md";
function createSystemSkillSource(deps) {
	const { dir } = deps;
	const warn = (message) => deps.warn?.(message);
	return { scan() {
		if (!existsSync(dir)) return {
			skills: [],
			reason: `本机没有系统技能库（${dir} 不存在）`
		};
		let entries = [];
		try {
			entries = readdirSync(dir);
		} catch (error) {
			return {
				skills: [],
				reason: `系统技能库不可读（${dir}）：${messageOf$4(error)}`
			};
		}
		const skills = [];
		for (const name of entries) {
			if (name.startsWith(".")) continue;
			const skillDir = `${dir}/${name}`;
			const file = `${skillDir}/${SKILL_FILE}`;
			if (!existsSync(file)) continue;
			let text;
			try {
				text = readFileSync(file, "utf8");
			} catch (error) {
				warn(`系统技能跳过（${file}）：${messageOf$4(error)}`);
				continue;
			}
			const parsed = parseSystemSkill(text);
			skills.push({
				name: parsed.name ?? name,
				description: parsed.description ?? firstParagraph(parsed.body) ?? name,
				body: parsed.body,
				dir: skillDir
			});
		}
		skills.sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN"));
		return { skills };
	} };
}
/** 取 frontmatter 的 `name` / `description`（没有 frontmatter 时都缺省，由调用方回退）。 */
function parseSystemSkill(text) {
	const normalized = (text ?? "").replace(/\r\n?/g, "\n");
	if (!/^---\n/.test(normalized)) return { body: normalized.trimEnd() };
	const lines = normalized.split("\n");
	let end = -1;
	for (let index = 1; index < lines.length; index += 1) if (lines[index].trim() === "---") {
		end = index;
		break;
	}
	if (end === -1) return { body: normalized.trimEnd() };
	const meta = /* @__PURE__ */ new Map();
	for (const line of lines.slice(1, end)) {
		const at = line.indexOf(":");
		if (at <= 0) continue;
		meta.set(line.slice(0, at).trim(), line.slice(at + 1).trim());
	}
	const name = (meta.get("name") ?? "").trim();
	const description = (meta.get("description") ?? "").trim();
	return {
		name: name === "" ? void 0 : name,
		description: description === "" ? void 0 : description,
		body: lines.slice(end + 1).join("\n").trimEnd()
	};
}
function firstParagraph(body) {
	for (const line of body.split("\n")) {
		const value = line.trim().replace(/^[-*+]\s+/, "").trim();
		if (value === "" || value.startsWith("#")) continue;
		return value.length <= 60 ? value : value.slice(0, 60);
	}
}
function messageOf$4(error) {
	return error instanceof Error ? error.message : String(error);
}
// src/host/model-catalog.ts
/**
* 把一次原始读取结果压成面板要的 `ModelCatalogView`。
*
* 截断与 `reason` 的组合规则：**只要不是「全部读全了」，就必须给一句可读说明** ——
* 否则「只剩 120 条」与「本来就只有 120 条」在界面上无法区分。
*/
function toCatalogView(raw, limit = 120) {
	const options = [];
	for (const group of raw.groups) {
		for (const model of group.models) {
			options.push({
				provider: group.id,
				providerName: group.name,
				model: model.id,
				modelName: model.name
			});
			if (options.length >= limit) break;
		}
		if (options.length >= limit) break;
	}
	const total = raw.groups.reduce((sum, group) => sum + group.models.length, 0);
	const notes = [];
	if (raw.reason !== void 0 && raw.reason !== "") notes.push(raw.reason);
	if (raw.failures.length > 0) {
		const names = raw.failures.map((failure) => `${failure.name}（${failure.message}）`).join("、");
		notes.push(`部分来源读取失败：${names}`);
	}
	if (total > options.length) notes.push(`仅显示前 ${options.length} 个模型（共 ${total} 个）`);
	if (options.length === 0) return {
		status: "empty",
		options,
		reason: notes.join("；") || "宿主未提供任何可选模型"
	};
	return notes.length > 0 ? {
		status: "ready",
		options,
		reason: notes.join("；")
	} : {
		status: "ready",
		options
	};
}
function createModelCatalogCache(deps) {
	const limit = deps.limit ?? 120;
	const ttlMs = deps.ttlMs;
	let cached;
	/** 在飞的读取（并发 view()/refresh() 必须共用同一次宿主调用，否则轮询会打爆宿主）。 */
	let inFlight;
	const stale = (at) => deps.now() - at >= ttlMs;
	function refresh(force = false) {
		if (inFlight !== void 0) return inFlight;
		if (!force && cached !== void 0 && !stale(cached.at)) return Promise.resolve();
		inFlight = (async () => {
			try {
				const raw = await deps.read();
				cached = {
					at: deps.now(),
					view: toCatalogView(raw, limit)
				};
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				cached = {
					at: deps.now(),
					view: {
						status: "empty",
						options: [],
						reason: `宿主模型清单读取失败：${message}`
					}
				};
			} finally {
				inFlight = void 0;
			}
		})();
		return inFlight;
	}
	function view() {
		if (cached === void 0) {
			refresh(true);
			return {
				status: "loading",
				options: []
			};
		}
		if (stale(cached.at)) refresh(true);
		return cached.view;
	}
	return {
		view,
		refresh
	};
}
// src/host/settings.ts
/**
* 可配参数的读写与校验（r7 AC-13 / AC-17）。
*
* 三条不变量是本模块存在的全部理由：
*   1. **校验与落盘一个入口**：`save()` 先 `validateSettings` 再写盘，非法提交磁盘逐字不变（AC-17）。
*      绕开它直接写文件 = 允许 `{"concurrencyLimit": 999}` 进盘，下次启动并发被打满。
*   2. **缺省值只有一个来源**：每个字段缺席就取 `config.ts` 的 `DEFAULT_SETTINGS`，
*      所以「没有 settings.json」「空文件」「少写一项」三者等价 —— 而不是三套结论。
*   3. **原子写**：先写 `<file>.tmp` 再 `rename`。半截文件会让 `read()` 回落到缺省值，
*      用户看到的是「设置莫名全丢」，比拒绝保存难排查得多。
*
* 落点由调用方注入（`paths.settingsPath(home)`），本模块不读环境、不 import node:os。
*/
/** 缺省参数的一份拷贝（返回新对象：调用方改它不该污染常量）。 */
function defaultSettings() {
	return { ...DEFAULT_SETTINGS };
}
/**
* 校验并补齐参数。
*
* 规则：数字项必须是**整数**且落在 `SETTINGS_LIMITS` 的闭区间内；缺席 = 取缺省；
* `captainModel` 复用 `roles/repo.ts` 的 `validateModel`（禁止在校验上出现第二份实现）。
* 未知键忽略（前向兼容：新版本写下的字段不该让老版本整体拒绝）。
*/
function validateSettings(raw) {
	if (raw === null || raw === void 0) return {
		ok: true,
		settings: defaultSettings()
	};
	if (!isRecord$2(raw)) return {
		ok: false,
		reason: "设置必须是对象"
	};
	const settings = defaultSettings();
	for (const item of [
		{
			key: "concurrencyLimit",
			label: "并发上限"
		},
		{
			key: "memoryBudget",
			label: "记忆预算"
		},
		{
			key: "stallMs",
			label: "停滞阈值"
		},
		{
			key: "maxAttempts",
			label: "返工上限"
		},
		{
			key: "gateTimeoutMs",
			label: "门禁超时"
		},
		{
			key: "stepReminderAt",
			label: "步数提醒阈值"
		}
	]) {
		const value = raw[item.key];
		if (value === void 0 || value === null) continue;
		const [min, max] = SETTINGS_LIMITS[item.key];
		if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) return {
			ok: false,
			reason: `${item.label}需为 ${min}~${max} 的整数`
		};
		settings[item.key] = value;
	}
	const rawAutoReceipt = raw.autoReceipt;
	if (rawAutoReceipt !== void 0 && rawAutoReceipt !== null) {
		if (typeof rawAutoReceipt !== "boolean") return {
			ok: false,
			reason: "自动回执开关必须是布尔值"
		};
		settings.autoReceipt = rawAutoReceipt;
	}
	const rawReviewPolicy = raw.reviewPolicy;
	if (rawReviewPolicy !== void 0 && rawReviewPolicy !== null) {
		if (rawReviewPolicy !== "code" && rawReviewPolicy !== "all" && rawReviewPolicy !== "off") return {
			ok: false,
			reason: "验收策略只能是 code / all / off"
		};
		settings.reviewPolicy = rawReviewPolicy;
	}
	const rawModel = raw.captainModel;
	if (rawModel !== void 0 && rawModel !== null) {
		if (isRecord$2(rawModel)) {
			if (hasText(rawModel.provider) !== hasText(rawModel.model)) return {
				ok: false,
				reason: "队长模型：提供方与模型需同时填写"
			};
		}
		const checked = validateModel(rawModel);
		if (!checked.ok) return {
			ok: false,
			reason: `队长模型不合法：${checked.error}`
		};
		if (checked.model) settings.captainModel = checked.model;
	}
	return {
		ok: true,
		settings
	};
}
/** 创建仓储（一个文件一个实例；宿主侧只在 apply 里建一次）。 */
function createSettingsRepo(deps) {
	const file = deps.file;
	const warn = deps.warn ?? (() => {});
	return {
		path: () => file,
		read() {
			let text;
			try {
				text = readFileSync(file, "utf8");
			} catch {
				return defaultSettings();
			}
			let parsed;
			try {
				parsed = JSON.parse(text);
			} catch (error) {
				warn(`settings.json 解析失败，回落缺省值：${describe$1(error)}`);
				return defaultSettings();
			}
			const checked = validateSettings(parsed);
			if (!checked.ok) {
				warn(`settings.json 内容非法（${checked.reason}），回落缺省值`);
				return defaultSettings();
			}
			return checked.settings;
		},
		save(raw) {
			const checked = validateSettings(raw);
			if (!checked.ok) return checked;
			const settings = { ...checked.settings };
			if (!(isRecord$2(raw) && raw.stepReminderAt !== void 0 && raw.stepReminderAt !== null)) {
				const carried = readStepReminderAt(file);
				if (carried !== void 0) settings.stepReminderAt = carried;
			}
			if (!(isRecord$2(raw) && raw.autoReceipt !== void 0 && raw.autoReceipt !== null)) {
				const carried = readAutoReceipt(file);
				if (carried !== void 0) settings.autoReceipt = carried;
			}
			if (!(isRecord$2(raw) && raw.reviewPolicy !== void 0 && raw.reviewPolicy !== null)) {
				const carried = readReviewPolicy(file);
				if (carried !== void 0) settings.reviewPolicy = carried;
			}
			const body = `${JSON.stringify(settings, null, 2)}\n`;
			const tmp = `${file}.tmp`;
			try {
				mkdirSync(dirname(file), { recursive: true });
				writeFileSync(tmp, body, "utf8");
				renameSync(tmp, file);
			} catch (error) {
				try {
					rmSync(tmp, { force: true });
				} catch {}
				return {
					ok: false,
					reason: `写入设置失败：${describe$1(error)}`
				};
			}
			return {
				ok: true,
				settings
			};
		}
	};
}
/**
* 读磁盘上已有的 `stepReminderAt`（r39）：面板保存时表单里没有这一项，缺键要沿用旧值，
* 否则「0 = 关闭」会被缺省值覆盖。读不到 / 不合法一律返回 undefined（走缺省值）。
*/
function readStepReminderAt(file) {
	try {
		const parsed = JSON.parse(readFileSync(file, "utf8"));
		if (!isRecord$2(parsed)) return void 0;
		const value = parsed.stepReminderAt;
		if (typeof value !== "number" || !Number.isInteger(value)) return void 0;
		const [min, max] = SETTINGS_LIMITS.stepReminderAt;
		return value >= min && value <= max ? value : void 0;
	} catch {
		return;
	}
}
/**
* 读磁盘上已有的 `autoReceipt`（t46）：面板保存时表单里还没有这一项，缺键要沿用旧值，
* 否则「显式关闭」会被缺省值（开启）覆盖。读不到 / 不是布尔一律返回 undefined（走缺省）。
*/
function readAutoReceipt(file) {
	try {
		const parsed = JSON.parse(readFileSync(file, "utf8"));
		if (!isRecord$2(parsed)) return void 0;
		const value = parsed.autoReceipt;
		return typeof value === "boolean" ? value : void 0;
	} catch {
		return;
	}
}
/**
* 读磁盘上已有的 `reviewPolicy`（t6）：面板保存时缺键要沿用旧值，否则 all / off 被缺省覆盖。
* 读不到 / 不在三值域内一律返回 undefined（不猜，交给读取端的缺省 code）。
*/
function readReviewPolicy(file) {
	try {
		const parsed = JSON.parse(readFileSync(file, "utf8"));
		if (!isRecord$2(parsed)) return void 0;
		const value = parsed.reviewPolicy;
		return value === "code" || value === "all" || value === "off" ? value : void 0;
	} catch {
		return;
	}
}
function hasText(value) {
	return typeof value === "string" && value.trim() !== "";
}
function isRecord$2(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
function describe$1(error) {
	return error instanceof Error ? error.message : String(error);
}
// src/shared/red-proof.ts
const RED_PROOF_COMMAND_MAX = 2e3;
const RED_PROOF_TAIL_MAX = 4e3;
/**
* 校验红证；`null` = 有效（或任务未标注 requireRedProof）。
*
* 规则：任务未严格标注 `true` 一律不要求；`command` trim 后非空且 ≤2000；
* `exitCode` 必须是有限非 0 数字（0/null/NaN/Infinity 都不算先红）；`tail` 字符串且 ≤4000；
* `at` 有限正数且不晚于 `now + 5min`。
*/
function redProofRejectionOf(requireRedProof, proof, now) {
	if (requireRedProof !== true) return null;
	if (proof === void 0) return "missing";
	if (proof === null || typeof proof !== "object" || Array.isArray(proof)) return "not-object";
	const record = proof;
	const command = record.command;
	if (typeof command !== "string" || command.trim() === "" || command.trim().length > 2e3) return "bad-command";
	const exitCode = record.exitCode;
	if (typeof exitCode !== "number" || !Number.isFinite(exitCode) || exitCode === 0) return "bad-exit-code";
	const tail = record.tail;
	if (typeof tail !== "string" || tail.trim().length > 4e3) return "bad-tail";
	const at = record.at;
	if (typeof at !== "number" || !Number.isFinite(at) || at <= 0) return "bad-at";
	if (at > now + 3e5) return "future-at";
	return null;
}
/** 是否是一份「有效红证」（与任务是否 requireRedProof 无关）。 */
function isValidRedProof(proof, now) {
	return redProofRejectionOf(true, proof, now) === null;
}
/** 只做 trim（command/tail）与数值取整，不做合法性兜底。 */
function normalizeRedProof(proof) {
	return {
		command: typeof proof.command === "string" ? proof.command.trim() : proof.command,
		exitCode: typeof proof.exitCode === "number" && Number.isFinite(proof.exitCode) ? Math.trunc(proof.exitCode) : proof.exitCode,
		tail: typeof proof.tail === "string" ? proof.tail.trim() : proof.tail,
		at: typeof proof.at === "number" && Number.isFinite(proof.at) ? Math.trunc(proof.at) : proof.at
	};
}
/** 中文可见拒绝原因（非空，供重试提示与面板文案复用）。 */
function redProofRejectText(reason, taskId) {
	switch (reason) {
		case "missing": return `先红证明缺失：任务 ${taskId} 标记了 requireRedProof，本次回执未带 redProof，且任务上没有已记录的有效红证。请在没有修复的代码上运行新测试并让退出码非 0，把 {command, exitCode, tail, at} 一起提交。`;
		case "not-object": return "redProof 不是对象。";
		case "bad-command": return `redProof.command 为空或超过 ${RED_PROOF_COMMAND_MAX} 字符。`;
		case "bad-exit-code": return "redProof.exitCode 必须是非 0 数字（0、null、超时都不算先红）。";
		case "bad-tail": return `redProof.tail 不是字符串或超过 ${RED_PROOF_TAIL_MAX} 字符。`;
		case "bad-at": return "redProof.at 不是有效的毫秒时间戳。";
		case "future-at": return "redProof.at 晚于当前时间 5 分钟以上，不能当作已发生的证据。";
	}
}
// src/host/plan/scope.ts
/** 视为「正占着写域」的状态：running 与它的门禁子阶段 gate。 */
const HOLDER_STATUSES$2 = /* @__PURE__ */ new Set(["running", "gate"]);
function fail(code, detail) {
	return {
		ok: false,
		error: `${code}：${detail}`
	};
}
/** `describe` 只用于错误文案：把任意值渲染成短小的可读形式。 */
function describe(value) {
	if (typeof value === "string") return `「${value}」`;
	if (value === null) return "null";
	if (typeof value === "number" || typeof value === "boolean") return String(value);
	if (Array.isArray(value)) return "数组";
	return typeof value;
}
/**
* 单条写域归一（TECHNICAL §3.1）：`\` → `/`、折叠 `//`、去 `./` 前缀、去尾 `/`。
*
* 拒绝三类非法输入（AC-12）：空串元素 / 绝对路径（`/x` 或 `C:`）/ 含 `..` 段（会逃出仓库根）。
* 归一后必须是「相对仓库根」的路径——所以 `去首 /` 与「拒绝绝对路径」不并存，
* 以 AC-12 的显式列举为准：绝对路径一律拒绝，而不是悄悄剁掉前导斜杠。
*/
function normalizeOne(raw) {
	if (typeof raw !== "string") return fail("WRITE_SCOPE_TYPE", `写域元素必须是字符串（收到 ${describe(raw)}）`);
	const trimmed = raw.trim();
	if (trimmed === "") return fail("WRITE_SCOPE_EMPTY", "写域里不能有空串元素");
	let path = trimmed.replace(/\\/g, "/");
	if (path.startsWith("/")) return fail("WRITE_SCOPE_ABSOLUTE", `写域必须是相对仓库根的路径，不能是绝对路径（收到 ${describe(raw)}）`);
	if (/^[A-Za-z]:(\/|$)/.test(path)) return fail("WRITE_SCOPE_ABSOLUTE", `写域不能是盘符路径（收到 ${describe(raw)}）`);
	path = path.replace(/\/{2,}/g, "/");
	while (path.startsWith("./")) path = path.slice(2);
	path = path.replace(/\/+$/, "");
	if (path === "" || path === ".") return fail("WRITE_SCOPE_EMPTY", `写域不能是仓库根本身（收到 ${describe(raw)}）`);
	const segments = path.split("/");
	if (segments.some((segment) => segment === "..")) return fail("WRITE_SCOPE_ESCAPE", `写域不能含 ".." 逃出仓库根（收到 ${describe(raw)}）`);
	if (segments.some((segment) => segment === "")) return fail("WRITE_SCOPE_EMPTY", `写域里有空的路径段（收到 ${describe(raw)}）`);
	return {
		ok: true,
		scope: path
	};
}
/**
* 归一一批写域：`undefined`/`null` → 空数组（= 不限，不参与互斥）。
*
* 结果**去重并按字典序排序**——排序让「同内容不同顺序」得到同一个数组，
* 追加任务的内容指纹（AC-9 幂等）才稳定。
*/
function normalizeWriteScopes(input) {
	if (input === void 0 || input === null) return {
		ok: true,
		scopes: []
	};
	if (!Array.isArray(input)) return fail("WRITE_SCOPE_TYPE", `写域必须是字符串数组（收到 ${describe(input)}）`);
	const seen = /* @__PURE__ */ new Set();
	for (const raw of input) {
		const one = normalizeOne(raw);
		if (!one.ok) return one;
		seen.add(one.scope);
	}
	return {
		ok: true,
		scopes: [...seen].sort()
	};
}
/**
* 两条写域是否冲突（AC-13）：相等，或一方是另一方的**目录边界**前缀。
*
* 反例（必测）：`src/host` 与 `src/hostile.ts` 不冲突 —— 裸 `startsWith` 会误判成冲突，
* 于是两个毫不相干的任务被串行化，症状是「并发莫名其妙变成 1」。
*/
function scopesConflict(a, b) {
	const left = String(a ?? "").trim().replace(/\/+$/, "");
	const right = String(b ?? "").trim().replace(/\/+$/, "");
	if (left === "" || right === "") return false;
	if (left === right) return true;
	return right.startsWith(`${left}/`) || left.startsWith(`${right}/`);
}
/**
* 持有者的哪些路径挡住了目标写域（按 holder 的声明顺序返回，去重）。
*
* 返回值用于两件事：判定要不要等（非空即冲突），以及把**冲突的那条路径**写进等待原因
* （「等待 t2 释放 src/host/bridge.ts」——面板据此逐字显示）。
*/
function conflictingScopes(holder, target) {
	const conflicts = [];
	const seen = /* @__PURE__ */ new Set();
	for (const held of holder) {
		const path = String(held ?? "").trim();
		if (path === "" || seen.has(path)) continue;
		if (target.some((candidate) => scopesConflict(path, candidate))) {
			seen.add(path);
			conflicts.push(path);
		}
	}
	return conflicts;
}
/** 任务写域（容错：脏数据里的非字符串直接丢弃，不抛异常）。 */
function scopesOf$4(task) {
	const scopes = [];
	const seen = /* @__PURE__ */ new Set();
	for (const raw of task.writeScopes ?? []) {
		if (typeof raw !== "string") continue;
		const scope = raw.trim();
		if (scope === "" || seen.has(scope)) continue;
		seen.add(scope);
		scopes.push(scope);
	}
	return scopes;
}
/**
* 等待原因（AC-14 逐字样例）：「等待 t2 释放 src/host/bridge.ts」。
*
* 这是**宿主生成**的中文，客户端必须原样渲染（零拼装）；改这里就等于改面板文案，
* 所以只写一句话、不带标点之外的修饰。
*/
function waitReasonOf(holderTaskId, path) {
	return `等待 ${holderTaskId} 释放 ${path}`;
}
/** 任务 → 成员名（优先取未 retired 的绑定；绑定缺失时不猜 memberId，留给调用方显示「未派成员」）。 */
function memberNamesOf(bindings) {
	const names = /* @__PURE__ */ new Map();
	for (const binding of bindings ?? []) {
		if (binding.retired === true) continue;
		const name = typeof binding.name === "string" ? binding.name.trim() : "";
		if (name === "") continue;
		if (!names.has(binding.taskId)) names.set(binding.taskId, name);
	}
	return names;
}
/**
* 由计划现算锁视图（AC-16/AC-19）：**没有锁表**，每次从 `status + writeScopes` 派生。
*
* 持有者 = `running`/`gate` 且写了非空写域；等待者 = `waiting` 且与持有路径冲突。
* 同一路径上的多个等待者合进同一条（`waiters` 数组），面板不重复渲染路径行。
*/
function deriveScopeLocks(tasks, bindings) {
	const members = memberNamesOf(bindings);
	const holders = tasks.filter((task) => HOLDER_STATUSES$2.has(task.status) && scopesOf$4(task).length > 0);
	if (holders.length === 0) return [];
	const waiters = tasks.filter((task) => task.status === "waiting");
	const views = [];
	for (const holder of holders) {
		const holderMember = members.get(holder.id);
		for (const path of scopesOf$4(holder)) {
			const row = {
				path,
				holderTaskId: holder.id,
				waiters: []
			};
			if (holderMember !== void 0) row.holderMember = holderMember;
			for (const waiter of waiters) {
				if (waiter.id === holder.id) continue;
				if (!scopesOf$4(waiter).some((scope) => scopesConflict(scope, path))) continue;
				const reason = typeof waiter.waitReason === "string" ? waiter.waitReason : "";
				const waiterRow = {
					taskId: waiter.id,
					reason: reason.trim() !== "" ? reason : waitReasonOf(holder.id, path)
				};
				const waiterMember = members.get(waiter.id);
				if (waiterMember !== void 0) waiterRow.member = waiterMember;
				row.waiters.push(waiterRow);
			}
			views.push(row);
		}
	}
	return views;
}
// src/host/plan/acceptance.ts
/**
* 验收命令模板（r11 F2）：三条可执行模板 + 建议命令选择 + 空验收的错误文案。
*
* 三条模板的**原文只此一份**（`ACCEPTANCE_TEMPLATES`），工具提示、空验收拒绝文案、
* `runGate` 的空命令证据尾部三处都从这里取（`ACCEPTANCE_TEMPLATE_BLOCK`）。
* 复制第二份的后果：AC-4「模板可直接执行」与 AC-7「旧句逐字在前、模板随后」会互相打架。
*
* 反目标 4：模板里**禁止** `pnpm lint` —— 本仓没有 lint 脚本，给出必然失败的命令
* 等于把「验收永远红」写进产品。脚本名一律按 `typecheck → lint → test` 的顺序
* 从仓库真实的 `package.json` scripts 里挑第一个存在的。
*/
/**
* 三条模板原文（逐字，不可改写；尖括号是占位符，不是 Markdown）。
*
* 1. 改代码型：跑仓库已有的脚本（本仓解析为 `pnpm typecheck`）。
* 2. 存在性型：某个标识符必须真的出现在范围内（命中 exit 0）。
* 3. 范围型：这些路径必须有未提交改动（`test -n` 判别空输出）。
*/
const ACCEPTANCE_TEMPLATES = [
	"pnpm typecheck",
	"grep -RIn --fixed-strings '<标识符>' <scope> >/dev/null",
	"test -n \"$(git status --porcelain -- <路径>)\""
];
/**
* 三条模板的展示块（工具提示 / 拒绝文案 / 门禁证据尾部共用）。
*
* 开头一句人话解释「exit 0 才算过」，因为工具调用者（模型）最容易在这里犯的错
* 是把「我检查过了」写进 acceptance —— 那不是命令。
*/
const ACCEPTANCE_TEMPLATE_BLOCK = ["可直接抄的验收模板（把尖括号换成实际值，命令 exit 0 才算过）：", ...ACCEPTANCE_TEMPLATES.map((template, index) => `${index + 1}. ${template}`)].join("\n");
/** 选脚本的固定顺序：先类型检查，再 lint（本仓没有），最后才是测试。 */
const SCRIPT_PREFERENCE = [
	"typecheck",
	"lint",
	"test"
];
/** 写域（容错：拒绝/脏输入时退化成「只保留非空字符串」，建议阶段不该因为写域脏而崩）。 */
function scopesOf$3(input) {
	const normalized = normalizeWriteScopes(input.writeScopes ?? []);
	if (normalized.ok) return normalized.scopes;
	const scopes = [];
	for (const raw of input.writeScopes ?? []) {
		if (typeof raw !== "string") continue;
		const scope = raw.trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
		if (scope !== "" && scope !== ".") scopes.push(scope);
	}
	return scopes;
}
/** 仓库真实存在的第一个偏好脚本名（缺省 null = 一个都没有）。 */
function scriptOf(input) {
	const scripts = new Set((input.scripts ?? []).filter((name) => typeof name === "string"));
	for (const name of SCRIPT_PREFERENCE) if (scripts.has(name)) return name;
	return null;
}
/**
* 从标题/描述里取一个反引号标识符（AC-4 第 ② 类）。
*
* 只接受能安全放进单引号里的标识符：含 `'` 的会破坏 shell 引号，直接跳过这条路
* （选不出就退回模板 ③ / `command: null`，绝不给出跑不起来的命令）。
*/
function identifierOf(input) {
	const text = `${input.title ?? ""}\n${input.description ?? ""}`;
	const pattern = /`([^`\n]+)`/g;
	let match = pattern.exec(text);
	while (match !== null) {
		const identifier = (match[1] ?? "").trim();
		if (identifier !== "" && !identifier.includes("'")) return identifier;
		match = pattern.exec(text);
	}
	return null;
}
/** 选不出时的原因：含「选不出」三字 + 三条模板原文 + 该补的参数名（AC-5 逐字判据）。 */
function noCommandReason() {
	return [
		"选不出可直接执行的验收命令（不要写「人工检查」「请确认」这类非命令）。",
		"三条模板原文：",
		ACCEPTANCE_TEMPLATE_BLOCK,
		"需要补的参数（任选一条即可）：标识符（用反引号包起来）、路径（writeScopes）、脚本名（package.json 的 scripts）。"
	].join("\n");
}
/**
* 给任务建议一条**可直接执行**的验收命令（AC-4）。
*
* 选择顺序固定（确定性、无随机）：
*  ① 有写域且仓库有 typecheck/lint/test 脚本 → `pnpm <script>`；
*  ② 标题/描述里有反引号标识符 → `grep -RIn --fixed-strings '<标识符>' <scope> >/dev/null`；
*  ③ 有写域但没有标识符 → `test -n "$(git status --porcelain -- <路径>)"`；
*  ④ 都不满足 → `command: null` + 「选不出」原因。
*/
function suggestAcceptance(input) {
	const scopes = scopesOf$3(input);
	const script = scriptOf(input);
	if (scopes.length > 0 && script !== null) return {
		command: `pnpm ${script}`,
		reason: `改代码型：用仓库已有的 ${script} 脚本当门禁（本仓解析为 pnpm ${script}）。`,
		template: ACCEPTANCE_TEMPLATES[0]
	};
	const identifier = identifierOf(input);
	if (identifier !== null) {
		const scope = scopes[0] ?? ".";
		return {
			command: `grep -RIn --fixed-strings '${identifier}' ${scope} >/dev/null`,
			reason: `存在性型：要求「${identifier}」在 ${scope} 下真的存在（grep 命中才 exit 0）。`,
			template: ACCEPTANCE_TEMPLATES[1]
		};
	}
	if (scopes.length > 0) return {
		command: `test -n "$(git status --porcelain -- ${scopes.join(" ")})"`,
		reason: `范围型：要求 ${scopes.join("、")} 有未提交改动（空输出时 test 失败）。`,
		template: ACCEPTANCE_TEMPLATES[2]
	};
	return {
		command: null,
		reason: noCommandReason(),
		template: ACCEPTANCE_TEMPLATE_BLOCK
	};
}
/**
* 空验收（`acceptance` 为空白字符串）时的整批拒绝文案（AC-6）。
*
* 结构固定：**结论一句**（列出违规任务 id + 标题）→ 每个任务的可抄命令（能自动选中时）→
* 三条模板原文。任务入口在 `save` 之前用它拦截，所以这段文案是模型唯一能看到的东西，
* 必须自带「抄什么、还缺什么」。
*/
function emptyAcceptanceError(violations, suggestions) {
	const lines = [`拒绝：以下任务的验收命令为空（acceptance 不能是空白字符串）：${violations.map((violation) => violation.id).join("、")}`];
	for (const violation of violations) {
		const title = typeof violation.title === "string" ? violation.title.trim() : "";
		const label = title === "" ? violation.id : `${violation.id}（${title}）`;
		const suggestion = suggestions?.get(violation.id);
		if (suggestion !== void 0 && suggestion.command !== null && suggestion.command !== "") lines.push(`  - ${label}：可直接抄 ${suggestion.command}`);
		else lines.push(`  - ${label}：补上写域或反引号标识符后可以自动生成命令`);
	}
	lines.push(ACCEPTANCE_TEMPLATE_BLOCK);
	return lines.join("\n");
}
/**
* 空验收时的完整证据尾部：旧句**逐字在最前**，随后追加三条可执行模板（AC-4/AC-7）。
*
* 模板原文只有 `ACCEPTANCE_TEMPLATE_BLOCK` 一份来源（工具提示、拒绝文案、门禁三处共用），
* 这里只做拼接 —— 复制第二份就会让「逐字断言」在第一次改模板时互相打架。
*/
const EMPTY_ACCEPTANCE_TAIL = `该任务没有验收命令，需要人工确认后放行\n${ACCEPTANCE_TEMPLATE_BLOCK}`;
/** 跑门禁：全量日志落盘，只把尾部带回内存。 */
async function runGate(task, deps) {
	const fixedNow = typeof deps.now === "function" ? void 0 : deps.now;
	const clock = typeof deps.now === "function" ? deps.now : () => fixedNow ?? Date.now();
	const command = (task.acceptance ?? "").trim();
	if (command === "") return {
		ok: false,
		timedOut: false,
		evidence: {
			taskId: task.id,
			command,
			exitCode: -1,
			tail: EMPTY_ACCEPTANCE_TAIL,
			artifacts: [],
			at: clock()
		}
	};
	const timeoutMs = deps.timeoutMs ?? 3e5;
	const exec = deps.exec ?? defaultGateExec;
	const logPath = join(deps.artifactsDir, `${safeFileName(task.id)}.log`);
	try {
		mkdirSync(deps.artifactsDir, { recursive: true });
	} catch {}
	let result;
	try {
		result = await exec(command, {
			cwd: deps.cwd,
			timeoutMs,
			logPath
		});
	} catch (error) {
		result = {
			code: null,
			tail: `验收命令执行失败：${error instanceof Error ? error.message : String(error)}`
		};
	}
	if (!existsSync(logPath)) try {
		writeFileSync(logPath, `# task: ${task.id}\n# command: ${command}\n# exit: ${result.code ?? "unknown"}\n\n${result.tail}\n`, "utf8");
	} catch {}
	const timedOut = result.timedOut === true;
	return {
		ok: result.code === 0,
		timedOut,
		evidence: {
			taskId: task.id,
			command,
			exitCode: result.code,
			...timedOut ? { timeout: true } : {},
			tail: tailOf$2(result.tail, GATE_TAIL_CHARS),
			artifacts: [logPath],
			at: clock()
		}
	};
}
/**
* 缺省执行器：`spawn(command,{shell:true})` + 超时整棵进程树 SIGKILL。
* 全量输出流进 logPath，内存只滚动保留尾部，避免大输出把宿主内存打爆。
*
* r91：shell 以 detached=true 起成独立进程组；超时用 `process.kill(-pid, 'SIGKILL')` 清掉整组，
* 然后主动 destroy stdio 并**立即收口**（不等 `close`）——孤儿持有管道时 `close` 可能永远不来，
* 这正是旧实现「3 分钟门禁超时后卡 12 秒仍不返回」的根因。Windows 无进程组，改走 taskkill /T /F。
*/
function defaultGateExec(command, opts) {
	return new Promise((resolve) => {
		let tail = "";
		let timedOut = false;
		let settled = false;
		let stream = null;
		let timer = null;
		try {
			stream = createWriteStream(opts.logPath, {
				flags: "w",
				encoding: "utf8"
			});
			stream.on("error", () => {
				stream = null;
			});
			stream.write(`# command: ${command}\n\n`);
		} catch {
			stream = null;
		}
		const timeoutNote = `超时（${opts.timeoutMs}ms）已强制终止整个进程树`;
		const finish = (code, note, fromTimeout = false) => {
			if (settled) return;
			settled = true;
			if (timer) clearTimeout(timer);
			const suffix = note ? `\n# ${note}` : "";
			const text = note ? `${note}\n${tail}` : tail;
			const target = stream;
			stream = null;
			let done = false;
			const settle = () => {
				if (done) return;
				done = true;
				resolve({
					code,
					tail: text,
					timedOut: fromTimeout
				});
			};
			if (!target) {
				settle();
				return;
			}
			const guard = setTimeout(settle, GATE_FLUSH_TIMEOUT_MS);
			const flushed = () => {
				clearTimeout(guard);
				settle();
			};
			target.once("close", flushed);
			target.once("error", flushed);
			try {
				target.end(`\n# exit: ${code === null ? "timeout-or-signal" : code}${suffix}\n`);
			} catch {
				flushed();
			}
		};
		let child;
		try {
			child = spawn(command, {
				cwd: opts.cwd,
				shell: true,
				detached: process.platform !== "win32",
				stdio: [
					"ignore",
					"pipe",
					"pipe"
				],
				windowsHide: true
			});
		} catch (error) {
			finish(null, `启动失败：${error instanceof Error ? error.message : String(error)}`);
			return;
		}
		const sink = (chunk) => {
			tail = (tail + chunk).slice(-4e3);
			try {
				stream?.write(chunk);
			} catch {}
		};
		child.stdout?.setEncoding("utf8");
		child.stdout?.on("data", (chunk) => sink(chunk));
		child.stderr?.setEncoding("utf8");
		child.stderr?.on("data", (chunk) => sink(chunk));
		timer = setTimeout(() => {
			timedOut = true;
			killGateProcessTree(child);
			destroyChildStreams(child);
			finish(null, timeoutNote, true);
		}, opts.timeoutMs);
		child.on("error", (error) => {
			finish(null, `启动失败：${error.message}`);
		});
		child.on("close", (code) => {
			if (timedOut) {
				finish(null, timeoutNote, true);
				return;
			}
			finish(code);
		});
	});
}
/**
* 超时强制终止整棵进程树。
*
* - POSIX：defaultGateExec 以 detached=true spawn，shell 自己是进程组组长（pgid === pid），
*   `process.kill(-pid, 'SIGKILL')` 一次清掉整组。失败的边界：进程组已不存在、或子孙进程自行
*   setsid/detached 逃出本组（这类守护进程任何平台都无法靠进程组清掉）。
* - Windows 边界：没有 POSIX 进程组，也没有「负 pid」信号；用 `taskkill /pid <pid> /T /F`
*   尽力终止整棵进程树（需要权限；进程已退出或权限不足时会失败），随后 child.kill 兜底。
*   可能残留自行脱离进程树的孙进程，且是否成功取决于系统权限与 taskkill 是否可用。
*/
function killGateProcessTree(child) {
	const pid = child.pid;
	if (pid === void 0) return;
	if (process.platform === "win32") {
		try {
			spawnSync("taskkill", [
				"/pid",
				String(pid),
				"/T",
				"/F"
			], {
				stdio: "ignore",
				windowsHide: true
			});
		} catch {}
		try {
			child.kill("SIGKILL");
		} catch {}
		return;
	}
	try {
		process.kill(-pid, "SIGKILL");
	} catch {
		try {
			child.kill("SIGKILL");
		} catch {}
	}
}
/** r91：超时后主动 destroy 子进程 stdio，避免孤儿持有管道让 'close' 永远不来。 */
function destroyChildStreams(child) {
	for (const s of [
		child.stdin,
		child.stdout,
		child.stderr
	]) try {
		s?.destroy();
	} catch {}
}
/** 只保留尾部 limit 字符，并显式标注前面省略了多少（AC-19 要求「不能假装是全量」）。 */
function tailOf$2(text, limit) {
	if (text.length <= limit) return text;
	return `…（前 ${text.length - limit} 字符已省略，全文见产物文件）\n${text.slice(-limit)}`;
}
function safeFileName(taskId) {
	const cleaned = taskId.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
	return cleaned === "" ? "gate" : cleaned.slice(0, 40);
}
// src/host/gate/verdict.ts
/** 门禁证据的唯一判定表（见诊断 §4.1）。 */
function gateVerdictOf(evidence) {
	const exitCode = evidence?.exitCode;
	if (exitCode === 0) return "complete";
	if (typeof exitCode === "number" && Number.isFinite(exitCode) && exitCode !== 0) return "fail";
	if (exitCode === null && evidence?.timeout === true) return "retry";
	return "unknown";
}
/**
* r91：超时后的有效门禁超时。基数沿用 settings / 注入值（不改默认 300000 与可配域），
* 按已发生的超时次数翻倍升级，封顶 600000；非法基数回落到 GATE_TIMEOUT_MS。
*/
function escalatedGateTimeoutMsOf(baseMs, gateTimeouts) {
	const [minMs, maxMs] = SETTINGS_LIMITS.gateTimeoutMs;
	const escalated = Math.min(maxMs, Math.max(minMs, Math.round(typeof baseMs === "number" && Number.isFinite(baseMs) && baseMs > 0 ? baseMs : GATE_TIMEOUT_MS))) * 2 ** (typeof gateTimeouts === "number" && Number.isFinite(gateTimeouts) && gateTimeouts > 0 ? Math.min(Math.floor(gateTimeouts), 8) : 0);
	return Math.min(GATE_TIMEOUT_ESCALATION_CAP_MS, maxMs, escalated);
}
/** 连续超时达到上限（本次超时将用尽）—— 调用方落明确失败/待人工，不再自动重跑。 */
function gateTimeoutStreakExhausted(gateTimeouts) {
	return (gateTimeouts ?? 0) >= 2;
}
// src/shared/duration.ts
/** 取不到时的统一文案：token / 用时 / 记忆三处共用，界面不再各写一份。 */
const UNAVAILABLE_TEXT = "不可得";
/**
* r24：任务已结束、但起止记录整体缺失时的统一原因（旧 run 早于 `taskTimes` 上线）。
*
* 这类任务以前被判成 `not-started`（「未开始」），在已完成的历史 run 里是假话；
* 现在改判 `unavailable` 并带上这句原因，面板能说清「不是没跑，是当时没记」。
*/
const LEGACY_TASK_TIME_REASON = "该 run 完成于任务起止记录上线前，未存开始/结束时刻";
/** 数字是否可用于格式化（有限、非负）。`0` 合法 —— 「花了 0 秒」是真话，不是缺失。 */
function usableNumber$1(value) {
	return typeof value === "number" && Number.isFinite(value) && value >= 0;
}
/**
* 时长文案（AC-20）：
* 非有限 / 负数 → `不可得`；<1s → `0 秒`；<1min → `N 秒`；<1h → `M 分 SS 秒`；
* <100h → `H 小时 MM 分`；更久 → `H 小时`。
*
* 秒 / 分一律向下取整：显示值永远不会超过真实耗时（宁可少报一秒，不虚报）。
*/
function formatDuration(ms) {
	if (!usableNumber$1(ms)) return UNAVAILABLE_TEXT;
	if (ms < 1e3) return "0 秒";
	const totalSeconds = Math.floor(ms / 1e3);
	if (ms < 6e4) return `${totalSeconds} 秒`;
	if (ms < 36e5) {
		const minutes = Math.floor(ms / 6e4);
		const seconds = totalSeconds % 60;
		return `${minutes} 分 ${String(seconds).padStart(2, "0")} 秒`;
	}
	const hours = Math.floor(ms / 36e5);
	if (ms < 36e7) {
		const minutes = Math.floor(ms / 6e4) % 60;
		return `${hours} 小时 ${String(minutes).padStart(2, "0")} 分`;
	}
	return `${hours} 小时`;
}
/**
* r24：任务用时语义（`bridge.taskDurationsOf` 与 `library.taskDurationOf` 的唯一实现）。
*
* 规则（与 PRD 逐字一致）：
*  - done / skipped / cancelled 但缺 `startedAt` 或 `endedAt` → `unavailable` +
*    {@link LEGACY_TASK_TIME_REASON}（旧 run 没有起止记录，不能说「未开始」）；
*  - 其余无起点 → `not-started`（pending/blocked 等确实还没开始）；
*  - 有完整起止记录 → 与修复前**逐字相同**（沿用 {@link durationCellOf} 的算法）。
*/
function taskDurationCellOf(input) {
	const { status, startedAt, endedAt, terminal, now } = input;
	if ((status === "done" || status === "skipped" || status === "cancelled") && (startedAt === void 0 || endedAt === void 0)) return {
		state: "unavailable",
		text: UNAVAILABLE_TEXT,
		reason: LEGACY_TASK_TIME_REASON
	};
	const state = startedAt === void 0 ? "not-started" : endedAt !== void 0 || terminal ? "done" : "running";
	return durationCellOf({
		...startedAt === void 0 ? {} : { startAt: startedAt },
		...endedAt === void 0 ? {} : { endAt: endedAt },
		state,
		now
	});
}
function durationCellOf(input) {
	if (input.state === "not-started") return {
		state: "not-started",
		text: "未开始"
	};
	if (input.state === "unavailable") return {
		state: "unavailable",
		text: UNAVAILABLE_TEXT
	};
	const startAt = usableNumber$1(input.startAt) ? input.startAt : void 0;
	if (startAt === void 0) return {
		state: "unavailable",
		text: UNAVAILABLE_TEXT
	};
	const endAt = usableNumber$1(input.endAt) ? input.endAt : input.state === "running" ? input.now : void 0;
	if (endAt === void 0) return {
		startAt,
		state: "unavailable",
		text: UNAVAILABLE_TEXT
	};
	const ms = Math.max(0, endAt - startAt);
	return {
		startAt,
		endAt,
		ms,
		text: formatDuration(ms),
		state: usableNumber$1(input.endAt) ? "done" : "running"
	};
}
// src/host/format.ts
/** 数字是否可用于格式化（有限、非负）。`0` 合法 —— 「花了 0 token」是真话，不是缺失。 */
function usableNumber(value) {
	return typeof value === "number" && Number.isFinite(value) && value >= 0;
}
/** 千分位分组（纯手写，不依赖宿主 locale，见文件头）。 */
function groupDigits(digits) {
	return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}
/** 一位小数、去掉多余的 `.0`（紧凑显示用；确定性优先，不做四舍五入以外的处理）。 */
function oneDecimal(value) {
	const text = value.toFixed(1);
	return text.endsWith(".0") ? text.slice(0, -2) : text;
}
/**
* token 千分位：`1234` → `1,234`，`0` → `0`，缺失/非法 → `不可得`。
*
* r19 起**不再是面板 token 量的展示口径**：合计与六项指标统一走 `formatTokenUnits`。
* 本函数保留给非 token 的计数（`calls` = 调用次数）以及需要精确整数的内部文本；
* 不要在 `UsageCell.text` / `UsageMetric.text` 上再用它（会退回逗号数字，与单位口径混用）。
*/
function formatTokens(n) {
	if (!usableNumber(n)) return UNAVAILABLE_TEXT;
	return groupDigits(String(Math.round(n)));
}
/** 带单位的 token 阶梯（从大到小，先命中先返回）。 */
const TOKEN_UNITS = [
	{
		divisor: 1e9,
		suffix: "B"
	},
	{
		divisor: 1e6,
		suffix: "M"
	},
	{
		divisor: 1e3,
		suffix: "K"
	}
];
/**
* 带单位的 token（r18b t6 引入，r19 扩为**面板 token 量的唯一格式化点**）：
* `999` → `999`，`34_930` → `34.93K`，`1_500_000` → `1.50M`，`1e9` → `1.00B`。
*
* 使用方（r19）：六项指标 `usageMetricsOf` + 合计 `usageCellOf().text`；后者被 run 头成员
* 合计 / 角色卡 / 任务行 / 流程图节点 / 历史行总量 / 项目库 / 成员页共用，因此改这一处
* 即整条链路生效。客户端旧数据兜底（`fullTokenText` / `compactTokenText`）按同一算法实现。
*
* 规则：
* - `< 1,000` 原样整数（不补小数）：此时加单位只是噪声；
* - `≥ 1,000` 升到 K、`≥ 1,000,000` 升到 M、`≥ 1,000,000,000` 升到 B，**固定两位小数**；
* - 四舍五入进位跨过阈值时顺延到上一级：`999,999` 的 `999.999K` 会 `toFixed(2)` 成
*   `1000.00K`，这里改判为 `1.00M`——界面上永远不出现 `1000.00K` 这种假单位。
*
* 与 `formatCompactTokens` 的区别：那个是「一位小数、小写 k」，服务 128px 节点第二行的
* 历史口径，本次不动它；两者各自有测试锁定，不要合并。
*/
function formatTokenUnits(n) {
	if (!usableNumber(n)) return UNAVAILABLE_TEXT;
	const value = Math.round(n);
	if (value < 1e3) return String(value);
	for (let index = 0; index < TOKEN_UNITS.length; index += 1) {
		const unit = TOKEN_UNITS[index];
		if (value < unit.divisor) continue;
		const text = (value / unit.divisor).toFixed(2);
		if (Number(text) >= 1e3 && index > 0) {
			const next = TOKEN_UNITS[index - 1];
			return `${(value / next.divisor).toFixed(2)}${next.suffix}`;
		}
		return `${text}${unit.suffix}`;
	}
	return String(value);
}
/**
* 缓存命中率文案（r17）：`cacheRead / (input + cacheRead)`，一位小数、去掉 `.0`。
*
* 分母 0 或任一侧缺失 → `不可得`：只用一半数据算出来的比率是假数，宁可显示不可得。
*/
function formatCacheHitRate(totals) {
	if (!totals) return UNAVAILABLE_TEXT;
	const input = totals.input;
	const cacheRead = totals.cacheRead;
	if (!usableNumber(input) || !usableNumber(cacheRead)) return UNAVAILABLE_TEXT;
	const denominator = input + cacheRead;
	if (denominator <= 0) return UNAVAILABLE_TEXT;
	return `${oneDecimal(cacheRead / denominator * 100)}%`;
}
/**
* 平均上下文：`total / calls`，单位文本与其余 token 项同一口径（`formatTokenUnits`）。
*
* 口径：`total` 是该来源的全部 token（含命中缓存的部分），`calls` 是一条 assistant 消息
* 算一次；两者相除即「每次调用平均带了多少上下文」。例：`3_339_386 / 51 = 65_478.16` → `65.48K`。
*
* 降级（r21）：`calls` 缺失或 ≤ 0 时返回 `不可得` —— **绝不在 calls 缺失时补 0**，
* 补 0 会让「没有数据」显示成「平均上下文 0」，那是编数据。`total = 0` 是合法真值
* （provider 明确说这次没花钱），照实显示 `0`，不降级成不可得。
*/
function avgContextTextOf(totals) {
	if (!totals) return UNAVAILABLE_TEXT;
	const total = totals.total;
	const calls = totals.calls;
	if (!usableNumber(total) || !usableNumber(calls) || calls <= 0) return UNAVAILABLE_TEXT;
	return formatTokenUnits(Math.round(total / calls));
}
/**
* 六项指标（顺序固定）；分项缺失时该项 `text` 为 `不可得`，不补 0。
*
* r18b t6：前四项 token 数量改用 `formatTokenUnits`（带 K/M/B 单位、固定两位小数）；
* `calls` 仍是次数整数、`hitRate` 仍是百分比——这两项不是 token 量，不许套单位。
* r19：合计 `UsageCell.text` 也改走 `formatTokenUnits`，面板不再出现逗号 token 数字。
*
* r21 展示取舍：
* - 去掉「写缓存」：宿主始终上报 `cacheWriteTokens: 0`（34 个真实 run 全部为 0），
*   provider 也不上报这一项；展示一个恒为零的格子等于编数据，也和「缺失写不可得」的
*   纪律冲突。数据仍在 `TokenTotals.cacheWrite` 里保留，只是不进明细。
* - 末尾换成「平均上下文」(`avgContext`)：`total / calls`，口径与降级见 `avgContextTextOf`。
* - 顺序：输入未命中 → 输入命中 → 输出 → 调用次数 → 缓存命中率 → 平均上下文。
*   先分项、再次数、然后两个派生比率/均值——派生指标放在其分子分母之后，读起来才是
*   「这些数怎么来的」；顺序是契约，客户端按数组原样渲染，不许重排。
*/
function usageMetricsOf(totals) {
	const metric = (key, label, value) => ({
		key,
		label,
		text: value,
		available: value !== UNAVAILABLE_TEXT
	});
	return [
		metric("input", "输入未命中", formatTokenUnits(totals?.input)),
		metric("cacheRead", "输入命中", formatTokenUnits(totals?.cacheRead)),
		metric("output", "输出", formatTokenUnits(totals?.output)),
		metric("calls", "调用次数", formatTokens(totals?.calls)),
		metric("hitRate", "缓存命中率", formatCacheHitRate(totals)),
		metric("avgContext", "平均上下文", avgContextTextOf(totals))
	];
}
/**
* 归一后的用量单元格（AC-19）：有可用合计 → `provider`（含 `0`），否则 → `unavailable`。
*
* `reason` 是被展示给人看的「为什么拿不到」，调用方必须给一句人话（如「该成员未上报用量」）。
* r17：provider 时同时给出 `text`（合计，宿主生成）与 `details`（六项指标），客户端零拼接。
* r19：`text` 与六项同一口径（`formatTokenUnits`）——`60_421` → `60.42K`、`0` → `0`；
* 本单元格被 run 头成员合计 / 角色卡 / 任务行 / 流程图节点 / 历史行 / 项目库 / 成员页复用。
*/
function usageCellOf(totals, reason) {
	if (!totals || !usableNumber(totals.total)) return {
		source: "unavailable",
		reason
	};
	const tokens = { total: Math.round(totals.total) };
	if (usableNumber(totals.input)) tokens.input = Math.round(totals.input);
	if (usableNumber(totals.output)) tokens.output = Math.round(totals.output);
	if (usableNumber(totals.cacheRead)) tokens.cacheRead = Math.round(totals.cacheRead);
	if (usableNumber(totals.cacheWrite)) tokens.cacheWrite = Math.round(totals.cacheWrite);
	if (usableNumber(totals.calls)) tokens.calls = Math.round(totals.calls);
	return {
		source: "provider",
		tokens,
		text: formatTokenUnits(tokens.total),
		details: usageMetricsOf(tokens)
	};
}
/** 记忆 token 估算：`ceil(chars/2)`（AC-20 口径；UI 必须带 `≈` 前缀，本文不负责前缀）。 */
function memoryTokenEstimate(chars) {
	if (!usableNumber(chars)) return 0;
	return Math.ceil(chars / 2);
}
/**
* 「已等待 N 分」文案（AC-13）：未决确认不设 TTL，每次快照按 `now` 重算。
*
* 不落盘保存文本 —— 落盘就会在进程重启后停止走动，看起来像「永远卡在 3 分」。
*/
function waitedTextOf(createdAt, now) {
	const elapsed = now - createdAt;
	if (!Number.isFinite(elapsed) || elapsed < 6e4) return "刚刚";
	const minutes = Math.floor(elapsed / 6e4);
	if (minutes < 60) return `已等待 ${minutes} 分`;
	const hours = Math.floor(minutes / 60);
	const rest = minutes % 60;
	return rest === 0 ? `已等待 ${hours} 小时` : `已等待 ${hours} 小时 ${rest} 分`;
}
// src/host/memory/entries.ts
/**
* r23 记忆条目纯模块：解析 / 渲染 / 主题路由 / 判重 / upsert / supersede / 淘汰。
*
* 依赖纪律（DESIGN §15）：本文件只允许 import `node:crypto` 与 shared 类型/常量，
* **禁止** import repo / bridge / adapters / node:fs —— 它是 t4 能直接 `node --test` 跑的前提。
*/
const PROJECT_TOPICS = [
	{
		id: "conventions",
		title: "团队约定",
		keywords: [],
		priority: 99
	},
	{
		id: "architecture",
		title: "架构与契约",
		keywords: [
			"架构",
			"模块",
			"边界",
			"契约",
			"依赖方向",
			"接口",
			"分层",
			"共享类型"
		],
		priority: 5
	},
	{
		id: "commands",
		title: "构建与门禁命令",
		keywords: [
			"pnpm",
			"npm",
			"node",
			"typecheck",
			"build",
			"编译",
			"构建",
			"依赖",
			"安装",
			"命令",
			"门禁",
			"退出码"
		],
		priority: 2
	},
	{
		id: "pitfalls",
		title: "失败与教训",
		keywords: [
			"失败",
			"教训",
			"坑",
			"返工",
			"事故",
			"超时",
			"崩溃",
			"报错",
			"回归",
			"failed",
			"error"
		],
		priority: 1
	},
	{
		id: "workflow",
		title: "流程与协作",
		keywords: [
			"流程",
			"派发",
			"角色",
			"评审",
			"任务",
			"协作",
			"计划",
			"记忆",
			"run",
			"成员"
		],
		priority: 6
	},
	{
		id: "ui",
		title: "界面与样式",
		keywords: [
			"面板",
			"界面",
			"样式",
			"字体",
			"字号",
			"页签",
			"布局",
			"颜色",
			"client",
			"css",
			"slot",
			"组件"
		],
		priority: 3
	},
	{
		id: "host",
		title: "宿主集成",
		keywords: [
			"宿主",
			"适配",
			"inject",
			"事件",
			"waterfall",
			"路由",
			"profile",
			"真机",
			"api",
			"ctx"
		],
		priority: 4
	},
	{
		id: "domain",
		title: "业务与项目",
		keywords: [
			"业务",
			"产品",
			"需求",
			"用户",
			"领域",
			"数据",
			"表",
			"字段",
			"迁移",
			"工作区"
		],
		priority: 7
	}
];
const PUBLIC_TOPIC_IDS = [
	"conventions",
	"architecture",
	"commands",
	"pitfalls",
	"workflow",
	"host"
];
const ALL_TOPICS = PROJECT_TOPICS;
/** 该轨道的主题目录（顺序即 UI 展示顺序）。 */
function topicCatalogOf(track) {
	if (track === "public") return ALL_TOPICS.filter((spec) => PUBLIC_TOPIC_IDS.includes(spec.id));
	return PROJECT_TOPICS;
}
/** 按 id 找主题（与轨道无关；公共轨的可用性由 `topicCatalogOf` 判定）。 */
function topicSpecOf(id) {
	return ALL_TOPICS.find((spec) => spec.id === id) ?? null;
}
/** 公共轨自动路由的降级：ui → workflow、domain → architecture；其余原样。 */
function downgradeTopic(track, topic) {
	if (track !== "public") return topic;
	if (topic === "ui") return "workflow";
	if (topic === "domain") return "architecture";
	return topic;
}
/** 主题路由：显式 topic 优先（非法即 BAD_TOPIC），否则按关键词优先级，最后 fallback conventions。 */
function routeTopic(input) {
	const catalog = topicCatalogOf(input.track);
	const allowed = catalog.map((spec) => spec.id);
	const explicit = input.topic?.trim().toLowerCase();
	if (explicit !== void 0 && explicit !== "") {
		const hit = catalog.find((spec) => spec.id === explicit);
		if (hit) return {
			ok: true,
			topic: hit.id
		};
		return {
			ok: false,
			code: "BAD_TOPIC",
			message: `主题「${input.topic}」不在${input.track === "public" ? "公共" : "项目"}轨的允许列表里；允许：${allowed.join("、")}`
		};
	}
	const haystack = input.text.toLowerCase();
	const hits = [...ALL_TOPICS].filter((spec) => spec.id !== "conventions").sort((a, b) => a.priority - b.priority).flatMap((spec) => spec.keywords.map((keyword) => keyword.toLowerCase()).filter((keyword) => haystack.includes(keyword)).map((keyword) => ({
		spec,
		keyword
	})));
	const winner = hits.find((hit) => !hits.some((other) => other.keyword.length > hit.keyword.length && other.keyword.includes(hit.keyword)));
	if (winner !== void 0) return {
		ok: true,
		topic: downgradeTopic(input.track, winner.spec.id)
	};
	return {
		ok: true,
		topic: "conventions"
	};
}
const LEVEL_RANK = {
	P0: 2,
	P1: 1,
	P2: 0
};
function levelRankOf(level) {
	return LEVEL_RANK[level] ?? 0;
}
/** 取较高等级：P2 可被 P1/P0 升级，P0 永不降级。 */
function maxLevel(a, b) {
	return levelRankOf(a) >= levelRankOf(b) ? a : b;
}
/** 判重唯一口径：NFKC → 去行首列表标记 → 空白折叠 → 去句末标点 → 小写。 */
function normalizeEntryText(text) {
	let s = text.normalize("NFKC");
	s = s.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "");
	s = s.replace(/\s+/g, " ").trim();
	s = s.replace(/[。．.!！?？;；,，、]+$/g, "").trim();
	return s.toLowerCase();
}
function entryHash(text) {
	return createHash("sha256").update(normalizeEntryText(text), "utf8").digest("hex");
}
/** 文件名去掉 `.md`：`pitfalls.md` → `pitfalls`。 */
function fileStemOf(file) {
	return file.endsWith(".md") ? file.slice(0, -3) : file;
}
/** 展示 ID：`mem://<track>/<stem>#<hash 前 12 位>`。 */
function entryIdOf(track, fileStem, text) {
	return `mem://${track}/${fileStem}#${entryHash(text).slice(0, 12)}`;
}
const STAMP_RE = /^(\d{2})-(\d{2}) (\d{2}):(\d{2})$/;
/** 解析 `MM-DD HH:mm`；年份按「不超过 now + 24h」推断。非法返回 null。 */
function parseEntryStamp(stamp, now) {
	const match = STAMP_RE.exec(stamp.trim());
	if (!match) return null;
	const month = Number(match[1]);
	const day = Number(match[2]);
	const hour = Number(match[3]);
	const minute = Number(match[4]);
	if (month < 1 || month > 12) return null;
	if (day < 1 || day > 31) return null;
	if (hour > 23 || minute > 59) return null;
	const base = Number.isFinite(now) && now > 0 ? now : Date.now();
	let year = new Date(base).getFullYear();
	let at = new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
	if (!Number.isFinite(at)) return null;
	const check = new Date(at);
	if (check.getMonth() !== month - 1 || check.getDate() !== day || check.getHours() !== hour || check.getMinutes() !== minute) return null;
	if (at > base + 864e5) {
		year -= 1;
		at = new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
		const previous = new Date(at);
		if (previous.getMonth() !== month - 1 || previous.getDate() !== day || previous.getHours() !== hour || previous.getMinutes() !== minute) return null;
	}
	return at;
}
function pad2$1(value) {
	return value < 10 ? `0${value}` : String(value);
}
/** 本地时区 `MM-DD HH:mm`（两位补零）。 */
function formatEntryStamp(at) {
	const date = new Date(Number.isFinite(at) && at > 0 ? at : Date.now());
	return `${pad2$1(date.getMonth() + 1)}-${pad2$1(date.getDate())} ${pad2$1(date.getHours())}:${pad2$1(date.getMinutes())}`;
}
/** `[P1] 文本（来源：...）`（无行首 `- `）。 */
function renderEntryBody(entry) {
	return `[${entry.level}] ${entry.text}（来源：${entry.source} · ${formatEntryStamp(entry.at)} · 修正 ${entry.revisions}）`;
}
/** 活动条目 `- [P1] ...`；tombstone `- ~~[P1] ...~~`。 */
function renderEntry(entry, opts) {
	const body = renderEntryBody(entry);
	return opts?.superseded === true ? `- ~~${body}~~` : `- ${body}`;
}
/** 宿主格式化的来源文案（条目视图 / 内联 summary 共用）。 */
function sourceTextOf(entry) {
	return `来源：${entry.source} · ${formatEntryStamp(entry.at)} · 修正 ${entry.revisions}`;
}
/** ParsedEntry → MemoryEntryView（客户端禁止自己解析 md）。 */
function entryViewOf(entry) {
	return {
		id: entryIdOf(entry.track, fileStemOf(entry.file), entry.text),
		track: entry.track,
		file: entry.file,
		topic: entry.topic,
		level: entry.level,
		text: entry.text,
		source: entry.source,
		at: entry.at,
		stamp: formatEntryStamp(entry.at),
		sourceText: sourceTextOf(entry),
		revisions: entry.revisions,
		superseded: entry.superseded
	};
}
/** 唯一渲染入口：只渲染 `entry.file === `${topic}.md`` 的条目。 */
function renderEntryFile(topic, entries) {
	const file = `${topic}.md`;
	const mine = entries.filter((entry) => entry.file === file);
	const active = mine.filter((entry) => !entry.superseded).sort((a, b) => levelRankOf(b.level) - levelRankOf(a.level) || b.at - a.at || (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0));
	const tombstones = mine.filter((entry) => entry.superseded).sort((a, b) => b.at - a.at || (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0)).slice(0, 20);
	const lines = [`# ${topicSpecOf(topic)?.title ?? topic}`, ""];
	for (const entry of active) lines.push(renderEntry(entry));
	if (tombstones.length > 0) {
		if (active.length > 0) lines.push("");
		lines.push("## 已作废");
		for (const entry of tombstones) lines.push(renderEntry(entry, { superseded: true }));
	}
	return `${lines.join("\n").replace(/\n+$/, "")}\n`;
}
const NEW_ENTRY_RE = /^-\s+\[(P0|P1|P2)\]\s+(.+?)（来源：([^·（）\n]+?)\s+·\s+(\d{2})-(\d{2})\s+(\d{2}):(\d{2})\s+·\s+修正\s+(\d{1,7})）$/;
const TOMBSTONE_RE = /^-\s+~~\[(P0|P1|P2)\]\s+(.+?)（来源：([^·（）\n]+?)\s+·\s+(\d{2})-(\d{2})\s+(\d{2}):(\d{2})\s+·\s+修正\s+(\d{1,7})）~~$/;
const LEGACY_SOURCED_RE = /^-\s+\[([^\]·\n]+?)\s+·\s+(\d{2})-(\d{2})\s+(\d{2}):(\d{2})\]\s*(.*)$/;
const SOURCE_RE = /^[^ ·（）\n]+(?:\/[^ ·（）\n]+)?$/;
function stripListMarker(line) {
	return line.replace(/^[-*+]\s+/, "");
}
function canonicalTopicOf(file) {
	const spec = topicSpecOf(fileStemOf(file));
	if (!spec) return null;
	return file === `${spec.id}.md` ? spec.id : null;
}
function parseLineDetail(line, opts) {
	if (line.trim() === "") return "blank";
	if (/^#{1,6}\s+/.test(line)) return "heading";
	if (/^(```|~~~)/.test(line)) return "fence";
	if (/^---+$/.test(line) || /^\*\*\*+$/.test(line)) return "divider";
	const topic = canonicalTopicOf(opts.file);
	const fallbackAt = Number.isFinite(opts.fallbackAt) && opts.fallbackAt > 0 ? opts.fallbackAt : opts.now;
	const base = {
		track: opts.track,
		file: opts.file,
		topic,
		lineIndex: opts.lineIndex,
		canonical: topic !== null
	};
	const tomb = TOMBSTONE_RE.exec(line);
	if (tomb) {
		const parsed = parseFormattedMatch(tomb, {
			...opts,
			base
		});
		if (parsed) return {
			entry: {
				...parsed,
				superseded: true
			},
			origin: "formatted"
		};
	}
	const fresh = NEW_ENTRY_RE.exec(line);
	if (fresh) {
		const parsed = parseFormattedMatch(fresh, {
			...opts,
			base
		});
		if (parsed) return {
			entry: {
				...parsed,
				superseded: false
			},
			origin: "formatted"
		};
	}
	if (opts.acceptLegacy !== false) {
		const legacy = LEGACY_SOURCED_RE.exec(line);
		if (legacy) {
			const at = parseEntryStamp(`${legacy[2]}-${legacy[3]} ${legacy[4]}:${legacy[5]}`, opts.now);
			const source = legacy[1].trim();
			const text = legacy[6].trim();
			if (at !== null && text !== "" && SOURCE_RE.test(source)) return {
				entry: {
					...base,
					level: "P1",
					text,
					source,
					at,
					revisions: 1,
					hash: entryHash(text),
					superseded: false
				},
				origin: "legacy"
			};
		}
	}
	const text = stripListMarker(line).trim();
	return {
		entry: {
			...base,
			level: "P1",
			text,
			source: "手写",
			at: fallbackAt,
			revisions: 1,
			hash: entryHash(text),
			superseded: false
		},
		origin: "compat"
	};
}
function parseFormattedMatch(match, opts) {
	const level = match[1];
	const text = match[2].trim();
	const source = match[3].trim();
	const stamp = `${match[4]}-${match[5]} ${match[6]}:${match[7]}`;
	const revisions = Number(match[8]);
	if (text === "") return null;
	if (!SOURCE_RE.test(source)) return null;
	if (!Number.isInteger(revisions) || revisions < 1 || revisions > 9999999) return null;
	const at = parseEntryStamp(stamp, opts.now);
	if (at === null) return null;
	return {
		...opts.base,
		level,
		text,
		source,
		at,
		revisions,
		hash: entryHash(text)
	};
}
/** 解析整个文件；`## 已作废` 之后的条目一律 `superseded=true`。 */
function parseEntryFile(text, opts) {
	const entries = [];
	const counts = {
		formatted: 0,
		legacySourced: 0,
		compat: 0,
		headings: 0,
		blank: 0
	};
	const lines = text.replace(/\r\n?/g, "\n").split("\n");
	let inSupersededSection = false;
	let supersededHeadingSeen = false;
	for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
		const line = lines[lineIndex];
		const parsed = parseLineDetail(line, {
			...opts,
			lineIndex
		});
		if (parsed === "blank") {
			counts.blank += 1;
			continue;
		}
		if (parsed === "heading") {
			counts.headings += 1;
			if (!supersededHeadingSeen && line.trim() === "## 已作废") {
				inSupersededSection = true;
				supersededHeadingSeen = true;
			}
			continue;
		}
		if (parsed === "fence" || parsed === "divider") continue;
		if (parsed.origin === "formatted") counts.formatted += 1;
		else if (parsed.origin === "legacy") counts.legacySourced += 1;
		else counts.compat += 1;
		entries.push({
			...parsed.entry,
			superseded: parsed.entry.superseded || inSupersededSection
		});
	}
	return {
		entries,
		counts
	};
}
const SOURCE_SUFFIX_RE = /（来源：[^·（）\n]+(?: · \d{2}-\d{2} \d{2}:\d{2} · 修正 \d{1,7})）$/;
function validateDraft(draft) {
	let text = String(draft.text ?? "").replace(/\r\n?/g, "\n");
	if (text.includes("\n")) text = text.replace(/\n+/g, " ");
	text = text.trim();
	if (text === "") return {
		ok: false,
		code: "BAD_TEXT",
		message: "正文不能为空"
	};
	if (text.includes("（来源：") && SOURCE_SUFFIX_RE.test(text)) return {
		ok: false,
		code: "BAD_TEXT",
		message: "正文不能自带来源后缀（来源由系统追加）"
	};
	if (text.length > 500) text = `${text.slice(0, 499)}…`;
	const source = String(draft.source ?? "").trim() || "手写";
	if (!SOURCE_RE.test(source)) return {
		ok: false,
		code: "BAD_TEXT",
		message: `来源不合法：${source}（不能含空格/·/全角括号/换行）`
	};
	const at = Number.isFinite(draft.at) && draft.at > 0 ? draft.at : Date.now();
	return {
		ok: true,
		text,
		source,
		at
	};
}
function evictionOrder(a, b) {
	return levelRankOf(a.level) - levelRankOf(b.level) || a.at - b.at || a.lineIndex - b.lineIndex || (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0);
}
/**
* 目标文件将超 40 条时先淘汰：P2 最旧 → P1 最旧 → P0 不动。
* `entries` 必须是**目标文件**的条目集合（含 tombstone，tombstone 不计数）。
*/
function evictForInsert(entries, incoming, maxPerFile) {
	const active = entries.filter((entry) => !entry.superseded);
	const need = active.length + 1 - maxPerFile;
	if (need <= 0) return {
		ok: true,
		kept: [...entries],
		evicted: []
	};
	const incomingHash = entryHash(String(incoming.text ?? ""));
	const evictable = active.filter((entry) => entry.level !== "P0" && entry.hash !== incomingHash).sort(evictionOrder);
	if (evictable.length < need) return {
		ok: false,
		code: "MEMORY_QUOTA_FULL",
		message: `「${active[0]?.file ?? (incoming.topic ? `${incoming.topic}.md` : "pitfalls.md")}」已有 ${Math.max(active.length, maxPerFile)} 条且全部为 P0（P0 不淘汰）：请先手工删除或降级一条 P0 再写入`
	};
	const gone = new Set(evictable.slice(0, need));
	return {
		ok: true,
		kept: entries.filter((entry) => !gone.has(entry)),
		evicted: evictable.slice(0, need)
	};
}
/** tombstone 审计上限：每文件最多保留最新的 20 个（at 最旧先删，tie hash 升序）。 */
function capTombstones(entries) {
	const byFile = /* @__PURE__ */ new Map();
	for (const entry of entries) {
		if (!entry.superseded) continue;
		const list = byFile.get(entry.file) ?? [];
		list.push(entry);
		byFile.set(entry.file, list);
	}
	const removed = [];
	for (const [file, list] of byFile) {
		if (list.length <= 20) continue;
		const keep = new Set([...list].sort((a, b) => b.at - a.at || (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0)).slice(0, 20));
		for (const entry of list) if (!keep.has(entry)) removed.push(entry);
	}
	if (removed.length === 0) return {
		entries,
		removed
	};
	const gone = new Set(removed);
	return {
		entries: entries.filter((entry) => !gone.has(entry)),
		removed
	};
}
function bestMatch(matches) {
	if (matches.length === 0) return null;
	return [...matches].sort((a, b) => Number(b.canonical) - Number(a.canonical) || b.revisions - a.revisions || b.at - a.at || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0))[0];
}
function sortedFileNames(files) {
	return [...new Set(files)].sort((a, b) => a.localeCompare(b));
}
function upsertEntry(entries, incoming, opts) {
	const validated = validateDraft(incoming);
	if (!validated.ok) return validated;
	const routed = routeTopic({
		track: incoming.track,
		text: validated.text,
		...incoming.topic === void 0 ? {} : { topic: incoming.topic }
	});
	if (!routed.ok) return routed;
	const topic = routed.topic;
	const targetFile = `${topic}.md`;
	const hash = entryHash(validated.text);
	const sameHash = entries.filter((entry) => entry.hash === hash);
	const canonicalMatches = sameHash.filter((entry) => entry.canonical);
	const miscMatch = sameHash.find((entry) => !entry.canonical);
	if (canonicalMatches.length === 0) {
		if (miscMatch) return {
			ok: false,
			code: "MEMORY_READONLY_COLLISION",
			message: `同一正文已存在于只读文件 ${miscMatch.file}；请手工编辑该文件或改写正文`
		};
		const targetEntries = entries.filter((entry) => entry.file === targetFile);
		const evictedResult = evictForInsert(targetEntries, {
			...incoming,
			text: validated.text
		}, opts.maxPerFile);
		if (!evictedResult.ok) return evictedResult;
		const evictedSet = new Set(evictedResult.evicted);
		const keptAll = entries.filter((entry) => !evictedSet.has(entry));
		const created = {
			track: incoming.track,
			file: targetFile,
			topic,
			level: incoming.level,
			text: validated.text,
			source: validated.source,
			at: validated.at,
			revisions: 1,
			lineIndex: targetEntries.length,
			hash,
			canonical: true,
			superseded: false
		};
		const capped = capTombstones([...keptAll, created]);
		return {
			ok: true,
			entries: capped.entries,
			touched: [created],
			evicted: [...evictedResult.evicted, ...capped.removed],
			superseded: [],
			changedFiles: sortedFileNames([targetFile, ...capped.removed.map((entry) => entry.file)]),
			added: 1,
			updated: 0,
			revived: 0
		};
	}
	const old = bestMatch(canonicalMatches);
	if (!old) return {
		ok: false,
		code: "BAD_TEXT",
		message: "正文不能为空"
	};
	if (miscMatch && !canonicalMatches.some((entry) => entry.file === miscMatch.file)) {}
	const keepOldFile = incoming.topic === void 0 || old.file === targetFile;
	const newFile = keepOldFile ? old.file : targetFile;
	const newTopic = keepOldFile ? old.topic : topic;
	const targetEntries = entries.filter((entry) => entry.file === newFile && entry !== old);
	const needEvict = old.superseded || newFile !== old.file;
	let evicted = [];
	let kept = [...entries];
	if (needEvict) {
		if (targetEntries.filter((entry) => !entry.superseded).length >= opts.maxPerFile) {
			const evictedResult = evictForInsert(targetEntries, {
				...incoming,
				text: validated.text
			}, opts.maxPerFile);
			if (!evictedResult.ok) return evictedResult;
			evicted = evictedResult.evicted;
			const gone = new Set(evicted);
			kept = entries.filter((entry) => !gone.has(entry));
		}
	}
	const updated = {
		...old,
		file: newFile,
		topic: newTopic,
		level: maxLevel(old.level, incoming.level),
		text: validated.text,
		source: validated.source,
		at: validated.at,
		revisions: old.revisions + 1,
		hash,
		canonical: true,
		superseded: false
	};
	const capped = capTombstones(kept.map((entry) => entry === old ? updated : entry));
	return {
		ok: true,
		entries: capped.entries,
		touched: [updated],
		evicted: [...evicted, ...capped.removed],
		superseded: [],
		changedFiles: sortedFileNames([
			old.file,
			newFile,
			...evicted.map((entry) => entry.file)
		]),
		added: 0,
		updated: 1,
		revived: old.superseded ? 1 : 0
	};
}
function supersedeEntry(entries, targetText, incoming, opts) {
	const validated = validateDraft(incoming);
	if (!validated.ok) return validated;
	const targetHash = entryHash(String(targetText ?? ""));
	const targetMatches = entries.filter((entry) => entry.hash === targetHash);
	if (targetMatches.length === 0) return {
		ok: false,
		code: "SUPERSEDE_NOT_FOUND",
		message: `没有找到要取代的条目：${String(targetText ?? "").trim().slice(0, 50)}`
	};
	const readonly = targetMatches.find((entry) => !entry.canonical);
	if (readonly) return {
		ok: false,
		code: "SUPERSEDE_LEGACY_READONLY",
		message: `只读文件 ${readonly.file} 的条目不能被 supersede；请手工编辑`
	};
	const activeTargets = targetMatches.filter((entry) => !entry.superseded);
	if (activeTargets.length === 0) return {
		ok: false,
		code: "SUPERSEDE_NOT_FOUND",
		message: "目标已作废，无需再次取代"
	};
	const target = bestMatch(activeTargets);
	if (!target) return {
		ok: false,
		code: "SUPERSEDE_NOT_FOUND",
		message: "目标不存在"
	};
	const routed = routeTopic({
		track: incoming.track,
		text: validated.text,
		...incoming.topic === void 0 ? {} : { topic: incoming.topic }
	});
	if (!routed.ok) return routed;
	const newFile = `${routed.topic}.md`;
	const newHash = entryHash(validated.text);
	const duplicate = entries.find((entry) => entry.hash === newHash && entry !== target);
	if (duplicate) return {
		ok: false,
		code: "SUPERSEDE_DUPLICATE",
		message: `新正文已存在（${duplicate.file}），请直接 upsert 或改写正文`
	};
	const tombstone = {
		...target,
		superseded: true
	};
	let kept = entries.map((entry) => entry === target ? tombstone : entry);
	let evicted = [];
	if (newFile !== target.file) {
		const targetEntries = kept.filter((entry) => entry.file === newFile);
		if (targetEntries.filter((entry) => !entry.superseded).length >= opts.maxPerFile) {
			const evictedResult = evictForInsert(targetEntries, {
				...incoming,
				text: validated.text
			}, opts.maxPerFile);
			if (!evictedResult.ok) return evictedResult;
			evicted = evictedResult.evicted;
			const gone = new Set(evicted);
			kept = kept.filter((entry) => !gone.has(entry));
		}
	}
	const created = {
		track: incoming.track,
		file: newFile,
		topic: routed.topic,
		level: maxLevel(target.level, incoming.level),
		text: validated.text,
		source: validated.source,
		at: validated.at,
		revisions: target.revisions + 1,
		lineIndex: kept.filter((entry) => entry.file === newFile).length,
		hash: newHash,
		canonical: true,
		superseded: false
	};
	const capped = capTombstones([...kept, created]);
	return {
		ok: true,
		entries: capped.entries,
		touched: [created],
		evicted: [...evicted, ...capped.removed],
		superseded: [tombstone],
		changedFiles: sortedFileNames([
			target.file,
			newFile,
			...evicted.map((entry) => entry.file)
		]),
		added: 1,
		updated: 0,
		revived: 0
	};
}
/** 统一编排入口：有 `supersedes` 走取代，否则按 hash upsert。 */
function applyMemoryMutation(entries, draft, opts) {
	if (draft.supersedes !== void 0 && draft.supersedes !== "") return supersedeEntry(entries, draft.supersedes, draft, opts);
	return upsertEntry(entries, draft, opts);
}
// src/host/memory/auto.ts
/** 逐任务行里的任务标题上限。 */
const TASK_TITLE_CHARS = 40;
/** 证据尾部摘要上限。 */
const TAIL_CHARS = 120;
const TERMINAL_STATUSES$1 = ["terminated", "cancelled"];
function text(value) {
	return typeof value === "string" ? value : "";
}
/** 压成单行：标题/证据里出现换行会把 md 结构拆坏（一次 title 注入就能污染整段索引）。 */
function oneLine(value) {
	return text(value).replace(/\s+/g, " ").trim();
}
function clip$2(value, max) {
	if (value.length <= max) return value;
	if (max <= 1) return value.slice(0, Math.max(0, max));
	return `${value.slice(0, max - 1)}…`;
}
function timestampOf(...candidates) {
	for (const value of candidates) if (typeof value === "number" && Number.isFinite(value)) return value;
	return 0;
}
function attemptsOf$1(task) {
	const value = task.attempts;
	return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}
/** 退出码文案：`null` 必须与「非 0」区分（超时不是失败原因，只是证据）。 */
function exitLabelOf(evidence) {
	if (evidence === null || evidence === void 0) return "未记录";
	const code = evidence.exitCode;
	if (code === null) return "null（超时）";
	if (typeof code === "number" && Number.isFinite(code)) return String(code);
	return "未记录";
}
function commandOf$1(evidence) {
	const command = oneLine(evidence?.command);
	return command === "" ? "未记录" : command;
}
function tailOf$1(evidence) {
	return clip$2(oneLine(evidence?.tail), TAIL_CHARS);
}
/**
* 失败判定（三条各自独立命中，任一即算）：
*  1. 任务状态是 `failed`；
*  2. `attempts > 1`（走过返工）；
*  3. 有证据且 `exitCode !== 0`——`null`（超时/被信号杀）同样算失败。
*/
function failureOf(task) {
	const evidence = task.evidence ?? void 0;
	const exitCode = evidence?.exitCode;
	const gateFailed = evidence !== void 0 && (exitCode === null || typeof exitCode === "number" && exitCode !== 0);
	if (task.status !== "failed" && attemptsOf$1(task) <= 1 && !gateFailed) return null;
	return {
		task,
		rework: attemptsOf$1(task),
		command: commandOf$1(evidence),
		exitLabel: exitLabelOf(evidence),
		tail: tailOf$1(evidence)
	};
}
const AUTO_SOURCE = "系统";
/**
* run 终态 → 条目草稿（纯函数，DESIGN §11）。
*
* - 只处理终态；非终态返回 `[]`。
* - 失败证据 → 项目轨 `pitfalls`/P1（没有失败就不产生 pitfalls 草稿，避免「本轮无失败」噪声）。
* - 通过的门禁命令 → 项目轨 `commands`/P2（同 run 内按规范化 hash 去重）。
* - 公共轨：仅当项目失败数 > 0 时写 1 条 `pitfalls`/P1。
* - 自动流程**永不产生 P0**。
*/
function autoEntryDraftsOf(input, now) {
	const status = oneLine(input?.status);
	if (!TERMINAL_STATUSES$1.includes(status)) return [];
	const at = timestampOf(input.finishedAt, input.createdAt, input.plannedAt) || (now ?? Date.now());
	const runId = oneLine(input.runId) === "" ? "?" : oneLine(input.runId);
	const tasks = Array.isArray(input.tasks) ? input.tasks : [];
	const drafts = [];
	const seen = /* @__PURE__ */ new Set();
	let failures = 0;
	for (const task of tasks) {
		const signal = failureOf(task);
		if (signal !== null) {
			failures += 1;
			const title = clip$2(oneLine(task.title) === "" ? "?" : oneLine(task.title), TASK_TITLE_CHARS);
			let text;
			if (signal.command !== "未记录") {
				const tail = signal.tail === "" ? "" : `；输出尾部：${signal.tail}`;
				text = `门禁 \`${signal.command}\` 失败（退出码 ${signal.exitLabel}）${tail}`;
			} else if (oneLine(task.status) === "failed") text = `任务「${title}」失败（${runId}）`;
			else text = `任务「${title}」返工 ${signal.rework} 次（${runId}）`;
			drafts.push({
				track: "project",
				text,
				topic: "pitfalls",
				level: "P1",
				source: AUTO_SOURCE,
				at
			});
		}
		const evidence = task.evidence;
		const command = oneLine(evidence?.command);
		if (evidence !== void 0 && evidence !== null && evidence.exitCode === 0 && command !== "") {
			const text = `已验证命令：${command}`;
			const key = entryHash(text);
			if (!seen.has(key)) {
				seen.add(key);
				drafts.push({
					track: "project",
					text,
					topic: "commands",
					level: "P2",
					source: AUTO_SOURCE,
					at
				});
			}
		}
	}
	if (failures === 0) return drafts;
	const first = tasks.map(failureOf).find((signal) => signal !== null);
	const publicText = first !== void 0 && first.command !== "未记录" ? `门禁 \`${first.command}\` 失败（退出码 ${first.exitLabel}）——先本地重跑确认，再把证据发回成员返工` : "有任务失败——返工前先核对门禁证据，确认失败原因再改";
	drafts.push({
		track: "public",
		text: publicText,
		topic: "pitfalls",
		level: "P1",
		source: AUTO_SOURCE,
		at
	});
	return drafts;
}
// src/host/memory/repo.ts
/**
* 记忆双轨仓库：公共（`<home>/.dsh/auto-team/memory/public`）与项目（`<workspace>/.auto-team/memory`）。
*
* 安全要点（AC-24 的可验证面）：文件名只允许**单段**，拒绝绝对路径、`..`、分隔符与空名。
* 记忆文件是用户可编辑的 md，但「写到哪个路径」不能由用户输入的名字拼出来后直接落盘——
* 否则一次 `../../` 就能把内容写到仓库外。守门函数 safeMemoryName 是纯函数，已被单测覆盖；
* **读 / 写 / 删三条路径都必须先过它**（只守写等于没守：读可以读到仓库外，删可以删到仓库外）。
*
* 写入限额（AC-25）：单任务新增记忆 ≤ MEMORY_LINES_PER_TASK 行，且每行带来源标注
* （角色/任务/时间）——来源标注由纯函数 formatSourcedLine 生成，可被 `node --test` 逐字断言。
*/
const MAX_NAME_LENGTH = 64;
const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** 纯函数：把用户给的记忆文件名收敛成安全单段名；非法返回 null。 */
function safeMemoryName(raw) {
	const name = (raw ?? "").trim();
	if (name === "" || name.length > MAX_NAME_LENGTH) return null;
	if (name.includes("/") || name.includes("\\") || name.includes("\0")) return null;
	if (name === "." || name === "..") return null;
	if (name.startsWith(".")) return null;
	if (!NAME_PATTERN.test(name)) return null;
	return name.endsWith(".md") ? name : `${name}.md`;
}
/** 记忆档 → 目录（由调用方注入两个根，便于单测与跨平台）。 */
function memoryDirOf(track, roots) {
	return track === "public" ? roots.publicDir : roots.projectDir;
}
/** 列出某档下的 md 文件（不存在返回空数组，不抛错——面板首屏不能因目录缺失而红）。 */
function listMemory(track, roots) {
	const dir = memoryDirOf(track, roots);
	if (!existsSync(dir)) return [];
	const out = [];
	for (const entry of readdirSync(dir)) {
		if (!entry.endsWith(".md")) continue;
		const path = `${dir}/${entry}`;
		const stat = statSync(path);
		if (!stat.isFile()) continue;
		out.push({
			track,
			name: entry,
			chars: readFileSync(path, "utf8").length,
			updatedAt: stat.mtimeMs
		});
	}
	return out.sort((a, b) => a.name.localeCompare(b.name));
}
/**
* 目录 → 记忆索引（r13 AC-17：左栏项目页与右栏记忆页**共用**这一份，禁止各写一份扫描）。
*
* token 只能是**估算**：记忆是用户手写的 md，宿主没有 provider 的 tokenizer，
* 因此按 `ceil(chars/2)`（`format.memoryTokenEstimate` 单点）并强制带 `tokenBasis:'estimate'`，
* 界面必须显示 `≈`。这里不返回正文 —— 索引进快照，正文点开时再读（否则每次轮询拖几十 KB）。
*
* 排序：`updatedAt` 倒序（最近改过的在前），同毫秒按文件名稳序，保证快照可复现。
*/
function listMemoryItems(dir, track) {
	if (!existsSync(dir)) return [];
	const out = [];
	for (const entry of readdirSync(dir)) {
		const name = safeMemoryName(entry);
		if (name === null || name !== entry) continue;
		const path = `${dir}/${entry}`;
		let stat;
		let body;
		try {
			stat = statSync(path);
			if (!stat.isFile()) continue;
			body = readFileSync(path, "utf8");
		} catch {
			continue;
		}
		const item = {
			track,
			name,
			title: memoryTitleOf(body, name),
			updatedAt: stat.mtimeMs,
			tokenEstimate: memoryTokenEstimate(body.length),
			tokenBasis: "estimate"
		};
		if (Number.isFinite(stat.birthtimeMs) && stat.birthtimeMs > 0) item.createdAt = stat.birthtimeMs;
		out.push(item);
	}
	return out.sort((a, b) => b.updatedAt - a.updatedAt || a.name.localeCompare(b.name));
}
/**
* 记忆标题：优先正文里的第一个 `# 标题`，否则退化成文件名（去 `.md`）。
*
* 不取正文首行：本项目的记忆首行通常是 `- [pm/t2 · 10-30 14:02] …` 来源标注，
* 拿它当标题会出现一列以「- [」开头的条目，等于没标题。
*/
function memoryTitleOf(body, fileName) {
	for (const line of body.split("\n").slice(0, 20)) {
		const trimmed = line.trim();
		if (trimmed.startsWith("#")) {
			const heading = trimmed.replace(/^#+\s*/, "").trim();
			if (heading !== "") return heading;
		}
	}
	return fileName.replace(/\.md$/i, "");
}
/** 读一条记忆正文；不存在或非法名返回空串（面板显示「暂无内容」而非报错）。 */
function readMemory(track, name, roots) {
	const safe = safeMemoryName(name);
	if (safe === null) return "";
	const path = `${memoryDirOf(track, roots)}/${safe}`;
	return existsSync(path) ? readFileSync(path, "utf8") : "";
}
/** 写一条记忆（自动建目录）。名字非法时返回错误而不是静默丢弃。 */
function writeMemory(track, name, body, roots) {
	const safe = safeMemoryName(name);
	if (safe === null) return {
		ok: false,
		error: `记忆文件名不合法：只允许字母数字与 ._-，且不能含路径分隔符（收到「${name}」）`
	};
	const dir = memoryDirOf(track, roots);
	mkdirSync(dir, { recursive: true });
	writeFileSync(`${dir}/${safe}`, body, "utf8");
	return {
		ok: true,
		name: safe
	};
}
/** 删一条记忆（同样先过 safeMemoryName，否则 `../x.md` 能删到仓库外）。 */
function deleteMemory(track, name, roots) {
	const safe = safeMemoryName(name);
	if (safe === null) return {
		ok: false,
		error: `记忆文件名不合法：「${name}」`
	};
	const path = `${memoryDirOf(track, roots)}/${safe}`;
	if (!existsSync(path)) return {
		ok: false,
		error: `记忆不存在：${safe}`
	};
	rmSync(path);
	return { ok: true };
}
/** 旧流水文件：`run-*.md` / `lessons-*.md`。只读、不参与注入与配额，由「整理」命令提炼。 */
const LEGACY_MEMORY_FILE_RE = /^(?:run-|lessons-).*\.md$/;
function isLegacyMemoryFile(name) {
	return LEGACY_MEMORY_FILE_RE.test(name);
}
/** 文件名 → 主题；只认**本轨**目录里的主题（公共轨没有 ui/domain，`ui.md` 在公共轨算 misc）。 */
function topicOfMemoryFile(track, name) {
	const stem = name.replace(/\.md$/i, "");
	for (const spec of topicCatalogOf(track)) if (spec.id === stem) return spec.id;
	return null;
}
function fileViewOf(track, name, body, updatedAt, createdAt, now) {
	const legacy = isLegacyMemoryFile(name);
	const topic = legacy ? null : topicOfMemoryFile(track, name);
	const parsed = parseEntryFile(body, {
		track,
		file: name,
		now,
		fallbackAt: Number.isFinite(updatedAt) ? updatedAt : now,
		acceptLegacy: true
	});
	const levels = {
		P0: 0,
		P1: 0,
		P2: 0
	};
	let active = 0;
	let superseded = 0;
	for (const entry of parsed.entries) {
		if (entry.superseded) {
			superseded += 1;
			continue;
		}
		active += 1;
		levels[entry.level] += 1;
	}
	const view = {
		track,
		name,
		chars: body.length,
		updatedAt,
		tokenEstimate: memoryTokenEstimate(body.length),
		tokenBasis: "estimate",
		topic,
		canonical: topic !== null,
		readOnly: topic === null,
		legacy,
		entries: parsed.entries.length,
		active,
		superseded,
		levels
	};
	if (createdAt !== void 0) view.createdAt = createdAt;
	return view;
}
/** 读单个文件并解析成条目视图；文件不存在/名字非法返回 null。 */
function readMemoryEntries(track, name, roots, now = Date.now()) {
	const safe = safeMemoryName(name);
	if (safe === null) return null;
	const path = `${memoryDirOf(track, roots)}/${safe}`;
	if (!existsSync(path)) return null;
	let stat;
	let body;
	try {
		stat = statSync(path);
		if (!stat.isFile()) return null;
		body = readFileSync(path, "utf8");
	} catch {
		return null;
	}
	const createdAt = Number.isFinite(stat.birthtimeMs) && stat.birthtimeMs > 0 ? stat.birthtimeMs : void 0;
	return {
		file: fileViewOf(track, safe, body, stat.mtimeMs, createdAt, now),
		parsed: parseEntryFile(body, {
			track,
			file: safe,
			now,
			fallbackAt: stat.mtimeMs,
			acceptLegacy: true
		}),
		body
	};
}
/**
* 目录 → `MemoryFileView[]`。默认**不含 legacy**（旧流水只计入 legacyFileCount），
* canonical 按主题目录顺序、misc 按文件名——界面顺序与主题目录一致。
*/
function listMemoryViews(track, roots, opts) {
	const now = opts?.now ?? Date.now();
	const dir = memoryDirOf(track, roots);
	if (!existsSync(dir)) return [];
	const catalog = topicCatalogOf(track);
	const views = [];
	for (const entry of readdirSync(dir)) {
		const safe = safeMemoryName(entry);
		if (safe === null || safe !== entry) continue;
		if (!opts?.includeLegacy && isLegacyMemoryFile(entry)) continue;
		const detail = readMemoryEntries(track, entry, roots, now);
		if (detail === null) continue;
		views.push(detail.file);
	}
	const orderOf = (view) => {
		if (view.topic === null) return catalog.length;
		const index = catalog.findIndex((spec) => spec.id === view.topic);
		return index === -1 ? catalog.length : index;
	};
	return views.sort((a, b) => orderOf(a) - orderOf(b) || (a.topic === null ? a.name.localeCompare(b.name) : 0));
}
/** 重写一个 canonical 主题文件（条目级写入唯一落盘点）。misc/legacy 不走这里。 */
function writeMemoryFile(track, name, entries, roots) {
	const safe = safeMemoryName(name);
	if (safe === null) return {
		ok: false,
		error: `记忆文件名不合法：「${name}」`
	};
	const topic = topicOfMemoryFile(track, safe);
	if (topic === null) return {
		ok: false,
		error: `不是 ${track === "project" ? "项目" : "公共"}轨的主题文件，不能按条目重写：${safe}`
	};
	const dir = memoryDirOf(track, roots);
	mkdirSync(dir, { recursive: true });
	writeFileSync(`${dir}/${safe}`, renderEntryFile(topic, entries), "utf8");
	return {
		ok: true,
		name: safe
	};
}
/** 单轨配额统计（§8.2）：只算 canonical，不含 misc/legacy。 */
function quotaOf(track, views) {
	const canonical = views.filter((view) => view.canonical && !view.legacy);
	const maxFiles = track === "project" ? 8 : 6;
	const nearLimit = maxFiles - 1;
	const nearEntryLimit = 36;
	let totalEntries = 0;
	const nearFullFiles = [];
	const fullFiles = [];
	for (const view of canonical) {
		totalEntries += view.active;
		if (view.active >= 40) fullFiles.push(view.name);
		else if (view.active >= nearEntryLimit) nearFullFiles.push(view.name);
	}
	nearFullFiles.sort((a, b) => a.localeCompare(b));
	fullFiles.sort((a, b) => a.localeCompare(b));
	return {
		track,
		files: canonical.length,
		maxFiles,
		totalEntries,
		maxEntriesPerFile: 40,
		nearFiles: canonical.length >= nearLimit,
		overFiles: canonical.length > maxFiles,
		nearFullFiles,
		fullFiles
	};
}
// src/host/memory/curate.ts
/**
* 「整理旧流水」：把旧 `run-*.md` / `lessons-*.md` 里的失败证据**只追加**地提炼进
* 同轨 `pitfalls.md`（r23）。
*
* 纪律（DESIGN §12.6）：
*  - 只补不改：不改源文件、不提升已有条目 revision、不删除、不 supersede、不淘汰；
*  - 幂等：第二次运行 `added=0`，目标文件连字节都不变；
*  - dry-run 零写入（连目录都不创建）；
*  - 目标满 40 只报 `skippedFull`，不触发淘汰；
*  - 旧流水只有这里读，注入链路永远不读。
*/
const PROJECT_LEGACY_RE = /^run-.*\.md$/;
const PUBLIC_LEGACY_RE = /^lessons-.*\.md$/;
const TARGET_NAME = "pitfalls.md";
function fold(text) {
	return (text ?? "").replace(/\s+/g, " ").trim();
}
function clip$1(text, max) {
	if (text.length <= max) return text;
	if (max <= 1) return text.slice(0, Math.max(0, max));
	return `${text.slice(0, max - 1)}…`;
}
/**
* 从一个旧流水文件里提取失败证据（纯函数，只读不改）。
*
* 项目 `run-*.md`：优先 `## 失败与教训` 段里的 `- ` 行；没有该段/没有 bullet 时
* 退化扫描 `- <task> [failed|failed?] <title>` 行。公共 `lessons-*.md`：取
* `- 失败模式：` / `- 可复用提示：` 行并去前缀。
*/
function extractLegacyLessons(text, opts) {
	const lines = (text ?? "").split("\n");
	const out = [];
	if (opts.track === "project") {
		let start = -1;
		for (let index = 0; index < lines.length; index += 1) if (lines[index].trim() === "## 失败与教训") {
			start = index + 1;
			break;
		}
		if (start >= 0) for (let index = start; index < lines.length; index += 1) {
			const line = lines[index];
			if (line.trim().startsWith("## ")) break;
			const match = /^-\s+(.*)$/.exec(line);
			if (match !== null) out.push(match[1]);
		}
		if (out.length === 0) for (const line of lines) {
			const match = /^-\s+(\S+)\s+\[(failed|failed\?)\]\s+(.+)$/.exec(line);
			if (match !== null) out.push(`任务「${match[3]}」失败（${match[1]}）`);
		}
	} else for (const line of lines) {
		const match = /^-\s+(?:失败模式|可复用提示)：(.*)$/.exec(line);
		if (match !== null) out.push(match[1]);
	}
	const seen = /* @__PURE__ */ new Set();
	const cleaned = [];
	for (const raw of out) {
		const candidate = clip$1(fold(raw), 500);
		if (candidate === "") continue;
		const key = normalizeEntryText(candidate);
		if (seen.has(key)) continue;
		seen.add(key);
		cleaned.push(candidate);
	}
	return cleaned;
}
function emptyReport(track, dryRun, at, warning) {
	return {
		ok: false,
		track,
		dryRun,
		at,
		scannedFiles: 0,
		legacyFiles: [],
		extracted: 0,
		added: 0,
		skippedExisting: 0,
		skippedFull: 0,
		skippedInvalid: 0,
		target: {
			name: TARGET_NAME,
			before: 0,
			after: 0
		},
		warnings: [warning]
	};
}
/**
* 执行整理：读旧流水 → 去重 → 只跳过已存在/已满 → 一次写 `pitfalls.md`。
*
* 目录不存在时 `ok:false` 且不创建目录；除此之外 `ok` 恒为 true（单文件读不了只是 warning）。
*/
function curateMemory(input) {
	const now = typeof input.now === "number" && Number.isFinite(input.now) ? input.now : Date.now();
	const track = input.track;
	const dir = memoryDirOf(track, input.roots);
	if (!existsSync(dir)) return emptyReport(track, input.dryRun, now, `记忆目录不存在：${dir}`);
	let isDir = false;
	try {
		isDir = statSync(dir).isDirectory();
	} catch {
		isDir = false;
	}
	if (!isDir) return emptyReport(track, input.dryRun, now, `不是目录：${dir}`);
	const legacyRe = track === "project" ? PROJECT_LEGACY_RE : PUBLIC_LEGACY_RE;
	let names;
	try {
		names = readdirSync(dir).filter((name) => name !== TARGET_NAME && legacyRe.test(name)).sort((a, b) => a.localeCompare(b));
	} catch {
		return emptyReport(track, input.dryRun, now, `记忆目录不可读：${dir}`);
	}
	const targetPath = `${dir}/${TARGET_NAME}`;
	const targetParsed = parseEntryFile(existsSync(targetPath) ? readFileSync(targetPath, "utf8") : "", {
		track,
		file: TARGET_NAME,
		now,
		fallbackAt: now,
		acceptLegacy: true
	});
	const knownHashes = new Set(targetParsed.entries.map((entry) => entry.hash));
	const activeEntries = targetParsed.entries.filter((entry) => !entry.superseded);
	const warnings = [];
	const legacyFiles = [];
	const candidates = [];
	const seen = /* @__PURE__ */ new Set();
	let skippedInvalid = 0;
	for (const name of names) {
		const path = `${dir}/${name}`;
		let body;
		let mtime = now;
		try {
			const stat = statSync(path);
			if (!stat.isFile()) {
				warnings.push(`跳过不可读条目：${name}（不是文件）`);
				skippedInvalid += 1;
				continue;
			}
			body = readFileSync(path, "utf8");
			mtime = Number.isFinite(stat.mtimeMs) ? stat.mtimeMs : now;
		} catch {
			warnings.push(`跳过不可读文件：${name}`);
			skippedInvalid += 1;
			continue;
		}
		const lessons = extractLegacyLessons(body, {
			track,
			file: name
		});
		if (lessons.length === 0) {
			warnings.push(`没有可提炼的失败证据：${name}`);
			skippedInvalid += 1;
			continue;
		}
		legacyFiles.push(name);
		for (const lesson of lessons) {
			const key = normalizeEntryText(lesson);
			if (seen.has(key)) continue;
			seen.add(key);
			candidates.push({
				text: lesson,
				at: mtime,
				hash: entryHash(lesson)
			});
		}
	}
	const pending = [];
	let skippedExisting = 0;
	let skippedFull = 0;
	for (const candidate of candidates) {
		if (knownHashes.has(candidate.hash)) {
			skippedExisting += 1;
			continue;
		}
		if (activeEntries.length + pending.length >= 40) {
			skippedFull += 1;
			continue;
		}
		pending.push(candidate);
	}
	const before = activeEntries.length;
	const report = {
		ok: true,
		track,
		dryRun: input.dryRun,
		at: now,
		scannedFiles: names.length,
		legacyFiles,
		extracted: candidates.length,
		added: pending.length,
		skippedExisting,
		skippedFull,
		skippedInvalid,
		target: {
			name: TARGET_NAME,
			before,
			after: before + pending.length
		},
		warnings
	};
	if (input.dryRun || pending.length === 0) return report;
	const created = pending.map((candidate, index) => ({
		track,
		file: TARGET_NAME,
		topic: "pitfalls",
		level: "P1",
		text: candidate.text,
		source: "系统",
		at: candidate.at,
		revisions: 1,
		lineIndex: activeEntries.length + index,
		hash: candidate.hash,
		canonical: true,
		superseded: false
	}));
	const written = writeMemoryFile(track, TARGET_NAME, [...targetParsed.entries, ...created], input.roots);
	if (!written.ok) return {
		...report,
		ok: false,
		added: 0,
		target: {
			name: TARGET_NAME,
			before,
			after: before
		},
		warnings: [...warnings, written.error]
	};
	return report;
}
// src/host/memory/inject.ts
/** 单条内联项里的标题上限。 */
const TITLE_MAX = 40;
/** 单条内联项里的摘要上限。 */
const SUMMARY_MAX = 60;
/** 尾行预留（含分隔用两个换行）。 */
const TAIL_RESERVE = 160;
/** 尾行最多列几个 ID。 */
const TAIL_MAX_IDS = 3;
/** 索引块的说明行（只在有条目时出现）。 */
const ENTRIES_HEADER = "团队记忆索引（按 ID 用 auto_team_memory expand 展开全文）：";
const TRACK_LABEL = {
	project: "项目记忆",
	public: "公共记忆"
};
/** 抽关键词：英文按词、中文按 2 字滑窗（够用且不依赖分词库）。 */
function keywords(goal) {
	const source = (goal ?? "").toLowerCase();
	const latin = source.match(/[a-z][a-z0-9_-]{2,}/g) ?? [];
	const cjkRuns = source.match(/[\u4e00-\u9fa5]{2,}/g) ?? [];
	const cjk = [];
	for (const run of cjkRuns) for (let index = 0; index + 2 <= run.length; index += 1) cjk.push(run.slice(index, index + 2));
	return [.../* @__PURE__ */ new Set([...latin, ...cjk])];
}
function countOccurrences(haystack, needle) {
	if (needle === "") return 0;
	let total = 0;
	let from = 0;
	for (;;) {
		const at = haystack.indexOf(needle, from);
		if (at < 0) return total;
		total += 1;
		from = at + needle.length;
	}
}
/** 单行收敛：折叠空白 + 超长截断加省略号。 */
function clip(text, max) {
	const one = (text ?? "").replace(/\s+/g, " ").trim();
	if (max <= 0) return "";
	if (one.length <= max) return one;
	return `${one.slice(0, Math.max(0, max - 1))}…`;
}
function topicTitleOf(topic) {
	if (topic === null) return "";
	return topicSpecOf(topic)?.title ?? "";
}
/** 相关度：goal 关键词在「主题标题 + 条目正文」里的命中次数。 */
function entryRelevance(goal, entry) {
	const words = keywords(goal);
	if (words.length === 0) return 0;
	const haystack = `${topicTitleOf(entry.topic)}\n${entry.text}`.toLowerCase();
	return words.reduce((sum, word) => sum + countOccurrences(haystack, word), 0);
}
function dedupe(candidates) {
	const best = /* @__PURE__ */ new Map();
	for (const entry of candidates) {
		if (entry.superseded) continue;
		const key = `${entry.track}\u0000${entry.hash}`;
		const current = best.get(key);
		if (current === void 0 || preferEntry(entry, current)) best.set(key, entry);
	}
	return [...best.values()];
}
/** 同 (track,hash) 的两条谁留下：canonical > revisions 大 > at 新 > 文件名字典序小。 */
function preferEntry(a, b) {
	if (a.canonical !== b.canonical) return a.canonical;
	if (a.revisions !== b.revisions) return a.revisions > b.revisions;
	if (a.at !== b.at) return a.at > b.at;
	return a.file.localeCompare(b.file) < 0;
}
/** 排序（§9.2 硬规则）。 */
function rank(goal, candidates) {
	return dedupe(candidates).map((entry) => ({
		entry,
		relevance: entryRelevance(goal, entry)
	})).sort((a, b) => levelRankOf(b.entry.level) - levelRankOf(a.entry.level) || b.relevance - a.relevance || trackRank(a.entry.track) - trackRank(b.entry.track) || b.entry.at - a.entry.at || (a.entry.topic ?? "").localeCompare(b.entry.topic ?? "") || a.entry.hash.localeCompare(b.entry.hash));
}
function trackRank(track) {
	return track === "project" ? 0 : 1;
}
function inlineNameOf(entry) {
	return `${fileStemOf(entry.file)}#${entry.hash.slice(0, 12)}`;
}
function idOf(entry) {
	return entryIdOf(entry.track, fileStemOf(entry.file), entry.text);
}
/** 同 track 其他活动条目 ID（按已排序列表顺序，最多 relatedMax 个；不含自己）。 */
function relatedOf$1(ranked, index, relatedMax) {
	if (relatedMax <= 0) return [];
	const self = ranked[index].entry;
	const out = [];
	for (let cursor = 0; cursor < ranked.length && out.length < relatedMax; cursor += 1) {
		if (cursor === index) continue;
		const other = ranked[cursor].entry;
		if (other.track !== self.track) continue;
		out.push(idOf(other));
	}
	return out;
}
function summaryOf(entry) {
	return clip(`来源：${entry.source} · ${formatEntryStamp(entry.at)} · 修正 ${entry.revisions}`, SUMMARY_MAX);
}
/** 把一条条目压成一行内联索引（保证 `line.length <= itemMax`）。 */
function packOne(ranked, index, itemMax, relatedMax) {
	const entry = ranked[index].entry;
	const id = idOf(entry);
	const name = inlineNameOf(entry);
	const title = clip(`${entry.level} ${entry.text}`, TITLE_MAX);
	const summary = summaryOf(entry);
	let related = relatedOf$1(ranked, index, relatedMax);
	const build = (summaryText, relatedIds) => {
		const head = summaryText === "" ? `${id} · ${TRACK_LABEL[entry.track]} · ${title}` : `${id} · ${TRACK_LABEL[entry.track]} · ${title} — ${summaryText}`;
		return relatedIds.length === 0 ? head : `${head} ⇄ ${relatedIds.join(", ")}`;
	};
	let line = build(summary, related);
	if (line.length > itemMax && related.length > 1) {
		related = related.slice(0, 1);
		line = build(summary, related);
	}
	if (line.length > itemMax) {
		const room = itemMax - build("", related).length - (summary === "" ? 0 : 3);
		line = build(clip(summary, Math.min(SUMMARY_MAX, Math.max(0, room))), related);
	}
	if (line.length > itemMax) line = `${line.slice(0, Math.max(0, itemMax - 1))}…`;
	return {
		entry: {
			id,
			track: entry.track,
			name,
			title,
			summary,
			related,
			chars: line.length,
			level: entry.level,
			revisions: entry.revisions,
			source: entry.source,
			at: entry.at
		},
		line
	};
}
/** 在 limit 字符内拼装索引块（不含尾行）。 */
function compose(ranked, limit, itemMax, relatedMax) {
	const all = ranked.map((_, index) => packOne(ranked, index, itemMax, relatedMax));
	const lines = [];
	const entries = [];
	const omitted = [];
	let used = 0;
	for (const item of all) {
		const prefix = entries.length === 0 ? 45 : 1;
		if (used + prefix + item.line.length <= limit) {
			used += prefix + item.line.length;
			lines.push(item.line);
			entries.push(item.entry);
			continue;
		}
		omitted.push(item.entry);
	}
	if (entries.length === 0) return {
		text: "",
		entries,
		omitted
	};
	return {
		text: `${ENTRIES_HEADER}\n${lines.join("\n")}`,
		entries,
		omitted
	};
}
/** 尾行：「另有 N 条未内联（可按 ID 展开）：id1, id2, id3」；放不下就只给数量。 */
function tailOf(omitted, used, budget) {
	if (omitted.length === 0) return "";
	const count = `另有 ${omitted.length} 条未内联（可按 ID 展开）`;
	const ids = omitted.map((entry) => entry.id);
	for (let take = Math.min(TAIL_MAX_IDS, ids.length); take >= 1; take -= 1) {
		const line = `${count}：${ids.slice(0, take).join(", ")}`;
		if (used + 2 + line.length <= budget) return line;
	}
	return used + 2 + count.length <= budget ? count : "";
}
/**
* 条目级内联索引主入口。
*
* budget<=0 或候选全空时返回空文本且 truncated=false；任何输入下 `chars === text.length ≤ budget`。
*/
function selectMemoryEntries(goal, candidates, budget) {
	const itemMax = Math.max(1, 200);
	const relatedMax = Math.max(0, 3);
	const safeBudget = Math.max(0, budget);
	const ranked = rank(goal, candidates);
	if (safeBudget <= 0 || ranked.length === 0) return {
		text: "",
		entries: [],
		omitted: [],
		chars: 0,
		budget: safeBudget,
		truncated: false
	};
	const full = compose(ranked, safeBudget, itemMax, relatedMax);
	if (full.omitted.length === 0) return {
		text: full.text,
		entries: full.entries,
		omitted: [],
		chars: full.text.length,
		budget: safeBudget,
		truncated: false
	};
	const trimmed = compose(ranked, Math.max(0, safeBudget - TAIL_RESERVE), itemMax, relatedMax);
	const chosen = trimmed.entries.length > 0 ? trimmed : full;
	const tail = tailOf(chosen.omitted, chosen.text.length, safeBudget);
	const text = tail === "" ? chosen.text : chosen.text === "" ? tail : `${chosen.text}\n\n${tail}`;
	return {
		text,
		entries: chosen.entries,
		omitted: chosen.omitted,
		chars: text.length,
		budget: safeBudget,
		truncated: chosen.omitted.length > 0
	};
}
// src/host/memory/locate.ts
/**
* 项目记忆落点的**唯一**解析点（r22）。
*
* 背景（真实缺陷）：`apply()` 在宿主启动时只跑一次，那时 `ctx.agents` / `workspaceRegistry`
* 都还没就绪，`options.workspace ?? process.cwd()` 拿到的是**宿主 profile 目录**。
* 旧实现把这一刻的 workspace 算成 `memoryRoots.projectDir` 并在闭包里定格，于是所有 run 的
* 项目记忆都写进 `~/.dsh/profiles/<profile>/.auto-team/memory`，真正的
* `<repo>/.auto-team/memory` 永远不存在（用户报「已在使用的项目都没沉淀下记忆」）。
*
* 本模块只做纯计算：调用方每次要读写记忆时，把「这一次的 workspace」传进来重新解析，
* 不在 apply 时刻定格。解析不到可用 workspace 时**明确退化**到装配目录并给出可读原因，
* 由快照/工具/面板显示 —— 不允许静默写错位置。
*/
/**
* 可用的项目工作区判定：**必须是绝对路径**。
*
* 历史 run 的 `state.project` 里既有真实绝对路径，也有 r13 时代的 basename
* （`dsh-auto-team`）——basename 相对当前进程 cwd 解析会写成另一个目录，必须当不可用。
*/
function usableWorkspaceOf(workspace) {
	if (typeof workspace !== "string") return void 0;
	const trimmed = workspace.trim();
	if (trimmed === "" || !isAbsolute(trimmed)) return void 0;
	const normalized = normalizeWorkspace(trimmed);
	return normalized === "/" ? normalized : normalized.replace(/\/+$/, "");
}
/** 解析本次读写的记忆根；`workspace` 缺失/非绝对路径时退化到 `fallbackProjectDir`。 */
function memoryLocationOf(input) {
	const workspace = usableWorkspaceOf(input.workspace);
	if (workspace !== void 0) {
		const projectDir = projectMemoryDir(workspace);
		return {
			roots: {
				publicDir: input.publicDir,
				projectDir
			},
			projectDir,
			workspace,
			degraded: false
		};
	}
	const projectDir = input.fallbackProjectDir;
	const who = (input.origin ?? "").trim();
	const subject = who === "" ? "本次" : who;
	return {
		roots: {
			publicDir: input.publicDir,
			projectDir
		},
		projectDir,
		degraded: true,
		degradeReason: `未能解析${subject}的项目工作区（宿主未提供会话 cwd，工作区注册表也没有命中）；项目记忆暂时退化到装配目录 ${projectDir}，不会写进具体项目的 .auto-team/memory。`
	};
}
/** 合法的条目来源串（entries.ts 的 SOURCE_RE 允许 `a/b`；entries.ts 零改动）。 */
const PROMOTE_SOURCE = "系统/晋升";
const PROMOTE_LEDGER_FILE = ".promote-ledger.json";
const GATE_COMMAND_MAX_CHARS = 200;
const TEST_NAME_MAX_CHARS = 120;
const PROMOTE_DEFAULT_MAX_PER_FILE = 40;
const META_SEEN_MAX = 4;
/** TAP / spec 报告里不代表具体用例的汇总词。 */
const SUMMARY_TEST_NAMES = /* @__PURE__ */ new Set([
	"tests",
	"pass",
	"fail",
	"canceled",
	"skipped",
	"todo",
	"duration_ms"
]);
const TAP_FAIL_RE = /^not ok \d+ - (.+?)(?:\s+#\s+\w+)?$/m;
const SPEC_FAIL_RE = /^\s*✖\s+(.+?)(?:\s+\(\d+(?:\.\d+)?\s?m?s\))?$/m;
function pad2(value) {
	return value < 10 ? `0${value}` : String(value);
}
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** 严格 `YYYY-MM-DD` 且是真实存在的日历日（拒 2026-02-30 / 2026-13-01）。 */
function isValidPromoteDate(value) {
	if (typeof value !== "string" || !DATE_RE.test(value)) return false;
	const parts = value.split("-").map(Number);
	const year = parts[0];
	const month = parts[1];
	const day = parts[2];
	const utc = new Date(Date.UTC(year, month - 1, day));
	return utc.getUTCFullYear() === year && utc.getUTCMonth() === month - 1 && utc.getUTCDate() === day;
}
/** 两个 `YYYY-MM-DD` 的日历天数差（UTC 解析，DST 安全）；非法日期返回 NaN。 */
function dayDiff(fromDate, toDate) {
	if (!isValidPromoteDate(fromDate) || !isValidPromoteDate(toDate)) return NaN;
	const toUtc = (value) => {
		const parts = value.split("-").map(Number);
		return Date.UTC(parts[0], parts[1] - 1, parts[2]);
	};
	return Math.round((toUtc(toDate) - toUtc(fromDate)) / 864e5);
}
/** 宿主本地时区 `YYYY-MM-DD`；非法时间回落到当前时刻。 */
function localDateOf(at) {
	const date = new Date(Number.isFinite(at) ? at : Date.now());
	return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}
/** 去换行、把尾注分隔符 `｜` `〕` `〔` 换成空格、折叠空白、trim。 */
function cleanField(raw) {
	return String(raw ?? "").replace(/[\r\n]+/g, " ").replace(/[｜〕〔]/g, " ").replace(/\s+/g, " ").trim();
}
/** 清洗 + 硬截断到 `max` 字符（不追加省略号）。 */
function clipField(raw, max) {
	const clean = cleanField(raw);
	return clean.length > max ? clean.slice(0, max) : clean;
}
/** 合法日期去重升序；`maxTail` 给定则只保留最近的 maxTail 个。 */
function cleanDates(raw, maxTail) {
	if (!Array.isArray(raw)) return [];
	const unique = /* @__PURE__ */ new Set();
	for (const item of raw) if (typeof item === "string") {
		const value = item.trim();
		if (isValidPromoteDate(value)) unique.add(value);
	}
	const sorted = [...unique].sort();
	return maxTail !== void 0 && sorted.length > maxTail ? sorted.slice(-maxTail) : sorted;
}
/**
* 门禁命令归一（按序）：
* 1. NFKC + trim；2. 去行首 `cd … &&` 前缀；3. `pnpm run <script>` → `pnpm <script>`；
* 4. 折叠空白、trim、去末尾 `;` / `&&`；5. 硬截 200 字符（不追加 `…` 标记）。
*/
function normalizeGateCommand(raw) {
	let out = String(raw ?? "").normalize("NFKC").trim();
	if (out === "") return "";
	out = out.replace(/^(?:cd\s+[^&|;]+?&&\s*)+/, "");
	out = out.replace(/\bpnpm\s+run\s+([^\s;&|]+)/g, "pnpm $1");
	out = out.replace(/\s+/g, " ").trim();
	for (;;) {
		const next = out.replace(/(?:&&|;)\s*$/, "").trim();
		if (next === out) break;
		out = next;
	}
	if (out.length > GATE_COMMAND_MAX_CHARS) out = out.slice(0, GATE_COMMAND_MAX_CHARS).trimEnd();
	return out;
}
function pickTestName(tail) {
	const pick = (pattern) => {
		const global = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
		for (const match of tail.matchAll(global)) {
			const name = (match[1] ?? "").trim();
			if (name === "") continue;
			if (SUMMARY_TEST_NAMES.has(name.toLowerCase())) continue;
			return name.length > TEST_NAME_MAX_CHARS ? name.slice(0, TEST_NAME_MAX_CHARS) : name;
		}
	};
	return pick(TAP_FAIL_RE) ?? pick(SPEC_FAIL_RE);
}
/**
* 归一失败信号：`exitCode === 0` → null；命令归一后为空 → null；
* `exitCode` 既不是 0 数字也不是 null（缺字段/NaN）→ null（非法证据不算失败）。
*/
function failureSignalOf(ev) {
	if (!ev || typeof ev !== "object") return null;
	const exitCode = ev.exitCode;
	if (exitCode === 0) return null;
	if (exitCode !== null && (typeof exitCode !== "number" || !Number.isFinite(exitCode))) return null;
	const command = normalizeGateCommand(typeof ev.command === "string" ? ev.command : "");
	if (command === "") return null;
	const tail = typeof ev.tail === "string" ? ev.tail : "";
	const testName = pickTestName(tail);
	let errorClass;
	if (testName !== void 0) errorClass = "test-failed";
	else if (exitCode === null && /timed?\s?out|超时/i.test(tail)) errorClass = "timeout";
	else if (exitCode === null) errorClass = "signal";
	else if (/AssertionError|Assertion failed|expected .* received/i.test(tail)) errorClass = "assertion";
	else if (/(TypeError|ReferenceError|SyntaxError|RangeError)\b/.test(tail)) errorClass = "exception";
	else if (/ENOENT|command not found|No such file or directory/i.test(tail)) errorClass = "env-missing";
	else if (/(?:^|\W)(?:FAIL|failed|error)(?:\W|$)/i.test(tail)) errorClass = "command-failed";
	else errorClass = "exit-nonzero";
	const signal = {
		fingerprint: "",
		command,
		errorClass
	};
	if (testName !== void 0) signal.testName = testName;
	signal.fingerprint = fingerprintOf(signal);
	return signal;
}
/** sha256('r72:v1\n' + normalizedCommand + '\n' + errorClass + '\n' + (testName ?? '')).slice(0, 16)。 */
function fingerprintOf(s) {
	const command = normalizeGateCommand(typeof s?.command === "string" ? s.command : "");
	const errorClass = typeof s?.errorClass === "string" ? s.errorClass : "";
	const testName = typeof s?.testName === "string" ? s.testName : "";
	return createHash("sha256").update(`r72:v1\n${command}\n${errorClass}\n${testName}`).digest("hex").slice(0, 16);
}
const TAIL_PREFIX = "〔晋 ";
const TAIL_KEYS = /* @__PURE__ */ new Set([
	"fp",
	"类",
	"测",
	"见",
	"共",
	"证",
	"命令",
	"归",
	"态",
	"收"
]);
/**
* 编码条目正文尾注：`〔晋 fp=…｜类=…｜[测=…｜]见=…｜共=N天｜证=runId/taskId｜命令=…｜归=…｜态=…｜收=…〕`。
* 固定字段顺序；值清洗 + 逐字段截断；产出 ≤ 280 字符。
*/
function encodePromoteTail(meta) {
	const m = meta && typeof meta === "object" ? meta : {};
	const fingerprint = clipField(m.fingerprint, 16);
	const errorClass = clipField(m.errorClass, 16);
	const testName = clipField(m.testName, 32);
	const seen = cleanDates(m.seen, META_SEEN_MAX);
	const seenRaw = Number(m.seenCount);
	const seenCount = Math.max(seen.length, Number.isFinite(seenRaw) ? Math.min(Math.max(0, Math.floor(seenRaw)), 99999) : seen.length);
	const runId = clipField(m.runId, 16);
	const taskId = clipField(m.taskId, 12);
	const command = clipField(m.command, 48);
	const regression = clipField(m.regression, 32) || "无";
	const state = m.state === "reclaimed" ? "reclaimed" : "active";
	const reclaimedRaw = typeof m.reclaimedAt === "string" ? m.reclaimedAt.trim() : "";
	const reclaimedAt = state === "reclaimed" && isValidPromoteDate(reclaimedRaw) ? reclaimedRaw : "-";
	const fields = [
		`fp=${fingerprint}`,
		`类=${errorClass}`,
		...testName === "" ? [] : [`测=${testName}`],
		`见=${seen.join(",")}`,
		`共=${seenCount}天`,
		`证=${runId}/${taskId}`,
		`命令=${command}`,
		`归=${regression}`,
		`态=${state}`,
		`收=${reclaimedAt}`
	];
	const tail = `${TAIL_PREFIX}${fields.join("｜")}〕`;
	if (tail.length > 280) return `${tail.slice(0, 279)}〕`;
	return tail;
}
/**
* 解析条目正文尾注：从右端反向找 `〔晋 `，必须以 `〕` 结尾，字段 key 全部可识别且无重复。
* 任何不合法（旧条目、手写、被截断、缺字段、坏日期）都返回 null —— 调用方一律当未托管。
*/
function decodePromoteTail(text) {
	if (typeof text !== "string") return null;
	const trimmed = text.trimEnd();
	if (!trimmed.endsWith("〕")) return null;
	const start = trimmed.lastIndexOf(TAIL_PREFIX);
	if (start < 0) return null;
	const tail = trimmed.slice(start);
	if (tail.indexOf("〕") !== tail.length - 1) return null;
	const inner = tail.slice(3, -1);
	if (inner === "") return null;
	const fields = /* @__PURE__ */ new Map();
	for (const part of inner.split("｜")) {
		const eq = part.indexOf("=");
		if (eq <= 0) return null;
		const key = part.slice(0, eq);
		if (!TAIL_KEYS.has(key) || fields.has(key)) return null;
		fields.set(key, part.slice(eq + 1));
	}
	for (const required of [
		"fp",
		"类",
		"见",
		"共",
		"证",
		"命令",
		"归",
		"态",
		"收"
	]) if (!fields.has(required)) return null;
	const fingerprint = fields.get("fp") ?? "";
	const errorClass = fields.get("类") ?? "";
	const command = fields.get("命令") ?? "";
	if (fingerprint === "" || errorClass === "" || command === "") return null;
	const seen = cleanDates((fields.get("见") ?? "").split(","), META_SEEN_MAX);
	if (seen.length === 0) return null;
	const countMatch = /^(\d{1,6})天$/.exec(fields.get("共") ?? "");
	if (!countMatch) return null;
	const seenCount = Math.max(Number(countMatch[1]), seen.length);
	const evidence = fields.get("证") ?? "";
	const slash = evidence.indexOf("/");
	if (slash < 0) return null;
	const runId = evidence.slice(0, slash);
	const taskId = evidence.slice(slash + 1);
	if (runId === "" || taskId === "") return null;
	const stateRaw = fields.get("态") ?? "";
	if (stateRaw !== "active" && stateRaw !== "reclaimed") return null;
	const state = stateRaw;
	const reclaimedRaw = fields.get("收") ?? "-";
	if (reclaimedRaw !== "-" && !isValidPromoteDate(reclaimedRaw)) return null;
	const regressionRaw = fields.get("归") ?? "无";
	const rule = trimmed.slice(0, start).trimEnd();
	const meta = {
		fingerprint,
		errorClass,
		seen,
		seenCount,
		runId,
		taskId,
		command,
		state
	};
	const testName = fields.get("测");
	if (testName !== void 0 && testName !== "") meta.testName = testName;
	if (regressionRaw !== "" && regressionRaw !== "无") meta.regression = regressionRaw;
	if (state === "reclaimed" && reclaimedRaw !== "-") meta.reclaimedAt = reclaimedRaw;
	return {
		rule,
		meta
	};
}
/** 由 meta 生成规则正文（≤ 219 字符模板；实际模板最坏 < 150 字符）。 */
function promotedRuleOf(meta) {
	const command = clipField(meta?.command, 48) || "-";
	const errorClass = clipField(meta?.errorClass, 16) || "-";
	const testName = clipField(meta?.testName, 32);
	const seenRaw = Number(meta?.seenCount);
	const fallbackDays = Array.isArray(meta?.seen) ? Math.max(1, cleanDates(meta.seen).length) : 1;
	const days = Number.isFinite(seenRaw) && seenRaw >= 1 ? Math.floor(seenRaw) : fallbackDays;
	return `门禁 \`${command}\` 反复失败（${testName === "" ? `类别 ${errorClass}` : `测「${testName}」· 类别 ${errorClass}`}），共 ${days} 天见。修前先复现根因，不得放宽验收命令。`;
}
/**
* 规则正文 + 尾注 = 条目 text。规则清洗（去换行、折叠空白）并截到 219 字符；
* 规则为空时回落到模板。总能保证 `text.length <= 500`。
*/
function composePromotedText(rule, meta) {
	let body = typeof rule === "string" ? rule.replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim() : "";
	if (body === "") body = promotedRuleOf(meta);
	if (body.length > 219) body = body.slice(0, 219);
	return `${body} ${encodePromoteTail(meta)}`;
}
/**
* 托管 = 项目轨 pitfalls.md、canonical、未 superseded、source === 系统/晋升、尾注可解析。
* 手写 / 非晋升来源 / 无尾注 / 坏尾注 / 作废区 / 非 canonical 旧条目 → null（一律不动）。
*/
function promoteMetaOf(entry) {
	if (!entry || typeof entry !== "object") return null;
	if (entry.track !== "project" || entry.file !== "pitfalls.md") return null;
	if (entry.canonical !== true) return null;
	if (entry.superseded === true) return null;
	if (entry.source !== "系统/晋升") return null;
	if (typeof entry.text !== "string") return null;
	return decodePromoteTail(entry.text);
}
function emptyLedger() {
	return {
		v: 1,
		candidates: []
	};
}
function candidateOf(raw) {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const r = raw;
	const fingerprint = typeof r.fingerprint === "string" ? r.fingerprint.trim() : "";
	if (fingerprint === "" || fingerprint.length > 64 || /\s/.test(fingerprint)) return null;
	const command = clipField(r.command, GATE_COMMAND_MAX_CHARS);
	if (command === "") return null;
	const errorClass = clipField(r.errorClass, 16);
	if (errorClass === "") return null;
	const dates = cleanDates(r.dates);
	if (dates.length === 0) return null;
	const candidate = {
		fingerprint,
		command,
		errorClass,
		dates,
		lastRunId: clipField(r.lastRunId, 128),
		lastTaskId: clipField(r.lastTaskId, 128)
	};
	const testName = clipField(r.testName, TEST_NAME_MAX_CHARS);
	if (testName !== "") candidate.testName = testName;
	const regression = clipField(r.regression, 200);
	if (regression !== "") candidate.regression = regression;
	return candidate;
}
/** 解析账本文本：坏 JSON / 未知 `v` / 非对象 → `emptyLedger()`；坏候选被丢弃；不抛。 */
function parsePromoteLedger(text) {
	let parsed;
	try {
		parsed = JSON.parse(String(text ?? ""));
	} catch {
		return emptyLedger();
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return emptyLedger();
	const obj = parsed;
	if (obj.v !== 1 || !Array.isArray(obj.candidates)) return emptyLedger();
	const seen = /* @__PURE__ */ new Set();
	const candidates = [];
	for (const raw of obj.candidates) {
		const candidate = candidateOf(raw);
		if (!candidate || seen.has(candidate.fingerprint)) continue;
		seen.add(candidate.fingerprint);
		candidates.push(candidate);
	}
	candidates.sort(compareFingerprint);
	return {
		v: 1,
		candidates
	};
}
function compareFingerprint(a, b) {
	return a.fingerprint < b.fingerprint ? -1 : a.fingerprint > b.fingerprint ? 1 : 0;
}
/** 稳定序列化：`v:1`、候选按 fingerprint 升序、dates 升序、字段顺序固定、末尾换行。 */
function serializePromoteLedger(ledger) {
	const source = ledger && Array.isArray(ledger.candidates) ? ledger.candidates : [];
	const seen = /* @__PURE__ */ new Set();
	const ordered = [];
	for (const raw of source) {
		const candidate = candidateOf(raw);
		if (!candidate || seen.has(candidate.fingerprint)) continue;
		seen.add(candidate.fingerprint);
		ordered.push(candidate);
	}
	ordered.sort(compareFingerprint);
	const candidates = ordered.map((candidate) => {
		const out = {
			fingerprint: candidate.fingerprint,
			command: candidate.command,
			errorClass: candidate.errorClass
		};
		if (candidate.testName !== void 0) out.testName = candidate.testName;
		out.dates = candidate.dates;
		out.lastRunId = candidate.lastRunId;
		out.lastTaskId = candidate.lastTaskId;
		if (candidate.regression !== void 0) out.regression = candidate.regression;
		return out;
	});
	return `${JSON.stringify({
		v: 1,
		candidates
	}, null, 2)}\n`;
}
function cloneCandidate(candidate) {
	const copy = {
		fingerprint: candidate.fingerprint,
		command: candidate.command,
		errorClass: candidate.errorClass,
		dates: [...candidate.dates],
		lastRunId: candidate.lastRunId,
		lastTaskId: candidate.lastTaskId
	};
	if (candidate.testName !== void 0) copy.testName = candidate.testName;
	if (candidate.regression !== void 0) copy.regression = candidate.regression;
	return copy;
}
function sameCandidate(a, b) {
	return a.fingerprint === b.fingerprint && a.command === b.command && a.errorClass === b.errorClass && (a.testName ?? "") === (b.testName ?? "") && (a.regression ?? "") === (b.regression ?? "") && a.lastRunId === b.lastRunId && a.lastTaskId === b.lastTaskId && a.dates.length === b.dates.length && a.dates.every((date, index) => date === b.dates[index]);
}
const EMPTY_OBSERVATION = {
	runId: "",
	date: null,
	failures: [],
	greens: []
};
/**
* 终态 run 的窄观察：只有 `terminated` 才产出失败信号与绿色命令。
* 失败信号按指纹在 run 内去重（同 run 多任务同指纹只记一次）；`cancelled`/`running` → 空。
*/
function runObservationOf(run) {
	if (!run || typeof run !== "object") return {
		...EMPTY_OBSERVATION,
		failures: [],
		greens: []
	};
	const runId = typeof run.runId === "string" ? run.runId.trim() : "";
	if (runId === "") return {
		...EMPTY_OBSERVATION,
		failures: [],
		greens: []
	};
	if (!Array.isArray(run.tasks) || run.tasks.length === 0) return {
		...EMPTY_OBSERVATION,
		failures: [],
		greens: []
	};
	const date = localDateOf(Number(run.finishedAt));
	if (run.status !== "terminated") return {
		runId,
		date,
		failures: [],
		greens: []
	};
	const failures = [];
	const greens = [];
	const seenFp = /* @__PURE__ */ new Set();
	const seenGreen = /* @__PURE__ */ new Set();
	for (const task of run.tasks) {
		if (!task || typeof task !== "object") continue;
		const evidence = task.evidence;
		if (!evidence || typeof evidence !== "object") continue;
		const exitCode = evidence.exitCode;
		if (exitCode !== null && typeof exitCode !== "number") continue;
		if (typeof exitCode === "number" && !Number.isFinite(exitCode)) continue;
		const rawCommand = typeof evidence.command === "string" ? evidence.command : "";
		if (exitCode === 0) {
			const green = normalizeGateCommand(rawCommand);
			if (green !== "" && !seenGreen.has(green)) {
				seenGreen.add(green);
				greens.push(green);
			}
			continue;
		}
		const signal = failureSignalOf({
			command: rawCommand,
			exitCode,
			tail: typeof evidence.tail === "string" ? evidence.tail : ""
		});
		if (!signal || seenFp.has(signal.fingerprint)) continue;
		seenFp.add(signal.fingerprint);
		failures.push({
			...signal,
			taskId: typeof task.id === "string" ? task.id : ""
		});
	}
	return {
		runId,
		date,
		failures,
		greens
	};
}
function mergeSeenIntoMeta(oldSeen, oldCount, date) {
	const seen = cleanDates(oldSeen, META_SEEN_MAX);
	const count = Number.isFinite(oldCount) ? Math.max(Math.floor(oldCount), seen.length) : seen.length;
	if (seen.includes(date)) return {
		seen,
		count
	};
	const grew = seen.length === 0 || date > seen[0];
	const merged = [...seen, date].sort().slice(-4);
	return {
		seen: merged,
		count: Math.max(grew ? count + 1 : count, merged.length)
	};
}
/**
* 单次终态迁移（纯）：不改入参，按固定顺序执行
* ① 观察 → ② 清孤儿候选 → ③ 配对回归 → ④ 失败信号（候选 / 晋升 / 配额延迟 / 原地更新 / 复活）。
* 幂等：同一 run 重放时 entries / ledger 序列化不变，`entriesChanged === false && ledgerChanged === false`。
*/
function transitionPromote(args) {
	const safe = args && typeof args === "object" ? args : {};
	const now = Number.isFinite(safe.now) ? safe.now : Date.now();
	let entries = Array.isArray(safe.entries) ? [...safe.entries] : [];
	const parsedLedger = parsePromoteLedger(safe.ledgerText ?? null);
	const beforeLedger = serializePromoteLedger(parsedLedger);
	let candidates = parsedLedger.candidates.map(cloneCandidate);
	let entriesChanged = false;
	const events = [];
	const obs = runObservationOf(safe.run);
	const maxPerFile = typeof safe.maxPerFile === "number" && Number.isFinite(safe.maxPerFile) && safe.maxPerFile > 0 ? Math.floor(safe.maxPerFile) : PROMOTE_DEFAULT_MAX_PER_FILE;
	const managedAt = (index) => promoteMetaOf(entries[index]);
	{
		const managedFp = /* @__PURE__ */ new Set();
		for (const entry of entries) {
			const decoded = promoteMetaOf(entry);
			if (decoded) managedFp.add(decoded.meta.fingerprint);
		}
		const kept = [];
		for (const candidate of candidates) if (managedFp.has(candidate.fingerprint)) {
			const event = {
				type: "ledger-dropped",
				fingerprint: candidate.fingerprint
			};
			if (obs.date !== null) event.date = obs.date;
			events.push(event);
		} else kept.push(candidate);
		candidates = kept;
	}
	if (obs.date !== null) for (const green of obs.greens) {
		for (const candidate of candidates) if (candidate.command === green && candidate.regression === void 0) candidate.regression = green;
		for (let index = 0; index < entries.length; index += 1) {
			const decoded = managedAt(index);
			if (!decoded) continue;
			if (decoded.meta.command !== green || decoded.meta.regression !== void 0) continue;
			const nextMeta = {
				...decoded.meta,
				regression: green
			};
			const nextText = composePromotedText(decoded.rule, nextMeta);
			const oldEntry = entries[index];
			if (nextText === oldEntry.text && entryHash(nextText) === oldEntry.hash) continue;
			entries[index] = {
				...oldEntry,
				text: nextText,
				hash: entryHash(nextText),
				revisions: oldEntry.revisions + 1
			};
			entriesChanged = true;
			events.push({
				type: "regression-paired",
				fingerprint: decoded.meta.fingerprint,
				date: obs.date
			});
		}
	}
	if (obs.date !== null) {
		const date = obs.date;
		for (const failure of obs.failures) {
			let managedIndex = -1;
			let managed = null;
			for (let index = 0; index < entries.length; index += 1) {
				const decoded = managedAt(index);
				if (decoded && decoded.meta.fingerprint === failure.fingerprint) {
					managedIndex = index;
					managed = decoded;
					break;
				}
			}
			if (managedIndex >= 0 && managed) {
				const oldEntry = entries[managedIndex];
				const oldMeta = managed.meta;
				const merged = mergeSeenIntoMeta(oldMeta.seen, oldMeta.seenCount, date);
				const nextMeta = {
					fingerprint: oldMeta.fingerprint,
					errorClass: failure.errorClass,
					seen: merged.seen,
					seenCount: merged.count,
					runId: obs.runId,
					taskId: failure.taskId !== void 0 && failure.taskId !== "" ? failure.taskId : oldMeta.taskId,
					command: failure.command,
					state: "active"
				};
				const testName = failure.testName ?? oldMeta.testName;
				if (testName !== void 0) nextMeta.testName = testName;
				if (oldMeta.regression !== void 0) nextMeta.regression = oldMeta.regression;
				const nextText = composePromotedText(managed.rule, nextMeta);
				const revived = oldMeta.state === "reclaimed" || oldEntry.level !== "P0";
				if (nextText === oldEntry.text && oldEntry.level === "P0" && !revived) continue;
				entries[managedIndex] = {
					...oldEntry,
					level: "P0",
					text: nextText,
					hash: entryHash(nextText),
					revisions: oldEntry.revisions + 1
				};
				entriesChanged = true;
				events.push({
					type: revived ? "revived" : "updated",
					fingerprint: failure.fingerprint,
					date,
					level: "P0"
				});
				continue;
			}
			const existing = candidates.find((candidate) => candidate.fingerprint === failure.fingerprint);
			const dates = cleanDates([...existing?.dates ?? [], date]);
			const candidate = {
				fingerprint: failure.fingerprint,
				command: failure.command,
				errorClass: failure.errorClass,
				dates,
				lastRunId: obs.runId,
				lastTaskId: failure.taskId !== void 0 && failure.taskId !== "" ? failure.taskId : existing?.lastTaskId ?? ""
			};
			const testName = failure.testName ?? existing?.testName;
			if (testName !== void 0) candidate.testName = testName;
			if (existing?.regression !== void 0) candidate.regression = existing.regression;
			if (obs.greens.includes(candidate.command)) candidate.regression = candidate.command;
			const replaceCandidate = () => {
				const index = candidates.findIndex((item) => item.fingerprint === candidate.fingerprint);
				if (index < 0) {
					candidates.push(candidate);
					return true;
				}
				if (sameCandidate(candidates[index], candidate)) return false;
				candidates[index] = candidate;
				return true;
			};
			if (dates.length >= 3) {
				const pairedRegression = candidate.regression;
				const meta = {
					fingerprint: candidate.fingerprint,
					errorClass: candidate.errorClass,
					seen: dates.slice(-4),
					seenCount: dates.length,
					runId: obs.runId,
					taskId: candidate.lastTaskId,
					command: candidate.command,
					state: "active"
				};
				if (candidate.testName !== void 0) meta.testName = candidate.testName;
				if (pairedRegression !== void 0) meta.regression = pairedRegression;
				const draftText = composePromotedText(promotedRuleOf(meta), meta);
				const draftAt = Number.isFinite(safe.run?.finishedAt) ? safe.run.finishedAt : now;
				const outcome = applyMemoryMutation(entries, {
					track: "project",
					text: draftText,
					level: "P0",
					topic: "pitfalls",
					source: PROMOTE_SOURCE,
					at: draftAt
				}, { maxPerFile });
				if (outcome.ok) {
					entries = outcome.entries;
					candidates = candidates.filter((item) => item.fingerprint !== failure.fingerprint);
					entriesChanged = true;
					events.push({
						type: "promoted",
						fingerprint: failure.fingerprint,
						date,
						level: "P0"
					});
					continue;
				}
				if (outcome.code === "MEMORY_QUOTA_FULL") {
					if (replaceCandidate()) events.push({
						type: "quota-deferred",
						fingerprint: failure.fingerprint,
						date
					});
					continue;
				}
				replaceCandidate();
				continue;
			}
			if (replaceCandidate()) events.push({
				type: "candidate",
				fingerprint: failure.fingerprint,
				date
			});
		}
	}
	candidates.sort(compareFingerprint);
	const ledger = {
		v: 1,
		candidates: candidates.map(cloneCandidate)
	};
	const afterLedger = serializePromoteLedger(ledger);
	return {
		entries,
		ledger,
		entriesChanged,
		ledgerChanged: afterLedger !== beforeLedger,
		events
	};
}
/**
* 纯判定：该托管 meta 在时间 `at` 是否已到期可回收。
* 任一条件不满足（非 active / 已配对回归 / seen 为空或含非法日期 / at 或 idleDays 非法）→ false。
* 不读系统时钟：`at` 非法时不回落 Date.now()，避免不可判定时误回收。
*/
function gcDueAt(meta, at, idleDays = 30) {
	if (!meta || typeof meta !== "object") return false;
	if (meta.state !== "active") return false;
	if (meta.regression !== void 0) return false;
	if (typeof idleDays !== "number" || !Number.isFinite(idleDays) || idleDays < 0) return false;
	if (typeof at !== "number" || !Number.isFinite(at)) return false;
	const seen = meta.seen;
	if (!Array.isArray(seen) || seen.length === 0) return false;
	let latest = "";
	for (const raw of seen) {
		if (typeof raw !== "string" || !isValidPromoteDate(raw)) return false;
		if (latest === "" || raw > latest) latest = raw;
	}
	const diff = dayDiff(latest, localDateOf(at));
	return Number.isFinite(diff) && diff >= idleDays;
}
/**
* 扫描条目列表，把到期的自动晋升 P0 原地降级为 P1 并写入 `态=reclaimed / 收=<today>` 尾注。
* - 不修改入参数组或入参条目（返回新数组，仅被回收条目为新对象）；
* - 不增删条目、不改顺序、不 supersede；
* - 幂等：已降级的条目不再满足候选条件，重复执行 `changed:false` 且输出不变；
* - 从不抛：entries 非数组 / opts 非法 → 原样（或空数组）返回、`changed:false`。
*/
function reclaimDue(entries, opts) {
	if (!Array.isArray(entries)) return {
		entries: [],
		changed: false,
		reclaimed: []
	};
	const at = opts && typeof opts === "object" ? opts.at : NaN;
	const idleDays = opts && typeof opts === "object" && opts.idleDays !== void 0 ? opts.idleDays : 30;
	const out = entries.slice();
	const reclaimed = [];
	for (let index = 0; index < out.length; index += 1) {
		const entry = out[index];
		if (!entry || typeof entry !== "object") continue;
		if (entry.level !== "P0") continue;
		const managed = promoteMetaOf(entry);
		if (!managed) continue;
		if (!gcDueAt(managed.meta, at, idleDays)) continue;
		const date = localDateOf(at);
		const nextMeta = {
			...managed.meta,
			state: "reclaimed",
			reclaimedAt: date
		};
		const text = composePromotedText(managed.rule, nextMeta);
		const revisions = (typeof entry.revisions === "number" && Number.isFinite(entry.revisions) ? entry.revisions : 0) + 1;
		out[index] = {
			...entry,
			level: "P1",
			text,
			hash: entryHash(text),
			revisions
		};
		reclaimed.push({
			fingerprint: nextMeta.fingerprint,
			file: entry.file,
			from: "P0",
			to: "P1",
			date
		});
	}
	return {
		entries: out,
		changed: reclaimed.length > 0,
		reclaimed
	};
}
// src/host/plan/allocation.ts
function roleOf(task) {
	return String(task?.roleId ?? "").trim();
}
/** 错误/理由文案里的任务称呼：有 id 用 id，没有就用序号（不抛异常）。 */
function labelOf(tasks, index) {
	const id = String(tasks[index]?.id ?? "").trim();
	return id === "" ? `第 ${index + 1} 个任务` : id;
}
/** 写域清洗（只在本模块内判空）：非字符串 / 空串忽略，保持声明顺序。 */
function scopesOf$2(task) {
	const raw = task?.writeScopes;
	if (!Array.isArray(raw)) return [];
	const scopes = [];
	for (const item of raw) {
		if (typeof item !== "string") continue;
		const scope = item.trim();
		if (scope !== "") scopes.push(scope);
	}
	return scopes;
}
/** 不同角色列表（去空、去首尾空白，保持首现顺序）。 */
function rolesOf$1(tasks) {
	const seen = /* @__PURE__ */ new Set();
	const roles = [];
	for (const task of tasks) {
		const role = roleOf(task);
		if (role === "" || seen.has(role)) continue;
		seen.add(role);
		roles.push(role);
	}
	return roles;
}
/** 角色清单文案：最多列 3 个，避免多角色计划把理由撑成一大段。 */
function rolesText(roles) {
	const shown = roles.slice(0, 3).join("、");
	return roles.length > 3 ? `${shown} 等 ${roles.length} 个` : shown;
}
/**
* 从 startIndex 出发沿 `dependsOn` 正向可达的任务下标集合（传递闭包，不包含 start 自身——
* 除非依赖成环绕回自身时才包含；环上两个任务因此被判为互相可达，不会误判成可并行）。
* 未知依赖 id / 空 id 直接忽略，不抛异常。
*/
function reachableFrom(tasks, startIndex) {
	const indexById = /* @__PURE__ */ new Map();
	tasks.forEach((task, index) => {
		const id = String(task?.id ?? "").trim();
		if (id !== "" && !indexById.has(id)) indexById.set(id, index);
	});
	const visited = /* @__PURE__ */ new Set();
	const stack = [];
	const push = (task) => {
		for (const dep of task?.dependsOn ?? []) {
			const at = indexById.get(String(dep ?? "").trim());
			if (at !== void 0 && !visited.has(at)) {
				visited.add(at);
				stack.push(at);
			}
		}
	};
	push(tasks[startIndex]);
	while (stack.length > 0) push(tasks[stack.pop()]);
	return visited;
}
/**
* 推导计划分配模式。空数组/单任务也安全返回（solo），不修改入参。
*/
function deriveAllocation(tasks) {
	if (tasks.length <= 1) return {
		allocation: "solo",
		reason: tasks.length === 0 ? "没有任务：按 solo 分配（单 agent 串行）" : "只有 1 张任务卡：按 solo 分配（单 agent 串行）"
	};
	const roles = rolesOf$1(tasks);
	if (roles.length > 1) return {
		allocation: "team",
		reason: `涉及 ${roles.length} 个角色（${rolesText(roles)}）：按 team 分配（多 agent 协作，可并行）`
	};
	if (roles.length === 0) return {
		allocation: "solo",
		reason: "任务都没有记录角色，无法确认同角色可并行：按 solo 分配（单 agent 串行）"
	};
	const reach = tasks.map((_, index) => reachableFrom(tasks, index));
	for (let i = 0; i < tasks.length; i += 1) for (let j = i + 1; j < tasks.length; j += 1) {
		if (roleOf(tasks[i]) !== roleOf(tasks[j])) continue;
		const left = scopesOf$2(tasks[i]);
		const right = scopesOf$2(tasks[j]);
		if (left.length === 0 || right.length === 0) continue;
		if (reach[i].has(j) || reach[j].has(i)) continue;
		if (conflictingScopes(left, right).length > 0) continue;
		return {
			allocation: "team",
			reason: `角色「${roleOf(tasks[i])}」的 ${labelOf(tasks, i)} 与 ${labelOf(tasks, j)} 互不依赖且写域互不冲突，可以并行：按 team 分配（多 agent 并行）`
		};
	}
	return {
		allocation: "solo",
		reason: `同一角色「${roles[0]}」的任务没有可并行的组合（任务间有依赖 / 写域冲突 / 写域为空）：按 solo 分配（单 agent 串行）`
	};
}
/**
* solo 角色约束校验。
*
* - 传 `lockedRoleId`（extendPlan / revisePlan 用）：**每一个**任务都必须使用该角色，
*   因此「换角色」（哪怕只有一个任务）与「加其它角色的任务」都会被拒绝；
* - 不传（buildPlan 显式 solo 用）：任务里至多出现一个角色。
*
* 只做校验，不修改入参；返回人话原因。
*/
function validateSoloRoles(tasks, lockedRoleId) {
	const locked = lockedRoleId === void 0 ? void 0 : String(lockedRoleId).trim();
	if (locked !== void 0) {
		for (let index = 0; index < tasks.length; index += 1) {
			const role = roleOf(tasks[index]);
			if (role === locked) continue;
			return {
				ok: false,
				reason: `单 agent（solo）计划只能由角色「${locked}」完成，但任务 ${labelOf(tasks, index)} 的角色是「${role === "" ? "未指定" : role}」`
			};
		}
		return { ok: true };
	}
	if (rolesOf$1(tasks).length > 1) {
		const details = [];
		const seen = /* @__PURE__ */ new Set();
		for (let index = 0; index < tasks.length; index += 1) {
			const role = roleOf(tasks[index]);
			if (role === "" || seen.has(role)) continue;
			seen.add(role);
			details.push(`${labelOf(tasks, index)}=${role}`);
		}
		return {
			ok: false,
			reason: `单 agent（solo）计划只能由一个角色完成，但任务里出现了多个角色：${details.join("、")}`
		};
	}
	return { ok: true };
}
// src/host/plan/plan.ts
/** 写域轻量清洗：去空、去重，保持声明顺序（边界归一在 plan/scope.ts，这里保持宽容）。 */
function scopesOf$1(input) {
	const seen = /* @__PURE__ */ new Set();
	const scopes = [];
	for (const raw of input ?? []) {
		const scope = String(raw ?? "").trim();
		if (scope === "" || seen.has(scope)) continue;
		seen.add(scope);
		scopes.push(scope);
	}
	return scopes;
}
/**
* r88：解析最终分配模式与理由（显式优先，缺省推导）。
* 失败（显式 solo 却出现多角色 / 非法值）返回人话原因，由 buildPlan 原样转成 `{ok:false}`。
*/
function resolveAllocation(tasks, explicit) {
	if (explicit !== void 0 && explicit !== "solo" && explicit !== "team") return {
		ok: false,
		reason: `allocation 只能是 solo 或 team（收到「${String(explicit)}」）`
	};
	if (explicit === "solo") {
		const check = validateSoloRoles(tasks);
		if (!check.ok) return {
			ok: false,
			reason: `显式指定 solo 不可行：${check.reason}（要多人协作请改为 team）`
		};
		return {
			ok: true,
			allocation: "solo",
			reason: "显式指定 solo：单 agent 串行完成，maxConcurrent 固定为 1"
		};
	}
	if (explicit === "team") {
		if (tasks.length <= 1) return {
			ok: true,
			allocation: "solo",
			reason: "仅 1 张任务卡，即使显式指定 team 也按 solo 分配（单 agent 串行），maxConcurrent 固定为 1"
		};
		return {
			ok: true,
			allocation: "team",
			reason: "显式指定 team：按 team 多 agent 并行协作，并发上限按 maxConcurrent 生效"
		};
	}
	const derived = deriveAllocation(tasks);
	return {
		ok: true,
		allocation: derived.allocation,
		reason: derived.reason
	};
}
/**
* r88：solo 计划的角色锁。
* - 非 solo（含旧计划没有 allocation 字段）→ `null`（不启用角色约束，旧行为不变）；
* - solo → 现有任务唯一角色；现有任务为空/角色不唯一时返回 undefined（只要求结果至多一个角色）。
*/
function soloRoleLockOf(plan) {
	if (plan.allocation !== "solo") return null;
	const roles = new Set(plan.tasks.map((task) => task.roleId.trim()).filter((role) => role !== ""));
	return roles.size === 1 ? [...roles][0] : void 0;
}
/** 校验草稿并统一成 Plan；失败返回中文原因（面板与工具都直接展示）。 */
function buildPlan(draft, runId, now) {
	const tasks = draft.tasks.map((task, index) => {
		const writeScopes = scopesOf$1(task.writeScopes);
		const built = {
			id: (task.id ?? "").trim() === "" ? `t${index + 1}` : task.id.trim(),
			title: task.title.trim(),
			roleId: task.roleId.trim(),
			dependsOn: [...new Set(task.dependsOn ?? [])],
			acceptance: (task.acceptance ?? "").trim(),
			status: "pending"
		};
		if (writeScopes.length > 0) built.writeScopes = writeScopes;
		if (task.requireRedProof === true) built.requireRedProof = true;
		return built;
	});
	if (tasks.some((task) => task.title === "")) return {
		ok: false,
		reason: "存在标题为空的任务"
	};
	if (tasks.some((task) => task.roleId === "")) return {
		ok: false,
		reason: "存在未指定角色的任务"
	};
	const check = validateGraph(tasks.map((task) => ({
		id: task.id,
		dependsOn: task.dependsOn
	})));
	if (!check.ok) return {
		ok: false,
		reason: check.reason
	};
	const allocated = resolveAllocation(tasks, draft.allocation);
	if (!allocated.ok) return allocated;
	const requested = draft.maxConcurrent ?? 3;
	const maxConcurrent = allocated.allocation === "solo" ? 1 : Math.min(Math.max(1, requested), 8);
	const goal = (draft.goal ?? "").trim();
	const plan = {
		runId,
		sessionId: draft.sessionId,
		createdAt: now,
		status: "draft",
		tasks,
		maxConcurrent,
		allocation: allocated.allocation,
		allocationReason: allocated.reason
	};
	if (goal !== "") plan.goal = goal;
	return {
		ok: true,
		plan
	};
}
/**
* 进度口径：`done` / 要完成的任务数。
*
* r65：**取消与跳过的不算要完成的总数** —— 用户取消一条任务，就是承认它不需要完成；
* 把它留在分母里会让「只剩取消的活」的 run 永远显示 3/5 这类永远到不了的进度。
* 因此 `total` 排除 `cancelled` 与 `skipped`，`done` 仍只数 `done`；被排除的取消数量用
* `cancelled` 单独返回（只统计 `cancelled`，跳过的数量不在契约里）。
*
* `total === 0` 时 `ratio = 1`（没有要完成的事就是「已达成」；也避免除零 NaN）。
* 注意：空计划同样是 `ratio = 1`，与「0/0 当成未开始」的旧口径不同（r65 明确改口径）。
*/
function progressOf(tasks) {
	const cancelled = tasks.filter((task) => task.status === "cancelled").length;
	const total = tasks.filter((task) => task.status !== "cancelled" && task.status !== "skipped").length;
	const done = tasks.filter((task) => task.status === "done").length;
	return {
		done,
		total,
		ratio: total === 0 ? 1 : done / total,
		cancelled
	};
}
/**
* 任务内容指纹：判「这条追加任务是不是已经存在」。
*
* 归一规则：标题/角色/验收去首尾空白；依赖与写域去重后排序（声明顺序不影响语义）。
* 刻意**不含** id 与 status —— 同一件事换个 id 写第二遍仍然算重复。
*/
function taskFingerprint(task) {
	return JSON.stringify({
		title: (task.title ?? "").trim(),
		roleId: (task.roleId ?? "").trim(),
		dependsOn: [...new Set(task.dependsOn ?? [])].sort(),
		acceptance: (task.acceptance ?? "").trim(),
		writeScopes: [...new Set(task.writeScopes ?? [])].sort()
	});
}
/** 已收口（不可再追加）的计划状态。 */
const CLOSED_PLAN_STATUSES = /* @__PURE__ */ new Set(["terminated", "cancelled"]);
/**
* 续派：往已存在的计划里追加一批任务（同一个 runId，AC-11）。
*
* 三条硬约束：
*  1. **原子**：先把整批构造完、用 validateGraph 全量校验（含跨批依赖），任一条不合法则整批不落；
*  2. **幂等**：内容指纹已存在的条目进 skipped，不重复追加、不改动已有任务；
*  3. **不重排**：新任务追加在末尾，id 从 `t<next>` 递增（跳过已被占用的编号），中途不重编号。
*
* 追加出来的任务一律 status='pending'：写域与依赖由 dispatch 在派发时判定。
*/
function extendPlan(plan, inputs, now) {
	if (CLOSED_PLAN_STATUSES.has(plan.status)) return {
		ok: false,
		reason: `计划${plan.status === "cancelled" ? "已取消" : "已终止"}，不能再追加任务（请开新的计划）`
	};
	const taken = new Set(plan.tasks.map((task) => task.id));
	let nextIndex = 1;
	for (const id of taken) {
		const matched = /^t(\d+)$/.exec(id);
		if (matched) nextIndex = Math.max(nextIndex, Number(matched[1]) + 1);
	}
	const known = /* @__PURE__ */ new Map();
	for (const task of plan.tasks) known.set(taskFingerprint(task), task.id);
	const added = [];
	const skipped = [];
	const candidates = [];
	const allocate = () => {
		let id = `t${nextIndex}`;
		nextIndex += 1;
		while (taken.has(id)) {
			id = `t${nextIndex}`;
			nextIndex += 1;
		}
		return id;
	};
	for (const [index, input] of inputs.entries()) {
		const title = (input.title ?? "").trim();
		const roleId = (input.roleId ?? "").trim();
		if (title === "") return {
			ok: false,
			reason: `第 ${index + 1} 条追加任务没有标题`
		};
		if (roleId === "") return {
			ok: false,
			reason: `第 ${index + 1} 条追加任务（${title}）未指定角色`
		};
		const fingerprint = taskFingerprint(input);
		if (known.has(fingerprint)) {
			skipped.push((input.id ?? "").trim() === "" ? title : input.id.trim());
			continue;
		}
		const id = (input.id ?? "").trim() === "" ? allocate() : input.id.trim();
		if (taken.has(id)) return {
			ok: false,
			reason: `追加任务的 id 与已有任务重复：${id}`
		};
		const writeScopes = scopesOf$1(input.writeScopes);
		const task = {
			id,
			title,
			roleId,
			dependsOn: [...new Set(input.dependsOn ?? [])],
			acceptance: (input.acceptance ?? "").trim(),
			status: "pending"
		};
		if (writeScopes.length > 0) task.writeScopes = writeScopes;
		if (input.requireRedProof === true) task.requireRedProof = true;
		taken.add(id);
		known.set(fingerprint, id);
		candidates.push(task);
		added.push(id);
	}
	if (candidates.length === 0) return {
		ok: true,
		plan,
		added,
		skipped
	};
	const merged = [...plan.tasks, ...candidates];
	const check = validateGraph(merged.map((task) => ({
		id: task.id,
		dependsOn: task.dependsOn
	})));
	if (!check.ok) return {
		ok: false,
		reason: check.reason
	};
	const soloRole = soloRoleLockOf(plan);
	if (soloRole !== null) {
		const solo = validateSoloRoles(merged, soloRole);
		if (!solo.ok) return {
			ok: false,
			reason: `这是 solo 计划，不能换角色或加入其它角色的任务：${solo.reason}（要多人协作请新开 team 计划）`
		};
	}
	return {
		ok: true,
		plan: {
			...plan,
			tasks: merged
		},
		added,
		skipped
	};
}
/** r21：被修订/作废的任务状态限制 —— 已完成/已跳过/已取消的任务不允许被「改一改」复活。 */
const REVISION_FROZEN_STATUSES = /* @__PURE__ */ new Set([
	"done",
	"skipped",
	"cancelled"
]);
/** 修订时刻的展示文本（宿主本地时区，精确到分钟；只用于 goal 与任务卡留痕）。 */
function revisionStamp(at) {
	const date = new Date(at);
	const pad = (value) => String(value).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
/** 一行摘要（正文首行），作废原因/任务卡说明的兜底，避免把整段需求塞进状态标签。 */
function firstLineOf(text) {
	return text.split(/\r?\n/).map((item) => item.trim()).find((item) => item !== "") ?? "";
}
/**
* r21：把「同一条需求的修改」并入既有 run（同一个 runId，不新建、不重派同名成员）。
*
* 与 extendPlan 的分工：extendPlan 只追加（内容指纹判重、id 递增）；这里额外支持
*  - **更新**：带 id 且命中既有任务 → 覆盖 title/roleId/dependsOn/acceptance/writeScopes；
*  - **作废**：cancelledTaskIds → status='cancelled' + cancelledAt/cancelReason/cancelledBy='revision'；
*  - **目标留痕**：新需求以 `## 需求修订（时刻）` 段落追加到 goal 末尾，原文不覆盖。
*
* 原子性：整批先在内存里构造完，再用 validateGraph 全量校验；任一条不合法则整批不落。
* 终态任务（done/skipped/cancelled）拒绝被更新；要改已完成的东西请显式作废或新开任务。
*/
function revisePlan(plan, input, now) {
	if (CLOSED_PLAN_STATUSES.has(plan.status)) return {
		ok: false,
		reason: `计划${plan.status === "cancelled" ? "已取消" : "已终止"}，不能并入需求修订（请开新的计划）`
	};
	const goalText = (input.goal ?? "").trim();
	const changeSummary = (input.changeSummary ?? "").trim();
	const cancelIds = [...new Set((input.cancelledTaskIds ?? []).map((id) => String(id ?? "").trim()).filter((id) => id !== ""))];
	const taskById = new Map(plan.tasks.map((task) => [task.id, task]));
	for (const id of cancelIds) if (!taskById.has(id)) return {
		ok: false,
		reason: `要作废的任务不存在：${id}`
	};
	const cancelled = [];
	const cancelledIdSet = new Set(cancelIds);
	const cancelReason = (input.cancelReason ?? "").trim() !== "" ? input.cancelReason.trim() : `需求修订作废：${firstLineOf(changeSummary) || firstLineOf(goalText) || "被新需求替换"}`;
	const inputs = input.tasks ?? [];
	for (const item of inputs) {
		const id = (item.id ?? "").trim();
		if (id !== "" && cancelledIdSet.has(id)) return {
			ok: false,
			reason: `任务 ${id} 同一次修订里既更新又作废，请只保留一种处理`
		};
	}
	const taken = new Set(plan.tasks.map((task) => task.id));
	let nextIndex = 1;
	for (const id of taken) {
		const matched = /^t(\d+)$/.exec(id);
		if (matched) nextIndex = Math.max(nextIndex, Number(matched[1]) + 1);
	}
	const allocate = () => {
		let id = `t${nextIndex}`;
		nextIndex += 1;
		while (taken.has(id)) {
			id = `t${nextIndex}`;
			nextIndex += 1;
		}
		return id;
	};
	const updated = [];
	const added = [];
	const skipped = [];
	const nextTasks = plan.tasks.map((task) => ({ ...task }));
	const nextById = new Map(nextTasks.map((task) => [task.id, task]));
	const known = /* @__PURE__ */ new Map();
	for (const task of nextTasks) known.set(taskFingerprint(task), task.id);
	const note = changeSummary || firstLineOf(goalText) || "需求修订";
	for (const [index, item] of inputs.entries()) {
		const id = (item.id ?? "").trim();
		const existing = id === "" ? void 0 : nextById.get(id);
		if (existing) {
			if (cancelledIdSet.has(id)) return {
				ok: false,
				reason: `任务 ${id} 同一次修订里既更新又作废，请只保留一种处理`
			};
			const title = (item.title ?? "").trim();
			const roleId = (item.roleId ?? "").trim();
			if (title === "") return {
				ok: false,
				reason: `第 ${index + 1} 条修订任务没有标题`
			};
			if (roleId === "") return {
				ok: false,
				reason: `第 ${index + 1} 条修订任务（${title}）未指定角色`
			};
			const dependsOn = item.dependsOn === void 0 ? [...existing.dependsOn] : [...new Set(item.dependsOn)];
			const acceptance = item.acceptance === void 0 ? existing.acceptance : (item.acceptance ?? "").trim();
			const writeScopes = item.writeScopes === void 0 ? existing.writeScopes : scopesOf$1(item.writeScopes);
			const requireRedProof = item.requireRedProof === void 0 ? existing.requireRedProof === true : item.requireRedProof === true;
			if (title === existing.title && roleId === existing.roleId && acceptance === existing.acceptance && JSON.stringify(dependsOn) === JSON.stringify(existing.dependsOn) && JSON.stringify(writeScopes ?? []) === JSON.stringify(existing.writeScopes ?? []) && requireRedProof === (existing.requireRedProof === true)) {
				skipped.push(id);
				continue;
			}
			if (REVISION_FROZEN_STATUSES.has(existing.status)) return {
				ok: false,
				reason: `任务 ${id} ${existing.status === "done" ? "已完成" : existing.status === "skipped" ? "已跳过" : "已取消"}，不能再修订（要改请新开任务）`
			};
			if (acceptance === "") return {
				ok: false,
				reason: `修订后的任务 ${id} 验收命令为空（完成必须过门禁）`
			};
			const patched = {
				...existing,
				title,
				roleId,
				dependsOn,
				acceptance,
				revisedAt: now,
				revisionNote: note
			};
			if (writeScopes !== void 0 && writeScopes.length > 0) patched.writeScopes = writeScopes;
			if (writeScopes !== void 0 && writeScopes.length === 0) delete patched.writeScopes;
			if (requireRedProof) patched.requireRedProof = true;
			else delete patched.requireRedProof;
			nextById.set(id, patched);
			const at = nextTasks.findIndex((task) => task.id === id);
			nextTasks[at] = patched;
			updated.push(patched);
			continue;
		}
		const title = (item.title ?? "").trim();
		const roleId = (item.roleId ?? "").trim();
		if (title === "") return {
			ok: false,
			reason: `第 ${index + 1} 条追加任务没有标题`
		};
		if (roleId === "") return {
			ok: false,
			reason: `第 ${index + 1} 条追加任务（${title}）未指定角色`
		};
		const acceptance = (item.acceptance ?? "").trim();
		if (acceptance === "") return {
			ok: false,
			reason: `第 ${index + 1} 条追加任务（${title}）验收命令为空（完成必须过门禁）`
		};
		const fingerprint = taskFingerprint(item);
		if (known.has(fingerprint)) {
			skipped.push(id === "" ? title : id);
			continue;
		}
		const taskId = id === "" ? allocate() : id;
		if (nextById.has(taskId)) return {
			ok: false,
			reason: `追加任务的 id 与已有任务重复：${taskId}`
		};
		const writeScopes = scopesOf$1(item.writeScopes);
		const task = {
			id: taskId,
			title,
			roleId,
			dependsOn: [...new Set(item.dependsOn ?? [])],
			acceptance,
			status: "pending"
		};
		if (writeScopes.length > 0) task.writeScopes = writeScopes;
		if (item.requireRedProof === true) task.requireRedProof = true;
		nextById.set(taskId, task);
		nextTasks.push(task);
		taken.add(taskId);
		known.set(fingerprint, taskId);
		added.push(task);
	}
	for (const id of cancelIds) {
		const task = nextById.get(id);
		if (!task) return {
			ok: false,
			reason: `要作废的任务不存在：${id}`
		};
		if (task.status === "done" || task.status === "skipped" || task.status === "cancelled") return {
			ok: false,
			reason: `任务 ${id} ${task.status === "done" ? "已完成" : task.status === "skipped" ? "已跳过" : "已取消"}，不能再作废`
		};
		const patched = {
			...task,
			status: "cancelled",
			cancelledAt: now,
			cancelReason,
			cancelledBy: "revision"
		};
		delete patched.waitingOn;
		delete patched.waitReason;
		delete patched.silentFinish;
		nextById.set(id, patched);
		const at = nextTasks.findIndex((item) => item.id === id);
		nextTasks[at] = patched;
		cancelled.push(patched);
	}
	if (updated.length === 0 && added.length === 0 && cancelled.length === 0 && goalText === "") return {
		ok: false,
		reason: "需求修订没有任何变化：既没有新任务，也没有要更新/作废的任务或新目标"
	};
	const check = validateGraph(nextTasks.map((task) => ({
		id: task.id,
		dependsOn: task.dependsOn
	})));
	if (!check.ok) return {
		ok: false,
		reason: check.reason
	};
	const soloRole = soloRoleLockOf(plan);
	if (soloRole !== null) {
		const solo = validateSoloRoles(nextTasks, soloRole);
		if (!solo.ok) return {
			ok: false,
			reason: `这是 solo 计划，不能换角色或加入其它角色的任务：${solo.reason}（要多人协作请新开 team 计划）`
		};
	}
	const stamp = revisionStamp(now);
	const revision = {
		at: now,
		text: goalText,
		updatedTaskIds: updated.map((task) => task.id),
		addedTaskIds: added.map((task) => task.id),
		cancelledTaskIds: cancelled.map((task) => task.id)
	};
	if (changeSummary !== "") revision.changeSummary = changeSummary;
	const section = goalText === "" ? "" : `\n\n## 需求修订（${stamp}）\n${goalText}`;
	const goal = `${(plan.goal ?? "").trim()}${section}`.trim();
	const nextPlan = {
		...plan,
		tasks: nextTasks,
		revisions: [...plan.revisions ?? [], revision]
	};
	if (goal !== "") nextPlan.goal = goal;
	if (nextPlan.allocation === "solo") nextPlan.maxConcurrent = 1;
	else if (input.maxConcurrent !== void 0) nextPlan.maxConcurrent = Math.min(Math.max(1, input.maxConcurrent), 8);
	return {
		ok: true,
		plan: nextPlan,
		mode: updated.length > 0 || cancelled.length > 0 || goalText !== "" ? "revised" : "appended",
		updated,
		added,
		cancelled,
		skipped,
		revision
	};
}
const ELLIPSIS = "…";
/**
* 归一化任务大白话总结：trim、折叠空白为单空格、空串 → undefined、超长截断加省略号。
*/
function normalizePlainSummary(text) {
	if (typeof text !== "string") return void 0;
	const collapsed = text.trim().replace(/\s+/g, " ");
	if (collapsed.length === 0) return void 0;
	if (collapsed.length <= 160) return collapsed;
	let cut = 159;
	const lastCode = collapsed.charCodeAt(cut - 1);
	if (lastCode >= 55296 && lastCode <= 56319) cut -= 1;
	return `${collapsed.slice(0, cut)}${ELLIPSIS}`;
}
/**
* 取任务的用户可读总结：已有 `plainSummary` 归一化后非空则直接返回；
* 否则仅在终态给模板，非终态（含 paused / review / rework 等）返回 undefined。
*/
function plainSummaryOf(task) {
	const existing = normalizePlainSummary(task.plainSummary);
	if (existing !== void 0) return existing;
	let template;
	switch (task.status) {
		case "done":
			template = `任务「${task.title}」已经做完了。`;
			break;
		case "failed":
			template = `任务「${task.title}」没有做成，需要人工看一下。`;
			break;
		case "cancelled":
			template = task.cancelledBy === "upstream" ? `任务「${task.title}」没有执行，因为前面的任务没做成。` : `任务「${task.title}」被取消了。`;
			break;
		case "skipped":
			template = `任务「${task.title}」跳过了，没有执行。`;
			break;
		case "interrupted":
			template = `任务「${task.title}」中途断了，没有跑完。`;
			break;
		default: return;
	}
	return normalizePlainSummary(template);
}
/** peer 交接消息的 id 前缀：`handoff:<上游>-><下游>`（AC-5 的幂等键）。 */
const HANDOFF_PREFIX = "handoff:";
/** 没有落盘产物时的显式文案（AC-2 ⑤：不许静默省略这一段）。 */
const NO_ARTIFACTS = "无落盘产物";
/**
* 幂等键：`handoff:<上游 taskId>-><下游 taskId>`。
*
* 为什么不用 `makeMessage()`：`src/host/team/messages.ts:31` 的 `makeMessage` **无条件**写
* `messageId: 'msg-<at>-<seq>'`，会盖掉这里预置的幂等键；而 `appendMessage` 是「已有 id 则沿用」。
* 于是「用 makeMessage 造 peer 消息」的症状是：单跑绿，重复 `applyReceipt` 才多出一条（最难 debug 的一类）。
* 所以 `handoffMessages()` 直接构造 `MessageRecord`，不经 makeMessage。
*/
function handoffId(upstreamTaskId, downstreamTaskId) {
	return `${HANDOFF_PREFIX}${upstreamTaskId}->${downstreamTaskId}`;
}
/**
* 上游交付正文（AC-2 的五要素，逐字骨架见 TECHNICAL §4.3）：
* 上游 `id`+`title` / 命令 / 退出码 / ≤800 字证据尾部 / 产物落盘路径（空则「无落盘产物」）。
*
* 正文里**不许出现 captain**：这段文字是「成员→成员」的直投，写「队长已转达」就等于
* 自己承认信息还是过了一遍队长（AC-2 反面目标 3）。
*/
function handoffBody(upstream, evidence) {
	const tail = evidence.tail ?? "";
	const truncated = tail.length > 800;
	const shown = truncated ? tail.slice(-800) : tail;
	return [
		`【上游直投】${upstream.id} ${upstream.title} 已通过门禁`,
		`命令：${evidence.command}`,
		`退出码：${evidence.exitCode ?? "null"}`,
		`证据尾部（≤800 字）：`,
		truncated ? `（前文已截断，仅保留末 800 字）` : "",
		shown === "" ? "（无输出）" : shown,
		`产物：${evidence.artifacts.length === 0 ? NO_ARTIFACTS : evidence.artifacts.join("\n")}`
	].filter((line) => line !== "").join("\n");
}
/**
* 生成 peer 交接消息（AC-1/AC-2/AC-5）：**纯函数、只算不落账**，落账由调用方 `appendMessage`。
*
* 触发口径（AC-1，四种输入各跑一次都必须精确）：
*   - `upstreamVerdict !== 'done'` → 0 条（rework / failed 都不投）；
*   - `evidence` 缺失 → 0 条（没跑过门禁就没有「已通过」可言）；
*   - `evidence.exitCode !== 0` → 0 条（`null` = 超时/被信号杀，**也不是** 0）。
*
* 幂等（AC-5）：`existingIds` 里已有的 `handoff:<a>-><b>` 不再产出；同一批 `downstream`
* 里重复传入同一个 B 也只产出 1 条。
*/
function handoffMessages(input) {
	const { upstream, evidence, upstreamVerdict, downstream, at, targetOf } = input;
	if (upstreamVerdict !== "done") return [];
	if (!evidence) return [];
	if (evidence.exitCode !== 0) return [];
	const body = handoffBody(upstream, evidence);
	const taken = new Set(input.existingIds);
	const out = [];
	for (const target of downstream) {
		const messageId = handoffId(upstream.id, target.id);
		if (taken.has(messageId)) continue;
		taken.add(messageId);
		const dest = targetOf(target.id);
		const record = {
			at,
			from: "peer",
			to: dest.to,
			taskId: target.id,
			body,
			messageId
		};
		if (dest.toMemberId !== void 0) record.toMemberId = dest.toMemberId;
		out.push(record);
	}
	return out;
}
/**
* 某个下游任务的**全部**上游交接正文（AC-4(b)：注入成员首条提示词）。
*
* 过滤口径 = `messageId` 前缀 + `taskId`；按 `at` 正序（多个上游时按完成先后读，依赖链才讲得通）。
* 只挑「注入用文本」，不做任何再拼装 —— 与账本里的 body 逐字相同。
*/
function handoffBodiesFor(messages, downstreamTaskId) {
	return messages.filter((message) => typeof message.messageId === "string" && message.messageId.startsWith(HANDOFF_PREFIX) && message.taskId === downstreamTaskId).slice().sort((a, b) => a.at - b.at).map((message) => message.body);
}
// src/host/team/messages.ts
/** 消息 id 的自增段：同一毫秒内的多条消息也能各自身份唯一。 */
let messageSeq = 0;
/** 构造一条消息记录（**不落账**；落账用 appendMessage）。 */
function makeMessage(input) {
	const at = input.at ?? Date.now();
	messageSeq += 1;
	const record = {
		at,
		from: input.from,
		to: input.to,
		body: input.body,
		messageId: `msg-${at}-${messageSeq}`
	};
	if (input.toMemberId !== void 0) record.toMemberId = input.toMemberId;
	if (input.taskId !== void 0) record.taskId = input.taskId;
	return record;
}
/** 追加一条消息到账本，超过 MESSAGES_LIMIT 丢最旧（与 store 落盘约束同源）。 */
function appendMessage(state, message) {
	const record = message.messageId === void 0 ? {
		...message,
		messageId: nextMessageId(state, message.at)
	} : message;
	const messages = [...state.messages, record];
	return {
		...state,
		messages: messages.slice(Math.max(0, messages.length - 200))
	};
}
/** 账本内唯一 id：`msg-<at>-<序号>`，与已有记录冲突时递增序号（不覆盖别人的审计记录）。 */
function nextMessageId(state, at) {
	const taken = new Set(state.messages.map((message) => message.messageId));
	let seq = state.messages.length + 1;
	let candidate = `msg-${at}-${seq}`;
	while (taken.has(candidate)) {
		seq += 1;
		candidate = `msg-${at}-${seq}`;
	}
	return candidate;
}
// src/host/team/silent-finish.ts
/**
* 命中「待回执」：任务仍 `running`、有未退休绑定、成员已停、且还没有门禁证据。
*
* `evidence` 缺失是必要条件：有证据说明门禁已经跑过，任务卡在 running 是另一码事。
*/
function isSilentFinish(facts) {
	const { task, binding, memberStopped } = facts;
	if (memberStopped !== true) return false;
	if (binding === void 0) return false;
	if (binding.retired === true) return false;
	if (binding.taskId !== task.id) return false;
	if (task.status !== "running") return false;
	if (task.evidence !== void 0) return false;
	return true;
}
/**
* 通知队长的一条消息正文：说清「谁停了、任务仍执行中」，并给出两条出路。
*
* 只描述事实与可选动作，不替队长做决定。
*/
function silentFinishBodyOf(memberName, task) {
	return `成员「${memberName.trim() === "" ? task.roleId : memberName.trim()}」已结束本轮但未提交回执，任务 ${task.id} 仍为执行中。两条出路：用 auto_team_message 让它继续，或用 auto_team_receipt 代跑门禁提交回执。`;
}
/**
* 打上「待回执」标记。幂等：已经有 `silentFinish` 时原样返回，**不刷新 `at`**。
*/
function withSilentFinish(task, at, memberId) {
	if (task.silentFinish !== void 0) return task;
	return {
		...task,
		silentFinish: {
			at,
			memberId
		}
	};
}
/** 清掉标记（任务离开 running 时用）；没有标记时原样返回。 */
function withoutSilentFinish(task) {
	if (task.silentFinish === void 0) return task;
	const { silentFinish: _silentFinish, ...rest } = task;
	return rest;
}
/** 面板/状态行用的布尔投影：客户端不要自己推，一律读宿主给出的这个值。 */
function awaitingReceiptOf(task) {
	return task.silentFinish !== void 0;
}
/**
* 快照任务行的**唯一**构造点：落盘任务 + `awaitingReceipt`。
*
* 三处展示（HTTP 快照、项目库任务行、`auto_team_status`）都从这里取，避免各写一份口径。
*/
function panelTaskViewOf(task) {
	return {
		...task,
		awaitingReceipt: awaitingReceiptOf(task)
	};
}
// src/host/team/route.ts
/** 派发前批量预校验：只有声明了模型的角色需要校验。 */
async function preflightRoutes(roles, port) {
	const ok = [];
	const failed = [];
	for (const role of roles) {
		const declared = role.model;
		if (!declared) {
			ok.push(role.id);
			continue;
		}
		let resolved = null;
		let error = "";
		try {
			resolved = await port.resolveRoute(declared);
		} catch (thrown) {
			resolved = null;
			error = thrown instanceof Error ? thrown.message : String(thrown);
		}
		if (resolved === null) {
			const label = describeRoute(role);
			failed.push({
				roleId: role.id,
				route: declared,
				label,
				error: error === "" ? `模型路由无法解析：${label}` : `模型路由无法解析：${label}（${error}）`
			});
			continue;
		}
		ok.push(role.id);
	}
	return {
		ok,
		failed
	};
}
/** 两条路由是否不等（null = 跟随会话默认；声明与实际的差异即漂移）。 */
function routeDrift(declared, actual) {
	return routeKey(declared) !== routeKey(actual);
}
/**
* 记录一次路由审计（AC-22 的证据）。
*
* - `actual === null`（宿主没给出实际路由）→ `unverified`，**不写成 ok**；
* - 声明 ≠ 实际 → `drift`，任务当场置 `failed`：派出去的人跑的不是用户配的模型，
*   继续跑只会产出「看起来完成了、其实用错模型」的假结果；
* - 一致 → `ok`。
*
* 同一 taskId 只保留一条最新审计（任务是审计的主体，不是每次事件各一条）；
* 任务状态与审计同时变化，面板读到的两者永远对应。
*/
function auditRoute(state, taskId, declared, actual, now) {
	const at = now ?? Date.now();
	const task = state.plan.tasks.find((item) => item.id === taskId);
	if (!task) return state;
	const verdict = actual === null ? "unverified" : routeDrift(declared, actual) ? "drift" : "ok";
	const audit = {
		taskId,
		roleId: task.roleId,
		declared,
		actual,
		at,
		verdict
	};
	const routeAudits = [...state.routeAudits.filter((item) => item.taskId !== taskId), audit];
	let next = {
		...state,
		routeAudits
	};
	if (verdict === "drift") {
		next = {
			...next,
			plan: {
				...next.plan,
				tasks: next.plan.tasks.map((item) => item.id === taskId ? withoutSilentFinish({
					...item,
					status: "failed"
				}) : item)
			}
		};
		next = appendMessage(next, makeMessage({
			from: "captain",
			to: "user",
			taskId,
			at,
			body: `路由漂移：任务「${task.title}」声明 ${describeRouteOf(declared)}，实际 ${describeRouteOf(actual)}。已停止该任务并标记失败，请核对角色模型（不会静默回退到队长模型）。`
		}));
	}
	return next;
}
/** 审计里的路由文本（不依赖 Role 对象，因为 declared/actual 是裸路由）。 */
function describeRouteOf(route) {
	if (!route) return "会话默认";
	const effort = route.reasoningEffort ? ` #${route.reasoningEffort}` : "";
	return `${route.provider}/${route.model}${effort}`;
}
function routeKey(route) {
	if (!route) return "session-default";
	return `${route.provider}/${route.model}${route.reasoningEffort ? `#${route.reasoningEffort}` : ""}`;
}
// src/host/team/scope-locks.ts
/**
* 视为持锁的状态：running 与它的门禁子阶段 gate，以及 r42 的 review（待人工验收）。
*
* review 必须持锁：门禁已通过、代码已是待验收的那一版，验收前被别人拿去改同一批文件，
* 验收的就是另一份代码了 —— 写域在这里不是「谁在写」而是「谁拥有这一版」。
*/
const HOLDER_STATUSES$1 = /* @__PURE__ */ new Set([
	"running",
	"gate",
	"review"
]);
function scopesOf(task) {
	const seen = /* @__PURE__ */ new Set();
	const scopes = [];
	for (const raw of task.writeScopes ?? []) {
		const scope = String(raw ?? "").trim();
		if (scope === "" || seen.has(scope)) continue;
		seen.add(scope);
		scopes.push(scope);
	}
	return scopes;
}
/** 当前持锁者（按计划顺序，只含 running|gate 且写域非空的任务）。 */
function scopeHoldersOf(state) {
	const bindings = state.bindings ?? [];
	const holders = [];
	for (const task of state.plan.tasks) {
		if (!HOLDER_STATUSES$1.has(task.status)) continue;
		const scopes = scopesOf(task);
		if (scopes.length === 0) continue;
		const binding = bindings.find((entry) => entry.taskId === task.id && !entry.retired);
		const holder = {
			taskId: task.id,
			scopes
		};
		if (binding && binding.name.trim() !== "") holder.member = binding.name;
		holders.push(holder);
	}
	return holders;
}
/** 任务与某个持有者是否冲突；返回冲突路径（已排序，取第一条做文案）。 */
function firstConflict(holders, task) {
	const scopes = scopesOf(task);
	if (scopes.length === 0) return null;
	for (const holder of holders) {
		if (holder.taskId === task.id) continue;
		const hits = conflictingScopes(holder.scopes, scopes);
		if (hits.length === 0) continue;
		return {
			holderTaskId: holder.taskId,
			path: hits.slice().sort()[0]
		};
	}
	return null;
}
/**
* 派发前判定：这条任务现在能不能起人。
*
* `claimed` 是本轮刚 spawn 的任务 id（状态可能还没在快照里体现，作为兜底口径）；
* 正常情况下它们已是 running，`scopeHoldersOf` 已经覆盖，所以这里只做二次确认。
*/
function waitFor(state, task, claimed = []) {
	const hit = firstConflict(scopeHoldersOf(state), task);
	if (hit) return hit;
	const scopes = scopesOf(task);
	if (scopes.length === 0) return null;
	for (const id of claimed) {
		if (id === task.id) continue;
		const other = state.plan.tasks.find((entry) => entry.id === id);
		if (!other) continue;
		const hits = conflictingScopes(scopesOf(other), scopes);
		if (hits.length > 0) return {
			holderTaskId: other.id,
			path: hits.slice().sort()[0]
		};
	}
	return null;
}
/**
* 按当前持锁情况重算等待关系（幂等）：冲突者刷新 waitingOn/waitReason，无人冲突则 waiting → pending。
*
* 只在计划可派发（draft/dispatching）时由 dispatch 调用——暂停/终止的计划不允许被改状态。
* 刻意**不**把 pending/ready 任务转成 waiting：那样依赖没满足的任务也会显示「等待写域」，
* 面板会把 blocked 误读成 waiting，而且 waitReason 会随每轮重算漂移。
*/
function applyScopeWaits(state, now) {
	const holders = scopeHoldersOf(state);
	let changed = false;
	const tasks = state.plan.tasks.map((task) => {
		if (task.status !== "waiting") return task;
		const hit = firstConflict(holders, task);
		if (!hit) {
			changed = true;
			const revived = {
				...task,
				status: "pending"
			};
			delete revived.waitingOn;
			delete revived.waitReason;
			return revived;
		}
		const waitingOn = [hit.holderTaskId];
		const waitReason = waitReasonOf(hit.holderTaskId, hit.path);
		if ((task.waitingOn ?? []).length === 1 && task.waitingOn?.[0] === hit.holderTaskId && task.waitReason === waitReason) return task;
		changed = true;
		return {
			...task,
			waitingOn,
			waitReason
		};
	});
	if (!changed) return state;
	return {
		...state,
		plan: {
			...state.plan,
			tasks
		}
	};
}
/** 等待者的可寻址名字：优先未 retired 的绑定名，其次任意历史绑定，最后 `task:<id>`。 */
function waiterNameOf(state, waiter) {
	const bindings = state.bindings ?? [];
	const any = bindings.find((entry) => entry.taskId === waiter.id && !entry.retired) ?? bindings.find((entry) => entry.taskId === waiter.id);
	if (any) return {
		name: any.name,
		memberId: any.memberId
	};
	return { name: `task:${waiter.id}` };
}
/** 释放通知正文（AC-18：释放者任务 id + 释放的路径 + 「可以接着改」）。 */
function releaseMessageBody(holder, path, waiter) {
	return `${holder.id} 已结束并释放 ${path}，你可以接着改（任务 ${waiter.id}）。`;
}
/** 同一 (holder, waiter) 的释放序号：用于 `rel-<holder>-<waiter>-<seq>` 幂等键。 */
function nextReleaseSeq(messages, holderId, waiterId) {
	const prefix = `rel-${holderId}-${waiterId}-`;
	let max = 0;
	for (const message of messages) {
		const id = message.messageId ?? "";
		if (!id.startsWith(prefix)) continue;
		const tail = Number(id.slice(prefix.length));
		if (Number.isFinite(tail) && tail > max) max = tail;
	}
	return max + 1;
}
/**
* 释放写域：给每个**真的在等这条任务**的等待者追加恰一条通知（AC-18）。
*
* 三个必须守住的点：
*  1. 只通知「写域与它真的冲突」且（未指定 waitingOn 或 waitingOn 含它）的等待者；
*  2. 幂等：messageId = `rel-<holder>-<waiter>-<seq>`，重复释放不会写第二条；
*  3. 只改消息账本，不改任务状态——等待者由 `applyScopeWaits` 放回 pending，
*     「状态权威、消息是通知」两边各管一件事，避免这里顺手把任务改活。
*/
function releaseScopes(state, holderTaskId, at) {
	const holder = state.plan.tasks.find((task) => task.id === holderTaskId);
	if (!holder) return state;
	const holderScopes = scopesOf(holder);
	if (holderScopes.length === 0) return state;
	const waiters = state.plan.tasks.filter((task) => task.status === "waiting" && task.id !== holder.id);
	if (waiters.length === 0) return state;
	let next = state;
	for (const waiter of waiters) {
		const hits = conflictingScopes(holderScopes, scopesOf(waiter));
		if (hits.length === 0) continue;
		const waitingOn = waiter.waitingOn ?? [];
		if (waitingOn.length > 0 && !waitingOn.includes(holder.id)) continue;
		const path = hits.slice().sort()[0];
		const seq = nextReleaseSeq(next.messages ?? [], holder.id, waiter.id);
		const messageId = `rel-${holder.id}-${waiter.id}-${seq}`;
		if ((next.messages ?? []).some((message) => message.messageId === messageId)) continue;
		const target = waiterNameOf(next, waiter);
		const record = {
			at,
			from: "captain",
			to: target.name,
			taskId: waiter.id,
			body: releaseMessageBody(holder, path, waiter),
			messageId
		};
		if (target.memberId !== void 0) record.toMemberId = target.memberId;
		next = appendMessage(next, record);
	}
	return applyScopeWaits(next, at);
}
// src/host/team/dispatch.ts
/** 可读段每段字符上限（只服务可读性，身份由哈希承担）。 */
const READABLE_MAX = 20;
/** 消息账本里短任务标签的字符上限（含省略号；r28）。 */
const TASK_LABEL_MAX = 60;
/**
* 返工卡里门禁证据尾部的字符上限（r64）。
*
* 证据 `tail` 默认就有 `GATE_TAIL_CHARS` 那么大，返工卡再原样贴进去会让成员上下文与
* run JSON 账本同时膨胀；1200 字符足够看清失败现场（错误行一般在前几十行），
* 超出部分**必须**在文案里显式注明截断 —— 静默截断会让成员误以为输出就到这里。
*/
const REWORK_TAIL_MAX = 1200;
/**
* r64 的三条账本通知标识：写在 `body` 开头，既是人眼可见的分类，也是**幂等判据**
* （同 taskId + 同标识只写一次，避免每个 tick 都刷一条）。
*/
const REWORK_CARD_MARK = "【返工派发】";
const DELIVERY_FAILED_MARK = "【投递失败】";
const REWORK_EXHAUSTED_MARK = "【返工用尽】";
/** 身份短哈希位数（base36 末 6 位）。 */
const HASH_LEN = 6;
/**
* 可读段总预算 = 48(上限) - 6(哈希) - 1(连接符) = 41。
*
* 截断**只裁可读段，永不裁哈希** —— 否则两个 40 字长的 id 截断后会重新撞成同名（缺陷复发）。
* 上限引用 `HOST_MEMBER_NAME_MAX` 字面量，不在本文件重写 48（config.ts 的注释要求同源）。
*/
const NAME_BUDGET = 41;
/**
* 归一化：**只用于可读段**，不承担身份编码。
*
* 宿主 `memberName()` 的硬契约是 lower-kebab（`HOST_MEMBER_NAME`，见 config.ts），而
* `roleId` / `taskId` 是模型自填的（`Login_Flow`、`t 1`、`重构-登录` 都可能出现），
* 所以可读段必须折叠成 `[a-z0-9-]`：大写折小写、非字符连续段折单个 `-`、去掉首尾 `-`。
*/
function slugify(raw) {
	return raw.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, READABLE_MAX).replace(/-+$/g, "");
}
/**
* 身份短哈希：FNV-1a 32 位 → base36 末 `len` 位。
*
* 输入是**原始**（未归一、未截断）字符串，因此两个只差大小写/分隔符、或只差末尾若干字符的
* id 也必然得到不同哈希 —— 这是「两个中文 id 归一后同为空」不再塌缩的全部原因。
* 纯 `charCodeAt` + `Math.imul` 算术：无 locale、无 `Intl`、无 `crypto`、无随机/时间输入，
* 跨进程跨平台确定（AC-3）。
*/
function shortIdentityHash(raw, len = HASH_LEN) {
	let h = 2166136261;
	for (let i = 0; i < raw.length; i += 1) {
		h ^= raw.charCodeAt(i);
		h = Math.imul(h, 16777619) >>> 0;
	}
	return h.toString(36).padStart(len, "0").slice(-len);
}
/**
* 成员名 = `<可读 role>-<可读 task>-<身份短哈希>`（可读段为空时用 `member` 兜底）。
*
* 确定性是 AC-17 的地基——同一 `(roleId, taskId, runId)` 无论第几次派发、在哪个进程里都得到
* 同一个名字，宿主重启后能靠它把任务重新绑回成员。
*
* `runId` 参与身份哈希（2026-11-23）：宿主对成员名是**全局登记**，而 `t1` 这类 taskId 每个 run
* 都会重复；只哈希 `roleId+taskId` 会让不同 run/session 的同一对 (role, task) 算出同名，
* 落到别人已占用的名字上（真机事故 `dev-t3-xog3bd 已被占用` 反复起不了人）。不传 `runId`
* 时保留旧形态，供历史数据与单测使用。
*
* 为什么**先编码身份段再归一化**（而不是旧实现的「整体归一化」）：`dev/登录流程` 与
* `dev/注册接口` 归一后都是 `dev`，第二个就绪任务被宿主当成重名拒绝、永久 pending。
* 身份段取原始串哈希，与可读段是否被截断无关，故名字两两不等（AC-1/AC-2）。
*
* 代价（如实记录）：纯中文 id 的可读段必然为空，名字形如 `dev-4k2m9a`，肉眼认不出是哪个任务；
* 可读性由面板/消息里始终携带的 `taskId` + 标题承担，不靠名字自解释。
*/
function memberNameFor(task, runId) {
	const hash = shortIdentityHash(typeof runId === "string" && runId !== "" ? `${task.roleId}\u0000${task.id}\u0000${runId}` : `${task.roleId}\u0000${task.id}`);
	const head = [slugify(task.roleId), slugify(task.id)].filter((part) => part !== "").join("-");
	const base = head === "" ? "member" : head;
	const trimmed = base.length > NAME_BUDGET ? base.slice(0, NAME_BUDGET).replace(/-+$/g, "") : base;
	return `${trimmed === "" ? "member" : trimmed}-${hash}`;
}
/**
* 给 base 追加消歧序号，**只压可读段、逐字保留身份哈希**（AC-2）。
*
* 为什么不能简单 `base.slice(0, 48 - tail.length) + tail`：那会把 6 位身份哈希截掉一半，
* 两个长 id 消歧后重新撞成同名 —— 正是 R2-1 缺陷的复发路径。哈希是唯一身份，永远不动。
*/
/** 身份哈希段的样子（`-<HASH_LEN 位 36 进制>`）：长度只在 `HASH_LEN` 一处定义，不许两处各自演化。 */
const HASH_TAIL = new RegExp(`-([a-z0-9]{${HASH_LEN}})$`);
function withNameSuffix(base, suffix) {
	if (!Number.isInteger(suffix) || suffix <= 0) return base;
	const tail = `-${suffix}`;
	if (base.length + tail.length <= 48) return `${base}${tail}`;
	const match = HASH_TAIL.exec(base);
	if (!match) return `${base.slice(0, 48 - tail.length).replace(/-+$/g, "")}${tail}`;
	const hash = match[1];
	const readable = base.slice(0, base.length - hash.length - 1);
	const budget = 48 - hash.length - 1 - tail.length;
	if (budget <= 0) return `${hash}${tail}`;
	const trimmed = readable.slice(0, budget).replace(/-+$/g, "");
	return `${trimmed === "" ? "member".slice(0, budget) : trimmed}-${hash}${tail}`;
}
/**
* 宿主 spawn 失败文案是否属于「成员名已被占用」。
*
* 为什么必须识别它：`allocateMemberNames` 只能看见**当前 run 的 binding + 当前会话的成员树**，
* 而宿主对成员名的登记是**全局**的——别的会话里同名的成员不会出现在 `listMembers(root)` 里，
* 第一轮仍会挑到已被占用的本名（真机事故：`dev-t3-xog3bd 已被占用` 反复起不了人）。
* 只对 spawn 失败文案做判断，误判只会多试几个后缀，不会改变任务语义。
*/
function isMemberNameCollisionError(message) {
	const text = typeof message === "string" ? message : "";
	if (/已被占用|已被使用|已存在同名|重名|同名成员|成员名.*(?:冲突|占用)/.test(text)) return true;
	return /(?:member\s+)?name.{0,40}(?:already\s+(?:exists?|in\s+use|taken)|duplicate|conflict|occupied)|duplicate\s+(?:member\s+)?name/i.test(text);
}
/**
* 宿主「并发/活跃子成员上限」类失败：这是**名额暂时不够**，不是任务错误。
*
* 旧实现把它记进 `errors`，自动派发据此累计「连续失败」→ 3 次后永久停手，于是第一张卡
* 在跑、后续 pending 卡再也不动。这里降级为 `CONCURRENCY_FULL` skip：不写错误、不累计退避，
* 等正在跑的成员结束后下一轮自然补位。
*/
function isHostConcurrencyError(message) {
	const text = typeof message === "string" ? message : "";
	return /active\s+child\s+limit|too\s+many\s+(?:children|concurrent)|并发.*(?:上限|已满)|活跃子.*上限/i.test(text);
}
/**
* 找下一个可用候选：跳过 `used`（本轮已分配/已占用）与 `plannedBases`（别的任务的本名）。
*
* 从 `-2` 开始（本名已试过），不重复当前候选；序号空间与分配器共用 `withNameSuffix`，
* 因此 48 字符上限与身份哈希保留规则完全一致。
*/
function nextCollisionName(base, current, used, plannedBases = /* @__PURE__ */ new Set(), maxSuffix = 99) {
	for (let suffix = 2; suffix <= maxSuffix; suffix += 1) {
		const candidate = withNameSuffix(base, suffix);
		if (candidate === current) continue;
		if (used.has(candidate)) continue;
		if (plannedBases.has(candidate)) continue;
		return candidate;
	}
	return null;
}
/**
* 一次性算完全计划任务的名字分配（AC-1/AC-3/AC-4）。
*
* **纯函数**：不读状态、不看 `ready` 顺序、无时间无随机 —— 输入集合相同则输出相同。
* 这是「循环前一次算完」这条性质的落地形式：边派边算会让名字可用性取决于任务顺序，
* 恢复后顺序一变，重绑就会翻倍（R2-1 已确立的反面教材）。
*
* 候选可用 ⇔ 未被占用 **且** 不是别的任务的本名（AC-4 不抢名）：
* 只挑「第一个空号」的实现会把 `dev-2` 抢走，让本名就是 `dev-2` 的任务无处可去。
*/
function allocateMemberNames(tasks, options = {}) {
	const nameOf = options.nameOf ?? memberNameFor;
	const maxSuffix = options.maxSuffix ?? 99;
	const order = [];
	const baseOf = /* @__PURE__ */ new Map();
	for (const task of tasks) {
		if (baseOf.has(task.id)) continue;
		baseOf.set(task.id, nameOf(task));
		order.push(task.id);
	}
	const bindingOfTask = /* @__PURE__ */ new Map();
	const taken = /* @__PURE__ */ new Set();
	for (const item of options.reserved ?? []) {
		bindingOfTask.set(item.taskId, item.name);
		taken.add(item.name);
	}
	for (const name of options.hostNames ?? []) taken.add(name);
	const byBase = /* @__PURE__ */ new Map();
	for (const taskId of order) {
		const base = baseOf.get(taskId);
		const owners = byBase.get(base);
		if (owners) owners.push(taskId);
		else byBase.set(base, [taskId]);
	}
	const result = /* @__PURE__ */ new Map();
	for (const taskId of order) {
		const base = baseOf.get(taskId);
		const reuse = bindingOfTask.get(taskId);
		if (reuse !== void 0) {
			result.set(taskId, {
				taskId,
				base,
				final: reuse,
				suffix: 0,
				reused: true
			});
			continue;
		}
		const usable = (candidate) => {
			if (taken.has(candidate)) return false;
			if (candidate === base) return true;
			const owners = byBase.get(candidate);
			return !owners || owners.every((owner) => owner === taskId);
		};
		let final = usable(base) ? base : null;
		let suffix = 0;
		if (final === null) for (let n = 2; n <= maxSuffix; n += 1) {
			const candidate = withNameSuffix(base, n);
			if (!usable(candidate)) continue;
			final = candidate;
			suffix = n;
			break;
		}
		if (final === null) {
			result.set(taskId, {
				taskId,
				base,
				final: base,
				suffix: null,
				reused: false
			});
			continue;
		}
		taken.add(final);
		result.set(taskId, {
			taskId,
			base,
			final,
			suffix,
			reused: false
		});
	}
	return result;
}
/** 在飞任务数：running + gate（gate 期间成员仍占着一个并发位）。 */
function runningCount(tasks) {
	return tasks.filter((task) => task.status === "running" || task.status === "gate").length;
}
/** 成员空闲的判据：它上一个任务已经收口 —— 这一轮不会再产出，可以被派新活。 */
const MEMBER_FREE_TASK_STATUSES = /* @__PURE__ */ new Set([
	"done",
	"failed",
	"cancelled",
	"skipped"
]);
/**
* 宿主名单里**不能**再派活的状态。`inactive` 刻意不在里面：那是「这一轮跑完了」，
* 续聊消息能把它唤醒（把 inactive 当死亡会让我们白白多建一个成员）。
*/
const NON_REUSABLE_MEMBER_STATUSES = /* @__PURE__ */ new Set([
	"failed",
	"stopped",
	"terminated",
	"provisioning",
	"stopping"
]);
/** 一条 binding 是否允许复用：未退休、不在停止过程中、且记着角色。 */
function reusableBinding(binding) {
	return binding.retired !== true && binding.stopping !== true && typeof binding.roleId === "string" && binding.roleId !== "";
}
function auditOf(state, taskId) {
	const audit = state.routeAudits.find((item) => item.taskId === taskId);
	if (!audit) return null;
	return {
		declared: audit.declared ?? null,
		actual: audit.actual ?? null
	};
}
/**
* 收集本次派发可复用的空闲成员：**当前 run** 已收口任务的绑定 + **同一会话其他已收口 run**
* 的绑定。
*
* 跨 run 是必须的：每轮需求都是一个新 runId、`bindings` 从空开始，只扫本 run 等于没修
* （「跑两轮就把名额用完」正是跨 run 的场景）。
*/
function collectReuseCandidates(state, store) {
	const out = [];
	const add = (run, binding) => {
		if (!reusableBinding(binding)) return;
		const task = run.plan.tasks.find((item) => item.id === binding.taskId);
		if (!task || !MEMBER_FREE_TASK_STATUSES.has(task.status)) return;
		out.push({
			roleId: binding.roleId,
			memberId: binding.memberId,
			name: binding.name,
			audit: auditOf(run, binding.taskId)
		});
	};
	for (const binding of state.bindings) add(state, binding);
	let summaries;
	try {
		summaries = store.list();
	} catch {
		return out;
	}
	for (const summary of summaries) {
		if (summary.runId === state.plan.runId || summary.sessionId !== state.plan.sessionId) continue;
		if (summary.status !== "terminated" && summary.status !== "cancelled") continue;
		const run = store.load(summary.runId);
		if (run === null) continue;
		for (const binding of run.bindings) add(run, binding);
	}
	return out;
}
/**
* 复用前的路由一致性（AC-22 的「不静默换模型」同样适用于复用）。
*
* 判据：上个任务**声明**的路由必须与本次角色声明一致；若上个任务测到了**实际**路由，
* 实际值也必须一致（漂移过的成员不能被派去跑新任务，否则 drift 就绕过了审计）。
*/
function routeReusable(role, audit) {
	const declared = role.model ?? null;
	if (audit === null) return declared === null;
	if (routeDrift(declared, audit.declared)) return false;
	if (audit.actual !== null && routeDrift(declared, audit.actual)) return false;
	return true;
}
/**
* 选一个可复用的空闲成员：同角色 + 宿主名单里没死 + 本次派发尚未占用 + 路由一致。
*
* 名单不可得（`members === null`）时调用方不应调用本函数 —— 宁可多建一个成员，也不把活
* 派给一个可能已经死掉的上下文。
*/
function pickReuseCandidate(candidates, role, members, claimed, busy) {
	for (const candidate of candidates) {
		if (candidate.roleId !== role.id) continue;
		if (claimed.has(candidate.memberId)) continue;
		if (busy.has(candidate.memberId)) continue;
		if (!routeReusable(role, candidate.audit)) continue;
		const member = members.find((item) => item.id === candidate.memberId) ?? members.find((item) => item.name === candidate.name && item.name !== "");
		if (!member) continue;
		const status = typeof member.status === "string" ? member.status.toLowerCase() : "";
		if (NON_REUSABLE_MEMBER_STATUSES.has(status)) continue;
		const name = typeof member.name === "string" && member.name !== "" ? member.name : candidate.name;
		return {
			...candidate,
			memberId: member.id,
			name
		};
	}
	return null;
}
/**
* 复用闸门的路由一致性判据（r27）。
*
* 只比较 provider/model（`reasoningEffort` 不参与：会话默认可能补上默认档位，但那不代表
* 成员跑错了模型）。缺失语义：
*  - 目标与成员两边都读不到 → 视为一致（旧宿主没有 `requestHeader.config`，不能因此永远不复用）；
*  - 只有一边读得到 → 视为不一致（无法确认成员跑的就是本次目标路由，宁可新建成员）；
*  - 两边都有但 provider 或 model 任一不同 → 不一致。
*/
function routeAllowsReuse(target, actual) {
	if (target === void 0 && actual === void 0) return true;
	if (target === void 0 || actual === void 0) return false;
	return target.provider === actual.provider && target.model === actual.model;
}
/** 活动流里的路由文本：读不到写「不可得」，不拿空串假装一个模型。 */
function routeTextOf(route) {
	return route === void 0 ? "不可得" : describeRouteOf(route);
}
/**
* 复用成员时发出的「新任务卡」正文（t5）：只含本次任务，不再重复角色 / 技能 / 团队记忆
* （那些已经在这个成员的上下文里），但上游交接必须带 —— 那是本任务新拿到的证据。
*/
function taskCardText(task, role, handoffs) {
	return [
		`## 新任务（${task.id}）：${task.title}`,
		`角色：${role?.name ?? task.roleId}。你继续以同一角色工作；上一个任务已经结束，本次只执行下面这一张任务卡。`,
		task.dependsOn.length > 0 ? `前置任务（已完成）：${task.dependsOn.join("、")}` : "",
		"",
		...handoffs.length > 0 ? [
			"## 上游交接",
			"以下内容由上游任务的门禁证据直接投递，不需要再问队长：",
			...handoffs,
			""
		] : [],
		"## 验收判定（必须实际执行并回报退出码）",
		task.acceptance === "" ? "（未声明；视为需要人工确认，不得自称完成）" : `\`${task.acceptance}\``,
		"",
		`完成后按验收判定回报回执（taskId = ${task.id}）；回执只针对本次任务，不要把上一个任务的结论混进来。`
	].filter((line) => line !== "").join("\n");
}
/**
* r29/r31：任务卡行号指针的软提示。spawn 与复用两条派发路径共用同一判据，避免只修一条。
*
* 只提示、不拦截；只在**首次派发**写一次。判据用 `state`（本次派发前的快照）：
* 复用时 `next.bindings` 已经追加了当前任务的 binding，拿 `next` 判会把首次派发误判成返工。
* 调用点负责把这条提示排在派发消息之后，并沿用同一个 `task.id` 归属。
*/
function appendMissingPointerHint(next, state, task, at) {
	const dispatchedBefore = (task.attempts ?? 0) > 0 || state.bindings.some((item) => item.taskId === task.id);
	const cardText = `${task.title}\n${(task.writeScopes ?? []).join("\n")}`;
	if (dispatchedBefore || hasLinePointer(cardText)) return next;
	return appendMessage(next, makeMessage({
		from: "captain",
		to: "user",
		taskId: task.id,
		at,
		body: `任务 ${task.id} 的任务卡未给 path:line 指针，成员需自行搜索定位`
	}));
}
/**
* 读真实返工上限：端口缺失、抛错、非有限数、非正数一律回落 `MAX_ATTEMPTS`。
*
* `applyReceipt` 侧也做同样的「?? MAX_ATTEMPTS」，但那边拿到的已经是宿主 settings 的数值；
* 这里再校验一次是因为端口来自装配层（可能读到损坏的 settings.json），文案绝不能写出
* 「第 2/0 次」或「第 2/NaN 次」。
*/
function maxAttemptsOf(deps) {
	if (!deps.maxAttempts) return 3;
	try {
		const value = deps.maxAttempts();
		return Number.isFinite(value) && value > 0 ? value : 3;
	} catch {
		return 3;
	}
}
/**
* 派发：把 ready 的任务按空闲并发位创建成员。
*
* 串行：整段（含 spawn 的 await 窗口）在 runId 锁内跑，**锁内重新 load** 一次状态 ——
* 调用方传进来的 `state` 只用于取锁键，绝不作为写盘判据（它可能已经在 await 里过期）。
*/
async function dispatchReady(state, deps) {
	const runId = state.plan.runId;
	return deps.store.withRunLock(runId, () => dispatchReadyLocked(state, deps));
}
async function dispatchReadyLocked(state, deps) {
	const now = deps.now ?? Date.now;
	const started = [];
	const skipped = [];
	const errors = [];
	const renamed = [];
	const snapshot = lockedSnapshot(deps.store, state);
	let next = snapshot;
	let changed = false;
	const planStatus = next.plan.status;
	if (planStatus !== "draft" && planStatus !== "dispatching") {
		for (const task of next.plan.tasks) if (task.status === "pending" || task.status === "ready") skipped.push({
			taskId: task.id,
			reason: "NO_PLAN"
		});
		return {
			state: next,
			started,
			skipped,
			errors,
			renamed
		};
	}
	const forced = new Set(next.forceParallel ?? []);
	const revived = reviveForcedWaits(next, forced);
	if (revived !== next) {
		next = revived;
		changed = true;
	}
	const settledWaits = applyScopeWaits(next, now());
	if (settledWaits !== next) {
		next = settledWaits;
		changed = true;
	}
	let members = null;
	try {
		members = await deps.listMembers();
	} catch {
		members = null;
	}
	const convened = await conveneReviewers(next, {
		roles: deps.roles,
		spawn: deps.spawn,
		buildPrompt: deps.buildPrompt,
		listMembers: deps.listMembers,
		sendMessage: deps.sendMessage,
		now,
		hostMembers: members
	});
	if (convened.state !== next) {
		next = convened.state;
		changed = true;
	}
	const hostLimit = deps.hostConcurrency ? deps.hostConcurrency().limit : 3;
	const planned = next.plan.maxConcurrent > 0 ? next.plan.maxConcurrent : 3;
	let slots = Math.max(1, Math.min(planned, hostLimit, 8)) - runningCount(next.plan.tasks);
	const depsDone = (task) => task.dependsOn.every((dep) => {
		const upstream = next.plan.tasks.find((item) => item.id === dep);
		return upstream !== void 0 && depSatisfied(upstream.status);
	});
	const recoverable = next.plan.tasks.filter((task) => task.status === "interrupted" && depsDone(task)).map((task) => task.id);
	const ready = [.../* @__PURE__ */ new Set([...readyTasks(next.plan.tasks), ...recoverable])];
	if (ready.length === 0) {
		if (changed) saveWithCas(deps.store, next);
		return {
			state: next,
			started,
			skipped,
			errors,
			renamed
		};
	}
	if (slots <= 0) {
		for (const taskId of ready) skipped.push({
			taskId,
			reason: "CONCURRENCY_FULL"
		});
		if (changed) saveWithCas(deps.store, next);
		return {
			state: next,
			started,
			skipped,
			errors,
			renamed
		};
	}
	const nameOf = deps.memberNameFor ?? ((task) => memberNameFor(task, next.plan.runId));
	const reserved = next.bindings.filter((binding) => binding.retired !== true).map((binding) => ({
		taskId: binding.taskId,
		name: binding.name
	}));
	const hostNames = members === null ? [] : members.map((member) => member.name);
	const names = allocateMemberNames(next.plan.tasks, {
		nameOf,
		reserved,
		hostNames
	});
	/**
	* 本轮所有「已占用 / 已分配」的名字 + 全部任务的本名。
	*
	* 消歧重试用：宿主可能拒绝一个 allocator 看不见的名字（别的会话占用），此时在同一轮里
	* 继续试 `-2/-3…`；每试一个就写进这里，后续任务不会抢同一个候选。
	*/
	const nameUniverse = /* @__PURE__ */ new Set([
		...reserved.map((item) => item.name),
		...hostNames,
		...[...names.values()].map((item) => item.final)
	]);
	const plannedBases = new Set([...names.values()].map((item) => item.base));
	const reuseCandidates = members === null ? [] : collectReuseCandidates(next, deps.store);
	const claimedMembers = /* @__PURE__ */ new Set();
	const busyMembers = new Set(next.bindings.filter((item) => {
		if (item.retired === true) return false;
		const task = next.plan.tasks.find((candidate) => candidate.id === item.taskId);
		return task === void 0 || !MEMBER_FREE_TASK_STATUSES.has(task.status);
	}).map((item) => item.memberId));
	for (const taskId of ready) {
		const task = next.plan.tasks.find((item) => item.id === taskId);
		if (!task) continue;
		if (task.dependsOn.filter((dep) => {
			const upstream = next.plan.tasks.find((item) => item.id === dep);
			return !upstream || !depSatisfied(upstream.status);
		}).length > 0) {
			next = patchTask(next, taskId, { status: "blocked" });
			changed = true;
			continue;
		}
		const conflict = forced.has(taskId) ? null : waitFor(next, task, started);
		if (conflict) {
			next = patchTask(next, taskId, {
				status: "waiting",
				waitingOn: [conflict.holderTaskId],
				waitReason: waitReasonOf(conflict.holderTaskId, conflict.path)
			});
			changed = true;
			continue;
		}
		if (slots <= 0) {
			skipped.push({
				taskId,
				reason: "CONCURRENCY_FULL"
			});
			continue;
		}
		const role = deps.roles.get(task.roleId);
		if (!role) {
			skipped.push({
				taskId,
				reason: "ROLE_UNAVAILABLE"
			});
			continue;
		}
		const binding = liveBinding(next, taskId);
		if (binding) {
			if (members === null || members.some((member) => member.id === binding.memberId || member.name === binding.name)) {
				const at = now();
				const text = task.status === "rework" ? reworkCardText(task, maxAttemptsOf(deps)) : resumeText(task);
				let deliveryError = null;
				if (deps.sendMessage) try {
					const sent = await deps.sendMessage(binding.memberId, text, next.plan.sessionId);
					if (sent.ok === false) deliveryError = sent.error ?? `宿主返回 ok=false${sent.code ? `（${sent.code}）` : ""}`;
				} catch (error) {
					deliveryError = messageOf$3(error);
				}
				if (deliveryError !== null) {
					const attempts = task.attempts ?? 0;
					next = patchTask(next, taskId, { lastDispatchError: `续跑消息未送达：${deliveryError}` });
					next = appendCaptainNotice(next, {
						taskId,
						at,
						mark: DELIVERY_FAILED_MARK,
						body: `${DELIVERY_FAILED_MARK}任务 ${taskId}「${taskLabelOf(task)}」续跑消息未送达（${deliveryError}）；任务保持原状态（${task.status}，当前 ${attempts}/${maxAttemptsOf(deps)} 次），下一轮 tick 自动重试。下一步：改验收后重跑 / 在面板上重派 / 取消。`
					});
					changed = true;
					skipped.push({
						taskId,
						reason: "DELIVERY_FAILED"
					});
					continue;
				}
				next = clearDispatchError(next, taskId);
				next = appendMessage(next, makeMessage({
					from: "captain",
					to: binding.name,
					toMemberId: binding.memberId,
					taskId,
					at,
					body: text
				}));
				next = patchTask(next, taskId, {
					status: task.status === "gate" ? "gate" : "running",
					memberId: binding.memberId,
					lastResumeAt: at,
					lastResumeStatus: task.status
				});
				changed = true;
				skipped.push({
					taskId,
					reason: "ALREADY_RUNNING"
				});
				continue;
			}
			next = {
				...next,
				bindings: next.bindings.map((item) => item.taskId === taskId && !item.retired ? {
					...item,
					retired: true
				} : item)
			};
			changed = true;
		}
		if (role.model && deps.routePort) {
			if ((await preflightRoutes([role], deps.routePort)).failed.length > 0) {
				skipped.push({
					taskId,
					reason: "MODEL_UNRESOLVABLE"
				});
				continue;
			}
		}
		if (deps.sendMessage && members !== null) {
			const reusable = pickReuseCandidate(reuseCandidates, role, members, claimedMembers, busyMembers);
			if (reusable) {
				const targetRoute = role.model ?? deps.readCallerRoute?.() ?? deps.readSessionRoute?.(next.plan.sessionId);
				const actualRoute = deps.readSessionRoute?.(reusable.memberId);
				if (!(deps.readSessionRoute === void 0 || routeAllowsReuse(targetRoute, actualRoute))) {
					const at = now();
					next = appendMessage(next, makeMessage({
						from: "captain",
						to: "user",
						taskId,
						at,
						body: `成员 ${reusable.name} 的模型是 ${routeTextOf(actualRoute)}，本次目标模型是 ${routeTextOf(targetRoute)}，模型不一致，改为新建成员`
					}));
					changed = true;
					claimedMembers.add(reusable.memberId);
				} else {
					let card = "";
					try {
						card = taskCardText(task, role, handoffBodiesFor(next.messages, taskId));
					} catch (error) {
						errors.push({
							taskId,
							error: `生成提示词失败：${messageOf$3(error)}`
						});
						continue;
					}
					let sent = false;
					try {
						sent = (await deps.sendMessage(reusable.memberId, card, next.plan.sessionId)).ok === true;
					} catch {
						sent = false;
					}
					if (!sent) claimedMembers.add(reusable.memberId);
					else {
						const at = now();
						const progressRest = { ...next.progress ?? {} };
						delete progressRest[reusable.memberId];
						next = {
							...next,
							bindings: [...next.bindings, {
								taskId,
								roleId: task.roleId,
								memberId: reusable.memberId,
								name: reusable.name,
								spawnedAt: at
							}],
							...next.progress === void 0 ? {} : { progress: progressRest }
						};
						next = patchTask(next, taskId, {
							status: "running",
							memberId: reusable.memberId,
							attempts: task.attempts ?? 0
						});
						next = stampTaskTime(next, taskId, { startedAt: at });
						if (role.model) {
							const liveActual = deps.readSessionRoute?.(reusable.memberId);
							next = auditRoute(next, taskId, role.model, liveActual ?? reusable.audit?.actual ?? null, at);
						}
						next = appendMessage(next, makeMessage({
							from: "captain",
							to: reusable.name,
							toMemberId: reusable.memberId,
							taskId,
							at,
							body: card
						}));
						next = appendMissingPointerHint(next, snapshot, task, at);
						started.push(taskId);
						claimedMembers.add(reusable.memberId);
						changed = true;
						slots -= 1;
						continue;
					}
				}
			}
		}
		const assignment = names.get(taskId);
		if (!assignment || assignment.suffix === null) {
			errors.push({
				taskId,
				code: "MEMBER_NAME_COLLISION",
				error: `成员名冲突：${assignment?.base ?? nameOf(task)} 的序号候选（-2…-99）全部被占用；本次不派发（请修改任务 id 或角色）`
			});
			continue;
		}
		const name = assignment.final;
		const reusedName = next.bindings.some((item) => item.taskId === taskId && item.name === name);
		let spawnName = name;
		let prompt;
		try {
			prompt = deps.buildPrompt({
				plan: next.plan,
				task,
				role,
				name: spawnName,
				handoffs: handoffBodiesFor(next.messages, taskId)
			});
		} catch (error) {
			errors.push({
				taskId,
				error: `生成提示词失败：${messageOf$3(error)}`
			});
			continue;
		}
		let spawned;
		try {
			spawned = await deps.spawn({
				plan: next.plan,
				task,
				role,
				name: spawnName,
				prompt
			});
		} catch (error) {
			spawned = {
				ok: false,
				error: messageOf$3(error)
			};
		}
		const retryBase = reusedName ? spawnName : assignment.base;
		let collisions = 0;
		let retryPromptError;
		while (spawned.ok === false && collisions < 24 && isMemberNameCollisionError(spawned.error)) {
			const candidate = nextCollisionName(retryBase, spawnName, nameUniverse, plannedBases);
			if (candidate === null) break;
			try {
				prompt = deps.buildPrompt({
					plan: next.plan,
					task,
					role,
					name: candidate,
					handoffs: handoffBodiesFor(next.messages, taskId)
				});
			} catch (error) {
				retryPromptError = `生成提示词失败：${messageOf$3(error)}`;
				break;
			}
			nameUniverse.add(candidate);
			spawnName = candidate;
			collisions += 1;
			try {
				spawned = await deps.spawn({
					plan: next.plan,
					task,
					role,
					name: spawnName,
					prompt
				});
			} catch (error) {
				spawned = {
					ok: false,
					error: messageOf$3(error)
				};
			}
		}
		if (spawned.ok === false) {
			if (retryPromptError !== void 0) errors.push({
				taskId,
				error: retryPromptError
			});
			else if (isHostConcurrencyError(spawned.error)) {
				skipped.push({
					taskId,
					reason: "CONCURRENCY_FULL"
				});
				slots = 0;
			} else if (isMemberNameCollisionError(spawned.error)) errors.push({
				taskId,
				code: "MEMBER_NAME_COLLISION",
				error: `成员名冲突：${spawned.error}（本轮已尝试 ${collisions} 个序号候选仍未成功；请稍后重试，或修改任务 id / 角色）`
			});
			else errors.push({
				taskId,
				error: spawned.error
			});
			continue;
		}
		try {
			const at = now();
			next = {
				...next,
				bindings: [...next.bindings, {
					taskId,
					roleId: task.roleId,
					memberId: spawned.memberId,
					name: spawnName,
					spawnedAt: at
				}]
			};
			next = patchTask(next, taskId, {
				status: "running",
				memberId: spawned.memberId,
				attempts: task.attempts ?? 0
			});
			next = stampTaskTime(next, taskId, { startedAt: at });
			if (role.model) next = auditRoute(next, taskId, role.model, deps.readSessionRoute?.(spawned.memberId) ?? spawned.actual ?? null, at);
			next = appendMessage(next, makeMessage({
				from: "captain",
				to: spawnName,
				toMemberId: spawned.memberId,
				taskId,
				at,
				body: `任务 ${task.id}「${taskLabelOf(task)}」已派发给你（角色 ${role.name}）。验收判定：${task.acceptance === "" ? "（未声明，需人工确认）" : task.acceptance}`
			}));
			next = appendMissingPointerHint(next, snapshot, task, at);
			started.push(taskId);
			if (spawnName !== assignment.base && (spawnName !== name || !reusedName)) renamed.push({
				taskId,
				base: retryBase,
				final: spawnName
			});
			changed = true;
			slots -= 1;
		} catch (error) {
			errors.push({
				taskId,
				error: messageOf$3(error)
			});
		}
	}
	if (changed) saveWithCas(deps.store, next);
	return {
		state: next,
		started,
		skipped,
		errors,
		renamed
	};
}
/**
* 幂等恢复（AC-17）：只认「成员还在不在」，不猜、不自动建人。
*
* 判据：`lastResumeAt + RESUME_DEBOUNCE_MS` 内的第二次调用必须 `resumed=0 && unchanged=true`，
* 且**不新增 binding**（成员数两次相等）——这样面板「续跑」按钮连点也不会造出一堆重复成员。
*/
async function resumeRun(state, deps) {
	const runId = state.plan.runId;
	return deps.store.withRunLock(runId, () => resumeRunLocked(state, deps));
}
async function resumeRunLocked(state, deps) {
	const now = deps.now ?? Date.now;
	let next = lockedSnapshot(deps.store, state);
	let resumed = 0;
	let skipped = 0;
	let changedCount = 0;
	const candidates = next.plan.tasks.filter((task) => task.status === "running" || task.status === "gate" || task.status === "interrupted");
	if (candidates.length === 0) return {
		state: next,
		resumed,
		skipped,
		unchanged: true
	};
	let members = null;
	try {
		members = await deps.listMembers();
	} catch {
		return {
			state: next,
			resumed,
			skipped: candidates.length,
			unchanged: true
		};
	}
	for (const task of candidates) {
		const binding = liveBinding(next, task.id);
		if (!binding) {
			if (task.status !== "interrupted") {
				next = patchTask(next, task.id, { status: "interrupted" });
				next = releaseScopes(next, task.id, now());
				changedCount += 1;
			} else skipped += 1;
			continue;
		}
		if (!members.find((member) => member.id === binding.memberId || member.name === binding.name)) {
			if (task.status !== "interrupted") {
				next = patchTask(next, task.id, { status: "interrupted" });
				next = {
					...next,
					bindings: next.bindings.map((item) => item.taskId === task.id && !item.retired ? {
						...item,
						retired: true
					} : item)
				};
				next = releaseScopes(next, task.id, now());
				changedCount += 1;
			} else skipped += 1;
			continue;
		}
		const at = now();
		if (task.lastResumeStatus === task.status && at - (task.lastResumeAt ?? 0) < 3e3) {
			skipped += 1;
			continue;
		}
		const text = resumeText(task);
		if (deps.sendMessage) try {
			await deps.sendMessage(binding.memberId, text, next.plan.sessionId);
		} catch {}
		next = patchTask(next, task.id, {
			lastResumeAt: at,
			lastResumeStatus: task.status,
			memberId: binding.memberId
		});
		next = appendMessage(next, makeMessage({
			from: "captain",
			to: binding.name,
			toMemberId: binding.memberId,
			taskId: task.id,
			at,
			body: text
		}));
		resumed += 1;
		changedCount += 1;
	}
	if (changedCount > 0) saveWithCas(deps.store, next);
	return {
		state: next,
		resumed,
		skipped,
		unchanged: resumed === 0 && changedCount === 0
	};
}
/**
* 门禁通过后是否要先转「待验收」（r42，`settings.reviewPolicy`）。
*
* - `off`：一律不要（旧行为，门禁通过直接 done）；
* - `all`：一律要；
* - `code`（缺省）：`writeScopes` 命中 `src/` 才算 —— 只有改产品代码的任务值得人工看一眼，
*   文档/日志类改动不占人工验收。
*
* 纯函数，宿主与单测共用；口径只此一处（bridge 与 applyReceipt 的调用方都读它）。
*/
function needsReviewOf(task, policy) {
	if (policy === "off") return false;
	if (policy === "all") return true;
	return (task.writeScopes ?? []).some((scope) => {
		const normalized = scope.trim().replace(/^\.\//, "").replace(/\/+$/, "");
		return normalized === "src" || normalized.startsWith("src/");
	});
}
/**
* r91 R6：退出码 null 且无 timeout 标记的「未知证据」不得永久沉默。
*
* 纯状态转换：任务仍在 gate、本判定为 unknown、且距本次门禁尝试开始已超过
* `gateTimeoutMs + GATE_UNKNOWN_GRACE_MS` 时，追加**恰好一条** captain→user 可见告警
* （幂等键 `gate-unknown:<taskId>:<gateAttemptAt>`）。不伪造 done/rework，不改任务状态。
* watcher 的 unknown 分支（t6）与单测共用此函数，不再各自写文案/幂等。
*/
function withGateUnknownAlert(state, taskId, now, gateTimeoutMs = GATE_TIMEOUT_MS) {
	const task = state.plan.tasks.find((item) => item.id === taskId);
	if (!task || task.status !== "gate") return state;
	const evidence = task.evidence;
	if (gateVerdictOf(evidence) !== "unknown") return state;
	const attemptAt = task.gateAttemptAt ?? state.taskTimes?.[taskId]?.startedAt ?? state.plannedAt;
	const effectiveTimeoutMs = typeof gateTimeoutMs === "number" && Number.isFinite(gateTimeoutMs) && gateTimeoutMs > 0 ? gateTimeoutMs : GATE_TIMEOUT_MS;
	if (now < attemptAt + effectiveTimeoutMs + 3e4) return state;
	const key = `gate-unknown:${taskId}:${task.gateAttemptAt ?? 0}`;
	if (state.messages.some((message) => message.messageId === key)) return state;
	return appendMessage(state, {
		...makeMessage({
			from: "captain",
			to: "user",
			taskId,
			at: now,
			body: `【门禁未知】任务 ${taskId} 的门禁退出码为 null 且没有超时标记，已超过宽限期 （有效超时 ${effectiveTimeoutMs}ms + ${GATE_UNKNOWN_GRACE_MS}ms 宽限）仍无结论：无法确认是通过、超时还是被外部终止，保持「待人工」不自动判失败。请人工核对该证据/日志并重新回执（命令：${evidence?.command ?? "无"}）。`
		}),
		messageId: key
	});
}
/** 回执应用：`done` 是任务完成的**唯一**写点（AC-19 的机械保证）。 */
function applyReceipt(state, taskId, receipt, now, maxAttempts) {
	const limit = maxAttempts ?? 3;
	const at = now ?? Date.now();
	const task = state.plan.tasks.find((item) => item.id === taskId);
	if (!task) return state;
	const wasTerminal = isTerminalTaskStatus(task.status);
	const attempts = task.attempts ?? 0;
	const evidence = receipt.evidence ?? task.evidence;
	const redProofGuarded = task.requireRedProof === true && (receipt.verdict === "done" || receipt.verdict === "review");
	const pendingProof = receipt.redProof !== void 0 ? receipt.redProof : task.redProof;
	const redProofRejection = redProofGuarded ? redProofRejectionOf(task.requireRedProof, pendingProof, at) : null;
	const redProofReason = redProofRejection === null ? void 0 : redProofRejectText(redProofRejection, task.id);
	const verdict = redProofReason !== void 0 ? "rework" : receipt.verdict;
	const submittedProof = receipt.redProof;
	const proofToStore = submittedProof !== void 0 && redProofRejectionOf(true, submittedProof, at) === null ? normalizeRedProof(submittedProof) : void 0;
	let next = state;
	let body = "";
	/** r64：本次回执是否把任务推到「返工用尽 → failed」，用于补一条可见的用户通知。 */
	let exhausted = false;
	if (verdict === "done") {
		next = patchTask(next, taskId, {
			status: "done",
			evidence
		});
		body = gateSummary(task, evidence, "门禁通过");
	} else if (verdict === "review") {
		next = patchTask(next, taskId, {
			status: "review",
			evidence,
			review: {
				verdict: "pass",
				at,
				by: "gate",
				reasons: [`门禁通过（退出码 ${evidence?.exitCode ?? "null"}），等待人工验收`]
			}
		});
		body = gateSummary(task, evidence, "门禁通过，等待人工验收");
	} else if (verdict === "failed") {
		next = patchTask(next, taskId, {
			status: "failed",
			attempts: attempts + 1,
			evidence
		});
		body = gateSummary(task, evidence, "已被判定失败");
	} else {
		const nextAttempts = attempts + 1;
		const giveUp = nextAttempts >= limit;
		exhausted = giveUp;
		next = patchTask(next, taskId, {
			status: giveUp ? "failed" : "rework",
			attempts: nextAttempts,
			evidence
		});
		const reason = redProofReason ?? receipt.note ?? "";
		body = giveUp ? `返工已达上限（${nextAttempts}/${limit} 次）：任务 ${task.id}「${taskLabelOf(task)}」已转人工，下游保持阻塞。${reason}`.trim() : `返工第 ${nextAttempts}/${limit} 次：任务 ${task.id}「${taskLabelOf(task)}」未通过门禁，请按证据修改后再次回报。${reason}`.trim();
	}
	if (proofToStore !== void 0) next = patchTask(next, taskId, { redProof: proofToStore });
	next = {
		...next,
		plan: {
			...next.plan,
			tasks: next.plan.tasks.map((item) => {
				if (item.id !== taskId) return item;
				const { gateAttemptAt: _gateAttemptAt, gatePrevStatus: _gatePrevStatus, ...rest } = withoutSilentFinish(item);
				return rest;
			})
		}
	};
	const summaryTask = next.plan.tasks.find((item) => item.id === taskId) ?? task;
	const plainSummary = normalizePlainSummary(receipt.plainSummary) ?? normalizePlainSummary(task.plainSummary) ?? plainSummaryOf(summaryTask);
	if (plainSummary !== void 0) next = patchTask(next, taskId, { plainSummary });
	if (exhausted) next = appendCaptainNotice(next, {
		taskId,
		at,
		mark: REWORK_EXHAUSTED_MARK,
		body: `${REWORK_EXHAUSTED_MARK}任务 ${taskId}「${taskLabelOf(task)}」返工已达上限（${attempts + 1}/${limit} 次），已转 failed，下游保持阻塞。` + (redProofReason !== void 0 ? `原因：${redProofReason}` : receipt.note ? `成员备注：${receipt.note}。` : "") + (redProofReason !== void 0 && receipt.note ? `成员备注：${receipt.note}。` : "") + "下一步：改验收后重跑 / 在面板上重派 / 取消。"
	});
	next = appendMessage(next, makeMessage({
		from: "member",
		to: "captain",
		toMemberId: task.memberId,
		taskId,
		at,
		body: evidence ? `${body}｜证据：exit=${evidence.exitCode ?? "null"} ${evidence.tail}` : body
	}));
	const settledTask = next.plan.tasks.find((item) => item.id === taskId);
	if (!wasTerminal && settledTask && isTerminalTaskStatus(settledTask.status)) {
		next = releaseScopes(next, taskId, at);
		next = stampTaskTime(next, taskId, { endedAt: at });
	}
	if (verdict === "done") next = {
		...next,
		plan: {
			...next.plan,
			tasks: next.plan.tasks.map((item) => {
				if (item.status !== "blocked") return item;
				return item.dependsOn.every((dep) => {
					const upstream = next.plan.tasks.find((candidate) => candidate.id === dep);
					return upstream !== void 0 && depSatisfied(upstream.status);
				}) ? {
					...item,
					status: "pending"
				} : item;
			})
		}
	};
	if (verdict === "done" && evidence && evidence.exitCode === 0) {
		const upstreamTask = next.plan.tasks.find((item) => item.id === taskId) ?? task;
		const existingIds = next.messages.flatMap((message) => message.messageId === void 0 ? [] : [message.messageId]);
		const downstream = next.plan.tasks.filter((item) => item.dependsOn.includes(taskId));
		for (const message of handoffMessages({
			upstream: upstreamTask,
			evidence,
			upstreamVerdict: verdict,
			downstream,
			at,
			existingIds,
			targetOf: (downstreamTaskId) => {
				const binding = liveBinding(next, downstreamTaskId);
				if (binding) return {
					to: binding.name,
					toMemberId: binding.memberId
				};
				return { to: `task:${downstreamTaskId}` };
			}
		})) next = appendMessage(next, message);
	}
	const unreachable = settleUnreachable(next.plan.tasks, at);
	if (unreachable.changed > 0) next = {
		...next,
		plan: {
			...next.plan,
			tasks: unreachable.tasks
		}
	};
	if (next.plan.tasks.every((item) => SETTLED_PLAN_STATUSES.has(item.status)) && next.plan.tasks.length > 0) next = {
		...next,
		finishedAt: next.finishedAt ?? at,
		plan: {
			...next.plan,
			status: "terminated"
		}
	};
	return next;
}
/**
* 消息账本里的**短任务标签**（r28）：只取标题第一行并按 code point 截到 ≤60 字符。
*
* 为什么必须有：`task.title` 现在鼓励写「实现什么 + 关键文件/符号」，一条长标题 2~3k 字；
* 把它整段拼进每条门禁/续聊消息，会让 run JSON（账本）与 `auto_team_status` 的返回按条数放大。
* 标签只服务「这条消息说的是哪个任务」——任务全文仍在 `plan.tasks[].title`，面板与成员都能看全。
*
* 额外返回 `task.id` 的调用点（gateSummary/resumeText 等）负责把 id 放在标签外，
* 所以本函数**只处理标题**，避免同一个 id 在文案里出现两次。
*/
function taskLabelOf(task) {
	const firstLine = (task.title ?? "").split(/\r?\n/, 1)[0].trim();
	const chars = Array.from(firstLine);
	if (chars.length <= TASK_LABEL_MAX) return firstLine;
	return `${chars.slice(0, 59).join("")}…`;
}
/**
* 任务卡里是否给了 `path:line` 行号指针（r29）。
*
* 判据是「带扩展名的路径 + 冒号 + 数字」，且路径前面必须是行首/空白/标点 ——
* 这样 `src/host/tools.ts:123` 命中，而 `src/host/tools.ts`（无行号）、
* `12:30`（时间）、`https://x:443`（URL 的端口，路径段没有扩展名）都不命中。
*
* 为什么不用更宽的 `\w+:\d+`：任务卡里到处都是时间、端口、版本号，
* 一个宽正则会让「没给指针」的提示永不触发，等于没做。
*/
const LINE_POINTER_RE = /(?:^|[\s(（[【{「"'`<>,，;；、])[\w.-]+(?:\/[\w.-]+)*\.[A-Za-z][\w-]*:[0-9]+(?![A-Za-z0-9_])/u;
/** 纯函数：给一段文本，判断是否含可点击的 `path:line` 指针。 */
function hasLinePointer(text) {
	return LINE_POINTER_RE.test(text ?? "");
}
/** 续跑文案：明确「从哪继续」，避免成员当作新任务重头做一遍。 */
function resumeText(task) {
	return `继续执行任务 ${task.id}「${taskLabelOf(task)}」：沿用你已有的上下文，补齐未完成部分；完成后按验收判定回报回执。`;
}
/**
* 返工派发文案（r64）：**必须**带着「上一轮为什么没过」重新派活。
*
* 旧实现里返工任务也走 `resumeText` 的通用续跑文案（「补齐未完成部分」），成员看不到门禁
* 退出码、证据尾部和人工打回理由，只能靠猜 —— 返工因此退化成「再跑一次同样的东西」。
* 本函数把三样证据原样交给成员：门禁证据（命令 + 退出码 + 尾部）、人工验收打回理由逐条、
* 验收命令原文，并明确「只改失败的部分」。
*
* @param maxAttempts 返工上限（缺省 `MAX_ATTEMPTS`）；只影响「第 n/m 次」的展示。
*/
function reworkCardText(task, maxAttempts = 3) {
	const attempt = Math.max(1, task.attempts ?? 1);
	const limit = Math.max(attempt, maxAttempts);
	const lines = [
		`${REWORK_CARD_MARK}任务 ${task.id}「${taskLabelOf(task)}」第 ${attempt}/${limit} 次返工 —— 上一轮未通过验收。`,
		"只改失败的部分，不要重做已完成部分。",
		""
	];
	const evidence = task.evidence;
	if (evidence) {
		lines.push("## 上次门禁证据", `- 命令：\`${evidence.command}\``, `- 退出码：${evidence.exitCode ?? "null（超时/被杀）"}`, "- 输出尾部：", "```");
		const tail = evidence.tail ?? "";
		const chars = Array.from(tail);
		if (chars.length > REWORK_TAIL_MAX) {
			lines.push(chars.slice(0, REWORK_TAIL_MAX).join(""));
			lines.push("```", `（证据已截断：仅显示前 ${REWORK_TAIL_MAX} 字符，原文共 ${chars.length} 字符）`);
		} else lines.push(tail === "" ? "（证据尾部为空）" : tail, "```");
	} else lines.push("## 上次门禁证据", "（无门禁证据：上一轮没有留下证据，按当前失败现象定位）");
	const reviewReasons = task.review?.verdict === "fail" ? task.review.reasons ?? [] : [];
	if (reviewReasons.length > 0) lines.push("", `## 人工验收打回理由（${task.review?.by ?? "review"}）`, ...reviewReasons.map((reason) => `- ${reason}`));
	lines.push("", "## 验收判定（必须实际执行并回报退出码）", task.acceptance === "" ? "（未声明；视为需要人工确认，不得自称完成）" : `\`${task.acceptance}\``, "", `完成后按验收判定回报回执（taskId = ${task.id}）；回执只针对本次任务，不要把上一个任务的结论混进来。`);
	return lines.join("\n");
}
/** 账本里是否已有「队长 → 用户」的某类通知（r64 幂等：同 taskId + 同标识只写一次）。 */
function hasCaptainNotice(state, taskId, mark) {
	return state.messages.some((message) => message.taskId === taskId && message.from === "captain" && message.to === "user" && message.body.startsWith(mark));
}
/**
* 记录一条「队长 → 用户」通知（r64）：已记过同 taskId + 同标识时**原样返回**，不重复写。
*
* 幂等的必要性：投递失败每个 tick 都会重试，返工回执也会被重放；不去重就会把账本刷满，
* 用户反而看不到真正的新信息。
*/
function appendCaptainNotice(state, input) {
	if (hasCaptainNotice(state, input.taskId, input.mark)) return state;
	return appendMessage(state, makeMessage({
		from: "captain",
		to: "user",
		taskId: input.taskId,
		at: input.at,
		body: input.body
	}));
}
/** 投递成功后清掉 `lastDispatchError`（保留 undefined 键会污染落盘 JSON 的可读性）。 */
function clearDispatchError(state, taskId) {
	const task = state.plan.tasks.find((item) => item.id === taskId);
	if (!task || task.lastDispatchError === void 0) return state;
	const cleaned = { ...task };
	delete cleaned.lastDispatchError;
	return {
		...state,
		plan: {
			...state.plan,
			tasks: state.plan.tasks.map((item) => item.id === taskId ? cleaned : item)
		}
	};
}
function gateSummary(task, evidence, prefix) {
	const exit = evidence ? `退出码 ${evidence.exitCode ?? "null（超时/被杀）"}` : "无门禁证据";
	return `${prefix}：任务 ${task.id}「${taskLabelOf(task)}」（${exit}）`;
}
function liveBinding(state, taskId) {
	return state.bindings.find((item) => item.taskId === taskId && !item.retired);
}
/**
* r13 AC-11：把「已获准强制并行」的 waiting 任务放回待办。
*
* 只动 `waiting`：pending/ready 本来就能进派发循环；running/gate 不能被强行并行改写状态。
* 清掉 `waitingOn` / `waitReason`（与 `applyScopeWaits` 的 waiting → pending 同口径），
* 否则面板会显示「在等 t1」可任务已经在跑了 —— 等待文案与事实不一致比没有文案更糟。
*/
function reviveForcedWaits(state, forced) {
	if (forced.size === 0) return state;
	let changed = false;
	const tasks = state.plan.tasks.map((task) => {
		if (task.status !== "waiting" || !forced.has(task.id)) return task;
		changed = true;
		const revived = {
			...task,
			status: "pending"
		};
		delete revived.waitingOn;
		delete revived.waitReason;
		return revived;
	});
	if (!changed) return state;
	return {
		...state,
		plan: {
			...state.plan,
			tasks
		}
	};
}
/**
* r13 AC-20：任务计时的**唯一**写入 helper（起点由 dispatch 写、终点由 applyReceipt 写）。
*
* 两条不变量：
*  - `startedAt` / `endedAt` 都是「首次写入生效」——重派、重放回执、续跑都不得让用时漂移；
*  - 没有 `startedAt` 就不写 `endedAt`（任务从未开始就被跳过时，用时口径是「未开始」而不是 0）。
*/
function stampTaskTime(state, taskId, patch) {
	const current = state.taskTimes?.[taskId] ?? {};
	const next = { ...current };
	if (patch.startedAt !== void 0 && next.startedAt === void 0) next.startedAt = patch.startedAt;
	if (patch.endedAt !== void 0 && next.endedAt === void 0 && next.startedAt !== void 0) next.endedAt = Math.max(patch.endedAt, next.startedAt);
	if (next.startedAt === void 0 && next.endedAt === void 0) return state;
	if (next.startedAt === current.startedAt && next.endedAt === current.endedAt) return state;
	return {
		...state,
		taskTimes: {
			...state.taskTimes ?? {},
			[taskId]: next
		}
	};
}
const reviewConveneRecord = /* @__PURE__ */ new Map();
/**
* 批量验收消息：任务卡摘要 + 门禁退出码 + 改动文件清单。
*
* **刻意不贴整段 diff**：几个任务的 diff 就能把成员上下文塞满，而验收人只该在需要时自己读文件。
*/
function reviewBatchTextOf(tasks) {
	const lines = [`待验收任务（${tasks.length} 个）。你只下结论，不跑命令、不写代码：用 auto_team_review 逐个给出 pass / fail 与理由（不能验自己写的任务）。`];
	for (const task of tasks) {
		const exit = task.evidence?.exitCode;
		const scopes = task.writeScopes ?? [];
		const exitText = typeof exit === "number" ? String(exit) : "无（超时/被杀）";
		const scopeText = scopes.length > 0 ? scopes.join("、") : "（未声明）";
		lines.push(`- ${task.id}「${taskLabelOf(task)}」：门禁退出码 ${exitText}；改动文件：${scopeText}`);
	}
	return lines.join("\n");
}
/** 失败可见性：不吞异常 —— 招募失败写一条「队长 → 用户」账本记录，下一轮派发会重试。 */
function withConveneNote(state, at, body) {
	return appendMessage(state, makeMessage({
		from: "captain",
		to: "user",
		at,
		body
	}));
}
/**
* 见上方说明。返回新 state（可能新增 binding + 账本消息），**绝不修改任务状态**。
*/
async function conveneReviewers(state, deps) {
	const now = deps.now ?? Date.now;
	const pending = state.plan.tasks.filter((task) => task.status === "review");
	if (pending.length === 0) return {
		state,
		skipped: "NO_REVIEW"
	};
	if (state.plan.status === "paused") return {
		state,
		skipped: "PAUSED"
	};
	const signature = pending.map((task) => [
		task.id,
		task.attempts ?? 0,
		task.evidence?.at ?? "-",
		task.review?.at ?? "-"
	].join("#")).sort().join(",");
	const at = now();
	const record = reviewConveneRecord.get(state.plan.runId);
	if (record !== void 0) {
		if (record.signature === signature) return {
			state,
			skipped: "COOLDOWN"
		};
		if (at - record.at < 3e5) return {
			state,
			skipped: "COOLDOWN"
		};
	}
	const batchText = reviewBatchTextOf(pending);
	let members;
	if (deps.hostMembers !== void 0) members = deps.hostMembers;
	else try {
		members = await deps.listMembers();
	} catch {
		members = null;
	}
	const alive = (binding) => members === null || members.some((member) => member.id === binding.memberId || member.name === binding.name);
	const reusable = [...state.bindings].reverse().find((binding) => binding.roleId === "qa" && (binding.retired !== true || members !== null && alive(binding)));
	let next = state;
	let reviewer;
	let created = false;
	if (reusable !== void 0) reviewer = {
		memberId: reusable.memberId,
		name: reusable.name
	};
	else {
		const role = deps.roles.get("qa");
		if (role === void 0) return {
			state,
			skipped: "NO_QA_ROLE"
		};
		const task = pending[0];
		const base = `qa-review-${shortIdentityHash(`${state.plan.runId}\u0000${signature}`, 6)}`;
		const taken = new Set(state.bindings.filter((binding) => binding.retired !== true).map((binding) => binding.name));
		for (const member of members ?? []) taken.add(member.name);
		let name = base;
		for (let index = 2; taken.has(name); index += 1) name = `${base}-${index}`;
		const prompt = deps.buildPrompt({
			plan: state.plan,
			task,
			role,
			name,
			handoffs: [batchText]
		});
		let spawned;
		try {
			spawned = await deps.spawn({
				plan: state.plan,
				task,
				role,
				name,
				prompt
			});
		} catch (error) {
			const reason = messageOf$3(error);
			return {
				state: withConveneNote(state, at, `自动召集验收成员失败（新建成员抛错）：${reason}。下一轮派发会重试。`),
				skipped: "SPAWN_FAILED",
				error: reason
			};
		}
		if (!spawned.ok) return {
			state: withConveneNote(state, at, `自动召集验收成员失败：${spawned.error}。下一轮派发会重试。`),
			skipped: "SPAWN_FAILED",
			error: spawned.error
		};
		reviewer = {
			memberId: spawned.memberId,
			name
		};
		created = true;
		const binding = {
			taskId: task.id,
			roleId: role.id,
			memberId: spawned.memberId,
			name,
			spawnedAt: at
		};
		next = {
			...next,
			bindings: [...next.bindings, binding]
		};
	}
	if (deps.sendMessage === void 0) return {
		state: withConveneNote(next, at, `自动召集验收成员：没有可用的消息端口，${reviewer.name} 未收到待验收清单。`),
		skipped: "NO_SEND_PORT"
	};
	let sent;
	try {
		sent = await deps.sendMessage(reviewer.memberId, batchText, next.plan.sessionId);
	} catch (error) {
		sent = {
			ok: false,
			error: messageOf$3(error)
		};
	}
	if (!sent.ok) return {
		state: withConveneNote(next, at, `自动召集验收成员：发给 ${reviewer.name} 的验收清单发送失败（${sent.error ?? "未知原因"}）。下一轮派发会重试。`),
		skipped: "SEND_FAILED",
		error: sent.error
	};
	next = appendMessage(next, makeMessage({
		from: "captain",
		to: reviewer.name,
		toMemberId: reviewer.memberId,
		at,
		body: batchText
	}));
	reviewConveneRecord.set(state.plan.runId, {
		signature,
		at
	});
	return {
		state: next,
		convened: {
			memberId: reviewer.memberId,
			name: reviewer.name,
			created,
			taskIds: pending.map((task) => task.id)
		}
	};
}
/**
* 终态集合（r11 AC-15）：进入即释放写域。唯一来源在 `shared/task-actions.ts`
* （r70 P1-3），这里只是转出给同模块与测试用。
*
* `interrupted` 也在里面：成员进程已死，它不会再改文件，占着写域只会让等待者永远等下去。
* 但它**不**让计划收口（见 SETTLED_PLAN_STATUSES）——中断的任务还能被续聊救回来。
*/
const TERMINAL_TASK_STATUSES = TERMINAL_TASK_STATUSES$1;
/** 计划可以收口的任务状态（done/failed/cancelled/skipped）：interrupted 不算。 */
const SETTLED_PLAN_STATUSES = /* @__PURE__ */ new Set([
	"done",
	"failed",
	"cancelled",
	"skipped"
]);
/** 任务是否已进入终态（写域该释放了）。 */
function isTerminalTaskStatus(status) {
	return TERMINAL_TASK_STATUSES.has(status);
}
function patchTask(state, taskId, patch) {
	return {
		...state,
		plan: {
			...state.plan,
			tasks: state.plan.tasks.map((task) => task.id === taskId ? {
				...task,
				...patch
			} : task)
		}
	};
}
function messageOf$3(error) {
	return error instanceof Error ? error.message : String(error);
}
// src/host/team/stall.ts
/** 一分钟的秒数（秒数文案分档用）。 */
const MINUTE_SECONDS = 60;
/** 「直接写 N 秒」的上限：不足 10 分钟不对人做除法，秒数本身就是判断依据。 */
const PLAIN_SECONDS_LIMIT = 600;
/**
* 停滞判定（r32：**没有推进信号就不判停滞**）。
*
* 旧实现把「没有任何推进记录」回落到 `binding.spawnedAt` 再倒计时，于是宿主一次进度都没
* 上报时（r32 真机：成员 434 行会话 / 55 step / 63 次工具调用，`RunState.progress` 仍是空
* 对象），面板把「派发了 20 分钟」说成「已停滞 20 分钟」——**没有证据的沉默被涂成了黄色**。
*
* 现在分三种情况，判定与文案一一对应：
*  - `unreported`：从来没有收到过推进信号（`progressAt` 缺失）→ **不判停滞**，交给展示层
*    说「宿主未上报」；这是「证据不足」，不是「停滞」。
*  - `none`：有信号且静默未达阈值 → 不判停滞。
*  - `quiet`：有信号且静默达到阈值 → 停滞，`stalledForMs` 是真实静默时长。
*
* @param progressAt 最近一次实质工具调用时间；**缺失即无信号**（不再回落到 spawnedAt）
* @param now        判定时刻
* @param stallMs    阈值（来自 `config.STALL_MS`，本模块不自读，便于单测注入不同阈值）
* @returns `stalledForMs` 在**未停滞时恒为 0**（面板文案「已停滞多久」只对停滞行有意义）
*/
function stallOf(progressAt, now, stallMs) {
	if (typeof progressAt !== "number" || !Number.isFinite(progressAt)) return {
		stalled: false,
		stalledForMs: 0,
		reason: "unreported"
	};
	const elapsed = now - progressAt;
	const silentForMs = elapsed > 0 ? elapsed : 0;
	if (silentForMs < stallMs) return {
		stalled: false,
		stalledForMs: 0,
		reason: "none"
	};
	return {
		stalled: true,
		stalledForMs: silentForMs,
		reason: "quiet"
	};
}
/**
* 「证据不足」时的唯一措辞（r32）：只在 `reason === 'unreported'` 时非空。
*
* 为什么必须与 `stalledSecondsText` 分开：停滞秒数是「有信号但久未推进」的事实，
* 而这里说的是「宿主根本没上报过进度」——两者混在同一字段里就又会退回「静默倒计时」。
* 客户端零判断：拿 `stallNote` 就直接显示，不做任何阈值比较。
*/
function stallNoteOf(reason) {
	return reason === "unreported" ? "宿主未上报推进信号，无法判定是否停滞" : "";
}
/**
* 记一次实质工具调用（返回新对象，不改入参：调用方拿它去 `store.save`）。
*
* 只推进 `at`（r39 起可同时带累计调用数 `calls`），**保留** `alertedAt`：episode 的结束由
* `watcher.tick` 观察到「不再停滞」后调用 {@link clearAlerted} 统一收口（单一清理点，避免两处都能改状态）。
*
* `calls` 缺省 = 不改计数：老调用点（只关心推进时间）行为逐字不变。
*/
function touchProgress(progress, memberId, at, calls) {
	const base = progress ?? {};
	const prev = base[memberId];
	const next = prev ? {
		...prev,
		at
	} : { at };
	if (typeof calls === "number" && Number.isFinite(calls)) next.calls = calls;
	return {
		...base,
		[memberId]: next
	};
}
/**
* 清掉本 episode 的告警标记（成员恢复产出后下一次 tick 调用）。
*
* 只有清掉它，成员**再次**卡住时才能再告警一次 —— 否则成员整轮生命周期只能响一声。
*/
function clearAlerted(progress, memberId) {
	const base = progress ?? {};
	const record = base[memberId];
	if (!record || record.alertedAt === void 0) return base;
	const next = { at: record.at };
	if (record.calls !== void 0) next.calls = record.calls;
	return {
		...base,
		[memberId]: next
	};
}
/**
* 秒数文案（AC-14 的**唯一**来源，客户端只渲染不再格式化）。
*
* - 不足 10 分钟：`92 秒`
* - 10 分钟及以上：`20 分 34 秒`（**永不省略秒**：秒是「多久没动」的判断依据）
*/
function secondsText(ms) {
	const totalSeconds = Math.max(0, Math.floor((typeof ms === "number" && Number.isFinite(ms) ? ms : 0) / 1e3));
	if (totalSeconds < PLAIN_SECONDS_LIMIT) return `${totalSeconds} 秒`;
	return `${Math.floor(totalSeconds / MINUTE_SECONDS)} 分 ${totalSeconds % MINUTE_SECONDS} 秒`;
}
/** 落进 `stallAlerts` 的整句文案，例：`开发-1 已 100 秒无实质工具调用，疑似停滞`。 */
function stallSentence(name, ms) {
	return `${name} 已 ${secondsText(ms)}无实质工具调用，疑似停滞`;
}
// src/host/team/watcher.ts
/** r90：watcher 内部 await 的缺省等待上限（毫秒）。 */
const WATCHER_AWAIT_TIMEOUT_MS = 1e4;
/**
* r90：给一个可能永不 resolve 的 Promise 加等待上限。
*
* 超时只让等待方拿到 Error（含「等待超时」字样），底层 Promise 不会被取消，但它的后续
* settle 已被 race 接管，不会变成未处理拒绝。调用方负责把超时转成可见告警并释放 busy。
*/
async function withAwaitTimeout(work, timeoutMs, label) {
	if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return work;
	let timer;
	try {
		return await Promise.race([work, new Promise((_, reject) => {
			timer = setTimeout(() => {
				reject(/* @__PURE__ */ new Error(`${label} 等待超时（${Math.round(timeoutMs)}ms）`));
			}, timeoutMs);
		})]);
	} finally {
		if (timer !== void 0) clearTimeout(timer);
	}
}
/**
* P0-2（r70）：已收口的 run 是否可以直接跳过对账 —— 只认「summary 说 `active === false` **且**
* 计划显式处于终态（terminated/cancelled）」。`active` 缺失（旧文件）不跳过；paused/rework/gate/
* interrupted 的 run 因仍有未终结任务而 `active === true`，同样不跳过。哨兵值保持保守：
* 宁可多 load 一次，也不把可能仍需对账的 run 静默漏掉。
*/
function summaryIsSettled(summary) {
	return summary.active === false && (summary.status === "terminated" || summary.status === "cancelled");
}
/**
* 把宿主成员名单对账到任务状态：
*  - 成员缺席 / inactive / failed → 任务 `interrupted`（attempts 用尽则 `failed`）；
*  - 成员重新出现（running / provisioning）→ 中断态任务恢复 `running`；
*  - 拿不到成员行（status 未知）→ **不动**：未知不等于死亡，误杀比漏报更伤。
*
* 只处理 running / gate / interrupted 三类任务：done / failed 是终态；rework 不在本函数的
* 「存活对账」口径里（返工是等下一轮派发，不是等成员活着），它的孤儿兜底见
* `sweepOrphanRework`（同一个 tick 里调用）。
*
* `paused`（团队级冻结 + r37 任务级暂停）天然不在这三类里 —— **这是有意的**：暂停不是死亡，
* 不能因为「成员静默」就把暂停的卡判成 interrupted/failed；解冻由 `resumeTeam` / `resumeTask` 负责。
*/
function reconcileMembers(state, members, now, maxAttempts) {
	const limit = maxAttempts ?? 3;
	const at = now ?? Date.now();
	let next = state;
	let changed = 0;
	for (const task of next.plan.tasks) {
		if (task.status !== "running" && task.status !== "gate" && task.status !== "interrupted") continue;
		const binding = next.bindings.find((item) => item.taskId === task.id && !item.retired);
		const member = binding ? members.find((row) => row.id === binding.memberId || row.name === binding.name) : void 0;
		if (!member) {
			if (task.status === "interrupted") continue;
			const exhausted = (task.attempts ?? 0) >= limit;
			next = patch(next, task.id, { status: exhausted ? "failed" : "interrupted" });
			next = appendMessage(next, makeMessage({
				from: "captain",
				to: "user",
				taskId: task.id,
				at,
				body: exhausted ? `成员「${binding?.name ?? task.roleId}」已失联且重试次数用尽（${task.attempts ?? 0}/${limit}）：任务「${task.title}」转人工。` : `成员「${binding?.name ?? task.roleId}」已失联：任务「${task.title}」标记为中断，可在面板点「恢复」重试。`
			}));
			changed += 1;
			next = releaseScopes(next, task.id, at);
			continue;
		}
		const status = normalizeHostStatus(member.status);
		if (binding !== void 0 && isSilentFinish({
			task,
			binding,
			memberStopped: status === "dead"
		})) {
			const recorded = recordSilentFinish(next, {
				taskId: task.id,
				memberId: binding.memberId,
				memberName: member.name,
				at
			});
			if (recorded !== next) {
				next = recorded;
				changed += 1;
			}
		}
		if (status === "dead") {
			if (task.status === "interrupted") continue;
			const exhausted = (task.attempts ?? 0) >= limit;
			next = patch(next, task.id, { status: exhausted ? "failed" : "interrupted" });
			next = appendMessage(next, makeMessage({
				from: "captain",
				to: "user",
				taskId: task.id,
				at,
				body: exhausted ? `成员「${member.name}」已退出（宿主状态 ${member.status}）且重试次数用尽：任务「${task.title}」转人工。` : `成员「${member.name}」已退出（宿主状态 ${member.status}）：任务「${task.title}」标记为中断。`
			}));
			changed += 1;
			next = releaseScopes(next, task.id, at);
			continue;
		}
		if (status === "alive") {
			let updated = task;
			if (task.status === "interrupted") updated = {
				...updated,
				status: "running"
			};
			const progressAt = binding === void 0 ? void 0 : next.progress?.[binding.memberId]?.at;
			const workedAgain = task.silentFinish !== void 0 && (progressAt ?? 0) > task.silentFinish.at;
			if (task.status === "interrupted" || workedAgain) updated = withoutSilentFinish(updated);
			if (updated !== task) {
				next = {
					...next,
					plan: {
						...next.plan,
						tasks: next.plan.tasks.map((item) => item.id === task.id ? updated : item)
					}
				};
				changed += 1;
			}
			continue;
		}
	}
	return {
		state: next,
		changed
	};
}
/**
* r33：把「成员已结束本轮但未交回执」写进任务并通知队长（captain → user，带 taskId）。
*
* 幂等：任务已有 `silentFinish`、已不是 `running`、或已有门禁证据时**原样返回**
* （不刷新 `at`、不重复写消息）。返回值换了引用 = 有新事实落盘，调用方据此 save。
*
* 只记事实：绝不写 done / rework / resume，也绝不替成员执行门禁。
*/
function recordSilentFinish(state, notice) {
	const task = state.plan.tasks.find((item) => item.id === notice.taskId);
	if (task === void 0 || task.status !== "running" || task.evidence !== void 0 || task.silentFinish !== void 0) return state;
	return appendMessage({
		...state,
		plan: {
			...state.plan,
			tasks: state.plan.tasks.map((item) => item.id === notice.taskId ? withSilentFinish(item, notice.at, notice.memberId) : item)
		}
	}, makeMessage({
		from: "captain",
		to: "user",
		taskId: notice.taskId,
		at: notice.at,
		body: silentFinishBodyOf(notice.memberName, task)
	}));
}
/**
* 停滞告警的**唯一判定出口**（AC-8）。
*
* 事件订阅（`adapters.onMemberProgress`）只负责 `touchProgress` 推进 `at`，从不产生告警；
* 告警只在 watcher 的 tick 里、对着落盘状态算一次。这样「事件一条 + 轮询一条」的重复
* 告警在结构上不可能发生 —— 不是靠纪律，是因为只有这一个地方会 push。
*
* 幂等：`progress[memberId].alertedAt` 存在即表示本 episode 已告警过；成员恢复产出后
* `clearAlerted` 清掉标记，下一轮卡住才允许再响一次。
*
* @returns `state` 换了新引用即表示有变更（调用方据此决定是否 save）；未停滞时**不碰** plan，
*          所以 `plan.tasks` 与入参深相等（AC-13）。
*/
function stallAlertsOf(state, now, stallMs) {
	const raised = [];
	let progress = state.progress ?? {};
	let mutated = false;
	for (const task of state.plan.tasks) {
		if (task.status !== "running") continue;
		const binding = state.bindings.find((item) => !item.retired && item.taskId === task.id);
		if (!binding) continue;
		const memberId = binding.memberId;
		const record = progress[memberId];
		const judge = stallOf(record?.at, now, stallMs);
		if (!judge.stalled) {
			if (record?.alertedAt !== void 0) {
				progress = clearAlerted(progress, memberId);
				mutated = true;
			}
			continue;
		}
		if (record?.alertedAt !== void 0) continue;
		const at = record?.at ?? now;
		progress = {
			...progress,
			[memberId]: {
				at,
				alertedAt: now
			}
		};
		mutated = true;
		raised.push({
			at: now,
			kind: "tool",
			memberId,
			taskId: task.id,
			text: stallSentence(binding.name, judge.stalledForMs)
		});
	}
	if (raised.length === 0) return {
		state: mutated ? {
			...state,
			progress
		} : state,
		raised
	};
	const stallAlerts = [...state.stallAlerts ?? [], ...raised];
	return {
		state: {
			...state,
			progress,
			stallAlerts: stallAlerts.length > 50 ? stallAlerts.slice(-50) : stallAlerts
		},
		raised
	};
}
/**
* 步数提醒的幂等键（r39：同一任务只发一条）。
*
* 用 `messageId` 而不是正文匹配：正文里带着当时的调用数，拿正文当键会让「40 次发过、
* 41 次再发」变成必然。`handoff:<上游>-><下游>` 是同一套既有做法（账本即幂等表）。
*/
function stepReminderKeyOf(taskId) {
	return `step-reminder:${taskId}`;
}
/** 步数提醒正文（**唯一**措辞来源；预算数字取自 `config.STEP_BUDGET`，不在文案里写死）。 */
function stepReminderTextOf(calls) {
	return `已用 ${calls} 次工具调用（预算 60）：先 compress 折叠已完成的部分，再继续；剩余计划压到 5 步内，做不到就回报队长拆卡。`;
}
/**
* 算出「该发但还没发过」的步数提醒（r39，**纯函数**）。
*
* 只对 `running` 任务判定：done/failed 是终态，rework/interrupted 等成员不在跑，发提醒没有意义。
* 调用数来自 `RunState.progress[memberId].calls` —— 老宿主读不到工具事件时该字段缺席，
* 于是候选恒为空，**静默跳过**（与停滞判定 `unreported` 同一口径，绝不编一个数字出来）。
*
* 幂等：账本里已有 `step-reminder:<taskId>` 即跳过；阈值 ≤ 0 = 关闭。
* 不改任务状态、不杀成员、不拦工具 —— 这是提醒，不是护栏。
*/
function stepRemindersOf(state, threshold) {
	if (!(threshold > 0)) return [];
	const reminders = [];
	for (const task of state.plan.tasks) {
		if (task.status !== "running") continue;
		const binding = state.bindings.find((item) => item.retired !== true && item.taskId === task.id);
		if (!binding) continue;
		const calls = state.progress?.[binding.memberId]?.calls;
		if (typeof calls !== "number" || !Number.isFinite(calls) || calls < threshold) continue;
		const key = stepReminderKeyOf(task.id);
		if (state.messages.some((message) => message.messageId === key)) continue;
		reminders.push({
			taskId: task.id,
			memberId: binding.memberId,
			memberName: binding.name,
			text: stepReminderTextOf(calls)
		});
	}
	return reminders;
}
/** 把一条**已发送成功**的步数提醒记进账本（幂等键固定，重复落账不会产生第二条）。 */
function recordStepReminder(state, reminder, at) {
	return appendMessage(state, {
		...makeMessage({
			from: "captain",
			to: reminder.memberName,
			toMemberId: reminder.memberId,
			taskId: reminder.taskId,
			at,
			body: reminder.text
		}),
		messageId: stepReminderKeyOf(reminder.taskId)
	});
}
/**
* r64：孤儿返工的账本标识（幂等键 = taskId + 本标识）。
*
* 与 dispatch.ts 的 `【投递失败】` / `【返工用尽】` 同一种做法：正文以标识开头，
* 「是否已经提示过」只按标识判，不看正文其余部分 —— 文案调整不该把旧记录判成没提示过。
*/
const ORPHAN_REWORK_MARK = "【返工无人接手】";
/**
* r64：**孤儿返工兜底** —— 「停在 rework、但已经没有任何人会再去碰它」的那类任务。
*
* 回执链路只在「有人提交回执」那一刻存在。下面三种情形里 rework 会永久挂着：
*  ① 成员已死 / 绑定已退休（没人会收到返工卡，`shouldAutoDispatch` 还会以
*     「就绪任务均已派出成员」为由把整轮派发挡掉 —— 死绑定自己不会消失）；
*  ② 计划已 terminated / cancelled / paused（`dispatchReady` 的闸门也不再放行）；
*  ③ run 不再活跃（只剩 pending / rework 的旧 run 连 tick 的对账循环都进不去）。
*
* 本函数只做两件事，且都**不碰任务状态**：
*  - 可派发（draft / dispatching 且无团队暂停）→ 把**已死绑定退役**（否则派发闸门永远说
*    「已经派过了」），并把这批 taskId 交回调用方去推一次派发；
*  - 已收口（terminated / cancelled / paused）→ 写一条幂等的 `captain → user` 提示。
*
* 幂等：同 taskId 的提示只写一次（正文以 `ORPHAN_REWORK_MARK` 开头）；重复调用不会变大。
*/
function sweepOrphanRework(state, input) {
	const at = input.now;
	const limit = input.maxAttempts ?? 3;
	const members = input.members;
	const planStatus = state.plan.status;
	const closed = planStatus === "terminated" || planStatus === "cancelled" || planStatus === "paused";
	const dispatchable = (planStatus === "draft" || planStatus === "dispatching") && state.pause === void 0;
	let next = state;
	const dispatchTaskIds = [];
	const notifiedTaskIds = [];
	let changed = 0;
	for (const task of state.plan.tasks) {
		if (task.status !== "rework") continue;
		const binding = next.bindings.find((item) => item.taskId === task.id && item.retired !== true);
		const memberGone = members !== void 0 && binding !== void 0 && !members.some((row) => row.id === binding.memberId || row.name === binding.name);
		if (binding !== void 0 && !memberGone) continue;
		if (closed) {
			const attempts = task.attempts ?? 0;
			const body = `${ORPHAN_REWORK_MARK}任务 ${task.id}「${task.title}」停在返工且计划已收口（计划状态 ${planStatus}，已返工 ${attempts}/${limit} 次），请重开计划或改验收后重跑。`;
			const noticed = appendOrphanReworkNotice(next, task.id, at, body);
			if (noticed !== next) {
				next = noticed;
				notifiedTaskIds.push(task.id);
				changed += 1;
			}
			continue;
		}
		if (!dispatchable) continue;
		if (memberGone) {
			next = {
				...next,
				bindings: next.bindings.map((item) => item.taskId === task.id && item.retired !== true ? {
					...item,
					retired: true
				} : item)
			};
			changed += 1;
		}
		dispatchTaskIds.push(task.id);
	}
	return {
		state: next,
		dispatchTaskIds,
		notifiedTaskIds,
		changed
	};
}
/**
* r65：门禁悬空自愈的账本标识（幂等键 = taskId + 本任务的 attempts）。
*
* 与 r39 步数提醒（`step-reminder:<taskId>`）同一套做法：**同一任务同一次尝试只写一条**，
* 重复 tick 不会把同一次收尾写成两条活动。
*/
function stuckGateKeyOf(task) {
	return `stuck-gate:${task.id}:${task.attempts ?? 0}`;
}
/** 自愈活动的正文标识（面板「活动」区据此一眼认出是兜底推进，不是成员交的回执）。 */
const STUCK_GATE_MARK = "【门禁悬空】";
/** r90：残留 gate 宽限期的安全余量（超过「门禁超时 + 余量」仍无本次证据才判残留，避免误退在途 gate）。 */
const RESIDUE_GRACE_MARGIN_MS = 3e4;
/**
* r65：**门禁悬空自愈** —— 证据已落盘、任务却停在 `gate`，而回执链路已经不会再来了。
*
* 病因（真实事故 r65 t3）：`evidence.exitCode = 0` 已写进 run、上游交接也落了，但
* `plan.tasks[t3].status` 留在 `gate`；下游因前置未终态永远 blocked，计划永远 `dispatching`，
* 只能靠队长手工 `auto_team_receipt('t3')` 重跑一次门禁才恢复。本函数是那一下手动的机械替代：
*
*  - **不另写状态机**：收尾仍走 `applyReceipt`（done/review/rework/failed 的唯一写点），
*    complete 按 `needsReviewOf` 决定 done 还是 review，fail 转 rework（用尽则 failed）；
*  - **只处理 `stuckGateOf !== undefined`**：`running` 不动、无证据不动、`exitCode = null`
*    （超时/被杀）不动 —— 不确定就留给人工；
*  - **幂等**：同一 taskId + 同一 attempts 已有自愈活动 → 跳过；正常状态下 `applyReceipt`
*    会把任务带离 `gate`，下一轮自然不再命中；
*  - 纯逻辑（无 IO）：锁内 load 由调用方负责，本函数只返回新 state 与变更清单。
*
* 暂停中的计划**不推进**（暂停只掐推进、不掐看清事实；恢复后下一轮照常自愈）。
*/
function advanceStuckGates(state, input) {
	const idle = () => ({
		state,
		healedTaskIds: [],
		reworkTaskIds: [],
		changed: 0
	});
	if (state.plan.status === "paused" || state.pause !== void 0) return idle();
	if (PLAN_TERMINAL_STATUSES.has(state.plan.status)) return idle();
	const residueGraceMs = (input.gateTimeoutMs ?? 3e5) + RESIDUE_GRACE_MARGIN_MS;
	let next = state;
	const healedTaskIds = [];
	const reworkTaskIds = [];
	let changedCount = 0;
	for (const task of state.plan.tasks) {
		if (task.status !== "gate") continue;
		if (state.taskPauses?.[task.id] !== void 0) continue;
		const attemptAt = task.gateAttemptAt;
		const evidence = task.evidence;
		const freshEvidence = evidence !== void 0 && (attemptAt === void 0 || (evidence.at ?? 0) >= attemptAt) ? evidence : void 0;
		if (freshEvidence !== void 0) {
			if (task.revisedAt !== void 0 && (freshEvidence.at ?? 0) < task.revisedAt) continue;
			const verdict = gateVerdictOf(freshEvidence);
			if (verdict === "unknown") {
				const alerted = withGateUnknownAlert(next, task.id, input.now, input.gateTimeoutMs);
				if (alerted !== next) {
					next = alerted;
					changedCount += 1;
				}
				continue;
			}
			if (verdict === "retry") {
				const streak = (task.gateTimeouts ?? 0) + 1;
				const exhausted = gateTimeoutStreakExhausted(streak);
				const liveBinding = next.bindings.find((binding) => binding.taskId === task.id && binding.retired !== true);
				const backStatus = task.gatePrevStatus !== void 0 && task.gatePrevStatus !== "gate" && task.gatePrevStatus !== "failed" ? task.gatePrevStatus : liveBinding !== void 0 ? "running" : "pending";
				let advanced = {
					...next,
					plan: {
						...next.plan,
						tasks: next.plan.tasks.map((item) => {
							if (item.id !== task.id) return item;
							const { gateAttemptAt: _gateAttemptAt, gatePrevStatus: _gatePrevStatus, gateRetryAt: _gateRetryAt, ...rest } = item;
							const patched = {
								...rest,
								status: exhausted ? "failed" : backStatus,
								evidence: freshEvidence,
								gateTimeouts: streak
							};
							if (!exhausted) patched.gateRetryAt = input.now + GATE_RETRY_COOLDOWN_MS;
							return patched;
						})
					}
				};
				if (exhausted) {
					advanced = releaseScopes(advanced, task.id, input.now);
					advanced = stampTaskTime(advanced, task.id, { endedAt: input.now });
				}
				const key = `gate-timeout:${task.id}:${attemptAt ?? 0}`;
				const effectiveTimeoutMs = escalatedGateTimeoutMsOf(input.gateTimeoutMs, task.gateTimeouts);
				if (!advanced.messages.some((message) => message.messageId === key)) {
					const body = exhausted ? `【门禁超时】任务 ${task.id} 门禁连续超时 ${streak}/2 次（本次有效超时 ${effectiveTimeoutMs}ms）：超时被杀不是断言失败，已停止自动重跑并转人工处理；未消耗返工次数（attempts 不变）。请确认验收命令是否挂死或调大超时后人工重新回执。` : `【门禁超时】任务 ${task.id} 门禁超时（有效超时 ${effectiveTimeoutMs}ms）被终止：这是超时，不是断言失败；不消耗返工次数（attempts 不变），未判返工。任务已退回可重跑状态（连续超时 ${streak}/2 次，${Math.round(GATE_RETRY_COOLDOWN_MS / 1e3)} 秒冷却后可再次回执）。`;
					advanced = appendMessage(advanced, {
						...makeMessage({
							from: "captain",
							to: "user",
							taskId: task.id,
							at: input.now,
							body
						}),
						messageId: key
					});
				}
				next = advanced;
				healedTaskIds.push(task.id);
				changedCount += 1;
				continue;
			}
			const key = stuckGateKeyOf(task);
			const alreadyNoticed = next.messages.some((message) => message.messageId === key);
			const receiptVerdict = verdict === "complete" ? needsReviewOf(task, input.reviewPolicy) ? "review" : "done" : "rework";
			const advanced = applyReceipt(next, task.id, {
				verdict: receiptVerdict,
				evidence: freshEvidence
			}, input.now, input.maxAttempts);
			if (advanced === next) continue;
			const settledStatus = advanced.plan.tasks.find((item) => item.id === task.id)?.status ?? receiptVerdict;
			if (alreadyNoticed) next = advanced;
			else {
				const body = `${STUCK_GATE_MARK}${task.id} 已有 exit ${freshEvidence.exitCode} 证据，自动收尾为 ${stuckGateLabelOf(settledStatus)}`;
				next = appendMessage(advanced, {
					...makeMessage({
						from: "captain",
						to: "user",
						taskId: task.id,
						at: input.now,
						body
					}),
					messageId: key
				});
			}
			healedTaskIds.push(task.id);
			changedCount += 1;
			if (settledStatus === "rework") reworkTaskIds.push(task.id);
			continue;
		}
		const ageFrom = attemptAt ?? state.taskTimes?.[task.id]?.startedAt ?? state.plannedAt;
		if (ageFrom === void 0 || input.now - ageFrom < residueGraceMs) continue;
		if (task.revisedAt !== void 0 && task.revisedAt > ageFrom) continue;
		const key = `stuck-gate-residue:${task.id}:${attemptAt ?? 0}`;
		if (next.messages.some((message) => message.messageId === key)) continue;
		const prev = task.gatePrevStatus;
		const liveBinding = state.bindings.find((binding) => binding.taskId === task.id && binding.retired !== true);
		const restored = prev === void 0 || prev === "gate" ? liveBinding !== void 0 ? "running" : "pending" : prev;
		next = {
			...next,
			plan: {
				...next.plan,
				tasks: next.plan.tasks.map((item) => {
					if (item.id !== task.id) return item;
					const { gateAttemptAt: _gateAttemptAt, gatePrevStatus: _gatePrevStatus, ...rest } = item;
					return {
						...rest,
						status: restored
					};
				})
			}
		};
		const body = `${STUCK_GATE_MARK}${task.id} 停在 gate 但无本次门禁证据（超过 ${Math.round(residueGraceMs / 1e3)}s）：已退回 ${restored} 等待重新回执`;
		next = appendMessage(next, {
			...makeMessage({
				from: "captain",
				to: "user",
				taskId: task.id,
				at: input.now,
				body
			}),
			messageId: key
		});
		healedTaskIds.push(task.id);
		changedCount += 1;
	}
	return {
		state: next,
		healedTaskIds,
		reworkTaskIds,
		changed: changedCount
	};
}
/** 自愈活动的收尾标签（只用于文案；状态机语义仍只在 applyReceipt 里）。 */
function stuckGateLabelOf(status) {
	if (status === "review") return "review（待人工验收）";
	if (status === "failed") return "failed（返工用尽）";
	return status;
}
/** 写一条孤儿返工提示；同 taskId 已有同标识的记录时原样返回（幂等）。 */
function appendOrphanReworkNotice(state, taskId, at, body) {
	if (state.messages.some((message) => message.taskId === taskId && message.from === "captain" && message.to === "user" && message.body.startsWith(ORPHAN_REWORK_MARK))) return state;
	return appendMessage(state, makeMessage({
		from: "captain",
		to: "user",
		taskId,
		at,
		body
	}));
}
/** 轮询器：一个 run 一次 listMembers（不是一任务一次），只在存在非终态任务时才查。 */
function createMemberWatcher(deps) {
	const now = deps.now ?? Date.now;
	const intervalMs = deps.intervalMs ?? 1500;
	const stallMs = deps.stallMs ?? 9e4;
	const maxAttempts = deps.maxAttempts ?? 3;
	const stepReminderAt = deps.stepReminderAt ?? 40;
	const awaitTimeoutMs = deps.awaitTimeoutMs ?? 1e4;
	/**
	* r90：每个 run 最近一次发起的对账序号。外层等待超时后，迟到的旧锁回调凭序号不匹配
	* 直接归还锁（不重复推进）；下一拍会拿到新序号，照常对账（不会被永久跳过）。
	*/
	const lockSequence = /* @__PURE__ */ new Map();
	/**
	* r90：派发/轮询等「失败只影响本轮」的 await 统一入口：带等待上限；超时（或调用方拒收）
	* 必须经 onWarn 可见，绝不让一个悬挂 Promise 永久占住 busy。
	*/
	async function guardAwait(label, work) {
		try {
			await withAwaitTimeout(work(), awaitTimeoutMs, label);
		} catch (error) {
			if (error instanceof Error && error.message.includes("等待超时")) try {
				deps.onWarn?.(`${error.message}（${label}已跳过，释放本轮占用，下一轮 tick 重试）`);
			} catch {}
		}
	}
	let timer = null;
	let busy = false;
	/**
	* r40 D1：每个 root（= `plan.sessionId`）最近一次取名单的结果，面板降级的唯一来源。
	* 只存内存、**不落盘**：它描述的是「这一刻宿主端口通不通」，写进 run 文件只会变成过期假象。
	*/
	const healthByRoot = /* @__PURE__ */ new Map();
	/**
	* r40：按 root 去重的告警键（r36 的语义保留：同一种错误只报一次，错误换了才再报）。
	* 用单键会被别的 root 的成功抹掉记录，于是同一个错误反复报——键必须跟 root 走。
	*/
	const listErrorsByRoot = /* @__PURE__ */ new Map();
	/** 最近一次取名单的 root（`memberListHealth()` 不带参数时的兜底）。 */
	let lastHealthRoot = null;
	async function tick() {
		if (busy) return 0;
		busy = true;
		try {
			if (deps.onDispatchTick !== void 0) await guardAwait("自动派发 tick", () => deps.onDispatchTick());
			const runs = deps.store.list();
			const membersByRoot = /* @__PURE__ */ new Map();
			/** r64：本轮扫出的孤儿返工任务（出锁后统一补推一次派发，见循环末尾）。 */
			const orphanDispatchIds = [];
			/** r65：本轮有门禁悬空任务被自愈 → 出锁后补推一次派发（让下游/返工卡立刻动起来）。 */
			let dispatchAfterHeal = false;
			let changed = 0;
			for (const summary of runs) {
				if (summaryIsSettled(summary)) continue;
				const runTimeoutMs = awaitTimeoutMs > 0 ? awaitTimeoutMs * 4 : awaitTimeoutMs;
				const lockSeq = (lockSequence.get(summary.runId) ?? 0) + 1;
				lockSequence.set(summary.runId, lockSeq);
				try {
					changed += await withAwaitTimeout(deps.store.withRunLock(summary.runId, async () => {
						if ((lockSequence.get(summary.runId) ?? 0) !== lockSeq) return 0;
						const loaded = deps.store.load(summary.runId);
						if (!loaded) return 0;
						const healed = advanceStuckGates(loaded, {
							now: now(),
							maxAttempts,
							reviewPolicy: deps.reviewPolicy,
							gateTimeoutMs: deps.gateTimeoutMs
						});
						const state = healed.state;
						if (healed.changed > 0) {
							dispatchAfterHeal = true;
							try {
								deps.store.save(state);
								deps.onReconciled?.(state);
							} catch (error) {
								try {
									deps.onWarn?.(`门禁悬空自愈写盘失败（下一轮重试）：${errorTextOf(error)}`);
								} catch {}
							}
						}
						const paused = state.plan.status === "paused";
						if (!state.plan.tasks.some((task) => task.status === "running" || task.status === "gate" || task.status === "interrupted" || task.status === "paused" || task.status === "rework")) return healed.changed;
						const rootId = state.plan.sessionId;
						let members = membersByRoot.get(rootId);
						if (members === void 0) try {
							members = await withAwaitTimeout(deps.listMembers(rootId), awaitTimeoutMs, "成员名单");
							membersByRoot.set(rootId, members);
							listErrorsByRoot.delete(rootId);
							lastHealthRoot = rootId;
							healthByRoot.set(rootId, {
								ok: true,
								at: now()
							});
						} catch (error) {
							const reason = errorTextOf(error);
							const text = `成员名单不可得（本轮跳过存活对账，不据此判定任何成员死亡）：${reason}`;
							if (text !== listErrorsByRoot.get(rootId)) {
								listErrorsByRoot.set(rootId, text);
								try {
									deps.onWarn?.(text);
								} catch {}
							}
							lastHealthRoot = rootId;
							healthByRoot.set(rootId, {
								ok: false,
								error: reason,
								at: now()
							});
							return healed.changed;
						}
						const at = now();
						const reconciled = reconcileMembers(state, members, at, maxAttempts);
						const judged = paused ? {
							state: reconciled.state,
							raised: []
						} : stallAlertsOf(reconciled.state, at, stallMs);
						const swept = sweepOrphanRework(judged.state, {
							now: at,
							maxAttempts,
							members
						});
						let next = swept.state;
						/** 本 run 本轮实际推进数（锁内累计，出锁后并入 tick 总数；自愈已单独计数）。 */
						let delta = healed.changed;
						if (!paused && stepReminderAt > 0 && deps.sendMemberMessage !== void 0) for (const reminder of stepRemindersOf(next, stepReminderAt)) try {
							if (!(await withAwaitTimeout(deps.sendMemberMessage(reminder.memberId, reminder.text, state.plan.sessionId), awaitTimeoutMs, "步数提醒发送")).ok) continue;
							next = recordStepReminder(next, reminder, at);
						} catch {}
						if (reconciled.changed > 0 || next !== reconciled.state) {
							try {
								deps.store.save(next);
								deps.onReconciled?.(next);
							} catch (error) {
								try {
									deps.onWarn?.(`成员对账写盘失败（下一轮重试）：${errorTextOf(error)}`);
								} catch {}
							}
							delta += reconciled.changed + judged.raised.length + swept.changed + swept.dispatchTaskIds.length;
						}
						orphanDispatchIds.push(...swept.dispatchTaskIds);
						if (!paused && deps.onPoll !== void 0) await guardAwait("Trigger 轮询", () => deps.onPoll(next));
						return delta;
					}), runTimeoutMs, `run ${summary.runId} 对账`);
				} catch (error) {
					if (error instanceof Error && error.message.includes("等待超时")) try {
						deps.onWarn?.(`${error.message}（该 run 本轮跳过，下一轮 tick 重试）`);
					} catch {}
				}
			}
			if ((orphanDispatchIds.length > 0 || dispatchAfterHeal) && deps.onDispatchTick !== void 0) await guardAwait("自动派发 tick", () => deps.onDispatchTick());
			return changed;
		} finally {
			busy = false;
		}
	}
	return {
		tick,
		memberListHealth(rootId) {
			const key = rootId ?? lastHealthRoot;
			return key === null ? void 0 : healthByRoot.get(key);
		},
		start() {
			if (timer !== null) return;
			timer = setInterval(() => {
				tick().catch(() => {});
			}, intervalMs);
			if (typeof timer === "object" && timer !== null && "unref" in timer) timer.unref();
		},
		stop() {
			if (timer === null) return;
			clearInterval(timer);
			timer = null;
		}
	};
}
/** 错误正文（只给告警文案用：本文件不引入其它模块的错误格式化，避免依赖方向反转）。 */
function errorTextOf(error) {
	return error instanceof Error ? error.message : String(error);
}
/** 宿主 4 态 → 本项目需要的三分法：alive / dead / unknown。 */
function normalizeHostStatus(status) {
	const value = (status ?? "").trim().toLowerCase();
	if (value === "running" || value === "provisioning" || value === "busy" || value === "active") return "alive";
	if (value === "inactive" || value === "failed" || value === "stopped" || value === "terminated") return "dead";
	return "unknown";
}
function patch(state, taskId, changes) {
	return {
		...state,
		plan: {
			...state.plan,
			tasks: state.plan.tasks.map((task) => task.id === taskId ? {
				...task,
				...changes
			} : task)
		}
	};
}
// src/host/team/confirm.ts
/** 重跑门禁时摘要里保留的原验收命令前缀长度（再长面板也读不出来）。 */
const ACCEPTANCE_SNIPPET = 40;
/** 5 类不可逆动作（AC-11）。可逆动作**绝不**进这个集合（AC-12 靠它做反向断言）。 */
const IRREVERSIBLE_ACTIONS = /* @__PURE__ */ new Set([
	"cancel",
	"cancelTask",
	"skipTask",
	"updateAcceptance",
	"forceParallel"
]);
/** 终态判定（跳过任务后，终态下游即便缺产物也不会再被派发 —— 只有未终态的才算影响面）。 */
const TERMINAL_STATUSES = /* @__PURE__ */ new Set([
	"done",
	"failed",
	"cancelled",
	"skipped",
	"interrupted"
]);
/** 写域占用方：正在跑 / 在门禁 / 在等写域的任务都可能与目标冲突。 */
const HOLDER_STATUSES = /* @__PURE__ */ new Set([
	"running",
	"gate",
	"waiting"
]);
/** 类型收窄（AC-11 的机械入口）：只有这五种动作需要确认，其余一律直接执行。 */
function isIrreversibleAction(action) {
	return IRREVERSIBLE_ACTIONS.has(action.type);
}
function tasksOf(state) {
	return state.plan?.tasks ?? [];
}
function taskOf(state, taskId) {
	return tasksOf(state).find((task) => task.id === taskId);
}
/** 传递闭包：`taskId` 的下游里**尚未终态**的任务数（跳过它后会在缺产物下继续的数量）。 */
function downstreamCount(tasks, taskId) {
	const blocked = /* @__PURE__ */ new Set();
	const queue = [taskId];
	while (queue.length > 0) {
		const current = queue.shift();
		for (const task of tasks) {
			if (task.id === taskId || blocked.has(task.id)) continue;
			if (!task.dependsOn.includes(current)) continue;
			blocked.add(task.id);
			if (!TERMINAL_STATUSES.has(task.status)) queue.push(task.id);
		}
	}
	let count = 0;
	for (const task of tasks) if (blocked.has(task.id) && !TERMINAL_STATUSES.has(task.status)) count += 1;
	return count;
}
/** 正在跑的成员数（`cancel` 的影响面）：只有 `running` 任务才有活着的成员可中断。 */
function runningMemberCount(state) {
	return tasksOf(state).filter((task) => task.status === "running").length;
}
/** 与目标任务写域冲突的占用任务（`forceParallel` 的影响面）。 */
function scopeHolderOf(state, target) {
	const scopes = target.writeScopes ?? [];
	return tasksOf(state).find((task) => {
		if (task.id === target.id || !HOLDER_STATUSES.has(task.status)) return false;
		return conflictingScopes(task.writeScopes ?? [], scopes).length > 0;
	});
}
function acceptanceSnippet(value) {
	const text = (value ?? "").trim().replace(/\s+/g, " ");
	if (text === "") return "（空）";
	return text.length > ACCEPTANCE_SNIPPET ? `${text.slice(0, ACCEPTANCE_SNIPPET)}…` : text;
}
/**
* 影响面文案（AC-13 要求逐字可见）：模板固定，只替换事实。
*
* 不含「确定 / 取消」这类按钮措辞——动词短语（终止运行 / 跳过任务…）由面板按钮负责，
* 摘要只回答「会发生什么」。
*/
function confirmSummaryOf(action, state) {
	const runId = state.plan?.runId ?? "未知运行";
	switch (action.type) {
		case "cancel": return `终止运行 ${runId}（将中断 ${runningMemberCount(state)} 个运行中成员）`;
		case "cancelTask": {
			const task = taskOf(state, action.taskId);
			return `中断成员 ${state.bindings?.find((binding) => binding.taskId === action.taskId && binding.retired !== true)?.name ?? "该任务成员"}（任务 ${task?.id ?? action.taskId}）`;
		}
		case "skipTask": return `跳过任务 ${action.taskId}（下游 ${downstreamCount(tasksOf(state), action.taskId)} 个任务将在缺产物下继续）`;
		case "updateAcceptance": {
			const task = taskOf(state, action.taskId);
			return `重跑任务 ${action.taskId} 的门禁（原验收：${acceptanceSnippet(task?.acceptance ?? "")}）`;
		}
		case "forceParallel": {
			const task = taskOf(state, action.taskId);
			const holder = task ? scopeHolderOf(state, task) : void 0;
			return `强制并行任务 ${action.taskId}（与 ${holder?.id ?? "其他任务"} 写域冲突）`;
		}
		default: return `执行 ${action.type}（不可逆）`;
	}
}
/**
* 构造一条待确认记录。
*
* `id` 里带时间戳与动作名：同一 run 只允许一条未决记录，因此不需要更强的唯一性；
* 但 `confirmPending` 必须能区分「确认的是刚看到的那条」与「陈旧 id」，所以 id 不能是常量。
*/
function pendingFor(state, action, now) {
	const pending = {
		id: `pending-${now.toString(36)}-${action.type}`,
		action,
		runId: state.plan.runId,
		createdAt: now,
		summary: confirmSummaryOf(action, state),
		irreversible: true
	};
	if ("taskId" in action && typeof action.taskId === "string") pending.taskId = action.taskId;
	return pending;
}
/** 落盘记录 → 视图（`waitedText` 每次按 now 重算，绝不落盘，见 `waitedTextOf`）。 */
function pendingViewOf(pending, now) {
	if (!pending) return void 0;
	const view = {
		id: pending.id,
		action: pending.action.type,
		runId: pending.runId,
		createdAt: pending.createdAt,
		summary: pending.summary,
		irreversible: true,
		waitedText: waitedTextOf(pending.createdAt, now)
	};
	if (pending.taskId !== void 0) view.taskId = pending.taskId;
	return view;
}
// src/shared/run-scope.ts
/** 18 个：目标是一个 run。 */
const RUN_SCOPED_ACTION_TYPES = [
	"pause",
	"resumeTeam",
	"dispatch",
	"cancel",
	"closeRun",
	"setTaskRole",
	"cancelTask",
	"skipTask",
	"pauseTask",
	"resumeTask",
	"updateAcceptance",
	"message",
	"resume",
	"receipt",
	"reviewTask",
	"confirmPending",
	"rejectPending",
	"forceParallel"
];
/** confirm/reject 的目标只能由 body.runId 给出（action 自身没有 runId 字段），必须显式。 */
const RUN_ID_REQUIRED_TYPES = ["confirmPending", "rejectPending"];
/**
* r91：入口**不持 run 锁**的 run 级动作。
*
* `receipt` 的门禁执行可能长时间悬挂，整段等待不能放进 run 锁：否则同 run 的其它动作
* 与「门禁悬空自愈」都被堵在同一把锁后面。bridge 对 receipt 分三段处理：
* 锁内预检并登记 gate 态 → 锁外跑门禁 → 再取锁按最新状态落盘（门禁期间被修订/取消/暂停/
* 交接的竞态由第三段判定，旧结果不覆盖新状态）。
*/
const RUN_LOCK_EXEMPT_ACTION_TYPES = ["receipt"];
const RUN_SCOPED_SET = new Set(RUN_SCOPED_ACTION_TYPES);
const RUN_ID_REQUIRED_SET = new Set(RUN_ID_REQUIRED_TYPES);
const RUN_LOCK_EXEMPT_SET = new Set(RUN_LOCK_EXEMPT_ACTION_TYPES);
function isRunScopedAction(type) {
	return RUN_SCOPED_SET.has(type);
}
function requiresExplicitRunId(type) {
	return RUN_ID_REQUIRED_SET.has(type);
}
/** 入口是否豁免 run 锁（豁免者在执行体内自行分段持锁，不改变它的 run 级语义）。 */
function isRunLockExemptAction(type) {
	return RUN_LOCK_EXEMPT_SET.has(type);
}
// src/host/team/usage.ts
const RANK = {
	"per-member": 2,
	"aggregate-only": 1,
	unavailable: 0
};
/** 宿主可能发出的事件类型（只认 assistant 消息，其余一律忽略）。 */
const MESSAGE_EVENT_TYPES = /* @__PURE__ */ new Set([
	"assistant/message",
	"assistant.message",
	"message.assistant"
]);
function isRecord$1(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
function finiteOrUndefined(value) {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : void 0;
}
function firstNumber(...values) {
	for (const value of values) {
		const num = finiteOrUndefined(value);
		if (num !== void 0) return num;
	}
}
/** 把任意 `usage` 片段收敛成 `TokenTotals`；一个数字都没有 → null（该事件不计用量）。 */
function tokenTotalsOf(raw) {
	if (!isRecord$1(raw)) return null;
	const input = firstNumber(raw.inputTokens, raw.input, raw.promptTokens, raw.prompt);
	const output = firstNumber(raw.outputTokens, raw.output, raw.completionTokens, raw.completion);
	const declared = firstNumber(raw.totalTokens, raw.total);
	const cacheRead = firstNumber(raw.cacheReadTokens, raw.cacheRead, raw.cacheReadInputTokens, raw.promptCacheReadTokens);
	const cacheWrite = firstNumber(raw.cacheWriteTokens, raw.cacheWrite, raw.cacheCreationTokens);
	const calls = firstNumber(raw.calls, raw.callCount, raw.requestCount);
	if (declared === void 0 && input === void 0 && output === void 0 && cacheRead === void 0 && cacheWrite === void 0 && calls === void 0) return null;
	const totals = { total: declared ?? (input ?? 0) + (cacheRead ?? 0) + (output ?? 0) };
	if (input !== void 0) totals.input = input;
	if (output !== void 0) totals.output = output;
	if (cacheRead !== void 0) totals.cacheRead = cacheRead;
	if (cacheWrite !== void 0) totals.cacheWrite = cacheWrite;
	if (calls !== void 0) totals.calls = calls;
	return totals;
}
/** 两条合计相加：缺失分项按 0 参与，结果只带**真的有过**的分项，避免凭空补 0。 */
function addTotals$1(current, add) {
	const next = { total: (current?.total ?? 0) + add.total };
	const sumOf = (key) => {
		if (current?.[key] === void 0 && add[key] === void 0) return void 0;
		return (current?.[key] ?? 0) + (add[key] ?? 0);
	};
	const input = sumOf("input");
	const output = sumOf("output");
	const cacheRead = sumOf("cacheRead");
	const cacheWrite = sumOf("cacheWrite");
	const calls = sumOf("calls");
	if (input !== void 0) next.input = input;
	if (output !== void 0) next.output = output;
	if (cacheRead !== void 0) next.cacheRead = cacheRead;
	if (cacheWrite !== void 0) next.cacheWrite = cacheWrite;
	if (calls !== void 0) next.calls = calls;
	return next;
}
/**
* 一条 assistant 消息 = 一次模型调用（r17 口径）。
*
* 宿主 usage 里没有调用次数计数器，只能由事件条数推出；显式给了 `calls` 的宿主字段优先。
*/
function countCall(totals) {
	if (totals.calls === void 0) totals.calls = 1;
	return totals;
}
function sumByMember(record) {
	let acc;
	for (const totals of Object.values(record.byMember ?? {})) acc = addTotals$1(acc, totals);
	return acc;
}
/**
* 把宿主 payload 归一成 {@link UsageEventInput}；不是「assistant 消息带用量」就返回 null。
*
* 真实宿主签名（`cordis_inspect_query(platform=host, provider=Event, method=listEvents,
* input={"event":"session/event"})` 的原文）：
*   `'session/event'(this: Scoped<Session>, session: Session, event: SessionEvent): void`
* 即监听器收到**两个参数**：会话对象（`session.id` 是 SessionId）与事件对象
* （`{ type, seq, time, data }`，用量在 `event.data.usage`，类型是 `assistant/message`）。
*
* r13 初版只按「单参数对象」解析，真实形状下一条都取不到 → 归属恒为 `unavailable`、
* 面板整列显示「不可得」。这里**优先**按真实签名解析，旧形状继续兼容（历史单测 +
* 宿主将来换壳不至于整块失效）。
*/
function usageOfSessionEvent(payload) {
	const hostShape = usageOfHostArgs(payload);
	if (hostShape !== void 0) return hostShape;
	if (!isRecord$1(payload)) return null;
	const body = isRecord$1(payload.event) ? payload.event : isRecord$1(payload.message) ? payload.message : payload;
	const type = typeof payload.type === "string" ? payload.type : typeof body.type === "string" ? body.type : void 0;
	if (type !== void 0 && !MESSAGE_EVENT_TYPES.has(type)) return null;
	const parsed = tokenTotalsOf(body.usage ?? payload.usage);
	if (!parsed) return null;
	const usage = countCall(parsed);
	const agent = isRecord$1(body.agent) ? body.agent : isRecord$1(payload.agent) ? payload.agent : void 0;
	const sessionId = firstString(body.sessionId, payload.sessionId, body.agentId, payload.agentId, agent?.id) ?? void 0;
	const seq = firstNumber(body.seq, payload.seq);
	const eventKey = firstString(body.eventId, body.id, payload.eventId, payload.id) ?? (sessionId !== void 0 ? `${sessionId}:${seq ?? "?"}` : void 0);
	const input = { usage };
	if (sessionId !== void 0) input.sessionId = sessionId;
	if (taskIdOf(payload, body) !== void 0) input.taskId = taskIdOf(payload, body);
	if (eventKey !== void 0) input.eventKey = eventKey;
	return input;
}
function firstString(...values) {
	for (const value of values) if (typeof value === "string" && value !== "") return value;
}
/**
* 真实宿主形状解析；`undefined` = 不是这个形状（交给旧逻辑），`null` = 是但没用量。
*
* 三种包裹都见过：监听器数组 `[session, event]`、对象 `{ session, event }`、
* 以及直接给事件本身（`{ type, seq, data }`）。
*/
function usageOfHostArgs(payload) {
	const pair = hostPairOf(payload);
	if (pair === void 0) return void 0;
	const type = typeof pair.event.type === "string" ? pair.event.type : void 0;
	if (type === void 0 || !MESSAGE_EVENT_TYPES.has(type)) return null;
	const data = isRecord$1(pair.event.data) ? pair.event.data : void 0;
	const parsed = tokenTotalsOf(data?.usage ?? pair.event.usage);
	if (!parsed) return null;
	const usage = countCall(parsed);
	const sessionId = firstString(isRecord$1(pair.session) ? firstString(pair.session.id) : void 0, data?.sessionId, pair.event.sessionId, data?.agentId);
	const seq = firstNumber(pair.event.seq, data?.seq);
	const eventKey = firstString(pair.event.eventId, pair.event.id) ?? (sessionId !== void 0 ? `${sessionId}:${seq ?? "?"}` : void 0);
	const taskId = firstString(data?.taskId, pair.event.taskId);
	const input = { usage };
	if (sessionId !== void 0) input.sessionId = sessionId;
	if (taskId !== void 0) input.taskId = taskId;
	if (eventKey !== void 0) input.eventKey = eventKey;
	return input;
}
function hostPairOf(payload) {
	if (Array.isArray(payload)) {
		const [first, second] = payload;
		if (isRecord$1(second) && typeof second.type === "string") return {
			session: isRecord$1(first) ? first : void 0,
			event: second
		};
		if (isRecord$1(first) && typeof first.type === "string") return { event: first };
		return;
	}
	if (!isRecord$1(payload)) return void 0;
	if (isRecord$1(payload.event) && typeof payload.event.type === "string") return {
		session: isRecord$1(payload.session) ? payload.session : void 0,
		event: payload.event
	};
	if (typeof payload.type === "string" && isRecord$1(payload.data)) return { event: payload };
}
/** payload 里若已带任务 id 就直接用（宿主将来若补字段，这里一处即可跟上）。 */
function taskIdOf(payload, body) {
	return firstString(body.taskId, payload.taskId);
}
/**
* 身份匹配：payload 里的 agent/session id 若等于某个 binding 的 `memberId`，就归到该成员。
*
* 匹配不到**不猜**（不按名字、不按时间最近），返回 undefined → 该事件降级为 aggregate-only。
*/
function memberIdOf(bindings, candidate) {
	if (!candidate || !bindings) return void 0;
	return bindings.some((binding) => binding?.memberId === candidate) ? candidate : void 0;
}
/**
* 累加一次用量事件（纯函数，返回新记录，不改入参）。
*
* 归属只能降级：一次「无身份」事件会让 run 从 `per-member` 掉到 `aggregate-only`，此后
* 即使再收到带身份的事件也不回升 —— 否则合计会与分项对不上（同一段时间被记两次）。
*/
function applyUsage(record, event, now) {
	const base = record ?? {
		attribution: "unavailable",
		byMember: {},
		byTask: {},
		updatedAt: now
	};
	const next = {
		...base,
		attribution: base.attribution,
		byMember: { ...base.byMember ?? {} },
		byTask: { ...base.byTask ?? {} },
		updatedAt: now
	};
	const totals = tokenTotalsOf(event.usage);
	if (!totals) return next;
	const hasData = base.total !== void 0 || Object.keys(next.byMember).length > 0;
	const candidate = event.memberId ? "per-member" : "aggregate-only";
	next.attribution = hasData ? RANK[candidate] < RANK[base.attribution] ? candidate : base.attribution : candidate;
	if (event.memberId) next.byMember[event.memberId] = addTotals$1(next.byMember[event.memberId], totals);
	if (event.taskId) next.byTask[event.taskId] = addTotals$1(next.byTask[event.taskId], totals);
	next.total = addTotals$1(next.total, totals);
	return next;
}
function sameTotals(left, right) {
	if (left === right) return true;
	if (left === void 0 || right === void 0) return false;
	return left.total === right.total && left.input === right.input && left.output === right.output && left.cacheRead === right.cacheRead && left.cacheWrite === right.cacheWrite && left.calls === right.calls;
}
function sameTotalsMap(left, right) {
	const leftKeys = Object.keys(left);
	const rightKeys = Object.keys(right);
	if (leftKeys.length !== rightKeys.length) return false;
	return leftKeys.every((key) => sameTotals(left[key], right[key]));
}
/**
* 用「宿主会话投影读到的成员累计用量」合成 UsageRecord（r17，**覆盖**语义）。
*
* 与 {@link applyUsage} 的区别（为什么必须另写一个）：
*   - 事件是增量，重复投递要相加；投影是**累计值**，第二次读到同一个数必须覆盖而不是相加，
*     否则快照 2 秒一刷会把用量刷成两倍、四倍……
*   - 只有真的读到数的成员才写：本次读不到的成员（会话被卸载 / 宿主重启）保留已落盘的旧值，
*     历史不能因为「这一帧没读到」就消失。
*   - `byTask` 对本次读到的任务按成员重新求和（同任务的多个绑定累加），未触及的任务保留旧值；
*     `total` = 各 `byMember` 之和，保证合计与分项永远对得上。
*
* 返回值**同一引用 = 数值没变**（调用方据此跳过落盘）；`entries` 为空时原样返回（不写、不补 0）。
*/
function applyProjectionUsage(record, entries, now) {
	if (entries.length === 0) return record;
	const byMember = { ...record?.byMember ?? {} };
	const byTask = { ...record?.byTask ?? {} };
	const taskTotals = {};
	for (const entry of entries) {
		byMember[entry.memberId] = entry.totals;
		if (entry.taskId === void 0 || entry.taskId === "") continue;
		taskTotals[entry.taskId] = addTotals$1(taskTotals[entry.taskId], entry.totals);
	}
	for (const [taskId, totals] of Object.entries(taskTotals)) byTask[taskId] = totals;
	const merged = {
		attribution: "per-member",
		byMember,
		byTask,
		updatedAt: now
	};
	const total = sumByMember(merged);
	if (total !== void 0) merged.total = total;
	if (record !== void 0 && record.attribution === "per-member" && sameTotalsMap(record.byMember ?? {}, byMember) && sameTotalsMap(record.byTask ?? {}, byTask) && sameTotals(record.total, total)) return record;
	return merged;
}
const NO_EVENT_REASON = "尚无用量事件";
const NO_PROVIDER_REASON = "宿主未上报本 run 的用量";
/** run 级用量单元格：`record` 存在且有数字才 `provider`（含 0），否则 `unavailable` + 原因。 */
function runUsageOf(record) {
	if (!record) return {
		source: "unavailable",
		reason: NO_EVENT_REASON
	};
	if (record.attribution === "unavailable" && record.total === void 0) return {
		source: "unavailable",
		reason: NO_PROVIDER_REASON
	};
	return usageCellOf(record.total ?? sumByMember(record), NO_PROVIDER_REASON);
}
/** 任务级用量单元格：优先 byTask，其次 byMember（该任务的成员），最后按归属状态给原因。 */
function taskUsageOf(record, taskId, memberId) {
	if (!record) return {
		source: "unavailable",
		reason: NO_EVENT_REASON
	};
	const byTask = record.byTask?.[taskId];
	if (byTask) return usageCellOf(byTask, NO_PROVIDER_REASON);
	if (memberId) {
		const byMember = record.byMember?.[memberId];
		if (byMember) return usageCellOf(byMember, NO_PROVIDER_REASON);
	}
	if (record.attribution === "aggregate-only") return {
		source: "unavailable",
		reason: "宿主只上报了 run 合计，未按成员归属"
	};
	if (record.attribution === "per-member") return {
		source: "unavailable",
		reason: "该任务还没有用量事件"
	};
	return {
		source: "unavailable",
		reason: NO_PROVIDER_REASON
	};
}
function createUsageDeduper(limit = 2e3) {
	const keys = /* @__PURE__ */ new Map();
	return {
		seen(runId, key) {
			const full = `${runId}\u0000${key}`;
			if (keys.has(full)) return true;
			keys.set(full, true);
			while (keys.size > limit) {
				const oldest = keys.keys().next().value;
				if (oldest === void 0) break;
				keys.delete(oldest);
			}
			return false;
		},
		drop(runId) {
			const prefix = `${runId}\u0000`;
			for (const key of [...keys.keys()]) if (key.startsWith(prefix)) keys.delete(key);
		},
		size() {
			return keys.size;
		}
	};
}
// src/host/bridge.ts
/**
* 面板桥的领域层：把「面板要看的」与「面板能做的」收敛成一个快照方法 + 一个动作方法，
* 与传输方式（HTTP / 工具调用）无关 —— 传输由 host/http.ts 与 adapters.ts 负责。
*
* 两条入口共用本文件（AC 高频缺陷「工具能用、面板不能用」的唯一防线）：
*   - HTTP：POST /api/auto-team/act  →  bridge.act
*   - 工具：auto_team_message / auto_team_receipt / auto_team_memory / auto_team_role → 同一个 bridge.act
*
* 20 个动作与拒绝码对照（TECHNICAL §4.2 / §5.x；r7 新增 4 个动作与 PAUSED 码，
* r11 新增 cancelTask / skipTask / updateAcceptance 三个单任务动作，
* r24 新增 closeRun 与「残留计划自动对账」）：
*   toggle               → 只改开关并落盘，**绝不派发**（反目标 1）
*   dispatch             → NOT_ENABLED / NO_PLAN / NOT_FOUND(runId) / PLAN_ALREADY_DISPATCHED /
*                          ROLE_UNAVAILABLE / MODEL_UNRESOLVABLE / CONCURRENCY_FULL（后三者来自编排层 skipped 分类）
*   cancel               → NO_PLAN
*   setTaskRole          → NOT_ENABLED / NO_PLAN / NOT_FOUND / BAD_REQUEST（已派发不可换角）
*   message              → NOT_ENABLED / NO_PLAN / NOT_FOUND / BAD_REQUEST / NO_CALLER（端口透传）
*   resume               → NOT_ENABLED / NO_PLAN / NOT_FOUND
*   receipt              → NOT_ENABLED / NO_PLAN / NOT_FOUND / GATE_FAILED（空验收命令）
*   saveMemory           → NOT_ENABLED / BAD_REQUEST（非法文件名）
*   deleteMemory         → NOT_ENABLED / BAD_REQUEST / NOT_FOUND
*   saveRole             → BAD_REQUEST（未启用也放行：全局配置，见 CONFIG_ACTIONS）
*   deleteRole           → NOT_FOUND / BAD_REQUEST（内置角色不可删；未启用也放行）
*   pause                → NOT_ENABLED / NO_PLAN / BAD_REQUEST（计划已结束）；重复暂停幂等
*   resumeTeam           → NOT_ENABLED / NO_PLAN / BAD_REQUEST（计划已结束）；未暂停幂等 no-op
*   restoreDefaultRoles  → BAD_REQUEST（角色库不可写；未启用也放行）
*   saveSettings         → BAD_REQUEST（任一项非法 → 磁盘一字不改；未启用也放行）
*   cancelTask           → NO_PLAN / NOT_FOUND / BAD_REQUEST（允许集只从 shared/task-actions.ts 派生）
*   skipTask             → NO_PLAN / NOT_FOUND / BAD_REQUEST（下游 blocked → pending）
*   updateAcceptance     → NO_PLAN / NOT_FOUND / BAD_REQUEST（空串 → 三条模板全文）；
*                          `done` 允许（r13 取代 r11#AC-26）并当场重跑门禁，结论走 applyReceipt
*   closeRun             → NOT_FOUND（不存在/不属于当前会话）/ BAD_REQUEST（仍有存活成员或名单不可读）；
*                          目标已是终态 → `unchanged`（幂等，不报错）
*
* **PAUSED 闸门**（r7 AC-16）：计划处于暂停态时，`dispatch` / `resume` / `receipt` 一律被拒
* （这三个都会推进状态机），其余动作放行。闸门就在 `act()` 的入口处一处判断，不散落到组件。
*
* **NOT_ENABLED 闸门**（r69 修正）：未启用时只放行 `CONFIG_ACTIONS`（toggle + saveRole /
* deleteRole / restoreDefaultRoles / saveSettings 这四项全局配置），其余动作一律 NOT_ENABLED。
*/
/** 门禁串行队列上限（TECHNICAL §5.3：避免一次 receipt 风暴炸出多个 shell）。 */
const GATE_QUEUE_LIMIT = 8;
/** 活动流最多保留的条数（面板只显示最近 50 条，避免快照无限膨胀）。 */
const ACTIVITY_LIMIT = 50;
/** peer 交接消息的 messageId 前缀（`handoff:<上游>-><下游>`，AC-5 的幂等键，由 team/handoff.ts 生成）。 */
const HANDOFF_MESSAGE_PREFIX = "handoff:";
/** 历史行没有用量记录时 `UsageCell.reason` 的统一文案（与 library 的项目 run 行同一口径）。 */
const HISTORY_USAGE_REASON = "宿主未上报本 run 的用量";
/**
* r79：桥内可携带 HTTP 语义的错误。
*
* `snapshot(sessionId, runId)` 显式 runId 找不到/不属于本会话时抛出它（替代 r78 的
* 「返回空 state 的正常快照」）；http 路由把它映射成 `{ error: { code, message } }` + 404。
*/
var BridgeError = class extends Error {
	code;
	httpStatus;
	constructor(code, message, httpStatus = 404) {
		super(message);
		this.name = "BridgeError";
		this.code = code;
		this.httpStatus = httpStatus;
	}
};
/** 空验收命令的拒绝码：TECHNICAL §5.3 明确要求 GATE_FAILED，但 §4.2 的码表未收录，故窄化断言。 */
const GATE_FAILED = "GATE_FAILED";
const NOT_ENABLED_TEXT = "自动团队未启用：请先在输入框内的「自动团队」选项处启用";
/**
* r69：**未启用时仍然放行**的动作 = 开关本身 + 全局配置（角色 / 技能 / 设置）。
*
* 为什么必须放行（真机复现的缺陷）：角色与设置是**全局配置**（`auto-team/roles/*.json`、
* `auto-team/settings.json` 都只有一份，与会话无关），而设置页是 root 作用域座位
* （`src/client/slots.ts` 的 `settings.section`），宿主不会给它会话 id，客户端只能发
* `sessionId: 'current'`；`flags` 里按真实会话 id（`session-…` / uuid）记开关，永远没有
* 'current' 这一条 → 旧闸门把设置页的**每一次**保存都判 NOT_ENABLED（用户症状：
* 「改默认模型保存没效果，重开设置也丢」）。改角色/改设置不派发、不推进任何 run，
* 与开关状态无关，因此不进「未启用」闸门。
*
* 注意：这里**不放行** `saveMemory` / `deleteMemory` / `curateMemory` —— 记忆写入按会话
* 解析项目根，仍受开关约束；也**不放行**任何推进类动作（dispatch / resume / receipt / …）。
*/
const CONFIG_ACTIONS = /* @__PURE__ */ new Set([
	"toggle",
	"saveRole",
	"deleteRole",
	"restoreDefaultRoles",
	"saveSettings"
]);
/**
* PAUSED 文案（AC-16）：必须同时说清「为什么被拒」与「下一步点哪儿」。
*
* t8：两级暂停入口的按钮名不同（页头「继续团队」/ 行内「继续此任务」），旧文案点的
* 「继续任务」在 UI 里已不存在 —— 用户照着文字找不到按钮。这里分别点名两级入口。
*/
const PAUSED_TEXT = "任务已暂停：团队暂停请点面板顶部「继续团队」，单卡暂停请点该行「继续此任务」";
/** 暂停期间被闸门拒绝的动作（三个都会推进状态机；其余动作照常放行）。 */
const PAUSED_BLOCKED = /* @__PURE__ */ new Set([
	"dispatch",
	"resume",
	"receipt",
	"reviewTask"
]);
/**
* r24：已做过残留计划对账的 `dataRoot`（进程级、每个盘只跑一次）。
*
* 放在模块级而不是 bridge 实例上：同一进程可能装配多个 bridge（测试夹具 / 多 profile），
* 但对同一份 runs 目录重复对账没有意义；第二次进来时状态已是 `terminated`，结果也必须一致。
*/
const reconciledDataRoots = /* @__PURE__ */ new Set();
/** r24：用户手动终止残留计划时落的收口文案（逐字由需求给定）。 */
const CLOSE_RUN_REASON = "用户终止残留计划";
function createBridge(deps) {
	const now = deps.now ?? (() => Date.now());
	if (!reconciledDataRoots.has(deps.dataRoot)) {
		reconciledDataRoots.add(deps.dataRoot);
		try {
			const repairedRuns = repairClosedRuns(deps.store, { onWarn: deps.onWarn });
			if (repairedRuns.length > 0) deps.onWarn?.(`自动团队：已修正 ${repairedRuns.length} 个已收口运行的残留任务（${repairedRuns.join("、")}）`);
		} catch (error) {
			deps.onWarn?.(`自动团队：修正已收口运行失败：${error instanceof Error ? error.message : String(error)}`);
		}
		try {
			const reconciledRuns = reconcileStalePlans(deps.store, { now: now() });
			if (reconciledRuns.length > 0) deps.onWarn?.(`自动团队：已自动收口 ${reconciledRuns.length} 个残留计划（${reconciledRuns.join("、")}）`);
		} catch (error) {
			deps.onWarn?.(`自动团队：残留计划对账失败：${error instanceof Error ? error.message : String(error)}`);
		}
	}
	/**
	* 生效设置（r7 AC-13）：**每次读盘**而不是装配时读一次 —— 用户在设置页改完立刻生效，
	* 不需要重启宿主。读失败（文件损坏/无权限）由 `settingsRepo.read()` 自己回落缺省，这里不再兜。
	*/
	function settingsOf() {
		return deps.settingsRepo === void 0 ? defaultSettings() : deps.settingsRepo.read();
	}
	/**
	* 本次门禁要用的执行目录与产物目录（按会话解析）。
	*
	* 判定顺序刻意如此：
	*  1. `workspaceOf(sessionId)` 给得出**非空白**路径 → 它就是会话工作区；产物跟着会话走
	*     （`<workspace>/.auto-team/artifacts`，与项目记忆同根）。
	*  2. 取不到（旧宿主 / 该会话尚无 Agent / 解析抛错）→ 回退装配时的 `cwd`/`artifactsDir`。
	*
	* 解析异常绝不冒泡：门禁失败的原因必须是验收命令本身，而不是「找目录时崩了」。
	*/
	function gateContextOf(sessionId) {
		let workspace;
		try {
			workspace = deps.gate.workspaceOf?.(sessionId);
		} catch {
			workspace = void 0;
		}
		const value = (workspace ?? "").trim();
		if (value === "") return {
			cwd: deps.gate.cwd,
			artifactsDir: deps.gate.artifactsDir
		};
		return {
			cwd: value,
			artifactsDir: projectArtifactsDir(value)
		};
	}
	/**
	* 停滞阈值：装配层显式注入优先（测试/演练要固定阈值），否则取 settings（缺省 = `STALL_MS`）。
	* 这条优先级刻意与「设置生效点」相反，理由见 AC-11：常量值不变、参数可注入，
	* 单测才能用 2000ms 打出 stalls 而不必等 90 秒。
	*/
	function stallMsOf(settings) {
		return deps.stallMs ?? (settings ?? settingsOf()).stallMs;
	}
	/**
	* 技能投影（r10 AC-18：四来源 + 「已修改」标记）。
	*
	* 有技能仓储时**只认仓储投影**（磁盘是唯一真相：seed 铺底 + 用户覆盖层）；
	* 没装配仓储时回退内置只读投影，`source:'builtin' / modified:false` —— 与 r7 逐字一致，
	* 保证「装配层漏接线」不会让面板的技能列表凭空消失。
	*/
	function skillsOf() {
		const repo = deps.skills;
		if (repo !== void 0) return repo.projection();
		return BUILTIN_SKILLS.map((skill) => ({
			id: skill.id,
			title: skill.title,
			description: firstLine(skill.body.replace(/^#+\s*/, "")),
			source: "builtin",
			modified: false
		}));
	}
	/**
	* 系统技能扫描（r10 AC-19 / AC-18b）：**只扫一次盘**，投影与不可用原因一起带出去。
	*
	* 为什么连 reason 一起下发：「扫到 0 条」与「本机没有这个库」在界面上必须长得不一样。
	* 只给空数组，用户看到的就是「弹层空着、也不说为什么」——验收 R2 卡的就是这一处。
	*/
	function systemSkillScan() {
		const source = deps.systemSkills;
		if (source === void 0) return {
			skills: [],
			reason: "系统技能库未装配（宿主未注入扫描器）"
		};
		try {
			const scan = source.scan();
			return {
				skills: scan.skills.map((skill) => ({
					name: skill.name,
					description: skill.description
				})),
				...scan.reason === void 0 ? {} : { reason: scan.reason }
			};
		} catch (error) {
			return {
				skills: [],
				reason: `系统技能库扫描失败：${error instanceof Error ? error.message : String(error)}`
			};
		}
	}
	const flags = loadFlags();
	let messageSeq = 0;
	/**
	* r91：门禁队列**按 run 分链**。
	*
	* 原来全 bridge 共享一条链（上限 8）：一个 run 的门禁悬挂会把其它 run 的排队门禁全堵死。
	* 现在每个 run 各有一条 FIFO 链 —— 同一 run 的门禁仍串行（不并发双跑），悬挂只占本 run 的位。
	*/
	const gateQueues = /* @__PURE__ */ new Map();
	/**
	* r70：同一任务的回执在途去重（key = runId + taskId）。
	*
	* 门禁是异步的，会 await 期间任务落盘为 `gate`；成员回执与宿主自动代跑可能先后进入
	* （`withRunLock` 可重入 / 测试桩 store 无锁时两路真的并行）。第二路再跑一遍门禁只会
	* 用陈旧快照和调用时的状态把状态机搅乱 —— 后到的一路直接拒绝，等第一路的结果落盘。
	*/
	const receiptInflight = /* @__PURE__ */ new Set();
	function flagsPath() {
		return `${deps.dataRoot}/sessions.json`;
	}
	function loadFlags() {
		const path = flagsPath();
		if (!existsSync(path)) return {};
		try {
			const parsed = JSON.parse(readFileSync(path, "utf8"));
			return parsed !== null && typeof parsed === "object" ? parsed : {};
		} catch {
			return {};
		}
	}
	function persistFlags() {
		mkdirSync(deps.dataRoot, { recursive: true });
		const path = flagsPath();
		const tmp = `${path}.tmp`;
		writeFileSync(tmp, `${JSON.stringify(flags, null, 2)}\n`, "utf8");
		renameSync(tmp, path);
	}
	function loadState(sessionId) {
		return deps.store.latestForSession(sessionId);
	}
	/**
	* 指定 run 的读取口（t3）：`runId` 缺省 = 现有「活动 run」逻辑，一字不改；
	* 给了 `runId` 就只认那一份 —— 不存在或不属于本会话一律 null，**绝不回退到活动 run**
	*（静默回退正是「跨 run 把消息发到别人成员身上」的根因）。
	*/
	function stateOf(sessionId, runId) {
		if (runId === void 0) return loadState(sessionId);
		const state = deps.store.load(runId);
		return state !== null && state.plan.sessionId === sessionId ? state : null;
	}
	/** 指定 run 找不到时的统一文案（工具侧与桥侧同一句，不各写一份）。 */
	function runNotFoundText(runId) {
		return `找不到运行 ${runId}（会话里没有这个 run）`;
	}
	/**
	* r72 三振晋升账本：读失败按空账本继续（parsePromoteLedger(null) 同样回落空账本），
	* 写失败向上抛给 recordRunMemory 外层 catch（fail-open，memorySunkAt 不写，下次 saveState 重试）。
	*/
	function readPromoteLedgerText(roots) {
		const path = `${roots.projectDir}/${PROMOTE_LEDGER_FILE}`;
		try {
			return existsSync(path) ? readFileSync(path, "utf8") : null;
		} catch {
			return null;
		}
	}
	function writePromoteLedgerText(roots, text) {
		mkdirSync(roots.projectDir, { recursive: true });
		const path = `${roots.projectDir}/${PROMOTE_LEDGER_FILE}`;
		const tmp = `${path}.tmp`;
		writeFileSync(tmp, text, "utf8");
		renameSync(tmp, path);
	}
	/**
	* 自动记忆沉淀（r23）：run 到终态时把失败证据提炼成**条目**写进 pitfalls/commands。
	*
	* 与 r19 的文件级流水（`run-<id>.md`）相比：
	*  - 不再生成 run 流水文件：失败教训直接成为可注入的 P1 条目，通过的门禁命令成为 P2 条目；
	*  - `state.memorySunkAt` 是幂等键：`saveState` 会被反复调用，没有它同一条教训会被反复
	*    upsert、`修正 N` 一路涨。只有**终态且成功（含 0 条草稿）**才写它；
	*  - 逐条 apply，坏条目跳过；每个文件只在最后写一次（多次 upsert 不产生中间文件）；
	*  - fail-open：记忆失败不得影响 run 落盘与派发；异常不写幂等键，下一次保存重试。
	*/
	function recordRunMemory(state) {
		if (Number.isFinite(state.memorySunkAt)) return;
		const status = state.plan.status;
		if (status !== "terminated" && status !== "cancelled") return;
		try {
			const location = memoryLocationFor({
				sessionId: state.plan.sessionId,
				runProject: state.project,
				origin: `run ${state.plan.runId}`
			});
			if (location === null) return;
			const drafts = autoEntryDraftsOf({
				runId: state.plan.runId,
				goal: state.plan.goal,
				status: state.plan.status,
				createdAt: state.plan.createdAt,
				plannedAt: state.plannedAt,
				finishedAt: state.finishedAt,
				project: state.project,
				sessionId: state.plan.sessionId,
				tasks: state.plan.tasks.map((task) => ({
					id: task.id,
					title: task.title,
					status: task.status,
					attempts: task.attempts,
					evidence: task.evidence === void 0 ? void 0 : {
						command: task.evidence.command,
						exitCode: task.evidence.exitCode,
						tail: task.evidence.tail
					}
				}))
			});
			const entriesByTrack = {
				project: readTrackEntries("project", location.roots),
				public: readTrackEntries("public", location.roots)
			};
			const changed = {
				project: /* @__PURE__ */ new Set(),
				public: /* @__PURE__ */ new Set()
			};
			for (const draft of drafts) {
				const outcome = applyMemoryMutation(entriesByTrack[draft.track], draft, { maxPerFile: 40 });
				if (!outcome.ok) continue;
				entriesByTrack[draft.track] = outcome.entries;
				for (const file of outcome.changedFiles) changed[draft.track].add(file);
			}
			const finishedAt = Number.isFinite(state.finishedAt) ? state.finishedAt : Date.now();
			const promoted = transitionPromote({
				entries: entriesByTrack.project,
				ledgerText: readPromoteLedgerText(location.roots),
				run: {
					runId: state.plan.runId,
					status: state.plan.status,
					finishedAt,
					tasks: state.plan.tasks.map((task) => ({
						id: task.id,
						status: task.status,
						evidence: task.evidence === void 0 ? void 0 : {
							command: task.evidence.command,
							exitCode: task.evidence.exitCode,
							tail: task.evidence.tail
						}
					}))
				},
				now: finishedAt,
				maxPerFile: 40
			});
			entriesByTrack.project = promoted.entries;
			if (promoted.entriesChanged) changed.project.add("pitfalls.md");
			const reclaimed = reclaimDue(entriesByTrack.project, {
				at: finishedAt,
				idleDays: 30
			});
			entriesByTrack.project = reclaimed.entries;
			if (reclaimed.changed) changed.project.add("pitfalls.md");
			for (const track of ["project", "public"]) for (const file of changed[track]) {
				const written = writeMemoryFile(track, file, entriesByTrack[track], location.roots);
				if (!written.ok) throw new Error(written.error);
			}
			if (promoted.ledgerChanged) writePromoteLedgerText(location.roots, serializePromoteLedger(promoted.ledger));
			state.memorySunkAt = Date.now();
		} catch {}
	}
	function saveState(state, cause = "plan-saved") {
		recordRunMemory(state);
		saveWithCas(deps.store, state);
		const notify = deps.onRunChanged;
		if (typeof notify === "function") try {
			notify(state.plan.sessionId, state.plan.runId, cause);
		} catch {}
		return state;
	}
	function withTask(state, taskId, patch) {
		return {
			...state,
			plan: {
				...state.plan,
				tasks: state.plan.tasks.map((task) => task.id === taskId ? patch(task) : task)
			}
		};
	}
	function recordOf(input) {
		messageSeq += 1;
		return {
			at: input.at,
			from: input.from,
			to: input.to,
			toMemberId: input.toMemberId,
			taskId: input.taskId,
			body: input.body,
			messageId: `msg-${input.at}-${messageSeq}`
		};
	}
	/** 消息账本追加（上限 MESSAGES_LIMIT，与 store 的落盘约束同源）。 */
	function withMessage(state, message) {
		const messages = [...state.messages, message];
		return {
			...state,
			messages: messages.slice(Math.max(0, messages.length - 200))
		};
	}
	/** 一次修订的展示时刻文本（与 plan.ts 的 goal 段落同一时区口径）。 */
	function revisionStampOf(at) {
		const date = new Date(at);
		const pad = (value) => String(value).padStart(2, "0");
		return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
	}
	/** 修订直达消息正文（模板固定在这里，t2/t3 的断言直接对这段文案）。 */
	function revisionMessageOf(input) {
		const { task } = input;
		const lines = [`【需求修订】run ${input.runId} 于 ${revisionStampOf(input.at)} 并入新需求。`, `变更要点：${input.changeSummary}`];
		if (input.cancelled) lines.push(`你所在任务 ${task.id}《${task.title}》已被新需求作废（原因：${task.cancelReason ?? "需求修订"}）。`, "请立即停止当前实现，不要再按旧理解提交回执；如需继续，等队长派发新的任务卡。");
		else if (input.changed) lines.push(`你的任务 ${task.id} 已修订：目标=《${task.title}》，验收命令=${task.acceptance}。`, "请按修订后的目标与验收继续，完成照常走 auto_team_receipt。");
		else lines.push(`你的任务 ${task.id}《${task.title}》的目标与验收未变；但整体需求已修订，注意依赖任务可能调整。`, "完成照常走 auto_team_receipt。");
		return lines.join("\n");
	}
	/**
	* r21：并入需求修订的宿主侧编排。
	*
	* 顺序是刻意的：
	*  1. `revisePlan` 纯校验（失败零写入）；
	*  2. 先把「停止中」与作废任务的下游阻塞落盘 —— 中断是异步的，界面在等待期间必须看到真相；
	*  3. 依次中断作废任务上的 running 成员，失败**保持 stopping=true**（显示停止中）；
	*  4. 给仍在跑的成员发直达消息（修订点 + 自己的任务是否变化），逐条记消息账本；
	*  5. 最后一次性落盘（退役已停止的 binding、消息账本、队长告知）。
	*/
	async function reviseRun(sessionId, runId, input) {
		return deps.store.withRunLock(runId, () => reviseRunUnlocked(sessionId, runId, input));
	}
	async function reviseRunUnlocked(sessionId, runId, input) {
		const state = deps.store.load(runId);
		if (state === null) return {
			ok: false,
			code: "NOT_FOUND",
			reason: `找不到 run ${runId}`
		};
		if (state.plan.sessionId !== sessionId) return {
			ok: false,
			code: "NOT_FOUND",
			reason: `run ${runId} 不属于当前会话，拒绝并入`
		};
		const at = now();
		const revised = revisePlan(state.plan, input, at);
		if (!revised.ok) return {
			ok: false,
			code: "BAD_REQUEST",
			reason: revised.reason
		};
		const beforeStatus = new Map(state.plan.tasks.map((task) => [task.id, task.status]));
		const changedIds = new Set(revised.updated.map((task) => task.id));
		const cancelledIds = new Set(revised.cancelled.map((task) => task.id));
		const toStop = state.bindings.filter((binding) => binding.retired !== true).filter((binding) => {
			const before = beforeStatus.get(binding.taskId);
			return cancelledIds.has(binding.taskId) && (before === "running" || before === "gate");
		});
		const stopIds = new Set(toStop.map((binding) => binding.taskId));
		let next = {
			...state,
			plan: revised.plan,
			bindings: state.bindings.map((binding) => binding.retired !== true && stopIds.has(binding.taskId) ? {
				...binding,
				stopping: true
			} : binding)
		};
		for (const task of revised.cancelled) {
			const children = next.plan.tasks.filter((item) => item.dependsOn.includes(task.id));
			for (const child of children) {
				if (isTerminalTaskStatus(child.status)) continue;
				if (child.status === "running" || child.status === "gate") continue;
				next = withTask(next, child.id, (item) => ({
					...item,
					status: "blocked",
					waitingOn: [task.id],
					waitReason: `上游 ${task.id} 已在需求修订中作废`
				}));
			}
		}
		saveState(next, "plan-saved");
		const stopped = [];
		const stopFailed = [];
		const retired = /* @__PURE__ */ new Set();
		for (const binding of toStop) {
			const interrupt = deps.interruptMember;
			if (typeof interrupt !== "function") {
				stopFailed.push({
					name: binding.name,
					error: "宿主未装配成员中断端口"
				});
				continue;
			}
			const result = await interrupt(binding.name, state.plan.sessionId);
			if (result.ok) {
				stopped.push(binding.name);
				retired.add(binding.memberId);
			} else stopFailed.push({
				name: binding.name,
				error: result.error ?? "未知原因"
			});
		}
		const changeSummary = (input.changeSummary ?? "").trim() || (input.goal ?? "").split(/\r?\n/).map((line) => line.trim()).find((line) => line !== "") || (revised.revision.cancelledTaskIds.length > 0 ? "部分任务作废" : "任务目标/验收已更新");
		const notified = [];
		/** 消息已成功送达的任务：成员会被拉起继续干，旧「待回执」事实必须立刻失效。 */
		const notifiedTaskIds = /* @__PURE__ */ new Set();
		const notifyFailed = [];
		const messages = [];
		const taskById = new Map(revised.plan.tasks.map((task) => [task.id, task]));
		const sendTo = async (binding, task) => {
			const text = revisionMessageOf({
				runId,
				at,
				changeSummary,
				task,
				changed: changedIds.has(task.id),
				cancelled: cancelledIds.has(task.id)
			});
			const sent = await deps.sendMessage(binding.memberId, text, state.plan.sessionId);
			if (sent.ok) {
				notified.push(binding.name);
				notifiedTaskIds.add(task.id);
				messages.push(recordOf({
					from: "captain",
					to: binding.name,
					toMemberId: binding.memberId,
					taskId: task.id,
					body: text,
					at
				}));
				return;
			}
			notifyFailed.push({
				name: binding.name,
				error: sent.error ?? sent.code ?? "直达消息发送失败"
			});
		};
		for (const binding of next.bindings) {
			if (binding.retired === true || retired.has(binding.memberId)) continue;
			const task = taskById.get(binding.taskId);
			if (task === void 0) continue;
			const before = beforeStatus.get(task.id) ?? "pending";
			const stillRunning = before === "running" || before === "gate";
			if (cancelledIds.has(task.id)) {
				if (binding.stopping !== true) continue;
				await sendTo(binding, task);
				continue;
			}
			if (stillRunning) await sendTo(binding, task);
		}
		let finalState = {
			...next,
			plan: {
				...next.plan,
				tasks: next.plan.tasks.map((task) => notifiedTaskIds.has(task.id) ? withoutSilentFinish(task) : task)
			},
			bindings: next.bindings.map((binding) => {
				if (!retired.has(binding.memberId)) return binding;
				const { stopping: _stopping, ...rest } = binding;
				return {
					...rest,
					retired: true,
					stoppedAt: rest.stoppedAt ?? at
				};
			})
		};
		const notices = [`已并入需求修订（run ${runId}）：更新 ${revised.updated.length}、追加 ${revised.added.length}、作废 ${revised.cancelled.length}`];
		if (stopped.length > 0) notices.push(`已停止成员 ${stopped.join("、")}`);
		if (stopFailed.length > 0) notices.push(`成员停止失败：${stopFailed.map((item) => `${item.name}（${item.error}）`).join("、")}（面板标记为停止中，待 watcher 对账）`);
		if (notified.length > 0) notices.push(`已直达通知 ${notified.join("、")}`);
		if (notifyFailed.length > 0) notices.push(`修订通知失败：${notifyFailed.map((item) => `${item.name}（${item.error}）`).join("、")}`);
		const unreachable = settleUnreachable(finalState.plan.tasks, at);
		if (unreachable.changed > 0) finalState = {
			...finalState,
			plan: {
				...finalState.plan,
				tasks: unreachable.tasks
			}
		};
		const settled = /* @__PURE__ */ new Set([
			"done",
			"failed",
			"cancelled",
			"skipped"
		]);
		if (finalState.plan.tasks.length > 0 && finalState.plan.tasks.every((task) => settled.has(task.status)) && finalState.plan.status !== "terminated" && finalState.plan.status !== "cancelled") {
			finalState = {
				...finalState,
				finishedAt: finalState.finishedAt ?? at,
				termination: finalState.termination ?? {
					reason: "需求修订后本次运行已无待执行任务",
					kind: "superseded"
				},
				plan: {
					...finalState.plan,
					status: "terminated"
				}
			};
			notices.push("本次运行已无待执行任务，run 已终止（原因：需求修订）");
		}
		for (const message of messages) finalState = withMessage(finalState, message);
		finalState = withMessage(finalState, recordOf({
			from: "captain",
			to: "user",
			at,
			body: notices.join("；")
		}));
		saveState(finalState, "plan-saved");
		return {
			ok: true,
			plan: finalState.plan,
			mode: revised.mode,
			updated: revised.updated,
			added: revised.added,
			cancelled: revised.cancelled,
			skipped: revised.skipped,
			revision: revised.revision,
			stopped,
			stopFailed,
			notified,
			notifyFailed
		};
	}
	/**
	* r91：按 run 串行的门禁队列。`queueKey` 用 runId（没有 run 时退回会话级键）。
	* 上限仍是每个队列 8：一个悬挂门禁不再占用其它 run 的队列位。
	*/
	function enqueueGate(queueKey, run) {
		let queue = gateQueues.get(queueKey);
		if (queue === void 0) {
			queue = {
				tail: Promise.resolve(),
				depth: 0
			};
			gateQueues.set(queueKey, queue);
		}
		if (queue.depth >= GATE_QUEUE_LIMIT) return Promise.reject(/* @__PURE__ */ new Error(`门禁队列已满（上限 ${GATE_QUEUE_LIMIT}），请稍后再试`));
		queue.depth += 1;
		const slot = queue;
		const next = slot.tail.then(run, run);
		slot.tail = next.then(() => void 0, () => void 0);
		return next.finally(() => {
			slot.depth -= 1;
			if (slot.depth === 0 && gateQueues.get(queueKey) === slot) gateQueues.delete(queueKey);
		});
	}
	/**
	* peer 交接的**唯一实发点**（AC-4(a)）。`applyReceipt` 是纯函数、只落账；`deps.sendMessage`
	* 只在这个作用域可用，所以「把 body 真送进成员会话」全仓只有这一处。
	*
	* 只发「本次新增 + `from==='peer'` + `toMemberId` 有值」的条目：
	*   - `toMemberId` 有值 ⇒ 下游成员已经存在，可以实发；
	*   - 缺省 ⇒ B 尚未创建（常规路径），body 留在账本里，等 B 创建时由 `buildMemberPrompt`
	*     经 `handoffBodiesFor` 注入首条提示词（AC-4(b)），此处**不得**硬塞一条消息。
	* 失败只回 notice：绝不补一条 `from:'captain'` 的账本消息（AC-3 反面目标 3）——那会把
	* 「信息其实还是过了一遍队长」写成账本事实。
	*/
	async function deliverPeerHandoffs(before, after) {
		const known = new Set(before.messages.map((message) => message.messageId));
		const notices = [];
		for (const message of after.messages) {
			const id = message.messageId;
			if (id === void 0 || !id.startsWith(HANDOFF_MESSAGE_PREFIX) || known.has(id)) continue;
			if (message.from !== "peer" || message.toMemberId === void 0) continue;
			const target = message.to;
			try {
				const sent = await deps.sendMessage(message.toMemberId, message.body, after.plan.sessionId);
				notices.push(sent.ok ? `上游交接已直投给 ${target}${message.taskId === void 0 ? "" : `（${message.taskId}）`}` : `上游交接直投 ${target} 失败：${sent.error ?? "未知原因"}（记录已在账本里，成员创建时仍会注入）`);
			} catch (error) {
				notices.push(`上游交接直投 ${target} 失败：${error instanceof Error ? error.message : String(error)}（记录已在账本里）`);
			}
		}
		return notices;
	}
	function activityOf(state) {
		if (!state) return [];
		const events = [];
		events.push({
			at: state.plannedAt,
			kind: "plan",
			text: `计划就绪：${state.plan.tasks.length} 个任务（尚未创建成员）`,
			source: "user"
		});
		const spawnedMembers = /* @__PURE__ */ new Set();
		for (const binding of state.bindings) {
			const reused = spawnedMembers.has(binding.memberId);
			spawnedMembers.add(binding.memberId);
			events.push({
				at: binding.spawnedAt,
				memberId: binding.memberId,
				taskId: binding.taskId,
				kind: "spawn",
				text: reused ? `复用成员 ${binding.name} 承接 ${binding.taskId}` : `创建成员 ${binding.name}`,
				source: "user"
			});
		}
		for (const message of state.messages) events.push({
			at: message.at,
			memberId: message.toMemberId,
			taskId: message.taskId,
			kind: "message",
			text: `${message.from} → ${message.to}：${firstLine(message.body)}`,
			source: "user"
		});
		for (const audit of state.routeAudits) {
			if (audit.verdict !== "drift") continue;
			events.push({
				at: audit.at,
				taskId: audit.taskId,
				kind: "route_drift",
				text: `模型路由漂移：${audit.taskId} 声明 ${routeText(audit.declared)} 实际 ${routeText(audit.actual)}`
			});
		}
		for (const task of state.plan.tasks) {
			if (task.evidence) events.push({
				at: task.evidence.at,
				memberId: task.memberId,
				taskId: task.id,
				kind: "gate",
				text: `${task.id} 门禁退出码 ${task.evidence.exitCode}`
			});
			if (task.status === "rework") events.push({
				at: task.evidence?.at ?? state.plannedAt,
				memberId: task.memberId,
				taskId: task.id,
				kind: "rework",
				text: `${task.id} 返工（第 ${attemptsOf(task)} 次）`
			});
		}
		for (const alert of state.stallAlerts ?? []) events.push(alert);
		for (const record of state.triggers ?? []) {
			if (!record.accepted) continue;
			events.push({
				at: record.at,
				memberId: record.memberId,
				taskId: record.taskId,
				kind: "status",
				text: record.text,
				source: "trigger"
			});
		}
		for (const note of deps.dispatchNotices?.recent(state.plan.runId) ?? []) events.push(note);
		return events.sort((a, b) => b.at - a.at).slice(0, ACTIVITY_LIMIT);
	}
	function membersOf(state, roles, stallMs) {
		if (!state) return [];
		const roleById = new Map(roles.map((role) => [role.id, role]));
		const taskById = new Map(state.plan.tasks.map((task) => [task.id, task]));
		const views = [];
		/**
		* t5：复用成员后，同一个 memberId 会挂多条 binding（旧任务已收口 + 新任务在跑）。
		* 面板一行 = 一个成员，必须回答「它现在在干什么」：
		* 停止中的事实位 > 已确认停止 > 有在飞任务 > 最近一条（bindings 是追加序）。
		*/
		const priorityOf = (binding) => {
			if (binding.stopping === true) return 3;
			if (binding.stoppedAt !== void 0) return 2;
			const task = taskById.get(binding.taskId);
			if (task && (task.status === "running" || task.status === "gate" || task.status === "interrupted")) return 1;
			return 0;
		};
		const chosen = /* @__PURE__ */ new Map();
		const order = [];
		for (const binding of state.bindings) {
			if (binding.retired === true && binding.stoppedAt === void 0) continue;
			const current = chosen.get(binding.memberId);
			if (current === void 0) {
				chosen.set(binding.memberId, binding);
				order.push(binding.memberId);
				continue;
			}
			if (priorityOf(binding) >= priorityOf(current)) chosen.set(binding.memberId, binding);
		}
		const taskIdsOf = /* @__PURE__ */ new Map();
		for (const binding of state.bindings) {
			const list = taskIdsOf.get(binding.memberId);
			if (list === void 0) taskIdsOf.set(binding.memberId, [binding.taskId]);
			else if (!list.includes(binding.taskId)) list.push(binding.taskId);
		}
		for (const memberId of order) {
			const binding = chosen.get(memberId);
			if (binding === void 0) continue;
			const stopped = binding.stoppedAt !== void 0;
			const task = taskById.get(binding.taskId);
			const status = binding.stopping === true && task?.status !== "done" ? "stopping" : stopped ? "stopped" : toMemberStatus(task?.status ?? "pending");
			views.push({
				memberId: binding.memberId,
				name: binding.name,
				roleId: binding.roleId,
				taskId: binding.taskId,
				taskIds: taskIdsOf.get(memberId) ?? [binding.taskId],
				status,
				...binding.stopping === true ? { stopping: true } : {},
				...binding.stoppedAt !== void 0 ? { stoppedAt: binding.stoppedAt } : {},
				spawnedAt: binding.spawnedAt,
				...stallFieldsOf(state, binding.memberId, status, stallMs),
				lastEventAt: lastEventAtOf(state, binding.memberId, binding.spawnedAt),
				modelRoute: describeRoute(roleById.get(binding.roleId)),
				canResume: status !== "done"
			});
		}
		const seen = new Set(order);
		for (const task of state.plan.tasks) {
			if (task.memberId === void 0 || seen.has(task.memberId)) continue;
			seen.add(task.memberId);
			const status = toMemberStatus(task.status);
			views.push({
				memberId: task.memberId,
				name: roleById.get(task.roleId)?.name ?? task.roleId,
				roleId: task.roleId,
				taskId: task.id,
				taskIds: state.plan.tasks.filter((item) => item.memberId === task.memberId).map((item) => item.id),
				status,
				...stallFieldsOf(state, task.memberId, status, stallMs),
				lastEventAt: lastEventAtOf(state, task.memberId, state.plannedAt),
				modelRoute: describeRoute(roleById.get(task.roleId)),
				canResume: status !== "done"
			});
		}
		return views;
	}
	/**
	* 停滞三字段（AC-14 的数据源，客户端因此零阈值零格式化）。
	*
	* **只有 `running` 才可能 `stalled`**：done/failed/interrupted 的成员本来就不会再产出，
	* 把它们标成「停滞」等于让面板永远挂一片黄色（PRD 反面目标 4）。判定只调 `stall.stallOf`
	* （与 watcher.tick 同一份实现，阈值只作参数传入），秒数文案只调 `stall.secondsText`。
	*/
	function stallFieldsOf(state, memberId, status, stallMs) {
		if (status !== "running") return {
			stalled: false,
			stalledForMs: 0,
			stalledSecondsText: "",
			stallReason: "none",
			stallNote: ""
		};
		const judge = stallOf(state.progress?.[memberId]?.at, now(), stallMs);
		return {
			stalled: judge.stalled,
			stalledForMs: judge.stalledForMs,
			stalledSecondsText: judge.stalled ? secondsText(judge.stalledForMs) : "",
			stallReason: judge.reason,
			stallNote: stallNoteOf(judge.reason)
		};
	}
	function lastEventAtOf(state, memberId, fallback) {
		let at = fallback;
		const progressAt = state.progress?.[memberId]?.at;
		if (typeof progressAt === "number" && Number.isFinite(progressAt)) at = Math.max(at, progressAt);
		for (const message of state.messages) if (message.toMemberId === memberId || message.from === memberId) at = Math.max(at, message.at);
		for (const task of state.plan.tasks) {
			if (task.memberId !== memberId || !task.evidence) continue;
			at = Math.max(at, task.evidence.at);
		}
		return at;
	}
	/**
	* 记忆根（r13 AC-23）：默认当前工作区；带 `workspace` 时换 projectDir，public 永远全局。
	*
	* 白名单是硬闸：`workspace` 来自 HTTP 查询参数，没有 `isKnownWorkspace` 时只允许当前
	* 工作区 —— 否则一次 `workspace=/etc` 就能把任意目录下 `.auto-team/memory/*.md` 读出来。
	*/
	function rootsFor(workspace) {
		if (workspace === void 0 || workspace.trim() === "") return deps.memoryRoots;
		const requested = normalizeWorkspace(workspace);
		const known = deps.isKnownWorkspace;
		if (typeof known !== "function" || !known(requested)) return null;
		return {
			publicDir: deps.memoryRoots.publicDir,
			projectDir: projectMemoryDir(requested)
		};
	}
	/**
	* r22：项目记忆落点的**唯一**解析入口（列表/注入/expand/read/write/delete 全部走这里）。
	*
	* 优先级：
	*  1. 显式 `workspace`（HTTP 参数）→ 仍走 `isKnownWorkspace` 白名单，未知返回 `null`（未授权）；
	*  2. `runProject`（run 落盘时的真实项目）→ 绝对路径且**不等于装配目录**时优先；
	*  3. `workspaceOf(sessionId)`（会话 cwd + workspace 注册表反查，装配层每次现查）；
	*  4. 都没有 → `memoryLocationOf` 明确退化到装配目录并给出可读原因（不静默）。
	*/
	function memoryLocationFor(input) {
		if (input.workspace !== void 0 && input.workspace.trim() !== "") {
			const roots = rootsFor(input.workspace);
			if (roots === null) return null;
			const workspace = normalizeWorkspace(input.workspace);
			return {
				roots,
				projectDir: roots.projectDir,
				workspace,
				degraded: false
			};
		}
		return resolvedMemoryLocation(input.sessionId, input.runProject, input.origin);
	}
	/** 无显式 workspace 时的解析（不会返回 null）：run.project → 会话 cwd → 明确退化。 */
	function resolvedMemoryLocation(sessionId, runProject, origin) {
		const runWorkspace = usableWorkspaceOf(runProject);
		const runIsAssembly = runWorkspace !== void 0 && projectMemoryDir(runWorkspace) === deps.memoryRoots.projectDir;
		const fromSession = (runWorkspace !== void 0 && !runIsAssembly ? runWorkspace : void 0) ?? (sessionId === void 0 ? void 0 : deps.workspaceOf?.(sessionId));
		return memoryLocationOf({
			publicDir: deps.memoryRoots.publicDir,
			fallbackProjectDir: deps.memoryRoots.projectDir,
			workspace: fromSession,
			origin: origin ?? (sessionId === void 0 ? void 0 : `会话 ${sessionId}`)
		});
	}
	/**
	* 读一批轨道的主题文件 → 条目（含 tombstone）。注入、快照、写入口共用这一份解析，
	* 保证「面板看到的条目」与「注入拿到的条目」来自同一次读。
	*/
	function readTrackEntries(track, roots, at = now()) {
		const out = [];
		for (const view of listMemoryViews(track, roots, { now: at })) {
			const parsed = parseEntryFile(readMemory(track, view.name, roots), {
				track,
				file: view.name,
				now: at,
				fallbackAt: view.updatedAt,
				acceptLegacy: true
			});
			out.push(...parsed.entries);
		}
		return out;
	}
	/**
	* 快照用的记忆投影：canonical/misc 文件视图 + 两轨配额 + 旧流水文件数 + 可注入条目。
	*
	* 旧 `run-*.md` / `lessons-*.md` **不参与**注入与配额，只计入 `legacyFileCount`；
	* 它们的内容由「整理」命令一次性提炼进 `pitfalls.md`。
	*/
	function memoryOverview(roots, at = now()) {
		const projectFiles = listMemoryViews("project", roots, { now: at });
		const publicFiles = listMemoryViews("public", roots, { now: at });
		const files = [...projectFiles, ...publicFiles];
		const entries = [];
		for (const view of files) {
			const parsed = parseEntryFile(readMemory(view.track, view.name, roots), {
				track: view.track,
				file: view.name,
				now: at,
				fallbackAt: view.updatedAt,
				acceptLegacy: true
			});
			entries.push(...parsed.entries);
		}
		const legacyFileCount = [...listMemory("project", roots), ...listMemory("public", roots)].filter((file) => isLegacyMemoryFile(file.name)).length;
		return {
			files,
			entries,
			quotas: {
				project: quotaOf("project", projectFiles),
				public: quotaOf("public", publicFiles)
			},
			legacyFileCount
		};
	}
	/**
	* 条目级写入：在**内存里**逐条 apply，全部成功后才按文件各写一次。
	*
	* 原子性：任一条失败（BAD_TEXT / BAD_TOPIC / 配额满 / supersede 冲突）直接返回错误，
	* 此时盘上零改动；成功后 `changedFiles` 里的每个文件只渲染一次。
	*/
	function mutateMemoryEntries(track, roots, drafts) {
		let entries = readTrackEntries(track, roots);
		const changed = /* @__PURE__ */ new Set();
		const touched = [];
		const evicted = [];
		let added = 0;
		let updated = 0;
		let revived = 0;
		let superseded = 0;
		for (const draft of drafts) {
			const outcome = applyMemoryMutation(entries, draft, { maxPerFile: 40 });
			if (!outcome.ok) return {
				ok: false,
				code: outcome.code,
				message: outcome.message
			};
			entries = outcome.entries;
			touched.push(...outcome.touched);
			evicted.push(...outcome.evicted);
			added += outcome.added;
			updated += outcome.updated;
			revived += outcome.revived;
			superseded += outcome.superseded.length;
			for (const file of outcome.changedFiles) changed.add(file);
		}
		const changedFiles = [...changed].sort((a, b) => a.localeCompare(b));
		for (const file of changedFiles) {
			const written = writeMemoryFile(track, file, entries, roots);
			if (!written.ok) return {
				ok: false,
				code: "BAD_REQUEST",
				message: written.error
			};
		}
		const topics = [];
		for (const entry of touched) if (entry.topic !== null && !topics.includes(entry.topic)) topics.push(entry.topic);
		return {
			ok: true,
			entries: touched.map(entryViewOf),
			added,
			updated,
			revived,
			superseded,
			topics,
			evicted: evicted.map(entryViewOf),
			notices: [],
			changedFiles
		};
	}
	/**
	* r26：run 阶段判定的唯一派生点（历史行 `RunSummary` 与当前 run 快照共用）。
	*
	* - `running` = running + gate 任务数（与并发视图同一口径，见 `concurrencyOf`）；
	* - `failed` / `interrupted` = 对应终态任务数（每个 interrupted 任务对应一个可续聊成员）；
	* - `cancelled` = 已取消任务数（含被级联终结的），与 `progressOf` 的进度口径同义：
	*   取消/跳过不计入要完成的总数，所以这部分数量单独投影，供面板解释「为什么 5 条只算 3 条」；
	* - `members` = 非 retired 的绑定数（成员已退出但绑定保留，不算在跑）。
	*
	* 返回 `undefined` 只表示「还没有 run」，不表示这些数字不可得；有 state 时基础四项
	* 都是从真实任务/绑定数出来的（0 是合法事实）。不落盘，每次读取现算。
	*
	* `cancelled` 的「缺即无」：只在 >0 时写，不与 running/failed/interrupted/members 一样补 0。
	* 理由：前四项是阶段判定的必需输入（缺席会被读成「不可得」），`cancelled` 只用于解释进度
	* 分母，没有取消任务时缺省就等价于 0；历史行 `RunSummary` 共用同一派生点，两边不会分叉。
	*/
	function runStageCountsOf(state) {
		if (state === null) return void 0;
		let running = 0;
		let failed = 0;
		let interrupted = 0;
		let cancelled = 0;
		for (const task of state.plan.tasks) if (task.status === "running" || task.status === "gate") running += 1;
		else if (task.status === "failed") failed += 1;
		else if (task.status === "interrupted") interrupted += 1;
		else if (task.status === "cancelled") cancelled += 1;
		const members = state.bindings.filter((binding) => binding.retired !== true).length;
		return {
			running,
			failed,
			interrupted,
			members,
			...cancelled > 0 ? { cancelled } : {}
		};
	}
	function concurrencyOf(state) {
		const host = deps.hostConcurrency?.() ?? {
			limit: 8,
			source: "default"
		};
		const running = runStageCountsOf(state)?.running ?? 0;
		const limit = state ? Math.min(state.plan.maxConcurrent, host.limit, 8) : Math.min(host.limit, 8);
		const requested = Math.max(host.requested ?? host.limit, 1);
		return {
			limit,
			running,
			source: host.source,
			requested,
			clamped: limit < requested
		};
	}
	/**
	* 应用一批技能变更（r10 AC-17/AC-20），逐条执行、遇错即停并返回可读原因。
	*
	* 语义要点：
	*  - `save` 的 `source:'system'` 且正文为空 → 现场按 `systemName` 去系统技能库读正文：
	*    系统技能正文不进快照（可能上千字 × N 条），只在用户真的选中并保存时读一次。
	*  - `delete` 成功必须**同时摘除所有角色的引用**，并把「从 N 个角色摘除」报出来 ——
	*    否则用户只看到技能没了，却不知道角色卡上还挂着已删除的 id（成员提示词会出现「缺失技能」）。
	*/
	function applySkillMutations(mutations) {
		const repo = deps.skills;
		if (repo === void 0) return {
			ok: false,
			error: "技能仓储未装配：本次运行无法修改技能"
		};
		const notices = [];
		for (const mutation of mutations) {
			if (mutation.op === "save") {
				const resolved = withSystemBody(mutation.skill);
				if (!resolved.ok) return {
					ok: false,
					error: resolved.error
				};
				const saved = repo.save(resolved.draft);
				if (saved.error !== void 0) return {
					ok: false,
					error: saved.error
				};
				notices.push(`已保存技能『${saved.data.title}』（${saved.data.id}）`);
				continue;
			}
			if (mutation.op === "delete") {
				const removed = repo.remove(mutation.id);
				if (removed.error !== void 0) return {
					ok: false,
					error: removed.error
				};
				const detached = detachSkill(mutation.id);
				notices.push(detached === 0 ? `已删除『${removed.data.title}』，它未被任何角色引用` : `已删除『${removed.data.title}』，并从 ${detached} 个角色摘除引用`);
				continue;
			}
			const restored = repo.restoreBuiltin(mutation.id);
			if (restored.error !== void 0) return {
				ok: false,
				error: restored.error
			};
			notices.push(`已把『${restored.data.title}』恢复为出厂正文`);
		}
		return {
			ok: true,
			notices
		};
	}
	/** 系统技能：正文为空时按 `systemName` 现场读盘（找不到即整条变更失败，不写半截技能）。 */
	function withSystemBody(draft) {
		if (draft.source !== "system") return {
			ok: true,
			draft
		};
		if (typeof draft.body === "string" && draft.body.trim() !== "") return {
			ok: true,
			draft
		};
		const source = deps.systemSkills;
		const name = typeof draft.systemName === "string" ? draft.systemName.trim() : "";
		if (source === void 0) return {
			ok: false,
			error: "系统技能库未装配：无法导入系统技能"
		};
		if (name === "") return {
			ok: false,
			error: "系统技能缺少名称：无法定位正文"
		};
		let entry;
		try {
			entry = source.scan().skills.find((skill) => skill.name === name);
		} catch (error) {
			return {
				ok: false,
				error: `系统技能库扫描失败：${error instanceof Error ? error.message : String(error)}`
			};
		}
		if (entry === void 0) return {
			ok: false,
			error: `系统技能已不存在：「${name}」`
		};
		return {
			ok: true,
			draft: {
				...draft,
				title: draft.title.trim() === "" ? entry.name : draft.title,
				description: draft.description.trim() === "" ? entry.description : draft.description,
				body: entry.body
			}
		};
	}
	/** 把某个技能 id 从所有角色的 `skillIds` 里摘掉，返回被改动的角色数（删除技能后的引用清理）。 */
	function detachSkill(skillId) {
		let detached = 0;
		for (const role of deps.roles.list()) {
			if (!Array.isArray(role.skillIds) || !role.skillIds.includes(skillId)) continue;
			if (deps.roles.save({
				...role,
				skillIds: role.skillIds.filter((item) => item !== skillId)
			}).ok) detached += 1;
		}
		return detached;
	}
	/**
	* run 级用时（快照 `runDuration`）：起点取 `plannedAt`（计划落盘时刻，永远是事实）。
	*
	* 终态但旧 run 没有 `finishedAt` → `unavailable`（不拿「现在」冒充结束时刻，否则一条
	* 昨天跑完的 run 会显示成「跑了两天」）。
	*/
	function runDurationOf(state, at) {
		if (!state) return durationCellOf({
			state: "unavailable",
			now: at
		});
		const endedAt = finishedAtOf(state);
		const ended = endedAt !== void 0;
		if (!ended && (state.plan.status === "cancelled" || state.plan.status === "terminated")) return durationCellOf({
			startAt: state.plannedAt,
			state: "unavailable",
			now: at
		});
		return durationCellOf({
			startAt: state.plannedAt,
			...ended ? { endAt: endedAt } : {},
			state: ended ? "done" : "running",
			now: at
		});
	}
	/**
	* 任务级用时（快照 `taskDurations`，key = taskId）；r24 起与 `library.taskDurationOf`
	* 共用 `taskDurationCellOf`：已结束但缺起止记录 → 不可得 + 原因，不再误报「未开始」。
	*/
	function taskDurationsOf(state, at) {
		const out = {};
		if (!state) return out;
		for (const task of state.plan.tasks) {
			const time = state.taskTimes?.[task.id];
			out[task.id] = taskDurationCellOf({
				status: task.status,
				...time?.startedAt === void 0 ? {} : { startedAt: time.startedAt },
				...time?.endedAt === void 0 ? {} : { endedAt: time.endedAt },
				terminal: isTerminalTaskStatus(task.status),
				now: at
			});
		}
		return out;
	}
	/** 任务级用量（快照 `taskUsage`，key = taskId）：优先任务归属，其次该任务的成员。 */
	function taskUsageMapOf(state) {
		const out = {};
		if (!state) return out;
		for (const task of state.plan.tasks) {
			const memberId = bindingFor(state, task.id)?.memberId ?? task.memberId;
			out[task.id] = taskUsageOf(state.usage, task.id, memberId);
		}
		return out;
	}
	let historyMemo = null;
	/**
	* r34：宿主成员名单的**一次读盘**缓存（异步读口 + 同步快照之间的适配层）。
	*
	* 为什么需要缓存：`snapshot()` 是同步契约（tools / prompt / 单测都同步取用），
	* 而成员名单读口 `deps.listMembers` 是异步的。于是把「读」收敛到这里：同一时刻最多一个
	* 在飞请求，结果按 `MEMBER_ROSTER_TTL_MS` 复用；`historyOf` 每次只触发**一次**，
	* 再用同一份 rows 给**整批** run 逐条算存活数（绝不 per-run 读盘）。
	* 代价是最多滞后一个轮询帧（面板 2 秒一刷），换来同步契约不被打破。
	*
	* 三态语义（客户端据此区分「确实没人」与「不知道」）：
	*   - `null` = 还没读到过 → 历史行**不填** `liveMembers`；
	*   - `{ unknown }` = 没有读口 / 读失败 → 同样不填（0 会被读成「确实没有存活成员」）；
	*   - `{ rows }` = 读到名单 → 按 `normalizeHostStatus === 'alive'` 计数（与 `closeRun` 同源）。
	*/
	let memberRoster = null;
	let memberRosterAt = 0;
	let memberRosterInFlight = false;
	const MEMBER_ROSTER_TTL_MS = 1500;
	function refreshMemberRoster() {
		if (memberRosterInFlight) return;
		const at = now();
		if (memberRoster !== null && at - memberRosterAt < MEMBER_ROSTER_TTL_MS) return;
		const read = deps.listMembers;
		if (read === void 0) {
			memberRoster = { unknown: "装配层未提供宿主成员名单读口" };
			memberRosterAt = at;
			return;
		}
		memberRosterInFlight = true;
		let pending;
		try {
			pending = read();
		} catch (error) {
			memberRoster = { unknown: error instanceof Error ? error.message : String(error) };
			memberRosterAt = now();
			memberRosterInFlight = false;
			return;
		}
		pending.then((rows) => {
			memberRoster = { rows };
			memberRosterAt = now();
			memberRosterInFlight = false;
		}, (error) => {
			memberRoster = { unknown: error instanceof Error ? error.message : String(error) };
			memberRosterAt = now();
			memberRosterInFlight = false;
		});
	}
	/**
	* 历史行可填的存活成员数；`undefined` = 不知道（无读口 / 读失败 / 该 run 读不出来）。
	*
	* 没有未退休 binding 时直接给 0 —— 这与 `liveMemberNamesOf` 的第 1 步同源：
	* 「一个绑定都没有」本身就是「确实没有存活成员」的事实，不需要读名单。
	*/
	function liveMemberCountOf(bindings) {
		if (bindings === null) return void 0;
		const live = bindings.filter((binding) => binding.retired !== true);
		if (live.length === 0) return 0;
		if (memberRoster === null || !("rows" in memberRoster)) return void 0;
		return aliveMemberNamesOf(live, memberRoster.rows).length;
	}
	function historyOf(sessionId) {
		const at = now();
		const epoch = deps.store.writeEpoch();
		let rows;
		if (historyMemo && historyMemo.sessionId === sessionId && historyMemo.epoch === epoch && at - historyMemo.at < 5e3) rows = historyMemo.rows;
		else {
			rows = deps.store.list().filter((run) => run.sessionId === sessionId).slice(0, 50).map((run) => {
				let counts;
				let bindings = null;
				let duration;
				try {
					const state = deps.store.load(run.runId);
					counts = runStageCountsOf(state);
					bindings = state === null ? null : state.bindings;
					if (state !== null && Number.isFinite(state.plannedAt)) {
						const cell = runDurationOf(state, at);
						if (cell.state !== "unavailable") duration = cell;
					}
				} catch {
					counts = void 0;
					bindings = null;
				}
				return {
					bindings,
					run: {
						...run,
						...counts === void 0 ? {} : counts,
						usage: usageCellOf(run.usageTotals, HISTORY_USAGE_REASON),
						...duration === void 0 ? {} : { duration }
					}
				};
			});
			historyMemo = {
				sessionId,
				at,
				epoch,
				rows
			};
		}
		if (rows.length === 0) return [];
		refreshMemberRoster();
		return rows.map((row) => {
			const liveMembers = liveMemberCountOf(row.bindings);
			return liveMembers === void 0 ? row.run : {
				...row.run,
				liveMembers
			};
		});
	}
	/**
	* r17：用宿主会话投影刷新落盘 usage（**覆盖**语义），返回可继续用于本帧快照的 state。
	*
	* 为什么在这里刷：真机 `session/event` 从未投递到插件（r13 的用量账一直空着），
	* 而 `sessionProjections.stateOf(memberSession,'tokenUsage')` 从会话日志回放、不依赖事件。
	* 快照是面板 2 秒轮询的唯一入口，也是工具拿状态的入口 —— 在入口刷一次就够。
	*
	* 只有**数值真的变了**才落盘：`applyProjectionUsage` 在内容不变时返回同一引用，
	* 2 秒一刷都写盘会把 run 文件变成磁盘风暴（mtime 也没有信息量了）。
	* 这里只写盘、不触发派发：用量变化不代表计划/任务变了，走 `saveState` 会让
	* autoDispatcher 每 2 秒收到一次 `plan-saved`，把退避统计污染成噪声。
	*/
	function refreshUsage(state) {
		const read = deps.readSessionUsage;
		if (state === null || typeof read !== "function") return state;
		const readCalls = deps.readSessionCalls;
		/** 读次数：未注入/抛错都当「这次读不到」（保留已落盘值），绝不让它打断快照。 */
		const readCallsOf = (memberId) => {
			if (typeof readCalls !== "function") return void 0;
			try {
				return readCalls(memberId);
			} catch {
				return;
			}
		};
		const entries = [];
		for (const binding of state.bindings ?? []) {
			if (binding.retired === true) continue;
			const memberId = binding.memberId;
			if (typeof memberId !== "string" || memberId === "") continue;
			let totals;
			try {
				totals = read(memberId);
			} catch {
				totals = void 0;
			}
			if (totals === void 0) continue;
			/**
			* r20：调用次数来自成员会话事件计数，与 token 是两次读、同一份会话。
			*  - 读到数字（含真实的 0）→ 合并进 totals，跟着 byMember/byTask/total 一起落盘；
			*  - 读不到（日志异常）→ **保留上一帧已落盘的 calls**，不能把历史数字覆盖成「不可得」。
			*/
			const calls = readCallsOf(memberId);
			const previousCalls = state.usage?.byMember?.[memberId]?.calls;
			const mergedCalls = calls ?? previousCalls;
			if (mergedCalls !== void 0) totals = {
				...totals,
				calls: mergedCalls
			};
			entries.push({
				memberId,
				taskId: binding.taskId,
				totals
			});
		}
		if (entries.length === 0) return state;
		const next = applyProjectionUsage(state.usage, entries, now());
		if (next === void 0 || next === state.usage) return state;
		const updated = {
			...state,
			usage: next
		};
		try {
			deps.store.save(updated, { historyNeutral: true });
		} catch (error) {
			deps.onUsagePersistError?.(`用量落盘失败（${error instanceof Error ? error.message : String(error)}）`);
		}
		return updated;
	}
	function snapshot(sessionId, runId, absent = false) {
		if (runId !== void 0 && !absent && stateOf(sessionId, runId) === null) throw new BridgeError("NOT_FOUND", runNotFoundText(runId));
		const state = refreshUsage(absent ? null : stateOf(sessionId, runId));
		const roles = deps.roles.list();
		const at = now();
		const memoryLocation = resolvedMemoryLocation(sessionId);
		const overview = memoryOverview(memoryLocation.roots, at);
		const settings = settingsOf();
		const stallMs = stallMsOf(settings);
		const selected = selectMemoryEntries(state?.plan.tasks.map((task) => task.title).join(" ") ?? "", overview.entries, settings.memoryBudget);
		const health = deps.triggerHealth?.();
		const membersSource = deps.memberListHealth?.(state?.plan.sessionId ?? sessionId);
		const captain = deps.captainModel?.();
		const systemSkillView = systemSkillScan();
		const paused = state?.plan.status === "paused";
		const pausedAt = state?.pause?.at;
		const pending = pendingViewOf(state?.pendingConfirmation, at);
		const runCounts = runStageCountsOf(state);
		const allocation = state?.plan.allocation;
		const allocationReason = state?.plan.allocationReason;
		return {
			enabled: flags[sessionId]?.enabled === true,
			runId: state?.plan.runId,
			planStatus: state?.plan.status,
			...allocation === "solo" || allocation === "team" ? { allocation } : {},
			...typeof allocationReason === "string" && allocationReason.trim() !== "" ? { allocationReason } : {},
			plannedAt: state?.plannedAt,
			...state?.plan.goal === void 0 ? {} : { goal: state.plan.goal },
			...state?.plan.revisions === void 0 ? {} : { revisions: state.plan.revisions },
			tasks: panelTasksOf(state),
			members: membersOf(state, roles, stallMs),
			...membersSource === void 0 ? {} : { membersSource },
			...runCounts === void 0 ? {} : { runCounts },
			messages: state?.messages ?? [],
			routeAudits: state?.routeAudits ?? [],
			concurrency: concurrencyOf(state),
			memory: {
				injectedChars: selected.chars,
				budget: settings.memoryBudget,
				truncated: selected.truncated,
				files: overview.files,
				quotas: overview.quotas,
				legacyFileCount: overview.legacyFileCount,
				inline: selected.entries,
				omitted: selected.omitted,
				projectDir: memoryLocation.projectDir,
				...memoryLocation.workspace === void 0 ? {} : { workspace: memoryLocation.workspace },
				...memoryLocation.degraded ? {
					degraded: true,
					degradeReason: memoryLocation.degradeReason ?? "项目记忆退化到装配目录"
				} : {}
			},
			roles,
			activity: activityOf(state),
			paused,
			...paused && pausedAt !== void 0 ? { pausedAt } : {},
			settings,
			skills: skillsOf(),
			modelCatalog: deps.modelCatalog?.() ?? {
				status: "empty",
				options: [],
				reason: "宿主未提供模型清单"
			},
			systemSkills: systemSkillView.skills,
			...systemSkillView.reason === void 0 ? {} : { systemSkillsReason: systemSkillView.reason },
			...captain === void 0 ? {} : { captainModel: captain },
			degraded: health?.degraded === true,
			...health?.degraded === true ? { degradeReason: health.reason ?? "事件源不可用，推进退回轮询兜底" } : {},
			triggers: state?.triggers ?? [],
			...state?.termination?.reason ? { terminationReason: state.termination.reason } : {},
			scopeLocks: deriveScopeLocks(state?.plan.tasks ?? [], state?.bindings ?? []),
			deviations: deps.deviations?.recent(50) ?? [],
			...state?.project === void 0 ? {} : { project: state.project },
			runUsage: runUsageOf(state?.usage),
			runDuration: runDurationOf(state, at),
			taskUsage: taskUsageMapOf(state),
			taskDurations: taskDurationsOf(state, at),
			...pending === void 0 ? {} : { pendingConfirmation: pending },
			runs: historyOf(sessionId)
		};
	}
	function reject(code, message, sessionId, notices, runId) {
		return {
			snapshot: snapshot(sessionId, runId),
			notices,
			rejected: {
				code,
				message
			}
		};
	}
	function accept(sessionId, notices, runId) {
		return {
			snapshot: snapshot(sessionId, runId),
			notices
		};
	}
	const acceptAt = accept;
	const rejectAt = reject;
	function bindingFor(state, taskId) {
		if (taskId === void 0) return void 0;
		return state.bindings.find((binding) => binding.taskId === taskId && binding.retired !== true);
	}
	/**
	* r24：一个 run 此刻是否还有**存活成员**（`closeRun` 的唯一判据）。
	*
	* 判定顺序刻意保守：
	*  1. 没有未退休的 binding → 没有成员，直接放行；
	*  2. 有 binding 但装配层没给名单读口 → 视为「可能还活着」，拒绝终止（宁可让用户多一步，
	*     也不把正在跑的工作判死）；
	*  3. 有读口但读失败 → 同上（未知 ≠ 没有）；
	*  4. 读到了就按宿主的 4 态归一：`alive` 才算存活（`normalizeHostStatus` 与 watcher 同源）。
	*/
	async function liveMemberNamesOf(state) {
		const bindings = state.bindings.filter((binding) => binding.retired !== true);
		if (bindings.length === 0) return { names: [] };
		const namesOf = () => bindings.map((binding) => binding.name || binding.memberId || binding.taskId);
		if (deps.listMembers === void 0) return {
			names: namesOf(),
			unknown: "装配层未提供宿主成员名单读口，无法确认成员是否已退出"
		};
		let rows;
		try {
			rows = await deps.listMembers();
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			return {
				names: namesOf(),
				unknown: `宿主成员名单读取失败（${reason}）`
			};
		}
		return { names: aliveMemberNamesOf(bindings, rows) };
	}
	/**
	* r34：一组 binding 里宿主仍判 `alive` 的成员名 —— `liveMemberNamesOf`（`closeRun` 的判据）
	* 与历史行 `liveMembers` 计数的**唯一**判定实现，两处不许各写一份。
	*
	* 只认 `normalizeHostStatus === 'alive'`（与 watcher 同源的四态归一），
	* `unknown` / `dead` 一律不算存活：宁可显示「没人」让用户多看一眼，也不把已退出的成员算成在跑。
	*/
	function aliveMemberNamesOf(bindings, rows) {
		const names = [];
		for (const binding of bindings) {
			const row = rows.find((item) => binding.memberId !== void 0 && item.id === binding.memberId || binding.name !== "" && item.name === binding.name);
			if (row !== void 0 && normalizeHostStatus(row.status) === "alive") names.push(binding.name || row.name || binding.memberId || binding.taskId);
		}
		return names;
	}
	/**
	* 单任务动作的拒绝文案（r11 AC-26）：**必须**含任务 id 与当前状态中文。
	*
	* 原因句取 `shared/task-actions.ts` 的同一张表（`taskActionDisabledReason`）：面板 disabled
	* 按钮的 `title` 与这里的拒绝是同一句，用户先看到「为什么不能点」，再收到拒绝时说法一致。
	*/
	function taskActionDeniedText(task, action) {
		const label = TASK_STATUS_LABELS[task.status] ?? task.status;
		const reason = taskActionDisabledReason(action, task.status);
		return `任务 ${task.id} 当前状态为「${label}」，${reason === "" ? "不允许该动作" : reason}`;
	}
	/** 依赖本任务、且尚未终态的下游（AC-26 的「下游未完成者」）。 */
	function downstreamOf(state, taskId) {
		return state.plan.tasks.filter((item) => item.dependsOn.includes(taskId) && !isTerminalTaskStatus(item.status));
	}
	/**
	* 前置闸（r13 提取）：未启用 / 暂停。
	*
	* 提取出来是因为入口 `act` 与执行体 `executeAction` 都要过同一道闸 —— 确认后重放的动作
	* 期间用户可能已经把插件关掉或暂停了，那时**确认也不该放行**（拒绝语义与直接调用完全一致）。
	*/
	function preflightGate(sessionId, action, runId) {
		if (!CONFIG_ACTIONS.has(action.type) && flags[sessionId]?.enabled !== true) return reject("NOT_ENABLED", NOT_ENABLED_TEXT, sessionId, void 0, runId);
		if (PAUSED_BLOCKED.has(action.type)) {
			if (stateOf(sessionId, runId)?.plan.status === "paused") return reject("PAUSED", PAUSED_TEXT, sessionId, void 0, runId);
		}
		return null;
	}
	/**
	* 确认/拒绝一条未决动作（AC-13）。
	*
	* 两条纪律：
	*  - **先落状态再执行**：确认后 pending 立刻消失，即使执行体抛错也不会复活 —— 否则用户会
	*    被同一条确认反复拦住（同一件事被做了两次，比失败严重得多）。
	*  - **执行走 `executeAction`**：与直接调用共用同一个执行体，不存在「确认后行为不一样」。
	*/
	/** r79：动作自带的 runId（仅 `dispatch` / `closeRun` 有）。 */
	function embeddedRunIdOf(action) {
		return action.runId;
	}
	/**
	* r79：显式 runId 缺失时的统一 NOT_FOUND 回执。
	*
	* 快照用「无 run」形态（`absent`），**不得**附最新 run 的快照来冒充目标。
	*/
	function runMissingResult(sessionId, code, message) {
		return {
			snapshot: snapshot(sessionId, void 0, true),
			rejected: {
				code,
				message
			}
		};
	}
	/**
	* r79：动作目标解析的唯一入口（body.runId > action.runId > 最新 run）。
	*
	* - 形状：出现即必须是非空字符串；
	* - 会话级动作：忽略 runId，target = undefined（旧语义）；
	* - 两来源同时给且不等 → BAD_REQUEST（不做优先级仲裁）；
	* - 确认/拒绝必须显式给 runId；
	* - 显式目标必须存在且属于本会话，否则 NOT_FOUND，绝不回落。
	*/
	function resolveActRun(sessionId, action, runId) {
		if (runId !== void 0 && (typeof runId !== "string" || runId.trim() === "")) return {
			ok: false,
			code: "BAD_REQUEST",
			message: "runId 必须是非空字符串"
		};
		if (!isRunScopedAction(action.type)) return {
			ok: true,
			target: void 0
		};
		const embedded = action.type === "dispatch" || action.type === "closeRun" ? embeddedRunIdOf(action) : void 0;
		if (embedded !== void 0 && runId !== void 0 && embedded !== runId) return {
			ok: false,
			code: "BAD_REQUEST",
			message: "runId 与 action.runId 不一致"
		};
		if (requiresExplicitRunId(action.type) && runId === void 0) return {
			ok: false,
			code: "BAD_REQUEST",
			message: "确认/拒绝必须指定 runId"
		};
		const target = runId ?? embedded;
		if (target === void 0) return {
			ok: true,
			target: void 0
		};
		if (stateOf(sessionId, target) === null) return {
			ok: false,
			code: "NOT_FOUND",
			message: runNotFoundText(target)
		};
		return {
			ok: true,
			target
		};
	}
	/** r79：执行体内读目标 run 的唯一读口（runId 已由 resolveActRun 归一化）。 */
	function targetStateOf(sessionId, runId) {
		return runId !== void 0 ? stateOf(sessionId, runId) : loadState(sessionId);
	}
	async function resolvePending(sessionId, action, runId) {
		const state = stateOf(sessionId, runId);
		if (state === null) return runMissingResult(sessionId, "NOT_FOUND", runNotFoundText(runId));
		const pending = state.pendingConfirmation;
		if (pending === void 0 || pending.id !== action.pendingId || pending.runId !== runId) return reject("NOT_FOUND", "该确认已失效（可能已被处理或属于其他 run），请重新操作", sessionId, void 0, runId);
		const cleared = {
			...state,
			pendingConfirmation: void 0
		};
		if (action.type === "rejectPending") {
			saveState(cleared);
			return accept(sessionId, ["已取消该操作：状态未做任何改动"], runId);
		}
		if (pending.action.type === "forceParallel") {
			const ids = cleared.forceParallel ?? [];
			saveState({
				...cleared,
				forceParallel: ids.includes(pending.action.taskId) ? ids : [...ids, pending.action.taskId]
			});
		} else saveState(cleared);
		return executeAction(sessionId, pending.action, runId);
	}
	/**
	* 锁键：这次动作会改哪一个 run。
	*
	* 显式 runId（t3）优先，其次动作自带的 runId（`message` / `receipt` 等可跨 run），
	* 最后回落到会话的活动 run。都拿不到时返回 null（如 `toggle`、新建计划之前）——
	* 没有可锁的写目标，直接执行；新 run 的 runId 天然唯一，不存在同键竞争。
	*/
	function lockKeyOf(sessionId, action, runId) {
		if (isRunScopedAction(action.type)) {
			if (typeof runId === "string" && runId.trim() !== "") return runId;
			const own = action.runId;
			if (typeof own === "string" && own.trim() !== "") return own;
		}
		return loadState(sessionId)?.plan.runId ?? null;
	}
	/**
	* 走 store 的按 runId 串行锁（可重入）。桩 store（老测试的 `{ save }` 假实现）没有这把锁时
	* 退化成直接执行，行为与加锁前一致 —— 单线程测试里不存在真正的并发写口。
	*/
	function withRunLockOf(runId, fn) {
		if (runId === null || typeof deps.store.withRunLock !== "function") return fn();
		return deps.store.withRunLock(runId, fn);
	}
	/**
	* 动作入口（r13 AC-11 / AC-12 / AC-13）：先过确认闸，再走**同一执行体**。
	*
	* 顺序是刻意的：前置闸（未启用/暂停）在挂 pending **之前**跑 —— 用户不该去确认一个
	* 注定被拒绝的动作。可逆动作（AC-12 的 7 类）在这里不产生任何 pending，直接执行。
	*
	* 串行：整个入口（含 pending 落盘与执行体）在 runId 锁内跑，锁内重新 load 状态，
	* 锁外读到的快照只用来挑锁键，绝不参与写盘判据。
	*/
	async function act(sessionId, action, runId, caller) {
		if (runId !== void 0 && (typeof runId !== "string" || runId.trim() === "")) return reject("BAD_REQUEST", "runId 必须是非空字符串", sessionId);
		if (isRunLockExemptAction(action.type)) return executeAction(sessionId, action, runId, caller);
		return withRunLockOf(lockKeyOf(sessionId, action, runId), () => actUnlocked(sessionId, action, runId, caller));
	}
	async function actUnlocked(sessionId, action, runId, caller) {
		const resolved = resolveActRun(sessionId, action, runId);
		if (!resolved.ok) {
			if (resolved.code === "NOT_FOUND") return runMissingResult(sessionId, "NOT_FOUND", resolved.message);
			return reject(resolved.code, resolved.message, sessionId);
		}
		const target = resolved.target;
		if (action.type === "confirmPending" || action.type === "rejectPending") return resolvePending(sessionId, action, target);
		const blocked = preflightGate(sessionId, action, target);
		if (blocked) return blocked;
		if (!isIrreversibleAction(action)) return executeAction(sessionId, action, target, caller);
		const state = targetStateOf(sessionId, target);
		if (!state) {
			if (target !== void 0) return runMissingResult(sessionId, "NOT_FOUND", runNotFoundText(target));
			return executeAction(sessionId, action, target, caller);
		}
		if (action.type === "forceParallel" && (state.forceParallel ?? []).includes(action.taskId)) return executeAction(sessionId, action, target, caller);
		const existing = state.pendingConfirmation;
		if (existing) return {
			...reject("CONFIRM_REQUIRED", `已有待确认操作，请先处理：${existing.summary}`, sessionId, void 0, target),
			pendingId: existing.id
		};
		const pending = pendingFor(state, action, now());
		saveState({
			...state,
			pendingConfirmation: pending
		});
		return {
			...reject("CONFIRM_REQUIRED", `该操作不可逆，需确认：${pending.summary}`, sessionId, void 0, target),
			pendingId: pending.id
		};
	}
	/**
	* 派发准入判定（r14 AC-1）：`precheckDispatch` 与 `case 'dispatch'` 的唯一判据。
	*
	* 顺序刻意与 `act` 对齐 —— `act` 的 `preflightGate` 在进 case **之前**就先拦「未启用/暂停」，
	* 所以这里也必须先拦这两道，否则同一状态下工具与面板会得到不同拒绝码
	*（TECHNICAL §3.2 的判定次序把 PAUSED 写在 status 之后，与既有 act 行为矛盾，按行为为准）。
	*/
	function admissionOf(sessionId, runId) {
		if (flags[sessionId]?.enabled !== true) return {
			ok: false,
			code: "NOT_ENABLED",
			message: NOT_ENABLED_TEXT
		};
		const state = runId !== void 0 ? stateOf(sessionId, runId) : loadState(sessionId);
		if (!state) {
			if (runId !== void 0) return {
				ok: false,
				code: "NOT_FOUND",
				message: runNotFoundText(runId)
			};
			return {
				ok: false,
				code: "NO_PLAN",
				message: "当前会话还没有执行计划：先让队长拆解目标（auto_team_plan）"
			};
		}
		if (state.plan.status === "paused") return {
			ok: false,
			code: "PAUSED",
			message: PAUSED_TEXT
		};
		const status = state.plan.status;
		if (status !== "draft" && status !== "dispatching") return {
			ok: false,
			code: "NO_PLAN",
			message: `计划状态为 ${status}，不能派发（需要 draft/dispatching）`
		};
		const boundIds = new Set(state.bindings.filter((binding) => binding.retired !== true).map((binding) => binding.taskId));
		const ready = readyTasks(state.plan.tasks);
		const unbound = ready.filter((taskId) => !boundIds.has(taskId));
		if (status === "dispatching" && unbound.length === 0) return {
			ok: false,
			code: "PLAN_ALREADY_DISPATCHED",
			message: "计划已派发：成员已在运行，不会重复起人（中断的成员请用「继续」恢复）"
		};
		return {
			ok: true,
			runId: state.plan.runId,
			ready,
			unbound
		};
	}
	/**
	* r91：把「本次门禁尝试」的残留 gate 退回进入前状态。
	*
	* 只在最新落盘状态仍是同一个尝试（taskId + gateAttemptAt 一致）且计划未被暂停时生效：
	* 门禁失败发生在等待结束之后，期间任务可能已被取消/修订/收口，旧的尝试不得回退新状态。
	*/
	function revertReceiptGateIfCurrent(ticket) {
		const latest = targetStateOf(ticket.sessionId, ticket.targetRunId);
		if (latest === null) return;
		const current = latest.plan.tasks.find((item) => item.id === ticket.taskId);
		if (current === void 0 || current.status !== "gate" || current.gateAttemptAt !== ticket.gateAt) return;
		if (latest.plan.status === "paused" || latest.pause !== void 0) return;
		saveState(withTask(latest, ticket.taskId, (item) => {
			const { gateAttemptAt: _gateAttemptAt, gatePrevStatus: _gatePrevStatus, ...rest } = item;
			return {
				...rest,
				status: ticket.task.status
			};
		}));
	}
	/**
	* r91 回执第一段（锁内）：预检 + 落盘 gate 态并登记本次尝试身份。
	* 返回 ticket 表示可以进入锁外门禁；返回 result 表示已经可以答复（拒绝/幂等）。
	*/
	function receiptTicketLocked(sessionId, action, runId) {
		if (runId !== void 0 && stateOf(sessionId, runId) === null) return { result: runMissingResult(sessionId, "NOT_FOUND", runNotFoundText(runId)) };
		const blocked = preflightGate(sessionId, action, runId);
		if (blocked) return { result: blocked };
		const state = targetStateOf(sessionId, runId);
		if (!state) return { result: runId !== void 0 ? rejectAt("NOT_FOUND", runNotFoundText(runId), sessionId, void 0, runId) : rejectAt("NO_PLAN", "当前会话还没有执行计划", sessionId) };
		const accept = (notices) => acceptAt(sessionId, notices, runId);
		const reject = (code, message, notices) => rejectAt(code, message, sessionId, notices, runId);
		const task = state.plan.tasks.find((item) => item.id === action.taskId);
		if (!task) return { result: reject("NOT_FOUND", `找不到任务 ${action.taskId}`) };
		if (task.status === "paused") return { result: reject("BAD_REQUEST", `任务 ${action.taskId} 已暂停：先对该任务点「继续」再提交回执`) };
		if (task.status === "done") return { result: accept([`任务 ${action.taskId} 已完成，不重复跑门禁`]) };
		if (task.status === "review") return { result: reject("BAD_REQUEST", `任务 ${action.taskId} 在验收中：先打回（返工）或取消，不会重复跑门禁`) };
		const empty = task.acceptance.trim() === "";
		const settings = settingsOf();
		if (task.gateRetryAt !== void 0) {
			const waitMs = task.gateRetryAt - now();
			if (waitMs > 0) return { result: accept([`门禁超时冷却中：任务 ${action.taskId} 约 ${Math.ceil(waitMs / 1e3)} 秒后才允许再次重跑（超时不判失败、不消耗返工次数）`]) };
		}
		const submittedRedProof = action.redProof;
		const gateAt = now();
		saveState(withTask(state, action.taskId, (item) => ({
			...item,
			status: "gate",
			gateAttemptAt: gateAt,
			gatePrevStatus: item.status,
			...submittedRedProof !== void 0 && isValidRedProof(submittedRedProof, gateAt) ? { redProof: normalizeRedProof(submittedRedProof) } : {}
		})));
		return { ticket: {
			sessionId,
			action,
			targetRunId: state.plan.runId,
			taskId: action.taskId,
			task,
			gateAt,
			gateContext: gateContextOf(sessionId),
			settings,
			empty,
			submittedRedProof,
			priorGateTimeouts: task.gateTimeouts ?? 0
		} };
	}
	/**
	* r91：落盘前按**最新状态**判定「本次门禁结果是否仍代表当前任务」。
	*
	* 门禁等待期间任务可能被修订（revisedAt 不早于门禁起点即失效）、取消/跳过/人工收尾
	* （status 已离开 gate）、被另一条证据收尾（gateAttemptAt 变化）、暂停（计划/任务级）
	* 或运行收口（terminated/cancelled）。任一不满足都丢弃本次结果，绝不覆盖新状态。
	*/
	function receiptAttemptStillCurrent(state, task, ticket) {
		if (task.gateAttemptAt !== ticket.gateAt) return false;
		if (task.status !== "gate" && task.status !== "running") return false;
		if (task.revisedAt !== void 0 && task.revisedAt >= ticket.gateAt) return false;
		if (state.plan.status === "paused" || state.plan.status === "terminated" || state.plan.status === "cancelled") return false;
		if (state.pause !== void 0) return false;
		if (state.taskPauses?.[ticket.taskId] !== void 0) return false;
		return true;
	}
	/** r91：旧门禁结果被丢弃时的统一答复（不写盘，只把发生了什么告诉调用方）。 */
	function discardedReceiptResult(ticket, task) {
		if (task === void 0) return rejectAt("NOT_FOUND", `找不到任务 ${ticket.taskId}`, ticket.sessionId, void 0, ticket.targetRunId);
		return acceptAt(ticket.sessionId, [`任务 ${ticket.taskId} 的门禁结果已丢弃（不覆盖新状态）：门禁等待期间状态已变更为「${TASK_STATUS_LABELS[task.status] ?? task.status}」` + (task.status === "gate" ? "（本次门禁尝试已失效：被修订/暂停/收口）" : "")], ticket.targetRunId);
	}
	/**
	* r91 回执第三段（锁内）：重新读盘，按**修订后的最新状态**决定落盘或丢弃旧结果。
	* `rawOutcome`/`gateTimeoutMs` 来自锁外门禁；这里的状态基线是刚取锁后读到的盘面。
	*/
	async function receiptAfterGateLocked(ticket, rawOutcome, gateTimeoutMs) {
		const { sessionId, action, taskId } = ticket;
		const runId = ticket.targetRunId;
		const accept = (notices) => acceptAt(sessionId, notices, runId);
		const reject = (code, message, notices) => rejectAt(code, message, sessionId, notices, runId);
		const state = targetStateOf(sessionId, runId);
		if (state === null) return reject("NOT_FOUND", runNotFoundText(runId));
		const latestTask = state.plan.tasks.find((item) => item.id === taskId);
		if (latestTask === void 0) return discardedReceiptResult(ticket, void 0);
		if (!receiptAttemptStillCurrent(state, latestTask, ticket)) return discardedReceiptResult(ticket, latestTask);
		const task = latestTask;
		const settings = ticket.settings;
		const submittedRedProof = ticket.submittedRedProof;
		const evidence = rawOutcome.timedOut === true && rawOutcome.evidence.timeout !== true ? {
			...rawOutcome.evidence,
			timeout: true
		} : rawOutcome.evidence;
		if (!rawOutcome.ok && ticket.empty) {
			revertReceiptGateIfCurrent(ticket);
			return reject(GATE_FAILED, "该任务没有验收命令，需要人工确认后放行", [`门禁未执行：${action.taskId} 的 acceptance 为空（退出码 ${evidence.exitCode}）`]);
		}
		const gateVerdict = gateVerdictOf(evidence);
		const at = now();
		if (gateVerdict === "retry") {
			const streak = ticket.priorGateTimeouts + 1;
			const exhausted = gateTimeoutStreakExhausted(streak);
			const backStatus = task.gatePrevStatus !== void 0 && task.gatePrevStatus !== "gate" && task.gatePrevStatus !== "failed" ? task.gatePrevStatus : "pending";
			let next = withTask(state, action.taskId, (item) => {
				const patched = {
					...item,
					status: exhausted ? "failed" : backStatus,
					evidence,
					gateTimeouts: streak
				};
				delete patched.gateAttemptAt;
				delete patched.gatePrevStatus;
				delete patched.gateRetryAt;
				if (!exhausted) patched.gateRetryAt = at + GATE_RETRY_COOLDOWN_MS;
				return patched;
			});
			const noticeKey = `gate-timeout:${action.taskId}:${ticket.gateAt}`;
			const noticeBody = exhausted ? `【门禁超时】任务 ${action.taskId} 门禁连续超时 ${streak}/2 次（本次有效超时 ${gateTimeoutMs}ms）：超时被杀不是断言失败，已停止自动重跑并转人工处理；未消耗返工次数（attempts 不变）。请确认验收命令是否挂死或调大超时后人工重新回执。` : `【门禁超时】任务 ${action.taskId} 门禁超时（有效超时 ${gateTimeoutMs}ms）被终止：这是超时，不是断言失败；不消耗返工次数（attempts 不变），未判返工。任务已退回可重跑状态（连续超时 ${streak}/2 次，${Math.round(GATE_RETRY_COOLDOWN_MS / 1e3)} 秒冷却后可再次回执）。`;
			if (!next.messages.some((message) => message.messageId === noticeKey)) {
				const noticeRecord = recordOf({
					from: "captain",
					to: "user",
					taskId: action.taskId,
					at,
					body: noticeBody
				});
				next = withMessage(next, {
					...noticeRecord,
					messageId: noticeKey
				});
			}
			const notices = [];
			if (exhausted) {
				next = releaseScopes(next, action.taskId, at);
				next = stampTaskTime(next, action.taskId, { endedAt: at });
				notices.push(`门禁超时（${gateTimeoutMs}ms）：${action.taskId} 连续 ${streak} 次超时，未判断言失败、未消耗返工次数；已停止自动重跑并转人工处理`);
			} else {
				notices.push(`门禁超时（${gateTimeoutMs}ms）：${action.taskId} 不是断言失败、不消耗返工次数；已退回「${TASK_STATUS_LABELS[backStatus] ?? backStatus}」等待重跑（连续第 ${streak} 次，冷却 ${Math.round(GATE_RETRY_COOLDOWN_MS / 1e3)} 秒）`);
				const binding = bindingFor(next, action.taskId);
				if (binding) {
					const text = `门禁超时（${gateTimeoutMs}ms）：不是断言失败，任务已退回可重跑状态；请重新回执（未消耗返工次数）。`;
					const sent = await deps.sendMessage(binding.memberId, text, next.plan.sessionId);
					if (!sent.ok) notices.push(`超时通知成员失败：${sent.error ?? "未知原因"}`);
					next = withMessage(next, recordOf({
						from: "captain",
						to: binding.name,
						toMemberId: binding.memberId,
						taskId: action.taskId,
						at: now(),
						body: text
					}));
				} else notices.push("该任务没有成员：超时续跑只落在账本与面板里");
			}
			saveState(next, exhausted ? "task-terminal" : "plan-saved");
			return accept(notices);
		}
		if (gateVerdict === "unknown") {
			saveState(withTask(state, action.taskId, (item) => ({
				...item,
				evidence
			})));
			return accept([`门禁结果未知（退出码 null 且没有超时标记）：${action.taskId} 保持待人工确认，未判失败、不消耗返工次数；请人工核对证据/日志（命令：${evidence.command || "无"}）`]);
		}
		const reviewRequired = gateVerdict === "complete" && needsReviewOf(task, settings.reviewPolicy);
		const verdict = gateVerdict === "complete" ? reviewRequired ? "review" : "done" : "rework";
		const redProofPending = submittedRedProof !== void 0 ? submittedRedProof : task.redProof;
		const redProofRejection = verdict === "done" || verdict === "review" ? redProofRejectionOf(task.requireRedProof, redProofPending, at) : null;
		const redProofReason = redProofRejection === null ? void 0 : redProofRejectText(redProofRejection, action.taskId);
		let next = deps.applyReceipt(state, action.taskId, {
			verdict,
			note: action.note,
			plainSummary: action.plainSummary,
			evidence,
			redProof: submittedRedProof
		}, at, settings.maxAttempts);
		const settledAfterApply = next.plan.tasks.find((item) => item.id === action.taskId);
		const redProofRejected = redProofReason !== void 0 && (settledAfterApply?.status === "rework" || settledAfterApply?.status === "failed");
		const notices = [redProofRejected ? settledAfterApply?.status === "failed" ? `先红证明未通过：${action.taskId} 返工次数用尽转人工处理（第 ${attemptsOf(settledAfterApply)} 次）：${redProofReason}` : `先红证明未通过：${action.taskId} 转返工（第 ${attemptsOf(settledAfterApply ?? task)} 次）：${redProofReason}` : !rawOutcome.ok ? `门禁未通过（退出码 ${evidence.exitCode}）：${action.taskId} 转返工` : verdict === "review" ? `门禁通过（退出码 ${evidence.exitCode}）：${action.taskId} 转待验收（写域保持占用、下游保持阻塞，等人工验收）` : `门禁通过（退出码 ${evidence.exitCode}）：${action.taskId} 已完成`];
		if (verdict === "rework" || redProofRejected) {
			const binding = bindingFor(next, action.taskId);
			if (binding) {
				const text = redProofRejected ? `先红证明未通过：${redProofReason}\n请补齐红证后重新回执（不要重跑门禁前就删掉失败证据）。` : `门禁未通过（退出码 ${evidence.exitCode}）：请按以下证据返工\n${evidence.tail}`;
				const sent = await deps.sendMessage(binding.memberId, text, next.plan.sessionId);
				if (!sent.ok) notices.push(`证据回发失败：${sent.error ?? "未知原因"}`);
				if (next.messages.length === state.messages.length) next = withMessage(next, recordOf({
					from: "captain",
					to: binding.name,
					toMemberId: binding.memberId,
					taskId: action.taskId,
					body: text,
					at: now()
				}));
			} else notices.push("该任务没有成员：证据只落在面板与日志里");
		}
		const updated = next.plan.tasks.find((item) => item.id === action.taskId);
		if (updated?.status === "failed") notices.push(`任务 ${action.taskId} 已返工 ${attemptsOf(updated)} 次仍未通过，转人工处理`);
		if (updated?.status === "review") {
			saveState(next);
			notices.push(...await deliverPeerHandoffs(state, next));
			try {
				await deps.dispatch(next);
			} catch (error) {
				notices.push(`自动召集验收成员失败：${error instanceof Error ? error.message : String(error)}（下一轮派发会重试）`);
			}
		} else {
			saveState(next, "task-terminal");
			notices.push(...await deliverPeerHandoffs(state, next));
		}
		return accept(notices);
	}
	/**
	* r91：receipt 的分阶段执行（同一任务的在途单飞保持不变）。
	*
	*  ① 锁内：预检 + 落盘 gate 态并登记本次尝试（带 gateAt 身份）；
	*  ② 锁外：在**本 run 的**门禁队列里等待 runGate（悬挂只阻塞本 run 的排队门禁）；
	*  ③ 锁内：重新读盘，按修订/取消/暂停/收口后的最新状态落盘或丢弃旧结果。
	*
	* 锁只包 ①③ 两段状态读写，门禁等待不在锁内 —— 门禁悬挂时同 run 的自愈/其它动作与其它 run
	* 的门禁都不再被这把锁堵住。
	*/
	async function executeReceiptAction(sessionId, action, runId, caller) {
		const lockKey = lockKeyOf(sessionId, action, runId);
		const claim = `${lockKey ?? `session:${sessionId}`}\u0000${action.taskId}`;
		if (receiptInflight.has(claim)) return reject("BAD_REQUEST", `任务 ${action.taskId} 正在执行门禁（另一条回执尚未结束）：不会重复跑门禁，等这次结果落盘`, sessionId, void 0, runId);
		receiptInflight.add(claim);
		try {
			const entry = await withRunLockOf(lockKey, async () => receiptTicketLocked(sessionId, action, runId));
			if ("result" in entry) return entry.result;
			const ticket = entry.ticket;
			const lockId = ticket.targetRunId;
			let outcome;
			let gateTimeoutMs = 0;
			try {
				outcome = await enqueueGate(lockId, () => {
					gateTimeoutMs = escalatedGateTimeoutMsOf(deps.gate.timeoutMs ?? ticket.settings.gateTimeoutMs, ticket.priorGateTimeouts);
					return Promise.resolve(runGate(ticket.task, {
						cwd: ticket.gateContext.cwd,
						artifactsDir: ticket.gateContext.artifactsDir,
						timeoutMs: gateTimeoutMs,
						now: () => now(),
						...deps.gate.exec === void 0 ? {} : { exec: deps.gate.exec }
					}));
				});
			} catch (error) {
				await withRunLockOf(lockId, async () => revertReceiptGateIfCurrent(ticket));
				return reject("BAD_REQUEST", `门禁执行失败：${error instanceof Error ? error.message : String(error)}`, sessionId, void 0, lockId ?? runId);
			}
			return withRunLockOf(lockId, async () => receiptAfterGateLocked(ticket, outcome, gateTimeoutMs));
		} finally {
			receiptInflight.delete(claim);
		}
	}
	/**
	* 执行体入口：**按 runId 串行**（可重入，`act` 已经持锁时直接进入）。
	*
	* `receipt` / `reviewTask` / `dispatch` / `confirmPending` 都从 `act` 进来，因此
	* 「读状态 → 改 → 写回」整体在锁内；锁内的 `loadState` 拿的是入锁之后的盘上状态。
	*/
	async function executeAction(sessionId, action, runId, caller) {
		if (action.type !== "receipt") return withRunLockOf(lockKeyOf(sessionId, action, runId), () => executeActionUnlocked(sessionId, action, runId, caller));
		return executeReceiptAction(sessionId, action, runId, caller);
	}
	/** 执行体：所有 Action 的唯一实现（确认闸确认后也回到这里）。 */
	async function executeActionUnlocked(sessionId, action, runId, caller) {
		const targetRunId = isRunScopedAction(action.type) ? runId ?? embeddedRunIdOf(action) : void 0;
		if (targetRunId !== void 0 && stateOf(sessionId, targetRunId) === null) return runMissingResult(sessionId, "NOT_FOUND", runNotFoundText(targetRunId));
		const accept = (sid, notices, explicitRunId) => acceptAt(sid, notices, explicitRunId ?? targetRunId);
		const reject = (code, message, sid, notices, explicitRunId) => rejectAt(code, message, sid, notices, explicitRunId ?? targetRunId);
		/** r79：目标 run 的状态读口；显式目标缺失只报 NOT_FOUND，绝不回落到最新 run。 */
		const targetState = () => targetStateOf(sessionId, targetRunId);
		try {
			const blocked = preflightGate(sessionId, action, targetRunId);
			if (blocked) return blocked;
			switch (action.type) {
				case "toggle":
					flags[sessionId] = {
						enabled: action.enabled,
						updatedAt: now()
					};
					persistFlags();
					return accept(sessionId, [action.enabled ? "自动团队已启用：队长可以拆解目标并派发成员" : "自动团队已停用：不会派发任何成员（已创建的成员不会被中断）"]);
				case "pause": {
					const state = targetState();
					if (!state) return reject("NO_PLAN", "当前会话没有可暂停的运行", sessionId);
					const current = state.plan.status;
					if (current === "terminated" || current === "cancelled") return reject("BAD_REQUEST", `计划已结束（${current}），无法暂停`, sessionId);
					if (current === "paused" && state.pause !== void 0) return accept(sessionId, ["任务已处于暂停状态"]);
					const frozen = {};
					const tasks = state.plan.tasks.map((task) => {
						if (task.status !== "running" && task.status !== "ready") return task;
						frozen[task.id] = task.status;
						return {
							...task,
							status: "paused"
						};
					});
					const preStatus = current === "paused" ? "dispatching" : current;
					const at = now();
					saveState(withMessage({
						...state,
						plan: {
							...state.plan,
							status: "paused",
							tasks
						},
						pause: {
							at,
							planStatus: preStatus,
							tasks: frozen
						}
					}, recordOf({
						from: "captain",
						to: "user",
						at,
						body: `已暂停本次运行：冻结 ${Object.keys(frozen).length} 个任务（在跑的成员不会被中断，门禁/恢复/派发暂停受理）`
					})));
					return accept(sessionId, [`已暂停：${Object.keys(frozen).length} 个任务被冻结，计划状态 ${preStatus} → paused`]);
				}
				case "resumeTeam": {
					const state = targetState();
					if (!state) return reject("NO_PLAN", "当前会话没有可继续的运行", sessionId);
					const current = state.plan.status;
					if (current === "terminated" || current === "cancelled") return reject("BAD_REQUEST", `计划已结束（${current}），无法继续`, sessionId);
					if (state.pause === void 0 && current !== "paused") return accept(sessionId, ["当前没有暂停的任务：无需继续"]);
					const restore = state.pause?.tasks ?? {};
					let restored = 0;
					const tasks = state.plan.tasks.map((task) => {
						if (task.status !== "paused") return task;
						if (restore[task.id] === void 0 && state.taskPauses?.[task.id] !== void 0) return task;
						const target = restore[task.id];
						const status = target === void 0 || target === "paused" || target === "done" ? "ready" : target;
						restored += 1;
						return {
							...task,
							status
						};
					});
					const planStatus = state.pause?.planStatus ?? "dispatching";
					const backTo = planStatus === "draft" || planStatus === "dispatching" ? planStatus : "dispatching";
					const at = now();
					const { pause: _dropped, ...rest } = state;
					saveState(withMessage({
						...rest,
						plan: {
							...state.plan,
							status: backTo,
							tasks
						}
					}, recordOf({
						from: "captain",
						to: "user",
						at,
						body: `已继续：${restored} 个任务按暂停前的原状态还原，计划状态 paused → ${backTo}`
					})));
					return accept(sessionId, [`已继续：${restored} 个任务已还原`, `计划状态 paused → ${backTo}`]);
				}
				case "dispatch": {
					const admission = admissionOf(sessionId, targetRunId);
					if (!admission.ok) return reject(admission.code, admission.message, sessionId);
					const state = targetState();
					if (!state) return reject("NO_PLAN", "当前会话还没有执行计划", sessionId);
					const outcome = await deps.dispatch(state);
					const notices = [];
					for (const rename of outcome.renamed ?? []) {
						const title = state.plan.tasks.find((task) => task.id === rename.taskId)?.title;
						notices.push(`任务「${title ?? rename.taskId}」(${rename.taskId}) 的成员名 ${rename.base} 已被占用，已改用 ${rename.final} 派发`);
					}
					for (const skipped of outcome.skipped) notices.push(`${skipped.taskId} 跳过：${skipText(skipped.reason)}`);
					for (const error of outcome.errors) notices.push(`${error.taskId} 失败：${error.error}`);
					const beforeMemberIds = /* @__PURE__ */ new Set();
					for (const item of state.bindings) beforeMemberIds.add(item.memberId);
					try {
						for (const summary of deps.store.list()) {
							if (summary.runId === state.plan.runId || summary.sessionId !== state.plan.sessionId) continue;
							const prior = deps.store.load(summary.runId);
							if (!prior) continue;
							for (const item of prior.bindings) beforeMemberIds.add(item.memberId);
						}
					} catch {}
					const after = deps.store.load(state.plan.runId) ?? state;
					if (outcome.started.length > 0) {
						const advanced = advancePlanToDispatching(after);
						if (advanced !== null) saveState(advanced);
					}
					const reusedTasks = outcome.started.filter((taskId) => {
						const binding = after.bindings.find((item) => item.taskId === taskId && !item.retired);
						return binding !== void 0 && beforeMemberIds.has(binding.memberId);
					});
					const createdTasks = outcome.started.filter((taskId) => !reusedTasks.includes(taskId));
					if (outcome.started.length > 0) {
						const parts = [];
						if (createdTasks.length > 0) parts.push(`已创建 ${createdTasks.length} 个成员：${createdTasks.join("、")}`);
						if (reusedTasks.length > 0) parts.push(`已复用 ${reusedTasks.length} 个空闲成员：${reusedTasks.join("、")}`);
						notices.unshift(parts.join("；"));
					} else if (outcome.skipped.length === 0 && outcome.errors.length === 0) {
						const blocked = blockedTasks(state.plan.tasks);
						notices.push(blocked.length > 0 ? `没有可派发的任务：${blocked.map((item) => `${item.id} 等待 ${item.waitingOn.join("、")}`).join("；")}` : "没有可派发的任务：全部已完成");
					}
					const skipCodes = uniqueCodes(outcome.skipped.map((skipped) => skipped.reason));
					if (outcome.started.length === 0 && outcome.errors.length === 0 && skipCodes.length === 1) {
						const code = skipCodes[0];
						return reject(code, skipText(code), sessionId, notices);
					}
					if (outcome.started.length === 0 && outcome.errors.length > 0 && skipCodes.length === 0) {
						const first = outcome.errors[0];
						return reject(first.code ?? "BAD_REQUEST", first.error, sessionId, notices);
					}
					return accept(sessionId, notices);
				}
				case "cancel": {
					const state = targetState();
					if (!state) return reject("NO_PLAN", "当前会话没有进行中的运行", sessionId);
					if (state.plan.status === "cancelled") return accept(sessionId, ["本次运行已取消"]);
					if (state.plan.status === "terminated") return reject("BAD_REQUEST", "本次运行已终止，取消不会改变它的终态", sessionId);
					const at = now();
					saveState({
						...state,
						finishedAt: state.finishedAt ?? at,
						termination: state.termination ?? {
							reason: "队长取消了本次运行",
							kind: "cancelled"
						},
						plan: {
							...state.plan,
							status: "cancelled"
						}
					});
					return accept(sessionId, ["已取消本次运行：不会再有新的派发（已创建的成员仍可对话）"]);
				}
				/**
				* r24：终止残留计划（用户手动收口）。
				*
				* 只允许「非终态 + 没有任何存活成员」的 run；目标已是终态时返回 `unchanged`
				* （幂等、不报错 —— 用户重复点同一行不该看到红字）；还有成员在跑时拒绝：
				* 终止正在推进的 run 必须走「取消本次运行」，两条路径的副作用与文案都不同。
				*/
				case "closeRun": {
					const state = targetState();
					if (!state) return reject("NOT_FOUND", `找不到运行 ${action.runId}`, sessionId);
					if (state.plan.sessionId !== sessionId) return reject("NOT_FOUND", `运行 ${action.runId} 不属于当前会话`, sessionId);
					if (state.plan.status === "terminated" || state.plan.status === "cancelled") return {
						...accept(sessionId, [`运行 ${action.runId} 已是终态，无需重复终止`]),
						unchanged: true
					};
					const live = await liveMemberNamesOf(state);
					if (live.unknown !== void 0) return reject("BAD_REQUEST", `无法终止运行 ${action.runId}：${live.unknown}`, sessionId);
					if (live.names.length > 0) return reject("BAD_REQUEST", `运行 ${action.runId} 仍有存活成员（${live.names.join("、")}）在跑：请先取消本次运行，或等成员结束再终止`, sessionId);
					const at = now();
					const cancelled = cancelResidualTasks(state, at, CLOSE_RUN_REASON);
					saveState({
						...state,
						finishedAt: at,
						termination: {
							reason: CLOSE_RUN_REASON,
							kind: "stale"
						},
						plan: {
							...state.plan,
							status: "terminated",
							tasks: cancelled.tasks
						}
					});
					return accept(sessionId, [`已终止残留计划 ${action.runId}：不会再产生新的派发`]);
				}
				/**
				* 强制并行（r13 AC-11，不可逆 → 必过确认闸）。
				*
				* 只做两件事：记下**持久授权**（`forceParallel` 落盘，重启后仍有效）、把在等写域的任务
				* 放回 `ready` 并清掉等待文案。真正的准入仍由下一次 `dispatchReady` 判定 ——
				* 这里绝不能自己起人，否则就出现第二条派发路径（绕过并发/依赖/暂停四道闸）。
				*/
				case "forceParallel": {
					const state = targetState();
					if (!state) return reject("NO_PLAN", "当前会话还没有执行计划", sessionId);
					const task = state.plan.tasks.find((item) => item.id === action.taskId);
					if (!task) return reject("NOT_FOUND", `找不到任务 ${action.taskId}`, sessionId);
					const ids = state.forceParallel ?? [];
					const authorized = ids.includes(task.id) ? ids : [...ids, task.id];
					const wasWaiting = (task.waitingOn ?? []).length > 0;
					saveState(withTask({
						...state,
						forceParallel: authorized
					}, task.id, (item) => {
						const { waitingOn: _waiting, waitReason: _reason, ...rest } = item;
						return {
							...rest,
							status: "ready"
						};
					}));
					return accept(sessionId, [wasWaiting ? `任务 ${task.id} 已强制并行：不再等待写域释放，下一次派发放行` : `任务 ${task.id} 已记录强制并行（当前未在等待写域，后续冲突时直接放行）`]);
				}
				case "setTaskRole": {
					const state = targetState();
					if (!state) return reject("NO_PLAN", "当前会话还没有执行计划", sessionId);
					const task = state.plan.tasks.find((item) => item.id === action.taskId);
					if (!task) return reject("NOT_FOUND", `找不到任务 ${action.taskId}`, sessionId);
					const role = deps.roles.get(action.roleId);
					if (!role) return reject("NOT_FOUND", `找不到角色 ${action.roleId}`, sessionId);
					if (bindingFor(state, action.taskId) || task.status === "running" || task.status === "gate") return reject("BAD_REQUEST", `任务 ${action.taskId} 已派发，不能替换角色（先取消本次运行）`, sessionId);
					saveState(withTask(state, action.taskId, (item) => ({
						...item,
						roleId: role.id
					})));
					return accept(sessionId, [`任务 ${action.taskId} 的角色已改为 ${role.name}（${role.id}）`]);
				}
				/**
				* 单任务取消（r11 AC-26）。
				*
				* 允许集只从 `shared/task-actions.ts` 派生（桥里不写第二份 13×3 表）：面板的 disabled
				* 矩阵与这里的拒绝必须是同一份来源，否则第一次改允许集就会分叉。
				*
				* 副作用顺序是刻意的：**先落状态**（cancelled 是权威），再尽力中断成员，最后
				* `releaseScopes` 唤醒等它写域的成员 —— 中断失败不能让「取消」这个动作失败。
				*/
				case "cancelTask": {
					const state = targetState();
					if (!state) return reject("NO_PLAN", "当前会话还没有执行计划：没有可取消的任务", sessionId);
					const task = state.plan.tasks.find((item) => item.id === action.taskId);
					if (!task) return reject("NOT_FOUND", `找不到任务 ${action.taskId}`, sessionId);
					if (!taskActionAllowed("cancel", task.status)) return reject("BAD_REQUEST", taskActionDeniedText(task, "cancel"), sessionId);
					const at = now();
					const reason = typeof action.reason === "string" ? action.reason.trim() : "";
					const notices = [`任务 ${task.id} 已取消（${TASK_STATUS_LABELS[task.status]} → ${TASK_STATUS_LABELS.cancelled}）${reason === "" ? "" : `：${reason}`}`];
					const binding = task.status === "running" ? bindingFor(state, task.id) : void 0;
					let base = state;
					if (binding !== void 0 && binding.retired !== true) {
						base = {
							...state,
							bindings: state.bindings.map((item) => item.memberId === binding.memberId ? {
								...item,
								stopping: true
							} : item)
						};
						saveState(base);
					}
					let stoppedOk = false;
					if (binding !== void 0 && binding.retired !== true) {
						const memberName = binding.name;
						const interrupt = deps.interruptMember;
						if (typeof interrupt === "function") {
							const stopped = await interrupt(memberName, state.plan.sessionId);
							stoppedOk = stopped.ok;
							notices.push(stopped.ok ? `已中断成员 ${memberName}` : `成员 ${memberName} 中断失败：${stopped.error ?? "未知原因"}（任务状态已取消，成员保持停止中，由 watcher 对账）`);
						} else notices.push(`宿主未装配成员中断端口：成员 ${memberName} 保持停止中，由 watcher 对账`);
					}
					const downstream = downstreamOf(state, task.id);
					let next = withTask(base, task.id, (item) => {
						const { waitingOn: _waiting, waitReason: _reason, silentFinish: _silentFinish, ...rest } = item;
						return {
							...rest,
							status: "cancelled",
							cancelledAt: at,
							cancelledBy: "user",
							cancelReason: reason === "" ? "队长取消任务" : reason
						};
					});
					if (stoppedOk && binding !== void 0) next = {
						...next,
						bindings: next.bindings.map((item) => {
							if (item.memberId !== binding.memberId) return item;
							const { stopping: _stopping, ...rest } = item;
							return {
								...rest,
								retired: true,
								stoppedAt: rest.stoppedAt ?? at
							};
						})
					};
					for (const child of downstream) next = withTask(next, child.id, (item) => ({
						...item,
						status: "blocked",
						waitingOn: [task.id],
						waitReason: `上游 ${task.id} 已取消`
					}));
					if (downstream.length > 0) notices.push(`下游 ${downstream.map((child) => child.id).join("、")} 转为阻塞（上游 ${task.id} 已取消）`);
					next = releaseScopes(next, task.id, at);
					saveState(withMessage(next, recordOf({
						from: "captain",
						to: "user",
						at,
						body: notices.join("；")
					})), "task-terminal");
					return accept(sessionId, notices);
				}
				/**
				* 单任务跳过（r11 AC-26）：`skipped` 在依赖语义里**视为满足**（`graph.depSatisfied` 单点），
				* 所以这里只需要把「本任务解锁后全部依赖都满足」的下游 blocked 放回 pending。
				*
				* 仍被别的依赖挡住的子任务**原样不动**：它的 waitingOn/waitReason 由下一次回执的解锁
				* 分支重算，桥里再算一遍就会写出第二份依赖文案。
				*/
				case "skipTask": {
					const state = targetState();
					if (!state) return reject("NO_PLAN", "当前会话还没有执行计划：没有可跳过的任务", sessionId);
					const task = state.plan.tasks.find((item) => item.id === action.taskId);
					if (!task) return reject("NOT_FOUND", `找不到任务 ${action.taskId}`, sessionId);
					if (!taskActionAllowed("skip", task.status)) return reject("BAD_REQUEST", taskActionDeniedText(task, "skip"), sessionId);
					const at = now();
					let next = withTask(state, task.id, (item) => {
						const { waitingOn: _waiting, waitReason: _reason, silentFinish: _silentFinish, ...rest } = item;
						return {
							...rest,
							status: "skipped"
						};
					});
					const released = [];
					for (const child of next.plan.tasks) {
						if (child.status !== "blocked" || !child.dependsOn.includes(task.id)) continue;
						const statusById = new Map(next.plan.tasks.map((item) => [item.id, item.status]));
						if (child.dependsOn.filter((dep) => !depSatisfied(statusById.get(dep) ?? "pending")).length > 0) continue;
						released.push(child.id);
						next = withTask(next, child.id, (item) => {
							const { waitingOn: _waiting, waitReason: _reason, ...rest } = item;
							return {
								...rest,
								status: "pending"
							};
						});
					}
					next = releaseScopes(next, task.id, at);
					const notices = [`任务 ${task.id} 已跳过（${TASK_STATUS_LABELS[task.status]} → ${TASK_STATUS_LABELS.skipped}）`];
					if (released.length > 0) notices.push(`下游 ${released.join("、")} 解除阻塞（依赖视为满足）`);
					saveState(withMessage(next, recordOf({
						from: "captain",
						to: "user",
						at,
						body: notices.join("；")
					})), "task-terminal");
					return accept(sessionId, notices);
				}
				/**
				* r37：**任务级暂停**（面板任务卡上的按钮，与团队级 `pause` 分开）。
				*
				* 语义与团队级 `pause` 同一条纪律：只掐「派发 / 回执 / 停滞推进」，**不中断在跑成员**
				* （杀成员是不可逆的，而暂停应当是随时可继续的）。原状态记在 `RunState.taskPauses`
				* 而不是 `PlanTask` 上 —— AC-10 冻结了 `PlanTask` 的字段集，且原状态与当前状态必须
				* 同一次落盘，否则就是两套真值与两条回滚路径。
				*
				* 幂等：已经是 `paused` 就原样返回 —— **不改 `at`、不重复写消息账本**，
				* 否则面板每次点都显示「刚刚暂停」，而实际上冻结很久了。
				*/
				case "pauseTask": {
					const state = targetState();
					if (!state) return reject("NO_PLAN", "当前会话还没有执行计划：没有可暂停的任务", sessionId);
					const task = state.plan.tasks.find((item) => item.id === action.taskId);
					if (!task) return reject("NOT_FOUND", `找不到任务 ${action.taskId}`, sessionId);
					if (!taskActionAllowed("pause", task.status)) return reject("BAD_REQUEST", taskActionDeniedText(task, "pause"), sessionId);
					if (task.status === "paused") return accept(sessionId, [`任务 ${task.id} 已处于暂停状态：无需重复暂停`]);
					const at = now();
					const from = task.status;
					let next = withTask(state, task.id, (item) => ({
						...item,
						status: "paused"
					}));
					next = {
						...next,
						taskPauses: {
							...next.taskPauses ?? {},
							[task.id]: {
								at,
								from
							}
						}
					};
					next = withMessage(next, recordOf({
						from: "captain",
						to: "user",
						at,
						taskId: task.id,
						body: `已暂停任务 ${task.id}`
					}));
					saveState(next);
					return accept(sessionId, [`已暂停任务 ${task.id}（${TASK_STATUS_LABELS[from]} → ${TASK_STATUS_LABELS.paused}）：回执与推进已冻结，在跑成员不会被中断`]);
				}
				/**
				* r37：**任务级继续**：按 `taskPauses[taskId].from` 还原原状态，并删除该条记账。
				*
				* 记录缺失 / 坏数据 / 原状态是终态或 `paused` → 回落 `ready`（与团队级 `resumeTeam` 同口径）：
				* 猜成 `running` 会让面板永远显示一个不存在的成员在跑。
				* 还原成 `running` 但成员已经不在了，交给 watcher 下一 tick 判 `interrupted` ——
				* **本动作不直接判 failed**（成员不在 ≠ 任务失败，可能只是重启后还没重新起人）。
				*/
				case "resumeTask": {
					const state = targetState();
					if (!state) return reject("NO_PLAN", "当前会话还没有执行计划：没有可继续的任务", sessionId);
					const task = state.plan.tasks.find((item) => item.id === action.taskId);
					if (!task) return reject("NOT_FOUND", `找不到任务 ${action.taskId}`, sessionId);
					if (task.status !== "paused") {
						const label = TASK_STATUS_LABELS[task.status] ?? task.status;
						return reject("BAD_REQUEST", `该任务没有处于暂停状态（任务 ${task.id} 当前为「${label}」）`, sessionId);
					}
					const candidate = state.taskPauses?.[task.id]?.from;
					const restored = candidate !== void 0 && candidate !== "paused" && !isTerminalTaskStatus(candidate) ? candidate : "ready";
					const at = now();
					const { [task.id]: _resumed, ...restPauses } = state.taskPauses ?? {};
					let next = withTask(state, task.id, (item) => ({
						...item,
						status: restored
					}));
					next = {
						...next,
						taskPauses: Object.keys(restPauses).length > 0 ? restPauses : void 0
					};
					next = withMessage(next, recordOf({
						from: "captain",
						to: "user",
						at,
						taskId: task.id,
						body: `已继续任务 ${task.id}`
					}));
					saveState(next);
					return accept(sessionId, [`已继续任务 ${task.id}（${TASK_STATUS_LABELS.paused} → ${TASK_STATUS_LABELS[restored]}）`, restored === "running" ? "已按原状态还原为运行中：成员若已不在，watcher 下一 tick 会判为已中断" : "等待下一轮派发推进"]);
				}
				/**
				* 改验收命令（r11 AC-26；r13 取代：允许面扩到 `done`）：空串拒绝并返回三条模板全文
				* （`emptyAcceptanceError` 单点生成，与工具入口 `tools.ts` 的整批拒绝是同一份文案）。
				*
				* 非 `done` 状态只改 `acceptance`：已落盘的 `evidence` 一字不动 —— 那是「上次门禁跑的是什么」
				* 的历史事实。`done` 改验收会改变「完成」的含义，所以**当场重跑门禁**：通过则保持 `done`
				* 并刷新证据，失败转 `rework`。状态写回仍走 `deps.applyReceipt`（done/rework 的唯一写点），
				* 不在这里长出第二条状态机路径。
				*/
				case "updateAcceptance": {
					const state = targetState();
					if (!state) return reject("NO_PLAN", "当前会话还没有执行计划：没有可改验收的任务", sessionId);
					const task = state.plan.tasks.find((item) => item.id === action.taskId);
					if (!task) return reject("NOT_FOUND", `找不到任务 ${action.taskId}`, sessionId);
					if (!taskActionAllowed("edit-acceptance", task.status)) return reject("BAD_REQUEST", taskActionDeniedText(task, "edit-acceptance"), sessionId);
					const acceptance = action.acceptance.trim();
					if (acceptance === "") return reject("BAD_REQUEST", emptyAcceptanceError([{
						id: task.id,
						title: task.title
					}]), sessionId);
					if (task.status !== "done") {
						saveState(withTask(state, task.id, (item) => ({
							...item,
							acceptance
						})));
						return accept(sessionId, [`任务 ${task.id} 的验收命令已更新（当前状态：${TASK_STATUS_LABELS[task.status]}）`]);
					}
					if (task.gateRetryAt !== void 0) {
						const waitMs = task.gateRetryAt - now();
						if (waitMs > 0) return reject("BAD_REQUEST", `门禁超时冷却中：任务 ${task.id} 约 ${Math.ceil(waitMs / 1e3)} 秒后才允许再次重跑验收（超时不判失败、不消耗返工次数）`, sessionId);
					}
					const settings = settingsOf();
					const gateTask = withTask(state, task.id, (item) => ({
						...item,
						acceptance
					})).plan.tasks.find((item) => item.id === task.id) ?? task;
					const gateContext = gateContextOf(sessionId);
					const priorGateTimeouts = task.gateTimeouts ?? 0;
					const gateAt = now();
					const gateTimeoutMs = escalatedGateTimeoutMsOf(deps.gate.timeoutMs ?? settings.gateTimeoutMs, priorGateTimeouts);
					let outcome;
					try {
						outcome = await enqueueGate(targetRunId ?? state.plan.runId, () => Promise.resolve(runGate(gateTask, {
							cwd: gateContext.cwd,
							artifactsDir: gateContext.artifactsDir,
							timeoutMs: gateTimeoutMs,
							now
						})));
					} catch (error) {
						return reject("BAD_REQUEST", `门禁重跑失败：${error instanceof Error ? error.message : String(error)}`, sessionId);
					}
					const latest = targetState();
					const latestTask = latest?.plan.tasks.find((item) => item.id === task.id);
					if (latest === null || latestTask === void 0 || latestTask.status !== "done" || latestTask.acceptance !== task.acceptance || latestTask.revisedAt !== task.revisedAt || latest.plan.status === "paused" || latest.plan.status === "terminated" || latest.plan.status === "cancelled" || latest.pause !== void 0 || latest.taskPauses?.[task.id] !== void 0) return accept(sessionId, [`任务 ${task.id} 的重跑门禁结果已丢弃（不覆盖新状态）：门禁等待期间任务或计划已变更（当前状态：${latestTask !== void 0 ? TASK_STATUS_LABELS[latestTask.status] ?? latestTask.status : "已删除"}）`]);
					const evidence = outcome.timedOut === true && outcome.evidence.timeout !== true ? {
						...outcome.evidence,
						timeout: true
					} : outcome.evidence;
					const gateVerdict = gateVerdictOf(evidence);
					const at = now();
					if (gateVerdict === "retry") {
						const streak = priorGateTimeouts + 1;
						const exhausted = gateTimeoutStreakExhausted(streak);
						let next = withTask(latest, task.id, (item) => {
							const patched = {
								...item,
								acceptance,
								status: exhausted ? "failed" : item.status,
								evidence,
								gateTimeouts: streak
							};
							delete patched.gateAttemptAt;
							delete patched.gatePrevStatus;
							delete patched.gateRetryAt;
							if (!exhausted) patched.gateRetryAt = at + GATE_RETRY_COOLDOWN_MS;
							return patched;
						});
						const noticeKey = `gate-timeout:${task.id}:${gateAt}`;
						const noticeBody = exhausted ? `【门禁超时】任务 ${task.id} 门禁连续超时 ${streak}/2 次（本次有效超时 ${gateTimeoutMs}ms）：超时被杀不是断言失败，已停止自动重跑并转人工处理；未消耗返工次数（attempts 不变）。请确认验收命令是否挂死或调大超时后人工重新回执。` : `【门禁超时】任务 ${task.id} 门禁超时（有效超时 ${gateTimeoutMs}ms）被终止：这是超时，不是断言失败；不消耗返工次数（attempts 不变），未判返工。任务已退回可重跑状态（连续超时 ${streak}/2 次，${Math.round(GATE_RETRY_COOLDOWN_MS / 1e3)} 秒冷却后可再次重跑验收）。`;
						if (!next.messages.some((message) => message.messageId === noticeKey)) {
							const noticeRecord = recordOf({
								from: "captain",
								to: "user",
								taskId: task.id,
								at,
								body: noticeBody
							});
							next = withMessage(next, {
								...noticeRecord,
								messageId: noticeKey
							});
						}
						const notices = [];
						if (exhausted) {
							next = releaseScopes(next, task.id, at);
							next = stampTaskTime(next, task.id, { endedAt: at });
							notices.push(`门禁超时（${gateTimeoutMs}ms）：${task.id} 连续 ${streak} 次超时，未判断言失败、未消耗返工次数；已停止自动重跑并转人工处理`);
						} else notices.push(`门禁超时（${gateTimeoutMs}ms）：${task.id} 不是断言失败、不消耗返工次数；已退回可重跑状态等待重跑（连续第 ${streak} 次，冷却 ${Math.round(GATE_RETRY_COOLDOWN_MS / 1e3)} 秒）`);
						saveState(next, exhausted ? "task-terminal" : "plan-saved");
						return accept(sessionId, notices);
					}
					if (gateVerdict === "unknown") {
						saveState(withTask(latest, task.id, (item) => {
							const patched = {
								...item,
								acceptance,
								evidence
							};
							delete patched.gateRetryAt;
							return patched;
						}));
						return accept(sessionId, [`门禁结果未知（退出码 ${evidence.exitCode} 且没有超时标记）：任务 ${task.id} 保持待人工确认，未判失败、不消耗返工次数；请人工核对证据/日志（命令：${evidence.command || "无"}）`]);
					}
					const passed = gateVerdict === "complete";
					const nextState = withTask(latest, task.id, (item) => {
						const patched = {
							...item,
							acceptance
						};
						delete patched.gateRetryAt;
						return patched;
					});
					saveState(deps.applyReceipt(nextState, task.id, {
						verdict: passed ? "done" : "rework",
						note: "已完成的任务改验收后重跑门禁",
						evidence
					}, at, settings.maxAttempts), "task-terminal");
					return accept(sessionId, [passed ? `门禁重跑通过（退出码 ${evidence.exitCode}）：任务 ${task.id} 保持已完成，证据已更新` : `门禁重跑未通过（退出码 ${evidence.exitCode}）：任务 ${task.id} 转返工`, `验收命令：${acceptance}`]);
				}
				case "message": {
					const state = targetState();
					if (!state) return runId !== void 0 ? reject("NOT_FOUND", runNotFoundText(runId), sessionId, void 0, runId) : reject("NO_PLAN", "当前会话还没有执行计划：没有可对话的成员", sessionId);
					const text = (action.text ?? "").trim();
					if (text === "") return reject("BAD_REQUEST", "消息内容不能为空", sessionId, void 0, runId);
					if (runId !== void 0 && action.taskId !== void 0 && !state.plan.tasks.some((task) => task.id === action.taskId)) return reject("NOT_FOUND", `找不到任务 ${action.taskId}（运行 ${runId} 里没有这个任务）`, sessionId, void 0, runId);
					if (runId !== void 0 && action.memberId !== void 0 && !state.bindings.some((item) => item.memberId === action.memberId)) return reject("NOT_FOUND", `找不到成员 ${action.memberId}（运行 ${runId} 里没有这个成员）`, sessionId, void 0, runId);
					const binding = bindingFor(state, action.taskId);
					const memberId = action.memberId ?? binding?.memberId;
					if (memberId === void 0) return reject("NOT_FOUND", action.taskId !== void 0 ? `任务 ${action.taskId} 还没有成员` : "缺少 memberId 或 taskId", sessionId, void 0, runId);
					const sent = await deps.sendMessage(memberId, text, state.plan.sessionId);
					if (!sent.ok) return reject(sent.code ?? "NOT_FOUND", sent.error ?? "直达消息发送失败", sessionId, void 0, runId);
					const targetTaskId = binding?.taskId ?? action.taskId;
					let next = withMessage(state, recordOf({
						from: "captain",
						to: binding?.name ?? memberId,
						toMemberId: memberId,
						taskId: targetTaskId,
						body: text,
						at: now()
					}));
					if (targetTaskId !== void 0) next = {
						...next,
						plan: {
							...next.plan,
							tasks: next.plan.tasks.map((task) => task.id === targetTaskId ? withoutSilentFinish(task) : task)
						}
					};
					saveState(next);
					return accept(sessionId, [`已发送给 ${binding?.name ?? memberId}`], runId);
				}
				case "resume": {
					const state = targetState();
					if (!state) return reject("NO_PLAN", "当前会话没有可恢复的运行", sessionId);
					if (action.taskId !== void 0 && !state.plan.tasks.some((task) => task.id === action.taskId)) return reject("NOT_FOUND", `找不到任务 ${action.taskId}`, sessionId);
					const outcome = await deps.resume(state);
					const notices = [];
					if (outcome.resumed > 0) notices.push(`已恢复 ${outcome.resumed} 个成员`);
					if (outcome.unchanged) notices.push("本次没有恢复任何成员：刚恢复过的 3 秒内不重复发送；成员已不在的任务标为「已中断」（不会自动新建，需重新派发）");
					else if (outcome.resumed === 0) notices.push("没有可恢复的成员（已完成的不重跑；成员已不在的标为「已中断」，不会自动新建）");
					return accept(sessionId, notices);
				}
				case "receipt": return reject("BAD_REQUEST", "回执必须通过回执分阶段入口执行", sessionId, void 0, runId);
				case "reviewTask": {
					const state = targetState();
					if (!state) return runId !== void 0 ? reject("NOT_FOUND", runNotFoundText(runId), sessionId, void 0, runId) : reject("NO_PLAN", "当前会话还没有执行计划", sessionId);
					const task = state.plan.tasks.find((item) => item.id === action.taskId);
					if (!task) return reject("NOT_FOUND", `找不到任务 ${action.taskId}`, sessionId, void 0, runId);
					if (task.status !== "review") return reject("BAD_REQUEST", `任务 ${action.taskId} 当前是「${TASK_STATUS_LABELS[task.status] ?? task.status}」，只有待验收（review）的任务能下验收结论`, sessionId, void 0, runId);
					const verdict = action.verdict;
					if (verdict !== "pass" && verdict !== "fail") return reject("BAD_REQUEST", "verdict 只接受 pass 或 fail", sessionId, void 0, runId);
					const reasons = (Array.isArray(action.reasons) ? action.reasons : []).map((item) => typeof item === "string" ? item.trim() : "").filter((item) => item !== "");
					const author = (task.memberId !== void 0 ? state.bindings.find((binding) => binding.memberId === task.memberId) : void 0) ?? bindingFor(state, task.id);
					if (caller?.memberId !== void 0 && (caller.memberId === task.memberId || author !== void 0 && author.memberId === caller.memberId)) return reject("BAD_REQUEST", `不能验自己写的任务：任务 ${action.taskId} 的成员就是调用方，请换一个角色/成员验收`, sessionId, void 0, runId);
					const at = now();
					const review = {
						verdict,
						at,
						by: (caller?.memberId === void 0 ? void 0 : state.bindings.find((binding) => binding.retired !== true && binding.memberId === caller.memberId))?.name ?? "user",
						reasons: reasons.length > 0 ? reasons : [verdict === "pass" ? "人工验收通过" : "人工验收未通过（未填理由）"]
					};
					let next = deps.applyReceipt(state, task.id, {
						verdict: verdict === "pass" ? "done" : "rework",
						note: reasons.join("；"),
						evidence: task.evidence
					}, at, settingsOf().maxAttempts);
					next = withTask(next, task.id, (item) => ({
						...item,
						review
					}));
					const after = next.plan.tasks.find((item) => item.id === task.id) ?? task;
					const notices = [verdict === "pass" ? `验收通过（${review.by}）：任务 ${task.id} 已完成` : `验收未通过（${review.by}）：任务 ${task.id} 已打回返工（第 ${attemptsOf(after)} 次）`];
					if (verdict === "fail") {
						const title = (task.title.split("\n")[0] ?? task.id).slice(0, 60);
						const text = [
							`验收未通过（打回返工）：任务 ${task.id}「${title}」需按以下必改项修改后再回报`,
							...review.reasons.map((item, index) => `${index + 1}. ${item}`),
							"",
							"改完照常走 auto_team_receipt 提交回执；门禁通过后仍会回到待验收。"
						].join("\n");
						if (author) {
							const sent = await deps.sendMessage(author.memberId, text, next.plan.sessionId);
							if (!sent.ok) notices.push(`返工要求回发失败：${sent.error ?? "未知原因"}`);
							next = withMessage(next, recordOf({
								from: "captain",
								to: author.name,
								toMemberId: author.memberId,
								taskId: task.id,
								body: text,
								at
							}));
						} else notices.push("该任务没有成员：返工要求只落在面板与日志里");
					}
					if (verdict === "pass") saveState(next, "task-terminal");
					else saveState(next);
					return accept(sessionId, notices, runId);
				}
				case "saveMemory": {
					const track = trackOf(action.track);
					if (!track) return reject("BAD_REQUEST", "track 必须是 public 或 project", sessionId);
					const name = safeMemoryName(action.name);
					if (name === null) return reject("BAD_REQUEST", "非法文件名：只允许单段名称（字母/数字/._-，自动补 .md）", sessionId);
					const location = resolvedMemoryLocation(sessionId);
					const written = writeMemory(track, name, action.body ?? "", location.roots);
					if (!written.ok) return reject("BAD_REQUEST", written.error, sessionId);
					return accept(sessionId, [`已保存 ${track}/${written.name}`]);
				}
				case "curateMemory": {
					const report = curateMemory({
						track: trackOf(action.track) ?? "project",
						roots: resolvedMemoryLocation(sessionId).roots,
						dryRun: action.dryRun !== false
					});
					if (!report.ok) return reject("BAD_REQUEST", report.warnings[0] ?? "整理失败", sessionId);
					return {
						...accept(sessionId, [curateSummaryOf(report)]),
						curation: report
					};
				}
				case "deleteMemory": {
					const track = trackOf(action.track);
					if (!track) return reject("BAD_REQUEST", "track 必须是 public 或 project", sessionId);
					const name = safeMemoryName(action.name);
					if (name === null) return reject("BAD_REQUEST", "非法文件名：只允许单段名称（字母/数字/._-，自动补 .md）", sessionId);
					const removed = deleteMemory(track, name, resolvedMemoryLocation(sessionId).roots);
					if (!removed.ok) return reject("NOT_FOUND", removed.error, sessionId);
					return accept(sessionId, [`已删除 ${track}/${name}`]);
				}
				case "saveRole": {
					const role = action.role;
					if (role !== void 0) {
						if (typeof role.id !== "string" || role.id.trim() === "" || typeof role.name !== "string" || role.name.trim() === "") return reject("BAD_REQUEST", "角色必须有非空的 id 与 name", sessionId);
					}
					const notices = [];
					if (action.skills !== void 0 && action.skills.length > 0) {
						const applied = applySkillMutations(action.skills);
						if (!applied.ok) return reject("BAD_REQUEST", applied.error, sessionId);
						notices.push(...applied.notices);
					}
					if (role !== void 0) {
						const saved = deps.roles.save(role);
						if (!saved.ok) return reject("BAD_REQUEST", saved.error, sessionId);
						notices.push(`已保存角色 ${saved.role.name}（${saved.role.id}）`);
					}
					if (notices.length === 0) return reject("BAD_REQUEST", "saveRole 需要角色或技能变更", sessionId);
					return accept(sessionId, notices);
				}
				case "deleteRole": {
					const roleId = typeof action.roleId === "string" ? action.roleId.trim() : "";
					if (roleId === "") return reject("BAD_REQUEST", "roleId 不能为空", sessionId);
					if (!deps.roles.get(roleId)) return reject("NOT_FOUND", `找不到角色 ${roleId}`, sessionId);
					const removed = deps.roles.remove(roleId);
					if (!removed.ok) return reject("BAD_REQUEST", removed.error, sessionId);
					return accept(sessionId, [`已删除角色 ${roleId}`]);
				}
				case "restoreDefaultRoles": {
					let outcome;
					try {
						outcome = deps.roles.restoreDefaults();
					} catch (error) {
						return reject("BAD_REQUEST", `恢复默认角色失败：${error instanceof Error ? error.message : String(error)}`, sessionId);
					}
					let restoredSkills = [];
					let skillsNote = "";
					if (deps.skills === void 0) skillsNote = "技能仓储未装配：本次只恢复了角色，内置技能未处理";
					else try {
						restoredSkills = deps.skills.restoreBuiltins().restored;
					} catch (error) {
						skillsNote = `内置技能恢复失败：${error instanceof Error ? error.message : String(error)}`;
					}
					const userSkills = (deps.skills?.list() ?? []).filter((skill) => skill.source !== "builtin").length;
					const customRoles = outcome.kept.length;
					const userSkillsText = userSkills === 0 ? "没有自建/导入/系统技能" : `你的 ${userSkills} 条自建/导入/系统技能`;
					const customRolesText = customRoles === 0 ? "没有自建角色" : `${customRoles} 个自建角色`;
					return accept(sessionId, [
						`已恢复 ${outcome.restored.length} 个内置角色（名称/描述/提示词/技能/模型全部回到内置值）`,
						skillsNote !== "" ? skillsNote : `已把 ${restoredSkills.length} 条内置技能恢复为出厂正文（已修改标记清除）`,
						`${userSkillsText}与${customRolesText}未受影响`
					]);
				}
				case "saveSettings": {
					if (deps.settingsRepo === void 0) return reject("BAD_REQUEST", "设置仓储未装配：本次运行无法保存设置", sessionId);
					const saved = deps.settingsRepo.save(action.settings);
					if (!saved.ok) return reject("BAD_REQUEST", saved.reason, sessionId);
					let callbackError = "";
					try {
						deps.onSettingsSaved?.(saved.settings);
					} catch (error) {
						callbackError = error instanceof Error ? error.message : String(error);
					}
					const notices = [`设置已保存：并发 ${saved.settings.concurrencyLimit}｜记忆预算 ${saved.settings.memoryBudget}｜停滞阈值 ${saved.settings.stallMs}ms｜返工上限 ${saved.settings.maxAttempts}｜门禁超时 ${saved.settings.gateTimeoutMs}ms`, `队长模型：${saved.settings.captainModel === void 0 ? "跟随会话默认" : `${saved.settings.captainModel.provider}/${saved.settings.captainModel.model}`}`];
					if (callbackError !== "") notices.push(`设置已落盘，但生效步骤失败：${callbackError}（重启宿主后生效）`);
					return accept(sessionId, notices);
				}
				default: return reject("BAD_REQUEST", `未知面板动作：${action.type ?? "undefined"}`, sessionId);
			}
		} catch (error) {
			return {
				snapshot: snapshot(sessionId),
				rejected: {
					code: "BAD_REQUEST",
					message: `面板动作失败：${error instanceof Error ? error.message : String(error)}`
				}
			};
		}
	}
	/**
	* r34：装配后预热一次成员名单 —— 面板第一帧快照是同步的，等不到那次读盘；
	* 预热失败只落成 unknown（历史行不填 liveMembers），下一次快照按 TTL 重试。
	*/
	if (deps.listMembers !== void 0) refreshMemberRoster();
	return {
		enabled(sessionId) {
			return flags[sessionId]?.enabled === true;
		},
		setEnabled(sessionId, enabled) {
			flags[sessionId] = {
				enabled,
				updatedAt: now()
			};
			persistFlags();
		},
		snapshot,
		act,
		revise: reviseRun,
		/**
		* r14 AC-1：同步预检（工具受理制的「先问能不能派」）。
		*
		* 纯函数式读一次状态，不产生任何副作用：既可以把回答原样写进工具返回值，
		* 也可以被面板在点按钮前拿来禁用 —— 两处结论必须一致，因为判据同源。
		*/
		precheckDispatch(sessionId, runId) {
			return admissionOf(sessionId, runId);
		},
		/**
		* r13 AC-21/AC-22：左栏项目库。装配在 `host/library.ts`（带缓存），这里只转派；
		* 未装配时返回空库 —— 空库是「没有数据」，不是「假装没有项目」（PRD 反模式）。
		*/
		library(query) {
			const view = deps.libraryView;
			if (typeof view === "function") return view(query);
			return {
				projects: [],
				global: { memories: [] }
			};
		},
		async readMemoryFile(track, name, workspace, sessionId) {
			const safe = safeMemoryName(name);
			if (safe === null) return { error: "非法文件名" };
			let roots;
			if (workspace !== void 0 && workspace.trim() !== "") {
				const requested = rootsFor(workspace);
				if (requested === null) return { error: `未授权的工作区：${workspace ?? ""}` };
				roots = requested;
			} else roots = resolvedMemoryLocation(sessionId).roots;
			const detail = readMemoryEntries(track, safe, roots);
			if (detail === null) return { error: `记忆文件不存在：${track}/${safe}` };
			return { data: {
				track,
				name: safe,
				body: detail.body,
				chars: detail.body.length,
				file: detail.file,
				entries: detail.parsed.entries.map(entryViewOf)
			} };
		},
		/**
		* r10 AC-17：技能正文（`GET /memory?track=skill&name=<id>` 的唯一实现）。
		*
		* 正文**按需读**：快照里只放 id/标题/描述，弹层打开时才读一次正文 ——
		* 12 条内置技能正文若全进快照，每次 2s 轮询都会多传几十 KB。
		*/
		async readSkillBody(id) {
			const repo = deps.skills;
			if (repo === void 0) return { error: "技能仓储未装配：无法读取技能正文" };
			const key = typeof id === "string" ? id.trim() : "";
			if (key === "") return { error: "技能 id 不能为空" };
			const read = repo.readBody(key);
			if (read.error !== void 0) return { error: read.error };
			return { data: {
				id: key,
				title: repo.get(key)?.title ?? key,
				body: read.data,
				chars: read.data.length
			} };
		},
		memoryFor(goal, sessionId) {
			const selected = selectMemoryEntries(goal, memoryOverview(resolvedMemoryLocation(sessionId).roots).entries, settingsOf().memoryBudget);
			return {
				text: selected.text,
				truncated: selected.truncated,
				chars: selected.chars
			};
		},
		remember(track, name, body, sessionId) {
			const written = writeMemory(track, name, (body ?? "").split("\n").slice(0, 20).join("\n"), resolvedMemoryLocation(sessionId).roots);
			if (!written.ok) return { error: written.error };
			return { data: { name: written.name } };
		},
		mutateMemory(track, drafts, sessionId) {
			return mutateMemoryEntries(track, resolvedMemoryLocation(sessionId).roots, drafts);
		},
		expandMemory(id, depth, sessionId) {
			const expander = deps.expander;
			if (expander === void 0) return { error: `记忆展开不可用：宿主未装配记忆目录（无法展开 ${id}）` };
			try {
				return { data: expander(id, depth, resolvedMemoryLocation(sessionId).roots) };
			} catch (error) {
				return { error: `记忆展开失败：${error instanceof Error ? error.message : String(error)}` };
			}
		}
	};
}
/** 整理报告的一行人类可读摘要（面板 notice 与工具返回值共用）。 */
function curateSummaryOf(report) {
	return `整理${report.dryRun ? "预演" : "已写入"}（${report.track}）：扫描 ${report.scannedFiles} 个旧文件，新增 ${report.added} 条，已存在 ${report.skippedExisting} 条，已满 ${report.skippedFull} 条`;
}
function trackOf(raw) {
	return raw === "public" || raw === "project" ? raw : null;
}
function firstLine(text) {
	const line = (text ?? "").split("\n")[0] ?? "";
	return line.length > 60 ? `${line.slice(0, 60)}…` : line;
}
function attemptsOf(task) {
	return typeof task.attempts === "number" ? task.attempts : 0;
}
/**
* r33：快照任务行。`awaitingReceipt` 由宿主现算（要结合 silentFinish 事实），
* 客户端只读不算 —— 否则每个客户端都要自己重推一遍「谁停了 / 有没有证据」。
*/
function panelTasksOf(state) {
	return (state?.plan.tasks ?? []).map(panelTaskViewOf);
}
function routeText(route) {
	if (!route) return "未声明";
	const effort = route.reasoningEffort ? ` #${route.reasoningEffort}` : "";
	return `${route.provider}/${route.model}${effort}`;
}
/** 编排层 skipped 的原因串 → 拒绝码（只认码表里的 10 个，其余当提示）。 */
function asRejectionCode(raw) {
	switch (raw) {
		case "NOT_ENABLED":
		case "NO_PLAN":
		case "PLAN_ALREADY_DISPATCHED":
		case "ROLE_UNAVAILABLE":
		case "MODEL_UNRESOLVABLE":
		case "ROUTE_DRIFT":
		case "CONCURRENCY_FULL":
		case "NOT_FOUND":
		case "NO_CALLER":
		case "BAD_REQUEST": return raw;
		default: return null;
	}
}
function uniqueCodes(raws) {
	const codes = [];
	for (const raw of raws) {
		const code = asRejectionCode(raw);
		if (code !== null && !codes.includes(code)) codes.push(code);
	}
	return codes;
}
/**
* 派发跳过码 → 面板人话（dispatch 动作的 notices 唯一翻译口）。
*
* 导出供单测逐条锁文案：新增拒绝码时 default 会把英文码原样丢给用户，r64 的
* `DELIVERY_FAILED` 就是这么漏出去的。
*/
function skipText(reason) {
	switch (reason) {
		case "CONCURRENCY_FULL": return "并发已满，等运行中的任务结束再派发";
		case "ROLE_UNAVAILABLE": return "角色不存在：先在角色页创建该角色（不会猜一个角色顶上）";
		case "MODEL_UNRESOLVABLE": return "角色指定的模型不可用：先修正 provider/model（不会静默回退到队长模型）";
		case "ROUTE_DRIFT": return "实际模型与角色声明不一致：请核对模型路由";
		case "ALREADY_RUNNING": return "成员已在运行（幂等，不重复起人）";
		case "DELIVERY_FAILED": return "续跑消息未送达，下一轮重试（任务保持原状态）";
		default: return reason;
	}
}
/** 角色模型路由的逐字展示（AC-22：不许省略、不许改写成别名）。 */
function describeRoute(role) {
	if (!role?.model) return "会话默认";
	const effort = role.model.reasoningEffort ? ` #${role.model.reasoningEffort}` : "";
	return `${role.model.provider}/${role.model.model}${effort}`;
}
/**
* 任务状态 / 宿主成员状态 → 面板成员态（**唯一映射表**，watcher 复用，组件里禁止再写一份**）。
* 宿主 4 态：running / inactive / provisioning / failed。
*
* r21 AC-4：`cancelled` / `stopped` / `stopping` / `waiting` 是新增的真实语义，
* 不允许被 default 吞成 `idle`（"看不出任务停了"正是这条要修的 bug）。
*/
function toMemberStatus(status) {
	switch (status) {
		case "running":
		case "gate": return "running";
		case "idle":
		case "provisioning": return "idle";
		case "blocked": return "blocked";
		case "rework": return "rework";
		case "done": return "done";
		case "failed": return "failed";
		case "inactive":
		case "interrupted": return "interrupted";
		case "cancelled": return "cancelled";
		case "stopped": return "stopped";
		case "stopping": return "stopping";
		case "waiting": return "waiting";
		default: return "idle";
	}
}
// src/host/adapters.ts
/**
* 从一个宿主 Agent 上读**会话工作区**（宿主形状的唯一翻译点）。
*
* 为什么是 `session.header.cwd` 而不是进程 cwd：插件 `apply()` 只在宿主启动时执行一次，
* 那时进程 cwd 是宿主 profile 目录（真机 `~/.dsh/profiles/desktop`），与用户当前打开的仓库无关。
* 会话自己的根目录挂在 `agent.session.header.cwd` 上（同宿主 `dsh-plugin-teamflow` 的
* `workspaceScopeOf(agent)` 实测用法），门禁每次执行时按 sessionId 现取即可。
*
* 宽容读取：形状没核到就返回 undefined，由调用方回退到装配 workspace（旧行为），不抛错。
*/
function sessionWorkspaceOf(agent) {
	const cwd = (agent?.session)?.header?.cwd;
	return typeof cwd === "string" && cwd.trim() !== "" ? cwd : void 0;
}
/**
* 读宿主**工作区注册表**（r19：左栏项目名真源的唯一入口）。
*
* 为什么需要：run 落盘时记录的 `project` 在桌面宿主里可能是 profile 目录
* （`~/.dsh/profiles/desktop`），按 basename 展示就是 `desktop`；用户自己的命名
* （`nengtan` / `tuoluojiang`）只存在宿主的 workspaceRegistry 里。`sessionIds` 还能把
* 老 run（project 写歪的）按会话 id 映射回真实工作区。
*
* 纪律（与 `readModelCatalog` 同族）：
*  1. **绝不抛**：服务缺失 / `list()` 抛错 / 返回非数组 → 返回 `[]`，调用方退回旧行为；
*  2. 逐项容错：实体可能是 getter 对象，单个字段读抛出只跳过该字段（even getter may throw）；
*  3. 只保留 `path` 非空字符串的条目 —— 没有路径的实体无法分桶，收进去只会制造假项目。
*  4. 用 `readServiceQuietly` 而不是 `optionalService`：项目列表（以及记忆白名单）每次装配都会
*     读一次，宿主要真没有这个服务，`optionalService` 会按 5s 缓存周期反复刷 warn
*     （同 `readSessionTokenUsage` 的理由；wire 回归里「装配不应有告警」就是这条）。
*/
function readWorkspaces(ctx) {
	const registry = readServiceQuietly(ctx, "workspaceRegistry");
	if (registry === void 0 || typeof registry.list !== "function") return [];
	let raw;
	try {
		raw = registry.list.call(registry);
	} catch {
		return [];
	}
	if (!Array.isArray(raw)) return [];
	const out = [];
	for (const item of raw) {
		if (!isRecord(item)) continue;
		let path;
		let title;
		let id;
		let sessionIds;
		try {
			path = item.path;
			title = item.title;
			id = item.id;
			sessionIds = item.sessionIds;
		} catch {
			continue;
		}
		if (typeof path !== "string") continue;
		const pathText = path.trim();
		if (pathText === "") continue;
		const entry = {
			path: pathText,
			sessionIds: []
		};
		if (typeof id === "string" && id.trim() !== "") entry.id = id.trim();
		if (typeof title === "string" && title.trim() !== "") entry.title = title.trim();
		if (Array.isArray(sessionIds)) {
			const seen = /* @__PURE__ */ new Set();
			for (const value of sessionIds) {
				if (typeof value !== "string") continue;
				const sessionId = value.trim();
				if (sessionId === "" || seen.has(sessionId)) continue;
				seen.add(sessionId);
				entry.sessionIds.push(sessionId);
			}
		}
		out.push(entry);
	}
	return out;
}
/**
* 读一个**可选**服务：唯一入口，只走 `ctx.get`（纪律 §2/§3）。
*
* 三种降级路径各自 warn 并返回 undefined，**任何一条都不许回退裸读**：
*  - ctx 没有 get（旧宿主 / 手搓 fake ctx）→ 按缺失处理；
*  - 宿主没注册该服务（get 返回 undefined/null）→ 按缺失处理；
*  - get 抛错（服务加载失败等）→ 按缺失处理，异常不出本函数。
* 调用方拿到 undefined 后各自降级（不注册路由 / 不带模型覆盖 / 跳过预校验）。
*/
function optionalService(ctx, name) {
	const getter = ctx.get;
	if (typeof getter !== "function") {
		ctx.logger?.warn?.(`[auto-team] 宿主 ctx 缺少 get()，可选服务 ${name} 按缺失降级`);
		return;
	}
	try {
		const service = getter.call(ctx, name);
		if (service === void 0 || service === null) {
			ctx.logger?.warn?.(`[auto-team] 宿主未提供可选服务 ${name}，相关功能降级`);
			return;
		}
		return service;
	} catch (error) {
		ctx.logger?.warn?.(`[auto-team] 读取可选服务 ${name} 失败（${messageOf$2(error)}），按缺失降级`);
		return;
	}
}
/**
* 静默读一个服务：与 `optionalService` 同源，但**不 warn**。
*
* 用在「此刻缺失是正常时序」的地方（启动早期 webServer 尚未激活、随后由 `ctx.inject`
* 等它就绪）。用 `optionalService` 会让正常启动刷一条「相关功能降级」的假告警。
*/
function readServiceQuietly(ctx, name) {
	const getter = ctx.get;
	if (typeof getter !== "function") return void 0;
	try {
		return getter.call(ctx, name) ?? void 0;
	} catch {
		return;
	}
}
/**
* 读某个成员会话在宿主**会话投影**里的累计 token 用量（r17）。
*
* 为什么走投影而不是事件：真机 `session/event` 从未投递到插件（r13 的用量账一直是空的，
* 而成员会话日志里 assistant/message 明明带 usage）；宿主核心插件 `dsh-token-meter` 注册的
* `tokenUsage` 投影会从会话日志回放，`stateOf(session,'tokenUsage').totals` 就是权威累计值。
*
* 三条纪律（与 `readModelCatalog` 同族）：
*  1. **绝不抛**：服务缺失、会话已卸载、字段缺失、回放异常一律 `undefined`，由调用方保持
*     已落盘的历史值；「读不到」不许降级成 0。
*  2. **`calls` 不填**：宿主投影没有调用次数计数器，伪造次数比显示「不可得」更糟。
*     调用次数由 `readSessionCallCount` 单独提供（成员会话 `assistant/message` 事件计数，
*     与 token 用量取自同一批事件；bridge 把两者合成同一个 `TokenTotals`）。
*  3. 用 `readServiceQuietly` 而不是 `optionalService`：本函数在每次快照前都会被调用，
*     服务真缺失时 `optionalService` 会每 2 秒刷一条 warn，把日志淹掉。
*/
function readSessionTokenUsage(ctx, sessionId) {
	const session = sessionOf$1(ctx, sessionId);
	if (session === void 0) return void 0;
	const projections = readServiceQuietly(ctx, "sessionProjections");
	if (projections === void 0 || typeof projections.stateOf !== "function") return void 0;
	for (const key of USAGE_PROJECTION_KEYS) try {
		const totals = projectionTotalsOf(projections.stateOf.call(projections, session, key));
		if (totals !== void 0) return totals;
	} catch {}
}
/**
* 宿主 `Agent` 上挂的真 `Session`（`agent.session`）；拿不到返回 `undefined`。
*
* 为什么必须是真 Session：token 投影与事件计数都从 `session.snapshotEvents()` 回放，伪造壳
* 只能读出空数据 —— 那比「不可得」更糟（看起来像 0）。
*/
function sessionOf$1(ctx, sessionId) {
	if (typeof sessionId !== "string" || sessionId === "") return void 0;
	let session;
	try {
		session = (ctx.agents?.get?.(sessionId))?.session;
	} catch {
		return;
	}
	return isRecord(session) ? session : void 0;
}
/**
* 读某个成员会话**自己**的模型调用次数（r20）。
*
* 口径：一次模型调用 = 一条 `assistant/message` 事件（`docs/teamflow/2026-11-05-token-usage.md`
* 的既定定义；r17 的 `countCall` 也是同一口径）。真机会话日志里 `assistant/message` 与
* `step/end` 条数在已完成的轮次上相等，但空回复/被取消的 step 只在 `assistant/message` 上
* 有落地 —— 面板的「调用次数」与 token 用量必须取自同一批事件，否则两个指标会互相矛盾。
*
* 三条纪律：
*  1. **只数自己的事件**：从 `inheritedEventCount` 之后数，fork/续聊不把父会话的调用算进来；
*  2. **绝不抛**：会话未加载、日志不可读 → `undefined`（调用方保留已落盘的历史值）；
*  3. 会话可读但一条都没有 → `0` 是**真实计数**，不是补 0。
*
* 走 `snapshotEvents`（宿主公开读口）而不是 `ownEvents()`（同样标 deprecated 但会自建数组）；
* 旧宿主没有该方法时退化为公开的 `session.log` 数组切片（同 `inheritedEventCount` 语义）。
*/
function readSessionCallCount(ctx, sessionId) {
	const session = sessionOf$1(ctx, sessionId);
	if (session === void 0) return void 0;
	const from = nonNegativeNumber(session.inheritedEventCount) ?? 0;
	let events;
	try {
		if (typeof session.snapshotEvents === "function") events = session.snapshotEvents.call(session, from);
		else if (Array.isArray(session.log)) events = session.log.slice(from);
	} catch {
		return;
	}
	if (!Array.isArray(events)) return void 0;
	let calls = 0;
	for (const event of events) if (isRecord(event) && event.type === "assistant/message") calls += 1;
	return calls;
}
/** 用量投影的读取顺序：宿主核心口径优先，第三方 `dsh-cost-meter` 兜底。 */
const USAGE_PROJECTION_KEYS = ["tokenUsage", "costUsage"];
function nonNegativeNumber(value) {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : void 0;
}
/**
* 把投影 state 的 buckets 收敛成 `TokenTotals`（读法宽松：`totals` / `buckets` / state 本体）。
*
* `tokenUsage` 的字段名已核（`uncachedInputTokens` / `outputTokens` / `cacheReadTokens` /
* `cacheWriteTokens`）；`costUsage` 是第三方插件兜底、真实形状**未核**，所以同时接受短名别名
* （`inputTokens` / `input` …）。认不出任何数字就返回 `undefined` —— 宁可「不可得」，不可补 0。
*
* `total` 口径与 `team/usage.ts` 的 `tokenTotalsOf` 一致：未命中缓存输入 + 命中缓存输入 + 输出。
*/
function projectionTotalsOf(state) {
	if (!isRecord(state)) return void 0;
	const buckets = isRecord(state.totals) ? state.totals : isRecord(state.buckets) ? state.buckets : state;
	const input = nonNegativeNumber(buckets.uncachedInputTokens) ?? nonNegativeNumber(buckets.inputTokens) ?? nonNegativeNumber(buckets.input);
	const output = nonNegativeNumber(buckets.outputTokens) ?? nonNegativeNumber(buckets.output);
	const cacheRead = nonNegativeNumber(buckets.cacheReadTokens) ?? nonNegativeNumber(buckets.cacheRead);
	const cacheWrite = nonNegativeNumber(buckets.cacheWriteTokens) ?? nonNegativeNumber(buckets.cacheWrite);
	if (input === void 0 && output === void 0 && cacheRead === void 0 && cacheWrite === void 0) return;
	const totals = { total: (input ?? 0) + (cacheRead ?? 0) + (output ?? 0) };
	if (input !== void 0) totals.input = input;
	if (output !== void 0) totals.output = output;
	if (cacheRead !== void 0) totals.cacheRead = cacheRead;
	if (cacheWrite !== void 0) totals.cacheWrite = cacheWrite;
	return totals;
}
/**
* 订阅宿主事件 —— **唯一入口**（r13 真机事故后收口）。
*
* 为什么不能直接 `ctx.on(...)`：cordis 派发时按作用域过滤监听器
* （`hook.global || !filter || filter.call(thisArg, hook.ctx)`），插件自己的 ctx 是 root 的
* 兄弟分支，会话/工具作用域的事件过滤后**一条都送不到**。2026-11-04 真机实测：成员确实在跑、
* 会话日志里 assistant/message 带着 usage，而 run JSON 里 `usage`/`routeAudits`/`progress`/
* `triggers` 全空 —— 单测的 fake ctx 不实现过滤，所以一直绿。
*
* 修法：统一在本插件自己的 ctx 上用 `ctx.on(event, listener, { global: true })` 注册 ——
* `global: true` 让 cordis 的 dispatch 跳过作用域过滤。Cordis 4.2.0（DSH 0.3.0-rc.2）起
* 插件 ctx 读 `root` 直接抛 `cannot get property "root" without inject`，不要再去拿 root。
* 宿主不接受第三参（老版本）时退回两参普通订阅（至少与旧行为等价，不会更差）。
*/
function subscribeHostEvent(ctx, event, listener) {
	const on = ctx.on;
	if (typeof on !== "function") return;
	try {
		return on.call(ctx, event, listener, { global: true });
	} catch (error) {
		try {
			return on.call(ctx, event, listener);
		} catch {
			throw error;
		}
	}
}
/**
* r10 AC-16：读一次宿主的模型清单（**唯一的 llm 清单读口**，缓存与 TTL 在 model-catalog.ts）。
*
* 三条纪律：
*  1. **绝不抛**：任何缺失/形状不符/调用异常都收敛成 `{ groups: [], failures: [], reason }`。
*     快照侧是同步 API，一次未捕获的 reject 会让整个面板轮询卡死（比没有清单严重得多）。
*  2. **逐层宽松归一**：宿主返回 `string[]` / `{ id, name }[]` / `{ models: [...] }` /
*     `{ data: [...] }` 都接受 —— 真实形状尚未实测（见 HostContext.llm 的 [未核] 注记）。
*  3. **单 provider 失败不整体失败**：某provider 的 `listModels` 抛错就把它的名字记进
*     `failures`，其余 provider 照常显示（面板会把这句写进 reason）。
*/
async function readModelCatalog(ctx) {
	const missing = {
		groups: [],
		failures: [],
		reason: "宿主未提供模型清单（llm 服务不可用）"
	};
	const llm = optionalService(ctx, "llm");
	if (llm === void 0 || typeof llm.listProviders !== "function") return missing;
	let providersRaw;
	try {
		providersRaw = llm.listProviders();
	} catch (error) {
		return {
			groups: [],
			failures: [],
			reason: `宿主模型清单读取失败：${messageOf$2(error)}`
		};
	}
	const providers = normalizeCatalogEntries(providersRaw);
	if (providers.length === 0) return {
		groups: [],
		failures: [],
		reason: "宿主未提供模型清单（llm 服务没有列出任何 provider）"
	};
	const listModels = llm.listModels;
	const settled = await Promise.all(providers.map(async (provider) => {
		if (typeof listModels !== "function") return {
			provider,
			models: [],
			message: "宿主不支持 listModels"
		};
		try {
			return {
				provider,
				models: normalizeCatalogEntries(await listModels.call(llm, provider.id)),
				message: void 0
			};
		} catch (error) {
			return {
				provider,
				models: [],
				message: messageOf$2(error)
			};
		}
	}));
	const groups = [];
	const failures = [];
	for (const item of settled) {
		if (item.models.length > 0) {
			groups.push({
				id: item.provider.id,
				name: item.provider.name,
				models: item.models.map((model) => ({
					id: model.id,
					name: model.name
				}))
			});
			continue;
		}
		failures.push({
			id: item.provider.id,
			name: item.provider.name,
			message: item.message ?? "未列出任何模型"
		});
	}
	return {
		groups,
		failures
	};
}
/** 把宿主五花八门的清单返回值压成 `{ id, name }[]`（`string[]` 也接受，name 缺省取 id）。 */
function normalizeCatalogEntries(raw) {
	const list = Array.isArray(raw) ? raw : isRecord(raw) && Array.isArray(raw.models) ? raw.models : isRecord(raw) && Array.isArray(raw.data) ? raw.data : isRecord(raw) && Array.isArray(raw.items) ? raw.items : isRecord(raw) && Array.isArray(raw.providers) ? raw.providers : [];
	const entries = [];
	for (const item of list) {
		if (typeof item === "string") {
			if (item !== "") entries.push({
				id: item,
				name: item
			});
			continue;
		}
		if (!isRecord(item)) continue;
		const id = typeof item.id === "string" ? item.id : typeof item.name === "string" ? item.name : "";
		if (id === "") continue;
		const name = typeof item.name === "string" && item.name !== "" ? item.name : id;
		entries.push({
			id,
			name
		});
	}
	return entries;
}
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
/**
* 把工具返回值整理成「lossless JSON」：宿主会拒收含 `undefined` 值的返回
* （实测原文 `tool "auto_team_status" returned invalid output: value is not lossless JSON`，
* 因为 `JSON.stringify` 会把 undefined 键丢掉，宿主据此判定有信息损失）。
*
* r12 真机事故：`auto_team_status` 在「还没计划」时返回 `runId/planStatus/plannedAt = undefined`，
* 任务未派发时 `memberId`、无门禁证据时 `evidence` 也是 undefined —— 于是**只要还没有计划，
* 队长就查不了状态**；单测全绿是因为没人按宿主口径校验「返回值可无损序列化」。
*
* 收口放在 `execute` 这一处（8 个工具共用），比逐个工具手改更难漏。语义：
* 对象里值为 undefined/函数/Symbol 的键**丢掉**；数组里这类元素换 null（保住位置）；
* NaN/Infinity 换 null；bigint 转字符串；循环引用换 null。
*/
function losslessJson(value, seen = /* @__PURE__ */ new WeakSet()) {
	if (value === void 0 || typeof value === "function" || typeof value === "symbol") return void 0;
	if (typeof value === "number") return Number.isFinite(value) ? value : null;
	if (typeof value === "bigint") return value.toString();
	if (value === null || typeof value !== "object") return value;
	if (seen.has(value)) return null;
	seen.add(value);
	if (Array.isArray(value)) return value.map((item) => {
		const next = losslessJson(item, seen);
		return next === void 0 ? null : next;
	});
	const out = {};
	for (const [key, item] of Object.entries(value)) {
		const next = losslessJson(item, seen);
		if (next !== void 0) out[key] = next;
	}
	return out;
}
/**
* [已核] ToolDefinition = ToolSchema & { output: ToolOutputDefinition, execute(args, exec) }
*   ToolSchema        = { name, description, parameters }
*   ToolOutputDefinition = { schema: JsonSchemaNode, render(args, value): ContentBlock[] }
* 缺 `output` 会让宿主在 register 或首次调用时报错，因此这里必须补齐。
* `execute` 统一过 `losslessJson`（见上，r12 真机事故）。
*/
function toHostToolDefinition(spec) {
	return {
		name: spec.name,
		description: spec.description,
		parameters: spec.parameters,
		output: {
			schema: spec.outputSchema ?? { type: "object" },
			render: (_args, value) => [{
				type: "text",
				text: typeof value === "string" ? value : JSON.stringify(value ?? null)
			}]
		},
		execute: async (args, meta) => losslessJson(await spec.handler(args, meta))
	};
}
/** 注册一个工具；宿主缺 tools 服务时静默跳过并 warn（不得抛错，AC-9）。 */
function registerTool(ctx, spec) {
	const sink = ctx.tools;
	if (!sink?.register) {
		ctx.logger?.warn?.(`[auto-team] 宿主未提供 tools 服务，跳过工具注册：${spec.name}`);
		return false;
	}
	try {
		sink.register(toHostToolDefinition(spec));
		return true;
	} catch (error) {
		ctx.logger?.warn?.(`[auto-team] 工具注册失败：${spec.name}（${messageOf$2(error)}）`);
		return false;
	}
}
/** [已核] PromptSection 用 `text`（string | (context) => string），不是 render/content。 */
function registerPromptSection(ctx, section) {
	const sink = ctx.systemPrompt;
	if (!sink?.section) {
		ctx.logger?.warn?.("[auto-team] 宿主未提供 systemPrompt 服务，跳过队长段落注入");
		return false;
	}
	try {
		sink.section({
			name: section.name,
			order: section.order,
			interpolate: false,
			text: () => typeof section.content === "function" ? section.content() : section.content
		});
		return true;
	} catch (error) {
		ctx.logger?.warn?.(`[auto-team] 队长提示词段落注入失败（${messageOf$2(error)}）`);
		return false;
	}
}
/**
* 面板前缀路由的准入判定（r43 真机实证）。
*
* 背景：宿主自己的 `GET /api/session` 无 cookie 返回 401，而我们的前缀路由
* `/api/auto-team/*` 无 cookie 返回 200 —— `webServer.register({kind:'prefix'})`
* 绕过了宿主的访问检查。修法是每请求调一次宿主自己的判定，不自己发明鉴权。
*
* 三条纪律：
*  1. **每次现读**服务（`readServiceQuietly`），不在构造期快照：宿主可能在 `apply` 之后才激活。
*  2. 服务或方法读不到 / 调用抛错 → 返回 `undefined` 放行（旧行为），绝不让面板整体不可用。
*  3. 该降级只 warn **一次**（模块级去重），否则每个请求刷一行日志。
*/
let warnedNoConnection = false;
/** 该告警每次进程只打一次（模块级去重）。 */
function warnNoConnectionOnce(ctx, detail) {
	if (warnedNoConnection) return;
	warnedNoConnection = true;
	const suffix = detail === void 0 ? "" : `（${detail}）`;
	ctx.logger?.warn?.(`[auto-team] 宿主未提供 connection.requestRejection${suffix}，面板接口按旧行为放行`);
}
/**
* 问宿主：这次请求该不该拒。返回 `403` / `401` / `undefined`（放行）三者之一。
*
* 语义来自宿主 `HostConnectionService.requestRejection(request)`：
*  `403` Host/Origin 不可信；`401` 无认证 Peer；`undefined` 通过。
* 非数字的返回值（宿主换了实现）一律按放行处理，不猜。
*/
function refusalOf(ctx, req) {
	const connection = readServiceQuietly(ctx, "connection");
	const refuse = connection?.requestRejection;
	if (typeof refuse !== "function") {
		warnNoConnectionOnce(ctx);
		return;
	}
	try {
		const verdict = refuse.call(connection, req);
		return typeof verdict === "number" ? verdict : void 0;
	} catch (error) {
		warnNoConnectionOnce(ctx, messageOf$2(error));
		return;
	}
}
/**
* 把全部内部路由挂到宿主：单条 prefix 路由 + 自己写 res。
* 任一路由抛错都必须转成 500 JSON，绝不能把异常抛回宿主 HTTP 栈。
*
* 时序（真机实测 2026-11-01，r6 的 404 根因）：宿主启动早期 `webServer` **尚未激活**，
* `ctx.get('webServer')` 返回 undefined —— 早先的实现只试这一次就 `return false`，
* 结果是路由一条也没注册，面板「刷新」永远拿到 404 `not found`，而宿主日志里没有告警
* （可选服务 warn 走的是 logger，启动早期也可能还没接上）。
* 现在的顺序：① 先试一次立即注册（服务已就绪的宿主一次性成功）；
* ② 拿不到就 `ctx.inject(['webServer'], cb)` 等它就绪再注册；③ 都没有（非 web 宿主）才 false。
*/
function registerHttpRoutes(ctx, routes, prefix = BRIDGE_ROUTE) {
	const install = (sink) => {
		if (!sink?.register) return false;
		try {
			sink.register({
				kind: "prefix",
				path: prefix,
				handler: async (req, res) => {
					const url = typeof req.url === "string" ? req.url : "";
					const pathname = url.includes("?") ? url.slice(0, url.indexOf("?")) : url;
					const method = (req.method ?? "GET").toUpperCase();
					const refusal = refusalOf(ctx, req);
					if (refusal !== void 0) {
						res.statusCode = refusal;
						res.end(refusal === 401 ? "unauthorized" : "forbidden");
						return;
					}
					const route = routes.find((item) => item.method === method && item.path === pathname);
					const reply = (status, payload) => {
						res.statusCode = status;
						res.setHeader("content-type", "application/json; charset=utf-8");
						res.end(JSON.stringify(payload));
					};
					if (!route) {
						reply(404, { error: `未知面板接口：${method} ${pathname}` });
						return;
					}
					try {
						const body = await readJson(req);
						const result = await route.handle({
							method,
							pathname,
							url,
							json: async () => body
						});
						const failure = result?.error;
						const failureCode = failure !== null && typeof failure === "object" ? failure.code : void 0;
						if (failureCode === "NOT_FOUND") reply(404, result ?? {});
						else if (failureCode === "BAD_REQUEST") reply(400, result ?? {});
						else reply(200, result ?? {});
					} catch (error) {
						const message = error instanceof Error ? error.message : String(error);
						ctx.logger?.warn?.(`[auto-team] 面板接口失败：${method} ${pathname} → ${message}`);
						reply(500, { error: message });
					}
				}
			});
			return true;
		} catch (error) {
			ctx.logger?.warn?.(`[auto-team] 面板路由注册失败（${messageOf$2(error)}）`);
			return false;
		}
	};
	if (install(readServiceQuietly(ctx, "webServer"))) return true;
	if (typeof ctx.inject !== "function") return false;
	try {
		ctx.inject(["webServer"], (scope) => {
			const late = scope?.webServer ?? readServiceQuietly(ctx, "webServer");
			if (!install(late)) ctx.logger?.warn?.("[auto-team] webServer 就绪后仍无法注册面板路由，面板将显示接口不可用");
		});
		return true;
	} catch (error) {
		ctx.logger?.warn?.(`[auto-team] 等待 webServer 就绪失败（${messageOf$2(error)}）`);
		return false;
	}
}
/** 读请求体并解析 JSON；空体返回 undefined（GET 场景）。 */
function readJson(req) {
	return new Promise((resolve, reject) => {
		const chunks = [];
		req.on("data", (chunk) => chunks.push(chunk));
		req.on("error", reject);
		req.on("end", () => {
			const text = chunks.map((chunk) => typeof chunk === "string" ? chunk : String(chunk)).join("");
			if (text.trim() === "") return resolve(void 0);
			try {
				resolve(JSON.parse(text));
			} catch (error) {
				reject(/* @__PURE__ */ new Error(`请求体不是合法 JSON：${error instanceof Error ? error.message : String(error)}`));
			}
		});
	});
}
/**
* [已核] agentTeams 的 caller 参数：必须是「当前活跃 Agent」。工具在 Agent 的异步链里执行，
* 因此 ctx.agents.currentInitiator() 就是队长本身。拿不到时不给假 agent（宿主会拒绝或越权）。
*/
function resolveCaller(ctx) {
	try {
		const initiator = ctx.agents?.currentInitiator?.();
		if (initiator && typeof initiator.id === "string") return initiator;
	} catch {}
	try {
		const required = ctx.agents?.requireInitiator?.();
		if (required && typeof required.id === "string") return required;
	} catch {}
}
const REASONING_EFFORTS = /* @__PURE__ */ new Set([
	"low",
	"medium",
	"high"
]);
/** 非空字符串才视为有效值：空串/非字符串一律当「没填」，绝不补猜。 */
function nonEmptyStringOf(value) {
	return typeof value === "string" && value !== "" ? value : void 0;
}
function reasoningEffortOf(value) {
	return typeof value === "string" && REASONING_EFFORTS.has(value) ? value : void 0;
}
/**
* 读某个会话**当前真实**的模型路由（r27）。
*
* 会话默认是 per-session 的：队长会话把它写在 `requestHeader.config`
* （`agentDefaultModel.currentSelection()` 只是「新建 agent 的全局默认」，不是这个会话的选择）。
* 因此路由必须从会话本身读，且只认完整的一对 provider/model：
*
*  - 读不到（无 session / 无 requestHeader / 非对象 config）→ `undefined`；
*  - provider 或 model 任一缺失/为空 → `undefined`（**禁止半截路由**：只带 provider 会让宿主
*    拼出「全局 provider + 父会话 model」的混合路由，正是 r27 要修的事故）；
*  - `reasoningEffort` 只接受宿主的三个合法枚举值，其余忽略；
*  - 全程不抛：任何异常都退化成「这次读不到」，由调用方回退或保持 unverified。
*/
/**
* 宿主是否具备「按会话读路由」的能力（r27）。
*
* 老宿主没有 `ctx.agents.get`：此时任何会话都读不到 `requestHeader.config`，复用闸门必须整体
* 视为不可用（继续按旧行为复用），而不是把每个成员都判成「路由不一致」后无限新建成员。
*/
function canReadSessionRoute(ctx) {
	return typeof ctx.agents?.get === "function";
}
function readSessionRoute(ctx, sessionId) {
	const session = sessionOf$1(ctx, sessionId);
	if (session === void 0) return void 0;
	let header;
	try {
		header = typeof session.requestHeader === "function" ? session.requestHeader.call(session) : void 0;
	} catch {
		return;
	}
	const config = isRecord(header) && isRecord(header.config) ? header.config : void 0;
	if (config === void 0) return void 0;
	const provider = nonEmptyStringOf(config.provider);
	const model = nonEmptyStringOf(config.model);
	if (provider === void 0 || model === void 0) return void 0;
	const reasoningEffort = reasoningEffortOf(config.reasoningEffort);
	return {
		provider,
		model,
		...reasoningEffort === void 0 ? {} : { reasoningEffort }
	};
}
/** 当前活跃队长会话的真实路由（`resolveCaller` → {@link readSessionRoute}）；读不到 undefined。 */
function readCallerRoute(ctx) {
	const caller = resolveCaller(ctx);
	if (caller === void 0) return void 0;
	return readSessionRoute(ctx, caller.id);
}
const NO_CALLER = "当前没有活跃的队长会话：agentTeams 需要以 Agent 身份调用，请在会话内使用本工具。";
/**
* spawn 请求里 `provider` 的默认值：**subagent provider 名**（不是 LLM provider）。
*
* 本机 `subagents.list()` 实测只有 `spawn`（宿主内置的 fresh-context 子会话实现），
* `spawn_teammate` 工具自己统计到的成员 `provider` 也是它。读不到注册表时退回它，
* 由宿主给出明确报错（r12 事故：这里曾填 LLM provider，派发 100% 失败）。
*/
const DEFAULT_SUBAGENT_PROVIDER = "spawn";
/** `subagents.startActivation` 的 `label` 上限（宿主 catalog 短标签，约 64 字符）；超长截断不报错。 */
const SUBAGENT_LABEL_MAX = 64;
/** 组 `label`：优先任务标题描述，其次任务 id，最后成员名；空串跳过，截断到宿主上限。 */
function subagentLabelOf(input) {
	const raw = [
		input.description,
		input.taskId,
		input.name
	].find((value) => typeof value === "string" && value.trim() !== "") ?? "";
	return raw.length > SUBAGENT_LABEL_MAX ? raw.slice(0, SUBAGENT_LABEL_MAX) : raw;
}
/**
* `interrupt(caller, name)` 的返回形状**未核实**（只核实了宿主有这个方法），所以宽松归一
* 只能放在宿主边界这一处 —— bridge/dispatch 只消费 `{ ok, error? }`，端口不漂移。
*
* 口径：`void`/`undefined` 视为已受理（命令式 API 多数不返回值）；显式 `ok` 布尔优先；
* 只带 `error`/`message` 字符串视为失败；其余一律按已受理 —— `cancelled` 状态是权威，
* 成员是否真停由 watcher 对账，所以这里猜错也不会让状态机错。
*/
function normalizeInterruptResult(value) {
	if (value === void 0 || value === null) return { ok: true };
	if (typeof value === "boolean") return { ok: value };
	if (typeof value === "object") {
		const row = value;
		const error = typeof row.error === "string" && row.error !== "" ? row.error : typeof row.message === "string" && row.message !== "" ? row.message : void 0;
		if (typeof row.ok === "boolean") return error === void 0 ? { ok: row.ok } : {
			ok: row.ok,
			error
		};
		if (error !== void 0) return {
			ok: false,
			error
		};
	}
	return { ok: true };
}
/**
* 宿主名额耗尽的失败文案（t5）。
*
* 两种配额要分开说，因为处置完全不同：
* - `Team member limit N reached`：**终身**名额（含已结束/已退休成员），只能调大
*   `agent-team` 的 `maxMembers`（或换一个 profile）。旧实现只把宿主原文透出去，
*   用户看到「member limit」完全不知道去哪改。
* - `active child limit`：并发名额，等正在跑的任务结束就会释放。
*
* 宿主原文始终保留在前缀里：分类错了也不会把真实原因藏掉。
*/
function spawnFailureText(error) {
	const raw = error instanceof Error ? error.message : String(error);
	if (/team member limit/i.test(raw)) return `创建成员失败：${raw}。宿主 Team 的成员名额（maxMembers）是终身配额（含已结束成员），当前已用完；请在 profile 配置调大 agent-team 的 maxMembers（cordis.patch.yml 里 agent-team 条目的 config.maxMembers），或换一个 profile 后再派发。`;
	if (/active child limit/i.test(raw)) return `创建成员失败：${raw}。宿主同时运行的子成员已达上限（active child limit）；等正在跑的任务结束后重试，或调大宿主的并发上限。`;
	if (/member.*(limit|quota|capacity)|(limit|quota|capacity).*member|名额|成员.*上限/i.test(raw)) return `创建成员失败：${raw}。这看起来是宿主成员名额/并发上限；名额是终身配额时请在 profile 配置调大 agent-team 的 maxMembers。`;
	return `创建成员失败：${raw}`;
}
/**
* [已核] SpawnTeammateRequest = { name, description, prompt: ContentBlock[], context: 'fresh'|'fork', provider, signal }
*   SpawnTeammateResult  = { member: TeamMemberView }，member.id + member.name 是我们要的两件事。
*
* **`provider` 是 subagent provider 名，不是 LLM provider 名**（r12 真机事故定案）：
* 宿主拿它去 `subagents.getProvider(name)` 查已注册实现（本机只有 `spawn`，见
* `subagents.list(): string[]`），查不到就报
* `no subagent provider registered for "<name>"` 并让整个 spawn 失败。
* 过去这里塞的是角色的 LLM provider（`opencode-go`），于是**任何一次派发都必然失败**；
* 单元测试与探针都没发现，因为探针会话先被「只有 Lead 能建成员」拦住了。
*
* 逐角色模型的正确通道是 `SubagentStartRequest.agentOptions?: AgentOptions =
* { provider?, model?, reasoningEffort?, maxTokens? }`（宿主 `subagents` 服务契约原文），
* 由 spawn 请求的 `agentOptions` 字段带下去。`installMemberRoute`（`agent/created` 里装
* member-scoped 路由）保留为第二道保险：宿主版本忽略 `agentOptions` 时它仍能改写模型。
*/
/**
* 待装路由表：**成员名 → 角色声明路由**。
*
* 为什么必须是预先登记而不是查 binding：`agent/created` 在 `spawnTeammate()` 内部触发
* （宿主流程 = 「await serial agent/created 监听 → 才放行成员首个请求」），此刻 dispatch
* 还没拿到 memberId、也没落盘 binding，用 binding 反查永远查不到。
* 键用**我们请求的成员名**：宿主 `memberName()` 校验后原样返回（lower-kebab、≤64），名不漂。
*/
const pendingRoutes = /* @__PURE__ */ new Map();
function trackPendingRoute(name, route) {
	if (route === void 0) return;
	pendingRoutes.set(name, route);
}
function settlePendingRoute(name) {
	pendingRoutes.delete(name);
}
/** 按候选名（宿主回报名 / 请求名 / agent id）取走待装路由，取到即删。 */
function takePendingRoute(names) {
	for (const name of names) {
		const route = pendingRoutes.get(name);
		if (route !== void 0) {
			pendingRoutes.delete(name);
			return route;
		}
	}
}
/**
* 待回填的**实际路由**表：成员名 → `agent/created` 观测到的实际路由（`null` = 事件来了但拿不到值）。
*
* 与 {@link pendingRoutes} 同源同因：事件在 `spawnTeammate()` 内部触发，那一刻 dispatch 还没
* 落盘 binding，所以审计不能在事件里查 binding，只能在这里先存下「宿主实际用了什么模型」，
* 等 spawn 返回、binding 落盘后由编排层（`dispatch.ts` 步 f）取走写进 `routeAudits`（AC-22）。
* 取走即删；`spawn` 开始前也先清一次，避免上一次同任务的旧观测被后来的 spawn 误认。
*/
const pendingActuals = /* @__PURE__ */ new Map();
/** 待回填表的容量上限：残留项（事件先到、没人在等）不能无限涨。 */
const PENDING_ACTUAL_LIMIT = 100;
function trackPendingActual(names, actual) {
	for (const name of names) {
		if (typeof name !== "string" || name === "") continue;
		pendingActuals.set(name, actual);
	}
	while (pendingActuals.size > PENDING_ACTUAL_LIMIT) {
		const oldest = pendingActuals.keys().next();
		if (oldest.done === true) break;
		pendingActuals.delete(oldest.value);
	}
}
function settlePendingActual(names) {
	for (const name of names) pendingActuals.delete(name);
}
/**
* 按候选名取走实际路由，取到即删。
* 返回 `undefined` = 压根没观测到（宿主没发 `agent/created`），`null` = 观测到但拿不到实际值；
* 两者在审计里都落 `unverified`，但语义不同，不要让调用方把它们混成一个值。
*/
function takePendingActual(names) {
	for (const name of names) {
		if (!pendingActuals.has(name)) continue;
		const actual = pendingActuals.get(name) ?? null;
		pendingActuals.delete(name);
		return actual;
	}
}
function createSpawnPorts(ctx, signal) {
	const teams = ctx.agentTeams;
	/**
	* 成员能力读口：**每次调用现读**，不在构造期快照。
	*
	* 走 `ctx.get`（`readServiceQuietly`）而不是裸读 `ctx.subagents`：本服务只在
	* `OPTIONAL_SERVICES` 登记（漏在 `inject` 里也照样能读到），裸读会踩 cordis
	* 「cannot get property without inject」。
	*/
	const subagentsOf = () => readServiceQuietly(ctx, "subagents");
	/** memberId → 成员名：**仅旧宿主**的 sendMessage target 是名字；新宿主按 SessionId 直发。 */
	const names = /* @__PURE__ */ new Map();
	/**
	* 最后一级兜底：宿主「新建 agent 的全局默认」选择。
	*
	* 只在会话路由读不到时使用（r27）。与 {@link readSessionRoute} 同一口径：provider 与 model
	* **成对**才算有效，缺一个就返回 `undefined`，绝不产出半截路由。
	*/
	function fallbackRoute() {
		try {
			const selection = optionalService(ctx, "agentDefaultModel")?.currentSelection?.();
			const provider = nonEmptyStringOf(selection?.provider);
			const model = nonEmptyStringOf(selection?.model);
			if (provider === void 0 || model === void 0) return void 0;
			const reasoningEffort = reasoningEffortOf(selection?.reasoningEffort);
			return {
				provider,
				model,
				...reasoningEffort === void 0 ? {} : { reasoningEffort }
			};
		} catch {}
	}
	/**
	* 旧宿主专用：把名单刷进名字表（新宿主按 SessionId 直发，不需要名字）。
	*
	* `sessionId` 传队长会话 id 时取活 caller 实例；拿不到 caller 就什么都不刷（保持旧行为：
	* 名字表缺失时按 memberId 直传）。
	*/
	function refreshNames(sessionId) {
		const caller = liveCallerOf(ctx, sessionId);
		if (caller === void 0) return;
		try {
			const rows = teams?.listMembers?.(caller);
			if (!Array.isArray(rows)) return;
			for (const row of rows) if (typeof row?.id === "string" && typeof row?.name === "string") names.set(row.id, row.name);
		} catch {}
	}
	/**
	* 组 spawn 请求时要填的 **subagent provider 名**（≠ LLM provider）。
	*
	* 新宿主 `getProvider('spawn')` 能查到就用 `spawn`（宿主内置的 fresh-context 子会话实现）；
	* 读不到 `getProvider` 的旧宿主 / 测试桩仍沿用 `list()` 的注册表顺序（优先 `spawn`）；
	* 两者都读不到就退回 `DEFAULT_SUBAGENT_PROVIDER`，由宿主给出明确报错。
	*/
	function subagentProviderName() {
		const subagents = subagentsOf();
		try {
			if (typeof subagents?.getProvider === "function" && subagents.getProvider(DEFAULT_SUBAGENT_PROVIDER)) return DEFAULT_SUBAGENT_PROVIDER;
		} catch {}
		try {
			const rows = subagents?.list?.();
			const registered = Array.isArray(rows) ? rows.filter((row) => typeof row === "string" && row !== "") : [];
			if (registered.includes(DEFAULT_SUBAGENT_PROVIDER)) return DEFAULT_SUBAGENT_PROVIDER;
			if (registered.length > 0) return registered[0];
		} catch {}
		return DEFAULT_SUBAGENT_PROVIDER;
	}
	/**
	* 角色声明 / 会话默认的 **LLM** 路由；`agentOptions` 与成员路由都用它。
	*
	* 优先级（r27）：角色显式声明 > 当前队长会话路由 > 宿主全局默认选择。三者都必须是
	* 完整的 provider+model 对；读不到就返回 `undefined`（spawn 侧会明确报错），绝不只取 provider。
	*/
	function modelRouteOf(input) {
		if (input.route !== void 0) return input.route;
		return readCallerRoute(ctx) ?? readSessionRoute(ctx, input.sessionId) ?? fallbackRoute();
	}
	return {
		async spawn(input) {
			const subagents = subagentsOf();
			const canStartActivation = typeof subagents?.startActivation === "function";
			const canSpawnTeammate = typeof teams?.spawnTeammate === "function";
			if (!canStartActivation && !canSpawnTeammate) return {
				ok: false,
				error: "宿主未提供 subagents.startActivation（旧宿主也没有 agentTeams.spawnTeammate），无法创建成员"
			};
			const caller = resolveCaller(ctx);
			const parent = liveCallerOf(ctx, input.sessionId);
			if (!parent) return {
				ok: false,
				error: NO_CALLER
			};
			const provider = subagentProviderName();
			const modelRoute = modelRouteOf(input);
			const agentOptions = modelRoute === void 0 ? void 0 : {
				...modelRoute.provider === "" ? {} : { provider: modelRoute.provider },
				...modelRoute.model === "" ? {} : { model: modelRoute.model },
				...modelRoute.reasoningEffort === void 0 ? {} : { reasoningEffort: modelRoute.reasoningEffort }
			};
			const prompt = [{
				type: "text",
				text: input.prompt
			}];
			const abort = signal ?? new AbortController().signal;
			trackPendingRoute(input.name, input.route);
			settlePendingActual([input.name]);
			try {
				if (canStartActivation && subagents?.startActivation) {
					const activation = await subagents.startActivation({
						provider,
						label: subagentLabelOf(input),
						name: input.name,
						prompt,
						parent,
						signal: abort,
						delivery: "parent",
						...agentOptions === void 0 ? {} : { agentOptions }
					});
					if (activation === void 0 || activation === null) return {
						ok: false,
						error: "subagents.startActivation 未返回 activation：宿主返回值形状与预期不符"
					};
					if (typeof activation.childId !== "string" || activation.childId === "") return {
						ok: false,
						error: "subagents.startActivation 未返回 childId：宿主返回值形状与预期不符"
					};
					const result = activation.result;
					if (result !== void 0 && typeof result.catch === "function") result.catch(() => {});
					const actualName = typeof activation.name === "string" ? activation.name : "";
					const actual = takePendingActual([
						input.name,
						activation.childId,
						actualName
					]);
					return {
						ok: true,
						memberId: activation.childId,
						...actual === void 0 ? {} : { actual }
					};
				}
				const member = (await teams.spawnTeammate(caller ?? parent, {
					name: input.name,
					description: input.description ?? `任务 ${input.taskId}`,
					prompt,
					context: "fresh",
					provider,
					...agentOptions === void 0 ? {} : { agentOptions },
					signal: abort
				}))?.member;
				if (typeof member?.id !== "string" || member.id === "") return {
					ok: false,
					error: "spawnTeammate 未返回 member.id：宿主返回值形状与预期不符"
				};
				if (typeof member.name === "string") names.set(member.id, member.name);
				const actual = takePendingActual([
					input.name,
					member.id,
					typeof member.name === "string" ? member.name : ""
				]);
				return {
					ok: true,
					memberId: member.id,
					...actual === void 0 ? {} : { actual }
				};
			} catch (error) {
				return {
					ok: false,
					error: spawnFailureText(error)
				};
			} finally {
				settlePendingRoute(input.name);
				settlePendingActual([input.name]);
			}
		},
		async sendMessage(memberId, text, sessionId) {
			const subagents = subagentsOf();
			const canNewSend = typeof subagents?.sendMessage === "function";
			const canOldSend = typeof teams?.sendMessage === "function";
			if (!canNewSend && !canOldSend) return {
				ok: false,
				error: "宿主未提供 subagents.sendMessage（旧宿主也没有 agentTeams.sendMessage）"
			};
			const caller = liveCallerOf(ctx, sessionId);
			if (!caller) return {
				ok: false,
				error: NO_CALLER
			};
			const content = [{
				type: "text",
				text
			}];
			const abort = signal ?? new AbortController().signal;
			try {
				if (canNewSend && subagents?.sendMessage) {
					await subagents.sendMessage(caller, memberId, content, { signal: abort });
					return { ok: true };
				}
				if (!names.has(memberId)) refreshNames(sessionId);
				const target = names.get(memberId) ?? memberId;
				await teams.sendMessage(caller, {
					target,
					content,
					signal: abort
				});
				return { ok: true };
			} catch (error) {
				return {
					ok: false,
					error: `直达消息失败：${error instanceof Error ? error.message : String(error)}`
				};
			}
		},
		/**
		* 尽力中断（r11 AC-26）：只被「取消一个 running 任务」调用。
		*
		* 新宿主：名字 → SessionId（`resolveName`）→ `interrupt(id, { kind: 'ancestor', agent })`。
		* 旧宿主：仍走 `agentTeams.interrupt(caller, name)`。
		*
		* 失败**不是**动作失败：bridge 把 `error` 折进一条 notice，任务状态照常落 `cancelled`
		* —— 否则用户点一次「取消」会得到红字而状态没变，比不中断更糟。
		*/
		async interruptMember(name, sessionId) {
			const subagents = subagentsOf();
			const canNewInterrupt = typeof subagents?.interrupt === "function" && typeof subagents?.resolveName === "function";
			const oldInterrupt = teams?.interrupt;
			if (!canNewInterrupt && typeof oldInterrupt !== "function") return {
				ok: false,
				error: "宿主未提供 interrupt 能力（成员不会被中断，任务状态照常取消）"
			};
			const caller = liveCallerOf(ctx, sessionId);
			if (!caller) return {
				ok: false,
				error: NO_CALLER
			};
			try {
				if (canNewInterrupt && subagents?.interrupt && subagents.resolveName) {
					const id = await subagents.resolveName(caller, name, signal ?? new AbortController().signal);
					if (typeof id !== "string" || id === "") return {
						ok: false,
						error: `中断成员失败：无法把成员 ${name} 解析成会话 id`
					};
					return normalizeInterruptResult(subagents.interrupt(id, {
						kind: "ancestor",
						agent: caller
					}));
				}
				return normalizeInterruptResult(await oldInterrupt.call(teams, caller, name));
			} catch (error) {
				return {
					ok: false,
					error: `中断成员失败：${error instanceof Error ? error.message : String(error)}`
				};
			}
		}
	};
}
/**
* [已核] llm.resolveCallConfig(config: LlmCallConfig, signal?) → LlmCallConfig
*
* 三个分支的语义（AC-22 的诚实口径，L1 限制）：
*  - 宿主没有 resolver：返回声明值（放行 + warn）——宁可派出去再失败，也不静默把用户配置判死；
*  - resolver 返回 null/undefined：`null` = 解析不出来，调用方据此拒绝派发并给出 MODEL_UNRESOLVABLE；
*  - resolver 抛错：同样 `null`。
* 注意：宿主 `SpawnTeammateRequest` 只有 provider、没有 model，所以这里只做**可用性预校验**；
* 真正下发在 `agent/created` 里装 member-scoped 路由（见 installMemberRoute），
* 实际路由再经 auditRoute 核对（见 registerAgentCreated）。
*/
function createRoutePorts(ctx) {
	return { async resolveRoute(route) {
		const llm = optionalService(ctx, "llm");
		if (!llm?.resolveCallConfig) return route;
		try {
			const resolved = await llm.resolveCallConfig({
				provider: route.provider,
				model: route.model
			});
			if (resolved === void 0 || resolved === null) return null;
			return route;
		} catch (error) {
			ctx.logger?.warn?.(`[auto-team] 模型路由解析失败：${route.provider}/${route.model}（${messageOf$2(error)}）`);
			return null;
		}
	} };
}
function hostError(message, code) {
	const error = new Error(message);
	error.code = code;
	return error;
}
/**
* 成员名单（双通道）。
*
* 新宿主（0.2.2-rc.2）：`subagents.listDescendants(rootOf(caller).id)`——成员就是 subagent，
* 名单是 root 会话的子树；`activity` 只有 running/inactive 两态，`diagnostic` 行表示
* 该分支读不出来的原因，跳过（它不是成员）。
* 旧宿主：`agentTeams.listMembers(caller)`，方法已移除的宿主上只作兼容回退。
*
* 拿不到名单时 **抛错**（而不是返回空数组）——空数组在 watcher 眼里等于「成员全死了」，
* 会把所有任务误标 interrupted；抛错则本轮跳过，宁可漏报一轮也不误杀。
*
* r36（静默退出漏报的根因）：定时器回调发生在任何 initiator 边界之外，
* `resolveCaller` 恒 `undefined` 于是一直抛 `NO_CALLER`。因此这里接受可选的 `rootId`：
* 有它时直接 `listDescendants(rootId)`（run 的 `plan.sessionId` 就是 subagent 树的根），
* 完全跳过 `resolveCaller`；没有它才回退到「按当前 caller 求 root」的旧逻辑。
* 旧宿主（无 `subagents`）与空名单行为不变。
*/
async function listHostMembers(ctx, rootId) {
	const subagents = readServiceQuietly(ctx, "subagents");
	const teams = ctx.agentTeams;
	const requestedRoot = typeof rootId === "string" && rootId.trim() !== "" ? rootId.trim() : void 0;
	if (typeof subagents?.listDescendants === "function") {
		let targetRoot = requestedRoot;
		if (targetRoot === void 0) {
			const caller = liveCallerOf(ctx, requestedRoot);
			if (!caller) throw hostError(NO_CALLER, "NO_CALLER");
			const root = subagents.rootOf?.(caller);
			const id = typeof root === "string" ? root : root?.id;
			targetRoot = typeof id === "string" ? id : void 0;
			if (typeof targetRoot !== "string" || targetRoot === "") throw hostError("宿主 subagents.rootOf 未返回 root 会话 id：无法核对成员存活状态。", "NOT_FOUND");
		}
		return normalizeDescendantRows(await subagents.listDescendants(targetRoot));
	}
	const caller = liveCallerOf(ctx, requestedRoot);
	if (!caller) throw hostError(NO_CALLER, "NO_CALLER");
	if (typeof teams?.listMembers === "function") return normalizeMemberRows(await teams.listMembers(caller));
	throw hostError("宿主未提供 subagents.listDescendants（旧宿主也没有 agentTeams.listMembers）：无法核对成员存活状态。", "NOT_FOUND");
}
/**
* 归一 `subagents.listDescendants` 的行。
*
* 只认 `kind === 'child'` 的成员行；`diagnostic` 是「这条分支为什么读不出来」的说明，不是成员。
* `status` 原样透传宿主 activity（running/inactive），由 watcher 的 `normalizeHostStatus` 判定死活。
* 返回值不是数组 = 宿主契约不符 → 抛错（绝不能拿空数组冒充「没有成员」）。
*/
function normalizeDescendantRows(rows) {
	if (!Array.isArray(rows)) throw hostError("subagents.listDescendants 返回值不是数组：无法核对成员存活状态。", "NOT_FOUND");
	const members = [];
	for (const item of rows) {
		if (!item || typeof item !== "object") continue;
		const row = item;
		if (row.kind !== void 0 && row.kind !== "child") continue;
		if (typeof row.id !== "string" || row.id === "") continue;
		const path = typeof row.path === "string" ? row.path : "";
		const name = path === "" ? "" : path.split("/").pop() ?? "";
		members.push({
			id: row.id,
			name,
			status: row.activity === "running" ? "running" : "inactive"
		});
	}
	return members;
}
/** 宿主返回可能是数组、也可能是 `{ members: [...] }`；两种都吃，其余一律当空。 */
function normalizeMemberRows(rows) {
	const list = Array.isArray(rows) ? rows : rows && typeof rows === "object" && Array.isArray(rows.members) ? rows.members : [];
	const members = [];
	for (const item of list) {
		if (!item || typeof item !== "object") continue;
		const row = item;
		const id = typeof row.id === "string" ? row.id : typeof row.memberId === "string" ? row.memberId : "";
		const name = typeof row.name === "string" ? row.name : "";
		if (!id && !name) continue;
		members.push({
			id,
			name,
			status: typeof row.status === "string" ? row.status : ""
		});
	}
	return members;
}
/**
* 宿主并发上限：字段名有四种可能（契约未实测），逐个探测；都没有就回落到
* DEFAULT_MAX_CONCURRENT(3)，并把 source 标成 'default' 让面板如实显示来源。
*/
function resolveConcurrencyLimit(ctx) {
	const teams = ctx.agentTeams;
	for (const key of [
		"concurrencyLimit",
		"maxConcurrent",
		"maxConcurrency",
		"maxTeammates"
	]) {
		const value = teams?.[key];
		if (typeof value === "number" && Number.isFinite(value) && value >= 1) return {
			limit: Math.min(Math.floor(value), 8),
			source: "host"
		};
	}
	return {
		limit: 3,
		source: "default"
	};
}
/**
* 注册清理回调（Cordis `ctx.effect(dispose)`）。宿主没有该能力时返回 false：
* 插件仍可用，只是退出时少一次显式清理（watcher/定时器靠 unref 也不会拽住进程）。
*/
function registerEffect(ctx, dispose) {
	if (typeof ctx.effect !== "function") {
		ctx.logger?.warn?.("[auto-team] 宿主未提供 effect 注册，退出时不会显式停止成员轮询");
		return false;
	}
	try {
		ctx.effect(dispose);
		return true;
	} catch (error) {
		ctx.logger?.warn?.(`[auto-team] effect 注册失败（${messageOf$2(error)}）`);
		return false;
	}
}
function agentContextOf(agent) {
	const ctx = agent?.ctx;
	if (!ctx || typeof ctx !== "object") return null;
	const candidate = ctx;
	return typeof candidate.on === "function" ? candidate : null;
}
/** payload 里的对象是否「像个 agent」：有非空 id / name，或挂着 ctx（宿主 Agent 的最小可辨认特征）。 */
function isAgentLike(value) {
	if (!value || typeof value !== "object") return false;
	const candidate = value;
	if (typeof candidate.id === "string" && candidate.id !== "") return true;
	if (typeof candidate.name === "string" && candidate.name !== "") return true;
	return candidate.ctx !== null && typeof candidate.ctx === "object";
}
/**
* 从工具事件 payload 里尽力取一个「发起调用的 agent」；取不到返回 `undefined`。
*
* 只认**已实测**的三种形状（AGENTS §4 / commit 5b47746）：
*  1. `exec` 本身（`exec.agent?: Agent { readonly id }`）；
*  2. `{ exec }` 包装（监听器签名 `(exec, result)` 被我们自己包了一层时）；
*  3. `{ agent }`（宿主别的 emit 事件把 agent 直接挂在根上时）。
*
* **不猜字段名**：宿主形状里没有 `sender` / `owner` 这类同义词，猜错会把推进记到别人头上，
* 表现是「A 的调用救了 B 的停滞」——比漏记一次更糟。
*/
function agentOfToolEvent(payload) {
	if (!payload || typeof payload !== "object") return void 0;
	const root = payload;
	const candidates = [root.agent];
	const exec = root.exec;
	if (exec && typeof exec === "object") candidates.push(exec.agent);
	for (const candidate of candidates) if (isAgentLike(candidate)) return candidate;
}
/**
* 订阅「队长自己调用了工具」的结果（r11 F7 的唯一观察点）。
*
* 为什么订阅**根作用域**而不是 `captainAgentScopeOf(ctx)`：`ctx.agents.currentInitiator()`
* 在 `apply` 时刻往往还是空（那是工具执行期的异步链上下文），按队长作用域注册会得到
* 「注册时拿不到 → 一条都不记」——真机上的症状正是「面板永远没有执行痕迹」。
* 根作用域的 `tools/result` 会收到所有 agent 的调用，所以**在监听器里按 `exec.agent`
* 缺省过滤**：缺省即队长（与 `team/guard.ts` 的 `agentId===null → captain` 同口径），
* 有 `agent.id` 一律按成员跳过。这样判定只有一处，也不依赖装配时机。
*
* 只观察、不拦截：本函数不调用 `next()`、不改任何结果；监听器异常自己吞掉并 warn。
*/
function onCaptainToolResult(ctx, handler) {
	let dispose = void 0;
	try {
		dispose = subscribeHostEvent(ctx, "tools/result", (...args) => {
			try {
				const exec = args[0];
				if (!exec || typeof exec !== "object") return;
				if (agentOfToolEvent(exec) !== void 0) return;
				const row = exec;
				if (typeof row.name !== "string" || row.name === "") return;
				handler({
					toolName: row.name,
					args: row.arguments
				});
			} catch (error) {
				ctx.logger?.warn?.(`[auto-team] 队长留痕处理失败（已忽略，不影响工具结果）：${messageOf$2(error)}`);
			}
		});
	} catch (error) {
		ctx.logger?.warn?.(`[auto-team] 订阅 tools/result 失败（队长留痕不生效）：${messageOf$2(error)}`);
	}
	return { stop() {
		try {
			dispose?.();
		} catch {}
	} };
}
/**
* 订阅「成员有实质产出」的信号，回调里带 agent 与时刻（AC-9 的第二个数据来源）。
*
* 事件选择：只用 **emit** 类事件，绝不订阅 waterfall（`tools/execute` 必须调 `next()`，
* 漏调会吞掉工具执行、改错信号会破坏取消链 —— AGENTS §4 的硬约定）。
*  - L1 `tools/result`：`(exec, result)`，`exec.agent` 是发起者，宿主在 agent 作用域注册时
*    按 `exec.agent` 过滤；
*  - L2 `agent/status`：兜底。万一宿主把 `tools/result` 过滤在本成员作用域内、根作用域收不到，
*    状态变化仍能给出推进信号（两者都注册，去重交给 `touchProgress`：同一时刻多记一次无副作用）。
*
* 降级：宿主没有 `ctx.on` 时 **warn 并返回空 stop**，绝不抛错。此时**没有任何推进信号**，
* 停滞判定输出 `reason='unreported'`（证据不足，不判停滞）—— r32 起绝不拿 `spawnedAt`
* 倒计时假装「已停滞 N 分钟」。
*
* r32：本函数是**兜底**，真机主力是 {@link watchMemberProgress}（挂在成员自己的 `agent.ctx` 上）。
*/
function onMemberProgress(ctx, handler) {
	if (typeof ctx.on !== "function") {
		ctx.logger?.warn?.("[auto-team] 宿主未提供 ctx.on：停滞判定降级为「以派发时间为基线」");
		return { stop() {} };
	}
	const disposers = [];
	const subscribe = (event, agentOf) => {
		try {
			const dispose = subscribeHostEvent(ctx, event, (...args) => {
				try {
					const agent = agentOf(args);
					if (agent === void 0) return;
					handler({
						agent,
						at: Date.now()
					});
				} catch (error) {
					ctx.logger?.warn?.(`[auto-team] 推进事件处理失败（${messageOf$2(error)}）`);
				}
			});
			if (typeof dispose === "function") disposers.push(dispose);
		} catch (error) {
			ctx.logger?.warn?.(`[auto-team] 订阅 ${event} 失败（${messageOf$2(error)}）`);
		}
	};
	subscribe("tools/result", (args) => agentOfToolEvent(args.length > 1 ? { exec: args[0] } : args[0]));
	subscribe("agent/status", (args) => agentOfToolEvent(args[0] ?? args));
	return { stop() {
		while (disposers.length > 0) {
			const dispose = disposers.pop();
			try {
				dispose?.();
			} catch {}
		}
	} };
}
/**
* 从 `agent/status` 的参数里宽松取 `status`（宿主 emit 形状 `{ agent: { id }, status }`）。
*
* 参数可能以 `(payload)` 或 `(payload, ...)` 到达，和 {@link agentOfToolEvent} 用同一套宽松口径；
* 取不到就返回 `undefined`（调用方当「没有状态」处理）—— 形状变动绝不能把监听器打挂。
*/
function agentStatusOf(args) {
	const payload = args[0] ?? args;
	if (!payload || typeof payload !== "object") return void 0;
	const status = payload.status;
	return typeof status === "string" && status !== "" ? status : void 0;
}
/** 按 SessionId 取宿主**活着的** agent（`agents.get` 已在本文件其他读口实测使用）。 */
function liveAgentOf(ctx, memberId) {
	try {
		return ctx.agents?.get?.(memberId) ?? void 0;
	} catch {
		return;
	}
}
/**
* 按会话 id 取宿主**活 agent 实例**并收窄成 `HostAgent`，用作 `startActivation` 的 parent。
*
* 为什么不能只靠 `resolveCaller`：宿主身份检查是引用相等（`agents.get(id) !== parent` 即
* UNAUTHORIZED），而后台链路（auto-receipt → conveneReviewers → spawn）没有 initiator，
* `currentInitiator()` 给出的未必是同一个实例。拿不到 id / 不是对象时返回 `undefined`，
* 由调用方回退旧逻辑（保持 NO_CALLER 行为不变）。
*/
function liveParentOf(ctx, sessionId) {
	if (typeof sessionId !== "string" || sessionId === "") return void 0;
	const live = liveAgentOf(ctx, sessionId);
	if (live === void 0 || live === null || typeof live !== "object") return void 0;
	if (typeof live.id !== "string") return void 0;
	return live;
}
/**
* 给宿主调用（spawn parent / sendMessage / interrupt / listMembers）挑一个**可接受的 caller**。
*
* 宿主身份检查是引用相等：`agents.get(id) !== caller` 即拒。后台链路（auto-receipt →
* conveneReviewers → 验收清单 / 派发通知 / stall 提醒）不在工具执行链上，没有 initiator，
* 只靠 `resolveCaller` 会拿到别的实例。所以有会话 id 时优先取活 agent（{@link liveParentOf}），
* 取不到才回退 `resolveCaller`（旧行为，保持 NO_CALLER 语义不变）。
*
* @param sessionId 队长会话 id（run 的 `plan.sessionId`，即 subagent 树的根）。
*/
function liveCallerOf(ctx, sessionId) {
	if (typeof sessionId === "string" && sessionId !== "") {
		const live = liveParentOf(ctx, sessionId);
		if (live !== void 0) return live;
	}
	return resolveCaller(ctx);
}
/**
* 在**成员自己的 `agent.ctx`** 上订阅推进信号（r32 真机假停滞的修复点）。
*
* 为什么必须挂在成员 ctx 上：宿主 `tools/result` 的作用域过滤按 `exec.agent` 做，宿主文档
* 给的唯一正路就是「在 `agent.ctx` 上注册」（HOST-EVENTS §3.1）。根作用域订阅即使带
* `{global:true}` 也只是「不被过滤」，而 r32 真机证据是反过来的：`RunState.progress` 在
* **全部历史 run** 里恒为空对象，同一批成员会话里却有 63 次 `tool.call`。所以真正能保证
* 「成员在跑 ⇒ 进度推进」的挂载点只有成员 ctx 本身。
*
* 挂在这里还有第二个好处：`memberId` 在 spawn 返回时就已知，**不需要**再从 agent 反查
* binding（旧链路正是靠 `namesOf(agent).name` 反查，而宿主返回的是 `self`，那条路一直死着）。
*
* @param memberId 宿主 SessionId（= spawn 返回的 `childId`，也是 `binding.memberId`）
* @param handler  收到一次实质工具调用 / 状态变化时回调（由调用方做节流与落盘）
* @param onStatus 可选：`agent/status` 的原始状态（`idle` / `running`）。拿到 `idle` 时**不**再
*                 调用 `handler`（idle 不是推进，不能拿它刷新 lastProgress 掩盖停滞），
*                 由调用方自行决定「本轮结束」的语义与防误报护栏；不传则行为与旧实现一致。
*/
function watchMemberProgress(ctx, memberId, handler, onStatus) {
	const stops = [];
	const stop = () => {
		while (stops.length > 0) {
			const dispose = stops.pop();
			try {
				dispose?.();
			} catch {}
		}
	};
	if (typeof memberId !== "string" || memberId === "") return {
		ok: false,
		reason: "成员 id 为空",
		stop
	};
	if (typeof ctx.agents?.get !== "function") return {
		ok: false,
		reason: "宿主未提供 agents.get（旧宿主）：成员级订阅不可用",
		stop
	};
	const agent = liveAgentOf(ctx, memberId);
	if (agent === void 0) return {
		ok: false,
		reason: "宿主 agents.get 拿不到该成员的 agent（可能已卸载）",
		stop
	};
	const scope = agentContextOf(agent);
	if (scope === null) return {
		ok: false,
		reason: "该 agent 上没有可订阅的 ctx",
		stop
	};
	const on = scope.on.bind(scope);
	const advance = () => {
		try {
			handler({
				memberId,
				at: Date.now()
			});
		} catch (error) {
			ctx.logger?.warn?.(`[auto-team] 成员推进处理失败（${messageOf$2(error)}）`);
		}
	};
	/**
	* 作用域已经是该成员，再按 id 核一遍：宿主若不做过滤（旧宿主 / 形状变动），
	* 全局投递会把别人的调用算到这个成员头上（「A 的调用救了 B 的停滞」比漏记更糟）。
	*/
	const accepts = (owner) => {
		if (owner === void 0 || owner === null) return true;
		const id = owner.id;
		return typeof id !== "string" || id === "" || id === memberId;
	};
	const install = (event, ownerOf, statusOf) => {
		try {
			const dispose = on(event, (...args) => {
				if (!accepts(ownerOf(args))) return;
				const status = statusOf?.(args);
				if (status !== void 0) {
					try {
						onStatus?.({
							memberId,
							status,
							at: Date.now()
						});
					} catch (error) {
						ctx.logger?.warn?.(`[auto-team] 成员状态处理失败（${messageOf$2(error)}）`);
					}
					if (status === "idle") return;
				}
				advance();
			});
			if (typeof dispose === "function") stops.push(dispose);
		} catch (error) {
			ctx.logger?.warn?.(`[auto-team] 成员级订阅 ${event} 失败（${messageOf$2(error)}）`);
		}
	};
	install("tools/result", (args) => agentOfToolEvent({ exec: args[0] }));
	install("agent/status", (args) => agentOfToolEvent(args[0] ?? args), (args) => agentStatusOf(args));
	return stops.length > 0 ? {
		ok: true,
		stop
	} : {
		ok: false,
		reason: "成员 ctx 上两条订阅都没装上",
		stop
	};
}
/**
* 把角色声明的模型路由装到**该成员自己的** `agent.ctx` 上（AC-22 的真正下发点）。
*
* 语义对齐宿主 `installModelSelection(agentCtx, { current, assembled })`，但不 import
* `@deepseek-ai/dsh-agent`（本包运行时零 @deepseek-ai 依赖，见交付契约第 6 条），只走公开事件：
*  - `system-prompt/assemble`：记录本轮实际生效的路由（宿主在同一事件里也这么做）；
*  - `agent/request`：把已解析的调用配置改写成声明路由，并**剔除继承来的 reasoningEffort**
*    （不清掉的话队长的高/低 effort 会漏给成员，宿主实现同样先剔继承值）。
* 注册挂在 `agent.ctx` 上，Agent 释放时由宿主一并回收；返回 disposer 只给单测用。
* 宿主 ctx 形状不认识时返回 null（调用方据此落 unverified，不假装生效）。
*/
function installMemberRoute(agent, route) {
	const agentCtx = agentContextOf(agent);
	if (agentCtx === null) return null;
	const on = agentCtx.on.bind(agentCtx);
	const selection = { current: route };
	const disposers = [];
	try {
		disposers.push(on("system-prompt/assemble", async (...args) => {
			const next = args[args.length - 1];
			const assembled = typeof next === "function" ? await next() : void 0;
			selection.assembled = selection.current;
			return assembled;
		}));
		disposers.push(on("agent/request", async (...args) => {
			const next = args[args.length - 1];
			const resolved = typeof next === "function" ? await next() : void 0;
			if (!resolved || typeof resolved !== "object") return resolved;
			const selected = selection.assembled ?? selection.current;
			const rest = { ...resolved };
			delete rest.reasoningEffort;
			return {
				...rest,
				provider: selected.provider,
				model: selected.model,
				...selected.reasoningEffort === void 0 ? {} : { reasoningEffort: selected.reasoningEffort }
			};
		}));
	} catch (error) {
		for (const dispose of disposers) try {
			dispose?.();
		} catch {}
		return null;
	}
	return () => {
		for (const dispose of disposers) try {
			dispose?.();
		} catch {}
	};
}
/**
* 成员身份（双通道）：名字用于消息展示与对账，id 用于续聊/中断。
*
* 新宿主（0.2.2-rc.2）：`subagents.namesOf(agent)` 给出模型可见名（从 root 起的斜杠路径，
* root 是 `'lead'`），取最后一段当名字；id 直接用 `agent.id`（就是 SessionId）。
* 旧宿主：`agentTeams.tryMembership(agent)` 已移除，仅在方法仍在时作兜底。
* 两者都拿不到 → 退回 agent 自身字段；绝不臆造名字（名字是消息路由与恢复重绑的键）。
*/
function memberIdentityOf$1(ctx, agent) {
	let id = "";
	let name = "";
	const own = agent;
	try {
		/**
		* r32：宿主 `namesOf(agent)` 的返回值是 `{ self, parent }`（`self` = 从 root 起的斜杠路径，
		* 如 `lead/dev-t1-xxx`），**没有 `name` 字段**。旧代码只读 `named.name`，于是名字恒为空、
		* 反查 binding 只能靠 id —— 而这条 NULL 路径没有任何日志，真机上表现为「事件来了也不记账」。
		* 现在按宿主真实形状读 `self`（仍保留 `name` 兼容旧桩/旧宿主）。
		*/
		const candidate = readServiceQuietly(ctx, "subagents")?.namesOf?.(agent);
		const path = typeof candidate?.self === "string" && candidate.self !== "" ? candidate.self : typeof candidate?.name === "string" ? candidate.name : "";
		if (path !== "") name = path.split("/").pop() ?? "";
		if (typeof own?.id === "string") id = own.id;
	} catch {}
	if (id === "" || name === "") try {
		const membership = ctx.agentTeams?.tryMembership?.(agent);
		if (membership && typeof membership === "object") {
			if (id === "" && typeof membership.id === "string") id = membership.id;
			if (name === "" && typeof membership.name === "string") name = membership.name;
		}
	} catch {}
	if (id === "" && typeof own?.id === "string") id = own.id;
	if (name === "" && typeof own?.name === "string") name = own.name;
	return {
		id,
		name
	};
}
/**
* `agent/created` 订阅：**装 member-scoped 模型路由**（AC-22 真正生效的地方）+ 拿实际路由做漂移审计。
*
* 两步顺序不能反：先在事件内装路由（宿主 await 本监听结束后才放行成员首个请求），
* 装成功就记 `installed`；装不上（宿主 ctx 形状不认识）才退回宿主自报的 `model`。
*/
function registerAgentCreated(ctx, handler) {
	if (typeof ctx.on !== "function") {
		ctx.logger?.warn?.("[auto-team] 宿主未提供事件订阅，成员将按 provider 默认模型运行");
		return false;
	}
	try {
		subscribeHostEvent(ctx, "agent/created", (payload) => {
			const parsed = parseAgentCreated(payload);
			if (!parsed) return;
			try {
				let identity = parsed.member;
				let installed;
				if (parsed.agent !== void 0) {
					const resolved = memberIdentityOf$1(ctx, parsed.agent);
					if (resolved.id !== "") identity = {
						...identity,
						id: resolved.id
					};
					if (resolved.name !== "") identity = {
						...identity,
						name: resolved.name
					};
					const route = takePendingRoute([
						identity.name,
						parsed.member.name,
						identity.id,
						parsed.member.id
					]);
					if (route !== void 0 && installMemberRoute(parsed.agent, route) !== null) installed = route;
				}
				const actual = installed ?? parsed.model ?? null;
				trackPendingActual([
					identity.name,
					identity.id,
					parsed.member.name,
					parsed.member.id
				], actual);
				handler({
					member: identity,
					...parsed.model === void 0 ? {} : { model: parsed.model },
					...installed === void 0 ? {} : { installed }
				});
			} catch (error) {
				ctx.logger?.warn?.(`[auto-team] agent/created 处理失败（${messageOf$2(error)}）`);
			}
		});
		return true;
	} catch (error) {
		ctx.logger?.warn?.(`[auto-team] agent/created 订阅失败（${messageOf$2(error)}）`);
		return false;
	}
}
/**
* 解析 `agent/created` payload；认不出的形状返回 null（宁可不审计，也不写错值）。
* 真实形状 `{ agent, source, signal? }`；也接受 `{ member: { id, name }, model }` 这类上报形状。
*/
function parseAgentCreated(payload) {
	if (!payload || typeof payload !== "object") return null;
	const root = payload;
	const memberRaw = root.member ?? root.agent ?? root;
	if (!memberRaw || typeof memberRaw !== "object") return null;
	const id = typeof memberRaw.id === "string" ? memberRaw.id : "";
	const name = typeof memberRaw.name === "string" ? memberRaw.name : "";
	if (!id && !name) return null;
	const model = normalizeModel(root.model ?? memberRaw.model ?? root.route);
	const agent = root.agent;
	return {
		member: {
			id,
			name
		},
		...model ? { model } : {},
		...agent === void 0 ? {} : { agent }
	};
}
function messageOf$2(error) {
	return error instanceof Error ? error.message : String(error);
}
/**
* 队长 noWait 守卫的宿主绑定（AC-4 的唯一执行点）。
*
* **放行分支必须 `next()`**：`tools/execute` 是 waterfall，漏调就把这次工具执行吞掉
* （模型看到「什么都没发生」，比被拒绝更难排查）。因此这里只有两条出口：
*   - 放行 → `next()`（原样交回下游）；
*   - 拒绝 → **不调** `next()`，直接返回拒绝对象（waterfall 短路）。
*
* 三级降级写死在这里（U1：短路返回形状未在真实宿主实测）：
*   - L1（本实现）：返回 `ToolGuardRejection`，命令不执行，模型收到 code + message；
*   - L2（L1 形状若被宿主拒收时的退路）：把拒绝分支改成 `throw new Error(verdict.message)`，
*     命令同样不执行，模型看到的是错误而不是结果对象；
*   - L3（`ctx.on` 不存在 / 订阅直接抛错）：不注册守卫，warn 一次，降级为提示词自律
*     —— QA-REPORT 必须记为「未验证」，**不得**算 AC-4 通过。
*
* 失败模式一律 fail-open：判定异常、入参形状不认识、非 bash 工具都**放行**。
* 守卫的误杀代价（拦住队长正常工作）远高于漏拦一次（anti-goal 1）。
*/
function registerToolGuard(ctx, decide) {
	if (!(typeof ctx.on === "function")) {
		ctx.logger?.warn?.("[auto-team] 宿主未提供 ctx.on：noWait 守卫未装配，队长仍可能前台同步长等待");
		return () => {};
	}
	const listener = (...args) => {
		const next = args[args.length - 1];
		const nextFn = typeof next === "function" ? next : null;
		const request = guardRequestOf(args[0]);
		if (request === null) return nextFn === null ? void 0 : nextFn();
		let verdict;
		try {
			verdict = decide(request);
		} catch (error) {
			ctx.logger?.warn?.(`[auto-team] noWait 守卫判定异常，本次放行（${messageOf$2(error)}）`);
			return nextFn === null ? void 0 : nextFn();
		}
		if (verdict === void 0 || verdict.allow !== false) return nextFn === null ? void 0 : nextFn();
		return {
			ok: false,
			code: verdict.code,
			message: verdict.message,
			command: verdict.command
		};
	};
	try {
		const dispose = subscribeHostEvent(ctx, "tools/execute", listener);
		return typeof dispose === "function" ? () => {
			try {
				dispose();
			} catch {}
		} : () => {};
	} catch (error) {
		ctx.logger?.warn?.(`[auto-team] noWait 守卫订阅失败，队长仍可能前台同步长等待（${messageOf$2(error)}）`);
		return () => {};
	}
}
/** 从 `tools/execute` 的第一个入参取 `{name, arguments, agent}`；形状不认识返回 `null`（→ 放行）。 */
function guardRequestOf(payload) {
	const exec = toolExecutionOf(payload);
	if (exec === null) return null;
	const name = exec.name;
	if (typeof name !== "string" || name === "") return null;
	const agent = exec.agent;
	const id = agent !== null && typeof agent === "object" ? agent.id : void 0;
	return {
		toolName: name,
		args: exec.arguments,
		agentId: typeof id === "string" && id !== "" ? id : null
	};
}
/** 工具执行对象：`exec` 本身，或被我们自己包成 `{ exec }` 的形态（与 agentOfToolEvent 同一口径）。 */
function toolExecutionOf(payload) {
	if (payload === null || typeof payload !== "object") return null;
	const wrapped = payload.exec;
	if (wrapped !== null && wrapped !== void 0 && typeof wrapped === "object") return wrapped;
	return payload;
}
/** 订阅的四类宿主事件（顺序即订阅顺序，测试按此断言）。 */
const TRIGGER_EVENT_NAMES = [
	"agent/status",
	"subagent/end",
	"agent/error",
	"tools/result"
];
/**
* r36③：**只在队长 agent 自己的作用域**上补订的两类「成员终结」事件。
*
* 宿主对 `subagent/end` / `agent/error` 做的是带 scope carrier 的定向派发
* （见 r36 ROOT-CAUSE §2），只挂通用的 `ctx.on + {global:true}` 订阅在真机上可能一条都收不到。
* 这里在队长的 `agent.ctx` 上再订一份：作用域正是 carrier 的比对对象，判定仍复用同一个 handler。
*/
const CAPTAIN_TRIGGER_EVENT_NAMES = ["subagent/end", "agent/error"];
/**
* 订阅四类宿主事件 → Trigger 归一化（AC-12 的唯一 payload 读取点）。
*
* 与 `onMemberProgress` 的分工：那个只管「成员有实质产出」（停滞判定的基线），
* 这个只把**事件原样**交给 handler，判定口径（去重/幂等/该不该推进）在 `team/trigger.ts`。
*
* 语义：`tools/result` 的监听签名是 `(exec, result)`，这里统一包成 `{ exec, result }`
* 具名对象再交出去 —— 消费侧不必再记参数位序；其余三类单参事件原样传 payload。
*
* 降级（U2：四个事件的名字/payload 形状未在真实宿主实测）：
*   - 任一事件订阅抛错 → `degraded: true` + warn，其余事件照常订阅（少一路不等于全废）；
*   - `ctx.on` 完全不存在 → `degraded: true`，四类推进全部退回 `watcher.tick` 的 poll 通路，
*     因此「事件源关闭后四类各有一次推进」仍成立（AC-18）。
*/
function onHostTriggerEvents(ctx, handler) {
	if (typeof ctx.on !== "function") {
		ctx.logger?.warn?.("[auto-team] 宿主未提供 ctx.on：Trigger 事件源不可用，四类推进退回轮询兜底");
		return {
			stop() {},
			degraded: true
		};
	}
	const disposers = [];
	let failed = 0;
	for (const name of TRIGGER_EVENT_NAMES) try {
		const dispose = subscribeHostEvent(ctx, name, (...args) => {
			try {
				handler(name, payloadOfEvent(name, args));
			} catch (error) {
				ctx.logger?.warn?.(`[auto-team] Trigger 事件处理失败（${name}：${messageOf$2(error)}）`);
			}
		});
		if (typeof dispose === "function") disposers.push(dispose);
	} catch (error) {
		failed += 1;
		ctx.logger?.warn?.(`[auto-team] 订阅 ${name} 失败：该类 Trigger 退回轮询兜底（${messageOf$2(error)}）`);
	}
	return {
		degraded: failed > 0,
		stop() {
			while (disposers.length > 0) {
				const dispose = disposers.pop();
				try {
					dispose?.();
				} catch {}
			}
		}
	};
}
/**
* r36③：在队长 agent 的 `agent.ctx` 上补订「成员终结」事件（与上者同一个 handler，同源判定）。
*
* `apply` 时刻 `currentInitiator()` 通常还是空，所以**能订上就订、订不上返回 `degraded`**；
* 装配层在捕获到队长工具结果（异步链内）时再调一次即可。
* 监听器异常自己兜住：事件处理里还有 store/bridge 写入，绝不能抛回宿主总线。
*/
function onCaptainScopedTriggerEvents(ctx, handler) {
	const scope = agentContextOf(captainAgentOf(ctx));
	if (scope === null) return {
		stop() {},
		degraded: true
	};
	const disposers = [];
	for (const name of CAPTAIN_TRIGGER_EVENT_NAMES) try {
		const dispose = scope.on(name, (...args) => {
			try {
				handler(name, payloadOfEvent(name, args));
			} catch (error) {
				ctx.logger?.warn?.(`[auto-team] 队长作用域 Trigger 事件处理失败（${name}：${messageOf$2(error)}）`);
			}
		});
		if (typeof dispose === "function") disposers.push(dispose);
	} catch (error) {
		ctx.logger?.warn?.(`[auto-team] 队长作用域订阅 ${name} 失败：${messageOf$2(error)}`);
	}
	return {
		degraded: disposers.length === 0,
		stop() {
			while (disposers.length > 0) {
				const dispose = disposers.pop();
				try {
					dispose?.();
				} catch {}
			}
		}
	};
}
/**
* 订阅根作用域 `session/event`（后提交追加流，r13 AC-3 的用量事件源）。
*
* 为什么不在这里解析字段：payload 形状**未实测**（U1），归一化全部交给纯函数
* `team/usage.ts` 的 `usageOfSessionEvent`（可单测、可 fail-open）；本文件只负责订阅本身。
*
* fail-open 语义（与 `onHostTriggerEvents` 同一纪律）：
*   - `ctx.on` 不存在 → warn + `degraded: true`，用量显示「不可得」，装配继续；
*   - 订阅抛错 → warn + `degraded: true`，绝不冒泡到 entry（否则整条插件不激活）；
*   - 监听器内 handler 抛错 → warn，不影响宿主事件链（宿主虽隔离，自己兜一层才看得到原因）。
*/
function onSessionEvents(ctx, handler) {
	if (typeof ctx.on !== "function") {
		ctx.logger?.warn?.("[auto-team] 宿主未提供 ctx.on：session/event 不可用，token 用量显示「不可得」");
		return {
			stop() {},
			degraded: true
		};
	}
	let dispose;
	try {
		dispose = subscribeHostEvent(ctx, "session/event", (...args) => {
			try {
				handler(args.length <= 1 ? args[0] : args);
			} catch (error) {
				ctx.logger?.warn?.(`[auto-team] 用量事件处理失败（session/event：${messageOf$2(error)}）`);
			}
		});
	} catch (error) {
		ctx.logger?.warn?.(`[auto-team] 订阅 session/event 失败：token 用量显示「不可得」（${messageOf$2(error)}）`);
		return {
			stop() {},
			degraded: true
		};
	}
	return {
		degraded: false,
		stop() {
			if (typeof dispose !== "function") return;
			try {
				dispose();
			} catch {}
		}
	};
}
/** 事件 payload 归一化：只做「参数位序 → 具名对象」，不解析业务字段（U2 未实测，读字段等于猜）。 */
function payloadOfEvent(name, args) {
	if (name === "tools/result") return {
		exec: args[0],
		result: args[1]
	};
	if (args.length === 1) return args[0];
	if (args.length === 0) return void 0;
	return args;
}
/**
* 主 session（队长）的 agent：只走**已实测**通道 `ctx.agents.currentInitiator()`。
*
* apply 期这个值通常是 `undefined`（它只在工具执行期有值），所以队长模型能力位
* 今天几乎必然是 `unsupported` —— 这正是 U3 未验证时的诚实结果（anti-goal 5：不假称生效）。
* 任何宿主侧异常都吞掉返回 `null`：能力位缺失只能让「模型没生效」显示出来，不能拖垮装配。
*/
function captainAgentOf(ctx) {
	try {
		return ctx.agents?.currentInitiator?.() ?? null;
	} catch {
		return null;
	}
}
/**
* 主 session 的事件作用域（`agent.ctx` 形状）。
*
* 与 `installCaptainRoute` 必须同源（同一个 `captainAgentOf`）：先探测后安装，
* 否则会出现「探测说能装、安装拿不到」的自相矛盾状态。
*/
function captainAgentScopeOf(ctx) {
	return agentContextOf(captainAgentOf(ctx));
}
/**
* 把队长模型路由装到主 session 的 `agent.ctx` 上（AC-2 / AC-3 的唯一生效路径）。
*
* 语义与成员路由**完全一致**（`system-prompt/assemble` 记录本轮生效值 + `agent/request`
* 改写调用配置并剔除继承的 `reasoningEffort`），因此直接复用 `installMemberRoute`，
* 不再写第二套改写实现（同一类风险只留一道实现）。
*
* 返回 `null` = 拿不到主 session 作用域 → 调用方落 `unsupported` 并回显配置，**不假装生效**。
*/
function installCaptainRoute(ctx, route) {
	const agent = captainAgentOf(ctx);
	if (agent === null) return null;
	return installMemberRoute(agent, route);
}
// src/host/tools.ts
const NOT_ENABLED = "自动团队未启用：请在输入框内的「自动团队」选项处启用后再试。";
/**
* 受理成功文案（r14 AC-1）：**逐字**，被 PRD/TECHNICAL 与测试同时 grep。
* 它必须同时回答三件事：已经接下、成员还在后台、失败去哪儿看 —— 少一句用户就会去轮询。
*/
const DISPATCH_ACCEPTED_TEXT = "已接受派发：成员在后台创建，失败会显示在活动流";
/**
* 未装配自动派发时的降级说明（只可能出现在单测桩里：生产装配层 `host/index.ts` 必定接线）。
*
* 为什么不是「直接失败」：`test/bridge.test.ts` 的 dispatch 用例构造 `buildToolSpecs` 时
* 没有 autoDispatch 却要求同步派发成功，那是 r13 的既有契约。这里的处理是**如实降级**：
* 走回同步 `bridge.act`，返回真实结果并显式 `accepted:false` —— 既不假装受理，也不让旧行为失效。
*/
const DISPATCH_SYNC_NOTE = "派发端口未装配（宿主未接自动派发），本次退回同步派发：返回时成员已创建。";
/**
* 幂等确认文案（r16 AC-6）：计划已由 `auto_team_plan` 落盘后自动派发时，队长仍可能按旧习惯
* 显式调一次 dispatch。它不是一个错误（`PLAN_ALREADY_DISPATCHED` 是面板 `act('dispatch')` 的拒绝码，
* 不属于工具语义）—— 工具层把同一个准入结果翻译成「已受理、本次没重复起人」，零 kick、零 spawn。
* **逐字**被 PRD/TECHNICAL 与测试 grep，改文案等于改给用户看的契约。
*/
const DISPATCH_ALREADY_TEXT = "此前已自动派发：成员已在运行，本次未重复起人";
/**
* `auto_team_status` 的消息投影（r28）：默认精简，别让 200 条历史消息撑爆队长上下文。
*
* 账本本身仍然保留全量（`RunState.messages` 上限 200），这里只决定「回给模型看多少」：
*  - 默认最近 8 条、单条正文截断 400 字，并给 `messagesTotal` 让队长知道「还有多少没看到」；
*  - 需要全文时显式传 `detail:'full'`（最近 20 条、正文不截断，等价于精简化之前的返回值）。
*/
const STATUS_MESSAGES_COMPACT_LIMIT = 8;
const STATUS_MESSAGES_FULL_LIMIT = 20;
const STATUS_MESSAGE_BODY_MAX = 400;
/**
* t3：三个工具共用的可选 `runId` 解析与归属判定。
*
* - 缺省（没传/空白）= 沿用现有「活动 run」逻辑，行为一字不改；
* - 传了就必须命中**本会话**的 run：不存在或属于别的会话一律 `NOT_FOUND`，
*   **绝不静默回退到活动 run**（跨 run 收口时发错人的根因）。
*/
function runIdOf(args) {
	const raw = args.runId;
	return typeof raw === "string" && raw.trim() !== "" ? raw.trim() : void 0;
}
function runTargetError(store, sessionId, runId) {
	if (runId === void 0) return null;
	const state = store.load(runId);
	if (state === null || state.plan.sessionId !== sessionId) return {
		ok: false,
		code: "NOT_FOUND",
		error: `找不到运行 ${runId}（会话里没有这个 run）`
	};
	return null;
}
/** 一条消息的投影：正文超长时截断并标 `truncated`+`bodyChars`，其余字段原样保留。 */
function messageBrief(message, maxBody) {
	const body = typeof message.body === "string" ? message.body : "";
	const codePoints = Array.from(body);
	const truncated = maxBody !== null && codePoints.length > maxBody;
	return {
		at: message.at,
		from: message.from,
		to: message.to,
		...message.taskId === void 0 ? {} : { taskId: message.taskId },
		...message.toMemberId === void 0 ? {} : { toMemberId: message.toMemberId },
		...message.messageId === void 0 ? {} : { messageId: message.messageId },
		body: truncated ? `${codePoints.slice(0, maxBody).join("")}…` : body,
		...truncated ? {
			truncated: true,
			bodyChars: codePoints.length
		} : {}
	};
}
/**
* 状态工具附带的返工清单来自账本。账本读不到（运行文件损坏，或测试替身没实现 `load`）时
* 只丢这一项可选信息，不能把整个 `auto_team_status` 打挂 —— 它是队长唯一的观测口，
* 读不到返工清单不该连带看不到任务与成员。
*/
function runForRework(store, runId) {
	if (runId === void 0) return null;
	try {
		return store.load(runId);
	} catch {
		return null;
	}
}
/**
* r64：`auto_team_status` 的「为什么卡在返工/失败」投影（只列 `rework` / `failed`）。
*
* 为什么要这个段：状态工具是队长唯一能看见「没人推进」的窗口。只有 `status: 'rework'`
* 时，队长不知道上次门禁退出码、也不知道续跑消息为什么没送到（`lastDispatchError`），
* 于是只能凭感觉重派 —— 有了这三个字段，重派/改验收/取消是可以判断的。
*
* `maxAttempts` 取 `config.MAX_ATTEMPTS`：`ToolsDeps` 里没有设置页读数（返工上限的生效点
* 在 `dispatchReady` 的 `deps.maxAttempts()`），这里只做展示口径，不参与任何判定。
*/
function reworkTaskBriefsOf(state) {
	if (state === null) return [];
	return state.plan.tasks.filter((task) => task.status === "rework" || task.status === "failed").map((task) => {
		const exitCode = task.evidence?.exitCode;
		return {
			taskId: task.id,
			attempts: task.attempts ?? 0,
			maxAttempts: 3,
			...typeof exitCode === "number" ? { lastExitCode: exitCode } : {},
			reasons: task.review?.reasons ?? [],
			...task.lastDispatchError === void 0 ? {} : { lastDispatchError: task.lastDispatchError }
		};
	});
}
/** 成员投影（dispatch 与 status 工具共用的那一份，避免两处字段慢慢分叉）。 */
function memberBrief(member) {
	return {
		memberId: member.memberId,
		name: member.name,
		roleId: member.roleId,
		taskId: member.taskId,
		status: member.status,
		modelRoute: member.modelRoute
	};
}
/**
* 当前会话 id：面板按会话隔离，工具必须**认到同一个会话**——否则就是「面板里开关打开了，
* 工具还一律回未启用」，用户看到的是「开了自动团队但它从不干活」。
*
* 宿主真实形状是 `ToolDefinition.execute(args, exec: ToolRunContext)`：`exec` 上**没有**
* `sessionId` / `session` 字段，只有 `agent: Agent { readonly id: SessionId }`
* （`cordis_inspect_query` 的 `ToolExecutionInput` 声明可在 HOST-EVENTS.md 查到），
* 所以**必须优先读 `agent.id`**。r11 修复前这里只认 `sessionId` / `session.id`，
* 真机上一律退回 `'current'`：面板把开关记在真实会话 id 上，工具却查 `'current'`，
* 于是七个工具全部返回 NOT_ENABLED。`sessionId` / `session.id` 保留为简化形状
* （面板 HTTP 入口、单测桩）的兜底。
*/
function sessionOf(meta) {
	const value = meta;
	return value?.agent?.id ?? value?.sessionId ?? value?.session?.id ?? "current";
}
/**
* 宿主 `exec.agent.id`（成员的 SessionId）；取不到返回 undefined。
*
* 与 `sessionOf` 的区别：这里**不做** `'current'` 兜底 —— 成员判定必须拿到真实 id，
* 否则一个没有 agent 的调用就可能撞上某个 memberId 为 `'current'` 的脏数据。
*/
function agentIdOf(meta) {
	const id = meta?.agent?.id;
	return typeof id === "string" && id.trim() !== "" ? id : void 0;
}
/**
* 反查「本次工具调用是不是某个成员发起的」。
*
* 判据只有一条：`exec.agent.id` 与某个 run 的 `bindings[].memberId` 相同且 `!retired`
* （`apply` 时宿主给成员的 SessionId 就是 binding 里记下的 memberId）。多个 run 命中时
* 取 `plannedAt` 最大的那份（计划越新越相关），同一时刻再用 `createdAt`、`runId` 兜底，
* 保证结果确定而不是依赖目录遍历顺序。
*
* **按请求 taskId 命中归属（复用成员 + r91 丢失 binding 的修正）**：同一个 memberId 名下
* 可能有多张卡（`bindings` 追加多条），只按「最新一条」解析会让成员拿第二张卡后，receipt
* 仍被当成首张卡的身份而回 FORBIDDEN、status 也永远显示首张卡。所以调用方给了 `taskId`
* 时先在（给了 `runId` 就只在该 run）精确找 `memberId` 相同、`!retired`、
* `binding.taskId === taskId` 的那条绑定；找不到再看 `plan.tasks` 里**该任务 `memberId`
* 就是本成员**、且该成员对这张卡**没有任何退休绑定记录**的归属（r91：复用成员的 t3 卡
* 因并发合并丢过 binding，不能因此把本人提交拒成 FORBIDDEN；而 r56 明确退休的绑定仍不提供
* 身份）。两者都命中不到（或没给 taskId）才退化成「该成员最新一条未退休绑定」的旧行为。
* **只按归属命中**，不因为「run 里有这个 taskId」就放行——别人名下的任务仍解析不到本成员身份。
*
* **只判身份，不判开关**：这里刻意不看 `settings.enabled`——身份解析与准入是两件事。
* 成员自助（status/receipt）的准入必须再叠一层 `memberSelfServiceOf`：开关关闭时
* 两个工具都要回 tools.ts 的 `NOT_ENABLED` 原文案，不能一个放行一个被桥拦。
*/
function memberIdentityOf(deps, meta, taskId, runId) {
	const agentId = agentIdOf(meta);
	if (agentId === void 0) return null;
	const wanted = typeof taskId === "string" && taskId.trim() !== "" ? taskId.trim() : void 0;
	const wantedRun = typeof runId === "string" && runId.trim() !== "" ? runId.trim() : void 0;
	if (wanted !== void 0) {
		const exact = memberExactIdentity(deps, agentId, wanted, wantedRun);
		if (exact !== null) return identityViewOf(exact);
	}
	if (wantedRun !== void 0) {
		const state = deps.store.load(wantedRun);
		const local = state === null ? null : memberIdentityInState(state, agentId);
		if (local !== null) return identityViewOf(local);
	}
	const hit = memberIdentityAcrossRuns(deps, agentId);
	if (hit === null) return null;
	return identityViewOf(hit);
}
function identityViewOf(hit) {
	return {
		runId: hit.state.plan.runId,
		sessionId: hit.state.plan.sessionId,
		binding: hit.binding,
		task: hit.task
	};
}
/**
* 指定任务上的**精确归属**：未退休绑定，或（r91）无任何退休绑定记录时按 `plan.task.memberId`
* 认领。给了 `runId` 只在那一份 run 里找（跨 run 同名 taskId 不会串）。
*/
function memberExactIdentity(deps, agentId, taskId, runId) {
	let best = null;
	const consider = (state) => {
		const hit = memberOwnershipInState(state, agentId, taskId);
		if (hit === null) return;
		if (best === null || newerBinding(state, best.state)) best = {
			state,
			binding: hit.binding,
			task: hit.task
		};
	};
	if (runId !== void 0) {
		const state = deps.store.load(runId);
		if (state !== null) consider(state);
	} else for (const summary of deps.store.list()) {
		const state = deps.store.load(summary.runId);
		if (state !== null) consider(state);
	}
	return best;
}
/**
* 一份 run 里该成员的有效身份：优先最新一条未退休绑定；一条活的都没有时，才看
* `plan.memberId` 指向本人、且没有任何退休绑定记录的卡（r91 丢失 binding 的复核人/本人）。
*/
function memberIdentityInState(state, agentId) {
	const latest = latestBindingFor(state, agentId, void 0);
	if (latest !== void 0) {
		const task = state.plan.tasks.find((item) => item.id === latest.taskId);
		if (task !== void 0) return {
			state,
			binding: latest,
			task
		};
	}
	for (const task of state.plan.tasks) {
		if (task.memberId !== agentId) continue;
		const hit = memberOwnershipInState(state, agentId, task.id);
		if (hit !== null) return {
			state,
			binding: hit.binding,
			task: hit.task
		};
	}
	return null;
}
function memberOwnershipInState(state, agentId, taskId) {
	const owned = state.bindings.filter((binding) => binding.memberId === agentId && binding.taskId === taskId);
	const active = latestBindingFor(state, agentId, taskId);
	if (active !== void 0) {
		const task = state.plan.tasks.find((item) => item.id === taskId);
		return task === void 0 ? null : {
			binding: active,
			task
		};
	}
	if (owned.length > 0) return null;
	const task = state.plan.tasks.find((item) => item.id === taskId);
	if (task === void 0 || task.memberId !== agentId) return null;
	const template = latestBindingFor(state, agentId, void 0);
	return {
		binding: {
			taskId: task.id,
			roleId: task.roleId,
			memberId: agentId,
			name: template?.name ?? agentId,
			spawnedAt: template?.spawnedAt ?? state.plannedAt ?? 0
		},
		task
	};
}
/**
* 跨 run 找成员的最新有效身份（每份 run 的判据见 {@link memberIdentityInState}）。
* 多个 run 命中时取 `plannedAt` 最大的那份（同一时刻按 `createdAt`、`runId` 兜底）。
*/
function memberIdentityAcrossRuns(deps, agentId) {
	let best = null;
	for (const summary of deps.store.list()) {
		const state = deps.store.load(summary.runId);
		if (state === null) continue;
		const hit = memberIdentityInState(state, agentId);
		if (hit === null) continue;
		if (best === null || newerBinding(state, best.state)) best = hit;
	}
	return best;
}
/** 一份 run 里该成员最新的未退休绑定；给了 `taskId` 时只匹配绑定到该任务的那条。 */
function latestBindingFor(state, agentId, taskId) {
	let found;
	for (const binding of state.bindings) {
		if (binding.memberId !== agentId || binding.retired === true) continue;
		if (taskId !== void 0 && binding.taskId !== taskId) continue;
		if (found === void 0 || binding.spawnedAt >= found.spawnedAt) found = binding;
	}
	return found;
}
/**
* 成员自助的唯一准入谓词（r30 边界修正）：身份命中 **且** run 所属队长会话的开关仍开着。
*
* 为什么必须叠这一层：开关是「团队停用」的总闸，成员自助只是同一团队里的受限视图，
* 不能因为调用者恰好有绑定就绕过闸门。修正前 status 在开关关闭时照样回成员视图，
* receipt 却被 `bridge.act` 的 `preflightGate` 拦下并回桥层文案（多两个字「先」、无句号）——
* 「一个放行一个拒绝 + 两处文案」对用户是纯噪音。现在两个工具共用这一个谓词，
* 关闭时都回本文件的 `NOT_ENABLED` 原文案；开启时都放行，receipt 仍走 `bridge.act` 同一道门禁。
*/
function memberSelfServiceOf(deps, meta, taskId, runId) {
	const member = memberIdentityOf(deps, meta, taskId, runId);
	if (member === null) return null;
	return deps.bridge.enabled(member.sessionId) ? member : null;
}
/**
* 成员名下（同一份 run 里）的任务 id 列表：绑定归属 + 任务上的 memberId，去重保序。
*
* 只用于 FORBIDDEN 文案：复用成员时「你以为自己只有一张卡」是最常见的误判，把名下全部
* 任务直接列出来，比再说一遍规则更能让调用方一眼对上号。
*/
function memberTaskIdsOf(deps, member) {
	const state = deps.store.load(member.runId);
	if (state === null) return [];
	const ids = [];
	const add = (id) => {
		if (!ids.includes(id)) ids.push(id);
	};
	const known = new Set(state.plan.tasks.map((task) => task.id));
	for (const binding of state.bindings) {
		if (binding.memberId !== member.binding.memberId || binding.retired === true) continue;
		if (known.has(binding.taskId)) add(binding.taskId);
	}
	for (const task of state.plan.tasks) if (task.memberId === member.binding.memberId) add(task.id);
	return ids;
}
/**
* t3：成员自助请求（status / review）的身份解析 —— 解析到身份后**锁死到 binding 所属的 runId**。
*
* 现场证据（r54）：自动验收成员 `qa-review-4xln27` 两次读 `t1` 得到互相矛盾的状态
* （先「已通过」再「运行中」）——它没带 runId 时落到了当时的活动 run（r56 的 `t1` 正在跑）。
* `taskId`（如 `t1`）在每个 run 里都存在，靠「活动 run」猜必然串，所以这里：
*  - 请求给了 `taskId`：必须命中**本成员未退休绑定上的那个任务**。命中不到**不回落**到
*    「最新绑定」去猜（`memberIdentityOf` 那里为了 receipt 的兼容会退化，这里不行），
*    直接回 FORBIDDEN 并带本次 taskId + 名下任务列表；
*  - 请求给了 `runId`：必须等于该 binding 所在的 run，不等就拒绝，绝不改投活动 run；
*  - 通过了就只返回这一个身份，调用方（status/review）用它返回/执行，不再自己解析 run。
*
* 返回 `null` = 「根本不是成员」：调用方照旧回 `NOT_ENABLED`，与既有文案一致。
*/
function memberForRequest(deps, meta, requestedTaskId, requestedRunId) {
	const member = memberSelfServiceOf(deps, meta, requestedTaskId, requestedRunId);
	if (member === null) return null;
	if (requestedTaskId !== void 0 && member.binding.taskId !== requestedTaskId) {
		const owned = memberTaskIdsOf(deps, member);
		return {
			ok: false,
			code: "FORBIDDEN",
			error: `只能操作被派发给自己的任务：本次请求的 taskId 为「${requestedTaskId}」，你名下任务为 ${owned.length === 0 ? "（无）" : owned.join("、")}；${requestedTaskId} 不是你被派发的任务`
		};
	}
	if (requestedRunId !== void 0 && requestedRunId !== member.runId) return {
		ok: false,
		code: "FORBIDDEN",
		error: `只能操作自己所属 run 的任务：本次请求的 runId 为「${requestedRunId}」，你的任务绑定在 run「${member.runId}」（taskId「${member.binding.taskId}」）；不同 run 里可能有同名 taskId，不会替你猜`
	};
	return {
		ok: true,
		member
	};
}
/**
* t18：复核身份解析（auto_team_review 专用）—— 只按 agentId 认成员，不要求目标 taskId
* 等于 binding.taskId（自动召集的 QA 成员绑在 pending[0] 上，却要验整批 t3/t4…）。
* 身份本身仍按请求 taskId/runId 精确优先（r91：成员名下卡丢了 binding 时凭 plan.memberId
* 归属仍能解析出本人身份）；「目标任务是否存在于本 run」的校验保持不变。
*
* 与 memberForRequest 的差别只在「目标任务归属」这一条：
*  - runId 仍锁死到 binding 所在的那份 run（给了错 runId 照样 FORBIDDEN，文案不变）；
*  - 目标 taskId 必须真实存在于该 run 的 plan 里（不在 → 沿用归属拒绝文案）；
* 放行后由 bridge.act('reviewTask') 再做「评审人不得是原作者」与任务状态校验。
*
* 返回 `null` = 「根本不是成员」：调用方照旧回 `NOT_ENABLED`，与既有文案一致。
*/
function memberForReviewRequest(deps, meta, requestedTaskId, requestedRunId) {
	const member = memberSelfServiceOf(deps, meta, requestedTaskId, requestedRunId);
	if (member === null) return null;
	if (requestedRunId !== void 0 && requestedRunId !== member.runId) return {
		ok: false,
		code: "FORBIDDEN",
		error: `只能操作自己所属 run 的任务：本次请求的 runId 为「${requestedRunId}」，你的任务绑定在 run「${member.runId}」（taskId「${member.binding.taskId}」）；不同 run 里可能有同名 taskId，不会替你猜`
	};
	const state = deps.store.load(member.runId);
	if (state === null || !state.plan.tasks.some((task) => task.id === requestedTaskId)) {
		const owned = memberTaskIdsOf(deps, member);
		return {
			ok: false,
			code: "FORBIDDEN",
			error: `只能操作被派发给自己的任务：本次请求的 taskId 为「${requestedTaskId}」，你名下任务为 ${owned.length === 0 ? "（无）" : owned.join("、")}；${requestedTaskId} 不是你被派发的任务`
		};
	}
	return {
		ok: true,
		member
	};
}
/** 两条命中的优先级：plannedAt 大的胜；再按 createdAt；最后按 runId 字典序（确定性）。 */
function newerBinding(next, prev) {
	if (next.plannedAt !== prev.plannedAt) return next.plannedAt > prev.plannedAt;
	if (next.plan.createdAt !== prev.plan.createdAt) return next.plan.createdAt > prev.plan.createdAt;
	return next.plan.runId > prev.plan.runId;
}
/**
* 本次 run 最终写进 `RunState.project` 的工作区（r19）。
*
* 顺序：`deps.workspaceOf(sessionId)`（会话 cwd / 注册表反查）→ 装配层兜底 `deps.workspace`。
* `workspaceOf` 是装配层注入的外部回调：它抛错只代表「这次取不到」，回退到兜底即可，
* 绝不能让一次计划落盘因为宿主读不到工作区而失败（fail-open 到旧行为）。
*/
function workspaceFor(deps, sessionId) {
	let own;
	try {
		const value = deps.workspaceOf?.(sessionId);
		own = typeof value === "string" ? value.trim() : void 0;
	} catch {
		own = void 0;
	}
	if (own !== void 0 && own !== "") return own;
	const fallback = (deps.workspace ?? "").trim();
	return fallback === "" ? void 0 : fallback;
}
function taskBrief(task) {
	return {
		id: task.id,
		title: task.title,
		roleId: task.roleId,
		dependsOn: task.dependsOn,
		status: task.status,
		memberId: task.memberId,
		acceptance: task.acceptance
	};
}
function rejectedOf(result) {
	if (!result.rejected) return null;
	return {
		ok: false,
		code: result.rejected.code,
		error: result.rejected.message,
		notices: result.notices
	};
}
/**
* 任务输入的 JSON Schema（`auto_team_plan` 与 `auto_team_add_tasks` **共用一份**）。
*
* 两个工具收的是同一种条目：分开写就会在「plan 有 writeScopes、add_tasks 忘了」这类
* 细枝末节上分叉，而模型看不见的字段等于不存在（它会照旧不声明写域）。
*/
const TASK_ITEM_SCHEMA = {
	type: "object",
	properties: {
		id: {
			type: "string",
			description: "任务 id，缺省按 t1/t2… 生成（追加时不得与既有 id 重复）"
		},
		title: {
			type: "string",
			description: "写清要实现什么 + 关键文件与符号，尽量带 path:line 行号（如 src/host/tools.ts:1158；成员据此直接跳到该段，不要写「看一下相关代码」）；一行结论在前，细节在后"
		},
		roleId: {
			type: "string",
			description: "执行该任务的角色 id"
		},
		dependsOn: {
			type: "array",
			items: { type: "string" },
			description: "依赖的任务 id（可指向既有任务，也可指向同批新任务）"
		},
		acceptance: {
			type: "string",
			description: "验收命令（门禁据此产出证据）；不能是空白字符串，空验收会整批拒绝。输出会进上下文，长输出请自行收窄（如 | tail -20）"
		},
		writeScopes: {
			type: "array",
			items: { type: "string" },
			description: "写域：本任务预计改动的文件或目录（目录边界互斥，冲突的任务排队等待，释放后通知）"
		},
		requireRedProof: {
			type: "boolean",
			description: "是否要求先红证明（默认 false）：true 时本任务回执必须带有效 redProof —— 在未修复的代码上运行新测试并让退出码非 0 的证据；缺失/无效则转返工"
		}
	},
	required: ["title", "roleId"]
};
/**
* 草稿任务的「调用方认得出的标识」：显式 id 优先，否则按 `buildPlan` 的规则补 `t<index+1>`。
*
* 拒绝文案里必须出现任务 id（AC-6 的判据之一），而此刻 `buildPlan` 可能还没跑，
* 所以 id 生成规则要跟它一致——不一致就会出现「报 t2、实际落 t3」这种最难查的漂移。
*/
function draftIdOf(task, index) {
	const id = typeof task?.id === "string" ? task.id.trim() : "";
	return id === "" ? `t${index + 1}` : id;
}
/**
* 写域归一（工具侧唯一入口，AC-12/AC-13）：任一条非法 → 整批拒绝。
*
* 这里**必须**调 `plan/scope.ts`，不许内联 `startsWith` 之类的判据：
* 目录边界规则（`src/host` 冲突 `src/host/bridge.ts`、不冲突 `src/hostile.ts`）只有一处实现，
* 工具侧再写一份就会与 dispatch 侧的冲突判定分叉。
*/
function normalizeDraftScopes(tasks) {
	const out = [];
	for (const [index, raw] of tasks.entries()) {
		if (raw === null || typeof raw !== "object") return {
			ok: false,
			error: `新增任务的第 ${index + 1} 条不是对象`
		};
		const normalized = normalizeWriteScopes(raw.writeScopes);
		if (!normalized.ok) return {
			ok: false,
			error: `写域不合法（任务 ${draftIdOf(raw, index)}）：${normalized.error}`
		};
		const next = { ...raw };
		if (normalized.scopes.length > 0) next.writeScopes = normalized.scopes;
		else delete next.writeScopes;
		out.push(next);
	}
	return {
		ok: true,
		tasks: out
	};
}
/**
* 空验收整批拒绝文案（AC-6）：没有违规任务时返回 `null`。
*
* **所有**违规任务一次列全（不是报第一条就停）：模型下一轮要能一次改对，
* 否则会陷入「改一条、再被拒一条」的往返。可自动选中的任务顺带给出完整命令。
*/
function emptyAcceptanceOf(tasks, scripts) {
	const violations = tasks.filter((task) => task.acceptance.trim() === "").map((task) => ({
		id: task.id,
		title: task.title
	}));
	if (violations.length === 0) return null;
	const suggestions = /* @__PURE__ */ new Map();
	for (const violation of violations) {
		const task = tasks.find((item) => item.id === violation.id);
		suggestions.set(violation.id, suggestAcceptance({
			title: task?.title ?? "",
			writeScopes: task?.writeScopes,
			scripts
		}));
	}
	return emptyAcceptanceError(violations, suggestions);
}
/**
* 已收口 run 的追加拒绝文案（AC-10）：含 runId 与当前状态中文。
*
* 判定权归 `extendPlan`（它才知道哪些状态算收口），这里只在它拒绝之后**补齐上下文**：
* 光有「计划已取消，不能再追加任务」模型不知道该换 runId 还是该开新计划。
*/
function closedRunReason(plan, runId) {
	if (plan.status !== "cancelled" && plan.status !== "terminated") return null;
	return `该 run ${runId} ${plan.status === "cancelled" ? "已取消" : "已终止"}，不能再追加任务（请先 auto_team_plan 开新计划）`;
}
function buildToolSpecs(deps) {
	return [
		{
			name: `${TOOL_PREFIX}plan`,
			description: `把一个目标拆成有依赖的任务图并生成执行计划（不创建任何成员）。每个任务需要 roleId 与 acceptance（可执行的验收命令）。**单任务计划合法**：哪怕只有一件小事、只改一处，也必须走这里拆成 1 个任务并派 1 个成员去做——简单任务同样属于团队，队长不自己动手。**分配模式 allocation**（可选，缺省自动推导）：小改动、串行或强耦合的改动 → \`solo\`（单 agent 串行，并发上限固定为 1）；只有 ≥2 个互不依赖、写域不重叠、可并行的独立变更才用 \`team\`（多 agent 协作）。**切卡按变更单元**（一个可独立验收的完整变更），不按文件数硬切：≤3 个文件只是软提示而非上限；同角色任务由同一成员续聊推进，不为每张卡新建 agent。验收命令必须真能执行（exit 0 才算过），可直接用：${ACCEPTANCE_TEMPLATES.join(" / ")}（尖括号换成实际值）。返回 runId，派发时必须带上它；后续要加任务用 auto_team_add_tasks，不要新开计划。**改代码任务的默认路径**：判断为需要修改代码后，先 plan 再 dispatch；计划落盘即自动派发，不必等用户确认。`,
			parameters: {
				type: "object",
				properties: {
					goal: {
						type: "string",
						description: "要达成的目标（revise=true 时是「本次修订的新要求」，会作为「需求修订」段落追加，不覆盖原目标）"
					},
					maxConcurrent: {
						type: "integer",
						description: "并发上限，缺省使用设置页的并发上限（再受宿主上限约束），硬上限 8"
					},
					allocation: {
						type: "string",
						enum: ["solo", "team"],
						description: "分配模式：solo=单 agent 串行（maxConcurrent 固定 1）；team=多 agent 并行协作。缺省自动推导：小改动/串行/强耦合→solo，只有 ≥2 个互不依赖、写域不重叠、可并行的独立变更才 team；revise 时保持原计划分配模式（显式给出不同值会被拒绝）"
					},
					tasks: {
						type: "array",
						description: "任务列表（依赖必须指向同一列表里的 id；1 条也合法）。revise=true 时：id 命中既有任务=更新其目标/验收，无 id 或新 id=追加任务",
						items: TASK_ITEM_SCHEMA
					},
					revise: {
						type: "boolean",
						description: "显式声明「这是对在跑需求的修改」。只有队长判断本次输入是同一需求的修订时才传 true；不传时一律新建 run（不相关的新需求不并入旧计划）"
					},
					runId: {
						type: "string",
						description: "revise=true 时要并入的 runId；缺省取当前会话最近的非终态 run"
					},
					changeSummary: {
						type: "string",
						description: "revise=true 时的变更要点（会原样写进给在跑成员的直达消息与任务卡修订说明）"
					},
					cancelledTaskIds: {
						type: "array",
						items: { type: "string" },
						description: "revise=true 时被新需求作废的任务 id（转 cancelled，面板可见作废原因）"
					},
					cancelReason: {
						type: "string",
						description: "revise=true 时作废任务的统一原因；缺省由修订说明生成"
					}
				},
				required: ["goal", "tasks"]
			},
			async handler(args, meta) {
				const sessionId = sessionOf(meta);
				if (!deps.bridge.enabled(sessionId)) return {
					ok: false,
					error: NOT_ENABLED
				};
				const scoped = normalizeDraftScopes(Array.isArray(args.tasks) ? args.tasks : []);
				if (!scoped.ok) return {
					ok: false,
					code: "BAD_REQUEST",
					error: scoped.error
				};
				const at = deps.now();
				const goal = typeof args.goal === "string" ? args.goal : "";
				const explicitMax = typeof args.maxConcurrent === "number" ? args.maxConcurrent : void 0;
				const allocationArg = args.allocation;
				if (allocationArg !== void 0 && allocationArg !== "solo" && allocationArg !== "team") return {
					ok: false,
					code: "BAD_REQUEST",
					error: `allocation 只能是 solo 或 team（收到「${String(allocationArg)}」）`
				};
				const newPlanMax = explicitMax ?? deps.defaultConcurrency?.();
				const revise = args.revise === true;
				const requestedRunId = typeof args.runId === "string" ? args.runId.trim() : "";
				const openRuns = deps.store.list().filter((summary) => summary.sessionId === sessionId && summary.status !== "cancelled" && summary.status !== "terminated").sort((left, right) => right.createdAt - left.createdAt);
				if (revise) {
					const target = requestedRunId === "" ? openRuns[0] === void 0 ? null : deps.store.load(openRuns[0].runId) : deps.store.load(requestedRunId);
					if (target === null) {
						if (requestedRunId !== "") return {
							ok: false,
							code: "NOT_FOUND",
							error: `找不到要修订的 run：${requestedRunId}`
						};
					} else if (target.plan.sessionId !== sessionId) return {
						ok: false,
						code: "NOT_FOUND",
						error: `run ${target.plan.runId} 不属于当前会话，拒绝并入（请确认 runId）`
					};
					else if (target.plan.status === "cancelled" || target.plan.status === "terminated") {
						const label = target.plan.status === "cancelled" ? "已取消" : "已终止";
						return {
							ok: false,
							code: "BAD_REQUEST",
							error: `run ${target.plan.runId} ${label}，不能再并入需求修订；请去掉 revise 或换一个在跑的 runId 开新计划`
						};
					} else {
						if (allocationArg !== void 0 && allocationArg !== target.plan.allocation) return {
							ok: false,
							code: "BAD_REQUEST",
							error: `修订不能改变分配模式（计划 allocation=${target.plan.allocation ?? "未记录"}）；要切换 solo/team 请去掉 revise 新开计划`
						};
						const outcome = await deps.bridge.revise(sessionId, target.plan.runId, {
							goal,
							changeSummary: typeof args.changeSummary === "string" ? args.changeSummary : void 0,
							cancelledTaskIds: Array.isArray(args.cancelledTaskIds) ? args.cancelledTaskIds.map((id) => String(id ?? "")) : void 0,
							cancelReason: typeof args.cancelReason === "string" ? args.cancelReason : void 0,
							tasks: scoped.tasks,
							maxConcurrent: explicitMax
						});
						if (!outcome.ok) return {
							ok: false,
							code: outcome.code,
							error: outcome.reason
						};
						deps.autoDispatch?.(sessionId, outcome.plan.runId, "plan-saved");
						return {
							ok: true,
							mode: outcome.mode,
							runId: outcome.plan.runId,
							plannedAt: target.plannedAt,
							maxConcurrent: outcome.plan.maxConcurrent,
							...outcome.plan.allocation === void 0 ? {} : {
								allocation: outcome.plan.allocation,
								allocationReason: outcome.plan.allocationReason
							},
							tasks: outcome.plan.tasks.map(taskBrief),
							ready: readyTasks(outcome.plan.tasks),
							blocked: blockedTasks(outcome.plan.tasks),
							members: deps.bridge.snapshot(sessionId).members.length,
							added: outcome.added.map(taskBrief),
							updated: outcome.updated.map(taskBrief),
							cancelled: outcome.cancelled.map(taskBrief),
							skipped: outcome.skipped,
							stopped: outcome.stopped,
							stopFailed: outcome.stopFailed,
							notified: outcome.notified,
							notifyFailed: outcome.notifyFailed,
							goal: outcome.plan.goal,
							revisions: outcome.plan.revisions ?? [],
							note: `已并入需求修订（mode=${outcome.mode}）：更新 ${outcome.updated.length}、追加 ${outcome.added.length}、作废 ${outcome.cancelled.length}；在跑成员已按新需求通知 ${outcome.notified.length} 人。`
						};
					}
				}
				const activeOther = openRuns[0]?.runId;
				const draft = buildPlan({
					sessionId,
					goal,
					maxConcurrent: newPlanMax,
					allocation: allocationArg,
					tasks: scoped.tasks
				}, uniqueRunId(deps.store, sessionId, at), at);
				if (!draft.ok) return {
					ok: false,
					code: "BAD_REQUEST",
					error: draft.reason
				};
				const emptyAcceptance = emptyAcceptanceOf(draft.plan.tasks, deps.scripts);
				if (emptyAcceptance !== null) return {
					ok: false,
					code: "BAD_REQUEST",
					error: emptyAcceptance
				};
				const workspace = workspaceFor(deps, sessionId);
				const state = {
					version: 3,
					plan: draft.plan,
					plannedAt: at,
					messages: [],
					bindings: [],
					routeAudits: [],
					...workspace === void 0 ? {} : { project: workspace }
				};
				deps.store.save(state);
				deps.autoDispatch?.(sessionId, draft.plan.runId, "plan-saved");
				return {
					ok: true,
					mode: "created",
					runId: draft.plan.runId,
					plannedAt: state.plannedAt,
					maxConcurrent: draft.plan.maxConcurrent,
					allocation: draft.plan.allocation,
					allocationReason: draft.plan.allocationReason,
					tasks: draft.plan.tasks.map(taskBrief),
					ready: readyTasks(draft.plan.tasks),
					blocked: blockedTasks(draft.plan.tasks),
					members: 0,
					...activeOther === void 0 ? {} : { activeRunId: activeOther },
					note: `计划已保存；符合依赖与并发条件的任务会自动派发，无需再手动调用 dispatch。` + (activeOther === void 0 ? "" : `当前会话还有在跑的 run ${activeOther}；若这次是对它的需求修订，请传 revise=true 与 runId=${activeOther}`)
				};
			}
		},
		{
			name: `${TOOL_PREFIX}dispatch`,
			description: "按依赖顺序派发就绪任务并创建成员（并发受 maxConcurrent 与宿主上限限制）。必须带 plan 返回的 runId。**本工具受理后立即返回**（accepted/dispatching）：成员在后台创建，你不需要、也不应该在同一轮等待成员；进度用 auto_team_status 查，失败了会在下一次返回里看到。**幂等确认**：若计划已自动派发，本工具返回 `alreadyDispatched:true`，不会重复起人。",
			parameters: {
				type: "object",
				properties: { runId: {
					type: "string",
					description: "auto_team_plan 返回的 runId（必填）"
				} },
				required: ["runId"]
			},
			async handler(args, meta) {
				const sessionId = sessionOf(meta);
				if (!deps.bridge.enabled(sessionId)) return {
					ok: false,
					error: NOT_ENABLED
				};
				const runId = typeof args.runId === "string" ? args.runId.trim() : "";
				if (runId === "") return {
					ok: false,
					error: "auto_team_dispatch 必须带 runId：先调用 auto_team_plan 生成计划，再用它返回的 runId 派发（计划必须早于成员创建）。"
				};
				const admission = deps.bridge.precheckDispatch(sessionId, runId);
				if (!admission.ok) {
					if (admission.code === "PLAN_ALREADY_DISPATCHED") {
						const snapshot = deps.bridge.snapshot(sessionId);
						return {
							ok: true,
							accepted: true,
							dispatching: true,
							alreadyDispatched: true,
							runId: snapshot.runId ?? runId,
							planStatus: snapshot.planStatus,
							ready: [],
							tasks: snapshot.tasks.map(taskBrief),
							members: snapshot.members.map(memberBrief),
							notices: [DISPATCH_ALREADY_TEXT]
						};
					}
					return {
						ok: false,
						code: admission.code,
						error: admission.message
					};
				}
				if (deps.autoDispatch === void 0) {
					const result = await deps.bridge.act(sessionId, {
						type: "dispatch",
						runId
					});
					const rejected = rejectedOf(result);
					if (rejected) return rejected;
					const snapshot = result.snapshot;
					return {
						ok: true,
						accepted: false,
						dispatching: false,
						runId: snapshot.runId,
						planStatus: snapshot.planStatus,
						ready: admission.ready,
						tasks: snapshot.tasks.map(taskBrief),
						members: snapshot.members.map(memberBrief),
						notices: [...result.notices ?? [], DISPATCH_SYNC_NOTE]
					};
				}
				deps.autoDispatch(sessionId, runId, "manual");
				const snapshot = deps.bridge.snapshot(sessionId);
				return {
					ok: true,
					accepted: true,
					dispatching: true,
					runId: admission.runId,
					planStatus: snapshot.planStatus,
					ready: admission.ready,
					tasks: snapshot.tasks.map(taskBrief),
					members: snapshot.members.map(memberBrief),
					notices: [DISPATCH_ACCEPTED_TEXT]
				};
			}
		},
		{
			name: `${TOOL_PREFIX}status`,
			description: `读取当前会话的执行计划、成员状态、门禁证据、消息账本、记忆注入预算与角色列表。默认精简：messages 只留最近 ${STATUS_MESSAGES_COMPACT_LIMIT} 条、单条正文截断 ${STATUS_MESSAGE_BODY_MAX} 字，并给 messagesTotal 总数（要看全文就传 detail:'full'）。**只读**：先查 \`enabled\`，确认开关打开后才决定是否 plan/dispatch；未启用时不要创建成员或计划。`,
			parameters: {
				type: "object",
				properties: {
					detail: {
						type: "string",
						enum: ["compact", "full"],
						description: `compact（默认）：消息只留最近 ${STATUS_MESSAGES_COMPACT_LIMIT} 条、正文截断 ${STATUS_MESSAGE_BODY_MAX} 字；full：最近 ${STATUS_MESSAGES_FULL_LIMIT} 条、正文不截断`
					},
					runId: {
						type: "string",
						description: "不传 = 当前会话的活动运行（最近一个未终止的 run）；跨 run 收口时传它"
					},
					taskId: {
						type: "string",
						description: "成员会话：指定自己名下的任务卡（不同 run 可能有同名 taskId，配合 runId 锁定）"
					}
				},
				required: []
			},
			async handler(args, meta) {
				const sessionId = sessionOf(meta);
				const requestedRunId = runIdOf(args);
				const requestedTaskId = typeof args.taskId === "string" && args.taskId.trim() !== "" ? args.taskId.trim() : void 0;
				if (!deps.bridge.enabled(sessionId)) {
					const resolved = memberForRequest(deps, meta, requestedTaskId, requestedRunId);
					if (resolved === null) return runTargetError(deps.store, sessionId, requestedRunId) ?? {
						ok: false,
						error: NOT_ENABLED
					};
					if (!resolved.ok) return resolved;
					const member = resolved.member;
					const evidence = member.task.evidence;
					return {
						ok: true,
						view: "member",
						runId: member.runId,
						taskId: member.task.id,
						task: {
							id: member.task.id,
							title: member.task.title,
							status: member.task.status,
							acceptance: member.task.acceptance,
							dependsOn: member.task.dependsOn,
							...evidence === void 0 ? {} : { evidence }
						},
						notice: "成员视角：只显示你自己被派发的任务；完成后用 auto_team_receipt 提交回执（门禁由宿主执行）。其它工具在成员会话不可用。"
					};
				}
				const targetError = runTargetError(deps.store, sessionId, requestedRunId);
				if (targetError) return targetError;
				const snapshot = deps.bridge.snapshot(sessionId, requestedRunId);
				const detail = args?.detail === "full" ? "full" : "compact";
				const limit = detail === "full" ? STATUS_MESSAGES_FULL_LIMIT : STATUS_MESSAGES_COMPACT_LIMIT;
				const messages = snapshot.messages.slice(-limit);
				const runState = runForRework(deps.store, snapshot.runId);
				const reworkTasks = reworkTaskBriefsOf(runState);
				const allocation = runState?.plan.allocation ?? snapshot.allocation;
				const allocationReason = runState?.plan.allocation === void 0 ? snapshot.allocationReason : runState.plan.allocationReason;
				return {
					ok: true,
					enabled: snapshot.enabled,
					runId: snapshot.runId,
					planStatus: snapshot.planStatus,
					plannedAt: snapshot.plannedAt,
					...allocation === void 0 ? {} : {
						allocation,
						...allocationReason === void 0 ? {} : { allocationReason }
					},
					progress: progressOf(snapshot.tasks),
					concurrency: snapshot.concurrency,
					tasks: snapshot.tasks.map((task) => ({
						...taskBrief(task),
						awaitingReceipt: task.awaitingReceipt,
						evidence: task.evidence ? {
							exitCode: task.evidence.exitCode,
							command: task.evidence.command,
							at: task.evidence.at
						} : void 0
					})),
					members: snapshot.members,
					detail,
					messages: messages.map((message) => messageBrief(message, detail === "full" ? null : STATUS_MESSAGE_BODY_MAX)),
					messagesTotal: snapshot.messages.length,
					messagesShown: messages.length,
					messagesTruncated: snapshot.messages.length > messages.length,
					routeAudits: snapshot.routeAudits,
					dispatch: (deps.dispatchReports?.(sessionId) ?? []).map((report) => ({
						cause: report.cause,
						attempted: report.attempted,
						started: report.started,
						failed: report.failed,
						skipped: report.skipped,
						errors: report.errors,
						...report.reason === void 0 ? {} : { reason: report.reason }
					})),
					memory: {
						injectedChars: snapshot.memory.injectedChars,
						budget: snapshot.memory.budget,
						truncated: snapshot.memory.truncated,
						files: snapshot.memory.files.map((file) => `${file.track}/${file.name}`)
					},
					roles: snapshot.roles.map((role) => ({
						id: role.id,
						name: role.name,
						model: role.model
					})),
					...reworkTasks.length === 0 ? {} : { reworkTasks }
				};
			}
		},
		{
			name: `${TOOL_PREFIX}message`,
			description: "给指定成员发直达消息（按 taskId 或成员名定位）。成员可续聊；中断后用同一成员继续。",
			parameters: {
				type: "object",
				properties: {
					taskId: {
						type: "string",
						description: "按任务定位成员"
					},
					memberName: {
						type: "string",
						description: "按成员名定位（优先于 taskId）"
					},
					text: { type: "string" },
					runId: {
						type: "string",
						description: "不传 = 当前会话的活动运行（最近一个未终止的 run）；跨 run 收口时传它"
					}
				},
				required: ["text"]
			},
			async handler(args, meta) {
				const sessionId = sessionOf(meta);
				if (!deps.bridge.enabled(sessionId)) return {
					ok: false,
					error: NOT_ENABLED
				};
				const runId = runIdOf(args);
				const targetError = runTargetError(deps.store, sessionId, runId);
				if (targetError) return targetError;
				const text = typeof args.text === "string" ? args.text : "";
				if (text.trim() === "") return {
					ok: false,
					error: "text 不能为空"
				};
				const taskId = typeof args.taskId === "string" && args.taskId.trim() !== "" ? args.taskId.trim() : void 0;
				const memberName = typeof args.memberName === "string" ? args.memberName.trim() : "";
				const snapshot = deps.bridge.snapshot(sessionId, runId);
				const byName = memberName === "" ? void 0 : snapshot.members.find((member) => member.name === memberName);
				if (memberName !== "" && !byName) return {
					ok: false,
					code: "NOT_FOUND",
					error: `找不到成员 ${memberName}：可用成员 ${snapshot.members.map((m) => m.name).join("、") || "（无）"}`
				};
				const memberId = byName?.memberId;
				const result = await deps.bridge.act(sessionId, {
					type: "message",
					memberId,
					taskId,
					text
				}, runId);
				const rejected = rejectedOf(result);
				if (rejected) return rejected;
				return {
					ok: true,
					notices: result.notices
				};
			}
		},
		{
			name: `${TOOL_PREFIX}receipt`,
			description: "提交任务回执：跑该任务的验收命令（门禁），通过则任务完成、失败则转返工并把证据回发给同一成员。",
			parameters: {
				type: "object",
				properties: {
					taskId: {
						type: "string",
						description: "任务 id"
					},
					note: {
						type: "string",
						description: "成员自述（写入证据说明）"
					},
					plainSummary: {
						type: "string",
						description: "任务结束时必须填写：用最直白易懂的中文 1–2 句说清做了什么、结果如何，给不懂技术的人看；不要写文件路径、命令、代码标识符或术语"
					},
					redProof: {
						type: "object",
						description: "先红证明（任务带 requireRedProof 时必填）：在没有修复的代码上运行新测试、退出码非 0 的证据；{command, exitCode, tail, at}，at 为证据产生时刻的 epoch 毫秒",
						properties: {
							command: {
								type: "string",
								description: "执行的红证命令（非空，≤2000 字符）"
							},
							exitCode: {
								type: ["number", "null"],
								description: "红证命令的退出码；必须是非 0 数字（0/null 不算先红）"
							},
							tail: {
								type: "string",
								description: "输出尾部（≤4000 字符）"
							},
							at: {
								type: "number",
								description: "证据产生时刻（epoch 毫秒）"
							}
						},
						required: [
							"command",
							"exitCode",
							"tail",
							"at"
						],
						additionalProperties: false
					},
					runId: {
						type: "string",
						description: "不传 = 当前会话的活动运行（最近一个未终止的 run）；跨 run 收口时传它"
					}
				},
				required: ["taskId"]
			},
			async handler(args, meta) {
				const sessionId = sessionOf(meta);
				const requestedTaskId = typeof args.taskId === "string" ? args.taskId.trim() : "";
				const requestedRunId = runIdOf(args);
				const leaderMode = deps.bridge.enabled(sessionId);
				const member = leaderMode ? null : memberSelfServiceOf(deps, meta, requestedTaskId, requestedRunId);
				if (!leaderMode && member === null) return {
					ok: false,
					error: NOT_ENABLED
				};
				const taskId = requestedTaskId;
				if (taskId === "") return {
					ok: false,
					error: "taskId 不能为空"
				};
				if (member !== null && taskId !== member.binding.taskId) {
					const owned = memberTaskIdsOf(deps, member);
					return {
						ok: false,
						code: "FORBIDDEN",
						error: `只能提交被派发给自己的任务回执：本次请求的 taskId 为「${taskId}」，你名下任务为 ${owned.length === 0 ? "（无）" : owned.join("、")}；${taskId} 不是你被派发的任务`
					};
				}
				const note = typeof args.note === "string" && args.note.trim() !== "" ? args.note : void 0;
				const plainSummary = typeof args.plainSummary === "string" && args.plainSummary.trim() !== "" ? args.plainSummary : void 0;
				const redProof = args.redProof === void 0 ? void 0 : args.redProof;
				const targetSessionId = member === null ? sessionId : member.sessionId;
				const runId = requestedRunId;
				const targetError = runTargetError(deps.store, targetSessionId, runId);
				if (targetError) return targetError;
				const result = await deps.bridge.act(targetSessionId, {
					type: "receipt",
					taskId,
					note,
					plainSummary,
					redProof
				}, runId);
				const rejected = rejectedOf(result);
				if (rejected) return rejected;
				const task = result.snapshot.tasks.find((item) => item.id === taskId);
				return {
					ok: true,
					taskId,
					status: task?.status,
					evidence: task?.evidence ? {
						command: task.evidence.command,
						exitCode: task.evidence.exitCode,
						tail: task.evidence.tail,
						artifacts: task.evidence.artifacts
					} : void 0,
					notices: result.notices
				};
			}
		},
		{
			name: `${TOOL_PREFIX}review`,
			description: "人工验收结论：只下结论，不跑命令，不写代码。verdict=pass 任务完成并写入验收记录；verdict=fail 打回返工（attempts+1，并把 reasons 逐条作为必改项发回原作者）。任务必须处于待验收（review）；评审人不得是原作者 —— 不能验自己写的任务。",
			parameters: {
				type: "object",
				properties: {
					taskId: {
						type: "string",
						description: "待验收任务 id"
					},
					verdict: {
						type: "string",
						enum: ["pass", "fail"],
						description: "pass=通过（完成）；fail=打回返工"
					},
					reasons: {
						type: "array",
						items: { type: "string" },
						description: "结论理由；fail 时每条都作为返工必改项发回原作者"
					},
					runId: {
						type: "string",
						description: "不传 = 当前会话的活动运行（最近一个未终止的 run）；跨 run 收口时传它"
					}
				},
				required: ["taskId", "verdict"]
			},
			async handler(args, meta) {
				const sessionId = sessionOf(meta);
				const requestedRunId = runIdOf(args);
				const taskId = typeof args.taskId === "string" ? args.taskId.trim() : "";
				const leaderMode = deps.bridge.enabled(sessionId);
				if (!leaderMode && memberSelfServiceOf(deps, meta, taskId, requestedRunId) === null) return {
					ok: false,
					error: NOT_ENABLED
				};
				if (taskId === "") return {
					ok: false,
					error: "taskId 不能为空"
				};
				if (args.verdict !== "pass" && args.verdict !== "fail") return {
					ok: false,
					error: "verdict 只接受 pass 或 fail"
				};
				const verdict = args.verdict;
				const reasons = (Array.isArray(args.reasons) ? args.reasons : []).map((item) => typeof item === "string" ? item.trim() : "").filter((item) => item !== "");
				let member = null;
				if (!leaderMode) {
					const resolved = memberForReviewRequest(deps, meta, taskId, requestedRunId);
					if (resolved === null) return {
						ok: false,
						error: NOT_ENABLED
					};
					if (!resolved.ok) return resolved;
					member = resolved.member;
				}
				const targetSessionId = member === null ? sessionId : member.sessionId;
				const runId = member === null ? requestedRunId : member.runId;
				const targetError = runTargetError(deps.store, targetSessionId, runId);
				if (targetError) return targetError;
				const result = await deps.bridge.act(targetSessionId, {
					type: "reviewTask",
					taskId,
					verdict,
					reasons
				}, runId, member === null ? void 0 : { memberId: member.binding.memberId });
				const rejected = rejectedOf(result);
				if (rejected) return rejected;
				const task = result.snapshot.tasks.find((item) => item.id === taskId);
				return {
					ok: true,
					runId: result.snapshot.runId ?? runId,
					taskId,
					status: task?.status,
					review: task?.review,
					notices: result.notices
				};
			}
		},
		{
			name: `${TOOL_PREFIX}memory`,
			description: "读写团队记忆（双轨 md）：track=public 为跨项目公共记忆，track=project 为当前项目记忆。write 支持 importance（P0 铁律 / P1 教训 / P2 默认）与 topic；正文按主题文件合并、自动判重并受每文件 40 条配额约束。action=expand 按内联索引里的 ID（mem://<track>/<stem>#<hash12>）取回原文——上下文里只内联了 ID+标题+首句，要读完整内容必须显式展开，不要凭标题猜正文。action=curate 把旧 run-*.md / lessons-*.md 的失败证据提炼进 pitfalls.md，dryRun 缺省 true：先预览，再 dryRun:false 执行。",
			parameters: {
				type: "object",
				properties: {
					action: {
						type: "string",
						enum: [
							"list",
							"read",
							"write",
							"expand",
							"curate"
						]
					},
					track: {
						type: "string",
						enum: ["public", "project"]
					},
					name: {
						type: "string",
						description: "write 时的主题/文件名（如 pitfalls 或 pitfalls.md）；read 时是文件名"
					},
					body: {
						type: "string",
						description: "兼容旧写入（与 text 二选一）"
					},
					text: {
						type: "string",
						description: "新写入；单条，或多行（每行一条）"
					},
					importance: {
						type: "string",
						enum: [
							"P0",
							"P1",
							"P2"
						],
						description: "缺省 P2"
					},
					topic: {
						type: "string",
						description: "显式主题 id；缺省按正文路由"
					},
					supersedes: {
						type: "string",
						description: "要取代的旧正文（只能配一条正文）"
					},
					id: {
						type: "string",
						description: "action=expand 的记忆 ID（mem://<track>/<stem>#<hash12>，来自内联索引）"
					},
					depth: {
						type: "number",
						description: "action=expand 顺着关联 ID 继续展开的跳数（1~2，缺省 1）"
					},
					dryRun: {
						type: "boolean",
						description: "action=curate 的预演开关，缺省 true（不写盘）"
					}
				},
				required: ["action"]
			},
			async handler(args, meta) {
				const sessionId = sessionOf(meta);
				if (!deps.bridge.enabled(sessionId)) return {
					ok: false,
					error: NOT_ENABLED
				};
				const track = args.track === "public" ? "public" : "project";
				const name = typeof args.name === "string" ? args.name.trim() : "";
				if (args.action === "list") {
					const snapshot = deps.bridge.snapshot(sessionId);
					return {
						ok: true,
						budget: snapshot.memory.budget,
						injectedChars: snapshot.memory.injectedChars,
						truncated: snapshot.memory.truncated,
						files: snapshot.memory.files,
						quotas: snapshot.memory.quotas,
						legacyFileCount: snapshot.memory.legacyFileCount,
						inline: snapshot.memory.inline ?? [],
						omitted: snapshot.memory.omitted ?? [],
						projectDir: snapshot.memory.projectDir,
						...snapshot.memory.workspace === void 0 ? {} : { workspace: snapshot.memory.workspace },
						...snapshot.memory.degraded === true ? {
							degraded: true,
							degradeReason: snapshot.memory.degradeReason
						} : {}
					};
				}
				if (args.action === "expand") {
					const id = typeof args.id === "string" ? args.id.trim() : "";
					if (id === "") return {
						ok: false,
						code: "EXPAND_BAD_ID",
						error: "expand 需要 id（形如 mem://project/<文件名>）"
					};
					const depth = typeof args.depth === "number" ? args.depth : void 0;
					const expanded = deps.bridge.expandMemory(id, depth, sessionId);
					if (expanded.error !== void 0) return {
						ok: false,
						error: expanded.error
					};
					const payload = expanded.data;
					const single = payload.code === "OK" && payload.track !== null && payload.name !== null ? parseEntryFile(payload.body, {
						track: payload.track,
						file: payload.name,
						now: deps.now(),
						fallbackAt: deps.now()
					}).entries : [];
					const entry = single.length === 1 && /^- (?:\[P[012]\]|~~\[P[012]\])/.test(payload.body.trim()) ? single[0] : void 0;
					return {
						ok: payload.code === "OK",
						code: payload.code,
						message: payload.message,
						id: payload.id,
						track: payload.track,
						name: payload.name,
						body: payload.body,
						chars: payload.chars,
						truncated: payload.truncated,
						depth: payload.depth,
						related: payload.related,
						...entry === void 0 ? {} : {
							level: entry.level,
							revisions: entry.revisions,
							source: entry.source,
							at: entry.at
						}
					};
				}
				if (args.action === "curate") {
					const dryRun = args.dryRun !== false;
					const acted = await deps.bridge.act(sessionId, {
						type: "curateMemory",
						track,
						dryRun
					});
					const rejected = rejectedOf(acted);
					if (rejected) return rejected;
					return {
						ok: true,
						report: acted.curation,
						notices: acted.notices
					};
				}
				if (args.action === "read") {
					if (name === "") return {
						ok: false,
						error: "name 不能为空"
					};
					const read = await deps.bridge.readMemoryFile(track, name, void 0, sessionId);
					if (read.error !== void 0) return {
						ok: false,
						error: read.error
					};
					return {
						ok: true,
						...read.data
					};
				}
				const text = typeof args.text === "string" ? args.text : void 0;
				const body = typeof args.body === "string" ? args.body : void 0;
				if (text !== void 0 && body !== void 0 && text !== body) return {
					ok: false,
					code: "BAD_REQUEST",
					error: "text 与 body 只能给一个"
				};
				const raw = text ?? body ?? "";
				const allowed = topicCatalogOf(track).map((spec) => spec.id);
				let topic;
				if (name !== "") {
					const bare = name.replace(/\.md$/i, "");
					if (!allowed.includes(bare)) return {
						ok: false,
						code: "BAD_TOPIC",
						error: `主题「${name}」不在${track === "project" ? "项目" : "公共"}轨的允许列表里；允许：${allowed.join("、")}`
					};
					topic = bare;
				}
				if (args.topic !== void 0) {
					const rawTopic = String(args.topic).trim().replace(/\.md$/i, "");
					if (!allowed.includes(rawTopic)) return {
						ok: false,
						code: "BAD_TOPIC",
						error: `主题「${rawTopic}」不在${track === "project" ? "项目" : "公共"}轨的允许列表里；允许：${allowed.join("、")}`
					};
					if (topic !== void 0 && topic !== rawTopic) return {
						ok: false,
						code: "BAD_TOPIC",
						error: `name 与 topic 指向不同主题：${topic} / ${rawTopic}（只给一个即可）`
					};
					topic = rawTopic;
				}
				const level = args.importance === "P0" || args.importance === "P1" || args.importance === "P2" ? args.importance : "P2";
				if (args.importance !== void 0 && args.importance !== "P0" && args.importance !== "P1" && args.importance !== "P2") return {
					ok: false,
					code: "BAD_REQUEST",
					error: `importance 只能是 P0/P1/P2（收到「${String(args.importance)}」）`
				};
				const lines = raw.split("\n").map((line) => line.trim()).filter((line) => line !== "" && !/^#{1,6}\s/.test(line) && !/^(?:```|~~~)/.test(line) && !/^(?:-{3,}|\*{3,}|_{3,})$/.test(line));
				if (lines.length === 0) return {
					ok: false,
					code: "BAD_TEXT",
					error: "正文不能为空"
				};
				const supersedes = typeof args.supersedes === "string" ? args.supersedes.trim() : "";
				if (supersedes !== "" && lines.length !== 1) return {
					ok: false,
					code: "BAD_REQUEST",
					error: "supersedes 只能配一条正文"
				};
				const at = deps.now();
				const drafts = lines.slice(0, 20).map((line) => ({
					track,
					text: line,
					level,
					source: "队长",
					at,
					...topic === void 0 ? {} : { topic },
					...supersedes === "" ? {} : { supersedes }
				}));
				const mutated = deps.bridge.mutateMemory(track, drafts, sessionId);
				if (!mutated.ok) return {
					ok: false,
					code: mutated.code,
					error: mutated.message
				};
				return {
					ok: true,
					track,
					written: drafts.length,
					added: mutated.added,
					updated: mutated.updated,
					revived: mutated.revived,
					superseded: mutated.superseded,
					topics: mutated.topics,
					entries: mutated.entries,
					evicted: mutated.evicted,
					notices: mutated.notices,
					truncated: lines.length > 20
				};
			}
		},
		{
			name: `${TOOL_PREFIX}role`,
			description: "查看或修改角色（含为角色指定 provider/model）。内置角色可改不可删。",
			parameters: {
				type: "object",
				properties: {
					action: {
						type: "string",
						enum: [
							"list",
							"save",
							"remove"
						]
					},
					role: {
						type: "object",
						description: "角色对象（save 时必填）",
						properties: {
							id: { type: "string" },
							name: { type: "string" },
							duty: { type: "string" },
							skillIds: {
								type: "array",
								items: { type: "string" }
							},
							model: {
								type: "object",
								properties: {
									provider: { type: "string" },
									model: { type: "string" },
									reasoningEffort: {
										type: "string",
										enum: [
											"low",
											"medium",
											"high"
										]
									}
								}
							}
						},
						required: ["id", "name"]
					},
					roleId: { type: "string" }
				},
				required: ["action"]
			},
			async handler(args, meta) {
				const sessionId = sessionOf(meta);
				if (!deps.bridge.enabled(sessionId)) return {
					ok: false,
					error: NOT_ENABLED
				};
				if (args.action === "list") return {
					ok: true,
					roles: deps.roles.list().map((role) => ({
						id: role.id,
						name: role.name,
						duty: role.duty,
						skillIds: role.skillIds,
						model: role.model,
						builtin: role.builtin,
						modelNote: role.model ? void 0 : "未指定模型：按会话默认模型派发"
					}))
				};
				if (args.action === "remove") {
					const roleId = typeof args.roleId === "string" ? args.roleId.trim() : "";
					if (roleId === "") return {
						ok: false,
						error: "roleId 不能为空"
					};
					const result = await deps.bridge.act(sessionId, {
						type: "deleteRole",
						roleId
					});
					const rejected = rejectedOf(result);
					if (rejected) return rejected;
					return {
						ok: true,
						roleId,
						notices: result.notices
					};
				}
				const role = args.role;
				if (!role) return {
					ok: false,
					error: "save 需要 role 对象"
				};
				const result = await deps.bridge.act(sessionId, {
					type: "saveRole",
					role
				});
				const rejected = rejectedOf(result);
				if (rejected) return rejected;
				return {
					ok: true,
					role: deps.roles.get(role.id),
					notices: result.notices
				};
			}
		},
		{
			name: `${TOOL_PREFIX}add_tasks`,
			description: `往**已存在的**计划里追加任务（同一个 runId：不新建 run、面板不跳回空白）——任务跑到一半又想到新活时用它，不要重新 auto_team_plan。幂等：内容完全相同的条目进 skipped、added 为空、任务总数不变；原子：任一条验收为空 / 写域非法 / 依赖不存在或成环，整批拒绝且一条都不落盘。追加出来的任务一律处于待派发，下一次 auto_team_dispatch 会连它们一起捕获。验收命令必须真能执行（exit 0 才算过），可直接用：${ACCEPTANCE_TEMPLATES.join(" / ")}（尖括号换成实际值）。`,
			parameters: {
				type: "object",
				properties: {
					runId: {
						type: "string",
						description: "auto_team_plan 返回的 runId（必填；追加不会新建 run）"
					},
					tasks: {
						type: "array",
						description: "要追加的任务（id 缺省按 t<next> 递增；依赖可指向既有任务或同批任务）",
						items: TASK_ITEM_SCHEMA
					}
				},
				required: ["runId", "tasks"]
			},
			async handler(args, meta) {
				const sessionId = sessionOf(meta);
				if (!deps.bridge.enabled(sessionId)) return {
					ok: false,
					error: NOT_ENABLED
				};
				const runId = typeof args.runId === "string" ? args.runId.trim() : "";
				if (runId === "") return {
					ok: false,
					code: "NO_PLAN",
					error: "auto_team_add_tasks 必须带 runId：追加是「改变既有计划」而不是新建 run。先 auto_team_plan 拿 runId（或 auto_team_status 读当前的）。"
				};
				const state = deps.store.load(runId);
				if (!state || state.plan.sessionId !== sessionId) return {
					ok: false,
					code: "NOT_FOUND",
					error: `找不到运行 ${runId}：当前会话没有这个 runId（本工具不会新建 run，请先 auto_team_plan）`
				};
				const rawTasks = Array.isArray(args.tasks) ? args.tasks : [];
				if (rawTasks.length === 0) return {
					ok: false,
					code: "BAD_REQUEST",
					error: "tasks 不能为空：追加至少要带 1 条任务"
				};
				const scoped = normalizeDraftScopes(rawTasks);
				if (!scoped.ok) return {
					ok: false,
					code: "BAD_REQUEST",
					error: scoped.error
				};
				const emptyAcceptance = emptyAcceptanceOf(scoped.tasks.map((task, index) => ({
					id: draftIdOf(task, index),
					title: (task.title ?? "").trim(),
					acceptance: (task.acceptance ?? "").trim(),
					writeScopes: task.writeScopes
				})), deps.scripts);
				if (emptyAcceptance !== null) return {
					ok: false,
					code: "BAD_REQUEST",
					error: emptyAcceptance
				};
				const extended = extendPlan(state.plan, scoped.tasks, deps.now());
				if (!extended.ok) return {
					ok: false,
					code: "BAD_REQUEST",
					error: closedRunReason(state.plan, runId) ?? extended.reason
				};
				if (extended.added.length > 0) deps.store.save({
					...state,
					plan: extended.plan
				});
				if (extended.added.length > 0) deps.autoDispatch?.(sessionId, extended.plan.runId, "tasks-added");
				return {
					ok: true,
					runId: extended.plan.runId,
					added: extended.added,
					skipped: extended.skipped,
					tasks: extended.plan.tasks.length,
					ready: readyTasks(extended.plan.tasks),
					note: extended.added.length === 0 ? "所有条目与既有任务内容相同，已跳过（计划未改动，runId 不变）。" : "已追加进同一个计划（runId 不变）；下一次 auto_team_dispatch 会连新任务一起捕获。"
				};
			}
		}
	];
}
/** 注册全部工具（宿主缺 tools 服务时由 adapters 静默跳过）。 */
function registerTools(ctx, deps) {
	for (const spec of buildToolSpecs(deps)) registerTool(ctx, spec);
}
// src/host/prompt.ts
/** 硬约束（AC-1 的可 grep 特征句；r14 追加「受理后立即结束本轮」一条）：独立成段放在「工作方式」之前。 */
const CAPTAIN_CONSTRAINTS = [
	"- 你**不亲自干细活**：读文件、改代码、跑测试、修 bug 一律派给成员。",
	"- 你**只做三件事**：拆解目标、分派任务、验收结果。",
	"- **不要同步等长任务**：任何可能超过 5 秒的命令都必须后台执行（命令末尾加 `&`）或派给成员；前台 `sleep` 会被 noWait 守卫直接拒绝并返回错误码。",
	"- **派发后立即结束本轮，不要等待成员**：`auto_team_dispatch` 返回「已接受派发」即表示后台已接手；成员不是宿主队友、不需要你等，也不要在同一轮反复查状态或轮询——用户会带着进展回来。"
];
function captainSection(deps, sessionId) {
	const snapshot = deps.bridge.snapshot(sessionId);
	const lines = [
		"## 自动团队（队长视角）",
		"本插件按会话启用：开关是输入框工具条里的「自动团队」选项，状态以它和面板为准（本段不替你断言当前会话是否已开）。",
		"开关没开时 `auto_team_*` 工具会直接返回「未启用」：那时用一句话告诉用户在哪里打开，不要假设已开启、也不要自行创建成员。",
		"",
		"队长定位（硬约束，任何情况下都不得违反）：",
		...CAPTAIN_CONSTRAINTS,
		"",
		"工作方式（顺序不可颠倒）：",
		"1. **先判性质**（与仓库和语言都无关的语义规则）：只有「需要修改代码」的任务才组队。算「改代码」= 修改任何会被构建/运行/测试的源文件（不限语言与目录：`.ts`/`.tsx`/`.js`/`.vue`/`.go`/`.py`/`.java`/`.rs`/`.php`/`.sql` 等）以及构建/依赖/配置（`package.json`、`go.mod`、`pom.xml`、`requirements.txt`、`Makefile`、CI 配置等）；不算：纯问答、纯查证、只跑验证、只改文档（`*.md`、`docs/**`）。**拿不准一律按代码处理**：先 `auto_team_status` 再组队，不得因为路径不在示例里就判定不算。性质定了再定分配：小改动、串行或强耦合的改动→`solo`（单 agent 串行，一张卡足够）；只有 ≥2 个互不依赖、写域不重叠、可并行的独立变更才用 `team`（多 agent 协作）。",
		"2. **开关打开 + 改代码**：先 `auto_team_status` 确认 `enabled`，再 `auto_team_plan`（按上面判据传 `allocation`，缺省自动推导；计划落盘后自动派发），再 `auto_team_dispatch`（只做幂等确认）；开关打开时队长不得自己改代码（不得修改任何文件，包括不在 `src/` 下的文件）；受理后本轮立即结束，不等成员。切卡按变更单元（一个可独立验收的完整变更），≤3 个文件只是软提示；同角色任务由同一成员续聊推进，不为每张卡新建 agent。动手前先用你自己的话复述目标与问题（不对就追问）；多 agent 的前提是每张卡都能独立验证（有可执行验收），否则单 agent。",
		"3. **不组队**：纯问答、用户明确叫停、改文档、跑验证、单纯查证；开关关闭时零 `auto_team_*` 写操作。本段不判断当前会话是否启用，以 `auto_team_status` 的 `enabled` 为准。",
		"4. `auto_team_dispatch` **必须带 plan 返回的 runId**：它同时用于确认「你派的是刚给用户看的那份计划」。缺少 runId 会被直接拒绝——这是「计划早于第一个成员」的机械保证（AC-30），不要试图绕过。",
		"5. 成员是**可续聊**的独立 Agent：用 `auto_team_message` 直达消息，中断后用同一 memberId 继续（面板「继续」或 `resume`），不要重新创建同名成员。",
		"6. **完成必须过门禁**：任务从 running 到 done 唯一入口是 `auto_team_receipt`（host 会执行该任务的 acceptance 并记录命令、退出码、输出尾部）。成员口头说「做完了」、你读代码觉得「应该没问题」都不算完成；门禁失败的任务转 rework，其下游保持 blocked，你必须把失败证据发回原成员再改。验收只认真实产物（实跑输出、读回的值、diff），成员自述或「编译通过」不算；断言锁可观察行为，改回错误实现必须变红；返修先定位根因，不靠加守卫或重试掩盖。",
		"7. 团队记忆分公共与项目两轨，都是 md：相关约定优先 `auto_team_memory` 读取，沉淀时才写入。",
		"8. 面板（输入框内「自动团队」选项 + 右栏面板）是用户的可视入口与唯一状态来源；你的结论要与面板显示一致。",
		"9. **任务卡要小**（派发前自查）：切卡按变更单元（一个可独立验收的完整变更），≤3 个文件只是软提示而非硬上限；标题必须带 `path:line`；预计 >40 步就拆成两张卡；超过 60 步的设计要在派发前改小。每张卡以可验证状态收尾（未过验收不开始下一张依赖卡）；可强制执行的约定写成测试或校验，不追加提示词。"
	];
	const notes = [captainModelLineOf(snapshot.captainModel), memoryLineOf(snapshot.memory)].filter((line) => line !== "");
	if (notes.length > 0) lines.push("", ...notes);
	return lines.join("\n");
}
/**
* 队长模型一行（AC-2）：`host-default` 不写（未配置时不改变任何行为，也不占上下文）；
* `configured` 写逐字路由；`unsupported` 明说「未生效」——绝不把保留的配置说成已生效。
*/
function captainModelLineOf(view) {
	if (!view || view.source === "host-default") return "";
	if (view.source === "configured") return `队长模型：${view.value ?? ""}`.trim();
	return "队长模型：宿主暂不支持单独指定（配置已保留，未生效）";
}
/**
* 记忆一行（AC-8）：`truncated` 的语义已改成「有未内联条目」，于是文案不再使用旧的
* 旧标注，而是告诉模型「另外还有几条、怎么按 ID 取回」——超预算的那部分从「丢掉」变成「可按需展开」。
*/
function memoryLineOf(memory) {
	if (!memory) return "";
	const omitted = memory.omitted?.length ?? 0;
	const usage = `已内联 ${memory.injectedChars}/${memory.budget} 字符`;
	if (omitted > 0) return `团队记忆另有 ${omitted} 条未内联（${usage}）：按 \`mem://\` ID 用 \`auto_team_memory\`（action=expand）展开全文。`;
	if (memory.truncated) return `团队记忆超出注入预算（${usage}）：按 \`mem://\` ID 用 \`auto_team_memory\`（action=expand）展开全文。`;
	return "";
}
/**
* P0-3（r70）：常驻段落每次 assemble 都会调 `text()`，旧实现每次都重算整份
* `bridge.snapshot`（同步读盘 + 记忆解析）。同一次注册内按 TTL 缓存文本，TTL 取 watcher
* 同拍（1.5s）；`now` 可注入以便单测，不改 `captainSection` 的输出格式。
*/
function registerCaptainPrompt(ctx, deps, sessionId, now = Date.now) {
	let cache = null;
	registerPromptSection(ctx, {
		name: "auto-team",
		order: 900,
		content: () => {
			const at = now();
			if (cache !== null && at >= cache.at && at - cache.at < 1500) return cache.text;
			const text = captainSection(deps, sessionId);
			cache = {
				at,
				text
			};
			return text;
		}
	});
}
// src/host/http.ts
function buildHttpRoutes(deps) {
	return [
		{
			method: "GET",
			path: `${BRIDGE_ROUTE}/snapshot`,
			async handle(request) {
				const query = parseQuery(request.url);
				const sessionId = query.get("sessionId") ?? deps.defaultSessionId();
				const runId = query.get("runId");
				try {
					return { data: runId === void 0 ? deps.bridge.snapshot(sessionId) : deps.bridge.snapshot(sessionId, runId) };
				} catch (error) {
					if (error instanceof BridgeError) return { error: {
						code: error.code,
						message: error.message
					} };
					throw error;
				}
			}
		},
		{
			method: "GET",
			path: `${BRIDGE_ROUTE}/library`,
			async handle(request) {
				const query = parseQuery(request.url);
				const sessionId = query.get("sessionId") ?? deps.defaultSessionId();
				const runId = query.get("runId");
				const call = {
					...sessionId === "" ? {} : { sessionId },
					...runId === void 0 ? {} : { runId }
				};
				return { data: deps.library !== void 0 ? deps.library(call) : deps.bridge.library(call) };
			}
		},
		{
			method: "GET",
			path: `${BRIDGE_ROUTE}/memory`,
			async handle(request) {
				const query = parseQuery(request.url);
				const name = query.get("name") ?? "";
				if (name.trim() === "") return { error: "非法文件名" };
				const raw = query.get("track");
				if (raw === "skill") return deps.bridge.readSkillBody(name);
				const track = raw === "public" ? "public" : raw === "project" ? "project" : null;
				if (track === null) return { error: "track 必须是 public、project 或 skill" };
				const workspace = query.get("workspace");
				const sessionId = query.get("sessionId") ?? deps.defaultSessionId();
				return deps.bridge.readMemoryFile(track, name, workspace, sessionId);
			}
		},
		{
			method: "POST",
			path: `${BRIDGE_ROUTE}/act`,
			async handle(request) {
				let payload;
				try {
					payload = await request.json();
				} catch {
					return { error: "请求体不是合法 JSON" };
				}
				const body = payload;
				const sessionId = body?.sessionId ?? deps.defaultSessionId();
				if (!body?.action || typeof body.action.type !== "string") return { error: "缺少 action" };
				const hasRunId = body !== null && typeof body === "object" && Object.prototype.hasOwnProperty.call(body, "runId");
				return { data: await deps.bridge.act(sessionId, body.action, hasRunId ? body.runId : void 0) };
			}
		}
	];
}
function parseQuery(url) {
	const out = /* @__PURE__ */ new Map();
	if (!url) return out;
	const query = url.includes("?") ? url.slice(url.indexOf("?") + 1) : "";
	for (const pair of query.split("&")) {
		if (pair === "") continue;
		const index = pair.indexOf("=");
		const key = index < 0 ? pair : pair.slice(0, index);
		const value = index < 0 ? "" : pair.slice(index + 1);
		if (key !== "" && value !== "") out.set(key, decodeURIComponent(value));
	}
	return out;
}
function registerHttpBridge(ctx, deps) {
	const register = registerHttpRoutes;
	try {
		register(ctx, buildHttpRoutes(deps), BRIDGE_ROUTE);
		return true;
	} catch {
		return false;
	}
}
// src/host/team/deviation.ts
/**
* 队长亲手写文件的留痕（r11 F7 / AC-22~AC-24）。
*
* 为什么单独成模块：这里同时有「纯语义」（哪些工具算写文件、路径怎么归一、60 秒窗口怎么合并）
* 与「唯一的文件读写点」。合并语义一旦散到 bridge 里，就会出现「bridge 合一次、append 又合一次」
* 的双重计数，面板的 `×N` 与文件行数对不上 —— AC-24 的判据正是这两者必须一致。
*
* 三条硬约束（AC-23）：**fail-open**。任何异常（目录不可写、JSON 坏行、序列化失败）都只
* `warn` 一次并返回 false / 空数组，绝不抛给调用方 —— 留痕是审计旁路，不能让工具结果变红。
*
* 只记 `write` / `edit`：`bash` 里重定向写文件不记（PRD 的显式排除）。理由是 bash 命令里
* 的路径不可靠（可能写临时文件、可能是只读命令），误记比漏记更伤审计可信度。
*/
/** 视为「队长亲手写文件」的工具（基名，命名空间前缀由 {@link baseToolName} 剥掉）。 */
const CAPTAIN_WRITE_TOOLS = ["write", "edit"];
/**
* 取工具名的基名：`write` / `mcp__fs__write` / `fs.write` / `fs:write` 都归一成 `write`。
*
* 只按分隔符取**最后一段**，不做模糊匹配 —— 把 `rewrite` 认成 `write` 会让一次只读操作
* 凭空出现在留痕里，比漏记更难解释。
*/
function baseToolName(name) {
	const trimmed = typeof name === "string" ? name.trim() : "";
	if (trimmed === "") return "";
	const parts = trimmed.split(/__|[.:/]/);
	return (parts[parts.length - 1] ?? "").toLowerCase();
}
/** 该工具是否算「队长亲手写文件」（AC-22）。 */
function isCaptainWriteTool(name) {
	return CAPTAIN_WRITE_TOOLS.includes(baseToolName(name));
}
/** 路径归一：`\` → `/`、折叠 `//`、去 `./` 前缀、去首尾空白（绝对路径保留原样）。 */
function normalizePath(raw) {
	let path = raw.trim().replace(/\\/g, "/");
	while (path.startsWith("./")) path = path.slice(2);
	return path.replace(/\/{2,}/g, "/");
}
/**
* 从工具参数里取被写的路径（AC-22）。
*
* `write` 的宿主参数是 `{ path, content }`，`edit` 是 `{ file_path, old_string, new_string }`；
* 两个都读（互为兜底）是因为不同宿主版本的字段名在这两者之间摇摆，而**读错的代价是漏记**。
* 只取路径，绝不读 `content` —— 留痕里不许出现文件正文（AC-22 的隐私边界）。
*/
function deviationPathsOf(toolName, args) {
	if (!isCaptainWriteTool(toolName)) return [];
	const record = args !== null && typeof args === "object" ? args : {};
	const candidates = baseToolName(toolName) === "write" ? [record.path, record.file_path] : [record.file_path, record.path];
	const paths = [];
	for (const value of candidates) {
		if (typeof value !== "string") continue;
		const path = normalizePath(value);
		if (path === "" || paths.includes(path)) continue;
		paths.push(path);
	}
	return paths;
}
/**
* 合并键：基名 + **排序后**的路径集合（AC-24）。
*
* 排序让 `['a','b']` 与 `['b','a']` 落成同一条 —— 否则同一批文件换个书写顺序就会多出一行，
* 面板上看起来像「队长又改了一次」。
*/
function deviationKeyOf(record) {
	const paths = record.paths.map((path) => normalizePath(path)).sort();
	return `${baseToolName(record.toolName)}|${paths.join(",")}`;
}
/**
* 60 秒窗口内的同键合并（AC-24）：返回 `count + 1` 的那一条，并标记 `merged`。
*
* `at` 取**新**记录的时刻（而不是保留旧时刻）：面板上「最后一次写是几秒前」比「第一次」有用；
* 计数仍然累加，所以合并不会吞掉次数。
*/
function mergeDeviation(prev, next, windowMs) {
	if (prev === null) return {
		record: next,
		merged: false
	};
	if (deviationKeyOf(prev) !== deviationKeyOf(next)) return {
		record: next,
		merged: false
	};
	const gap = next.at - prev.at;
	if (gap < 0 || gap >= windowMs) return {
		record: next,
		merged: false
	};
	return {
		record: {
			...next,
			count: Math.max(1, prev.count ?? 1) + 1
		},
		merged: true
	};
}
/** 读原始行（坏行直接丢弃，不抛）。文件不存在 = 空列表。 */
function readRows(file) {
	if (!existsSync(file)) return [];
	const text = readFileSync(file, "utf8");
	const rows = [];
	for (const line of text.split("\n")) {
		const trimmed = line.trim();
		if (trimmed === "") continue;
		try {
			const parsed = JSON.parse(trimmed);
			if (typeof parsed?.at !== "number" || typeof parsed?.sessionId !== "string" || typeof parsed?.toolName !== "string" || !Array.isArray(parsed?.paths) || typeof parsed?.reason !== "string") continue;
			rows.push({
				at: parsed.at,
				sessionId: parsed.sessionId,
				toolName: parsed.toolName,
				paths: parsed.paths.filter((path) => typeof path === "string"),
				reason: parsed.reason,
				count: typeof parsed.count === "number" && parsed.count > 0 ? parsed.count : 1
			});
		} catch {}
	}
	return rows;
}
/** 整份重写（临时文件 + rename，避免半行写坏让下次读整份失败）。 */
function writeRows(file, rows) {
	mkdirSync(dirname(file), { recursive: true });
	const body = rows.map((row) => JSON.stringify(row)).join("\n");
	const tmp = `${file}.tmp`;
	writeFileSync(tmp, body === "" ? "" : `${body}\n`, "utf8");
	renameSync(tmp, file);
}
/**
* 追加一条（或改写最后一行），返回是否写成功（AC-23：失败只返回 false，不抛）。
*
* 轮转：行数超过 `limit` 时**重写只保留最后 `limit/2` 行**（500 → 250）。留一半余量是为了
* 让轮转不是每写一条就发生一次 —— 每次轮转都是整份重写，O(1) 分摊才成立。
*/
function appendDeviation(file, record, windowMs, limit) {
	try {
		const rows = readRows(file);
		const outcome = mergeDeviation(rows.length > 0 ? rows[rows.length - 1] ?? null : null, record, windowMs);
		const next = outcome.merged ? [...rows.slice(0, -1), outcome.record] : [...rows, outcome.record];
		const keep = limit > 0 ? Math.max(1, Math.floor(limit / 2)) : 0;
		writeRows(file, limit > 0 && next.length > limit ? next.slice(next.length - keep) : next);
		return true;
	} catch {
		return false;
	}
}
/** 读最近 `limit` 条（文件顺序 = 时间顺序，返回尾部）。读失败 = 空数组（fail-open）。 */
function readDeviations(file, limit) {
	try {
		const rows = readRows(file);
		if (limit <= 0 || rows.length <= limit) return rows;
		return rows.slice(rows.length - limit);
	} catch {
		return [];
	}
}
/** 原因文案（宿主生成，面板原样渲染）：超长截断到 `reasonMax`。 */
function deviationReasonOf(paths, reasonMax) {
	const body = `队长直接写入 ${paths.join("、")}`;
	if (body.length <= reasonMax) return body;
	return `${body.slice(0, Math.max(0, reasonMax - 1))}…`;
}
/**
* 记录器：`bridge` 只调 `recent()`，装配层只调 `record()`。
*
* 合并与落盘全部收敛在 `appendDeviation` 一处（见文件头），这里只负责「该不该记」与
* 「记什么」。`record()` 返回 void：调用方（事件订阅）没有可用的失败处理，**也不该有**。
*/
function createDeviationRecorder(deps) {
	const now = deps.now ?? (() => Date.now());
	const mergeMs = deps.mergeMs ?? 6e4;
	const lineLimit = deps.lineLimit ?? 500;
	const reasonMax = deps.reasonMax ?? 120;
	const snapshotLimit = 50;
	let warned = false;
	/** AC-23：只 warn 一次（同一个进程里反复写失败会把日志刷成噪音）。 */
	const failOpen = (error) => {
		if (warned) return;
		warned = true;
		try {
			const message = error instanceof Error ? error.message : String(error);
			deps.warn?.(`[auto-team] 队长留痕写入失败（已忽略，不影响工具结果）：${message}`);
		} catch {}
	};
	return {
		record(input) {
			try {
				if (!isCaptainWriteTool(input.toolName)) return;
				const paths = deviationPathsOf(input.toolName, input.args);
				if (paths.length === 0) return;
				const record = {
					at: now(),
					sessionId: deps.sessionId,
					toolName: input.toolName,
					paths,
					reason: deviationReasonOf(paths, reasonMax),
					count: 1
				};
				if (!appendDeviation(deps.file, record, mergeMs, lineLimit)) failOpen(/* @__PURE__ */ new Error(`无法写入 ${deps.file}`));
			} catch (error) {
				failOpen(error);
			}
		},
		recent(limit) {
			try {
				return readDeviations(deps.file, limit ?? snapshotLimit);
			} catch {
				return [];
			}
		}
	};
}
// src/host/team/member-prompt.ts
/** 把角色 / 任务 / 团队记忆 / 技能正文拼成成员 spawn prompt。 */
function buildMemberPrompt(input, deps) {
	const role = input.role;
	const skills = role ? composeSkillPrompt(role, deps.skillBodyOf) : {
		text: "",
		missing: []
	};
	const memory = deps.memoryFor(input.task.title);
	const handoffs = input.handoffs ?? [];
	const rolePrompt = role?.prompt?.trim() ?? "";
	return [
		`# 角色：${role?.name ?? input.task.roleId}`,
		role?.duty ? `职责：${role.duty}` : "",
		`模型路由：${describeRoute(role)}`,
		"",
		...rolePrompt === "" ? [] : [
			"## 角色要求",
			rolePrompt,
			""
		],
		"## 技能",
		skills.text === "" ? "（无）" : skills.text,
		skills.missing.length > 0 ? `\n（缺失技能定义：${skills.missing.join("、")}）` : "",
		"",
		`## 本次任务（${input.task.id}）`,
		input.task.title,
		input.task.dependsOn.length > 0 ? `前置任务（已完成）：${input.task.dependsOn.join("、")}` : "",
		"",
		...handoffs.length > 0 ? [
			"## 上游交接",
			"以下内容由上游任务的门禁证据直接投递，不需要再问队长：",
			...handoffs,
			""
		] : [],
		"## 工作纪律（省 token，硬要求）",
		"- 先按任务卡里的「关键文件 / 符号」定位：用 `grep -n` 找符号，`read` 带 offset/limit 切片；不要整文件通读，不要 `cat`。",
		"- 一条消息里并行发多个互不依赖的工具调用（read/grep/bash 一起发），不要一步一条命令。",
		"- 长输出必须收窄：`| tail -30`、`pnpm test 2>&1 | grep -E \"^(not ok|ℹ (pass|fail|tests))\"`、`grep ... | head -20`；不要把逐条 ✔ 与整段日志塞进上下文。",
		"- 全量门禁只在收尾跑一次；过程中用定向测试（只跑相关 test 文件）。",
		"- 探索结果/日志用完后立即 `compress` 折叠，不要囤在上下文里。",
		"- reasoning 只写决策与下一步，不复述计划、不复述代码全文。",
		"## 读取纪律（单条命令的边界）",
		"- 单次读取 ≤120 行（`sed -n '110,230p'`，禁 `sed -n '1,2000p'`；日志/文档 `head -40`；`git diff` 先 `--stat` 再单文件 `| head -60`）。",
		"- `cat` 只用于 <100 行短文件，禁 cat 长文档/长日志/artifacts。",
		"- 搜索必须收窄（`grep -rn --include='*.ts' src test | head -20`，禁扫 node_modules、*.asar、~/.dsh 整树）。",
		"- 先 `grep -n` 定行号再只读该段、同一文件不整段重读。",
		"- 任务卡含 `path:line` 时直接从该行附近读，不通读整个文件。",
		"## 步数与上下文预算（硬指标）",
		"- 单任务目标 ≤60 次工具调用；超过说明任务该拆，不要硬撑。",
		"- 每 30 次工具调用必须 `compress` 一次：把已完成的探索折成一页结论（改了哪些文件、验证过什么、还剩什么），再继续。",
		"- 到 40 次先发一条进度消息给队长（已做完什么 / 还剩什么 / 预计还要几次调用），不要闷头跑到结束。",
		"- 不许拿全量 `pnpm test` 当探针：过程用 `node --test test/<file>.test.ts`，全量只在收尾跑一次。",
		"",
		"## 验收判定（必须实际执行并回报退出码）",
		input.task.acceptance === "" ? "（未声明；视为需要人工确认，不得自称完成）" : `\`${input.task.acceptance}\``,
		"",
		"## 团队记忆（截断策略：总预算固定，超出部分不进上下文）",
		memory.text === "" ? "（暂无相关记忆）" : memory.text,
		memory.truncated ? "\n（注意：记忆已截断，完整内容请用 auto_team_memory 读取）" : ""
	].filter((line) => line !== "").join("\n");
}
// src/host/team/guard.ts
/**
* noWait 守卫（**纯逻辑**：无 IO、无宿主 API、无定时器、不读任务/运行状态）。
*
* 为什么单独成模块：守卫要在 `tools/execute`（waterfall）里对队长的每一次 `bash` 做判定，
* 而判定本身必须能被 `node --test` 直接跑 —— 这是 AC-6「短路成恒放行后 AC-4 必然变红」
* 能成立的前提（判定与宿主绑定分开，绑定失败不会让判定本身失去覆盖）。
*
* 判据是**段首命令语义 + 时长**，不是字符串包含 `sleep`。理由写在 PRD anti-goal 1：
* 守卫把队长自己的工作挡死，比不守卫更糟。所以 `echo sleep`、`grep -r sleep src/`、
* `(sleep 30) &`、`git status` 一律放行，只有「段首就是 sleep/wait/tail -f 且前台同步」才拒。
*
* 依赖限制：只 import `../config.ts`（纯常量，自身只 import `shared/const.ts`），不 import
* 任何带宿主形状或 IO 的模块。阈值以**参数**形式收进来（与 `stall.ts` 的 `stallMs` 同一纪律：
* 单一定义在 config、可注入不同值做边界单测），缺省即 `NOWAIT_THRESHOLD_MS`。
*
* 失败方向：一律 fail-open —— 解析不出来、参数形状不认识、嵌套太深，全部放行。
* 守卫的失败模式只能是「少拦一次」，不能是「拦住正常工作」。
*/
/** 递归解析 `bash -c '<payload>'` 的层数上限（防 `bash -c "bash -c 'sleep 30'"` 无限套娃）。 */
const MAX_NEST_DEPTH = 2;
/** 文案里回显命令的长度上限：拒绝信息要可读，但不能把整条长命令塞进模型上下文。 */
const ECHO_MAX = 160;
/** 秒/毫秒换算表（`sleep 2m30s` 这类复合时长用）。 */
const UNIT_MS = {
	"": 1e3,
	ms: 1,
	s: 1e3,
	m: 6e4,
	h: 36e5,
	d: 864e5
};
/** 剥离前缀时忽略的「包装命令」：它们不改变段首语义，只挡在前面。 */
const PREFIX_WORDS = /* @__PURE__ */ new Set([
	"sudo",
	"time",
	"nohup",
	"command",
	"exec",
	"builtin",
	"env",
	"do",
	"then",
	"else"
]);
/** 这些包装命令的部分选项要吃一个值（`sudo -u root sleep 30`），剥离时要连着值一起丢。 */
const PREFIX_FLAGS_WITH_VALUE = /* @__PURE__ */ new Set([
	"-u",
	"-g",
	"-p",
	"-C",
	"-U",
	"-r",
	"-t",
	"-D",
	"--user",
	"--group",
	"--chdir",
	"--prompt"
]);
/** 段首是这些命令就是「无界输出」：要么永远不退出，要么持续刷屏。 */
const UNBOUNDED_ALWAYS = /* @__PURE__ */ new Set([
	"watch",
	"yes",
	"top"
]);
/** 交互式分页器/编辑器：进前台就是等人工操作，编排会卡死。 */
const PAGERS_AND_EDITORS = /* @__PURE__ */ new Set([
	"less",
	"more",
	"vi",
	"vim",
	"nano"
]);
/** shell 家族：`-c` 后面的 payload 要递归解析。 */
const SHELL_NAMES = /* @__PURE__ */ new Set([
	"bash",
	"sh",
	"zsh",
	"dash",
	"ksh",
	"fish"
]);
/** `ssh` 的这些选项吃一个值（判断「有没有远程命令」时要跳过）。 */
const SSH_FLAGS_WITH_VALUE = /* @__PURE__ */ new Set([
	"-p",
	"-i",
	"-o",
	"-l",
	"-L",
	"-R",
	"-D",
	"-F",
	"-J",
	"-b",
	"-c",
	"-e",
	"-m",
	"-O",
	"-Q",
	"-S",
	"-W",
	"-w",
	"-E"
]);
/**
* 把一条 shell 命令按**未转义**的 `;` / `&&` / `||` / `|` / 换行切成段。
*
* 后台判定有两条来源，缺一不可：
* ① 段尾单个 `&`（不是 `&&`）—— `sleep 30 &`；
* ② 段被 `( … ) &` 包裹 —— 切段时 `&` 已经消费掉了，所以由「`&` 标记前一段为后台」覆盖。
*
* 引号内的分隔符不算分隔符（`echo "a;b"` 是一段）；`2>&1` / `&>` 这类重定向里的 `&`
* 也不是后台标记 —— 这是最容易误杀正常命令的一处，单独判。
*/
function segmentsOf(command) {
	const out = [];
	let buffer = "";
	let quote = null;
	const push = (text, background) => {
		const trimmed = text.trim();
		if (trimmed.length === 0) return;
		out.push({
			text: trimmed,
			background
		});
	};
	for (let i = 0; i < command.length; i += 1) {
		const char = command.charAt(i);
		if (quote !== null) {
			buffer += char;
			if (char === "\\" && quote === "\"") {
				buffer += command.charAt(i + 1);
				i += 1;
				continue;
			}
			if (char === quote) quote = null;
			continue;
		}
		if (char === "\\") {
			buffer += char + command.charAt(i + 1);
			i += 1;
			continue;
		}
		if (char === "\"" || char === "'") {
			quote = char;
			buffer += char;
			continue;
		}
		if (char === "\n" || char === ";") {
			push(buffer, false);
			buffer = "";
			continue;
		}
		if (char === "&") {
			const prev = command.charAt(i - 1);
			const next = command.charAt(i + 1);
			if (prev === ">" || prev === "<" || next === ">") {
				buffer += char;
				continue;
			}
			if (next === "&") {
				push(buffer, false);
				buffer = "";
				i += 1;
				continue;
			}
			push(buffer, true);
			buffer = "";
			continue;
		}
		if (char === "|") {
			if (command.charAt(i + 1) === "|") {
				push(buffer, false);
				buffer = "";
				i += 1;
				continue;
			}
			push(buffer, false);
			buffer = "";
			continue;
		}
		buffer += char;
	}
	push(buffer, false);
	return out;
}
/**
* 守卫主判定。只看 `toolName === 'bash'` 且 `role === 'captain'`，其余一律放行。
*
* @param thresholdMs 前台同步等待阈值（毫秒）。缺省取 `config.NOWAIT_THRESHOLD_MS`；
*                    单测可注入更小的值验边界，不必改常量。
*/
function guardOf(request, thresholdMs = NOWAIT_THRESHOLD_MS) {
	if (request.role !== "captain") return { allow: true };
	if (request.toolName !== "bash") return { allow: true };
	const command = commandOf(request.args);
	if (command === null) return { allow: true };
	const threshold = Number.isFinite(thresholdMs) && thresholdMs > 0 ? thresholdMs : NOWAIT_THRESHOLD_MS;
	for (const segment of segmentsOf(command)) {
		if (segment.background) continue;
		const hit = inspectTokens(tokensOf(segment.text), 0, threshold);
		if (hit !== null) return {
			allow: false,
			code: hit.code,
			message: messageOf$1(hit.code, hit.command),
			command: hit.command
		};
	}
	return { allow: true };
}
/** 从工具参数里取命令字符串；形状不认识（缺字段/非字符串）→ `null`（放行）。 */
function commandOf(args) {
	if (args === null || typeof args !== "object") return null;
	const command = args.command;
	return typeof command === "string" ? command : null;
}
/** 逐段判定：命中即返回，未命中返回 `null`。 */
function inspectTokens(tokens, depth, thresholdMs) {
	const words = stripPrefixes(tokens);
	if (words.length === 0) return null;
	const name = baseNameOf(words[0] ?? "");
	const rest = words.slice(1);
	const text = words.join(" ");
	if (SHELL_NAMES.has(name)) {
		const payload = shellPayloadOf(rest);
		if (payload !== null && depth < MAX_NEST_DEPTH) for (const segment of segmentsOf(payload)) {
			if (segment.background) continue;
			const hit = inspectTokens(tokensOf(segment.text), depth + 1, thresholdMs);
			if (hit !== null) return hit;
		}
		return null;
	}
	if (name === "sleep") {
		const durationMs = durationMsOf(rest);
		if (durationMs !== null && durationMs >= thresholdMs) return {
			code: "NOWAIT_FOREGROUND_WAIT",
			command: text
		};
		return null;
	}
	if (UNBOUNDED_ALWAYS.has(name)) return {
		code: "NOWAIT_UNBOUNDED_OUTPUT",
		command: text
	};
	if (PAGERS_AND_EDITORS.has(name)) return {
		code: "NOWAIT_UNBOUNDED_OUTPUT",
		command: text
	};
	if (name === "tail" && followsTail(rest)) return {
		code: "NOWAIT_UNBOUNDED_OUTPUT",
		command: text
	};
	if (name === "ssh" && isInteractiveSsh(rest)) return {
		code: "NOWAIT_UNBOUNDED_OUTPUT",
		command: text
	};
	if (name === "wait" && rest.every((token) => token.startsWith("-"))) return {
		code: "NOWAIT_BLOCKING_TTY",
		command: text
	};
	if (name === "read" && !hasReadTimeout(rest)) return {
		code: "NOWAIT_BLOCKING_TTY",
		command: text
	};
	return null;
}
/** 剥掉前导 `(`/`{`/`!`、环境变量赋值、包装命令（含它们吃值的选项）。 */
function stripPrefixes(tokens) {
	const words = tokens.map((token, index) => {
		let text = token;
		if (index === 0) text = text.replace(/^[({!]+/, "");
		if (index === tokens.length - 1) text = text.replace(/[)}]+$/, "");
		return text;
	});
	let index = 0;
	for (;;) {
		const token = words[index];
		if (token === void 0) break;
		if (token.length === 0) {
			index += 1;
			continue;
		}
		if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) {
			index += 1;
			continue;
		}
		const name = baseNameOf(token);
		if (PREFIX_WORDS.has(name)) {
			index += 1;
			while (words[index] !== void 0 && (words[index] ?? "").startsWith("-")) {
				const flag = words[index] ?? "";
				index += 1;
				if (PREFIX_FLAGS_WITH_VALUE.has(flag)) index += 1;
			}
			continue;
		}
		break;
	}
	return words.slice(index).filter((token) => token.length > 0);
}
/** 词法切分（处理引号与反斜杠），得到「参数级」token。 */
function tokensOf(text) {
	const out = [];
	let current = "";
	let started = false;
	let quote = null;
	for (let i = 0; i < text.length; i += 1) {
		const char = text.charAt(i);
		if (quote !== null) {
			if (char === "\\" && quote === "\"") {
				current += text.charAt(i + 1);
				i += 1;
				started = true;
				continue;
			}
			if (char === quote) {
				quote = null;
				continue;
			}
			current += char;
			started = true;
			continue;
		}
		if (char === "'" || char === "\"") {
			quote = char;
			started = true;
			continue;
		}
		if (char === "\\") {
			current += text.charAt(i + 1);
			i += 1;
			started = true;
			continue;
		}
		if (char === " " || char === "	" || char === "\n" || char === "\r") {
			if (started) {
				out.push(current);
				current = "";
				started = false;
			}
			continue;
		}
		current += char;
		started = true;
	}
	if (started) out.push(current);
	return out;
}
/** 取命令名的 basename（`/bin/sleep` → `sleep`），并小写化。 */
function baseNameOf(token) {
	const trimmed = token.trim();
	if (trimmed.length === 0) return "";
	const slash = trimmed.lastIndexOf("/");
	return (slash >= 0 ? trimmed.slice(slash + 1) : trimmed).toLowerCase();
}
/** 从 `sleep` 的参数里算总时长；多个参数按 GNU sleep 语义累加。 */
function durationMsOf(args) {
	let total = 0;
	let parsed = false;
	for (const arg of args) {
		if (arg === "infinity" || arg === "inf") return Number.POSITIVE_INFINITY;
		const part = durationOf(arg);
		if (part === null) continue;
		total += part;
		parsed = true;
	}
	return parsed ? total : null;
}
/** 单个时长 token（`30` / `1.5` / `2m30s` / `100ms`）→ 毫秒；不可解析 → `null`。 */
function durationOf(token) {
	if (token.length === 0) return null;
	const pattern = /(\d+(?:\.\d+)?)(ms|s|m|h|d)?/gi;
	let total = 0;
	let consumed = 0;
	let matched = false;
	for (;;) {
		const match = pattern.exec(token);
		if (match === null) break;
		const amount = Number(match[1]);
		const unit = (match[2] ?? "").toLowerCase();
		const factor = UNIT_MS[unit];
		if (!Number.isFinite(amount) || factor === void 0) return null;
		total += amount * factor;
		consumed += match[0].length;
		matched = true;
	}
	if (!matched || consumed !== token.length) return null;
	return total;
}
/** `bash -c '<payload>'` / `bash -lc '<payload>'` 里取 payload；没有 `-c` → `null`。 */
function shellPayloadOf(rest) {
	for (let i = 0; i < rest.length; i += 1) {
		const token = rest[i] ?? "";
		if (token === "-c" || token === "--command") return rest[i + 1] ?? null;
		if (token.startsWith("-") && !token.startsWith("--")) {
			const at = token.indexOf("c");
			if (at > 0) {
				const inline = token.slice(at + 1);
				if (inline.length > 0) return inline;
				return rest[i + 1] ?? null;
			}
		}
	}
	return null;
}
/** `tail -f` / `tail -F` / `tail -n5 -f` / `tail --follow=name`。 */
function followsTail(rest) {
	return rest.some((token) => {
		if (token.startsWith("--")) return token.startsWith("--follow");
		if (!token.startsWith("-")) return false;
		return /[fF]/.test(token.slice(1));
	});
}
/**
* 交互式 ssh：没有 `-T`（禁用伪终端）**且**没有远程命令 —— 也就是直接开一个登录 shell。
* 带远程命令的 `ssh host 'ls'` 是有界的，不能拦（AC-5「不误杀」）。
*/
function isInteractiveSsh(rest) {
	if (rest.some((token) => token === "-T" || token.startsWith("-T"))) return false;
	let hostSeen = false;
	for (let i = 0; i < rest.length; i += 1) {
		const token = rest[i] ?? "";
		if (token.startsWith("-")) {
			if (SSH_FLAGS_WITH_VALUE.has(token)) i += 1;
			continue;
		}
		if (!hostSeen) {
			hostSeen = true;
			continue;
		}
		return false;
	}
	return true;
}
/** `read -t 5 var` 有超时就不算阻塞（`-n` 只是长度，不算超时）。 */
function hasReadTimeout(rest) {
	return rest.some((token) => /^-[A-Za-z]*t/.test(token) || token === "--timeout");
}
/** 拒绝文案：原因码 + 命中命令 + 一句「下一步怎么做」（AC-4 要求可读、可执行）。 */
function messageOf$1(code, command) {
	const echoed = command.length > ECHO_MAX ? `${command.slice(0, ECHO_MAX)}…` : command;
	if (code === "NOWAIT_FOREGROUND_WAIT") return `前台同步等待被拒绝（NOWAIT_FOREGROUND_WAIT）：\`${echoed}\` 会阻塞整个编排。下一步：改成后台执行（命令末尾加 &），或用 auto_team_message 把这个等待派给成员。`;
	if (code === "NOWAIT_UNBOUNDED_OUTPUT") return `无界输出/交互式命令被拒绝（NOWAIT_UNBOUNDED_OUTPUT）：\`${echoed}\` 会占住前台并持续输出或等待人工操作。下一步：加超时与输出上限（如 \`timeout 5 … | head -50\`），或后台执行后再读日志。`;
	return `同步阻塞等待被拒绝（NOWAIT_BLOCKING_TTY）：\`${echoed}\` 没有超时，会一直等下去。下一步：加超时（\`read -t 5\` / 指定 pid 的 \`wait\`），或改成后台执行。`;
}
// src/host/team/trigger.ts
/** `gate_failed`：门禁失败（退出码非 0，或超时/被信号杀掉）。 */
function triggerFromGate(runId, task, at) {
	const evidence = task.evidence;
	return {
		kind: "gate_failed",
		source: "event",
		runId,
		at,
		taskId: task.id,
		...evidence ? { exitCode: evidence.exitCode } : {}
	};
}
/** `member_exit`：成员退出且工作没做完（`done` 不算退出，走 receipt 路径）。 */
function triggerFromMemberExit(runId, memberId, why, at) {
	return {
		kind: "member_exit",
		source: "event",
		runId,
		at,
		memberId,
		why
	};
}
/** `dep_ready`：前置任务过门禁后，下游任务由 blocked 转 ready。 */
function triggerFromDepReady(runId, task, at, via) {
	return {
		kind: "dep_ready",
		source: "poll",
		runId,
		at,
		taskId: task.id,
		...via ? { via } : {}
	};
}
/** `stall_timeout`：成员在 `STALL_MS` 内没有产出（时间型信号，只有 poll 通路）。 */
function triggerFromStall(runId, memberId, at) {
	return {
		kind: "stall_timeout",
		source: "poll",
		runId,
		at,
		memberId
	};
}
/** 去重键：`<kind>:<runId>:<entityId>`（entityId = taskId ?? memberId）。 */
function dedupeKeyOf(kind, runId, entityId) {
	return `${kind}:${runId}:${entityId}`;
}
/** 取一条 Trigger 的去重实体 id（任务型优先任务 id，成员型用成员 id）。 */
function entityIdOf(trigger) {
	return trigger.taskId ?? trigger.memberId ?? trigger.runId;
}
/** 取一条 Trigger 的去重键（`dedupeKeyOf` 的唯一推荐入口，避免两处各拼一份）。 */
function dedupeKeyFor(trigger) {
	return dedupeKeyOf(trigger.kind, trigger.runId, entityIdOf(trigger));
}
/**
* 各 kind 认可的任务状态（AC-14 判据④「任务状态」）。
*
* 判据刻意写成白名单而不是「排除法」：新增状态时默认**不推进**（fail-closed），
* 而不是默认放行 —— 自动推进做错一次（对着 `done` 的任务再派一次）比少推进一次贵得多。
*
* - `gate_failed` 只对 `rework` 成立：失败证据已落盘、等成员返工；
* - `dep_ready` 只对还没开跑的状态成立：`done` 又收到依赖完成不该再派；
* - `member_exit` 对「已经起过人、还没收尾」的状态成立（`done` 的成员不需要续聊）；
* - `stall_timeout` 只对「成员本应在产出」的状态成立。
*/
const KIND_STATES = {
	gate_failed: ["rework"],
	dep_ready: [
		"pending",
		"blocked",
		"ready"
	],
	member_exit: [
		"running",
		"gate",
		"rework",
		"failed",
		"interrupted"
	],
	stall_timeout: ["running", "gate"]
};
/** 成员型 kind：`memberId` 必须能在 bindings 里定位到人（判据④「成员存在性」）。 */
const MEMBER_KINDS = ["member_exit", "stall_timeout"];
const REASON_TEXT = {
	ok: "已推进",
	not_enabled: "会话开关已关闭",
	not_listened: "不在监听的 Trigger 种类内",
	unknown_entity: "任务/成员不属于当前这次运行",
	task_state: "任务当前状态不接受这类推进",
	gate_exit_zero: "门禁退出码不是失败（0 或证据缺失）",
	duplicate: "同一事件在去重窗口内已推进过"
};
/** Fast 层判定（固定顺序，命中即返回；见 TECHNICAL §7.2 的判据表）。 */
function fastOf(trigger, ctx) {
	const drop = (reason) => ({
		accepted: false,
		reason,
		action: null
	});
	if (!ctx.enabled) return drop("not_enabled");
	if (!TRIGGER_KINDS.includes(trigger.kind)) return drop("not_listened");
	if (trigger.runId !== ctx.run.runId) return drop("unknown_entity");
	const task = trigger.taskId ? ctx.run.tasks.find((it) => it.id === trigger.taskId) ?? null : null;
	if (trigger.taskId && !task) return drop("unknown_entity");
	const isMemberKind = MEMBER_KINDS.includes(trigger.kind);
	const binding = trigger.memberId ? ctx.run.bindings.find((it) => it.memberId === trigger.memberId) ?? null : null;
	if (isMemberKind && !binding) return drop("unknown_entity");
	const boundTask = isMemberKind && binding ? ctx.run.tasks.find((it) => it.id === binding.taskId) ?? null : task;
	if (isMemberKind && binding && !boundTask) return drop("unknown_entity");
	if (!isMemberKind && !task) return drop("unknown_entity");
	const states = KIND_STATES[trigger.kind];
	const status = boundTask?.status;
	if (!status || !states.includes(status)) return drop("task_state");
	if (trigger.kind === "gate_failed") {
		const exitCode = trigger.exitCode !== void 0 ? trigger.exitCode : boundTask?.evidence?.exitCode;
		if (exitCode === void 0 || exitCode === 0) return drop("gate_exit_zero");
	}
	const key = dedupeKeyFor(trigger);
	if (ctx.accepted.some((rec) => rec.dedupeKey === key && ctx.now - rec.at < ctx.dedupeMs)) return drop("duplicate");
	return {
		accepted: true,
		reason: "ok",
		action: actionOf(trigger)
	};
}
/** kind → 既有 action（AC-16：推进只有一个出口，这里是唯一映射表）。 */
function actionOf(trigger) {
	switch (trigger.kind) {
		case "dep_ready": return {
			type: "dispatch",
			runId: trigger.runId
		};
		case "gate_failed": return {
			type: "message",
			taskId: trigger.taskId,
			text: gateFailedReminderOf(trigger)
		};
		case "member_exit": return {
			type: "resume",
			memberId: trigger.memberId
		};
		case "stall_timeout": return {
			type: "message",
			memberId: trigger.memberId,
			text: stallReminderOf(trigger)
		};
	}
}
function gateFailedReminderOf(trigger) {
	return `门禁未通过（${trigger.exitCode === null ? "超时/被信号中止" : `退出码 ${trigger.exitCode ?? "未知"}`}）。请按证据修复后重新自述完成：这是自动推进，不需要重述计划。`;
}
function stallReminderOf(trigger) {
	return "检测到一段时间没有产出。请回一句当前进展与下一步；若被阻塞，直接说明卡在哪。";
}
const KIND_PHRASE = {
	gate_failed: "门禁失败",
	member_exit: "成员退出",
	dep_ready: "依赖完成",
	stall_timeout: "超时无产出"
};
/** 实体标签：任务型写任务、成员型写成员（文案里的第二段括号内容）。 */
function entityLabelOf(trigger) {
	if (trigger.taskId) return trigger.via ? `任务 ${trigger.taskId}，前置 ${trigger.via} 已过门禁` : `任务 ${trigger.taskId}`;
	if (trigger.memberId) return trigger.why ? `成员 ${trigger.memberId}，原因 ${trigger.why}` : `成员 ${trigger.memberId}`;
	return `运行 ${trigger.runId}`;
}
/** accepted 时的结果短语（按 kind，动作类型兜底）。 */
function resultTextOf(trigger, action) {
	switch (trigger.kind) {
		case "dep_ready": return "已请求派发就绪任务";
		case "gate_failed": return "已把失败证据发回成员，任务转 rework 等返工";
		case "member_exit": return "已按续聊恢复成员（不重派，避免重复副作用）";
		case "stall_timeout": return "已催一次进展（不改任务状态）";
	}
	return action ? `已执行 ${action}` : "已推进";
}
/**
* 面板可读原因（AC-17）：固定三段式 **因「<中文短语>」（<实体>）推进：<结果>**。
*
* dropped 时同一骨架写成 **未推进：「<短语>」（<实体>）：<为什么>** —— 「为什么没推进」
* 与「为什么推进」必须一样可读，否则面板只能解释成功的那一半。
*/
function triggerSentenceOf(trigger, verdict) {
	const phrase = KIND_PHRASE[trigger.kind] ?? trigger.kind;
	const entity = entityLabelOf(trigger);
	if (!verdict.accepted) return `未推进：「${phrase}」（${entity}）：${REASON_TEXT[verdict.reason] ?? verdict.reason}`;
	return `因「${phrase}」（${entity}）推进：${resultTextOf(trigger, verdict.action)}`;
}
// src/host/team/trigger-bus.ts
/** 事件源不可用时的降级说明（面板 `degraded` 提示直接显示这句）。 */
const EVENT_SOURCE_DOWN = "事件源不可用：推进退回 watcher 轮询兜底（最多慢一个 tick）";
/**
* 「状态事实」型 Trigger：一旦**放行过**就不再轮询重推。
*
* 它们是已落盘的状态（门禁失败证据 / 成员已退出），不是会再发生一次的瞬时事件；
* 而 `dep_ready` / `stall_timeout` 是过程型信号，窗口过期后可以再推一次提醒。
*/
const ONCE_KINDS = ["gate_failed", "member_exit"];
/** 构造 Trigger 总线（纯编排，无宿主依赖：动作只经由 `bridge.act`）。 */
function createTriggerBus(deps) {
	const dedupeMs = deps.dedupeMs ?? 6e4;
	let eventSource = true;
	let failure = null;
	/**
	* 串行化：事件通路与轮询通路会并发进来，而两边都是「读账本 → 判定 → 追加记录」。
	* 不排队就会互相覆盖保存（后写的把先写的记录整段盖掉，表现为「推进了但面板没记录」）。
	*/
	let tail = Promise.resolve();
	function serial(run) {
		const next = tail.then(run, run);
		tail = next.then(() => void 0, () => void 0);
		return next;
	}
	function recordOf(trigger, verdict) {
		return {
			at: deps.now(),
			kind: trigger.kind,
			source: trigger.source,
			runId: trigger.runId,
			...trigger.taskId === void 0 ? {} : { taskId: trigger.taskId },
			...trigger.memberId === void 0 ? {} : { memberId: trigger.memberId },
			dedupeKey: dedupeKeyFor(trigger),
			accepted: verdict.accepted,
			reason: verdict.reason,
			text: triggerSentenceOf(trigger, verdict),
			...verdict.action === void 0 ? {} : { action: verdict.action },
			...verdict.rejected === void 0 ? {} : { rejected: verdict.rejected }
		};
	}
	/** 追加一条推进记录（重新读盘再写：`save` 是整份覆盖，用旧 state 会吃掉动作副作用）。 */
	function append(runId, record) {
		const current = deps.store.load(runId);
		if (current === null) return;
		deps.store.save({
			...current,
			triggers: [...current.triggers ?? [], record]
		});
	}
	function fastContextOf(state, enabled) {
		return {
			enabled,
			run: {
				runId: state.plan.runId,
				plan: state.plan,
				tasks: state.plan.tasks,
				bindings: state.bindings
			},
			accepted: (state.triggers ?? []).filter((record) => record.accepted).map((record) => ({
				dedupeKey: record.dedupeKey,
				at: record.at
			})),
			now: deps.now(),
			dedupeMs
		};
	}
	/** 判定一条 Trigger 并记账；accepted 时经由 `bridge.act`（唯一推进出口）执行既有 action。 */
	async function adjudicate(trigger) {
		const loaded = deps.store.load(trigger.runId);
		if (loaded === null) return recordOf(trigger, {
			accepted: false,
			reason: "unknown_entity"
		});
		const verdict = fastOf(trigger, fastContextOf(loaded, deps.bridge.enabled(loaded.plan.sessionId)));
		if (!verdict.accepted || verdict.action === null) {
			const record = recordOf(trigger, {
				accepted: false,
				reason: verdict.reason
			});
			append(trigger.runId, record);
			return record;
		}
		const result = await deps.bridge.act(loaded.plan.sessionId, verdict.action);
		const record = recordOf(trigger, {
			accepted: true,
			reason: "ok",
			action: verdict.action.type,
			...result.rejected === void 0 ? {} : { rejected: result.rejected.code }
		});
		append(trigger.runId, record);
		return record;
	}
	function recentlyAdjudicated(ledger, trigger) {
		const key = dedupeKeyFor(trigger);
		const same = ledger.filter((record) => record.dedupeKey === key);
		if (same.length === 0) return false;
		if (ONCE_KINDS.includes(trigger.kind) && same.some((record) => record.accepted)) return true;
		const now = deps.now();
		return same.some((record) => now - record.at < dedupeMs);
	}
	/** `dep_ready` 的 `via`：让它就绪的前置任务（取证据时刻最晚的那个，文案里点名）。 */
	function lastDoneDepOf(state, task) {
		let best = null;
		for (const depId of task.dependsOn ?? []) {
			const dep = state.plan.tasks.find((item) => item.id === depId);
			if (dep?.status !== "done") continue;
			const at = dep.evidence?.at ?? 0;
			if (best === null || at >= best.at) best = {
				id: depId,
				at
			};
		}
		return best?.id;
	}
	/**
	* 轮询候选：四类各推导一次。
	*
	* 这里只做「从运行状态里能不能看出这类信号存在」，**放不放行仍由 `fastOf` 决定**
	* （状态白名单、退出码、去重窗口都在那边）—— 避免出现第二套判定口径。
	*/
	function candidatesOf(live) {
		const at = deps.now();
		const runId = live.plan.runId;
		const ledger = deps.store.load(runId)?.triggers ?? live.triggers ?? [];
		const out = [];
		const offer = (trigger) => {
			if (recentlyAdjudicated(ledger, trigger)) return;
			out.push({
				...trigger,
				source: "poll"
			});
		};
		const readyIds = new Set(readyTasks(live.plan.tasks));
		for (const task of live.plan.tasks) {
			if (!readyIds.has(task.id)) continue;
			if ((task.dependsOn ?? []).length === 0) continue;
			if (task.status !== "pending" && task.status !== "ready") continue;
			offer(triggerFromDepReady(runId, task, at, lastDoneDepOf(live, task)));
		}
		for (const task of live.plan.tasks) {
			if (task.status !== "rework") continue;
			const evidence = task.evidence;
			if (evidence === void 0 || evidence.exitCode === 0) continue;
			offer(triggerFromGate(runId, task, at));
		}
		for (const task of live.plan.tasks) {
			const memberId = task.memberId;
			if (memberId === void 0) continue;
			if (task.status !== "interrupted" && task.status !== "failed") continue;
			if (!live.bindings.some((binding) => binding.memberId === memberId)) continue;
			offer(triggerFromMemberExit(runId, memberId, task.status, at));
		}
		for (const alert of live.stallAlerts ?? []) {
			if (alert.kind !== "tool" || alert.memberId === void 0) continue;
			if (at - alert.at >= dedupeMs) continue;
			offer(triggerFromStall(runId, alert.memberId, alert.at));
		}
		return out;
	}
	return {
		push(trigger) {
			return serial(async () => {
				try {
					const record = await adjudicate(trigger);
					failure = null;
					return record;
				} catch (error) {
					failure = `推进通道异常：${error instanceof Error ? error.message : String(error)}`;
					throw error;
				}
			});
		},
		poll(state) {
			return serial(async () => {
				const records = [];
				for (const candidate of candidatesOf(state)) try {
					records.push(await adjudicate(candidate));
					failure = null;
				} catch (error) {
					failure = `轮询推进异常：${error instanceof Error ? error.message : String(error)}`;
				}
				return records;
			});
		},
		health() {
			if (!eventSource) return {
				degraded: true,
				reason: EVENT_SOURCE_DOWN
			};
			if (failure !== null) return {
				degraded: true,
				reason: failure
			};
			return { degraded: false };
		},
		setEventSource(available) {
			eventSource = available;
		}
	};
}
// src/host/team/captain.ts
/**
* 队长模型（AC-2 / AC-3）：配置读取 + 快照三态投影。
*
* **为什么把「配置位」与「能力位」拆成两个参数**：宿主能否给主 session（队长）单独指定模型
* 尚未验证（TECHNICAL §5.2 与 §10 的 U3），而「用户写了什么配置」与「这个配置能不能生效」
* 是两件互相独立的事实。把两者压成一个布尔，不可用时只有两条烂路：要么丢掉回显（用户看不到
* 自己写的配置，下次还要再问一遍），要么假装生效（违反 anti-goal 5：不假称）。所以：
*   - `readCaptainModel()` 只从盘上读数，读不到/残缺一律 `null`，**永不抛异常**（装配层不能因为
*     一个手写的 json 写错就整插件崩掉）；
*   - `captainModelView()` 只做投影：`source` 由 `route × capability` 机械决定，没有第三种推断。
*
* 配置源：`<dataRoot>/captain.json`（`{ provider, model, reasoningEffort? }`）。本期**不提供写入口**
* —— 新增写入口只能走新 `PanelAction` 或新路由，两者都被 AC-16 的「复用既有动作/路由」硬约束排除，
* 因此快照与面板只做**只读回显**，文件由用户手写（README 一行说明）。
*/
/** `reasoningEffort` 的合法集合（与 `RoleModelRoute.reasoningEffort` 的联合类型逐字一致）。 */
const EFFORTS = [
	"low",
	"medium",
	"high"
];
/**
* 读 `<dataRoot>/captain.json`；文件不存在、不可读、不是合法 JSON、或缺 provider/model → `null`。
*
* 「残缺」与「没配」在投影上等价（都是 `host-default`），所以这里不区分错误类型：
* 区分只会让调用方多写一份文案，而用户能做的动作是同一个（去看那个文件）。
*/
function readCaptainModel(dataRoot) {
	const root = (dataRoot ?? "").replace(/\/+$/, "");
	if (root === "") return null;
	let raw;
	try {
		raw = readFileSync(`${root}/captain.json`, "utf8");
	} catch {
		return null;
	}
	let parsed;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return null;
	}
	return routeOf(parsed);
}
/** 逐字校验配置对象（provider/model 原样透传，只去首尾空白，不做别名归一）。 */
function routeOf(value) {
	if (typeof value !== "object" || value === null) return null;
	const record = value;
	const provider = typeof record.provider === "string" ? record.provider.trim() : "";
	const model = typeof record.model === "string" ? record.model.trim() : "";
	if (provider === "" || model === "") return null;
	const route = {
		provider,
		model
	};
	const effort = record.reasoningEffort;
	if (typeof effort === "string" && EFFORTS.includes(effort)) route.reasoningEffort = effort;
	return route;
}
/**
* 快照投影（AC-2）：三态一一对应 PRD 的 `configured` / `host-default` / `unsupported`。
*
* `value` 在 `unsupported` 下**仍然回显配置值**（用户写了什么就一定看得见），
* 区别只体现在 `source` 与 `note`：`unsupported` 的 note 明说「未生效」，绝不假称。
*/
function captainModelView(route, capability) {
	if (route === null) return {
		value: null,
		route: null,
		source: "host-default",
		note: "未指定队长模型：队长使用宿主会话默认模型（可在 <dataRoot>/captain.json 写入 provider/model）。"
	};
	const value = describeRouteOf(route);
	if (capability === "ok") return {
		value,
		route,
		source: "configured",
		note: `队长模型已生效：${value}`
	};
	return {
		value,
		route,
		source: "unsupported",
		note: "宿主暂不支持单独指定队长模型：配置已保留，未生效。"
	};
}
// src/host/team/auto-receipt.ts
/**
* 是否由宿主代跑门禁。
*
* `enabled` 只认**显式 false**：字段缺席（老 settings.json / 单测桩）等于开启，
* 与 `settings.autoReceipt !== false` 同一口径（缺省值不写进 DEFAULT_SETTINGS，
* 避免把「没配置」与「配成 true」变成两份可读结论）。
*/
function shouldAutoReceipt(facts) {
	if (facts.enabled !== true) return false;
	if (facts.status !== "running") return false;
	if (facts.paused) return false;
	if (facts.planPaused) return false;
	if (facts.hasEvidence) return false;
	if (facts.inflight) return false;
	return true;
}
/**
* 自动回执幂等键的**唯一实现**：「这一轮」由四件事共同定义。
*
* - `attempts`：返工后是新的一轮；
* - `revisedAt`：需求修订改了验收/目标，旧验收下的代跑结论不再代表新验收；
* - `calls`：成员又产生了新的工具调用（被消息/修订拉起继续干活），自检对象已经变了；
* - `runId/taskId`：跨 run 不串。
*
* 只按 attempts 去重是「修订 3 轮后永远不再代跑、面板一直等队长回执」的根因。
*/
function autoReceiptKeyOf(input) {
	return `${input.runId}|${input.task.id}|${input.task.attempts ?? 0}|${input.task.revisedAt ?? 0}|${input.calls ?? 0}`;
}
/** 一句人话：给面板活动流与 captain→user 账本用，用户读得懂「谁跑的、结果如何」。 */
function autoReceiptNoteOf(result) {
	if (result.rejected !== void 0) return `宿主代跑门禁未执行（${result.rejected.code}）：${result.rejected.message}`;
	if (result.exitCode === 0) return "宿主代跑门禁：exit 0 → 已通过";
	return `宿主代跑门禁：exit ${typeof result.exitCode === "number" ? String(result.exitCode) : "未知"} → 转返工`;
}
/**
* 给任务打上「门禁是宿主代跑的」事实。
*
* **只加字段，不碰 `evidence`**：证据链仍由 `applyReceipt` / `runGate` 写，面板区分
* 「成员自己交的回执」与「宿主代跑」只看这一个标记（`silentFinish` 与它互斥）。
*/
function withAutoReceipt(task, mark) {
	return {
		...task,
		autoReceipt: {
			at: mark.at,
			exitCode: mark.exitCode
		}
	};
}
// src/host/team/receipt-watchdog.ts
/** 巡检周期：两次全量巡检的最小间隔。 */
const RECEIPT_WATCHDOG_PERIOD_MS = 3e5;
/** 静默阈值：最后活动时间距今 ≥ 此值才算「卡住」。 */
const RECEIPT_WATCHDOG_QUIET_MS = 3e5;
/** 每任务节流：同一 `runId|taskId` 两次 watchdog 触发的最小间隔。 */
const RECEIPT_WATCHDOG_TASK_THROTTLE_MS = 3e5;
/** 同幂等键冷却：同一 `autoReceiptKeyOf` 的 watchdog 重试最小间隔。 */
const RECEIPT_WATCHDOG_KEY_COOLDOWN_MS = 3e5;
/** 周期闸：undefined（进程/插件刚启动）→ true；时钟回拨（now < lastSweepAt）→ true。 */
function receiptWatchdogDue(lastSweepAt, now, periodMs = RECEIPT_WATCHDOG_PERIOD_MS) {
	if (lastSweepAt === void 0) return true;
	if (now < lastSweepAt) return true;
	return now - lastSweepAt >= periodMs;
}
/** 最后活动时间 = max(六个时间戳)，全缺省 → 0。 */
function receiptWatchdogLastActivityAtOf(facts) {
	return Math.max(0, facts.progressAt ?? 0, facts.silentFinishAt ?? 0, facts.startedAt ?? 0, facts.spawnedAt ?? 0, facts.revisedAt ?? 0, facts.lastResumeAt ?? 0);
}
/**
* 判定顺序固定：NOT_ENABLED → PLAN_PAUSED → TASK_PAUSED → NOT_RUNNING → HAS_EVIDENCE
* → NO_ACCEPTANCE → NO_BINDING → ACTIVE（now - lastActivityAt < quietMs）。
* candidate 当且仅当以上全部不成立，即 now - lastActivityAt >= quietMs。
* 时钟回拨（now < lastActivityAt）按 ACTIVE 保守处理。
*/
function receiptWatchdogCandidateOf(facts, quietMs = RECEIPT_WATCHDOG_QUIET_MS) {
	const lastActivityAt = receiptWatchdogLastActivityAtOf(facts);
	const skip = (reason) => ({
		candidate: false,
		reason,
		lastActivityAt
	});
	if (facts.enabled !== true) return skip("NOT_ENABLED");
	if (facts.planPaused) return skip("PLAN_PAUSED");
	if (facts.taskPaused) return skip("TASK_PAUSED");
	if (facts.status !== "running") return skip("NOT_RUNNING");
	if (facts.hasEvidence) return skip("HAS_EVIDENCE");
	if (!facts.hasAcceptance) return skip("NO_ACCEPTANCE");
	if (!facts.hasBinding) return skip("NO_BINDING");
	if (facts.now - lastActivityAt < quietMs) return skip("ACTIVE");
	return {
		candidate: true,
		lastActivityAt
	};
}
/** 每任务节流：undefined → false；lastKickAt 与 now 差 < ms（或时钟回拨）→ true。 */
function receiptWatchdogThrottled(lastKickAt, now, ms = RECEIPT_WATCHDOG_TASK_THROTTLE_MS) {
	if (lastKickAt === void 0) return false;
	if (now < lastKickAt) return true;
	return now - lastKickAt < ms;
}
/** 同 key 冷却是否已过：undefined → true；now - attemptAt >= ms（时钟回拨 → false）。 */
function receiptWatchdogCooldownElapsed(attemptAt, now, ms = RECEIPT_WATCHDOG_KEY_COOLDOWN_MS) {
	if (attemptAt === void 0) return true;
	if (now < attemptAt) return false;
	return now - attemptAt >= ms;
}
// src/host/memory/expand.ts
/**
* 记忆展开（Inline & Spill 的 Spill 半边，AC-9 / AC-10）。
*
* 注入侧（`memory/inject.ts`）只放「指针」——`mem://<track>/<stem>` + 标题 + 首句 + 关联 ID；
* 正文按需从这里取回。所以本模块的两条硬要求：
*  1. **取回的正文与源文件逐字节相同**（AC-9 用 sha256 比对）：不做 trim、不补换行、不改编码；
*  2. **失败一律降级成错误码，绝不抛异常**（AC-10）：展开是模型可见工具的入口，抛异常会变成
*     「工具调用崩了」，而成员任务仍在跑，整个派发链路跟着红。
*
* 安全边界只有一个入口：`parseMemoryId`。ID 的**拼装**只允许 `inject.ts` 的 `memoryIdOf` 一处、
* **解析**只允许这里的 `parseMemoryId` 一处 —— 注入期与展开期各拼一份路径是本项目的历史 bug 族
* （两份实现一漂移，注入里给得出来的 ID 展开就找不到）。解析通过后还要过 `repo.safeMemoryName`
* 第二道门（同一个风险只留一道实现，不在这里另写一套路径守门）。
*
* 本模块零宿主依赖（不 import `ctx.*`、不读环境变量），`roots` 由调用方注入，故可用临时目录单测。
*/
/** ID 前缀：`mem://<track>/<stem>`（TECHNICAL §6.1，不引入 hash，源文件改动不会失联）。 */
const ID_SCHEME = "mem://";
/**
* 记忆名（stem）形态：`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`（**大小写保留**）。
*
* 两处与设计稿的**有意偏差**，都由「注入期与展开期必须同源」这条纪律推出来：
*  1. TECHNICAL §6.1 写的是 `^[p-z0-9]`，但该写法会把设计稿自己举的例子
*     `mem://project/conventions`（首字母 c）与 `mem://project/testing`（首字母 t）判成非法，
*     等于展开能力对最常见的名字全失效 —— 按设计意图实现为 `[A-Za-z0-9]`。
*  2. 设计稿写「小写化后」匹配，但 `inject.ts:189 memoryIdOf` **保留文件名原始大小写**
*     （其注释说明了理由：`safeMemoryName(stem)` 要能逐字还原磁盘文件名）。若这里小写化，
*     `mem://project/Conventions` 在区分大小写的文件系统上就变成「注入期给出、展开期找不到」——
*     正是本项目的历史 bug 族。故此处保留大小写，只做形态校验。
*/
const STEM_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** 每个错误码一句可读中文（AC-10「错误码都有可读文案」；面板与工具结果直接显示）。 */
const EXPAND_MESSAGES = {
	OK: "已按 ID 展开团队记忆",
	EXPAND_BAD_ID: "记忆 ID 形态不对：应为 mem://public/<名字> 或 mem://project/<名字>（可用 auto_team_memory 的 list 动作查看可用 ID）",
	EXPAND_PATH_ESCAPE: "拒绝展开：ID 里含路径逃逸字符（../、绝对路径、~、冒号或路径分隔符）",
	EXPAND_NOT_FOUND: "记忆不存在或已改名：先用 auto_team_memory（action=list）确认可用 ID",
	EXPAND_DEPTH_EXCEEDED: `展开超过 2 跳：请直接展开目标 ID，不要顺着关联链继续`
};
/**
* 纯函数：把 `mem://<track>/<stem>` 解析成「轨道 + 安全文件名」。
*
* 优先级刻意是「逃逸 > 形态」：`../etc/passwd` 既是逃逸也是形态错，报 `EXPAND_PATH_ESCAPE`
* 才能让调用方与日志一眼看出这是攻击面而不是手滑。
*/
function parseMemoryId(raw) {
	const text = (raw ?? "").trim();
	if (text === "") return {
		ok: false,
		code: "EXPAND_BAD_ID"
	};
	if (!text.startsWith(ID_SCHEME)) return {
		ok: false,
		code: looksLikePath(text) ? "EXPAND_PATH_ESCAPE" : "EXPAND_BAD_ID"
	};
	const rest = text.slice(6);
	if (looksLikePath(rest)) return {
		ok: false,
		code: "EXPAND_PATH_ESCAPE"
	};
	const slash = rest.indexOf("/");
	if (slash <= 0) return {
		ok: false,
		code: "EXPAND_BAD_ID"
	};
	const track = rest.slice(0, slash);
	if (track !== "public" && track !== "project") return {
		ok: false,
		code: "EXPAND_BAD_ID"
	};
	const rawStem = rest.slice(slash + 1);
	if (rawStem === "") return {
		ok: false,
		code: "EXPAND_BAD_ID"
	};
	const hashAt = rawStem.indexOf("#");
	const stem = hashAt < 0 ? rawStem : rawStem.slice(0, hashAt);
	const hash = hashAt < 0 ? void 0 : rawStem.slice(hashAt + 1);
	if (stem === "") return {
		ok: false,
		code: "EXPAND_BAD_ID"
	};
	if (hash !== void 0 && (!/^[0-9a-f]{12}$/.test(hash) || hash.includes("#"))) return {
		ok: false,
		code: "EXPAND_BAD_ID"
	};
	if (looksLikePath(stem) || stem.includes("/") || stem.includes(":")) return {
		ok: false,
		code: "EXPAND_PATH_ESCAPE"
	};
	if (!STEM_PATTERN.test(stem)) return {
		ok: false,
		code: "EXPAND_BAD_ID"
	};
	const file = safeMemoryName(stem);
	if (file === null) return {
		ok: false,
		code: "EXPAND_BAD_ID"
	};
	const displayName = hash === void 0 ? file : `${fileStemOf(file)}#${hash}`;
	return hash === void 0 ? {
		ok: true,
		track,
		name: displayName,
		file
	} : {
		ok: true,
		track,
		name: displayName,
		file,
		hash
	};
}
/** sha256 十六进制（AC-9 的逐字节比对基准；单独导出便于测试与集成层共用一份实现）。 */
function sha256Hex(text) {
	return createHash("sha256").update(text, "utf8").digest("hex");
}
/**
* 构造一个展开器（读盘但不碰宿主：只吃 `roots`）。
*
* 所有失败路径都返回 `ExpandedMemory`，包括 `relatedOf` 抛错、文件读不了、同名目录等
* 「源文件损坏」形态（AC-10：进程不崩、快照与注入不受影响）。
*/
function createExpander(deps) {
	const hashOf = deps.hash ?? sha256Hex;
	return { expand(raw, depth) {
		const hop = normalizeDepth(depth);
		try {
			const parsed = parseMemoryId(raw);
			if (!parsed.ok) return failure(parsed.code, raw, hop, null);
			const id = typeof raw === "string" ? raw.trim() : "";
			if (hop > 2) return failure("EXPAND_DEPTH_EXCEEDED", id, hop, parsed);
			const path = `${memoryDirOf(parsed.track, deps.roots)}/${parsed.file}`;
			if (!existsSync(path)) return failure("EXPAND_NOT_FOUND", id, hop, parsed);
			let source;
			try {
				source = readFileSync(path, "utf8");
			} catch {
				return failure("EXPAND_NOT_FOUND", id, hop, parsed);
			}
			if (parsed.hash !== void 0) return entryExpansion(deps, parsed.track, parsed.file, parsed.hash, id, hop, hashOf);
			const truncated = source.length > MEMORY_EXPAND_MAX_CHARS;
			const body = truncated ? source.slice(0, MEMORY_EXPAND_MAX_CHARS) : source;
			return {
				code: "OK",
				id,
				track: parsed.track,
				name: parsed.file,
				body,
				chars: body.length,
				truncated,
				depth: hop,
				related: relatedOf(deps, parsed.track, parsed.name),
				message: truncated ? `${EXPAND_MESSAGES.OK}；正文超过 ${MEMORY_EXPAND_MAX_CHARS} 字符已截断（truncated=true）` : EXPAND_MESSAGES.OK,
				hash: safeHash(hashOf, body)
			};
		} catch {
			return failure("EXPAND_NOT_FOUND", typeof raw === "string" ? raw : "", hop, null);
		}
	} };
}
/**
* 条目级展开：找到 hash 前缀匹配的条目（含 tombstone），返回单条渲染结果；
* related 同文件其他活动条目的带 hash ID（最多 `MEMORY_RELATED_MAX`）。
*/
function entryExpansion(deps, track, file, hash12, id, hop, hashOf) {
	let source;
	try {
		source = readFileSync(`${memoryDirOf(track, deps.roots)}/${file}`, "utf8");
	} catch {
		return failure("EXPAND_NOT_FOUND", id, hop, {
			track,
			name: file
		});
	}
	const parsedFile = parseEntryFile(source, {
		track,
		file,
		now: Date.now(),
		fallbackAt: Date.now(),
		acceptLegacy: true
	});
	const target = parsedFile.entries.find((entry) => entry.hash.slice(0, 12) === hash12);
	if (target === void 0) return {
		...failure("EXPAND_NOT_FOUND", id, hop, {
			track,
			name: file
		}),
		message: `条目已不存在（可能被整理或淘汰）：${id}；请用 list 查看当前条目`
	};
	const body = renderEntry(target, { superseded: target.superseded });
	const stem = fileStemOf(file);
	const related = parsedFile.entries.filter((entry) => entry !== target && !entry.superseded && entry.track === track).slice(0, 3).map((entry) => entryIdOf(track, stem, entry.text));
	return {
		code: "OK",
		id,
		track,
		name: `${stem}#${hash12}`,
		body,
		chars: body.length,
		truncated: false,
		depth: hop,
		related,
		message: EXPAND_MESSAGES.OK,
		hash: safeHash(hashOf, body)
	};
}
/**
* 逃逸判据（对「去掉 `mem://` 之后的部分」判，不对 scheme 判）：`..` / `~` / 反斜杠 / NUL /
* 绝对路径前缀。冒号在 stem 上单独判（`mem://` 自身就带冒号，不能混为一谈）。
*/
function looksLikePath(text) {
	if (text.includes("\0")) return true;
	if (text.includes("\\")) return true;
	if (text.includes("..")) return true;
	if (text.includes("~")) return true;
	if (text.startsWith("/")) return true;
	return false;
}
/** `depth` 归一：非数字/NaN/0/负数一律按 1 跳（工具参数是模型填的，不能因为填错就报错）。 */
function normalizeDepth(depth) {
	if (typeof depth !== "number" || !Number.isFinite(depth)) return 1;
	const hop = Math.floor(depth);
	return hop < 1 ? 1 : hop;
}
/**
* 关联 ID 清洗：只留能解析的、去掉自引用与重复、上限 `MEMORY_RELATED_MAX`。
*
* 关联是「下一跳的入口」，给一个解析不了的 ID 等于让模型撞一次 `EXPAND_BAD_ID`。
*/
function relatedOf(deps, track, name) {
	if (typeof deps.relatedOf !== "function") return [];
	let candidates;
	try {
		candidates = deps.relatedOf(track, name) ?? [];
	} catch {
		return [];
	}
	const out = [];
	const seen = /* @__PURE__ */ new Set();
	for (const candidate of candidates) {
		const entry = typeof candidate === "string" ? candidate.trim() : "";
		const parsed = parseMemoryId(entry);
		if (!parsed.ok) continue;
		if (parsed.track === track && parsed.name === name) continue;
		const key = `${parsed.track}/${parsed.name}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(entry);
		if (out.length >= 3) break;
	}
	return out;
}
function safeHash(hashOf, text) {
	try {
		return hashOf(text);
	} catch {
		return "";
	}
}
function failure(code, id, depth, parsed) {
	return {
		code,
		id,
		track: parsed?.track ?? null,
		name: parsed?.name ?? null,
		body: "",
		chars: 0,
		truncated: false,
		depth,
		related: [],
		message: EXPAND_MESSAGES[code],
		hash: ""
	};
}
/** 连续失败到达上限时的可见文案（逐字，供面板/探针断言复用）。 */
const AUTO_DISPATCH_STALLED_TEXT = "自动派发连续失败，需人工处理";
/**
* 「现在值得调一次派发吗」的纯判定（AC-9 的前置闸，不替代 dispatchReady 的四道闸）。
*
* 刻意**不判并发上限**：那是 `dispatchReady` 的职责，在这里再算一遍就会出现第二套并发口径，
* 两边一旦漂移，面板/自动派发/手动派发就会对「该不该起人」给出不同答案。
*/
function shouldAutoDispatch(state) {
	const status = state.plan.status;
	if (status !== "draft" && status !== "dispatching") return {
		ok: false,
		reason: `计划状态为 ${status}，不自动派发`
	};
	if (state.pause !== void 0) return {
		ok: false,
		reason: "团队已暂停，恢复后再自动补齐"
	};
	const settled = applyScopeWaits(state, 0);
	const forced = new Set(settled.forceParallel ?? []);
	const projected = forced.size === 0 ? settled.plan.tasks : settled.plan.tasks.map((task) => task.status === "waiting" && forced.has(task.id) ? {
		...task,
		status: "pending"
	} : task);
	const ready = readyTasks(projected);
	if (ready.length === 0) {
		if (projected.some((task) => task.status === "review")) return { ok: true };
		return {
			ok: false,
			reason: "没有就绪任务"
		};
	}
	const liveBound = new Set(state.bindings.filter((binding) => binding.retired !== true).map((binding) => binding.taskId));
	if (ready.filter((taskId) => !liveBound.has(taskId)).length === 0) return {
		ok: false,
		reason: "就绪任务均已派出成员，无需重复派发"
	};
	return { ok: true };
}
/** 一条错误的可读文案（`auto_team_status.dispatch.errors` 与活动流共用同一种句法）。 */
function errorLineOf(item) {
	return `${item.taskId}：${item.error}`;
}
/** 本批全失败时的播报文案（AC-3 的「可读错误」，必须包含具体错误而不是只有计数）。 */
function failureTextOf(errors) {
	return `派发失败：后台未能创建成员（${errors.slice(0, 3).join("；")}${errors.length > 3 ? `；等共 ${errors.length} 条` : ""}）`;
}
function createAutoDispatcher(deps) {
	const now = deps.now ?? Date.now;
	/** key = runId：单飞粒度按 run，不按 session（一个会话可能留有多份历史 run）。 */
	const inflightRuns = /* @__PURE__ */ new Map();
	/** 连续失败计数；有进展（started 非空）即清零。 */
	const failures = /* @__PURE__ */ new Map();
	/** runId → 冷却截止时刻：到点自动清零并允许重试（永久停手会让后续 pending 卡永远不动）。 */
	const stalledUntil = /* @__PURE__ */ new Map();
	const cooldownMs = deps.cooldownMs ?? 3e4;
	/** key = sessionId：最近几条报告（只读给 `auto_team_status`，不参与任何判定）。 */
	const reports = /* @__PURE__ */ new Map();
	const timers = /* @__PURE__ */ new Set();
	let disposed = false;
	function record(sessionId, report) {
		const list = reports.get(sessionId) ?? [];
		list.push(report);
		reports.set(sessionId, list.slice(-5));
	}
	function stalled(runId) {
		if ((failures.get(runId) ?? 0) < 3) return false;
		const until = stalledUntil.get(runId);
		if (until === void 0) return true;
		if (now() < until) return true;
		failures.delete(runId);
		stalledUntil.delete(runId);
		return false;
	}
	function bumpFailure(runId) {
		const count = (failures.get(runId) ?? 0) + 1;
		failures.set(runId, count);
		if (count >= 3 && !stalledUntil.has(runId)) {
			stalledUntil.set(runId, now() + cooldownMs);
			deps.onStatus?.(runId, `${AUTO_DISPATCH_STALLED_TEXT}（连续 ${count} 次，${Math.round(cooldownMs / 1e3)} 秒后自动重试）`);
		}
	}
	function reportOf(runId, cause, patch = {}) {
		return {
			runId,
			cause,
			attempted: false,
			started: [],
			failed: 0,
			skipped: 0,
			errors: [],
			...patch
		};
	}
	/**
	* 按 run 单飞的派发：与 bridge / watcher 共用同一把 runId 锁。
	*
	* `deps.dispatch` 内部还会走 `dispatchReady`（同一把锁，可重入），因此「派发 → 推进计划态」
	* 整段没有别的写口能插进来；锁内重新 load 一次，`deps.dispatch` 拿到的也是入锁后的状态。
	*/
	async function dispatchOnce(sessionId, runId, cause) {
		return deps.store.withRunLock(runId, () => dispatchOnceLocked(sessionId, runId, cause));
	}
	async function dispatchOnceLocked(sessionId, runId, cause) {
		const state = deps.store.load(runId);
		if (state === null) return reportOf(runId, cause, { reason: "run 不存在或无法读取" });
		if (state.plan.sessionId !== sessionId) return reportOf(runId, cause, { reason: `run 属于会话 ${state.plan.sessionId}，与请求会话不一致` });
		const verdict = shouldAutoDispatch(state);
		if (!verdict.ok) return reportOf(runId, cause, { reason: verdict.reason });
		try {
			const result = await deps.dispatch(state);
			const started = result.started ?? [];
			const errors = (result.errors ?? []).map(errorLineOf);
			const failed = result.errors?.length ?? 0;
			if (started.length > 0) try {
				const latest = deps.store.load(runId);
				const advanced = latest === null ? null : advancePlanToDispatching(latest);
				if (advanced !== null) deps.store.save(advanced);
			} catch {}
			if (started.length === 0 && failed > 0) {
				bumpFailure(runId);
				deps.onError?.(runId, failureTextOf(errors));
			} else {
				failures.delete(runId);
				if (started.length > 0) deps.onClear?.(runId);
			}
			return reportOf(runId, cause, {
				attempted: true,
				started,
				failed,
				skipped: result.skipped?.length ?? 0,
				errors,
				...started.length === 0 && failed > 0 ? { reason: `本批 spawn 全部失败（${failed} 条错误）` } : {}
			});
		} catch (error) {
			bumpFailure(runId);
			const message = error instanceof Error ? error.message : String(error);
			deps.onError?.(runId, `派发失败：${message}`);
			return reportOf(runId, cause, {
				attempted: true,
				failed: 1,
				errors: [message],
				reason: message
			});
		}
	}
	async function run(sessionId, requestedRunId, cause) {
		if (disposed) return null;
		const runId = requestedRunId ?? deps.store.latestForSession(sessionId)?.plan.runId;
		if (runId === void 0) return null;
		if (inflightRuns.has(runId)) return null;
		if (stalled(runId)) return null;
		const promise = dispatchOnce(sessionId, runId, cause);
		inflightRuns.set(runId, {
			sessionId,
			promise
		});
		try {
			const report = await promise;
			record(sessionId, report);
			return report;
		} finally {
			inflightRuns.delete(runId);
		}
	}
	function kick(sessionId, runId, cause) {
		if (disposed) return;
		const handle = setTimeout(() => {
			timers.delete(handle);
			run(sessionId, runId, cause).catch(() => {});
		}, 0);
		timers.add(handle);
	}
	async function tick() {
		if (disposed) return [];
		let summaries;
		try {
			summaries = deps.store.list();
		} catch {
			return [];
		}
		const reports = [];
		for (const summary of summaries) {
			if (summary.active === false) continue;
			if (summary.status !== "draft" && summary.status !== "dispatching") continue;
			if (inflightRuns.has(summary.runId)) continue;
			const report = await run(summary.sessionId, summary.runId, "tick");
			if (report !== null) reports.push(report);
		}
		return reports;
	}
	function inflight(sessionId) {
		for (const entry of inflightRuns.values()) if (entry.sessionId === sessionId) return true;
		return false;
	}
	function reset(runId) {
		failures.delete(runId);
		stalledUntil.delete(runId);
	}
	function reportsOf(sessionId) {
		return [...reports.get(sessionId) ?? []];
	}
	function dispose() {
		disposed = true;
		for (const handle of timers) clearTimeout(handle);
		timers.clear();
		inflightRuns.clear();
		failures.clear();
		reports.clear();
	}
	return {
		kick,
		tick,
		inflight,
		reset,
		dispose,
		reportsOf
	};
}
// src/host/team/dispatch-notices.ts
function createDispatchNotes(now = Date.now) {
	const notes = /* @__PURE__ */ new Map();
	function add(runId, text) {
		const body = text.trim();
		if (body === "") return;
		const at = now();
		const kept = (notes.get(runId) ?? []).filter((item) => item.text !== body);
		kept.push({
			at,
			kind: "status",
			text: body,
			source: "trigger"
		});
		notes.set(runId, kept.slice(-5));
	}
	function clear(runId) {
		notes.delete(runId);
	}
	function recent(runId) {
		return (notes.get(runId) ?? []).map((item) => ({ ...item }));
	}
	return {
		add,
		clear,
		recent
	};
}
// src/shared/role-view.ts
/**
* 角色派生量（r14 AC-7 / AC-8 / AC-9）—— **唯一算法**，宿主与客户端共用。
*
* 为什么抽到 shared：r13 把「角色状态 / 当前任务 / 用时」在 `host/library.ts#rolesOf`
* 与 `client/viewmodel.ts#roleUsageOf` 各写了一份，两边漂移过（右栏说「执行中」、抽屉说
* 「待命」）。r14 的 AC-9/AC-17 要求两侧文本**逐字相等**，靠对齐不可靠 —— 抽出单一实现后
* 一致性由构造保证：两侧只做「把任务列表喂进来 + 把结果铺到字段上」的映射。
*
* 纯逻辑模块：只 import `shared/` 内的纯模块（`types.ts` / `duration.ts`），不碰宿主、不碰客户端、不读时钟。
*/
/** 角色态 → 中文文案（组件与宿主都用这一份，禁止再写第二份映射）。 */
const ROLE_STATE_TEXT = {
	running: "执行中",
	waiting_gate: "待验收",
	needs_attention: "需处理",
	done: "已完成",
	idle: "待命"
};
/**
* 「已开始」的任务状态：这些状态下的任务一定有过执行区间，拿不到用时就是缺口。
* 其余状态（排队/等写域/暂停/取消/跳过）允许没有用时 —— 贡献 0，不算缺口。
*/
const STARTED_STATUSES = [
	"running",
	"gate",
	"review",
	"done",
	"rework",
	"failed",
	"interrupted"
];
/** 需要人介入的终态/返工态（AC-7 的 danger）。 */
const ATTENTION_STATUSES = [
	"rework",
	"failed",
	"interrupted",
	"review"
];
function attentionOf(status) {
	return ATTENTION_STATUSES.includes(status);
}
/**
* 任务列表 → 角色态派生量。
*
* 优先级（PRD AC-7）：`running` > `gate` > `rework|failed|interrupted` > 全部 `done` > `idle`。
* `done` 只数 `status === 'done'` —— `cancelled`/`skipped` 是终态但不是完成（AC-10 的分子口径），
* 所以「1 个 done + 1 个 cancelled」判 `idle` 而不是 `done`。
*
* 空数组 = `idle` + `0` + 用时「不可得」（不是 0），界面不画假进度。
*/
function roleStateOf(tasks) {
	let done = 0;
	let running;
	let gate;
	let attention = false;
	for (const task of tasks) {
		if (task.status === "done") done += 1;
		if (task.status === "running" && running === void 0) running = task;
		if (task.status === "gate" && gate === void 0) gate = task;
		if (attentionOf(task.status)) attention = true;
	}
	const active = running ?? gate;
	const state = running !== void 0 ? "running" : gate !== void 0 ? "waiting_gate" : attention ? "needs_attention" : tasks.length > 0 && done === tasks.length ? "done" : "idle";
	const view = {
		done,
		state,
		stateText: ROLE_STATE_TEXT[state]
	};
	if (active !== void 0) {
		view.activeTaskId = active.id;
		view.activeTaskTitle = active.title;
	}
	view.duration = roleDurationOf(tasks);
	return view;
}
/**
* 角色累计用时（r20）—— 宿主 `library.rolesOf` 与客户端 `viewModel.roleUsageOf` 共用的唯一算法。
*
* 口径（Lead 定稿，四句话）：
*  1. 每个任务的贡献 = 它自己的用时（`endedAt - startedAt`；进行中由宿主按 now 算好），直接累加；
*  2. **未开始的任务贡献 0**，不算缺口 —— 否则角色只要还有排队任务就永远「不可得」，等于没修；
*  3. 真正的缺口才判不可得：状态表示「已开始/已结束」却没有任何用时（缺开始/结束时刻、区间非法）
*     → `unavailable` + 一句人话原因（不显示被低估的合计，与 `roleUsageCellOf` 同一条纪律）；
*  4. 全部任务都未开始 → `not-started`（不是 0 秒，也不是不可得）。
*
* 文本由 `shared/duration.ts#formatDuration` 生成（与任务/run 用时同一算法，两侧逐字相等）。
* 累计格刻意不带 `startAt` / `endAt`：聚合区间没有单一「开始/结束时刻」，带上就会出现
* 「开始 — · 结束 —」这种自相矛盾的 tooltip。
*/
function roleDurationOf(tasks) {
	if (tasks.length === 0) return {
		state: "unavailable",
		text: UNAVAILABLE_TEXT
	};
	let total = 0;
	let contributing = 0;
	let running = false;
	const gaps = [];
	for (const task of tasks) {
		const cell = task.duration;
		const startedStatus = STARTED_STATUSES.includes(task.status);
		if (cell === void 0) {
			if (startedStatus) gaps.push(`任务 ${task.id} 没有用时数据`);
			continue;
		}
		if (cell.state === "not-started") {
			if (startedStatus) gaps.push(`任务 ${task.id} 缺少开始时刻`);
			continue;
		}
		if (cell.state === "unavailable" || typeof cell.ms !== "number" || !Number.isFinite(cell.ms) || cell.ms < 0) {
			gaps.push(`任务 ${task.id} 缺少开始/结束时刻`);
			continue;
		}
		contributing += 1;
		total += cell.ms;
		if (cell.state === "running") running = true;
	}
	if (gaps.length > 0) {
		const first = gaps[0];
		return {
			state: "unavailable",
			text: gaps.length === 1 ? `不可得：${first}` : `不可得：${first}（另有 ${gaps.length - 1} 个任务同样不可得）`
		};
	}
	if (contributing === 0) return {
		state: "not-started",
		text: "未开始"
	};
	return {
		state: running ? "running" : "done",
		ms: Math.round(total),
		text: formatDuration(total)
	};
}
/** 角色用量全部缺失时的原因文案（**唯一一份**，宿主与客户端都从这里取，AC-17 逐字相等）。 */
const ROLE_USAGE_MISSING = "该角色没有可用用量事件";
/** 角色用量部分缺失时的原因文案（同上；部分缺失按「不可得」处理，不显示被低估的合计）。 */
const ROLE_USAGE_PARTIAL = "部分任务没有可用用量事件";
/** 一条用量单元格是否给出了可用合计（`provider` 且 `total` 是有限数）。 */
function usableTokensOf(cell) {
	if (cell.source !== "provider") return void 0;
	const tokens = cell.tokens;
	if (tokens === void 0) return void 0;
	if (typeof tokens.total !== "number" || !Number.isFinite(tokens.total)) return void 0;
	return tokens;
}
function finiteOf(value) {
	return typeof value === "number" && Number.isFinite(value) ? value : 0;
}
/**
* 角色用量合计（AC-8 / AC-9 / AC-17）—— 与 `roleStateOf` 一样是**唯一算法**。
*
* 为什么抽到 shared：r13 的宿主 `library.rolesOf` 把已知项加起来（部分缺失时给出 80），
* 客户端 `viewmodel.roleUsageOf` 部分缺失即判「不可得」；同一张角色卡在右栏与抽屉里
* 说两种话（QA D2）。两边各自实现必然再次漂移，所以口径收到这里：
*
*   - 全部任务都有可用数字 → `provider` + 各字段合计（`total` / `input` / `output`）；
*   - 任一任务缺可用数字 → `unavailable` + `ROLE_USAGE_PARTIAL`（把已知项加起来会得出
*     比真实值**小**的数字，比「不可得」更误导）；
*   - 一条都没有 → `unavailable` + `ROLE_USAGE_MISSING`。
*/
function roleUsageCellOf(cells) {
	let total = 0;
	let input = 0;
	let output = 0;
	let available = 0;
	for (const cell of cells) {
		const tokens = usableTokensOf(cell);
		if (tokens === void 0) continue;
		available += 1;
		total += tokens.total;
		input += finiteOf(tokens.input);
		output += finiteOf(tokens.output);
	}
	if (available === 0) return {
		source: "unavailable",
		reason: ROLE_USAGE_MISSING
	};
	if (available < cells.length) return {
		source: "unavailable",
		reason: ROLE_USAGE_PARTIAL
	};
	const tokens = { total: Math.round(total) };
	if (input > 0) tokens.input = Math.round(input);
	if (output > 0) tokens.output = Math.round(output);
	return {
		source: "provider",
		tokens
	};
}
// src/host/library.ts
/**
* 左侧栏「项目库」装配（r13 AC-14~AC-18、AC-21、AC-23）。
*
* 为什么单独成模块而不是塞进 bridge：
*  - 左边栏和右边栏看的是**同一份数据**（`RunDetailView`）。装配只允许一处，bridge 只转派，
*    否则两处拼装迟早漂移（本项目历史 bug 族：同一数据两条链路给不同结论）。
*  - `snapshot` 轮询期间**不得**装配 library（AC-23：快照路径对 library 的调用数必须为 0）。
*    独立对象 + 自带 5s 缓存，谁在什么时候调用一目了然。
*
* 三条纪律：
*  1. 文本（token 千分位 / 时长）一律由 `format.ts` / `team/usage.ts` 生成，本模块不拼字符串；
*  2. 旧 run 缺 `project` 归「历史运行（未记录工作区）」并固定末位，缺 `usage` 显示「不可得」而不是 0；
*  3. 缓存键只读**目录 mtime + 文件数**，不逐文件 parse；没有目录句柄时退化为 5s TTL 缓存。
*/
/** 历史桶的固定 id：不是真实路径，客户端据此给末位与灰态。 */
const UNKNOWN_PROJECT_ID = "__unknown__";
/** 历史桶的展示名（r14 AC-14：旧 run 没有 `project` 字段，不猜工作区、不迁移）。 */
const UNKNOWN_PROJECT_NAME = "历史运行（未记录工作区）";
/** 每个项目最多带多少条记忆索引（AC-17；与项目最近 run 的 20 条同量级）。 */
const MEMORY_INDEX_LIMIT = 50;
/** 没有数字时的统一人话（`UsageCell.reason`，会进 tooltip）。 */
const NO_USAGE_REASON = "宿主未上报本 run 的用量";
/** 项目路径 → 展示名（basename）；空/缺省 = 「历史运行（未记录工作区）」。纯函数，可单测。 */
function projectNameOf(path) {
	const text = (path ?? "").trim().replace(/[/\\]+$/, "");
	if (text === "") return UNKNOWN_PROJECT_NAME;
	const name = basename(text);
	return name === "" || name === "/" ? text : name;
}
/**
* 工作区白名单（AC-16 的服务端闸）：`/memory?workspace=` 只允许已知项目根及其子目录。
*
* 「已知」= 当前工作区 ∪ 现有 run 的 `project`（与项目列表同源，不另建白名单）。
* `resolve` 后必须**位于**某个已知根内 —— 否则 `../../` 一次就能读到仓库外的记忆。
*/
function isKnownWorkspace(deps, path) {
	const text = (path ?? "").trim();
	if (text === "") return false;
	const target = resolve(text);
	for (const root of knownWorkspaces(deps)) if (target === root || target.startsWith(`${root}${sep}`)) return true;
	return false;
}
function knownWorkspaces(deps) {
	const out = [];
	const push = (value) => {
		const text = (value ?? "").trim();
		if (text === "") return;
		const abs = resolve(text);
		if (!out.includes(abs)) out.push(abs);
	};
	push(deps.workspace);
	for (const summary of deps.store.list()) push(summary.project);
	for (const entry of deps.workspaces?.() ?? []) push(entry.path);
	return out;
}
/**
* 装配整页（AC-15/AC-16/AC-21）。
*
* 顺序约定：已知项目按 `lastActiveAt` 倒序，「历史运行（未记录工作区）」固定末位；
* 「全局」不在 `projects` 里，它固定占据列表首行（`global.memories`），否则切换会串轨。
*/
function buildLibrary(deps, query = {}) {
	const at = nowOf(deps);
	const summaries = deps.store.list();
	const view = {
		projects: groupProjects(deps, summaries, at),
		global: { memories: deps.publicMemories().slice(0, MEMORY_INDEX_LIMIT) },
		currentProject: (deps.workspace ?? "").trim(),
		runs: summaries.slice(0, 50).map((summary) => ({
			...summary,
			usage: usageCellOf(summary.usageTotals, NO_USAGE_REASON)
		}))
	};
	const runId = (query.runId ?? "").trim();
	if (runId !== "") {
		const state = deps.store.load(runId);
		if (state !== null) view.detail = runDetailOf(state, at, roleNameOf(deps), roleListOf(deps), stallMsOf(deps));
	}
	return view;
}
/**
* library 缓存（AC-23）：键 = 目录 mtime : json 文件数 : runId，命中且未过 TTL 直接返回。
*
* 没有 `runsDir` 时键恒为 `live`，只能靠 TTL 过期 —— 语义仍正确（最多旧 5 秒），
* 只是少了「写入后立即失效」的精确性。
*/
function createLibraryCache(deps, ttlMs = LIBRARY_CACHE_MS) {
	let hit = null;
	return {
		view(query = {}) {
			const key = cacheKeyOf(deps, query);
			const at = nowOf(deps);
			if (hit !== null && hit.key === key && at - hit.at < ttlMs) return hit.view;
			const view = buildLibrary(deps, query);
			hit = {
				key,
				at,
				view
			};
			return view;
		},
		invalidate() {
			hit = null;
		}
	};
}
function cacheKeyOf(deps, query) {
	const runId = (query.runId ?? "").trim();
	const dir = (deps.runsDir ?? "").trim();
	if (dir === "") return `live:${runId}`;
	try {
		const stat = statSync(dir);
		const count = readdirSync(dir).filter((entry) => entry.endsWith(".json")).length;
		return `${stat.mtimeMs}:${count}:${runId}`;
	} catch {
		return `missing:${runId}`;
	}
}
/**
* 一个 run 的完整详情（历史详情的宿主唯一装配，AC-18/AC-21）。
*
* 当前 run 由客户端 `buildRunDetail` 从快照装配、历史 run 由这里装配 —— 两边字段口径
* 必须逐字一致（TECHNICAL §2.4）：口算规则只抄一次在这里，客户端不得二次计算。
*
* r54：`members` 与快照的 `membersOf` 同口径（见 `membersOfState`），拿不到名单时**省略**该字段。
*
* `stallMs` 由 `buildLibrary` 经 `stallMsOf(deps)` 解析后传入（真设置优先），
* 一次装配只解析一次、所有成员共用；直接调用方不传时退化为缺省阈值。
*/
function runDetailOf(state, at, roleNames, roles = [], stallMs = defaultSettings().stallMs) {
	const tasks = state.plan.tasks.map((task) => taskDetailOf(state, task, at, roleNames));
	const detail = {
		runId: state.plan.runId,
		sessionId: state.plan.sessionId,
		planStatus: state.plan.status,
		paused: state.plan.status === "paused",
		plannedAt: state.plannedAt,
		usage: runUsageOf(state.usage),
		duration: runDurationOf(state, at),
		roles: rolesOf(tasks),
		tasks,
		flow: flowOf(tasks)
	};
	const members = membersOfState(state, at, roles, roleNames, stallMs);
	if (members !== void 0) detail.members = members;
	if (state.project !== void 0) detail.project = state.project;
	const allocation = state.plan.allocation;
	if (allocation === "solo" || allocation === "team") detail.allocation = allocation;
	const allocationReason = state.plan.allocationReason;
	if (typeof allocationReason === "string" && allocationReason.trim() !== "") detail.allocationReason = allocationReason;
	if (state.termination !== void 0) detail.terminationReason = state.termination.reason;
	const finishedAt = finishedAtOf(state);
	if (finishedAt !== void 0) detail.finishedAt = finishedAt;
	const pending = pendingViewOf(state.pendingConfirmation, at);
	if (pending !== void 0) detail.pendingConfirmation = pending;
	return detail;
}
/**
* 一个 run 的成员行（r54）：与快照的 `bridge.membersOf` **同一口径**。
*
* 为什么在 library 里再装一次：历史详情的唯一装配点是 `runDetailOf`，而 bridge 的
* `membersOf` 是 `createBridge` 里的闭包、拿不到；但「哪些 binding 算成员 / 状态怎么归并 /
* taskIds 收全集」的判定必须逐条一致（否则同一个 run 在快照与历史抽屉里显示成两副样子）：
* 状态映射与路由文案直接复用 bridge 导出的纯函数（`toMemberStatus` / `describeRoute`），
* 只有停滞/最后活动这两块判定在这里按同样规则重写（bridge 未导出它们的实现）。
*
* **拿不到名单**（旧 run 没落 binding，任务也没记 legacy `task.memberId`）→ 返回 `undefined`，
* 由 `runDetailOf` 省略该字段；绝不返回 `[]` 把「不知道」冒充成「确实没有成员」。
*/
function membersOfState(state, at, roles, roleNames, stallMs) {
	const hasLegacy = state.plan.tasks.some((task) => task.memberId !== void 0);
	if (state.bindings.length === 0 && !hasLegacy) return void 0;
	const roleById = new Map(roles.map((role) => [role.id, role]));
	const taskById = new Map(state.plan.tasks.map((task) => [task.id, task]));
	const nameOf = (roleId) => {
		const name = (roleById.get(roleId)?.name ?? roleNames?.get(roleId) ?? "").trim();
		return name === "" ? roleId : name;
	};
	const routeOf = (roleId) => {
		const role = roleById.get(roleId);
		return describeRoute(role === void 0 ? void 0 : { model: role.model });
	};
	const stallFields = (memberId, status) => {
		if (status !== "running") return {
			stalled: false,
			stalledForMs: 0,
			stalledSecondsText: "",
			stallReason: "none",
			stallNote: ""
		};
		const judge = stallOf(state.progress?.[memberId]?.at, at, stallMs);
		return {
			stalled: judge.stalled,
			stalledForMs: judge.stalledForMs,
			stalledSecondsText: judge.stalled ? secondsText(judge.stalledForMs) : "",
			stallReason: judge.reason,
			stallNote: stallNoteOf(judge.reason)
		};
	};
	const lastEventAtOf = (memberId, fallback) => {
		let last = fallback;
		const progressAt = state.progress?.[memberId]?.at;
		if (typeof progressAt === "number" && Number.isFinite(progressAt)) last = Math.max(last, progressAt);
		for (const message of state.messages) if (message.toMemberId === memberId || message.from === memberId) last = Math.max(last, message.at);
		for (const task of state.plan.tasks) {
			if (task.memberId !== memberId || !task.evidence) continue;
			last = Math.max(last, task.evidence.at);
		}
		return last;
	};
	const priorityOf = (binding) => {
		if (binding.stopping === true) return 3;
		if (binding.stoppedAt !== void 0) return 2;
		const task = taskById.get(binding.taskId);
		if (task && (task.status === "running" || task.status === "gate" || task.status === "interrupted")) return 1;
		return 0;
	};
	const chosen = /* @__PURE__ */ new Map();
	const order = [];
	for (const binding of state.bindings) {
		if (binding.retired === true && binding.stoppedAt === void 0) continue;
		const current = chosen.get(binding.memberId);
		if (current === void 0) {
			chosen.set(binding.memberId, binding);
			order.push(binding.memberId);
			continue;
		}
		if (priorityOf(binding) >= priorityOf(current)) chosen.set(binding.memberId, binding);
	}
	const taskIdsOf = /* @__PURE__ */ new Map();
	for (const binding of state.bindings) {
		const list = taskIdsOf.get(binding.memberId);
		if (list === void 0) taskIdsOf.set(binding.memberId, [binding.taskId]);
		else if (!list.includes(binding.taskId)) list.push(binding.taskId);
	}
	const views = [];
	for (const memberId of order) {
		const binding = chosen.get(memberId);
		if (binding === void 0) continue;
		const stopped = binding.stoppedAt !== void 0;
		const task = taskById.get(binding.taskId);
		const status = binding.stopping === true && task?.status !== "done" ? "stopping" : stopped ? "stopped" : toMemberStatus(task?.status ?? "pending");
		views.push({
			memberId: binding.memberId,
			name: binding.name,
			roleId: binding.roleId,
			taskId: binding.taskId,
			taskIds: taskIdsOf.get(memberId) ?? [binding.taskId],
			status,
			...binding.stopping === true ? { stopping: true } : {},
			...binding.stoppedAt !== void 0 ? { stoppedAt: binding.stoppedAt } : {},
			spawnedAt: binding.spawnedAt,
			...stallFields(binding.memberId, status),
			lastEventAt: lastEventAtOf(binding.memberId, binding.spawnedAt),
			modelRoute: routeOf(binding.roleId),
			canResume: status !== "done"
		});
	}
	const seen = new Set(order);
	for (const task of state.plan.tasks) {
		const memberId = task.memberId;
		if (memberId === void 0 || seen.has(memberId)) continue;
		seen.add(memberId);
		const status = toMemberStatus(task.status);
		views.push({
			memberId,
			name: nameOf(task.roleId),
			roleId: task.roleId,
			taskId: task.id,
			taskIds: state.plan.tasks.filter((item) => item.memberId === memberId).map((item) => item.id),
			status,
			...stallFields(memberId, status),
			lastEventAt: lastEventAtOf(memberId, state.plannedAt),
			modelRoute: routeOf(task.roleId),
			canResume: status !== "done"
		});
	}
	return views;
}
/** run 级用时：`plannedAt → finishedAt`；进行中用 now，终态却缺结束时刻记「不可得」。 */
function runDurationOf(state, at) {
	if (state === null) return durationCellOf({
		state: "unavailable",
		now: at
	});
	const endedAt = finishedAtOf(state);
	const ended = endedAt !== void 0;
	const terminal = state.plan.status === "cancelled" || state.plan.status === "terminated";
	if (!ended && terminal) return durationCellOf({
		startAt: state.plannedAt,
		state: "unavailable",
		now: at
	});
	return durationCellOf({
		startAt: state.plannedAt,
		...ended ? { endAt: endedAt } : {},
		state: ended ? "done" : "running",
		now: at
	});
}
/**
* 任务级用时（r24）：判定与 `bridge.taskDurationsOf` 共用 `taskDurationCellOf`，两处不得漂移。
*
* 已结束（done/skipped/cancelled）但缺起止记录 → 不可得 + 原因（旧 run 早于记录上线）；
* 只有确实没开始的 pending/blocked 才显示「未开始」。
*/
function taskDurationOf(state, task, at) {
	const time = state.taskTimes?.[task.id];
	return taskDurationCellOf({
		status: task.status,
		...time?.startedAt === void 0 ? {} : { startedAt: time.startedAt },
		...time?.endedAt === void 0 ? {} : { endedAt: time.endedAt },
		terminal: isTerminalTaskStatus(task.status),
		now: at
	});
}
function taskDetailOf(state, task, at, roleNames) {
	const memberId = state.bindings.find((binding) => binding.taskId === task.id)?.memberId ?? task.memberId;
	const view = {
		id: task.id,
		title: task.title,
		roleId: task.roleId,
		roleName: roleNames?.get(task.roleId) ?? task.roleId,
		status: task.status,
		dependsOn: [...task.dependsOn],
		acceptance: task.acceptance,
		usage: taskUsageOf(state.usage, task.id, memberId),
		duration: taskDurationOf(state, task, at),
		messageCount: state.messages.filter((message) => message.taskId === task.id).length
	};
	if (task.writeScopes !== void 0) view.writeScopes = [...task.writeScopes];
	if (task.evidence !== void 0) view.evidence = task.evidence;
	if (task.attempts !== void 0) view.attempts = task.attempts;
	if (task.waitReason !== void 0) view.waitReason = task.waitReason;
	if (task.revisedAt !== void 0) view.revisedAt = task.revisedAt;
	if (task.revisionNote !== void 0 && task.revisionNote !== "") view.revisionNote = task.revisionNote;
	if (task.cancelledAt !== void 0) view.cancelledAt = task.cancelledAt;
	if (task.cancelReason !== void 0 && task.cancelReason !== "") view.cancelReason = task.cancelReason;
	if (task.cancelledBy !== void 0) view.cancelledBy = task.cancelledBy;
	if (task.silentFinish !== void 0) view.awaitingReceipt = true;
	const plainSummary = plainSummaryOf(task);
	if (plainSummary !== void 0) view.plainSummary = plainSummary;
	if (task.requireRedProof === true) view.requireRedProof = true;
	if (task.redProof !== void 0 && isValidRedProof(task.redProof, at)) view.redProof = { ...task.redProof };
	return view;
}
/**
* 角色条 / 角色卡片：按任务里**首次出现顺序**分组，`usage` = 该角色名下任务的合计。
*
* r14 AC-7/AC-8/AC-9：角色态 / 当前任务 / 用时 / 用量口径**都不在这里算**——统一走
* `shared/role-view.ts` 的 `roleStateOf` + `roleUsageCellOf`，与客户端
* `viewModel.roleUsageOf` 是同一份实现，两侧文本因此逐字相等（AC-17 的抽屉 vs 右栏
* 比对靠这条构造保证；r13 的「宿主累加已知项、客户端判不可得」两套口径已由 QA D2 证实
* 会给出两种结论，故把聚合也一并收进 shared）。
*/
function rolesOf(tasks) {
	const order = [];
	const buckets = /* @__PURE__ */ new Map();
	for (const task of tasks) {
		const list = buckets.get(task.roleId);
		if (list === void 0) {
			order.push(task.roleId);
			buckets.set(task.roleId, [task]);
		} else list.push(task);
	}
	return order.map((roleId) => {
		const list = buckets.get(roleId) ?? [];
		const name = list[0]?.roleName ?? roleId;
		const state = roleStateOf(list);
		const view = {
			roleId,
			name,
			tasks: list.length,
			usage: roleUsageCellOf(list.map((task) => task.usage)),
			taskRefs: list.map((task) => ({
				id: task.id,
				status: task.status
			})),
			done: state.done,
			state: state.state,
			stateText: state.stateText,
			duration: state.duration
		};
		if (state.activeTaskId !== void 0) view.activeTaskId = state.activeTaskId;
		if (state.activeTaskTitle !== void 0) view.activeTaskTitle = state.activeTaskTitle;
		return view;
	});
}
/**
* 流转图装配（AC-5）：列 = 依赖深度（0 起），行 = 同列内计划顺序。
*
* 只画图不排版：列距/行距/画布尺寸在客户端 CSS 里（`views/FlowCanvas`）。
* r14 AC-5：节点首行要角色名，`roleName` 由宿主给出（任务详情里是 `name || roleId`，
* 所以旧 run 也一定会落到角色 id 而不是任务 id 或空白）。
* 环依赖（坏数据）用过访问集兜住，深度按 0 兜底 —— 画错也比抛错让整页空白好。
*/
function flowOf(tasks) {
	const byId = new Map(tasks.map((task) => [task.id, task]));
	const depth = /* @__PURE__ */ new Map();
	const visiting = /* @__PURE__ */ new Set();
	const depthOf = (id) => {
		const cached = depth.get(id);
		if (cached !== void 0) return cached;
		const task = byId.get(id);
		if (task === void 0) return 0;
		if (visiting.has(id)) return 0;
		visiting.add(id);
		let value = 0;
		for (const dep of task.dependsOn) {
			if (!byId.has(dep)) continue;
			value = Math.max(value, depthOf(dep) + 1);
		}
		visiting.delete(id);
		depth.set(id, value);
		return value;
	};
	const rowsInColumn = /* @__PURE__ */ new Map();
	const nodes = tasks.map((task) => {
		const column = depthOf(task.id);
		const row = rowsInColumn.get(column) ?? 0;
		rowsInColumn.set(column, row + 1);
		return {
			id: task.id,
			title: task.title,
			status: task.status,
			roleId: task.roleId,
			roleName: task.roleName,
			column,
			row,
			usage: task.usage,
			duration: task.duration
		};
	});
	const edges = [];
	for (const task of tasks) for (const dep of task.dependsOn) {
		if (!byId.has(dep)) continue;
		edges.push({
			from: dep,
			to: task.id,
			upstreamDone: byId.get(dep)?.status === "done"
		});
	}
	let columns = 0;
	let rows = 0;
	for (const node of nodes) {
		columns = Math.max(columns, node.column + 1);
		rows = Math.max(rows, node.row + 1);
	}
	return {
		nodes,
		edges,
		columns,
		rows
	};
}
/** 分桶键归一：`resolve()` 去掉尾斜杠与 `./`，同一工作区的新旧 run 才落进同一个桶。 */
function bucketKeyOf(path) {
	const text = (path ?? "").trim();
	return text === "" ? "" : resolve(text);
}
/**
* 项目分组（r19 修正命名与归属）。
*
* 每个 summary 的**有效工作区**按优先级取：
*   ① `summary.project` 命中 registry 的 path（历史写对了的 run）；
*   ② registry 按 `sessionId` 反查（project 写成 profile 目录的老 run）；
*   ③ 都没有 → 沿用 `summary.project`（旧行为：按 basename 展示；空 = 历史桶）。
*
* 桶键一律用**解析后的 path**：同一个工作区的「旧 run（project=profile）」与
* 「新 run（project=workspace）」必须合并成一行，否则用户会看到两个同名项目。
*/
function groupProjects(deps, summaries, at) {
	const buckets = /* @__PURE__ */ new Map();
	const bucketFor = (path, unknown, title) => {
		const resolved = bucketKeyOf(path);
		const key = unknown ? UNKNOWN_PROJECT_ID : resolved;
		const existing = buckets.get(key);
		if (existing !== void 0) {
			if (existing.title === void 0 && title !== void 0) existing.title = title;
			return existing;
		}
		const created = {
			path: unknown ? void 0 : resolved !== "" ? resolved : path,
			...unknown || title === void 0 ? {} : { title },
			summaries: [],
			unknown
		};
		buckets.set(key, created);
		return created;
	};
	const byPath = /* @__PURE__ */ new Map();
	const bySession = /* @__PURE__ */ new Map();
	for (const entry of deps.workspaces?.() ?? []) {
		const key = bucketKeyOf(entry.path);
		if (key !== "" && !byPath.has(key)) byPath.set(key, entry);
		for (const sessionId of entry.sessionIds) {
			const id = (sessionId ?? "").trim();
			if (id !== "" && !bySession.has(id)) bySession.set(id, entry);
		}
	}
	bucketFor(deps.workspace, false, byPath.get(bucketKeyOf(deps.workspace))?.title);
	for (const summary of summaries) {
		const project = (summary.project ?? "").trim();
		const entry = (project === "" ? void 0 : byPath.get(bucketKeyOf(project))) ?? bySession.get(summary.sessionId);
		if (project === "" && entry === void 0) {
			bucketFor(void 0, true).summaries.push(summary);
			continue;
		}
		bucketFor(entry?.path ?? project, false, entry?.title).summaries.push(summary);
	}
	const known = [];
	let unknown = null;
	for (const bucket of buckets.values()) {
		const view = projectViewOf(deps, bucket, at);
		if (bucket.unknown) unknown = view;
		else known.push(view);
	}
	known.sort((a, b) => (b.lastActiveAt ?? 0) - (a.lastActiveAt ?? 0) || a.name.localeCompare(b.name));
	return unknown === null ? known : [...known, unknown];
}
function projectViewOf(deps, bucket, at) {
	const runs = [...bucket.summaries].sort((a, b) => b.createdAt - a.createdAt);
	let lastActiveAt;
	for (const summary of runs) {
		const active = Math.max(summary.createdAt, summary.finishedAt ?? 0);
		lastActiveAt = lastActiveAt === void 0 ? active : Math.max(lastActiveAt, active);
	}
	let total;
	for (const summary of runs) {
		if (summary.usageTotals === void 0) continue;
		total = addTotals(total, summary.usageTotals);
	}
	const view = {
		id: bucket.unknown ? UNKNOWN_PROJECT_ID : bucket.path ?? "",
		name: bucket.unknown ? UNKNOWN_PROJECT_NAME : bucket.title ?? projectNameOf(bucket.path),
		runs: runs.length,
		usage: usageCellOf(total, NO_USAGE_REASON),
		recentRuns: runs.slice(0, 20).map((summary) => projectRunViewOf(summary, at)),
		memories: bucket.unknown ? [] : deps.projectMemories(bucket.path ?? "").slice(0, MEMORY_INDEX_LIMIT)
	};
	if (bucket.path !== void 0 && !bucket.unknown) view.path = bucket.path;
	if (bucket.unknown) view.unknown = true;
	if (lastActiveAt !== void 0) view.lastActiveAt = lastActiveAt;
	return view;
}
function projectRunViewOf(summary, at) {
	const view = {
		runId: summary.runId,
		planStatus: summary.status,
		tasks: summary.tasks,
		done: summary.done,
		usage: usageCellOf(summary.usageTotals, NO_USAGE_REASON),
		duration: durationOfSummary(summary, at)
	};
	if (summary.plannedAt !== void 0) view.plannedAt = summary.plannedAt;
	if (summary.finishedAt !== void 0) view.finishedAt = summary.finishedAt;
	if (summary.goal !== void 0) view.goal = summary.goal;
	return view;
}
/** 历史列表只有摘要：缺 `plannedAt` 记「不可得」，不用 `createdAt` 冒充（口径会变）。 */
function durationOfSummary(summary, at) {
	if (summary.plannedAt === void 0) return durationCellOf({
		state: "unavailable",
		now: at
	});
	const ended = summary.finishedAt !== void 0;
	const terminal = summary.status === "cancelled" || summary.status === "terminated";
	if (!ended && terminal) return durationCellOf({
		startAt: summary.plannedAt,
		state: "unavailable",
		now: at
	});
	return durationCellOf({
		startAt: summary.plannedAt,
		...ended ? { endAt: summary.finishedAt } : {},
		state: ended ? "done" : "running",
		now: at
	});
}
/** 角色投影表（r54）：装配层没接时给空表（成员名回退 roleId、路由回「会话默认」）。 */
function roleListOf(deps) {
	return deps.roles?.() ?? [];
}
function roleNameOf(deps) {
	const map = /* @__PURE__ */ new Map();
	for (const role of deps.roles?.() ?? []) {
		const id = (role.id ?? "").trim();
		if (id === "") continue;
		const name = (role.name ?? "").trim();
		map.set(id, name === "" ? id : name);
	}
	return map;
}
/**
* 停滞阈值：优先走装配层注入的真设置（`deps.settings`）。
*
* 缺省 / 抛错 / 非正数一律回落 `defaultSettings().stallMs`，**绝不返回 0**
* （0 会让 `stallOf` 把每个在跑成员都判成停滞）。一次详情装配只调用一次，
* 由 `runDetailOf` 的 `stallMs` 参数带给所有成员。
*/
function stallMsOf(deps) {
	const fallback = defaultSettings().stallMs;
	try {
		const value = deps.settings?.().stallMs;
		return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
	} catch {
		return fallback;
	}
}
function addTotals(base, next) {
	const out = { total: (base?.total ?? 0) + next.total };
	const input = (base?.input ?? 0) + (next.input ?? 0);
	const output = (base?.output ?? 0) + (next.output ?? 0);
	if (input > 0) out.input = input;
	if (output > 0) out.output = output;
	return out;
}
function nowOf(deps) {
	const at = deps.now?.();
	return typeof at === "number" && Number.isFinite(at) ? at : Date.now();
}
// src/host/index.ts
/**
* 宿主插件入口（Cordis）。
*
* 顶层的三条硬纪律（AC-8 / AC-9）：
*   1. 不在模块顶层访问 `ctx.*`、不读文件、不 throw —— 任何失败都必须发生在 apply 之内且被兜住；
*   2. 任一部分装配失败不影响其余部分（面板至少能亮、工具至少能报「未就绪」）；
*   3. `node --input-type=module -e "await import('./lib/index.js')"` 必须干净退出。
*
* 这里是**唯一装配点**：把 bridge 的三个编排端口（dispatch / resume / receipt）接到
* `team/dispatch.ts` 的真实实现上，并启动成员存活对账轮询。工具与 HTTP 面板共用同一个
* `bridge.act`，所以「工具能用、面板不能」这类历史缺陷不会从装配层长出来。
*/
const name = "auto-team";
/**
* 硬依赖声明（cordis 的 `inject` 数组 = 全部 required；写入入口才与宿主加载顺序对齐）。
*
* 铁律：每个名字都必须对应源码里的一处 `ctx.<name>` 裸访问。漏声明的后果**不是功能降级**，
* 而是整条 entry 不激活（`dsh: warning: 1 entry did not activate` +
* `cannot get property "x" without inject`），真机上表现为「工具在、面板永远不出现」。
* 名单的唯一判据是 `test/host-contract.test.ts`（刻意双写：这里实现、那里断言，不许第三处抄写）。
*
* 可选服务 `webServer` / `llm` / `agentDefaultModel` **不许**出现在这里：它们只能经
* `adapters.optionalService()` 走 `ctx.get` 读取（缺失时降级，不能拖垮整条 entry）。
*/
const inject = [
	"tools",
	"systemPrompt",
	"agents",
	"agentTeams"
];
/** 队长提示词里的会话标识：单会话 profile 下用 'current' 与实际工具调用元信息对齐。 */
const DEFAULT_SESSION = "current";
function apply(ctx, options) {
	const home = homedir();
	const workspace = options?.workspace ?? process.cwd();
	const dataRoot = globalDataRoot(home);
	const now = () => Date.now();
	const store = new RunsStore(runsDir(home));
	const roles = createRoleRepo({
		dir: rolesDir(home),
		skillsDir: skillsDir(home),
		now
	});
	/**
	* 设置仓储（r7 AC-13）：`settings.json` 是**唯一**可配参数写入点，路径由
	* `paths.settingsPath(home)` 单点推导（真机 = `~/.dsh/auto-team/settings.json`）。
	*
	* 文件缺失时 `read()` 返回缺省值且**不建文件**（首启不落盘，避免把缺省值冻成用户的设置）；
	* 内容损坏/非法时回落缺省并 warn —— 设置坏了不能拖垮整条 entry。
	*/
	const settingsRepo = createSettingsRepo({
		file: settingsPath(home),
		now,
		warn: (text) => warn(ctx, text)
	});
	try {
		roles.seed();
	} catch (error) {
		warn(ctx, `角色库初始化失败：${messageOf(error)}`);
	}
	/**
	* 技能 md 仓储（r10 AC-17/AC-20）：`<home>/.dsh/auto-team/skills/<id>.md`。
	*
	* 与角色库**同一个 home 根**但独立目录、独立仓储：技能是四来源（内置/导入/系统/自建）
	* 的可编辑实体，角色是 JSON。seed 只做「缺失的内置技能铺底 / 老 md 缺 frontmatter 只前置」，
	* 因此重启永远不会覆盖用户改过的正文（AC-20 的唯一保证点）。失败只 warn，不阻断装配 ——
	* 一条坏 md 不该让整个插件不激活。
	*/
	const skills = createSkillRepo({
		dir: skillsDir(home),
		now,
		warn: (text) => warn(ctx, text)
	});
	try {
		skills.seed();
	} catch (error) {
		warn(ctx, `技能库初始化失败（面板技能列表可能为空）：${messageOf(error)}`);
	}
	/** 宿主系统技能库（只读 `~/.agents/skills`，r10 AC-19）：只扫不写。 */
	const systemSkills = createSystemSkillSource({
		dir: systemSkillsDir(home),
		warn: (text) => warn(ctx, text)
	});
	/**
	* 模型清单缓存（r10 AC-16）：`PanelSnapshot` 是同步 API，宿主清单是异步的，这里握手。
	* 立即预热一次（不 await：装配期不许等宿主），失败降级成 `empty + reason`。
	*/
	const modelCatalog = createModelCatalogCache({
		read: () => readModelCatalog(ctx),
		now,
		ttlMs: MODEL_CATALOG_TTL_MS
	});
	modelCatalog.refresh(true);
	const memoryRoots = {
		publicDir: publicMemoryDir(home),
		projectDir: projectMemoryDir(workspace)
	};
	const artifactsDir = projectArtifactsDir(workspace);
	const spawnPorts = createSpawnPorts(ctx);
	const routePorts = createRoutePorts(ctx);
	/**
	* 记忆展开端口（AC-9 / r22）：`createExpander` 需要读盘但不需要宿主 API。
	*
	* **不能**在 apply 时刻用 `memoryRoots` 建一次就固定 —— 那正是「记忆写错项目」的同源缺陷：
	* 展开会永远读装配目录。这里改成工厂：bridge 每次按会话/run 解析出本次的根，再传进来。
	*/
	const expander = (id, depth, roots) => createExpander({ roots }).expand(id, depth);
	/** 宿主成员名单（做成方法而不是快照：每次对账都取当时的事实，不用缓存的旧名单）。 */
	function listMembers(rootId) {
		return listHostMembers(ctx, rootId);
	}
	function hostConcurrency() {
		const host = resolveConcurrencyLimit(ctx);
		const cap = settingsRepo.read().concurrencyLimit;
		const limit = host.source === "host" ? Math.min(host.limit, cap) : cap;
		return {
			limit,
			source: host.source,
			requested: cap,
			clamped: limit < cap
		};
	}
	/**
	* 会话工作区（门禁 cwd 的唯一解析点）。
	*
	* `apply()` 在宿主启动时只跑一次，`options.workspace ?? process.cwd()` 拿到的是宿主 profile
	* 目录而不是用户打开的仓库；会话根目录只有宿主知道 —— `agents.get(sessionId)` →
	* `agent.session.header.cwd`（同宿主 `dsh-plugin-teamflow` 的实测用法）。
	* 任何一步取不到都返回 undefined，由 bridge 回退到装配 workspace（不改变旧行为）。
	*/
	function sessionWorkspace(sessionId) {
		try {
			return sessionWorkspaceOf(ctx.agents?.get?.(sessionId));
		} catch {
			return;
		}
	}
	/**
	* 宿主工作区注册表（r19）：**每次现读**，不在 apply 时快照。
	*
	* 服务可能比本插件晚激活（apply 早期 `ctx.get` 拿不到），也可能根本不存在
	* （headless / 旧宿主）。惰性读取让「晚激活」自动变正确，「不存在」自然退回旧行为
	* （`readWorkspaces` 返回 `[]`，左栏按路径 basename 展示）。
	*/
	const workspaces = () => readWorkspaces(ctx);
	/**
	* r22：记忆落点的会话 → 工作区解析（与 r19 的 run.project 同源）。
	*
	* 先取会话 cwd（正常会话），再按 sessionId 反查工作区注册表（agent 已卸载/旧会话）。
	* 取不到返回 undefined，由 `memoryLocationOf` 明确退化并在快照里给出原因。
	*/
	function memoryWorkspaceOf(sessionId) {
		const own = sessionWorkspace(sessionId);
		if (own !== void 0) return own;
		try {
			return workspaces().find((entry) => entry.sessionIds.includes(sessionId))?.path;
		} catch {
			return;
		}
	}
	/**
	* 成员 prompt 的拼装本体已搬到纯模块 `team/member-prompt.ts`（AC-10 的独立探针必须
	* import 到**真实**实现才能证明「技能正文真的进了 spawn prompt」）；装配层只留这一行委托，
	* 旧的拼装片段整段删除，避免同一份文案出现两个来源。
	*/
	function buildPrompt(input) {
		return buildMemberPrompt(input, {
			memoryFor: (goal) => bridge.memoryFor(goal, input.plan.sessionId),
			skillBodyOf: (skillId) => skills.get(skillId)?.body ?? ""
		});
	}
	/**
	* 推进落盘（r32）：`progress[memberId].at` 的**唯一写点**。
	*
	* 三条纪律：
	*  1. **按 memberId 直写**，不再从 agent 反查 binding —— 旧链路靠 `namesOf(agent).name` 反查，
	*     而宿主返回的是 `self`（详见 adapters.memberIdentityOf 的注释），那条路一直是死的。
	*  2. **节流**：`PROGRESS_SAVE_MIN_MS` 内的重复信号合并成一次 `store.save`（一次 save 是
	*     整份 run JSON 的 tmp+rename），既不丢「成员在推进」的事实，也不把磁盘刷爆。
	*  3. **绝不静默**：匹配不到 binding 时按 memberId 记一次 warn（真机上这正是「事件来了但
	*     面板还是说停滞」的唯一可见证据）。
	*/
	const PROGRESS_SAVE_MIN_MS = 1e3;
	const progressMissLogged = /* @__PURE__ */ new Set();
	/**
	* r39：累计调用数的内存计数（`progress[memberId].calls` 的真值来源）。
	*
	* 为什么不在节流分支里 `continue`：节流是为了少刷盘，不是为了少数调用 —— 1 秒内连发
	* 5 个工具调用时，旧写法会把 4 次吞掉，步数预算就永远到不了 40。计数先记内存，落盘
	* 仍按节流走：下一次 save 会带上累计值，最多晚一个节流窗口（≤1s）。
	*
	* 带 `taskId`：成员复用（同一 memberId 接下一个任务）时 dispatch 会删掉旧 progress 记录，
	* 内存计数必须跟着归零 —— 否则新任务开局就背着上一个任务的步数，40 次提醒会提前响。
	*/
	const progressCalls = /* @__PURE__ */ new Map();
	function recordProgress(memberId, at) {
		if (typeof memberId !== "string" || memberId === "") return;
		try {
			for (const summary of store.list()) {
				const state = store.load(summary.runId);
				if (!state) continue;
				const binding = state.bindings.find((item) => item.retired !== true && item.memberId === memberId);
				if (!binding) continue;
				const tracked = progressCalls.get(memberId);
				const calls = (tracked !== void 0 && tracked.taskId === binding.taskId ? tracked.calls : state.progress?.[memberId]?.calls ?? 0) + 1;
				progressCalls.set(memberId, {
					taskId: binding.taskId,
					calls
				});
				const prev = state.progress?.[memberId]?.at;
				if (typeof prev === "number" && at - prev < PROGRESS_SAVE_MIN_MS) continue;
				store.save({
					...state,
					progress: touchProgress(state.progress, memberId, at, calls)
				});
			}
		} catch (error) {
			warn(ctx, `推进记录失败：${messageOf(error)}`);
		}
	}
	/**
	* 成员级推进订阅（r32 真机假停滞的修复点）：spawn 一返回就按已知 memberId 装到
	* **成员自己的 `agent.ctx`** 上，不再依赖根作用域投递，也不依赖名字反查。
	*/
	const memberWatches = /* @__PURE__ */ new Map();
	const memberWatchWarned = /* @__PURE__ */ new Set();
	/**
	* idle 的**防误报护栏**（r41）：成员在本进程内先出现过 `running` 或至少一次 `tools/result`
	* 推进，才承认后续的 `idle` 是「本轮结束」。spawn 瞬间宿主也可能立刻报一次 idle，那时新
	* 派发的任务一步都没跑，把它当结束会把刚派出去的任务误标成「待回执」。
	*
	* 内存态、不落盘：进程重启后宁可漏报待回执（watcher 轮询路径仍会兜底判定），不要误报。
	*/
	const memberSawWork = /* @__PURE__ */ new Set();
	/**
	* t46：自动回执的两条内存集合（都不落盘 —— 幂等只需要在**本进程**成立，
	* 重启后宁可让队长手动点，也不要拿旧标记冒充「刚跑过」）。
	*
	*  - `autoReceiptInflight`：同一任务正在跑门禁，防同一次 idle 被两条信号各推一次；
	*    记「已代跑的轮次」的集合 r85 起改为 `autoReceiptAttempts`（带时刻与巡检次数），
	*    由它提供同键幂等与巡检冷却（见 receipt-watchdog.ts）。
	*/
	const autoReceiptInflight = /* @__PURE__ */ new Set();
	/**
	* r85：同一 (run, task, 第几轮) 最近一次代跑的时刻 + 被周期巡检重新触发的次数。
	* 事件/静默兜底路径仍只跑一次（同键存在即跳过）；周期巡检用 `at` 做同键冷却，
	* 并用 `receiptWatchdogTaskLastAt`（按任务）做换键之后的节流。
	*/
	const autoReceiptAttempts = /* @__PURE__ */ new Map();
	/** r85：周期巡检对每个任务最近一次重新触发的时刻（key = `${runId}|${taskId}`）。 */
	const receiptWatchdogTaskLastAt = /* @__PURE__ */ new Map();
	/** r85：最近一次真正完成候选扫描的巡检时刻（undefined = 本进程尚未巡检过）。 */
	let receiptWatchdogLastSweepAt;
	/**
	* 宿主代跑门禁，并按结果落一个事实。
	*
	* **动作一律经 `bridge.act('receipt')`**：preflightGate（未启用/计划暂停/终态）、任务级
	* 暂停拒绝、enqueueGate 排队、runGate 证据、applyReceipt 的 attempts 上限全部复用既有实现
	* —— 这里绝不自己调 gate，否则同一件事会有两套语义。
	*
	* 成功（任务真的离开 running 且有 evidence）→ 写 `autoReceipt` + 一条 captain→user 账本
	* 消息（带 taskId，面板活动流由 `activityOf` 从 messages 现算，因此「+activity」自动成立）；
	* 失败/竞态（rejected、任务已完成、已被别人收口）→ 不写 autoReceipt，回落 r41 的
	* 「待回执」观察事实（幂等：任务已离开 running 时它自己原样返回）。
	*/
	async function runAutoReceipt(job) {
		const { sessionId, runId, taskId, memberId, memberName, at, key } = job;
		try {
			const beforeTask = store.load(runId)?.plan.tasks.find((item) => item.id === taskId);
			const startedAt = now();
			const result = await bridge.act(sessionId, {
				type: "receipt",
				taskId
			}, runId);
			if (result.rejected?.code === "PAUSED") autoReceiptAttempts.delete(key);
			const fresh = store.load(runId);
			const task = fresh?.plan.tasks.find((item) => item.id === taskId);
			const exitCode = task?.evidence?.exitCode ?? void 0;
			const previous = beforeTask?.status;
			const gateRanNow = /^门禁(通过|未通过)/.test(result.notices?.[0] ?? "");
			const settledBefore = /* @__PURE__ */ new Set([
				"done",
				"review",
				"rework",
				"failed",
				"cancelled",
				"skipped"
			]);
			const succeeded = result.rejected === void 0 && task !== void 0 && task.evidence !== void 0 && gateRanNow && previous !== void 0 && !settledBefore.has(previous) && task.status !== "running" && task.status !== "gate" && task.evidence.at >= startedAt;
			if (fresh !== null && task !== void 0 && succeeded) {
				const marked = withAutoReceipt(task, {
					at: now(),
					exitCode: exitCode ?? -1
				});
				const next = appendMessage({
					...fresh,
					plan: {
						...fresh.plan,
						tasks: fresh.plan.tasks.map((item) => item.id === taskId ? marked : item)
					}
				}, makeMessage({
					from: "captain",
					to: "user",
					taskId,
					at: now(),
					body: `任务 ${taskId}：${autoReceiptNoteOf({
						rejected: void 0,
						exitCode
					})}`
				}));
				try {
					store.save(next);
				} catch (error) {
					warn(ctx, `自动回执落盘失败（任务 ${taskId}）：${messageOf(error)}`);
				}
				return;
			}
			if (fresh === null) return;
			const fallback = recordSilentFinish(fresh, {
				taskId,
				memberId,
				memberName,
				at
			});
			if (fallback === fresh) return;
			try {
				store.save(fallback);
			} catch (error) {
				warn(ctx, `待回执落盘失败：${messageOf(error)}`);
			}
		} catch (error) {
			warn(ctx, `自动回执失败（任务 ${taskId}）：${messageOf(error)}`);
			try {
				const fresh = store.load(runId);
				if (fresh !== null) {
					const fallback = recordSilentFinish(fresh, {
						taskId,
						memberId,
						memberName,
						at
					});
					if (fallback !== fresh) store.save(fallback);
				}
			} catch (inner) {
				warn(ctx, `待回执落盘失败：${messageOf(inner)}`);
			}
		} finally {
			autoReceiptInflight.delete(key);
		}
	}
	/**
	* r85：自动回执的唯一受理口 —— 只有它写内存账本、只有它发起 `runAutoReceipt`。
	*
	* - 在飞集合命中：任何触发都拒绝；
	* - 事件/静默兜底：同键已经代跑过就不再跑（r45 幂等语义原样保留）；
	* - 周期巡检（watchdog）：同键冷却 + 同任务节流，防止「刚代跑失败又换 key」被反复拉起；
	*   受理时 `kicks` 累加（只在内存，重启即清零）。
	*/
	function claimAutoReceipt(job, trigger) {
		if (autoReceiptInflight.has(job.key)) return false;
		if (trigger !== "watchdog" && autoReceiptAttempts.has(job.key)) return false;
		const current = store.load(job.runId);
		const currentTask = current?.plan.tasks.find((item) => item.id === job.taskId);
		if (current !== null && currentTask !== void 0 && (currentTask.gateTimeouts ?? 0) >= 2) {
			const noticeKey = `gate-timeout-manual:${job.taskId}:${currentTask.attempts ?? 0}:${currentTask.gateTimeouts}`;
			if (!current.messages.some((message) => message.messageId === noticeKey)) {
				const next = appendMessage(current, {
					...makeMessage({
						from: "captain",
						to: "user",
						taskId: job.taskId,
						at: job.at,
						body: `【门禁超时】任务 ${job.taskId} 已连续超时 ${currentTask.gateTimeouts} 次（上限 2 次）：已停止自动代跑门禁，需人工核对验收命令或超时设置后手动重新回执（超时不消耗返工次数）。`
					}),
					messageId: noticeKey
				});
				try {
					store.save(next);
				} catch (error) {
					warn(ctx, `门禁超时转人工提示落盘失败（任务 ${job.taskId}）：${messageOf(error)}`);
				}
			}
			return false;
		}
		const taskKey = `${job.runId}|${job.taskId}`;
		if (trigger === "watchdog") {
			if (!receiptWatchdogCooldownElapsed(autoReceiptAttempts.get(job.key)?.at, job.at)) return false;
			if (receiptWatchdogThrottled(receiptWatchdogTaskLastAt.get(taskKey), job.at)) return false;
		}
		autoReceiptInflight.add(job.key);
		const prev = autoReceiptAttempts.get(job.key);
		autoReceiptAttempts.set(job.key, {
			at: job.at,
			kicks: trigger === "watchdog" ? (prev?.kicks ?? 0) + 1 : prev?.kicks ?? 0
		});
		if (trigger === "watchdog") receiptWatchdogTaskLastAt.set(taskKey, job.at);
		runAutoReceipt(job);
		return true;
	}
	/**
	* r85：每 5 分钟一次的回执巡检（挂在既有 onDispatchTick 的 1500ms tick 上，不新增定时器）。
	*
	* 对象是「running、无证据、但已经很久没有任何推进/开始/修订/续聊」的任务 —— 连 silentFinish
	* 都没落盘的卡死任务（事件丢了/宿主重启前就没人干活/成员报 alive 却再也不动）。
	* 判定与冷却都在 receipt-watchdog.ts；每个 run 独立兜错，一个 run 读坏不连累其它 run。
	* 动作仍只经 `claimAutoReceipt → runAutoReceipt → bridge.act('receipt')`，与 r45/r70 同一条路。
	*/
	async function sweepStuckReceipts(reusedSummaries) {
		try {
			const at = now();
			if (!receiptWatchdogDue(receiptWatchdogLastSweepAt, at)) return;
			let enabled = true;
			try {
				enabled = settingsRepo.read().autoReceipt !== false;
			} catch {
				enabled = true;
			}
			if (!enabled) return;
			receiptWatchdogLastSweepAt = at;
			let summaries = reusedSummaries ?? null;
			if (summaries === null) try {
				summaries = store.list();
			} catch (error) {
				warn(ctx, `回执巡检无法列出运行（下一轮巡检重试）：${messageOf(error)}`);
				return;
			}
			let kicked = 0;
			let failed = 0;
			for (const summary of summaries) {
				if (summaryIsSettled(summary)) continue;
				try {
					const state = store.load(summary.runId);
					if (state === null) continue;
					if (state.plan.status === "paused") continue;
					if (!bridge.enabled(state.plan.sessionId)) continue;
					for (const task of state.plan.tasks) {
						const binding = state.bindings.find((item) => item.taskId === task.id && item.retired !== true);
						const progress = binding === void 0 ? void 0 : state.progress?.[binding.memberId];
						if (!receiptWatchdogCandidateOf({
							enabled: true,
							planPaused: false,
							taskPaused: state.taskPauses?.[task.id] !== void 0,
							status: task.status,
							hasEvidence: task.evidence !== void 0,
							hasAcceptance: task.acceptance.trim() !== "",
							hasBinding: binding !== void 0,
							progressAt: progress?.at,
							silentFinishAt: task.silentFinish?.at,
							startedAt: state.taskTimes?.[task.id]?.startedAt,
							spawnedAt: binding?.spawnedAt,
							revisedAt: task.revisedAt,
							lastResumeAt: task.lastResumeAt,
							now: at
						}).candidate || binding === void 0) continue;
						const key = autoReceiptKeyOf({
							runId: summary.runId,
							task,
							calls: progress?.calls
						});
						if (claimAutoReceipt({
							sessionId: state.plan.sessionId,
							runId: summary.runId,
							taskId: task.id,
							memberId: binding.memberId,
							memberName: binding.name,
							at,
							key
						}, "watchdog")) kicked += 1;
					}
				} catch (error) {
					failed += 1;
					warn(ctx, `回执巡检跳过 run ${summary.runId}：${messageOf(error)}`);
				}
			}
			if (kicked > 0) ctx.logger?.info?.(`[auto-team] 回执巡检：重新触发回执 ${kicked} 个任务`);
			if (failed > 0) warn(ctx, `回执巡检：${failed} 个 run 读取失败（下一轮巡检重试）`);
		} catch (error) {
			warn(ctx, `回执巡检异常：${messageOf(error)}`);
		}
	}
	/**
	* 轮询路径的自动回执兜底：扫掉**已经落盘为 silentFinish**的 running 任务。
	*
	* 为什么需要它：`recordMemberIdle` 只对**本进程收到 idle 事件**的成员生效。宿主重启、
	* 事件丢失、成员在插件启动前就已 idle 的 run，只会留下 silentFinish 而永远等不到事件；
	* 队长在忙需求修订时就会一直停在「等队长提交门禁回执」。
	*
	* 判定与事件路径共用 `shouldAutoReceipt`，动作仍只经 `bridge.act('receipt')`；
	* 幂等键含 revisedAt/calls：需求修订或成员重新干活后允许再次代跑。
	*/
	async function scanAwaitingReceipts() {
		let enabled = true;
		try {
			enabled = settingsRepo.read().autoReceipt !== false;
		} catch {
			enabled = true;
		}
		if (!enabled) return null;
		let summaries;
		try {
			summaries = store.list();
		} catch {
			return null;
		}
		for (const summary of summaries) {
			if (summaryIsSettled(summary)) continue;
			const state = store.load(summary.runId);
			if (state === null) continue;
			if (state.plan.status === "paused") continue;
			const candidates = state.plan.tasks.filter((task) => task.status === "running" && task.evidence === void 0 && task.silentFinish !== void 0);
			if (candidates.length === 0) continue;
			for (const task of candidates) {
				const binding = state.bindings.find((item) => item.taskId === task.id && item.retired !== true);
				if (binding === void 0) continue;
				const progress = state.progress?.[binding.memberId];
				if (progress?.at !== void 0 && task.silentFinish !== void 0 && progress.at > task.silentFinish.at) continue;
				const paused = state.taskPauses?.[task.id] !== void 0;
				const key = autoReceiptKeyOf({
					runId: summary.runId,
					task,
					calls: progress?.calls
				});
				if (!shouldAutoReceipt({
					status: task.status,
					paused,
					planPaused: false,
					hasEvidence: false,
					inflight: autoReceiptInflight.has(key) || autoReceiptAttempts.has(key),
					enabled
				})) continue;
				claimAutoReceipt({
					sessionId: state.plan.sessionId,
					runId: summary.runId,
					taskId: task.id,
					memberId: binding.memberId,
					memberName: binding.name,
					at: now(),
					key
				}, "silent-finish");
			}
		}
		return summaries;
	}
	/**
	* 成员结束本轮（`agent/status: idle`）→ 落「待回执」观察事实。
	*
	* 每个候选先问 `shouldAutoReceipt`（t46）：开启自动回执、任务仍 running、任务与计划都没暂停、
	* 没有证据、也没有在跑的代跑 → 交给 `runAutoReceipt`（走既有回执通路）；否则维持 r41 的行为，
	* 用同一个 `isSilentFinish` 判定后 `recordSilentFinish`（幂等、不刷新 at）并落盘。
	*
	* 除「代跑门禁」这一条外不推总线、不改任务状态、不自动 rework —— 那条通路自己的
	* `applyReceipt` 决定 done/rework。
	*/
	function recordMemberIdle(memberId, at) {
		try {
			const enabled = settingsRepo.read().autoReceipt !== false;
			for (const summary of store.list()) {
				const state = store.load(summary.runId);
				if (!state) continue;
				let next = state;
				const autoJobs = [];
				const plannedKeys = /* @__PURE__ */ new Set();
				for (const binding of state.bindings) {
					if (binding.retired === true || binding.memberId !== memberId) continue;
					const task = next.plan.tasks.find((item) => item.id === binding.taskId);
					if (task === void 0) continue;
					if (!isSilentFinish({
						task,
						binding,
						memberStopped: true
					})) continue;
					const calls = next.progress?.[memberId]?.calls;
					const key = autoReceiptKeyOf({
						runId: summary.runId,
						task,
						calls
					});
					if (shouldAutoReceipt({
						status: task.status,
						paused: state.taskPauses?.[task.id] !== void 0 || task.status === "paused",
						planPaused: state.plan.status === "paused",
						hasEvidence: task.evidence !== void 0,
						inflight: autoReceiptInflight.has(key) || autoReceiptAttempts.has(key) || plannedKeys.has(key),
						enabled
					})) {
						plannedKeys.add(key);
						autoJobs.push({
							sessionId: state.plan.sessionId,
							runId: summary.runId,
							taskId: task.id,
							memberId: binding.memberId,
							memberName: binding.name,
							at,
							key
						});
						continue;
					}
					next = recordSilentFinish(next, {
						taskId: task.id,
						memberId: binding.memberId,
						memberName: binding.name,
						at
					});
				}
				if (next !== state) try {
					store.save(next);
				} catch (error) {
					warn(ctx, `待回执落盘失败：${messageOf(error)}`);
				}
				for (const job of autoJobs) claimAutoReceipt(job, "idle");
			}
		} catch (error) {
			warn(ctx, `待回执判定失败（成员 ${memberId}）：${messageOf(error)}`);
		}
	}
	function watchMember(memberId) {
		if (typeof memberId !== "string" || memberId === "" || memberWatches.has(memberId)) return;
		const watch = watchMemberProgress(ctx, memberId, (info) => {
			memberSawWork.add(info.memberId);
			recordProgress(info.memberId, info.at);
		}, (info) => {
			if (info.status === "running") {
				memberSawWork.add(info.memberId);
				return;
			}
			if (info.status !== "idle") return;
			if (!memberSawWork.has(info.memberId)) return;
			recordMemberIdle(info.memberId, info.at);
		});
		if (watch.ok) {
			memberWatches.set(memberId, watch.stop);
			return;
		}
		if ((watch.reason ?? "").includes("旧宿主")) return;
		if (!memberWatchWarned.has(memberId)) {
			memberWatchWarned.add(memberId);
			warn(ctx, `成员 ${memberId} 装不上成员级推进订阅（${watch.reason ?? "未知原因"}）：本轮进度可能不推进`);
		}
	}
	/** 停止全部成员级订阅（由下面**同一个** effect 一起清理，别再多挂一份 disposer）。 */
	function stopMemberWatches() {
		for (const stop of memberWatches.values()) try {
			stop();
		} catch {}
		memberWatches.clear();
	}
	const spawn = async (input) => {
		const result = await spawnPorts.spawn({
			prompt: input.prompt,
			name: input.name,
			description: taskLabelOf(input.task),
			route: input.role?.model,
			sessionId: input.plan.sessionId,
			taskId: input.task.id
		});
		if (result.ok) watchMember(result.memberId);
		return result;
	};
	/** 派发端口：并发切片、角色缺失拒绝、幂等复用、逐角色模型预校验都在 dispatchReady 里。 */
	const dispatch = async (state) => {
		const result = await dispatchReady(state, {
			store,
			spawn,
			roles,
			buildPrompt,
			listMembers,
			routePort: routePorts,
			...canReadSessionRoute(ctx) ? {
				readSessionRoute: (sessionId) => readSessionRoute(ctx, sessionId),
				readCallerRoute: () => readCallerRoute(ctx)
			} : {},
			sendMessage: spawnPorts.sendMessage,
			hostConcurrency,
			maxAttempts: () => settingsRepo.read().maxAttempts,
			now
		});
		return {
			started: result.started,
			skipped: result.skipped,
			errors: result.errors,
			renamed: result.renamed
		};
	};
	/**
	* 自动派发（r13 AC-8）：计划落盘即派发，**直调上面的 `dispatch` 端口**，绝不再走
	* `bridge.act({type:'dispatch'})` —— AC-8 断言 dispatch 动作调用为 0，而四道闸（并发/依赖/
	* 写域/暂停）全部已收口在 `dispatchReady`，从这条闭包进去与手动派发行为完全一致。
	*
	* 单飞状态放在 dispatcher 自己的 Map 里（不落 RunState）：跨进程重启后不能残留「正在派发」。
	* 失败在 `onStatus` 里只记 warn：`stallAlerts` 的归一化只接受 kind='tool'，写进去会被丢弃。
	*/
	/**
	* 派发失败通知环（r14 AC-3）：受理制之后工具不再 await spawn，「后台没起来」必须自己长腿回来。
	* 内存态（cap 5、不落盘）：进程重启后旧失败不该再算「刚发生的事实」，与单飞状态同一取舍。
	* createBridge 把它并入既有 activityOf（kind='status'），所以快照形状零扩张。
	*/
	const dispatchNotes = createDispatchNotes(now);
	const autoDispatcher = createAutoDispatcher({
		store,
		dispatch,
		now,
		onStatus: (_runId, text) => warn(ctx, text),
		onError: (runId, text) => {
			warn(ctx, text);
			dispatchNotes.add(runId, text);
		},
		onClear: (runId) => dispatchNotes.clear(runId)
	});
	/** 恢复端口：只处理 running/gate/interrupted，重复调用必须幂等（AC-17）。 */
	const resume = async (state) => {
		const result = await resumeRun(state, {
			store,
			listMembers,
			sendMessage: spawnPorts.sendMessage,
			now
		});
		for (const binding of state.bindings) if (binding.retired !== true) watchMember(binding.memberId);
		return {
			resumed: result.resumed,
			skipped: result.skipped,
			unchanged: result.unchanged
		};
	};
	/** 回执端口：`done` 的唯一写点（AC-19），门禁证据由 bridge 传入。 */
	const applyReceiptPort = (state, taskId, receipt, at, maxAttempts) => applyReceipt(state, taskId, receipt, at, maxAttempts);
	const sendMessage = (memberId, text, sessionId) => spawnPorts.sendMessage(memberId, text, sessionId);
	/**
	* 队长模型投影（AC-2 / AC-3）：**配置位与能力位分开**。
	*
	* - 配置（`<dataRoot>/captain.json`）永远读并回显——用户写了什么就一定看得见；
	* - 能力位只认实测：`captainAgentScopeOf` 拿不到主 session 的作用域、或 `installCaptainRoute`
	*   返回 null，就落 `unsupported`。绝不因为「配置存在」就宣称生效（anti-goal 5）。
	*/
	let captainView = captainModelView(null, "unsupported");
	/** 当前装上的队长路由撤销函数（重装时先撤销，避免改两次设置叠两个路由）。 */
	let captainUndo = null;
	/** 卸载清理钩子只注册一次（`registerEffect` 每多注册一个都会让装配面多一条清理）。 */
	let captainCleanupRegistered = false;
	/**
	* 队长模型装配（r7 改造）：**`settings.json` 是唯一写入点**，既有 `<dataRoot>/captain.json`
	* 降级为迁移期只读回落 —— 否则「设置页改了不生效」或「两边各说一套」必犯其一。
	*
	* - 配置位与能力位仍然分开：配置永远回显，能力位只认实测（`captainAgentScopeOf` /
	*   `installCaptainRoute` 任一拿不到就 `unsupported`），绝不因「配置存在」宣称生效。
	* - 可重入：保存设置后由 `onSettingsSaved` 再调一次，旧路由先撤销。
	*/
	function syncCaptainRoute() {
		try {
			const route = settingsRepo.read().captainModel ?? null ?? readCaptainModel(dataRoot);
			captainUndo?.();
			captainUndo = null;
			let capability = captainAgentScopeOf(ctx) === null ? "unsupported" : "ok";
			if (route !== null && capability === "ok") {
				const undo = installCaptainRoute(ctx, route);
				if (undo === null) {
					capability = "unsupported";
					warn(ctx, `队长模型 ${route.provider}/${route.model} 未生效：宿主未提供可安装的主 session 作用域`);
				} else {
					captainUndo = undo;
					if (!captainCleanupRegistered) {
						captainCleanupRegistered = true;
						registerEffect(ctx, () => {
							captainUndo?.();
							captainUndo = null;
						});
					}
				}
			}
			captainView = captainModelView(route, capability);
			if (route !== null && capability === "ok") ctx.logger?.info?.(`[auto-team] 队长模型已生效：${route.provider}/${route.model}`);
		} catch (error) {
			warn(ctx, `队长模型装配失败（面板显示未生效）：${messageOf(error)}`);
			captainView = captainModelView(null, "unsupported");
		}
	}
	syncCaptainRoute();
	/**
	* Trigger 总线（AC-13~AC-18）：判定与记账在这里，推进仍然只有 `bridge.act` 一个出口。
	*
	* 先声明后赋值是为了打破环：快照要读总线健康度（`triggerHealth`），总线又需要 bridge。
	*/
	let bus = null;
	/**
	* 成员对账 watcher 句柄（r7 起可重建）：停滞阈值与返工上限来自 settings，
	* 用户保存设置后必须按新阈值重建，否则「改了不生效」只能靠重启治。
	* 重建只碰 watcher 自己的表（先 stop 再 start），全仓定时器仍然只有一处。
	*/
	let watcherRef = null;
	function startWatcher() {
		watcherRef?.stop();
		const settings = settingsRepo.read();
		watcherRef = createMemberWatcher({
			store,
			listMembers,
			onWarn: (text) => warn(ctx, text),
			now,
			stallMs: settings.stallMs,
			maxAttempts: settings.maxAttempts,
			reviewPolicy: settings.reviewPolicy,
			awaitTimeoutMs: WATCHER_AWAIT_TIMEOUT_MS,
			gateTimeoutMs: settings.gateTimeoutMs,
			stepReminderAt: settings.stepReminderAt,
			sendMemberMessage: (memberId, text, sessionId) => spawnPorts.sendMessage(memberId, text, sessionId),
			onDispatchTick: async () => {
				try {
					await withAwaitTimeout(autoDispatcher.tick(), WATCHER_AWAIT_TIMEOUT_MS, "自动派发 tick");
				} catch (error) {
					warn(ctx, `自动派发 tick 失败（下一轮重试）：${messageOf(error)}`);
				}
				let summaries = null;
				try {
					summaries = await withAwaitTimeout(scanAwaitingReceipts(), WATCHER_AWAIT_TIMEOUT_MS, "回执扫描");
				} catch (error) {
					warn(ctx, `回执扫描失败（下一轮重试）：${messageOf(error)}`);
				}
				if (summaries === null) return;
				try {
					await withAwaitTimeout((async () => {
						await sweepStuckReceipts(summaries);
					})(), WATCHER_AWAIT_TIMEOUT_MS, "卡死回执巡检");
				} catch (error) {
					warn(ctx, `卡死回执巡检失败（下一轮重试）：${messageOf(error)}`);
				}
			},
			onPoll: async (state) => {
				if (bus === null) return;
				await bus.poll(state);
			}
		});
		watcherRef.start();
	}
	/**
	* 队长留痕记录器（r11 F7）：落 `<home>/.dsh/auto-team/deviations.jsonl`，与 runs 同根、仓库外。
	*
	* 构造不做 IO（读写在 `record()` 里且已 fail-open），所以这里不需要 try/catch；
	* 真正必须被兜住的是**订阅**——见下面的 ④½。
	*/
	const deviations = createDeviationRecorder({
		file: deviationsPath(home),
		sessionId: DEFAULT_SESSION,
		warn: (text) => warn(ctx, text)
	});
	/**
	* 左栏项目库（r13 AC-15/AC-23）：装配放在**独立缓存对象**里 —— snapshot 期间零 library 装配，
	* 所以右栏轮询再密也不会把项目表拖慢。记忆索引只经 `listMemoryItems` 一个来源（两轨同实现）。
	*/
	const libraryDeps = {
		store,
		workspace,
		now,
		publicMemories: () => listMemoryItems(memoryRoots.publicDir, "public"),
		projectMemories: (target) => listMemoryItems(projectMemoryDir(target), "project"),
		roles: () => roles.list().map((role) => ({
			id: role.id,
			name: role.name,
			model: role.model
		})),
		runsDir: runsDir(home),
		workspaces,
		settings: () => settingsRepo.read()
	};
	const libraryCache = createLibraryCache(libraryDeps);
	const bridge = createBridge({
		store,
		roles,
		memoryRoots,
		workspaceOf: memoryWorkspaceOf,
		dataRoot,
		dispatch,
		resume,
		applyReceipt: applyReceiptPort,
		sendMessage,
		dispatchNotices: dispatchNotes,
		gate: {
			cwd: workspace,
			artifactsDir,
			workspaceOf: sessionWorkspace
		},
		hostConcurrency,
		deviations,
		...spawnPorts.interruptMember === void 0 ? {} : { interruptMember: spawnPorts.interruptMember },
		now,
		/**
		* r17：用量改读宿主**会话投影**（`session/event` 在真机从未投递到插件）。
		* 读口留在 adapters（宿主 API 唯一入口），bridge 每次快照前用它把成员累计用量覆盖进落盘 usage。
		*/
		readSessionUsage: (sessionId) => readSessionTokenUsage(ctx, sessionId),
		readSessionCalls: (sessionId) => readSessionCallCount(ctx, sessionId),
		onUsagePersistError: (text) => warn(ctx, text),
		listMembers,
		memberListHealth: (sessionId) => watcherRef?.memberListHealth(sessionId),
		onWarn: (text) => warn(ctx, text),
		captainModel: () => captainView,
		settingsRepo,
		skills,
		systemSkills,
		modelCatalog: () => modelCatalog.view(),
		onSettingsSaved: () => {
			syncCaptainRoute();
			startWatcher();
		},
		triggerHealth: () => bus === null ? {
			degraded: true,
			reason: "Trigger 总线未装配，推进只剩轮询兜底"
		} : bus.health(),
		libraryView: (query) => libraryCache.view(query),
		isKnownWorkspace: (path) => isKnownWorkspace(libraryDeps, path),
		/**
		* 落盘后的统一通知点（AC-8 的「任务终态」触发点）：bridge 每次 save 都会经过这里，
		* 因此 receipt / cancelTask / skipTask / 门禁回写全都自动补派发，不需要每个动作各接一次。
		* 同时清掉 library 缓存：项目列表里的 run 状态必须与刚落盘的真值一致。
		*/
		onRunChanged: (sessionId, runId, cause) => {
			libraryCache.invalidate();
			autoDispatcher.reset(runId);
			autoDispatcher.kick(sessionId, runId, cause);
		},
		expander
	});
	try {
		bus = createTriggerBus({
			store,
			bridge,
			now
		});
	} catch (error) {
		warn(ctx, `Trigger 总线启动失败（四类事件不再自动推进，面板显示降级）：${messageOf(error)}`);
	}
	try {
		registerTools(ctx, {
			store,
			roles,
			bridge,
			now,
			workspace,
			/**
			* r19：run 的 `project` 真源 = 会话 cwd（用户打开的仓库），不是宿主 profile 目录。
			*
			* 顺序：会话 header 的 canonical cwd → 注册表按 sessionId 反查 → undefined（工具层再
			* 退回装配 workspace）。第一条覆盖正常会话；第二条兜住「agent 已卸载但注册表还认识它」。
			*/
			workspaceOf: (sessionId) => memoryWorkspaceOf(sessionId),
			autoDispatch: (sessionId, runId, cause) => autoDispatcher.kick(sessionId, runId, cause),
			dispatchReports: (sessionId) => autoDispatcher.reportsOf(sessionId)
		});
	} catch (error) {
		warn(ctx, `工具注册失败：${messageOf(error)}`);
	}
	try {
		registerCaptainPrompt(ctx, { bridge }, DEFAULT_SESSION);
	} catch (error) {
		warn(ctx, `提示词注入失败：${messageOf(error)}`);
	}
	try {
		registerHttpBridge(ctx, {
			bridge,
			defaultSessionId: () => DEFAULT_SESSION
		});
	} catch (error) {
		warn(ctx, `面板桥注册失败：${messageOf(error)}`);
	}
	try {
		const progressSub = onMemberProgress(ctx, ({ agent, at }) => {
			try {
				const identity = agent === void 0 ? void 0 : memberIdentityOf$1(ctx, agent);
				if (!identity) return;
				if (typeof identity.id === "string" && identity.id !== "") watchMember(identity.id);
				const memberId = typeof identity.id === "string" ? identity.id : "";
				let matched = false;
				for (const summary of store.list()) {
					const state = store.load(summary.runId);
					if (!state) continue;
					const hit = state.bindings.find((binding) => binding.retired !== true && (memberId !== "" && binding.memberId === memberId || identity.name !== "" && binding.name === identity.name));
					if (!hit) continue;
					matched = true;
					recordProgress(hit.memberId, at);
				}
				if (!matched && memberId !== "" && !progressMissLogged.has(memberId)) {
					progressMissLogged.add(memberId);
					warn(ctx, `推进信号来自未登记的 agent（id=${memberId} name=${identity.name || "?"}）：本轮进度不会推进`);
				}
			} catch (error) {
				warn(ctx, `推进记录失败：${messageOf(error)}`);
			}
		});
		registerEffect(ctx, () => {
			progressSub.stop();
			stopMemberWatches();
		});
	} catch (error) {
		warn(ctx, `成员推进事件订阅失败：${messageOf(error)}`);
	}
	/**
	* 队长作用域的事件补订（r36③）：`subagent/end` / `agent/error` 在宿主里是**带 scope carrier 的
	* 定向派发**，只挂通用的 `ctx.on + {global:true}` 订阅在真机上可能一条都收不到（r36 取证：handler 从未被有效调用）。
	* 这里在队长自己的 `agent.ctx` 上再订一份，判定复用同一个 `handleTriggerEvent`（同源，不写第二套）。
	*
	* apply 期通常拿不到队长 agent（`currentInitiator` 只在工具执行链里有值），所以先试一次，
	* 拿不到就静默等下一次队长工具结果 —— 本函数幂等，已订上后直接返回。
	*/
	let captainEventSub = null;
	let captainEventWarned = false;
	function ensureCaptainTriggerEvents() {
		if (captainEventSub !== null) return;
		try {
			const sub = onCaptainScopedTriggerEvents(ctx, handleTriggerEvent);
			if (sub.degraded) return;
			captainEventSub = sub;
			registerEffect(ctx, () => {
				captainEventSub = null;
				sub.stop();
			});
		} catch (error) {
			if (captainEventWarned) return;
			captainEventWarned = true;
			warn(ctx, `队长作用域事件订阅失败（成员终结仍靠根作用域 + 轮询兜底）：${messageOf(error)}`);
		}
	}
	try {
		registerEffect(ctx, onCaptainToolResult(ctx, ({ toolName, args }) => {
			deviations.record({
				toolName,
				args
			});
			ensureCaptainTriggerEvents();
		}).stop);
	} catch (error) {
		warn(ctx, `队长留痕未装配（面板不显示执行痕迹）：${messageOf(error)}`);
	}
	try {
		registerEffect(ctx, registerToolGuard(ctx, (request) => guardOf({
			role: request.agentId === null ? "captain" : "member",
			toolName: request.toolName,
			args: request.args
		})));
	} catch (error) {
		warn(ctx, `noWait 守卫未装配（队长仍可能前台同步长等待）：${messageOf(error)}`);
	}
	/**
	* 成员终结事件 → Trigger 的**唯一判定入口**：根作用域订阅与队长作用域补订都调它。
	* 两路同源，判定只有这一份；`recordSilentFinish` 幂等，重复投递不会双写。
	*/
	const handleTriggerEvent = (eventName, payload) => {
		try {
			if (eventName !== "agent/error" && eventName !== "subagent/end") return;
			if (bus === null) return;
			const ids = payloadIdsOf(payload);
			if (ids.size === 0) return;
			const at = now();
			for (const summary of store.list()) {
				const state = store.load(summary.runId);
				if (!state) continue;
				let next = state;
				for (const binding of state.bindings) {
					if (binding.retired === true) continue;
					if (!ids.has(binding.memberId) && !ids.has(binding.name)) continue;
					const task = next.plan.tasks.find((item) => item.id === binding.taskId);
					if (task !== void 0 && isSilentFinish({
						task,
						binding,
						memberStopped: true
					})) next = recordSilentFinish(next, {
						taskId: task.id,
						memberId: binding.memberId,
						memberName: binding.name,
						at
					});
					const trigger = triggerFromMemberExit(state.plan.runId, binding.memberId, eventName, at);
					bus.push(trigger).catch((error) => warn(ctx, `成员退出推进失败：${messageOf(error)}`));
					autoDispatcher.kick(state.plan.sessionId, state.plan.runId, "member-exit");
				}
				if (next !== state) try {
					store.save(next);
				} catch (error) {
					warn(ctx, `待回执落盘失败：${messageOf(error)}`);
				}
			}
		} catch (error) {
			warn(ctx, `Trigger 事件处理失败：${messageOf(error)}`);
		}
	};
	try {
		const subscription = onHostTriggerEvents(ctx, handleTriggerEvent);
		ensureCaptainTriggerEvents();
		if (subscription.degraded) {
			bus?.setEventSource(false);
			warn(ctx, "Trigger 事件源降级：部分宿主事件订阅失败，四类推进退回轮询兜底");
		} else bus?.setEventSource(true);
		registerEffect(ctx, () => subscription.stop());
	} catch (error) {
		warn(ctx, `Trigger 事件订阅失败（推进只剩轮询兜底）：${messageOf(error)}`);
	}
	/**
	* 用量记录（r13 AC-3/AC-19，U1 fail-open）：根作用域 `session/event` → 累加进所属 run。
	*
	* 归属判定只用**已落盘事实**（不猜宿主字段路径）：
	*   ① 事件里的会话 id 命中某 run 的 `bindings[].memberId` → 成员级（per-member）；
	*   ② 命中某 run 的 `plan.sessionId` → run 级合计（aggregate-only，成员级显示「不可得」）；
	*   ③ 都不命中 → 丢弃，绝不往无关 run 上记账。
	* 事件可能重复投递：去重键由纯模块给出（`eventKey`），去重表在装配层持有、不落盘。
	*/
	const usageDeduper = createUsageDeduper();
	function recordUsage(event) {
		const at = now();
		for (const summary of store.list()) {
			const state = store.load(summary.runId);
			if (!state) continue;
			const memberId = memberIdOf(state.bindings, event.sessionId);
			const sessionHit = event.sessionId !== void 0 && event.sessionId === state.plan.sessionId;
			if (memberId === void 0 && !sessionHit) continue;
			const key = event.eventKey ?? `${state.plan.runId}:${event.sessionId ?? ""}:${at}:${event.usage.input ?? ""}:${event.usage.output ?? ""}:${event.usage.total ?? ""}`;
			if (usageDeduper.seen(state.plan.runId, key)) continue;
			const attributed = memberId === void 0 ? event : {
				...event,
				memberId
			};
			store.save({
				...state,
				usage: applyUsage(state.usage, attributed, at)
			});
		}
	}
	try {
		const sessionSub = onSessionEvents(ctx, (payload) => {
			try {
				const event = usageOfSessionEvent(payload);
				if (event === null) return;
				recordUsage(event);
			} catch (error) {
				warn(ctx, `用量记录失败（面板显示不可得）：${messageOf(error)}`);
			}
		});
		if (sessionSub.degraded) warn(ctx, "用量事件源降级：token 用量显示「不可得」");
		registerEffect(ctx, () => sessionSub.stop());
	} catch (error) {
		warn(ctx, `用量事件订阅失败（token 用量显示不可得）：${messageOf(error)}`);
	}
	try {
		startWatcher();
		registerEffect(ctx, () => {
			watcherRef?.stop();
			watcherRef = null;
		});
		registerAgentCreated(ctx, (payload) => {
			const actual = payload.installed ?? payload.model ?? null;
			for (const summary of store.list()) {
				const state = store.load(summary.runId);
				if (!state) continue;
				const binding = state.bindings.find((item) => item.retired !== true && (item.memberId === payload.member.id || item.name === payload.member.name));
				if (!binding) continue;
				const role = roles.get(binding.roleId);
				const next = auditRoute(state, binding.taskId, role?.model ?? null, actual, now());
				if (next !== state) store.save(next);
			}
		});
	} catch (error) {
		warn(ctx, `运行时对账启动失败：${messageOf(error)}`);
	}
	ctx.logger?.info?.(`[auto-team] 已装配：data=${dataRoot} workspace=${workspace} artifacts=${artifactsDir}`);
}
function warn(ctx, text) {
	ctx.logger?.warn?.(`[auto-team] ${text}`);
}
function messageOf(error) {
	return error instanceof Error ? error.message : String(error);
}
/**
* 事件 payload 里的字符串集合（AC-12 的「不猜字段路径」做法）。
*
* 宿主四个事件的 payload 形状**未实测**（U2），所以这里不按 `payload.agent.id` 这类路径取值，
* 而是把 payload 里浅层出现的字符串收成一堆，再与 store 里**已登记的** memberId / name 求交。
* 命中即有事实依据（那个 id 是我们自己写进 bindings 的），没命中就静默跳过 —— 永不凭猜测造实体。
*/
function payloadIdsOf(payload) {
	const ids = /* @__PURE__ */ new Set();
	const seen = /* @__PURE__ */ new Set();
	const stack = [payload];
	let budget = 64;
	while (stack.length > 0 && budget > 0) {
		budget -= 1;
		const value = stack.pop();
		if (value === null || typeof value !== "object" || seen.has(value)) continue;
		seen.add(value);
		for (const child of Object.values(value)) if (typeof child === "string") ids.add(child);
		else if (child !== null && typeof child === "object") stack.push(child);
	}
	return ids;
}
var host_default = {
	name,
	inject,
	apply
};
export { apply, host_default as default, inject, name };
