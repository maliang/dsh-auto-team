/**
 * 面板的**纯视图模型**：没有 JSX、没有 React、没有 IO。
 *
 * 存在的理由（TECHNICAL §6 / DESIGN §0.4）：AC-18 的「成员已死但面板还显示运行中」、
 * AC-22 的「逐角色模型逐字展示 + 未下发标注」这些**可核验文本**原先长在带 JSX 的组件里，
 * 只能靠 QA 眼看。抽到这里之后 `node --test` 就能直接断言文案与状态映射。
 *
 * 纪律：
 *  1. 单向流动 —— viewmodel 出文案，组件只渲染。组件里**禁止**再写一份状态→文案的映射表
 *     （同一状态两处文案必然漂移，是本项目的历史 bug 族）。
 *  2. 数据只读不造 —— 缺字段一律给保守默认值（见 viewExtras），绝不用 `!` 强断。
 *  3. 纯函数 —— 同样的输入永远同样的输出，时间由调用方传入（便于单测固定）。
 */
import { TASK_STATUS_LABELS, TERMINAL_TASK_STATUSES, taskActionAllowed, taskActionDisabledReason } from '../shared/task-actions.ts'
import { plainSummaryOf } from '../shared/plain-summary.ts'
import type { TaskActionName } from '../shared/task-actions.ts'
import { roleStateOf, roleUsageCellOf } from '../shared/role-view.ts'
import type {
  CaptainModelView,
  DeviationView,
  DurationCell,
  DurationState,
  FlowEdgeView,
  FlowNodeView,
  FlowView,
  LibraryView,
  MemberStatus,
  MemberView,
  MemoryCurateReport,
  MemoryEntryView,
  MemoryFileView,
  MemoryItemView,
  MemoryLevel,
  MemoryQuotaView,
  MemoryTrack,
  PanelAction,
  PanelSnapshot,
  PendingConfirmationView,
  PlanRevision,
  PlanStatus,
  PlanTask,
  Role,
  RoleModelRoute,
  RoleTaskRef,
  RoleUsageView,
  RunDetailView,
  ScopeLockView,
  TaskDetailView,
  TaskReview,
  TaskStatus,
  TokenTotals,
  UsageCell,
  UsageMetric,
  UsageSource,
} from '../shared/types.ts'

/** dock 胶囊的 5 种 tone（DESIGN §2：关/待派发=idle，计划就绪=plan，在跑=run，失败=fail，全绿=done）。 */
export type CapsuleTone = 'idle' | 'run' | 'plan' | 'done' | 'fail'

export interface Capsule {
  tone: CapsuleTone
  text: string
  /** 悬停说明（阶段判定 detail）；缺省时渲染方回落用 text（r26）。 */
  title?: string
}

/** 徽标的语义 tone（styles.ts 的 [data-tone] 选择器据此上色）。 */
export type BadgeTone = 'business' | 'neutral' | 'warn' | 'danger' | 'success'

/** 「图标 + 文字 + 颜色」三元组：色弱与暗色主题下靠形状仍可分（DESIGN §0.4）。 */
export interface Badge {
  icon: string
  text: string
  tone: BadgeTone
}

/**
 * 任务状态（13 态）→ 徽标三元组：**文案一律读 `TASK_STATUS_LABELS`**（AC-27）。
 *
 * 宿主拒绝文案与面板徽标从同一张表派生；这里只补「图标 + 色调」两个视觉维度，
 * 不再写第二份中文。r11 新增 waiting / cancelled / skipped：等待是琥珀（被挡住，不是失败），
 * 取消与跳过是中性 —— 用户主动行为不该标红。
 */
const TASK_BADGES: Record<string, Badge> = {
  running: { icon: '●', text: TASK_STATUS_LABELS.running, tone: 'business' },
  blocked: { icon: '⛓', text: TASK_STATUS_LABELS.blocked, tone: 'warn' },
  rework: { icon: '↺', text: TASK_STATUS_LABELS.rework, tone: 'warn' },
  done: { icon: '✓', text: TASK_STATUS_LABELS.done, tone: 'success' },
  failed: { icon: '✕', text: TASK_STATUS_LABELS.failed, tone: 'danger' },
  interrupted: { icon: '⚡', text: TASK_STATUS_LABELS.interrupted, tone: 'danger' },
  pending: { icon: '·', text: TASK_STATUS_LABELS.pending, tone: 'neutral' },
  ready: { icon: '▸', text: TASK_STATUS_LABELS.ready, tone: 'business' },
  gate: { icon: '⚖', text: TASK_STATUS_LABELS.gate, tone: 'warn' },
  // r42：门禁已过、等人工点头。tone 不能与「运行中」（business）或「待回执」（warn，见
  // styles.ts 的 `[data-awaiting-receipt]`）撞色，否则三件事在窄宽下看起来一模一样；
  // success 表达「机器那关已经过了」，图标用 ✎ 与「已通过」的 ✓ 区分开。
  review: { icon: '✎', text: TASK_STATUS_LABELS.review, tone: 'success' },
  paused: { icon: '⏸', text: TASK_STATUS_LABELS.paused, tone: 'warn' },
  waiting: { icon: '⏳', text: TASK_STATUS_LABELS.waiting, tone: 'warn' },
  cancelled: { icon: '⊘', text: TASK_STATUS_LABELS.cancelled, tone: 'neutral' },
  skipped: { icon: '↷', text: TASK_STATUS_LABELS.skipped, tone: 'neutral' },
}

/** 成员状态（7 态）∪ 任务状态（13 态）的完整映射表 —— **全项目唯一一份**。 */
const BADGES: Record<string, Badge> = {
  ...TASK_BADGES,
  idle: { icon: '○', text: '空闲', tone: 'neutral' },
  // r21：宿主新增的两个成员态（`MemberStatus`），任务态表里没有同名词。
  // 「停止中」= 中断已发出、尚未确认；「已停止」= 已确认停止，都是忠实回显宿主字段。
  stopping: { icon: '◔', text: '停止中', tone: 'warn' },
  stopped: { icon: '■', text: '已停止', tone: 'neutral' },
}

const UNKNOWN_BADGE: Badge = { icon: '?', text: '未知', tone: 'neutral' }

/**
 * 成员卡专用徽标表（r21）。
 *
 * 与任务卡共用 `badge.text` 会冲突：任务 `waiting` 的文案是「等待中」（13 态词表，
 * 被 test/viewmodel.test.ts 与 test/client-ui.test.ts 钉死），而成员 `waiting` 的语义
 * 是**等待写域**。任务卡继续用 `statusBadge`，成员卡用本表 —— 两边都只读宿主状态，
 * 各自的中文在唯一一张表里。
 */
const MEMBER_BADGES: Record<string, Badge> = {
  ...BADGES,
  waiting: { icon: '⏳', text: '等待写域', tone: 'warn' },
}

/**
 * 成员状态 → 徽标（r21）：只给成员卡/成员页用。
 *
 * 之前成员卡的 `waiting` 落到任务词表显示「等待中」，看不出成员在等写域；
 * `stopping`/`stopped` 没有词表条目时更会回显英文原文。
 */
export function memberStatusBadge(status: MemberStatus | string): Badge {
  return MEMBER_BADGES[status] ?? { ...UNKNOWN_BADGE, text: status === '' ? '未知' : status }
}

/** 成员状态的悬停说明（r21）：只解释宿主已下发的事实，不推断「应该已经停了」。 */
export function memberStatusTitleOf(status: MemberStatus | string): string | undefined {
  if (status === 'stopping') return '已发出中断，尚未确认停止'
  if (status === 'stopped') return '中断已确认，成员已停止'
  return undefined
}

/** 需要独立徽标提示的成员态（r21）：这些态在角色卡上会被角色聚合状态盖住。 */
export const MEMBER_CARD_STATUSES: readonly MemberStatus[] = [
  'waiting',
  'stopping',
  'stopped',
  'cancelled',
]

/**
 * 角色卡上的成员态 chip（r21）：只在「角色状态看不出成员实况」时返回。
 *
 * 角色卡的状态来自 `roleStateOf(tasks)`（按任务聚合）；成员被中断/任务作废/等写域时，
 * 角色卡可能仍显示「待命」。这份 chip 只补成员事实，不替换角色状态。
 */
export function memberCardChipOf(member: MemberView | undefined): Badge | undefined {
  if (member === undefined) return undefined
  if (!MEMBER_CARD_STATUSES.includes(member.status)) return undefined
  const badge = memberStatusBadge(member.status)
  // r21 AC-4：已确认停止的成员把确认时刻一起显示（时间戳由宿主给，客户端零推断）。
  if (member.status === 'stopped' && typeof member.stoppedAt === 'number' && member.stoppedAt > 0) {
    return { ...badge, text: `${badge.text} ${formatStamp(member.stoppedAt)}` }
  }
  return badge
}

/**
 * 状态 → 徽标三元组。
 *
 * 入参故意放宽到 string：宿主侧的 4 态（running|inactive|provisioning|failed）在
 * `host/team/watcher.ts` 就被映射成 7 态了，组件拿到的永远是 7 态；放宽只是为了
 * 遇到未预期值时**显示原文而不是空白**（空白正是「界面点了没反应」的同类体验）。
 */
export function statusBadge(status: MemberStatus | TaskStatus | string): Badge {
  return BADGES[status] ?? { ...UNKNOWN_BADGE, text: status === '' ? '未知' : status }
}

/** 各处展示「最近一次刷新/事件」用的时钟格式（本地时间，秒级 —— 对账要用到秒）。 */
export function formatClock(ts: number | null | undefined): string {
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return '—'
  const date = new Date(ts)
  const pad = (value: number): string => (value < 10 ? `0${value}` : String(value))
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

/** 计划时间戳（AC-30）：要能一眼看出「计划生成于派发之前」，所以带日期。 */
export function formatStamp(ts: number | null | undefined): string {
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return '—'
  const date = new Date(ts)
  const pad = (value: number): string => (value < 10 ? `0${value}` : String(value))
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${formatClock(ts)}`
}

/** 相对时间（成员「最近事件」一列）：`now` 由调用方传入，保证纯函数可测。 */
export function formatRelative(ts: number | null | undefined, now: number): string {
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return '—'
  const base = Number.isFinite(now) ? now : ts
  const delta = Math.max(0, base - ts)
  if (delta < 5000) return '刚刚'
  if (delta < 60_000) return `${Math.floor(delta / 1000)} 秒前`
  if (delta < 3_600_000) return `${Math.floor(delta / 60_000)} 分钟前`
  if (delta < 86_400_000) return `${Math.floor(delta / 3_600_000)} 小时前`
  return `${Math.floor(delta / 86_400_000)} 天前`
}

/** 取末尾 n 行（门禁证据只给尾部，全量在 artifacts 指向的日志里）。 */
export function tailLines(text: string | null | undefined, n: number): string[] {
  if (typeof text !== 'string' || text === '') return []
  const count = Math.floor(n)
  if (!Number.isFinite(count) || count <= 0) return []
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  // 命令输出几乎总以换行结尾，末尾的空行不该占用「尾部 n 行」的名额
  while (lines.length > 0 && (lines[lines.length - 1] ?? '').trim() === '') lines.pop()
  return lines.slice(-count)
}

/* ────────────────────────── 运行时投影（容忍字段缺席） ────────────────────────── */

/** 一条直达消息（AC-16）：from/to/taskId/时间戳都要能核验。 */
export interface MessageView {
  at: number
  from: string
  to: string
  toMemberId?: string
  taskId?: string
  body: string
  messageId?: string
}

/** 一次逐角色模型的路由审计（AC-22）。 */
export interface RouteView {
  taskId: string
  roleId: string
  declared: RoleModelRoute | null
  actual: RoleModelRoute | null
  at: number
  verdict: 'ok' | 'drift' | 'unverified'
}

export interface ConcurrencyView {
  limit: number
  running: number
  source: 'host' | 'default'
  /** 用户设置里填的上限；缺省等于 `limit`（老快照没有这两个字段时按「没被夹」渲染）。 */
  requested: number
  /** true = 填的值被更小的上限夹住，界面必须给出可读说明（R2 / QA-R7-03）。 */
  clamped: boolean
}

export interface ViewExtras {
  plannedAt?: number
  messages: MessageView[]
  routeAudits: RouteView[]
  concurrency: ConcurrencyView
}

/** 宿主未给出并发上限时的展示兜底（与 host/config.ts 的默认值同值；client 不得 import host）。 */
const FALLBACK_CONCURRENCY_LIMIT = 3

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function routeOf(value: unknown): RoleModelRoute | null {
  if (value === null || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const provider = str(raw.provider).trim()
  const model = str(raw.model).trim()
  if (provider === '' && model === '') return null
  const route: RoleModelRoute = { provider, model }
  const effort = raw.reasoningEffort
  if (effort === 'low' || effort === 'medium' || effort === 'high') route.reasoningEffort = effort
  return route
}

function messagesOf(value: unknown): MessageView[] {
  if (!Array.isArray(value)) return []
  return value.map((item) => {
    const raw = (item ?? {}) as Record<string, unknown>
    const message: MessageView = {
      at: num(raw.at) ?? 0,
      from: str(raw.from),
      to: str(raw.to),
      body: str(raw.body),
    }
    const toMemberId = str(raw.toMemberId)
    if (toMemberId !== '') message.toMemberId = toMemberId
    const taskId = str(raw.taskId)
    if (taskId !== '') message.taskId = taskId
    const messageId = str(raw.messageId)
    if (messageId !== '') message.messageId = messageId
    return message
  })
}

function routesOf(value: unknown): RouteView[] {
  if (!Array.isArray(value)) return []
  return value.map((item) => {
    const raw = (item ?? {}) as Record<string, unknown>
    const verdict = raw.verdict === 'ok' || raw.verdict === 'drift' ? raw.verdict : 'unverified'
    return {
      taskId: str(raw.taskId),
      roleId: str(raw.roleId),
      declared: routeOf(raw.declared),
      actual: routeOf(raw.actual),
      at: num(raw.at) ?? 0,
      verdict,
    }
  })
}

function countRunning(tasks: PlanTask[]): number {
  return tasks.filter((task) => task.status === 'running' || task.status === 'gate').length
}

function concurrencyOf(value: unknown, tasks: PlanTask[]): ConcurrencyView {
  const raw = (value ?? {}) as Record<string, unknown>
  const limit = num(raw.limit)
  const running = num(raw.running)
  const effective = limit !== undefined && limit > 0 ? limit : FALLBACK_CONCURRENCY_LIMIT
  const requested = num(raw.requested)
  return {
    limit: effective,
    running: running !== undefined && running >= 0 ? running : countRunning(tasks),
    source: raw.source === 'host' ? 'host' : 'default',
    requested: requested !== undefined && requested > 0 ? requested : effective,
    clamped: requested !== undefined && requested > effective,
  }
}

/**
 * 面板快照之外的扩展字段（plannedAt / messages / routeAudits / concurrency）。
 *
 * 为什么单独投影而不是直接读字段：这几个字段是本期新增的，宿主与 client 的发布节奏
 * 可以不同步。缺字段时给空数组/兜底值，界面降级成「少一栏」而不是整页白屏。
 */
export function viewExtras(snapshot: PanelSnapshot | null | undefined): ViewExtras {
  const raw = (snapshot ?? {}) as Record<string, unknown>
  const tasks = Array.isArray(raw.tasks) ? (raw.tasks as PlanTask[]) : []
  const extras: ViewExtras = {
    messages: messagesOf(raw.messages),
    routeAudits: routesOf(raw.routeAudits),
    concurrency: concurrencyOf(raw.concurrency, tasks),
  }
  const plannedAt = num(raw.plannedAt)
  if (plannedAt !== undefined) extras.plannedAt = plannedAt
  return extras
}

/** 取某任务/角色最近一次路由审计。 */
export function routeAuditFor(
  audits: readonly RouteView[],
  key: { taskId?: string; roleId?: string },
): RouteView | undefined {
  let found: RouteView | undefined
  for (const audit of audits) {
    if (key.taskId !== undefined && audit.taskId !== key.taskId) continue
    if (key.roleId !== undefined && audit.roleId !== key.roleId) continue
    if (found === undefined || audit.at >= found.at) found = audit
  }
  return found
}

/** 把 `provider/model #effort` 这样的文本解析回 structure（宿主老字段 modelRoute 是字符串）。 */
export function parseRouteText(text: string | null | undefined): RoleModelRoute | null {
  const raw = typeof text === 'string' ? text.trim() : ''
  if (raw === '') return null
  const [head, ...rest] = raw.split('#')
  const [provider = '', model = ''] = (head ?? '').split('/')
  const effort = rest.join('#').trim()
  const route: RoleModelRoute = { provider: provider.trim(), model: model.trim() }
  if (effort === 'low' || effort === 'medium' || effort === 'high') route.reasoningEffort = effort
  if (route.provider === '' && route.model === '') return null
  return route
}

/** 路由文案：`provider/model #effort`，逐字不省略（AC-22）。 */
export function routeTextOf(route: RoleModelRoute | null | undefined): string {
  if (route === null || route === undefined) return ''
  const provider = (route.provider ?? '').trim()
  const model = (route.model ?? '').trim()
  if (provider === '' && model === '') return ''
  const effort = route.reasoningEffort !== undefined ? ` #${route.reasoningEffort}` : ''
  return `${provider}/${model}${effort}`
}

function routeVerdictLabel(audit: RouteView | null | undefined): string {
  if (audit === null || audit === undefined) return '未下发'
  if (audit.verdict === 'ok') return '已核对'
  if (audit.verdict === 'drift') {
    const actual = routeTextOf(audit.actual)
    return actual === '' ? '路由漂移' : `路由漂移（实际 ${actual}）`
  }
  return '未下发'
}

/**
 * 逐角色模型文案（AC-22）。
 *
 * 三档口径（诚实优先于好看）：
 *  - 未配置 → `会话默认模型`；
 *  - 已配置且审计 ok → `provider/model · 已核对`；
 *  - 已配置但宿主没下发（verdict=unverified，或压根没审计过）→ 显式 `· 未下发`。
 *    **绝不静默退回队长模型** —— 用户必须知道这一条没生效。
 */
export function formatModelRoute(
  route: RoleModelRoute | null | undefined,
  audit?: RouteView | null,
): string {
  const base = routeTextOf(route)
  if (base === '') return '会话默认模型'
  return `${base} · ${routeVerdictLabel(audit)}`
}

/** 成员行上的路由文案：优先用宿主新给的 route 对象，否则解析老的 modelRoute 字符串。 */
export function memberRouteText(
  member: MemberView,
  audits: readonly RouteView[] = [],
): string {
  const explicit = (member as unknown as { model?: RoleModelRoute }).model
  const declared = routeOf(explicit) ?? parseRouteText(member.modelRoute)
  const audit = routeAuditFor(audits, { taskId: member.taskId, roleId: member.roleId })
  if (declared === null) {
    // 宿主既没给 route 对象、modelRoute 也解析不出结构：原样展示，别吞掉信息
    const raw = typeof member.modelRoute === 'string' ? member.modelRoute.trim() : ''
    if (raw === '') return '会话默认模型'
    return `${raw} · ${routeVerdictLabel(audit)}`
  }
  return formatModelRoute(declared, audit)
}

/* ─────────────────── 停滞条与账本（r4：第二层停滞检测） ─────────────────── */

/**
 * 停滞短标签（TECHNICAL §5.1 冻结的文案，逐字）。
 *
 * 面板正文用的是更好读、且写明「成员还活着」的整句（`STALL_LEAD` + 秒数 + `STALL_TAIL`，
 * 逐字来自 DESIGN §7.5）；这句只作为停滞条的悬停说明，交代判定口径是「无实质工具调用」，
 * 而不是「成员已退出」——`interrupted` 才是那个意思。
 */
export const STALL_SUFFIX = '无实质工具调用，疑似停滞'

/** 停滞整句的前半段（不含秒数，秒数由渲染处用宿主下发的文本插入）。 */
export const STALL_LEAD = '疑似停滞 · 成员还活着，但已'

/** 停滞整句的后半段。 */
export const STALL_TAIL = '没有实质产出'

/** 账本正文超过这个字符数就要折叠（DESIGN §0.7）。 */
export const LEDGER_FOLD_CHARS = 120

/** 账本正文超过这个行数就要折叠（DESIGN §0.7）。 */
export const LEDGER_FOLD_LINES = 3

export interface StallRow {
  /** 是否渲染停滞条：`running` 且宿主判定的 `stalled` 为真。 */
  show: boolean
  /** 只放宿主下发的 `stalledSecondsText`，客户端绝不自己从毫秒算。 */
  secondsText: string
  /** 整句（含 ⏳ 与秒数），供单测与无障碍文案复用，渲染处按段拆。 */
  text: string
}

/**
 * 成员行停滞条（AC-12 / AC-14）。
 *
 * 判定只用宿主下发的 `stalled`，**不看 `stalledForMs > 0`**——阈值只有一个出口（watcher），
 * 客户端再有第二个比较就等于把判定分叉。`interrupted` / `failed` 永不渲染停滞条：
 * 那两种是「已经出事」，与「活着但没产出」是两回事（PRD 反面目标 4）。
 */
export function stalledRowOf(member: MemberView): StallRow {
  // 旧快照没有这三个字段：按「未停滞」处理，不得抛错（AC-12 的向后兼容）
  const stalled = (member as { stalled?: unknown }).stalled === true
  if (member.status !== 'running' || !stalled) return { show: false, secondsText: '', text: '' }
  const raw = typeof member.stalledSecondsText === 'string' ? member.stalledSecondsText.trim() : ''
  // 宿主理论上总会给秒数；万一没给，宁可显示占位符也不在客户端造一份格式化（零格式化铁律）
  const secondsText = raw === '' ? '—' : raw
  return { show: true, secondsText, text: `⏳ ${STALL_LEAD} ${secondsText} ${STALL_TAIL}` }
}

/** 账本 `from` 的显示名：captain→队长、peer→上游直投，其余（成员名）原样。 */
const PEER_LABELS: Readonly<Record<string, string>> = { captain: '队长', peer: '上游直投' }

export function peerLabelOf(from: string | null | undefined): string {
  const raw = typeof from === 'string' ? from.trim() : ''
  return PEER_LABELS[raw] ?? raw
}

/**
 * 账本正文是否需要折叠（AC-14 的可见侧：直投 body 最长 800 字，整段平铺会把账本撑爆）。
 *
 * 阈值是「字符数 > 120 或 行数 > 3」而不是纯行数：peer body 有 `white-space: pre-wrap`
 * 的多行结构，也可能是一行超长路径。
 */
export function ledgerBodyFoldable(body: string | null | undefined): boolean {
  const text = typeof body === 'string' ? body : ''
  return text.length > LEDGER_FOLD_CHARS || text.split('\n').length > LEDGER_FOLD_LINES
}

/**
 * dock 胶囊文案（DESIGN §2 的 5 种 tone）。
 *
 * 优先级有意如此：失败 > 中断 > 在跑 > 全绿 > 计划就绪 —— 用户最需要「坏消息」先冒头。
 */
export function capsuleOf(enabled: boolean, snapshot: PanelSnapshot | null | undefined): Capsule {
  if (!enabled) return { tone: 'idle', text: '已关闭' }
  if (snapshot === null || snapshot === undefined) return { tone: 'idle', text: '待派发' }

  const tasks = snapshot.tasks ?? []
  const members = snapshot.members ?? []
  const extras = viewExtras(snapshot)
  const failed = tasks.filter((task) => task.status === 'failed').length
  const interrupted = members.filter((member) => member.status === 'interrupted').length
  const running = countRunning(tasks)
  // r65：胶囊的 `x/N` 与阶段判定共用客户端唯一聚合口径（取消/跳过不进分母）。
  const progress = runProgressOf(tasks)
  const done = progress.done
  const total = progress.total
  const cancelled = snapshot.runCounts?.cancelled ?? progress.cancelled
  const doneText = `已完成 · ${done}/${total}${cancelled > 0 ? ` · 取消 ${cancelled}` : ''}`
  const doneTitle = cancelled > 0 ? `另有 ${cancelled} 个任务已取消，不计入总数` : undefined
  const limit = extras.concurrency.limit
  // r26：胶囊也读同一个阶段判定 —— 但只有「计划就绪」这条规则并入本函数
  // （其余分支与判定表 5/6/7/9 条同文案，且胶囊额外带并发上限，保持现状不另造一套）。
  const stage = runStageOf({
    // 快照没有计划态字段时，只要已经有任务就说明计划存在（旧宿主快照），按 draft 参与判定；
    // 零任务则保持 undefined → 规则 1「未启用」不会误伤「待派发」的既有文案。
    planStatus: snapshot.planStatus ?? (tasks.length > 0 ? 'draft' : undefined),
    total,
    done,
    running,
    failed,
    cancelled,
    interrupted,
    members: members.length,
    ...(snapshot.terminationReason !== undefined && snapshot.terminationReason.trim() !== ''
      ? { terminationReason: snapshot.terminationReason }
      : {}),
  })

  if (stage.key === 'completed') {
    return { tone: 'done', text: doneText, ...(doneTitle === undefined ? {} : { title: doneTitle }) }
  }
  // r65：全部取消的 run 有自己的一支（「已结清 · 全部取消（N）」），不再是 0/0。
  if (stage.key === 'abandoned') {
    return { tone: 'idle', text: stage.label, ...(stage.detail === undefined ? {} : { title: stage.detail }) }
  }
  if (snapshot.planStatus === 'cancelled') return { tone: 'idle', text: '已取消' }
  if (snapshot.planStatus === 'terminated') return { tone: 'idle', text: '已终止' }
  if (snapshot.planStatus === 'paused') return { tone: 'idle', text: '已暂停' }
  if (failed > 0) return { tone: 'fail', text: `有失败 · ${failed}` }
  if (interrupted > 0) return { tone: 'fail', text: `已中断 · ${interrupted}` }
  if (running > 0) return { tone: 'run', text: `运行中 ${running}/${limit}` }
  if (total > 0 && done === total) {
    return { tone: 'done', text: doneText, ...(doneTitle === undefined ? {} : { title: doneTitle }) }
  }
  // AC-30：计划已生成但**一个成员都还没创建** —— 这是「先计划、后派发」的可视证据。
  // r26：必须同时满足判定表第 10 条（零成员 **且** 一个都没完成），draft + 部分完成
  // 不能再被说成「计划就绪」。
  if (stage.key === 'ready') {
    return { tone: 'plan', text: stage.label, ...(stage.detail === undefined ? {} : { title: stage.detail }) }
  }
  if (members.length === 0) return { tone: 'idle', text: '待派发' }
  if (snapshot.planStatus === 'dispatching') {
    return { tone: 'run', text: `派发中 · ${members.length}/${limit}` }
  }
  return { tone: 'idle', text: `进行中 · ${done}/${total}` }
}

/* ────────────────────────── 动作与回执 ────────────────────────── */

/**
 * 面板可发的动作。
 *
 * 为什么在 PanelAction 之外再补三个形态：`dispatch{runId}` / `setTaskRole` / `receipt`
 * 是本期新增的（AC-30 / AC-14 / AC-19）。写成联合而不是篡改类型契约 ——
 * 契约的唯一来源仍是 `src/shared/types.ts`，这里只是「client 侧可能多问一句」的视图。
 * 收紧的唯一入口是 `Panel.tsx` 里的那一处 `as PanelAction`。
 */
export type ClientAction =
  | PanelAction
  | { type: 'dispatch'; runId?: string }
  | { type: 'setTaskRole'; taskId: string; roleId: string }
  | { type: 'receipt'; taskId: string; note?: string; plainSummary?: string }

/** 一次动作的结果摘要（只给界面用：成功/拒绝/传输失败三种都要有话可说）。 */
export interface ActFeedback {
  ok: boolean
  message?: string
  notices: string[]
}

/**
 * 把 act() 的返回**解一次包**（唯一解包口，组件里不许再解）。
 *
 * 兼容三种历史形态：
 *   { error }                                  —— 传输/校验失败
 *   { data: { snapshot, rejected, notices } }   —— 本期 ActResult 包装
 *   { data: PanelSnapshot }                     —— 脚手架期直接返回快照
 */
export function feedbackOf(result: unknown): ActFeedback {
  if (result === null || result === undefined) return { ok: true, notices: [] }
  const box = result as Record<string, unknown>
  const transportError = str(box.error)
  if (transportError !== '') return { ok: false, message: transportError, notices: [] }

  const payload = (box.data ?? box) as Record<string, unknown>
  if (payload === null || typeof payload !== 'object') return { ok: true, notices: [] }

  const notices = Array.isArray(payload.notices)
    ? payload.notices.filter((item): item is string => typeof item === 'string')
    : []

  const rejected = payload.rejected as Record<string, unknown> | undefined
  if (rejected !== undefined && rejected !== null && typeof rejected === 'object') {
    const message = str(rejected.message).trim()
    const code = str(rejected.code).trim()
    return { ok: false, message: message !== '' ? message : code !== '' ? code : '动作被拒绝', notices }
  }

  return { ok: true, notices }
}

/** 错误的展示文案（空字符串一律换成一句能读懂的话，避免「点了没反应」）。 */
export function hintOf(feedback: ActFeedback): string | undefined {
  if (feedback.ok) return feedback.notices.length > 0 ? feedback.notices.join(' · ') : undefined
  const message = (feedback.message ?? '').trim()
  return message === '' ? '动作未生效（宿主未说明原因）' : message
}

/**
 * 角色/技能保存的结果（r69）：设置页把 `actFeedback` 的结果原样交给角色卡，
 * 让「保存被拒」这件事有处可读，而不是只在设置页顶部闪一下、卡片里仍显示旧值。
 */
export interface RoleSaveOutcome {
  ok: boolean
  /** 人能读懂的一句话；成功时是宿主 notices（如「已保存角色 架构师（architect）」）。 */
  message?: string
}

/** ActFeedback → 角色卡可直接显示的结果（拒绝/传输失败都必须带原因）。 */
export function roleSaveOutcome(feedback: ActFeedback): RoleSaveOutcome {
  return { ok: feedback.ok, message: hintOf(feedback) }
}

/**
 * 「恢复默认角色与内置技能」的结果判定（r69）：对话框只在**宿主确认成功**后关闭，
 * 失败时留在原地并显示原因 —— 这个动作会覆盖用户自建内容（含清除已设置的默认模型），
 * 关掉对话框再悄悄失败 = 用户以为恢复成功了。
 */
export function restoreConfirmAfter(
  outcome: RoleSaveOutcome,
  done: string,
): { close: boolean; message: string } {
  if (outcome.ok) {
    const message = (outcome.message ?? '').trim()
    return { close: true, message: message === '' ? done : message }
  }
  const message = (outcome.message ?? '').trim()
  return { close: false, message: message === '' ? '恢复未生效（宿主未说明原因）' : message }
}

/**
 * 技能库本地列表的**成功门**（r69）。
 *
 * 宿主没点头（NOT_ENABLED / BAD_REQUEST / 传输失败 / Promise reject）时一律**不动**本地列表：
 * 旧实现先 `setLibrary(...)` 乐观改成「成功的样子」再发请求，拒绝时提示说失败、列表却已经变了 ——
 * 用户重开设置又变回去，正是「界面先答应、磁盘没动」的另一处复现点。
 *
 * 单测直接打这里：`apply` 只有 `ok === true` 才会被调用一次。
 */
export async function applySkillMutation(
  send: () => RoleSaveOutcome | Promise<RoleSaveOutcome>,
  apply: () => void,
): Promise<RoleSaveOutcome> {
  let outcome: RoleSaveOutcome
  try {
    outcome = await send()
  } catch (err) {
    outcome = { ok: false, message: err instanceof Error ? err.message : String(err) }
  }
  if (outcome.ok) apply()
  return outcome
}

/**
 * 发一个动作并**保证**拿到一句能给用户看的话。
 *
 * 为什么要包一层：`act` 可能 reject（宿主路由未注册、网络中断、宿主侧抛异常）。
 * 直接 `await act(...)` 而不 try/catch 的后果是按钮永远停在 busy 态且界面毫无反应 ——
 * 这正是本项目历史上「点了没反应」那一族 bug 的成因之一，所以在客户端唯一入口处兜住。
 */
export async function actFeedback<A>(
  act: (action: A) => Promise<unknown>,
  action: A,
): Promise<ActFeedback> {
  try {
    return feedbackOf(await act(action))
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err), notices: [] }
  }
}

/* ─────────────────── r5：队长模型与「最近推进」（AC-2 / AC-17） ─────────────────── */

/** 「最近推进」默认条数（DESIGN §3：运行细节里一行，最多 3 条）。 */
export const TRIGGER_ROW_LIMIT = 3

/** 一行「最近推进」：来源徽标 + 时钟 + 已由 host 侧写好的中文原因。 */
export interface TriggerRowView {
  at: number
  /** `HH:MM:SS`（客户端不自己算阈值，只用既有 formatClock 同源格式）。 */
  clock: string
  text: string
  sourceLabel: '自动' | '用户'
  /** 活动事件 kind（9 个既有值之一），渲染成 `data-auto-team-trigger`。 */
  kind: string
}

/**
 * 快照 → 「最近推进」行（**最新在前**）。
 *
 * 只读 `activity`，不读 `triggers`：`activity` 是面板既有数据源，`triggers` 是排查用的原始账本
 * （含 dropped）。两条都渲染会出现「同一次推进显示两遍」，也会让面板看起来在讲内部实现。
 *
 * 只取**带 `source`** 的事件：缺省 = 历史事件（老数据没有来源，不能倒推成自动，
 * 那会把用户自己点出来的动作说成「系统自动推进」）。
 */
export function recentTriggersOf(
  snapshot: PanelSnapshot | null | undefined,
  limit: number = TRIGGER_ROW_LIMIT,
): TriggerRowView[] {
  const activity = Array.isArray(snapshot?.activity) ? (snapshot as PanelSnapshot).activity : []
  const count = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : TRIGGER_ROW_LIMIT
  if (count === 0) return []

  const rows: TriggerRowView[] = []
  for (let index = activity.length - 1; index >= 0 && rows.length < count; index -= 1) {
    const event = activity[index]
    if (event === undefined || event === null || typeof event !== 'object') continue
    const source = event.source
    // 缺省/未知来源 = 历史事件：不渲染，避免把用户动作标成自动
    if (source !== 'trigger' && source !== 'user') continue
    const text = str(event.text).trim()
    if (text === '') continue
    rows.push({
      at: typeof event.at === 'number' ? event.at : 0,
      clock: formatClock(event.at),
      text,
      sourceLabel: source === 'trigger' ? '自动' : '用户',
      kind: str(event.kind) === '' ? 'status' : str(event.kind),
    })
  }
  return rows
}

/** 队长模型三态标签（AC-2）：`unsupported` 必须看起来就是「没生效」，不能像已配置。 */
export interface CaptainModelLabel {
  label: string
  tone: 'ok' | 'warn' | 'muted'
}

/**
 * 队长模型 → 头部一行标签。
 *
 * 三态语义（与 `CaptainModelView.source` 一一对应，不在这里重新推断）：
 *  - `configured`：宿主已按配置指定了主 session 模型 → 展示具体路由，tone=ok；
 *  - `host-default`：没有队长专用配置，跟随宿主默认 → tone=muted（不是错，但也不是「生效」）；
 *  - `unsupported`：宿主给主 session 指定模型的能力未验证/不可用 → tone=warn，文案必须说「未生效」。
 */
export function captainModelLabelOf(
  view: CaptainModelView | null | undefined,
): CaptainModelLabel {
  if (view === null || view === undefined || typeof view !== 'object') {
    return { label: '队长模型 · 未投影', tone: 'muted' }
  }
  const value = str(view.value).trim()
  if (view.source === 'configured') {
    return { label: `队长模型 ${value !== '' ? value : '已配置'}`, tone: 'ok' }
  }
  if (view.source === 'host-default') {
    return { label: '队长模型 跟随宿主默认', tone: 'muted' }
  }
  // unsupported 之外的未知取值也走这条：宁可显示「未生效」也不要假装生效
  return { label: '队长模型 宿主不支持 · 未生效', tone: 'warn' }
}

/* ─────────────────────────── 任务行进度（AC-14） ─────────────────────────── */

/** 任务行的语义 tone（styles.ts 的 [data-tone] 据此上色；与 BadgeTone 不同族，故单列）。 */
export type ProgressTone = 'ok' | 'warn' | 'bad' | 'muted'

export interface TaskProgress {
  status: TaskStatus
  label: string
  tone: ProgressTone
  percent: number
}

/**
 * `TaskStatus` 13 态 → 进度值与颜色（**全项目唯一一份**，AC-14 判据落在 progressOf 上）。
 *
 * label 一律从 `statusBadge` 取，这里**不再写第二遍中文** —— 同一状态两处文案必然漂移。
 * percent 口径：待派发 0 → 就绪 10 → 阻塞/等待 20 → 待返工 40 → 运行中/已暂停 50 →
 * 门禁中 80 → 已通过 100；失败/已中断/已取消/已跳过归 0（要重跑，进度不保留）。
 * 已暂停取 50：暂停冻结在「中途」，既不能假装完成（100），也不能假装没开始（0）。
 */
const TASK_PROGRESS: Record<TaskStatus, { tone: ProgressTone; percent: number }> = {
  pending: { tone: 'muted', percent: 0 },
  ready: { tone: 'muted', percent: 10 },
  blocked: { tone: 'warn', percent: 20 },
  // r11：等待写域 = 被挡住但没失败，进度与阻塞同档；取消/跳过是用户主动行为，退回 0 且不标红。
  waiting: { tone: 'warn', percent: 20 },
  rework: { tone: 'warn', percent: 40 },
  running: { tone: 'ok', percent: 50 },
  paused: { tone: 'warn', percent: 50 },
  gate: { tone: 'warn', percent: 80 },
  // r42：门禁已过、等人工验收 —— 进度停在 90（差最后一道人工关），色用 warn 提醒有人工活。
  review: { tone: 'warn', percent: 90 },
  done: { tone: 'ok', percent: 100 },
  cancelled: { tone: 'muted', percent: 0 },
  skipped: { tone: 'muted', percent: 0 },
  failed: { tone: 'bad', percent: 0 },
  interrupted: { tone: 'bad', percent: 0 },
}

/**
 * 单条任务的展示态：状态 / 中文标签 / 颜色 / 进度百分比（缺状态一律按 pending 兜底）。
 *
 * **不负责 run 级计数** —— 「这个 run 完成了几条」走 {@link runProgressOf}（同文件、同一口径），
 * 两个名字刻意分开：本函数只回答「这一行长什么样」，聚合口径只有一处实现。
 */
export function progressOf(task: { status?: unknown }): TaskProgress {
  const raw = (task as { status?: unknown } | null | undefined)?.status
  const status = typeof raw === 'string' && raw in TASK_PROGRESS ? (raw as TaskStatus) : 'pending'
  const row = TASK_PROGRESS[status]
  return { status, label: statusBadge(status).text, tone: row.tone, percent: row.percent }
}

/**
 * r65：run 级进度（客户端**唯一一份**聚合口径）。
 *
 * 与宿主 `src/host/plan/plan.ts#progressOf` 逐字对齐：`total` 排除 `cancelled`/`skipped`
 * （取消/跳过 = 承认这件事不需要做，留在分母里会让「只剩取消的活」的 run 永远到不了 100%），
 * `done` 仍只数 `done`，`cancelled` 单独返回供界面解释「为什么 46 条只算 39 条」，
 * `ratio = total === 0 ? 1 : done / total`（没有要做的事就是已达成，也避免除零）。
 *
 * 宿主算出的 `snapshot.runCounts` / `RunSummary` 是权威值；本函数只在旧数据没有这层投影时
 * **精确派生**（数真实任务状态，不拿 0 猜）。两份口径一旦分叉，页头进度条就会永远停在 39/46。
 */
export interface RunProgress {
  done: number
  total: number
  ratio: number
  cancelled: number
}

export function runProgressOf(tasks: readonly { status?: unknown }[] | undefined): RunProgress {
  const list: readonly { status?: unknown }[] = Array.isArray(tasks) ? tasks : []
  let done = 0
  let cancelled = 0
  let total = 0
  for (const task of list) {
    const status = (task as { status?: unknown } | null | undefined)?.status
    if (status === 'cancelled') cancelled += 1
    // 取消与跳过不计入要完成的总数（宿主同口径）。
    if (status === 'cancelled' || status === 'skipped') continue
    total += 1
    if (status === 'done') done += 1
  }
  return { done, total, ratio: total === 0 ? 1 : done / total, cancelled }
}

/**
 * 口径一致性断言（纯函数、不吞错）：逐字段比对客户端与宿主算出的
 * `{done,total,ratio,cancelled}`，返回不一致的字段说明；空数组 = 完全一致。
 *
 * 存在的理由：client 与 host 之间零 import，源码里无法互调；这是在不越界的前提下把
 * 「两份口径不许再分叉」写成**可执行断言**的唯一形状。测试侧用法：
 * `assert.deepEqual(progressParityGaps(runProgressOf(tasks), progressOf(tasks)), [])`。
 */
export function progressParityGaps(
  client: RunProgress,
  host: { done: number; total: number; ratio: number; cancelled: number },
): string[] {
  const gaps: string[] = []
  const keys = ['done', 'total', 'ratio', 'cancelled'] as const
  for (const key of keys) {
    if (client[key] !== host[key]) gaps.push(`${key}：客户端 ${client[key]} ≠ 宿主 ${host[key]}`)
  }
  return gaps
}

/* ─────────────────────── 计划状态中文（AC-14 页头 chip） ─────────────────────── */

/** 计划状态的语义 tone。 */
export type PlanStatusTone = 'ok' | 'warn' | 'bad' | 'muted'

export interface PlanStatusView {
  label: string
  tone: PlanStatusTone
}

/**
 * `PlanStatus` 5 态 → 中文 + 颜色（AC-14 页头「完成 x/N + 计划状态」）。
 *
 * 放在 viewmodel 而不是 ui/组件里的理由：13 态中文标签的守卫判据是「只许出现在
 * viewmodel.ts」，而「已暂停」既是任务态也是计划态 —— 分两处写必然被守卫判红，也必然漂移。
 */
const PLAN_STATUS: Record<PlanStatus, PlanStatusView> = {
  draft: { label: '已计划', tone: 'ok' },
  dispatching: { label: '派发中', tone: 'ok' },
  paused: { label: '已暂停', tone: 'warn' },
  terminated: { label: '已终止', tone: 'muted' },
  cancelled: { label: '已取消', tone: 'muted' },
}

/** 计划状态中文：未启用（无计划）走「未启用」，未知取值同样保守回落。 */
export function planStatusView(planStatus?: PlanStatus): PlanStatusView {
  if (!planStatus) return { label: '未启用', tone: 'muted' }
  return PLAN_STATUS[planStatus] ?? { label: '未启用', tone: 'muted' }
}

/** `PlanStatusTone` → `BadgeTone`：计划态没有 run/success/danger，按语义就近对齐。 */
const PLAN_TONE_BADGE_TONE: Record<PlanStatusTone, BadgeTone> = {
  ok: 'business',
  warn: 'warn',
  bad: 'danger',
  muted: 'neutral',
}

/* ───────────── r26：运行阶段（唯一判定，判定表 1..12） ───────────── */

/**
 * 阶段判定表的 12 个结果，数组顺序即优先级（先命中先返回，见 `runStageOf`）。
 *
 * 为什么要单独一个「阶段」而不是继续用 `PlanStatus`：`draft` 既可能是「刚拆好任务、
 * 一个成员都没有」，也可能是「派发过但成员全挂了」；直接把 `draft` 当「计划就绪」渲染
 * 正是历史 bug 的来源。阶段把计划态 + 计数 + 收口信息压成一个用户可读的结论，
 * 是 run 卡 / 历史行 / 页头 chip / run 头 / dock 胶囊的**唯一**文案来源。
 */
export type RunStageKey =
  | 'disabled'
  | 'cancelled'
  /** 正常收口：计划终止且全部任务已完成、没有终止原因（不是人为中止）。 */
  | 'completed'
  /** r65：计划已结清但**全部任务都被取消**（没有要完成的事，不能显示成「已完成 0/0」）。 */
  | 'abandoned'
  | 'terminated'
  | 'paused'
  | 'failed'
  | 'interrupted'
  | 'running'
  | 'review'
  | 'closing'
  | 'dispatching'
  | 'ready'
  | 'pending'

/**
 * 阶段判定的输入。计数全部可选：旧数据 / 详情投影没有这些数字时**保持 undefined**，
 * 绝不拿 0 或别的字段反推（反推会把「不知道」说成「没有」）。
 */
export interface RunStageInput {
  planStatus?: PlanStatus
  /** 要完成的任务数（取消/跳过**已排除**，宿主口径；旧数据可能仍是全量）。 */
  total?: number
  done?: number
  running?: number
  /**
   * r42：门禁已通过、**等人工验收**的任务数。
   *
   * 宿主 `RunStageCounts` 还没有这个字段（当前 run 从 `snapshot.tasks` 精确数，
   * 历史 run 从 `RunDetailView.tasks` 数）——所以这里缺省即「不可得」，绝不补 0。
   */
  reviewing?: number
  failed?: number
  interrupted?: number
  members?: number
  /**
   * r65：已取消任务数（宿主 `RunStageCounts.cancelled` / `RunSummary.cancelled`）。
   *
   * 缺省 = 旧数据没有这层投影 → **不当 0 用**：标签不追加「取消 N」、detail 也不写
   * 「另有 N 个已取消」，绝不把「不知道」说成「没有取消」。
   */
  cancelled?: number
  terminationReason?: string
  finishedAt?: number
}

export interface RunStageView {
  key: RunStageKey
  label: string
  tone: PlanStatusTone
  /** 人话解释「为什么是这个阶段」：渲染成 title/tooltip，不占版面。 */
  detail?: string
}

/** 阶段图标：只补「形状」一个视觉维度，文案仍只来自 `runStageOf`。 */
const RUN_STAGE_ICON: Record<RunStageKey, string> = {
  disabled: '·',
  cancelled: '⊘',
  completed: '✓',
  abandoned: '⊘',
  terminated: '■',
  paused: '⏸',
  failed: '✕',
  interrupted: '⚑',
  running: '▶',
  review: '✎',
  closing: '◔',
  dispatching: '◐',
  ready: '·',
  pending: '○',
}

/** 计数规整：只接受有限非负数；缺失 / NaN / 负数一律 `undefined`（不补 0）。 */
function stageCountOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : undefined
}

/**
 * r65：被取消任务的补充说明（`cancelled` 缺省 = 旧数据不可得 → 不写这句话）。
 *
 * 拼进阶段 detail / title，回答「为什么分母比任务条数少」—— 这是用户最容易误读的一处。
 * 导出给历史行 / 左栏卡片 / 页头胶囊的 `title` 复用（同一句话只有这一处出处）。
 */
export function cancelledNoteOf(cancelled: number | undefined): string {
  return cancelled !== undefined && cancelled > 0
    ? `另有 ${cancelled} 个任务已取消，不计入总数`
    : ''
}

/** r65：`done/total` 的新分母（排除已取消任务；缺省 = 旧数据，退回原始任务数）。 */
export function completedTotalOf(tasks: number, cancelled: number | undefined): number {
  const excluded = cancelled !== undefined && cancelled > 0 ? cancelled : 0
  return Math.max(0, tasks - excluded)
}

/** 把补充说明接到一句人话后面：空说明就原样返回，不留下多余标点。 */
function withCancelledNote(detail: string, cancelled: number | undefined): string {
  const note = cancelledNoteOf(cancelled)
  return note === '' ? detail : `${detail}；${note}`
}

/**
 * 计划 goal 里的阶段判定表（r26）：**唯一**的阶段判定实现。
 *
 * 优先级从高到低，先命中先返回：
 *  1 无计划 → 未启用；2 已取消；3 已结清且全部取消 → 全部取消（r65）；
 *  3 已完成（terminated + 全部 done + 无失败 + 无原因）；
 *  3b 已终止（detail 取终止原因）；4 已暂停；
 *  5 有失败；6 已中断；7 执行中；8 有待验收（r42）；9 任务全部结束但计划未收口 → 待收口；
 *  10 派发中；11 计划就绪（total>0 && 零成员 && done===0）；12 待派发。
 *
 * r65：`total` 是**排除取消/跳过**之后要完成的任务数（宿主 `progressOf` 口径），
 * 所以 39 done / 46 条任务的 run（7 条取消）现在正确判成「已完成 · 39/39 · 取消 7」，
 * 而不是永远卡在「已终止」。`cancelled` 缺省 = 旧数据不可得，标签与 detail 都不提取消。
 *
 * 「计划就绪」只允许在规则 11 命中时出现 —— 这是 `draft` 不再直接当徽标的机械保证。
 *
 * r42 为什么「待验收」排在「执行中」之后：「还有人正在跑」比「有人等你点头」
 * 更能决定这一秒要不要干预；等最后一批任务跑完，阶段自然切到「待验收」。
 * 位置也不能晚于「待收口」——被挡住的任务不算收口，否则待验收会被误报成流水线要关了。
 */
export function runStageOf(input: RunStageInput): RunStageView {
  const planStatus = input.planStatus
  const total = stageCountOf(input.total)
  const done = stageCountOf(input.done)
  const running = stageCountOf(input.running)
  const reviewing = stageCountOf(input.reviewing)
  const failed = stageCountOf(input.failed)
  const interrupted = stageCountOf(input.interrupted)
  const members = stageCountOf(input.members)
  const cancelled = stageCountOf(input.cancelled)
  const reason =
    typeof input.terminationReason === 'string' ? input.terminationReason.trim() : ''
  const finishedAt = stageCountOf(input.finishedAt)
  // 「已收口」= 有终止原因且真的有结束时刻；只有半截信息时按未收口处理（更保守）。
  const closed = reason !== '' && finishedAt !== undefined && finishedAt > 0

  if (planStatus === undefined) {
    return {
      key: 'disabled',
      label: '未启用',
      tone: 'muted',
      detail: '还没有计划：给出目标后，宿主会先拆解任务，再派发给成员',
    }
  }
  if (planStatus === 'cancelled') {
    return {
      key: 'cancelled',
      label: '已取消',
      tone: 'muted',
      detail: reason !== '' ? reason : '计划已取消，不再派发新任务',
    }
  }
  // r65：计划已结清但**全部任务都被取消** —— 没有需要完成的事，不能显示成「已完成 0/0」。
  // 有终止原因时仍走下面的「已终止」（原因比「全没了」更该先被用户看到）。
  if (
    planStatus === 'terminated' &&
    reason === '' &&
    total === 0 &&
    cancelled !== undefined &&
    cancelled > 0
  ) {
    return {
      key: 'abandoned',
      label: `已结清 · 全部取消（${cancelled}）`,
      tone: 'muted',
      detail: `${cancelled} 个任务全部被取消，没有需要完成的任务（取消的任务不计入完成总数）`,
    }
  }
  // 宿主在「全部任务结束」时会把计划落成 terminated（见 dispatch.allSettled），
  // 于是**成功的 run 与人为终止的 run 是同一个 planStatus**。没有终止原因 + 全部 done
  // 才叫「已完成」；带原因（stale / 用户取消 / 需求修订）仍是「已终止」。
  // r65：`total` 已排除取消/跳过，所以「有任务被取消、剩下的全做完」也能正常判成已完成；
  // `failed` 缺省（旧数据没投影）不构成失败证据 —— 不拿 0 反推，但也绝不谎报失败。
  const noFailure = failed === undefined || failed === 0
  if (
    planStatus === 'terminated' &&
    reason === '' &&
    noFailure &&
    total !== undefined &&
    total > 0 &&
    done === total
  ) {
    const cancelledSuffix =
      cancelled !== undefined && cancelled > 0 ? ` · 取消 ${cancelled}` : ''
    return {
      key: 'completed',
      label: `已完成 · ${done}/${total}${cancelledSuffix}`,
      tone: 'ok',
      detail:
        cancelled !== undefined && cancelled > 0
          ? `全部 ${total} 个需要完成的任务已完成；取消的任务不计入完成总数（${cancelled} 个已取消）`
          : '全部任务已完成，计划已收口',
    }
  }
  if (planStatus === 'terminated') {
    return {
      key: 'terminated',
      label: '已终止',
      tone: 'muted',
      // r65：终止原因原样在前，取消数作为补充说明 —— 两者都要能看见（原因解释「为什么停」，
      // 取消数解释「剩下的任务去哪了」）。
      detail: withCancelledNote(
        reason !== '' ? reason : '计划已终止，不再派发新任务',
        cancelled,
      ),
    }
  }
  if (planStatus === 'paused') {
    return {
      key: 'paused',
      label: '已暂停',
      tone: 'warn',
      detail: '计划已暂停，继续后才会派发新任务',
    }
  }
  if (failed !== undefined && failed > 0) {
    return {
      key: 'failed',
      label: `有失败 · ${failed}`,
      tone: 'bad',
      detail: withCancelledNote(`${failed} 个任务失败，需要返工或重跑`, cancelled),
    }
  }
  if (interrupted !== undefined && interrupted > 0) {
    return {
      key: 'interrupted',
      label: `已中断 · ${interrupted}`,
      tone: 'bad',
      detail: withCancelledNote(`${interrupted} 个成员已中断，可续聊恢复`, cancelled),
    }
  }
  if (running !== undefined && running > 0) {
    return {
      key: 'running',
      label: total === undefined ? '执行中' : `执行中 · ${done ?? 0}/${total}`,
      tone: 'ok',
      detail: withCancelledNote(
        total === undefined
          ? `${running} 个任务正在执行`
          : `${total} 个任务已完成 ${done ?? 0} 个，${running} 个正在执行`,
        cancelled,
      ),
    }
  }
  // r42 规则 8：门禁已过、等人点头。排在「执行中」之后（还有人在跑时先看进展），
  // 排在「待收口」之前（被人工关挡住的任务没有收口，不能报成流水线要关了）。
  if (reviewing !== undefined && reviewing > 0) {
    return {
      key: 'review',
      label: `待验收 · ${reviewing}`,
      tone: 'warn',
      detail: `${reviewing} 个任务门禁已通过，等待人工验收后才算完成`,
    }
  }
  // 规则 9：任务全部结束，但计划没有收口（没有终止原因 / 没有结束时刻）。
  if (total !== undefined && total > 0 && done === total && !closed) {
    return {
      key: 'closing',
      label: '待收口',
      tone: 'warn',
      detail: withCancelledNote('任务已全部结束，计划尚未收口', cancelled),
    }
  }
  if (planStatus === 'dispatching' || (members !== undefined && members > 0)) {
    return {
      key: 'dispatching',
      label: total === undefined ? '派发中' : `派发中 · ${done ?? 0}/${total}`,
      tone: 'ok',
      detail: withCancelledNote(
        total === undefined
          ? '计划正在把就绪任务派给成员'
          : `计划正在派发：${done ?? 0}/${total} 个任务已结束`,
        cancelled,
      ),
    }
  }
  // 规则 11：唯一合法的「计划就绪」。
  if (total !== undefined && total > 0 && members === 0 && done === 0) {
    return {
      key: 'ready',
      label: `计划就绪 · ${total} 任务`,
      tone: 'ok',
      detail: withCancelledNote(`${total} 个任务已就绪，还没有派发给成员`, cancelled),
    }
  }
  return {
    key: 'pending',
    label: '待派发',
    tone: 'muted',
    detail: withCancelledNote(
      total !== undefined && total > 0
        ? `计划尚未进入派发：${done ?? 0}/${total} 个任务已结束`
        : '计划还没有可派发的任务',
      cancelled,
    ),
  }
}

/** 阶段 → 徽标三元组（图标本表、文案本函数上游、tone 走计划态映射）。 */
export function runStageBadge(stage: RunStageView): Badge {
  return {
    icon: RUN_STAGE_ICON[stage.key] ?? '?',
    text: stage.label,
    tone: PLAN_TONE_BADGE_TONE[stage.tone],
  }
}

/**
 * run 详情（`RunDetailView`，不带计数）→ 阶段。
 *
 * 计数**从真实任务列表派生**（精确值，不是猜）；`members` 这类详情里没有的信息
 * 保持 undefined，让规则 9/10 不被误命中。
 */
export function stageOfDetail(
  detail: RunDetailView,
  counts: Partial<RunStageInput> = {},
): RunStageView {
  const tasks = detail.tasks ?? []
  // r65：分母与取消数走客户端唯一的聚合口径（与宿主 `progressOf` 逐字对齐），
  // 不再用 `tasks.length` —— 那会把已取消任务算成「还没完成的活」。
  const progress = runProgressOf(tasks)
  const running = tasks.filter((task) => task.status === 'running' || task.status === 'gate').length
  const reviewing = tasks.filter((task) => task.status === 'review').length
  const failed = tasks.filter((task) => task.status === 'failed').length
  return runStageOf({
    ...counts,
    planStatus: detail.planStatus,
    total: counts.total ?? progress.total,
    done: counts.done ?? progress.done,
    running: counts.running ?? running,
    // r42：宿主 `RunStageCounts` 还没投影这项，按任务态精确数（不是猜）。
    reviewing: counts.reviewing ?? reviewing,
    failed: counts.failed ?? failed,
    // r65：宿主投影（当前 run 的 `runCounts`）优先；旧数据没有时按任务态精确数。
    cancelled: counts.cancelled ?? progress.cancelled,
    ...(detail.terminationReason !== undefined
      ? { terminationReason: detail.terminationReason }
      : {}),
    ...(detail.finishedAt !== undefined ? { finishedAt: detail.finishedAt } : {}),
  })
}

/**
 * 当前 run 的阶段判定输入：宿主投影 `runCounts` 优先；旧快照没有投影时按
 * `tasks` / `members` **精确派生**（不是拿 0 冒充缺失：running/failed 由任务态直接数，
 * interrupted 由成员态直接数，members 就是快照里本 run 的成员数）。
 *
 * `planStatus` 保持原样（缺失即 undefined）—— 阶段函数据此走规则 1「未启用」。
 */
export function currentRunStageInputOf(snapshot: PanelSnapshot | null | undefined): RunStageInput {
  const tasks = snapshot?.tasks ?? []
  const members = snapshot?.members ?? []
  const counts = snapshot?.runCounts ?? {}
  // r65：分母走客户端唯一聚合口径（`runProgressOf`，与宿主 `progressOf` 逐字对齐）。
  // `runCounts` 里**没有** total/done 投影，别去猜宿主给过：分母只能由任务列表精确算出。
  const progress = runProgressOf(tasks)
  return {
    planStatus: snapshot?.planStatus,
    total: progress.total,
    done: progress.done,
    running:
      counts.running ?? tasks.filter((task) => task.status === 'running' || task.status === 'gate').length,
    // r42：宿主计数投影里还没有 reviewing，从真实任务态数（旧快照没有 review 任务 → 0）。
    reviewing: tasks.filter((task) => task.status === 'review').length,
    failed: counts.failed ?? tasks.filter((task) => task.status === 'failed').length,
    cancelled: counts.cancelled ?? progress.cancelled,
    interrupted: counts.interrupted ?? members.filter((member) => member.status === 'interrupted').length,
    members: counts.members ?? members.length,
  }
}

/* ───────────── r24：残留计划（未收口的 run 可见、可终止） ───────────── */

/**
 * 「还没有收口」的计划态 —— 与宿主 `reconcileStalePlans` 用**同一个集合**。
 *
 * 只有这三种态可能出现在「计划还在，进程已经没了」的场景里；终态
 * （`terminated` / `cancelled`）本身已经收口，不会再被认为是残留。
 */
const UNCLOSED_PLAN_STATUSES: readonly PlanStatus[] = ['draft', 'dispatching', 'paused']

/**
 * 残留计划徽标文案（唯一来源；历史行与 run 卡都读它）。
 *
 * 用户 2026-11-13 口径：**确认没有存活成员才提示**。计划态与结束时刻只能说明
 * 「没收口」，正在跑的 run 同样满足；必须再拿到宿主「存活成员数 = 0」才算残留，
 * 读不到存活成员数（`undefined`）一律不提示 —— 无法确认 ≠ 确认没有。
 */
export const RESIDUAL_RUN_BADGE_TEXT = '未收口·可能残留'

/** 徽标悬停解释：说清「凭什么这么判」以及「能做什么」，不做「系统认为」式推断。 */
export const RESIDUAL_RUN_TITLE =
  '计划态为草稿/派发中/已暂停、没有结束时刻，且确认没有存活成员：这次运行没有收口，可能残留。可点「终止计划」收口'

/** 终止残留计划的按钮文案（破坏性动作：用结果命名，不用「确定」）。 */
export const CLOSE_RUN_LABEL = '终止计划'

/** 终止成功后的就地提示（宿主返回的新快照会把这一行刷成终态，提示只在刷不到时可见）。 */
export const CLOSE_RUN_DONE_TEXT = '已终止该残留计划'

/** 终止失败、且宿主没给原因的兜底文案（`hintOf` 已优先透传 `rejected.message`）。 */
export const CLOSE_RUN_FAILED_TEXT = '终止失败：宿主未说明原因，请稍后重试'

/** 残留计划徽标（warn tone：不是失败，但需要用户处理）。 */
export const RESIDUAL_RUN_BADGE: Badge = { icon: '⚠', text: RESIDUAL_RUN_BADGE_TEXT, tone: 'warn' }

/** 判定所需的宿主事实（`RunSummary` 的超集兼容：只要这三项）。 */
export interface ResidualRunFacts {
  status: PlanStatus
  finishedAt?: number
  /**
   * 该 run 的存活成员数（宿主 `RunSummary.liveMembers` 原样透传）。
   * `undefined` = 宿主读不到 / 旧快照：**无法确认没有存活成员**，按「不提示」处理。
   */
  liveMembers?: number
}

/**
 * 是否残留计划：**只读宿主事实**，不看任务数、不看 `active`。
 *
 * `active` 在宿主侧等于 `ongoing > 0`（有未终态任务），无法区分「正在跑」与「进程没了」；
 * 因此残留判定严格按 r24 口径再加一条用户 2026-11-13 的收紧项：
 *  - 计划态 ∈ {draft,dispatching,paused}；
 *  - 没有 `finishedAt`；
 *  - **确认没有存活成员**（`liveMembers === 0`）。
 *
 * 后两条缺一不可：正在跑的 run 也满足前两条（没有结束时刻），但它的 `liveMembers > 0`，
 * 不能再被当成残留挂「终止计划」；宿主读不到存活成员数（`undefined`）时同样不提示 ——
 * 「无法确认没有存活成员」不等于「确认没有」，宁可少提示也不制造噪音。
 */
export function isResidualRun(run: ResidualRunFacts): boolean {
  if (!UNCLOSED_PLAN_STATUSES.includes(run.status)) return false
  if (run.finishedAt !== undefined && run.finishedAt > 0) return false
  return run.liveMembers === 0
}

/* ───────────── r25：终态 run 绝不显示为「进行中」 ───────────── */

/**
 * 已收口（终态）的计划态 —— 与宿主 `PLAN_TERMINAL_STATUSES` 用**同一个集合**。
 *
 * 这两个态的 run 里可能还留着旧数据（任务没被终结、宿主下发的 `ongoing > 0`），
 * 客户端必须自己把它们从「进行中」里排除：这是与宿主修正并行的双保险。
 */
const TERMINAL_PLAN_STATUSES: readonly PlanStatus[] = ['terminated', 'cancelled']

/** 判定「run 已收口」所需的宿主事实（`RunSummary` 的超集兼容：只要这三项）。 */
export interface ClosedRunFacts {
  status: PlanStatus
  finishedAt?: number
  terminationReason?: string
}

/**
 * run 是否已经收口（终态）。
 *
 * 两条判据（与任务卡口径一致）：
 *  - 计划态就是 `terminated` / `cancelled`：宿主已明确收口，**即使还带着旧任务的 ongoing>0**；
 *  - 带了终止原因且落了结束时刻：宿主 r21 起终止时才写 `terminationReason`，
 *    两者同时存在说明这次运行已经结束（防旧宿主把计划态写成非终态）。
 *
 * 只读宿主事实，不按 `active` / 任务数反推。
 */
export function isClosedRun(run: ClosedRunFacts): boolean {
  if (TERMINAL_PLAN_STATUSES.includes(run.status)) return true
  const reason = typeof run.terminationReason === 'string' ? run.terminationReason.trim() : ''
  return reason !== '' && typeof run.finishedAt === 'number' && run.finishedAt > 0
}

/**
 * 「终止计划」的二次确认内容（`PendingConfirmationView` 的唯一构造点）。
 *
 * 走既有 `confirmDialogOf` 渲染，因此标题/按钮文案来自 `CONFIRM_VERBS.closeRun`，
 * 这里只提供**影响范围**：1 次运行、停止派发新任务；有存活成员时宿主会拒绝。
 */
export function closeRunPendingOf(runId: string, now: number = Date.now()): PendingConfirmationView {
  return {
    id: `close-run-${runId}`,
    action: 'closeRun',
    runId,
    createdAt: now,
    summary:
      '影响 1 次运行：标记为已终止，不再派发新任务、不再等待门禁；若仍有存活成员，宿主会拒绝本次终止并说明原因',
    irreversible: true,
    waitedText: '刚刚',
  }
}

/* ──────── r11：单任务干预 / 写域占用 / 执行痕迹（F4~F7，DESIGN §3.3~§3.6） ──────── */

/**
 * 动作按钮文案。**只允许出现在这里**：组件里再写一份「取消/跳过/验收」，
 * aria-label 与按钮文字就会在第一次改文案时漂移。
 *
 * r37/t2：`pause` 的文案在这里只登记**不含状态的默认值**；暂停/继续是同一动作名的两种
 * 语义（`paused` 行语义是「继续」），状态相关的文案由 `taskPauseLabelOf` 统一切。
 */
const TASK_ACTION_LABEL: Record<TaskActionName, string> = {
  cancel: '取消',
  skip: '跳过',
  'edit-acceptance': '验收',
  pause: '暂停',
}

/** 按钮顺序：取消 → 跳过 → 改验收 → 暂停（破坏性弱的靠右，暂停是单卡冻结，最靠右）。 */
const TASK_ACTION_ORDER: readonly TaskActionName[] = ['cancel', 'skip', 'edit-acceptance', 'pause']

/**
 * 单卡暂停的作用域说明（标题）：一行写清「只冻这一张卡」，
 * 与页头的团队级「暂停团队」在文案上永不混用（用户看得出一级是团队、一级是单卡）。
 */
export const TASK_PAUSE_TITLE = '只冻结这一张任务卡：不派发、不接受回执，不影响其他任务'

/** 单卡暂停/继续的可见文案：`paused` 行是「继续」（矩阵里 pause 对 paused 行放行）。 */
export function taskPauseLabelOf(status: TaskStatus | string): string {
  return status === 'paused' ? '继续此任务' : '暂停此任务'
}

/**
 * 单卡暂停/继续的可访问名（带任务 id，读屏不会只听到「暂停此任务」）。
 *
 * r9vi3s/t1：读屏名必须以**可见文案**为前缀（`继续此任务` / `暂停此任务`），
 * 再补任务 id。旧名的「继续任务 / 暂停任务」与可见文案不一致，同一个按钮会被
 * 读屏叫成另一个名字，也与页头的团队级「暂停团队/继续团队」混淆。
 */
export function taskPauseAriaLabelOf(taskId: string, status: TaskStatus | string): string {
  return `${taskPauseLabelOf(status)} ${taskId}`
}

/**
 * 单卡暂停按钮要发的动作：`paused` → `resumeTask`，其余 → `pauseTask`。
 *
 * 两个动作名与 `PanelAction` 字面量严格一致，不合并成一个 toggle ——
 * 恢复要读回原状态，语义不对称（宿主侧 t1 已完成这两个分支）。
 */
export function taskPauseCommandOf(
  taskId: string,
  status: TaskStatus | string,
): Extract<PanelAction, { taskId: string }> {
  return status === 'paused' ? { type: 'resumeTask', taskId } : { type: 'pauseTask', taskId }
}

/**
 * 任务级可逆动作 → 实际发出的 `PanelAction`（取消 / 跳过 / 改验收）。
 *
 * 为什么要这个函数：`TaskActionName` 是界面词表（`edit-acceptance`），`PanelAction.type` 是
 * 契约词表（`updateAcceptance`）。两套词表在组件里各自拼字面量，第一次改名就会一侧漏改，
 * 症状是「按钮能点、宿主说 BAD_REQUEST」。映射只留这里一处。
 *
 * `acceptance` 只在 `edit-acceptance` 时使用；空串由调用方禁用按钮（宿主也会拒）。
 */
export function taskActionCommandOf(
  action: Exclude<TaskActionName, 'pause'>,
  taskId: string,
  acceptance = '',
): Extract<PanelAction, { taskId: string }> {
  if (action === 'cancel') return { type: 'cancelTask', taskId }
  if (action === 'skip') return { type: 'skipTask', taskId }
  return { type: 'updateAcceptance', taskId, acceptance }
}

/** 一行动作按钮的视图（disabled 与原因都从 shared 的允许表派生，客户端不再自己判状态）。 */
export interface TaskActionView {
  action: TaskActionName
  label: string
  /** 带任务 id 的全意可访问名（DESIGN §6：不能只读「取消」）。 */
  ariaLabel: string
  disabled: boolean
  /** disabled / 需要解释作用域时给：渲染成 title（悬停能看到完整原因）。 */
  reason?: string
  /** 非 disabled 时的作用域说明（目前只有 pause 用；不与 reason 争同一个位置）。 */
  title?: string
}

function actionAriaLabelOf(action: TaskActionName, taskId: string, status: TaskStatus | string): string {
  if (action === 'cancel') return `取消任务 ${taskId}`
  if (action === 'skip') return `跳过任务 ${taskId}`
  if (action === 'pause') return taskPauseAriaLabelOf(taskId, status)
  return `修改 ${taskId} 的验收命令`
}

/** 动作视图只需要任务的 id + 状态（`TaskDetailView` 与 `PlanTask` 都满足）。 */
export interface TaskActionSource {
  id: string
  status?: TaskStatus | string
}

/** 单卡暂停动作视图（任务行只渲染这一颗，矩阵之外的判断一概不做）。 */
export function taskPauseActionOf(task: TaskActionSource): TaskActionView {
  const { status } = progressOf(task)
  const allowed = taskActionAllowed('pause', status)
  const view: TaskActionView = {
    action: 'pause',
    label: taskPauseLabelOf(status),
    ariaLabel: taskPauseAriaLabelOf(task.id, status),
    disabled: !allowed,
  }
  if (allowed) view.title = TASK_PAUSE_TITLE
  else {
    const reason = taskActionDisabledReason('pause', status)
    view.reason = reason === '' ? '当前状态不允许该动作' : reason
  }
  return view
}

/** 13 态 × 4 动作的 disabled 视图：**唯一来源是 `TASK_ACTION_ALLOW`**（AC-27）。 */
export function taskActionsOf(task: TaskActionSource): TaskActionView[] {
  const { status } = progressOf(task)
  return TASK_ACTION_ORDER.map((action) => {
    if (action === 'pause') return taskPauseActionOf(task)
    const allowed = taskActionAllowed(action, status)
    const view: TaskActionView = {
      action,
      label: TASK_ACTION_LABEL[action],
      ariaLabel: actionAriaLabelOf(action, task.id, status),
      disabled: !allowed,
    }
    if (!allowed) {
      const reason = taskActionDisabledReason(action, status)
      view.reason = reason === '' ? '当前状态不允许该动作' : reason
    }
    return view
  })
}

/**
 * 等待条文案（AC-20）：**原样返回快照里的 `waitReason`**，不 trim、不拼接、不截断。
 *
 * 宿主已经写明「等待 t2 释放 src/host/bridge.ts」；客户端只要在它前面凑一个字，
 * 逐字断言就会在无害重构后失效（DESIGN §0.1「零拼装」）。
 */
export function waitReasonOf(task: PlanTask): string {
  const raw = (task as PlanTask & { waitReason?: unknown }).waitReason
  return typeof raw === 'string' ? raw : ''
}

/** 写域占用里的一条等待者（label = `{taskId} · {member}（{reason}）`，reason 原文）。 */
export interface ScopeLockWaiterView {
  taskId: string
  member: string
  label: string
  reason: string
}

/** 写域占用的一行（同一路径的多个等待者合并进 waiters，不重复渲染路径行）。 */
export interface ScopeLockRowView {
  path: string
  holderTaskId: string
  /** `{holderTaskId} · {holderMember ?? '未派成员'}` —— 客户端只做 id 与成员名的拼接。 */
  holderLabel: string
  waiters: ScopeLockWaiterView[]
}

function memberNameOf(member: unknown): string {
  return typeof member === 'string' && member.trim() !== '' ? member : '未派成员'
}

/** 单条锁 → 行视图（ui.ts 的 `scopeLockRowView` 直接委托它，避免两份映射）。 */
export function scopeLockRowOf(lock: ScopeLockView): ScopeLockRowView {
  const holderMember = memberNameOf(lock.holderMember)
  const waiters: ScopeLockWaiterView[] = []
  const rawWaiters = Array.isArray(lock.waiters) ? lock.waiters : []
  for (const waiter of rawWaiters) {
    const taskId = str(waiter?.taskId)
    const member = memberNameOf(waiter?.member)
    const reason = str(waiter?.reason)
    waiters.push({ taskId, member, label: `${taskId} · ${member}（${reason}）`, reason })
  }
  return {
    path: str(lock.path),
    holderTaskId: str(lock.holderTaskId),
    holderLabel: `${str(lock.holderTaskId)} · ${holderMember}`,
    waiters,
  }
}

/** 快照 → 写域占用行；空数组返回 `[]`（组件据此渲染 0 节点，连组标题都不出现）。 */
export function scopeLockRowsOf(snapshot: PanelSnapshot | null | undefined): ScopeLockRowView[] {
  const locks = Array.isArray(snapshot?.scopeLocks) ? snapshot.scopeLocks : []
  return locks.map((lock) => scopeLockRowOf(lock))
}

/** 执行痕迹的一行（时间 / 工具 / 路径 / ×N / 原因原文）。 */
export interface DeviationRowView {
  at: string
  toolName: string
  /** 多个路径用「、」连接（DESIGN §3.6）。 */
  paths: string
  count: number
  /** `count > 1` 才是 `×N`，否则空串（组件据空串决定不渲染该 span）。 */
  countLabel: string
  reason: string
}

/** 单条留痕 → 行视图（ui.ts 的 `deviationRowView` 直接委托它）。 */
export function deviationRowOf(record: DeviationView): DeviationRowView {
  const paths = Array.isArray(record.paths) ? record.paths.filter((p): p is string => typeof p === 'string') : []
  const rawCount = Number(record.count)
  const count = Number.isFinite(rawCount) ? Math.max(1, Math.floor(rawCount)) : 1
  return {
    at: formatClock(record.at),
    toolName: str(record.toolName),
    paths: paths.join('、'),
    count,
    countLabel: count > 1 ? `×${count}` : '',
    reason: str(record.reason),
  }
}

/** 快照 → 执行痕迹行；空数组返回 `[]`（0 节点）。 */
export function deviationRowsOf(snapshot: PanelSnapshot | null | undefined): DeviationRowView[] {
  const records = Array.isArray(snapshot?.deviations) ? snapshot.deviations : []
  return records.map((record) => deviationRowOf(record))
}

/**
 * 组标题里的「亲手写了 N 次」：累加合并后的 `count`（不是记录条数）。
 *
 * `×N` 是「同一键 60 秒内合并了几次」的语义，所以标题的总次数必须是 `Σcount`；
 * 用 `rows.length` 会让「10 次同键」显示成「1 次」，与 AC-24 的合并语义自相矛盾。
 */
export function deviationWriteCountOf(rows: readonly DeviationRowView[]): number {
  return rows.reduce((sum, row) => sum + row.count, 0)
}

/* ═══════════════════ r13：run 详情唯一装配（AC-7 / AC-18） ═══════════════════ */

/**
 * 状态词常量（**不是格式化**）：宿主 `format.ts` 负责算文本，这里只负责在宿主没给文本时
 * 不发明、不补 0 —— 「不可得」与「未开始」是两种不同的事实，混用会让人以为计划没跑。
 */
export const UNAVAILABLE_TEXT = '不可得'
export const NOT_STARTED_TEXT = '未开始'

/** 千分位分组：与宿主 `format.ts` 的 `groupDigits` 逐字一致（客户端唯一的分组实现）。 */
function groupDigits(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

/** 可用数字（有限、非负）。`0` 合法 —— 「花了 0 token」是真话，不是缺失。 */
function usableNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

/** 带单位的 token 阶梯（从大到小，先命中先返回）：与宿主 `TOKEN_UNITS` 同表。 */
const CLIENT_TOKEN_UNITS: ReadonlyArray<{ readonly divisor: number; readonly suffix: string }> = [
  { divisor: 1_000_000_000, suffix: 'B' },
  { divisor: 1_000_000, suffix: 'M' },
  { divisor: 1_000, suffix: 'K' },
]

/**
 * 带单位的 token 文本（r19）：与宿主 `src/host/format.ts` 的 `formatTokenUnits` **逐字一致**
 * （跨端不能互相 import，只能靠两侧测试同表锁定）。
 *
 * 规则：`< 1,000` 原样整数；`≥ 1e3 / 1e6 / 1e9` 升到 K / M / B，固定两位小数；
 * 四舍五入进位跨阈值时顺延上一级（`999,999` → `1.00M`，界面永不出现 `1000.00K`）。
 *
 * 只在宿主没给 `cell.text`（旧快照）时兜底；有 `text` 时一律用宿主的，客户端不重算。
 */
function tokenUnitsText(total: number | undefined): string {
  if (!usableNumber(total)) return UNAVAILABLE_TEXT
  const value = Math.round(total)
  if (value < 1_000) return String(value)
  for (let index = 0; index < CLIENT_TOKEN_UNITS.length; index += 1) {
    const unit = CLIENT_TOKEN_UNITS[index]
    if (value < unit.divisor) continue
    const text = (value / unit.divisor).toFixed(2)
    if (Number(text) >= 1_000 && index > 0) {
      const next = CLIENT_TOKEN_UNITS[index - 1]
      return `${(value / next.divisor).toFixed(2)}${next.suffix}`
    }
    return `${text}${unit.suffix}`
  }
  return String(value)
}

/** 合计文本兜底（旧数据无 `cell.text`）：动态单位，与宿主同口径。 */
function fullTokenText(total: number | undefined): string {
  return tokenUnitsText(total)
}

/**
 * 紧凑合计（流转节点第二行，128px 宽）。
 *
 * r19 起改用与合计相同的动态单位：单位文本最长 7 字符（`999.99K`），刚好落在旧的
 * 7 字符预算内，因此**不再截断数字**（截断等于造假），也不需要第二套「一位小数小写 k」
 * 的口径。保留独立导出只为兼容既有调用点。
 */
function compactTokenText(total: number | undefined): string {
  return tokenUnitsText(total)
}

/**
 * token 单元格文本：`provider` 用宿主文本（带 K/M/B 单位），`unavailable` 一律「不可得」。
 *
 * r19：以为单位是唯一展示口径；旧数据没有 `text` 时按同一算法兜底（`fullTokenText`）。
 * 为什么不显示 `-` 或 `0`：`-` 会被读成「还没跑」，`0` 会被读成「跑了但没花 token」，
 * 两者都是假话；「不可得」是唯一诚实的第三种状态（DESIGN §2.2）。
 */
export function tokenTextOf(cell: UsageCell | null | undefined): string {
  if (!cell || cell.source !== 'provider') return UNAVAILABLE_TEXT
  // 宿主已经算好的展示文本优先（r17）；旧数据没有 text 时才按数字补一遍。
  if (typeof cell.text === 'string' && cell.text !== '') return cell.text
  return fullTokenText(cell.tokens?.total)
}

/** 流转节点第二行用的紧凑 token（宽 128px，单位文本最长 7 字符）；口径与合计一致。 */
export function compactTokenTextOf(cell: UsageCell | null | undefined): string {
  if (!cell || cell.source !== 'provider') return UNAVAILABLE_TEXT
  return compactTokenText(cell.tokens?.total)
}

/**
 * 六项指标明细（r17）：只透传宿主 `details`，客户端不重算命中率、不猜缺失分项。
 *
 * 旧数据没有 `details` 时返回空数组，调用方退化为只显示合计。
 */
export function usageMetricsOf(cell: UsageCell | null | undefined): UsageMetric[] {
  if (!cell || cell.source !== 'provider' || !Array.isArray(cell.details)) return []
  return cell.details
}

/** token 单元格的 `title`：不可得时给原因；可得时优先展开宿主给的六项明细。 */
export function tokenTitleOf(cell: UsageCell | null | undefined): string {
  if (!cell || cell.source !== 'provider') return cell?.reason ?? '该处没有用量来源'
  const parts: string[] = [`合计 ${fullTokenText(cell.tokens?.total)} token`]
  const details = usageMetricsOf(cell)
  if (details.length > 0) {
    for (const metric of details) parts.push(`${metric.label} ${metric.text}`)
    return parts.join(' · ')
  }
  if (usableNumber(cell.tokens?.input)) parts.push(`输入 ${fullTokenText(cell.tokens?.input)}`)
  if (usableNumber(cell.tokens?.output)) parts.push(`输出 ${fullTokenText(cell.tokens?.output)}`)
  return parts.join(' · ')
}

/** 用时文本：**只读**宿主下发的 `text`，客户端不拼「分 / 小时」（AC-7 的 grep 断言靠这条成立）。 */
export function durationTextOf(cell: DurationCell | null | undefined): string {
  return cell?.text ?? UNAVAILABLE_TEXT
}

/** 用时单元格的 `title`。 */
export function durationTitleOf(cell: DurationCell | null | undefined): string {
  if (!cell) return '没有用时记录'
  switch (cell.state) {
    case 'not-started':
      return '任务尚未开始'
    case 'running':
      return '正在计时'
    case 'unavailable': {
      // r24：宿主会说明「为什么不可得」（例如旧 run 完成于起止记录上线前）。
      // 有原因就逐字透传；旧快照没有 reason 才退回通用文案（既有断言保持不变）。
      const reason = (cell.reason ?? '').trim()
      return reason !== '' ? reason : '没有开始时间，算不出用时'
    }
    default:
      return `开始 ${formatStamp(cell.startAt)} · 结束 ${formatStamp(cell.endAt)}`
  }
}

/**
 * 角色卡「累计用时」的 `title`（r20）—— **不能**走 `durationTitleOf`。
 *
 * 角色用时是**聚合值**（`shared/role-view.ts#roleDurationOf` 把该角色名下任务逐个相加），
 * 聚合区间没有单一「开始/结束时刻」，所以 cell 里刻意不带 `startAt`/`endAt`；
 * 走通用的 `durationTitleOf` 会拼出「开始 — · 结束 —」这种自相矛盾的解释。
 *
 * 四态文案（与卡片上的可见文本分工：卡片只放 `cell.text`，这里解释「这个数怎么来的」）：
 *  - done / running → 「该角色名下任务用时合计：<text>（N 个任务）」；
 *  - not-started → 任务都还没开始，暂无累计用时（**不是 0 秒**）；
 *  - unavailable → 合计不可得 + cell.text 里宿主给的原因（缺开始/结束时刻等）；
 *  - 旧快照没有 duration 字段 → 说明是旧数据，不补 0。
 *
 * 纯函数、零格式化：时长文案一律取自宿主下发的 `cell.text`。
 */
export function roleDurationTitleOf(duration: DurationCell | undefined, tasks?: number): string {
  if (duration === undefined) return '旧快照没有该角色的用时数据'
  if (duration.state === 'not-started') return '该角色名下的任务都还没开始，暂无累计用时'
  if (duration.state === 'unavailable') {
    // 宿主把原因写进 text（`不可得：任务 t1 缺少开始/结束时刻…`）；去掉前缀后接在解释后面。
    const reason = duration.text.startsWith(UNAVAILABLE_TEXT)
      ? duration.text.slice(UNAVAILABLE_TEXT.length).replace(/^[：:]\s*/, '')
      : duration.text
    return reason === '' ? '该角色名下任务用时合计不可得' : `该角色名下任务用时合计不可得：${reason}`
  }
  const count =
    typeof tasks === 'number' && Number.isFinite(tasks) && tasks > 0 ? `（共 ${Math.round(tasks)} 个任务）` : ''
  const running = duration.state === 'running' ? '，进行中的任务按当前时刻计入' : ''
  return `该角色名下任务用时合计：${duration.text}${count}${running}`
}

/** 缺单元格时的兜底：保留原因，不冒充 0。 */
export function usageCellOr(cell: UsageCell | null | undefined, reason: string): UsageCell {
  return cell ?? { source: 'unavailable', reason }
}

/** 派发在途三态（DESIGN §2.5：`dispatching` 即时、`dispatched` 保留 3s、之后回 idle）。 */
export type InflightState = 'dispatching' | 'dispatched' | 'idle'

const INFLIGHT_TEXT: Record<InflightState, string> = {
  dispatching: '正在派发…',
  dispatched: '已派发',
  idle: '自动派发已开启',
}

export interface InflightView {
  state: InflightState
  text: string
  /** 前两态显示脉动圆点，idle 显示静态勾。 */
  dot: boolean
}

export function inflightOf(state: InflightState): InflightView {
  const normalized: InflightState = state in INFLIGHT_TEXT ? state : 'idle'
  return { state: normalized, text: INFLIGHT_TEXT[normalized], dot: normalized !== 'idle' }
}

/* ───────────── run 头 ───────────── */

export interface RunHeadView {
  runId: string
  planStatusLabel: string
  planStatusTone: PlanStatusTone
  /** r26：阶段 detail（人话解释），渲染为 `[data-plan-status]` 的 title。 */
  planStatusDetail?: string
  plannedAtText: string
  /** 起止时钟（`10:21:03 → 进行中`）；时钟不是时长，允许客户端用 formatClock。 */
  windowText: string
  durationText: string
  durationState: DurationState
  usageText: string
  usageSource: UsageSource
  usageTitle: string
  inflightText: string
  inflightState: InflightState
  /** 用量拿不到时的降级说明（有数据但拿不到该量，**不复用空态**）。 */
  downgrade?: string
  /** r21：宿主记录的收口原因（旧 run 没有该字段 → 缺席，界面不占位、不编原因）。 */
  terminationReason?: string
}

/**
 * r26：第三参可传入阶段视图；不传时保持旧行为（原始计划状态）。
 * 任务页会把 `stageOfDetail` 的结果传进来，所以 run 头的徽标与卡片/历史行同源。
 */
export function runHeadOf(
  detail: RunDetailView,
  inflight: InflightState = 'idle',
  stage?: RunStageView,
): RunHeadView {
  const status = planStatusView(detail.planStatus)
  // 没传 stage 时按详情里的真实任务计数派生（历史详情 / 抽屉），否则正常收口的 run
  // 会被 planStatusView 显示成「已终止」，而同一条 run 的卡片写着「已完成」。
  const effective = stage ?? (detail.tasks.length > 0 ? stageOfDetail(detail) : undefined)
  const inflightView = inflightOf(inflight)
  const head: RunHeadView = {
    runId: detail.runId,
    planStatusLabel: effective === undefined ? status.label : effective.label,
    planStatusTone: effective === undefined ? status.tone : effective.tone,
    plannedAtText: detail.plannedAt ? `计划于 ${formatStamp(detail.plannedAt)}` : '计划时间未记录',
    windowText: `${detail.plannedAt ? formatClock(detail.plannedAt) : '--:--:--'} → ${
      detail.finishedAt ? formatClock(detail.finishedAt) : '进行中'
    }`,
    durationText: durationTextOf(detail.duration),
    durationState: detail.duration?.state ?? 'unavailable',
    usageText: tokenTextOf(detail.usage),
    usageSource: detail.usage?.source ?? 'unavailable',
    usageTitle: tokenTitleOf(detail.usage),
    inflightText: inflightView.text,
    inflightState: inflightView.state,
  }
  if (effective !== undefined && effective.detail !== undefined) head.planStatusDetail = effective.detail
  if (head.usageSource !== 'provider') head.downgrade = `token ${UNAVAILABLE_TEXT}（无用量来源）`
  // r21：只透传宿主落盘的 reason；没有就缺席（历史列表旧数据不显示「未记录原因」占位）。
  if (detail.terminationReason !== undefined && detail.terminationReason.trim() !== '') {
    head.terminationReason = detail.terminationReason.trim()
  }
  return head
}

/* ───────────── 角色条 ───────────── */

export interface RoleChipView {
  roleId: string
  name: string
  taskCount: number
  usageText: string
  usageSource: UsageSource
  usageTitle: string
}

export function roleChipsOf(roles: readonly RoleUsageView[]): RoleChipView[] {
  return roles.map((role) => ({
    roleId: role.roleId,
    name: role.name,
    taskCount: role.tasks,
    usageText: tokenTextOf(role.usage),
    usageSource: role.usage?.source ?? 'unavailable',
    usageTitle: `${role.name} · ${role.tasks} 个任务 · ${tokenTitleOf(role.usage)}`,
  }))
}

/* ───────────── 任务行 ───────────── */

/** 任务表表头文案（表头与第二行共用同一网格，见 DESIGN §2.1）。 */
export const TASK_TABLE_HEADER = {
  left: '任务 · 角色 · 状态',
  token: 'token',
  duration: '用时',
} as const

/**
 * r21：宿主在**当前 run 快照**的 `PlanTask` 上下发的修订/作废事实位。
 *
 * 注意：`shared/types.ts#TaskDetailView`（历史 run 详情的任务投影）还没有这几个字段，
 * 宿主 `library.taskDetailOf` 也没投影 —— 所以它们在客户端是**可选**的：
 *  - 当前 run：`snapshot.tasks` 是原始 `PlanTask`，字段直接可见；
 *  - 历史 run：宿主没下发 → 字段缺席，卡片不显示修订/作废说明（不自行推断）。
 *
 * 这是宿主契约缺口，等宿主把字段补进 `TaskDetailView` 后删除本地的可选扩展即可。
 */
export interface TaskRevisionFacts {
  revisedAt?: number
  revisionNote?: string
  cancelledAt?: number
  cancelReason?: string
  // r25：与 shared/types.ts 的 PlanTask/TaskDetailView 同步扩 'stale'（计划收口连带终结）。
  // r65：同步扩 'upstream'（上游已取消/跳过 → 下游依赖永远无法满足，级联作废）。
  cancelledBy?: 'revision' | 'user' | 'stale' | 'upstream'
  /**
   * r33：宿主算好的「待回执」布尔（当前快照的 `PanelTaskView.awaitingReceipt`）。
   * 旧快照没有这个键时，`awaitingReceiptOf()` 会退回看 `silentFinish` 是否存在。
   */
  awaitingReceipt?: boolean
  /** r33：观察事实（成员结束本轮的成员与时刻）；只用于 title 里的时间，不参与整页布局。 */
  silentFinish?: { at: number; memberId: string }
  /**
   * t46：宿主代跑门禁的事实（`PlanTask.autoReceipt`）。
   *
   * 缺席 = 成员自己交的回执 / 历史 run / 旧快照 —— 此时**不显示**「宿主代跑」行，
   * 也不拿 `silentFinish` 或 evidence 反推「应该是代跑的」。
   */
  autoReceipt?: { at: number; exitCode: number }
  /**
   * r42：最近一次人工验收结论。
   *
   * 当前 run 的快照任务（`PanelTaskView extends PlanTask`）直接带 `review`；
   * 历史 run 的 `TaskDetailView` 宿主还没投影 → 缺席即「没记录」，不补、不反推。
   */
  review?: TaskReview
  /**
   * t5：宿主写的「上次续跑消息没送到」原文（`PlanTask.lastDispatchError`，r64）。
   *
   * 历史 `TaskDetailView` 还没投影该字段 → 缺席即「没记录」，不补、不反推。
   * 只有 `status='rework'` 时才会变成可见的「上次派发未送达」行（见 `reworkNoticeOf`）。
   */
  lastDispatchError?: string
  /**
   * r65：宿主写下的「这个 blocked 任务在等哪几个任务」（`PlanTask.waitingOn`）。
   *
   * 与 `waitReason` 互补：宿主只给了 id 列表时，客户端据此说「等待 t1、t3」而不是干瘪的「阻塞」。
   * 历史 `TaskDetailView` 没有投影 → 缺席即「没记录」，不按 dependsOn 反推。
   */
  waitingOn?: string[]
}

/* ─────────────────── t46：宿主代跑门禁（与「待回执」互斥） ─────────────────── */

/** 任务详情里这行文案的前半句（唯一出处；只由宿主写下的 `autoReceipt` 触发）。 */
export const AUTO_RECEIPT_TEXT_LEAD = '宿主代跑门禁'

/**
 * 退出码 → 人话。
 *
 * 宿主用 `exitCode = -1` 表示「门禁超时 / 被信号终止」（此时 `GateEvidence.exitCode` 是
 * null）；照抄成 `exit -1` 会让人误以为门禁真的返回了 -1，因此单独翻译。
 */
export function autoReceiptTextOf(exitCode: number): string {
  if (!Number.isFinite(exitCode)) return `${AUTO_RECEIPT_TEXT_LEAD} · 退出码未记录`
  if (exitCode === -1) return `${AUTO_RECEIPT_TEXT_LEAD} · 门禁超时/被信号终止`
  return `${AUTO_RECEIPT_TEXT_LEAD} · exit ${String(exitCode)}`
}

export interface AutoReceiptView {
  text: string
  title: string
}

/**
 * `TaskRevisionFacts.autoReceipt` → 展开区一行。
 *
 * 只认形状完整的标记（`at`/`exitCode` 都是有限数字）；缺一半就当没记录，绝不补 0 ——
 * 「exit 0」是「验收通过」，伪造一个 0 等于把旧快照说成已通过。
 */
export function autoReceiptViewOf(
  mark: { at: number; exitCode: number } | undefined,
): AutoReceiptView | undefined {
  if (mark === undefined) return undefined
  const at = mark.at
  const exitCode = mark.exitCode
  if (typeof at !== 'number' || !Number.isFinite(at) || at <= 0) return undefined
  if (typeof exitCode !== 'number' || !Number.isFinite(exitCode)) return undefined
  return {
    text: autoReceiptTextOf(exitCode),
    title: `${AUTO_RECEIPT_TEXT_LEAD}（${formatStamp(at)}）：这条回执由宿主在成员停手后自动提交，不是成员自己交的。`,
  }
}

/* ─────────────────── r42：人工验收结论（验人 / 结论 / 理由） ─────────────────── */

/**
 * 结论 → 中文。宿主只写 `pass` / `fail` 两个值（`shared/types.ts#TaskReview`），
 * 枚举不上屏；映射表放这里，组件与卡片不得各写一份。
 */
const REVIEW_VERDICT_TEXT: Record<TaskReview['verdict'], string> = {
  pass: '通过',
  fail: '打回',
}

/** 「验人」= `gate` 时的人话：这条结论不是人下的，是门禁通过后自动进待验收。 */
export const REVIEW_BY_GATE_TEXT = '门禁放行'
export const REVIEW_BY_UNKNOWN_TEXT = '判定者未记录'
/** 理由为空时的兜底：如实说「没写」，不拿结论反推理由。 */
export const REVIEW_REASON_EMPTY_TEXT = '未写理由'

export interface TaskReviewView {
  verdict: TaskReview['verdict']
  /** 结论（通过 / 打回）。 */
  verdictText: string
  /** 验人（门禁放行 / 成员或队长标识 / 未记录）。 */
  byText: string
  /** 理由摘要（多条用「；」连接；没有则「未写理由」）。 */
  reasonText: string
  /** 结论时刻（本地时间，秒级；缺记录如实写「时间未记录」）。 */
  atText: string
  /** 展开区那一行的可见文本：`验收：通过 · 理由摘要`。 */
  text: string
  /** 悬停全文：谁、何时、完整理由。 */
  title: string
}

/**
 * 人工验收结论 → 展开区一行文案（r42）。
 *
 * **只认宿主写下的事实**：`task.review` 缺席（旧快照 / 还没验收）返回 `undefined`，
 * 组件据此不渲染这一行 —— 绝不拿 `status === 'review'` 反推「应该有人看过」。
 * `verdict` 不是 pass/fail 的脏数据同样当作「没记录」（宁可少一行，也不编结论）。
 */
export function taskReviewViewOf(
  task: { review?: TaskReview } | null | undefined,
): TaskReviewView | undefined {
  const review = task?.review
  if (review === null || review === undefined) return undefined
  const verdict = review.verdict
  if (verdict !== 'pass' && verdict !== 'fail') return undefined
  const byRaw = typeof review.by === 'string' ? review.by.trim() : ''
  const byText = byRaw === '' ? REVIEW_BY_UNKNOWN_TEXT : byRaw === 'gate' ? REVIEW_BY_GATE_TEXT : byRaw
  const reasons = Array.isArray(review.reasons)
    ? review.reasons.filter((reason): reason is string => typeof reason === 'string' && reason.trim() !== '')
    : []
  const joined = reasons.map((reason) => reason.trim()).join('；')
  const reasonText = joined === '' ? REVIEW_REASON_EMPTY_TEXT : joined
  const at = review.at
  const atText =
    typeof at === 'number' && Number.isFinite(at) && at > 0 ? formatStamp(at) : '时间未记录'
  const verdictText = REVIEW_VERDICT_TEXT[verdict]
  return {
    verdict,
    verdictText,
    byText,
    reasonText,
    atText,
    text: `验收：${verdictText} · ${reasonText}`,
    title: `${byText} · ${atText}：${reasonText}`,
  }
}

/* ─────────────────── r33：「待回执」（成员结束本轮却没交回执） ─────────────────── */

/** 任务行 / 任务详情里的标记文案（成员页与角色卡用下面那句，避免两种语义混用）。 */
export const AWAITING_RECEIPT_TEXT = '待回执'

/** 成员页 / 角色卡的文案：先回答「人停了」，再回答「缺回执」。 */
export const AWAITING_RECEIPT_MEMBER_TEXT = '本轮已结束 · 待回执'

/** title 的前半句；时间由 `awaitingReceiptTitleOf` 从 `silentFinish.at` 拼（客户端零推断）。 */
export const AWAITING_RECEIPT_TITLE_LEAD = '成员已结束本轮但未提交回执'

/** title 的后半句：两条出路（与宿主通知正文同口径）。 */
export const AWAITING_RECEIPT_TITLE_TAIL =
  '可用 auto_team_receipt 代跑门禁，或 auto_team_message 让它继续。'

/** 「待回执」判定只看宿主事实：优先 `awaitingReceipt`，旧快照退回 `silentFinish` 是否存在。 */
export interface AwaitingReceiptFact {
  awaitingReceipt?: boolean
  silentFinish?: { at: number; memberId: string }
}

/**
 * 任务是否处于「待回执」。
 *
 * **宿主优先**：`awaitingReceipt` 是布尔时以它为准（`false` 就是 false，不再拿
 * `silentFinish` 反推 —— 两处口径分叉时听宿主的）；只有旧快照没有该键时才看
 * `silentFinish` 是否存在。两者都拿不到 → false，不猜。
 */
export function awaitingReceiptOf(task: AwaitingReceiptFact | null | undefined): boolean {
  if (task === null || task === undefined) return false
  if (task.awaitingReceipt === true) return true
  if (task.awaitingReceipt === false) return false
  return task.silentFinish !== undefined
}

/** title 里括号中的时间；宿主没给时刻时如实写「时间未记录」，不拿当前时间补。 */
export function awaitingReceiptAtTextOf(task: AwaitingReceiptFact | null | undefined): string {
  const at = task?.silentFinish?.at
  return typeof at === 'number' && Number.isFinite(at) && at > 0 ? formatStamp(at) : '时间未记录'
}

/** 标记的悬停说明（完整一句话）：谁停了 + 两条出路。 */
export function awaitingReceiptTitleOf(task: AwaitingReceiptFact | null | undefined): string {
  return `${AWAITING_RECEIPT_TITLE_LEAD}（${awaitingReceiptAtTextOf(task)}）。${AWAITING_RECEIPT_TITLE_TAIL}`
}

/** 标记的渲染形状：文案与 title 一起下发，组件不再拼中文。 */
export interface AwaitingReceiptView {
  text: string
  title: string
}

export interface AwaitingReceiptSummaryView {
  count: number
  text: string
  title: string
}

/**
 * 任务页顶部的聚合提示（只做「有几件事」的概览，具体是哪几行由行内标记回答）。
 * 没有待回执任务时返回 `null`（不渲染、不占位）。
 */
export function awaitingReceiptSummaryOf(
  tasks: readonly AwaitingReceiptFact[],
): AwaitingReceiptSummaryView | null {
  const hit = tasks.filter((task) => awaitingReceiptOf(task))
  if (hit.length === 0) return null
  return {
    count: hit.length,
    text: `${AWAITING_RECEIPT_TEXT} · ${hit.length} 个任务`,
    title: `${AWAITING_RECEIPT_TITLE_LEAD}（共 ${hit.length} 个任务）。${AWAITING_RECEIPT_TITLE_TAIL}`,
  }
}

/* ───────── t5：返工为什么没接（投递失败 / 返工次数 / 已转人工） ───────── */

/**
 * 返工提示的三种来源，与 `data-rework-state` 取值一一对应。
 *
 * - `delivery-failed`：宿主写了 `lastDispatchError`（成员还在、续跑消息没送到，下一轮 tick 重试）；
 * - `rework`：仍在返工队列且已有返工次数（宿主 `attempts`）；
 * - `failed`：返工次数耗尽，已转人工。
 */
export type ReworkState = 'delivery-failed' | 'rework' | 'failed'

export interface ReworkNoticeView {
  state: ReworkState
  /** 展开区 dt 列的短标签：「投递 / 返工 / 人工」（36px 列宽只放得下两个字）。 */
  label: string
  /** 行内文案（失败原文按 code point 截断，完整原文在 `title`）。 */
  text: string
  /** `title` 悬停全文：投递失败**必须**能读到宿主写入的原因原文。 */
  title: string
}

export const REWORK_DELIVERY_FAILED_TEXT = '上次派发未送达'
export const REWORK_FAILED_TEXT = '已转人工'

/** 行内展示失败原文的上限（code point，中文/emoji 都算 1）；全文由 `title` 承载。 */
export const REWORK_ERROR_MAX = 36

/** 返工次数归一：只认有限正数（旧快照缺席 / 0 都不显示「返工第 0 次」）。 */
function reworkAttemptsOf(task: TaskCardSource): number {
  const raw = task.attempts
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return 0
  return Math.floor(raw)
}

/**
 * 返工提示的**唯一判定与文案出处**（任务行与展开区都消费本函数，组件不得另写一句）。
 *
 * 判定顺序：投递失败（有宿主原文）→ 返工第 n 次 → 已转人工。
 * 三者互斥；`status` 不是 `rework`/`failed` 时返回 `undefined`（不渲染该行）。
 */
export function reworkNoticeOf(task: TaskCardSource): ReworkNoticeView | undefined {
  const attempts = reworkAttemptsOf(task)
  const error = (task.lastDispatchError ?? '').trim()
  if (task.status === 'rework' && error !== '') {
    const attemptNote = attempts > 0 ? `本任务已返工 ${attempts} 次。` : ''
    return {
      state: 'delivery-failed',
      label: '投递',
      text: `${REWORK_DELIVERY_FAILED_TEXT} · ${truncateCodePoints(error, REWORK_ERROR_MAX)}`,
      title:
        `${REWORK_DELIVERY_FAILED_TEXT}：${error}。${attemptNote}` +
        '任务仍在返工队列，下一轮派发会自动重试；若持续失败，请检查该成员是否已被宿主回收。',
    }
  }
  if (task.status === 'rework' && attempts > 0) {
    return {
      state: 'rework',
      label: '返工',
      text: `返工第 ${attempts} 次`,
      title: `本任务已返工 ${attempts} 次，门禁仍未通过。若怀疑验收命令有误，可修改验收后重跑；也可取消任务后重新派发。`,
    }
  }
  if (task.status === 'failed') {
    return {
      state: 'failed',
      label: '人工',
      text: REWORK_FAILED_TEXT,
      title:
        attempts > 0
          ? `已连续返工 ${attempts} 次仍未通过门禁，任务已转人工处理。建议：改验收命令后重跑 / 重新派发成员 / 取消任务。`
          : '任务门禁未通过且已转人工处理（没有返工次数记录）。建议：改验收命令后重跑 / 重新派发成员 / 取消任务。',
    }
  }
  return undefined
}

/** 任务卡可消费的来源：`TaskDetailView`（历史）+ 可选修订事实（当前 run 才有）。 */
export type TaskCardSource = TaskDetailView & TaskRevisionFacts

export interface TaskRowView {
  id: string
  /**
   * 标题前那枚 `tN` 前缀（浅色小号，不抢主体）。
   *
   * 归一规则见 `taskRefOf`：宿主没给 id 时给 `—`，**绝不渲染空串**（空串会让前缀消失，
   * 用户就分不清这行是哪个任务）。
   */
  ref: string
  title: string
  /** r71：终态任务的大白话总结；非终态不给（不伪造总结）。 */
  plainSummary?: string
  badge: Badge
  roleName: string
  tokenText: string
  tokenSource: UsageSource
  tokenTitle: string
  durationText: string
  durationState: DurationState
  durationTitle: string
  expanded: boolean
  /** r21：被需求修订改写过 → 可见徽标「已修订」（文案唯一出处在这里）。 */
  revisedText?: string
  /** r21：修订说明（宿主 `revisionNote`），徽标的 title 与行内说明共用。 */
  revisionNote?: string
  /** r21：任务作废原因（宿主 `cancelReason`），只对已取消任务展示。 */
  cancelReason?: string
  /**
   * r21：任务在等写域时的可见标记（`等待写域`）。
   *
   * `status='waiting'` 在任务词表里是「等待中」（被单测钉死）；但宿主 r21 的 waiting
   * 语义就是等写域锁，这里只**追加**一枚标记，不改 badge 文案（否则会与既有断言打架）。
   */
  waitScopeText?: string
  /**
   * t2：行内单卡暂停/继续动作（文案/可访问名/disabled 全从 shared 矩阵派生）。
   *
   * 与页头的团队级暂停按钮是两个独立入口：这里只冻结这一张卡，
   * 团队级按钮在 RunHeader，文案是「暂停团队/继续团队」。
   */
  pauseAction: TaskActionView
  /**
   * r11 的任务级动作全集（取消 / 跳过 / 改验收 / 暂停）。
   *
   * 之前只有 `pauseAction` 被渲染，另外三个动作虽然一直有允许矩阵与宿主执行体，
   * 界面上却没有出口；展开详情里的动作区直接消费本数组（暂停仍走行内独立按钮）。
   */
  actions: TaskActionView[]
  /** r33：附加标记「待回执」—— 状态徽标仍是任务状态，两者并存，不互相改写。 */
  awaitingReceipt?: AwaitingReceiptView
  /**
   * t5：返工为什么没接 —— 投递失败 / 返工次数 / 已转人工。
   *
   * 与 `awaitingReceipt` 同构：只是附加事实，不改写 badge；文案唯一出处是 `reworkNoticeOf`。
   */
  reworkNotice?: ReworkNoticeView
  /**
   * r65：`status='blocked'` 时「在等谁」的一句人话（`waitReason` / `waitingOn` 派生）。
   *
   * 只**追加**，不改写 badge 的「阻塞」文案（词表被单测钉死）：行内先看得懂「等谁」，
   * 再看得懂「什么状态」。非 blocked 一律缺席。
   */
  blockedWait?: BlockedWaitView
  /**
   * r65：历史脏数据「状态是 blocked、身上却带着取消事实」时显示「曾被取消（原因）」。
   *
   * 只读宿主写下的 `cancelledBy`/`cancelledAt`/`cancelReason`，不按状态反推；cancelled 缺席。
   */
  cancelHistoryText?: string
}

/** 修订徽标文案（r21）：宿主只下发事实位，中文在客户端这一处。 */
export const TASK_REVISED_TEXT = '已修订'

/** 任务 id 缺失时的前缀兜底：显示 `—` 而不是空串（空串等于前缀消失）。 */
export const TASK_REF_FALLBACK = '—'

/** 任务 id → 行首 `tN` 前缀（唯一归一入口，任务行与成员页副行共用）。 */
export function taskRefOf(taskId: string | undefined | null): string {
  const id = (taskId ?? '').trim()
  return id === '' ? TASK_REF_FALLBACK : id
}

/**
 * r25：取消原因的中文兜底 —— **只读 `cancelledBy` 的语义，绝不回显英文枚举**。
 *
 * 宿主正常会写 `cancelReason`（如「计划已收口：…」）；旧数据只有 `cancelledBy` 时
 * 卡片仍要能回答「为什么没了」，因此按来源翻成中文。新增来源必须先在这里补文案。
 */
const CANCEL_BY_REASON: Record<'revision' | 'user' | 'stale' | 'upstream', string> = {
  revision: '被需求修订作废',
  user: '队长取消任务',
  stale: '计划已收口，任务随计划一起终结',
  upstream: '上游已取消，依赖无法满足，任务随之作废',
}

/** 已取消但宿主既没给原因、也没给来源：如实说明，不伪造理由、不留空白。 */
export const CANCEL_REASON_UNKNOWN_TEXT = '已取消，宿主未记录原因'

/* ───────────────────── r65：阻塞要说人话（不只写「阻塞」） ───────────────────── */

/** 行内「等待…」文案最多显示多少个字符（按 code point 计；全文进 `title`）。 */
export const BLOCKED_WAIT_MAX = 24

/** 宿主既没写 `waitReason` 也没写 `waitingOn` 时的兜底：说清「卡在哪」，不装作知道是谁。 */
export const BLOCKED_WAIT_FALLBACK_TEXT = '等待前置任务（宿主未写明是哪几个）'

/** 阻塞行/详情要展示的一句「在等谁」：`text` 截断上屏，`title` 始终是全文。 */
export interface BlockedWaitView {
  text: string
  title: string
}

function waitingOnOf(task: TaskCardSource): string[] {
  const raw = task.waitingOn
  if (!Array.isArray(raw)) return []
  return raw.filter((id): id is string => typeof id === 'string' && id.trim() !== '')
}

/**
 * r65：`status === 'blocked'` 时必须说清「在等谁」，不允许只给一枚「阻塞」徽标。
 *
 * 取值优先级（宿主原文优先，客户端不编造）：
 *  1. `waitReason`（宿主写明「等待 t2 释放 src/host/bridge.ts」这类完整原因）—— 原样上屏；
 *  2. `waitingOn`（宿主只给了 id 列表时）→ `等待 t1、t3`；
 *  3. 两者都缺席 → `BLOCKED_WAIT_FALLBACK_TEXT`（诚实兜底，不留空、不猜）。
 *
 * `waitReason` 里已经提到过的 id 不重复追加，避免「等待 t2 … · 等待 t2」这种冗余。
 * 只有 `blocked` 才产出本视图：其它状态的 `waitReason` 有自己的语义（写域锁等）。
 */
export function blockedWaitOf(task: TaskCardSource): BlockedWaitView | undefined {
  if (task.status !== 'blocked') return undefined
  const reason = (task.waitReason ?? '').trim()
  const waiting = waitingOnOf(task)
  const missing = waiting.filter((id) => !reason.includes(id))
  const idsText = missing.length > 0 ? `等待 ${missing.join('、')}` : ''
  const full = reason !== '' ? (idsText === '' ? reason : `${reason} · ${idsText}`) : idsText
  const title = full !== '' ? full : BLOCKED_WAIT_FALLBACK_TEXT
  return { text: truncateCodePoints(title, BLOCKED_WAIT_MAX), title }
}

/**
 * r65：历史脏数据里「已被取消但状态还写着 blocked」的任务要能看出「曾被取消」。
 *
 * 只在**非 cancelled** 状态下产出（cancelled 本身已经有取消原因行，不重复）；
 * 依据是宿主写下的 `cancelledBy` / `cancelledAt` / `cancelReason` 事实位，不按状态反推。
 */
export function cancelHistoryOf(task: TaskCardSource): string | undefined {
  if (task.status === 'cancelled') return undefined
  const by = task.cancelledBy
  const reason = (task.cancelReason ?? '').trim()
  const hasWhen = typeof task.cancelledAt === 'number' && task.cancelledAt > 0
  if (by === undefined && reason === '' && !hasWhen) return undefined
  const why = reason !== '' ? reason : by !== undefined ? CANCEL_BY_REASON[by] : CANCEL_REASON_UNKNOWN_TEXT
  return `曾被取消（${why}）`
}


export function taskRowOf(task: TaskCardSource, expanded: boolean): TaskRowView {
  const row: TaskRowView = {
    id: task.id,
    ref: taskRefOf(task.id),
    title: task.title,
    badge: statusBadge(task.status),
    roleName: task.roleName || task.roleId,
    tokenText: tokenTextOf(task.usage),
    tokenSource: task.usage.source,
    tokenTitle: tokenTitleOf(task.usage),
    durationText: durationTextOf(task.duration),
    durationState: task.duration.state,
    durationTitle: durationTitleOf(task.duration),
    expanded,
    // 行视图从同一份矩阵取 pause：状态→文案/disabled 不会与 ops 面板分叉。
    pauseAction: taskPauseActionOf(task),
    actions: taskActionsOf(task),
  }
  // r21：只在宿主真的写了 `revisedAt` 时标「已修订」，不拿 revisionNote 反推。
  if (typeof task.revisedAt === 'number' && task.revisedAt > 0) {
    row.revisedText = TASK_REVISED_TEXT
    const note = task.revisionNote?.trim()
    if (note !== undefined && note !== '') row.revisionNote = note
  }
  // 取消原因是「为什么没了」的唯一解释；不把原因复制到非取消任务上。
  // r25：宿主没写 cancelReason 时按 cancelledBy 翻成中文（stale 等枚举绝不上屏）。
  if (task.status === 'cancelled') {
    const reason = task.cancelReason?.trim()
    if (reason !== undefined && reason !== '') row.cancelReason = reason
    else {
      const by = task.cancelledBy
      const fallback = by === undefined ? '' : CANCEL_BY_REASON[by]
      row.cancelReason = fallback !== '' ? fallback : CANCEL_REASON_UNKNOWN_TEXT
    }
  }
  // r71：只有终态任务才展示一句话总结；非终态不补模板。
  if (TERMINAL_TASK_STATUSES.has(task.status)) {
    const plainSummary = plainSummaryOf(task)
    if (plainSummary !== undefined) row.plainSummary = plainSummary
  }
  // 等写域（宿主 r11/r21 语义）：只有任务真的在 waiting 且宿主给了等待原因时才标；
  // 不拿状态自行推断「应该是在等写域」。
  if (task.status === 'waiting') {
    const waitReason = task.waitReason?.trim()
    if (waitReason !== undefined && waitReason !== '') row.waitScopeText = '等待写域'
  }
  // r33：待回执是**附加**事实，不改 badge（任务仍是执行中）。
  if (awaitingReceiptOf(task)) {
    row.awaitingReceipt = { text: AWAITING_RECEIPT_TEXT, title: awaitingReceiptTitleOf(task) }
  }
  // t5：返工为什么没接（与展开区同一份文案）。
  const rowRework = reworkNoticeOf(task)
  if (rowRework !== undefined) row.reworkNotice = rowRework
  // r65：阻塞要说清「在等谁」；历史脏数据要能看出「曾被取消」。
  const rowWait = blockedWaitOf(task)
  if (rowWait !== undefined) row.blockedWait = rowWait
  const rowCancelHistory = cancelHistoryOf(task)
  if (rowCancelHistory !== undefined) row.cancelHistoryText = rowCancelHistory
  return row
}

export interface GateEvidenceView {
  command: string
  exitText: string
  exitOk: boolean
  tail: string[]
  artifacts: string[]
  atText: string
}

/** r72：先红证明的展示投影（宿主落盘事实 → 面板字段；缺席不补）。 */
export interface RedProofView {
  command: string
  exitText: string
  exitOk: boolean
  tail: string
  atText: string
}

export interface TaskDetailPanelView {
  /** r71：给不懂技术的人看的一句话总结（有值才展示）。 */
  plainSummary?: string
  /** r72：任务是否要求先红证明（仅宿主严格 true 时出现；旧快照缺席）。 */
  requireRedProof?: boolean
  /** r72：已落盘的有效红证（有值才有；不伪造）。 */
  redProof?: RedProofView
  acceptance: string
  dependsText: string
  scopeText: string
  messageText: string
  attemptsText?: string
  waitReason?: string
  /** r65：阻塞时 `waitReason` 的全文（行内已截断，详情给 `title` 悬停看全）。 */
  waitReasonTitle?: string
  /** r65：状态不是 cancelled 却带着取消事实（历史脏数据）→ 「曾被取消（原因）」。 */
  cancelHistoryText?: string
  usageReason?: string
  /** provider 时的六项指标（宿主 `details` 透传）；缺失 = 旧数据，只显示合计。 */
  usageMetrics?: UsageMetric[]
  durationReason?: string
  evidence?: GateEvidenceView
  /** t46：证据旁标「宿主代跑」—— 只有宿主写下了 `autoReceipt` 才出现。 */
  autoReceipt?: AutoReceiptView
  /** r33：展开区里的回执行 —— 只有宿主判定待回执时才出现。 */
  awaitingReceipt?: AwaitingReceiptView
  /** r42：展开区里的验收结论行 —— 只有 `task.review` 存在时才出现（旧快照不补）。 */
  review?: TaskReviewView
  /** t5：展开区里的返工说明行 —— 与任务行共用 `reworkNoticeOf` 的同一份文案。 */
  reworkNotice?: ReworkNoticeView
}

/** 展开区的内容（键值行）。没有的东西给「未声明 / 无」，不留空行。 */
export function taskDetailOf(task: TaskCardSource): TaskDetailPanelView {
  const panel: TaskDetailPanelView = {
    acceptance: task.acceptance?.trim() || '（未声明验收命令）',
    dependsText: task.dependsOn.length > 0 ? task.dependsOn.join(' / ') : '无前置任务',
    scopeText: task.writeScopes && task.writeScopes.length > 0 ? task.writeScopes.join(' / ') : '未声明写域',
    messageText: `${task.messageCount} 条直接消息`,
  }
  // r71：详情里的「一句话总结」与宿主投影/模板同源；有值才赋值。
  const plainSummary = plainSummaryOf(task)
  if (plainSummary !== undefined) panel.plainSummary = plainSummary
  if (typeof task.attempts === 'number' && task.attempts > 1) panel.attemptsText = `第 ${task.attempts} 次尝试`
  // r65：blocked 说人话 —— 等待面板用 `blockedWaitOf` 的全文（waitReason / waitingOn / 兜底三选一），
  // 详情不截断（有空间），行内才截断。
  const blockedWait = blockedWaitOf(task)
  if (blockedWait !== undefined) {
    panel.waitReason = blockedWait.title
    panel.waitReasonTitle = blockedWait.title
  } else if (task.waitReason) panel.waitReason = task.waitReason
  // r65：历史脏数据（blocked 身上带 cancelledBy）也要能看出「曾被取消」。
  const cancelHistory = cancelHistoryOf(task)
  if (cancelHistory !== undefined) panel.cancelHistoryText = cancelHistory
  if (task.usage.source !== 'provider') panel.usageReason = task.usage.reason ?? '该任务没有可用用量事件'
  else {
    const metrics = usageMetricsOf(task.usage)
    if (metrics.length > 0) panel.usageMetrics = metrics
  }
  if (task.duration.state === 'unavailable') {
    // r24：展开区与单元格 title 用同一句原因（宿主 `DurationCell.reason`），不再各写一份。
    const reason = (task.duration.reason ?? '').trim()
    panel.durationReason = reason !== '' ? reason : '没有开始时间，算不出用时'
  }
  const evidence = task.evidence
  if (evidence) {
    panel.evidence = {
      command: evidence.command,
      exitText: evidence.exitCode === null ? '超时或被信号终止' : `退出码 ${evidence.exitCode}`,
      exitOk: evidence.exitCode === 0,
      tail: tailLines(evidence.tail, 6),
      artifacts: evidence.artifacts ?? [],
      atText: formatStamp(evidence.at),
    }
  }
  // t46：宿主代跑标记紧跟在门禁证据之后（先回答「门禁结果」，再回答「谁跑的」）。
  const autoReceipt = autoReceiptViewOf(task.autoReceipt)
  if (autoReceipt !== undefined) panel.autoReceipt = autoReceipt
  // r33：回执行放在门禁之后（先看有没有证据，再看人是不是已经停了）。
  if (awaitingReceiptOf(task)) {
    panel.awaitingReceipt = { text: AWAITING_RECEIPT_TEXT, title: awaitingReceiptTitleOf(task) }
  }
  // r42：验收结论紧跟门禁/回执（先给「机器过了没」，再给「人点头了没」）。
  const review = taskReviewViewOf(task)
  if (review !== undefined) panel.review = review
  // t5：返工为什么没接 —— 同一份 `reworkNoticeOf`，与任务行不会分叉。
  const rework = reworkNoticeOf(task)
  if (rework !== undefined) panel.reworkNotice = rework
  // r72：先红证明 —— 只有任务来源确有事实位才填；缺席不补默认值、不合成假红证。
  if (task.requireRedProof === true) panel.requireRedProof = true
  const redProof = task.redProof
  if (redProof) {
    panel.redProof = {
      command: redProof.command,
      exitText: `退出码 ${redProof.exitCode ?? 'null'}`,
      exitOk: redProof.exitCode === 0,
      tail: tailLines(redProof.tail, 6).join('\n'),
      atText: formatStamp(redProof.at),
    }
  }
  return panel
}

/* ───────────── 任务总览（环 + 两组） ───────────── */

/** 进度环几何（r16 DESIGN §0：80×80、圆心 40、r=34、stroke=8）。 */
export const PROGRESS_RING_SIZE = 80
export const PROGRESS_RING_VIEWBOX = 80
export const PROGRESS_RING_RADIUS = 34
export const PROGRESS_RING_STROKE = 8
export const PROGRESS_RING_CIRCUMFERENCE = 2 * Math.PI * PROGRESS_RING_RADIUS

export interface TaskOverviewView {
  done: number
  total: number
  /**
   * r65：被排除出分母的取消任务数（跳过任务同样不计入 `total`，但不在此列 ——
   * 用户口径只要求解释「取消的不算总数」）。
   */
  cancelled: number
  /** 圆心文本，严格 `done/total`（0 任务 = `0/0`，不写 NaN、不写百分比）。 */
  text: string
  /** 环的无障碍名（`role="img"` 用，读屏不读两个数字拼起来的文本）。 */
  ariaLabel: string
  /** 0..1；`total === 0` 时为 0（弧长退化为整圈轨迹）。 */
  ratio: number
  /** 传给 `stroke-dashoffset` 的像素值；由本函数算好，组件不做除法（避免两处舍入）。 */
  dashOffset: number
  /**
   * r65：`cancelled > 0` 时的悬停解释（「另有 N 个任务已取消，不计入总数」），
   * 让「46 个任务只显示 39 个」这一现象在界面上有据可查；否则缺席。
   */
  title?: string
  groups: { open: TaskRowView[]; done: TaskRowView[] }
}

/**
 * 「进行中」口径的唯一判定（r74；见 docs/teamflow/2026-11-05-r18-panel-refine/t1-task-list.md §3.1）：
 * `status ∉ { done, cancelled, skipped }`。pending / blocked / ready / running / paused / gate /
 * review / rework / waiting / failed / interrupted 都仍需用户关注，全部算进行中；
 * cancelled / skipped 是用户主动终止的终态，两个分组都不出现。
 */
export function isOngoingTaskStatus(status: string | null | undefined): boolean {
  return status !== 'done' && status !== 'cancelled' && status !== 'skipped'
}

/** 最近完成的排序键：只有有限正数的 `evidence.at` 才算门禁时间，其余（缺失/非数字/非有限/非正）一律当「没有」。 */
function evidenceAtScoreOf(task: { evidence?: { at?: unknown } | null } | null | undefined): number {
  const at = (task as { evidence?: { at?: unknown } | null } | null | undefined)?.evidence?.at
  return typeof at === 'number' && Number.isFinite(at) && at > 0 ? at : -Infinity
}

/**
 * 「最近完成」的唯一判定点（r74；纯函数，可单测）：只在 `status === 'done'` 的任务里挑，
 * 排序键按字典序：
 *  ① `evidence.at` 为有限正数的任务优先于没有的；
 *  ② 都有时比 `evidence.at`，大者胜；
 *  ③ 时间相等，或都没有时，回退到计划索引，靠后者胜（遍历到相等/都缺失时后来者覆盖）。
 */
export function recentCompletedTaskOf<
  T extends { status?: unknown; evidence?: { at?: unknown } | null },
>(tasks: readonly T[] | null | undefined): T | undefined {
  const list: readonly T[] = Array.isArray(tasks) ? tasks : []
  let best: T | undefined
  let bestAt = -Infinity
  for (const task of list) {
    if ((task as { status?: unknown } | null | undefined)?.status !== 'done') continue
    const at = evidenceAtScoreOf(task)
    if (best === undefined || at >= bestAt) {
      best = task
      bestAt = at
    }
  }
  return best
}

/**
 * 任务总览的**唯一**派生点（r14 AC-10 / AC-11；r74 恢复「只列进行中」列表口径；r65 换新计数口径）。
 *
 * 一次调用同时产出环的比例、圆心文本与两个分组 —— 组件不再自己做除法或二次过滤，
 * 所以「改一个任务 running→done」时环与两组必然同一帧一致（AC-11）。
 *
 * 口径：
 *  - **环**（与宿主 `src/host/plan/plan.ts:100 progressOf` 逐字一致）：**分子**只认
 *    `status === 'done'`；**分母排除** `cancelled` 与 `skipped`（用户口径：取消的任务不算
 *    「要完成的总数」，否则「39 done / 46 total」永远到不了 100%）；
 *  - `ratio = total === 0 ? 0 : done / total`（环的除零退化为空弧；注意宿主 run 级是 1，
 *    两者语义不同：宿主判「结清」，环画「进度」）；
 *  - 被排除的取消任务数单列 `cancelled`，`cancelled > 0` 时给 `title` 说明；
 *  - **列表只列进行中**（r74，r18b 的全量口径已按用户要求改回新口径）：
 *    `groups.open` = 全部进行中任务（`isOngoingTaskStatus`），保持计划顺序；`groups.done = []`；
 *    只有当 `groups.open` 为空且存在 `done` 时，`groups.done` 才放 `recentCompletedTaskOf`
 *    选出的那 1 个；`cancelled`/`skipped` 两组都不出现。
 *
 * 空组的隐藏不在这里做：由 TaskTable 的 grouped 分支按 `rows.length === 0` 过滤
 * （全部完成或只有取消/跳过时 open 组为空，因此不会出现「进行中 · 0」组头）。
 */
export function taskOverviewOf(
  tasks: readonly TaskDetailView[],
  expandedTaskId?: string,
): TaskOverviewView {
  const open: TaskRowView[] = []
  const doneAll: { task: TaskDetailView; row: TaskRowView }[] = []
  for (const task of tasks) {
    const row = taskRowOf(task, task.id === expandedTaskId)
    if (isOngoingTaskStatus(task.status)) open.push(row)
    else if (task.status === 'done') doneAll.push({ task, row })
  }
  // r74：有进行中任务时 done 组为空；没有进行中任务且存在 done 时，只放最近完成的一个。
  let done: TaskRowView[] = []
  if (open.length === 0 && doneAll.length > 0) {
    const recent = recentCompletedTaskOf(tasks)
    const hit = doneAll.find((entry) => entry.task === recent)
    if (hit !== undefined) done = [hit.row]
  }
  const progress = runProgressOf(tasks)
  const { done: doneCount, total, cancelled } = progress
  // 环的除零退化：没有需要完成的任务时画空弧（不是整圈 —— 整圈会被读成 100%）。
  const ratio = total === 0 ? 0 : doneCount / total
  // r65：全被取消时圆心不许写「0/0」（会被读成「一个任务都没有」或「还没开始」）。
  const text = total === 0 && cancelled > 0 ? `取消 ${cancelled}` : `${doneCount}/${total}`
  const ariaLabel =
    total === 0 && cancelled > 0
      ? `已结清：${cancelled} 个任务全部被取消，没有需要完成的任务`
      : cancelled > 0
        ? `已完成 ${doneCount} / 共 ${total}，${cancelledNoteOf(cancelled)}`
        : `已完成 ${doneCount} / 共 ${total}`
  return {
    done: doneCount,
    total,
    cancelled,
    text,
    ariaLabel,
    ratio,
    dashOffset: PROGRESS_RING_CIRCUMFERENCE * (1 - ratio),
    ...(cancelled > 0 ? { title: cancelledNoteOf(cancelled) } : {}),
    groups: { open, done },
  }
}

/* ───────────── 目标标题（项目页 run 行） ───────────── */

/** 行标题最多显示多少个字符（r14 AC-15 / DESIGN §3；按 code point 计，中文与 emoji 都算 1）。 */
export const GOAL_TITLE_MAX = 24

/**
 * 按 **code point** 截断长文本（目标名与任务名共用这一处，组件里不得再截一次）。
 *
 * 中文与 emoji 都算 1 个字符；超出上限时补 `…`（完整原文由调用方给 `title` 悬停，本函数不返回它）。
 */
export function truncateCodePoints(text: string, max: number = GOAL_TITLE_MAX): string {
  const chars = Array.from(text)
  if (chars.length <= max) return text
  return `${chars.slice(0, max).join('')}…`
}

export interface GoalTitleView {
  /** 行里显示的文本（超出 24 字截断并补 `…`）。 */
  text: string
  /** `title` 属性用的完整原文（截断与否都给全文，鼠标悬停能看全）。 */
  title: string
  source: 'goal' | 'fallback'
}

/**
 * run 级标题的**唯一截断点**（r14 AC-15）：组件只渲染，不再二次截断/补 `…`。
 *
 * 没有 goal 的旧 run 用「未命名任务 · runId 后 6 位」——**不拿任务标题或 runId 冒充目标**，
 * 也不猜（AC-15 明确禁止标题等于 `t1`/裸 runId）。
 */
export function goalTitleOf(goal: string | undefined, runId: string): GoalTitleView {
  const full = (goal ?? '').trim()
  if (full === '') {
    return {
      text: `未命名任务 · ${runId.slice(-6)}`,
      title: `本轮没有记录目标（run ${runId}）`,
      source: 'fallback',
    }
  }
  const chars = Array.from(full)
  if (chars.length <= GOAL_TITLE_MAX) return { text: full, title: full, source: 'goal' }
  return { text: truncateCodePoints(full, GOAL_TITLE_MAX), title: full, source: 'goal' }
}

/* ───────────── r21：需求修订（同一个 runId 内并入） ───────────── */

/**
 * 宿主追加段落的标题格式：`## 需求修订（YYYY-MM-DD HH:mm）`。
 *
 * 与 `src/host/plan/plan.ts#revisePlan` 的落盘格式**逐字对应**；客户端只做切分，
 * 不重写标题、不重排时间 —— 用户原文（含换行）原样保留。
 */
const REVISION_HEADING = /^## 需求修订（([^）\n]*)）[ \t]*$/gm

export interface PlanGoalSectionView {
  key: string
  /** true = 需求修订追加段（不是原目标）。 */
  revision: boolean
  heading: string
  /** 段正文：用户原文，保留换行。 */
  body: string
}

/** run 头的「目标 + 追加需求」视图（r21）。 */
export interface PlanGoalView {
  sections: PlanGoalSectionView[]
  /** `本次运行已被修订 N 次`；没有修订史时不出。 */
  revisionCountText?: string
  /** `已并入 <runId>`：目标里确实出现了修订段/修订史时才有。 */
  mergedText?: string
  /** 最近一次修订的说明（`changeSummary` + 时刻）；只有修订史能给出。 */
  latestRevisionText?: string
}

/**
 * 目标全文 → 分段视图（r21）。
 *
 * 输入是宿主下发的 `PanelSnapshot.goal`（原目标 + 逐次追加的「## 需求修订（…）」段）
 * 与 `PanelSnapshot.revisions`。函数是纯的：
 *  - 没有目标、也没有修订史 → `null`（run 头整块不渲染，不占位）；
 *  - `goal` 里没有修订标题 → 只有「原始目标」一段；
 *  - 修订段与修订史**同一份用户原文**，只切分、不改写、不补时刻。
 */
export function planGoalOf(
  goal: string | undefined,
  revisions: readonly PlanRevision[] | undefined,
  runId: string,
): PlanGoalView | null {
  const text = (goal ?? '').trim()
  const history = Array.isArray(revisions) ? revisions : []
  if (text === '' && history.length === 0) return null

  const headings = [...text.matchAll(REVISION_HEADING)]
  const sections: PlanGoalSectionView[] = []
  if (headings.length === 0) {
    if (text !== '') {
      sections.push({ key: 'goal-origin', revision: false, heading: '原始目标', body: text })
    }
  } else {
    const firstIndex = headings[0].index ?? 0
    const origin = text.slice(0, firstIndex).trim()
    if (origin !== '') {
      sections.push({ key: 'goal-origin', revision: false, heading: '原始目标', body: origin })
    }
    headings.forEach((heading, index) => {
      const start = (heading.index ?? 0) + heading[0].length
      const end = index + 1 < headings.length ? (headings[index + 1].index ?? text.length) : text.length
      const body = text.slice(start, end).trim()
      sections.push({
        key: `goal-revision-${index + 1}`,
        revision: true,
        heading: `需求修订（${heading[1]}）`,
        body,
      })
    })
  }

  const view: PlanGoalView = { sections }
  const hasRevisionSection = sections.some((section) => section.revision)
  if (history.length > 0) {
    view.revisionCountText = `本次运行已被修订 ${history.length} 次`
    const latest = history[history.length - 1]
    const summary = (latest.changeSummary ?? '').trim()
    view.latestRevisionText =
      summary === ''
        ? `最近一次修订于 ${formatStamp(latest.at)}`
        : `最近修订 ${formatStamp(latest.at)}：${summary}`
  }
  if (history.length > 0 || hasRevisionSection) view.mergedText = `已并入 ${runId}`
  return view
}

/* ───────────── 项目库分栏宽度 ───────────── */

/** 项目列表列宽（r14 DESIGN §3）：默认 220，夹在 160–360（再窄放不下项目名，再宽挤掉详情）。 */
export const LIB_LIST_DEFAULT = 220
export const LIB_LIST_MIN = 160
export const LIB_LIST_MAX = 360

/** 任意输入 → 合法列宽；非数字（NaN/Infinity）回默认值，不做 `Math.min(undefined)` 这种 NaN 传染。 */
export function clampListWidth(width: number): number {
  if (!Number.isFinite(width)) return LIB_LIST_DEFAULT
  return Math.min(LIB_LIST_MAX, Math.max(LIB_LIST_MIN, Math.round(width)))
}

/** 拖动增量 → 新列宽（先归一再夹取，避免从 NaN 起点一路 NaN）。 */
export function nextListWidth(current: number, deltaPx: number): number {
  const base = clampListWidth(current)
  const delta = Number.isFinite(deltaPx) ? deltaPx : 0
  return clampListWidth(base + delta)
}

/* ───────────── 流转图 ───────────── */

/**
 * r70 时间线布局：任务节点宽（px）。旧列布局的几何值保留不变。
 */
export const FLOW_NODE_WIDTH = 180
/** r70 时间线布局：任务节点高（px，与旧布局一致）。 */
export const FLOW_NODE_HEIGHT = 64
/** r70 时间线布局：同泳道内相邻子行的垂直步进（px）。 */
export const FLOW_ROW_STEP = 80
/** r70 时间线布局：画布外留白、泳道带左缘、内容右留白（px）。 */
export const FLOW_PADDING = 12
/** r70 时间线布局：第一条泳道的 top（px）。 */
export const FLOW_NODE_TOP = 54
/** r70 时间线布局：时间轴上带 top（= 固定区盒子 top）。 */
export const FLOW_AXIS_TOP = 12
/** r70 时间线布局：时间轴上带高度（px）。 */
export const FLOW_AXIS_HEIGHT = 32
/** r70 时间线布局：泳道头宽（px）。 */
export const FLOW_LANE_HEAD_WIDTH = 128
/** r70 时间线布局：泳道头高（px）。 */
export const FLOW_LANE_HEAD_HEIGHT = 32
/** r70 时间线布局：泳道头 ↔ 固定区 ↔ 时间区之间的间距（px）。r71 起由 8 提到 32。 */
export const FLOW_ZONE_GAP = 32
/** r71 时间线布局：同一子行内相邻任务节点之间的最小横向间隙（px）。 */
export const FLOW_NODE_GAP_X = 32
/** r70 时间线布局：固定区盒宽 = 节点 180 + 左右各 8。 */
export const FLOW_BACKLOG_WIDTH = 196
/** r70 时间线布局：固定区盒内左右内边距（px）。 */
export const FLOW_BACKLOG_PAD = 8
/** 正交折线的弯角半径（px）。 */
export const FLOW_EDGE_RADIUS = 8
/**
 * r70 时间线布局遗留值：依赖边竖移通道相对节点左/右缘的偏移（px）。
 * r71 起走线不再用它，仅为既有导入保留导出。
 */
export const FLOW_EDGE_CHANNEL_OFFSET = 10
/** r71 依赖边自由走廊左界 = padding + 泳道头宽 + 半间距（156px），不压泳道头。 */
export const FLOW_EDGE_CHANNEL_MIN_X = FLOW_PADDING + FLOW_LANE_HEAD_WIDTH + FLOW_ZONE_GAP / 2
/** r71 依赖边：源节点出口水平短线长度（px）。 */
export const FLOW_EDGE_SOURCE_STUB = 8
/** r71 依赖边：进入目标节点前的水平短线长度（px）。 */
export const FLOW_EDGE_TARGET_STUB = 24
/** r71 依赖边：箭头尖端与目标节点边框的间隙（px）。 */
export const FLOW_EDGE_TIP_GAP = 8
/** r71 依赖边：横向轨相对节点顶的偏移（= 节点高 64 + 行间隙 8，px）。 */
export const FLOW_EDGE_RAIL_OFFSET = FLOW_NODE_HEIGHT + 8
/** r71 空白压缩：相邻事件点间无任务覆盖且间隔严格大于该值才压缩（3 小时）。 */
export const FLOW_GAP_THRESHOLD_MS = 10_800_000
/** r71 空白压缩：每个压缩空档在时间轴上的固定宽度（px）。 */
export const FLOW_GAP_WIDTH = 96
/** r71 空白压缩：刻度离压缩带边界的禁入距离（px）。 */
export const FLOW_TICK_GAP_CLEARANCE = 16
/** r70 时间线布局：每个 nice 刻度间隔占的像素宽。 */
export const FLOW_TICK_SPACING = 112
/** r70 时间线布局：时间区最小绘制宽（px）。 */
export const FLOW_TIMELINE_MIN_WIDTH = 320
/** r70 时间线布局：刻度数目标下限（极短/无对齐点的域允许 1 个，见 tickPlan 注释）。 */
export const FLOW_TICK_TARGET_MIN = 2
/** r70 时间线布局：刻度数硬上限。 */
export const FLOW_TICK_TARGET_MAX = 10
/**
 * r70 时间线布局：nice 刻度步长候选（epoch 对齐，升序）：
 * 10s/30s/1m/2m/5m/10m/15m/30m/1h/2h/3h/6h/12h/24h。
 */
export const FLOW_TICK_STEPS_MS: readonly number[] = [
  10_000, 30_000, 60_000, 120_000, 300_000, 600_000, 900_000, 1_800_000, 3_600_000, 7_200_000, 10_800_000,
  21_600_000, 43_200_000, 86_400_000,
]

/** 缺角色名时的兜底文案（旧 run 的 `TaskDetailView.roleName` 恒有，这里只防脏数据）。 */
export const FLOW_ROLE_FALLBACK = '角色未记录'

/**
 * @deprecated r70 起改为时间轴布局，不再按固定列距排角色；仅为既有导入保留导出值。
 */
export const FLOW_COLUMN_STEP = 208
/**
 * @deprecated r70 起时间轴上带改为 `FLOW_AXIS_TOP`；仅为既有导入保留导出值。
 */
export const FLOW_STAGE_TOP = 12
/**
 * @deprecated r70 起泳道头高改为 `FLOW_LANE_HEAD_HEIGHT`；仅为既有导入保留导出值。
 */
export const FLOW_STAGE_HEIGHT = 32
/**
 * @deprecated r70 起不再绘制旧列间箭头（`stageLinks` 恒为空）；仅为既有导入保留导出值。
 */
export const FLOW_STAGE_LINK_Y = 28
/**
 * @deprecated r70 起不再绘制旧列间箭头；仅为既有导入保留导出值。
 */
export const FLOW_STAGE_LINK_INSET = 4
/**
 * @deprecated r70 起同泳道回绕使用 `FLOW_EDGE_CHANNEL_OFFSET`；仅为既有导入保留导出值。
 */
export const FLOW_WRAP_LANE_OFFSET = 10
/**
 * @deprecated r70 起 v1 不做多条边通道分散；仅为既有导入保留导出值。
 */
export const FLOW_EDGE_LANE_GAP = 6

export interface FlowNodeCellView {
  tokenText: string
  durationText: string
  /** 角色名：r16 只用于 title/aria，不再渲染进节点第一行（第一行是 tN + 标题 + 状态）。 */
  roleText: string
  /** 节点第一行的任务简述（给人看的名字，不是任务 id）。 */
  taskTitle: string
  /** 第二行的整串（`1.20K · 3 分 12 秒`），超宽时 CSS 加 ellipsis。 */
  text: string
  title: string
  label: string
  /** 状态中文（唯一词表 `statusBadge().text`，不另造第二套）。 */
  statusText: string
  /** 状态胶囊的 tone（`data-tone` 上色）。 */
  tone: BadgeTone
}

/** r71：节点与泳道头共用的角色显示名（唯一来源：roleName → roleId → 兜底）。 */
export function flowRoleNameOf(node: Pick<FlowNodeView, 'roleId' | 'roleName'>): string {
  return (node.roleName ?? '').trim() || (node.roleId ?? '').trim() || FLOW_ROLE_FALLBACK
}

export function flowNodeViewOf(node: FlowNodeView): FlowNodeCellView {
  // r19：token 一律给宿主文本（已带 K/M/B 单位、两位小数），客户端不重算、不截断；
  // r13 曾在这里超过 7 位换紧凑写法，单位化后最长 7 字符（`999.99K`），该分支已无必要。
  const full = tokenTextOf(node.usage)
  const durationText = durationTextOf(node.duration)
  const roleText = flowRoleNameOf(node)
  // r16：状态词与 tone 只从 statusBadge 取（13 态一张表），组件不再自己映射。
  const status = statusBadge(node.status)
  // r17：token 不可得时把原因带进 title/label（用户问「这些不可得是怎么回事儿」，
  // 节点上只写「token 不可得」看不出缘由；RunHeader / RoleCard / TaskTable 三处
  // 的 title 早已带 reason，这里补齐流程卡片）。可得到数字时保持原串，不加后缀。
  const tokenNote = node.usage !== undefined && node.usage.source === 'provider' ? '' : `（${tokenTitleOf(node.usage)}）`
  return {
    tokenText: full,
    durationText,
    roleText,
    taskTitle: node.title,
    text: `${full} · ${durationText}`,
    statusText: status.text,
    tone: status.tone,
    title: `${node.id} ${node.title} · 角色 ${roleText} · token ${full}${tokenNote} · 用时 ${durationText}`,
    label: `${node.id}：${node.title}，角色 ${roleText}，${status.text}，token ${full}${tokenNote}，用时 ${durationText}`,
  }
}

/** r16 AC-16：角色卡 refs 行的单枚 chip（`tN` + 状态彩点）。 */
export interface RoleTaskRefView {
  id: string
  status: TaskStatus
  tone: BadgeTone
  text: string
  title: string
  label: string
}

/**
 * 角色任务引用 → chip 视图（唯一派生点，RoleCard 只渲染）。
 *
 * 文案只写 `tN`，状态中文只取 `statusBadge().text`（`done` = 「已通过」），
 * 不另造「已完成/未开始」第二套词；彩点颜色由 `tone` 决定，与角色卡状态点同族。
 */
export function roleTaskRefViewOf(ref: RoleTaskRef): RoleTaskRefView {
  const badge = statusBadge(ref.status)
  const text = `${ref.id} · ${badge.text}`
  return {
    id: ref.id,
    status: ref.status,
    tone: badge.tone,
    text: ref.id,
    title: text,
    label: text,
  }
}

/** r70 时间线布局：节点所处的横向分区（时间轴 / 左侧未开始·无时间固定区）。 */
export type FlowZone = 'timeline' | 'backlog'

/** r70 时间线布局：刻度标签相对刻度 x 的对齐方式（首刻度 start、末刻度 end，其余 center）。 */
export type FlowTickAlign = 'start' | 'center' | 'end'

/** r70 时间线布局：一个任务节点的位置。`column` 是旧字段兼容别名（= `laneIndex`，泳道索引）。 */
export interface FlowLayoutNode {
  node: FlowNodeView
  cell: FlowNodeCellView
  x: number
  y: number
  /** 角色泳道索引（兼容旧 FlowCanvas 的 `column` 字段；= `laneIndex`）。 */
  column: number
  /** 角色泳道索引（r70 名称）。 */
  laneIndex: number
  /** 泳道内子行，0 起（时间行与固定区行共用同一坐标系）。 */
  row: number
  /** r70：时间轴节点 `timeline` 或左侧固定区 `backlog`。 */
  zone: FlowZone
}

/** r70 时间线布局：一条依赖边的正交圆角 SVG path。 */
export interface FlowLayoutEdge {
  key: string
  d: string
  upstreamDone: boolean
}

/**
 * r70 时间线布局：一个角色泳道的几何（`key = roleId ?? roleName ?? FLOW_ROLE_FALLBACK`）。
 * `y` 是第 0 行节点顶（绝对坐标），`rows` 含时间行与固定区行。
 */
export interface FlowLaneView {
  key: string
  index: number
  roleId?: string
  name: string
  count: number
  x: number
  y: number
  height: number
  rows: number
  headY: number
}

/**
 * r70 时间线布局：刻度视图（`at` 的本地时区 `HH:mm` 标签与完整日期 title）。
 */
export interface FlowTickView {
  at: number
  label: string
  title: string
  x: number
  align: FlowTickAlign
}

/** r71 空白压缩：时间轴分段映射（一段按比例、一个压缩空档固定宽；x/width 为绝对视口 px）。 */
export interface FlowTimeSegment {
  from: number
  to: number
  x: number
  width: number
  kind: 'linear' | 'gap'
}

/** r71 空白压缩：压缩空档的绘制数据（label 如 `⋯ 间隔 3 小时`，title 给完整起止）。 */
export interface FlowGapView {
  from: number
  to: number
  durationMs: number
  x: number
  width: number
  label: string
  title: string
}

/** r70 时间线布局：时间轴上带（x/width 为绘图区绝对坐标；无带时刻任务时整条为 null）。 */
export interface FlowAxisView {
  x: number
  y: number
  width: number
  height: number
  from: number
  to: number
  stepMs: number
  ticks: FlowTickView[]
  /** r71：分段 x 映射（按时间顺序；无压缩时为一整段 linear）。 */
  segments: FlowTimeSegment[]
  /** r71：压缩空档（时间序；无压缩时为 []）。 */
  gaps: FlowGapView[]
}

/** r70 时间线布局：左侧「未开始 / 无时间记录」固定区盒子（无固定区任务时为 null）。 */
export interface FlowBacklogView {
  x: number
  y: number
  width: number
  height: number
  count: number
}

/**
 * r16 兼容的旧角色列视图类型：r70 起语义改为**角色泳道**（`stages` 与 `lanes` 一一对应，
 * 供尚未迁移的 FlowCanvas 渲染；`x/y` 是泳道头位置，`width/height` 是泳道带 bounds）。
 *
 * @deprecated 新代码请使用 `FlowLaneView`（`layout.lanes`）。
 */
export interface FlowStageView {
  key: string
  index: number
  roleId?: string
  name: string
  count: number
  x: number
  y: number
  width: number
  height: number
  rows: number
  headY: number
  laneIndex: number
  allDone: boolean
}

/** r16 兼容的旧列间箭头类型：r70 起 `stageLinks` 恒为空数组。 */
export interface FlowStageLinkView {
  key: string
  from: number
  to: number
  d: string
  upstreamDone: boolean
}

/**
 * r70 时间线布局结果。
 *
 * - `lanes` / `axis` / `backlog` 是新契约；`stages` 是泳道的旧兼容别名（语义=角色泳道），
 *   `stageLinks` 恒为 `[]`，`ticks` 是 `axis?.ticks ?? []` 的便捷别名；
 * - 空计划（无节点）一律 `width=height=24`，`lanes=[]`、`axis=null`、`backlog=null`。
 */
export interface FlowLayout {
  width: number
  height: number
  nodes: FlowLayoutNode[]
  edges: FlowLayoutEdge[]
  lanes: FlowLaneView[]
  axis: FlowAxisView | null
  backlog: FlowBacklogView | null
  ticks: FlowTickView[]
  /** 兼容别名：与 `lanes` 一一对应的角色泳道视图。 */
  stages: FlowStageView[]
  /** 兼容字段：r70 起恒为空数组。 */
  stageLinks: FlowStageLinkView[]
}

type FlowPoint = readonly [number, number]

/** 坐标统一保留两位小数（r70 §10.5）。 */
function round2(value: number): number {
  return Math.round(value * 100) / 100
}

/**
 * 正交折线 → 圆角 SVG path。
 *
 * 只处理轴对齐折线：相邻两点重合的去掉，三点共线的中间点去掉；弯角用二次贝塞尔
 * 收弧，半径按相邻两段长度的一半夹取（短段不会被画出负半径），坐标全部先过
 * `Number.isFinite`，脏输入得到一个空串而不是 `NaN` 路径。
 */
function orthoEdgePath(points: readonly FlowPoint[]): string {
  const deduped: FlowPoint[] = []
  for (const point of points) {
    const x = point[0]
    const y = point[1]
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    const last = deduped[deduped.length - 1]
    if (last !== undefined && last[0] === x && last[1] === y) continue
    deduped.push([x, y])
  }
  const pts: FlowPoint[] = []
  for (let i = 0; i < deduped.length; i += 1) {
    const cur = deduped[i]!
    const prev = pts[pts.length - 1]
    const next = deduped[i + 1]
    if (prev !== undefined && next !== undefined) {
      const collinear =
        (prev[1] === cur[1] && cur[1] === next[1]) || (prev[0] === cur[0] && cur[0] === next[0])
      if (collinear) continue
    }
    pts.push(cur)
  }
  const first = pts[0]
  if (first === undefined) return ''
  let d = `M ${first[0]} ${first[1]}`
  for (let i = 1; i < pts.length; i += 1) {
    const prev = pts[i - 1]!
    const cur = pts[i]!
    const next = pts[i + 1]
    if (next === undefined) {
      d += ` L ${cur[0]} ${cur[1]}`
      continue
    }
    const inLen = Math.abs(cur[0] - prev[0]) + Math.abs(cur[1] - prev[1])
    const outLen = Math.abs(next[0] - cur[0]) + Math.abs(next[1] - cur[1])
    const corner = Math.min(FLOW_EDGE_RADIUS, inLen / 2, outLen / 2)
    if (!(corner > 0)) {
      d += ` L ${cur[0]} ${cur[1]}`
      continue
    }
    const inX = cur[0] - Math.sign(cur[0] - prev[0]) * corner
    const inY = cur[1] - Math.sign(cur[1] - prev[1]) * corner
    const outX = cur[0] + Math.sign(next[0] - cur[0]) * corner
    const outY = cur[1] + Math.sign(next[1] - cur[1]) * corner
    d += ` L ${inX} ${inY} Q ${cur[0]} ${cur[1]} ${outX} ${outY}`
  }
  return d
}

/** r70：任务是否有可用开始时刻（`DurationCell` 语义：有限、非负；0 合法）。只看 `startAt`，不看 `state`。 */
function flowStartOf(node: FlowNodeView): number | null {
  const start = node.duration.startAt
  return usableNumber(start) ? start : null
}

/**
 * r70：任务结束时刻（epoch ms）。`endAt` 可用且不早于开始时才采用，否则 `start + ms`；
 * 结束不早于开始。布局绝不读时钟 —— `running` 没有结束时刻时也走 `startAt + ms`。
 */
function flowEndOf(node: FlowNodeView, start: number): number {
  const { endAt, ms } = node.duration
  const end = usableNumber(endAt) && endAt >= start ? endAt : start + (usableNumber(ms) ? ms : 0)
  return Math.max(end, start)
}

interface FlowTickRange {
  first: number
  last: number
  n: number
}

/** r70：在 `[t0, t1]` 内取 `step` 的 epoch 对齐点（首、尾、个数）；无对齐点返回 null。 */
function flowTickRange(t0: number, t1: number, step: number): FlowTickRange | null {
  // epoch ms 是整数；除以大整数时的浮点误差用极小 epsilon 抵消，避免刚好对齐的点被挤到下一格。
  const first =
    Math.ceil(t0 / step - 1e-9) * step + 0
  const last =
    Math.floor(t1 / step + 1e-9) * step + 0
  if (last < first) return null
  return { first, last, n: Math.floor((last - first) / step + 1e-9) + 1 }
}

interface FlowTickPlan {
  stepMs: number
  ats: number[]
}

/**
 * r70 时间刻度规划（§2.5）：目标 2–10 个刻度、刻度落在 nice 步长的整数倍（epoch 对齐）。
 *
 * A. 升序找第一个对齐出 2–10 个刻度的最小步长；
 * B. 没有任何步长能对齐出 2–10 个时，接受「只能对齐出 1 个」的最小步长；
 * C. 24h 仍超过 10 个：用最大步长抽稀（stride = ceil(n/10)，结果 ≤10）；
 * D. 域内没有任何对齐点：只给起点 1 个刻度（不补假刻度、不读时钟）。
 * 已知例外（不视为 bug）：极短跨度可能只对齐出 1 个刻度，或域内无对齐点只剩起点 1 个，
 * 两种情况都不可能超过 10 个。
 */
function flowTickPlan(t0: number, t1: number): FlowTickPlan {
  for (const step of FLOW_TICK_STEPS_MS) {
    const range = flowTickRange(t0, t1, step)
    if (
      range !== null &&
      range.n >= FLOW_TICK_TARGET_MIN &&
      range.n <= FLOW_TICK_TARGET_MAX
    ) {
      const ats: number[] = []
      for (let i = 0; i < range.n; i += 1) ats.push(range.first + i * step)
      return { stepMs: step, ats }
    }
  }
  for (const step of FLOW_TICK_STEPS_MS) {
    const range = flowTickRange(t0, t1, step)
    if (range !== null && range.n === 1) return { stepMs: step, ats: [range.first] }
  }
  for (let i = FLOW_TICK_STEPS_MS.length - 1; i >= 0; i -= 1) {
    const step = FLOW_TICK_STEPS_MS[i]!
    const range = flowTickRange(t0, t1, step)
    if (range !== null && range.n > FLOW_TICK_TARGET_MAX) {
      const stride = Math.ceil(range.n / FLOW_TICK_TARGET_MAX)
      const ats: number[] = []
      for (let at = range.first; at <= range.last; at += step * stride) ats.push(at)
      return { stepMs: step, ats }
    }
  }
  return { stepMs: FLOW_TICK_STEPS_MS[0]!, ats: [t0] }
}

/** r70：两位补零。 */
function flowPad2(value: number): string {
  return value < 10 ? `0${value}` : String(value)
}

/** r70：一个刻度的视图 —— 标签 `HH:mm`、title `YYYY-MM-DD HH:mm` 均为本地时区（唯一时区相关处）。 */
function flowTickViewOf(at: number, x: number, align: FlowTickAlign): FlowTickView {
  const date = new Date(at)
  const hh = flowPad2(date.getHours())
  const mm = flowPad2(date.getMinutes())
  return {
    at,
    label: `${hh}:${mm}`,
    title: `${date.getFullYear()}-${flowPad2(date.getMonth() + 1)}-${flowPad2(date.getDate())} ${hh}:${mm}`,
    x,
    align,
  }
}

/** r71：压缩空档的中文时长文案（如 `3 小时`、`3 小时 5 分钟`、`1 天 2 小时`）。 */
export function flowGapDurationLabel(durationMs: number): string {
  const totalMin = Math.max(1, Math.round(durationMs / 60_000))
  const days = Math.floor(totalMin / 1440)
  const hours = Math.floor((totalMin % 1440) / 60)
  const mins = totalMin % 60
  if (days > 0) return `${days} 天${hours > 0 ? ` ${hours} 小时` : ''}`
  if (hours > 0) return `${hours} 小时${mins > 0 ? ` ${mins} 分钟` : ''}`
  return `${mins} 分钟`
}

/**
 * r71：分段 x 映射 —— 时间 → 绝对视口 x（端点钳位；二分找最后一个 from ≤ at 的段）。
 * 跳过压缩带后的线性比例尺由段自身表达；at 恰为段边界时返回下一段起点（连续相接）。
 */
export function flowXOfTime(at: number, segments: readonly FlowTimeSegment[]): number {
  const first = segments[0]
  const last = segments[segments.length - 1]
  if (first === undefined || last === undefined) return 0
  if (at <= first.from) return first.x
  if (at >= last.to) return round2(last.x + last.width)
  let lo = 0
  let hi = segments.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (segments[mid]!.from <= at) lo = mid
    else hi = mid - 1
  }
  const s = segments[lo]!
  return round2(s.x + ((at - s.from) / (s.to - s.from)) * s.width)
}

/**
 * r71：两个已定位节点之间的依赖边折点（自由走廊路由）。`a` = 上游，`b` = 下游。
 * 自环/缺失端点由调用方过滤；非有限坐标返回 `[]`（不渲染）。路线：
 * 源侧出口 → 源 stub（+8）→ 源行横向轨（y+72）→ 自由走廊（不在任何节点卡片 x 范围内）
 * → 目标行横向轨 → 目标 stub（24）→ 目标入口边 → 箭头尖端（距目标卡 8px）。返回点统一 round2。
 */
function flowEdgePointsOf(
  a: FlowLayoutNode,
  b: FlowLayoutNode,
  nodes: readonly FlowLayoutNode[],
  totalWidth: number,
): FlowPoint[] {
  if (
    !Number.isFinite(a.x) ||
    !Number.isFinite(a.y) ||
    !Number.isFinite(b.x) ||
    !Number.isFinite(b.y)
  ) {
    return []
  }
  const AX = round2(a.x)
  const AY = round2(a.y)
  const BX = round2(b.x)
  const BY = round2(b.y)
  const rightA = round2(AX + FLOW_NODE_WIDTH)
  const rightB = round2(BX + FLOW_NODE_WIDTH)
  const cyA = round2(AY + FLOW_NODE_HEIGHT / 2)
  const cyB = round2(BY + FLOW_NODE_HEIGHT / 2)
  const targetOnRight = BX >= rightA
  const targetOnLeft = round2(BX + FLOW_NODE_WIDTH) <= AX
  const enterLeft = targetOnRight
  const exitRight = !targetOnLeft
  const srcAnchorX = round2(exitRight ? rightA : AX)
  const srcStubX = round2(exitRight ? rightA + FLOW_EDGE_SOURCE_STUB : AX - FLOW_EDGE_SOURCE_STUB)
  const dstStubX = round2(
    enterLeft ? BX - FLOW_EDGE_TARGET_STUB : rightB + FLOW_EDGE_TARGET_STUB,
  )
  const dstTipX = round2(enterLeft ? BX - FLOW_EDGE_TIP_GAP : rightB + FLOW_EDGE_TIP_GAP)
  const railA = round2(AY + FLOW_EDGE_RAIL_OFFSET)
  const railB = round2(BY + FLOW_EDGE_RAIL_OFFSET)

  // 走廊候选：所有卡片 x 区间在 [156, width-4] 上的自由空隙中点 + 两个边界。
  const minX = FLOW_EDGE_CHANNEL_MIN_X
  const maxX = round2(totalWidth - 4)
  const cardSpans: Array<readonly [number, number]> = []
  for (const n of nodes) {
    if (!Number.isFinite(n.x)) continue
    const x0 = round2(n.x)
    const x1 = round2(n.x + FLOW_NODE_WIDTH)
    if (x1 > minX && x0 < maxX) cardSpans.push([Math.max(x0, minX), Math.min(x1, maxX)])
  }
  cardSpans.sort((p, q) => p[0] - q[0] || p[1] - q[1])
  const freeGaps: Array<readonly [number, number]> = []
  let cursor = minX
  for (const [x0, x1] of cardSpans) {
    if (x0 - cursor >= 4) freeGaps.push([cursor, x0])
    if (x1 > cursor) cursor = x1
  }
  if (maxX - cursor >= 4) freeGaps.push([cursor, maxX])
  const candidates: number[] = []
  for (const [x0, x1] of freeGaps) {
    const mid = Math.round((x0 + x1) / 2)
    if (mid >= x0 && mid <= x1) candidates.push(mid)
  }
  if (minX <= maxX) {
    candidates.push(minX)
    candidates.push(maxX)
  }
  const reach = exitRight
    ? candidates.filter((x) => x >= Math.max(srcStubX, dstStubX)).sort((p, q) => p - q)[0]
    : candidates.filter((x) => x <= Math.min(srcStubX, dstStubX)).sort((p, q) => q - p)[0]
  const corridor = reach ?? (exitRight ? maxX : minX)

  return [
    [srcAnchorX, cyA],
    [srcStubX, cyA],
    [srcStubX, railA],
    [corridor, railA],
    [corridor, railB],
    [dstStubX, railB],
    [dstStubX, cyB],
    [dstTipX, cyB],
  ]
}

/**
 * 流转图布局（r70：横向时间轴 × 纵向角色泳道 —— 唯一派生点）。
 *
 * - 角色泳道：按 `roleId ?? roleName ?? FLOW_ROLE_FALLBACK` 背书，首次出现顺序 = 泳道顺序；
 *   `roleId` 取该泳道第一个节点的值；展示名 `(roleName ?? '').trim() || roleId || 兜底`。
 * - x 映射：只看 `duration.startAt` 是否可用（有限且 ≥0，不看 `state`）；时间域
 *   `t0 = min(startAt)`、`t1 = max(结束)`，结束 = `endAt`（≥开始）否则 `start + ms`，
 *   `running` 不读时钟；零跨度视作 1 分钟、`plotWidth ≥ 320`。
 * - y 映射：按角色泳道（首次出现顺序稳定）；同泳道内按开始时间升序（同刻按结束、再按
 *   计划序）贪心放最小子行，要求「像素右缘 + 32 ≤ x 且前任务结束 ≤ 开始时刻」。
 * - 无 `startAt`：进左侧「未开始 / 无时间记录」固定区，按泳道 + 计划序每任务占一行。
 * - 空白压缩（r71）：事件点把域切成区间，无任务覆盖且 > `FLOW_GAP_THRESHOLD_MS` 的区间
 *   固定 `FLOW_GAP_WIDTH`，其余按 `linearWidth / T_lin` 比例映射；`axis.segments` 给分段
 *   映射，`axis.gaps` 给断轴标记数据；节点 x 用 `flowXOfTime(start, segments)`。
 * - 刻度：`axis.ticks` 为 epoch 对齐的 nice 步长，目标 2–10 个（硬上限 10）；标签 `HH:mm`
 *   （本地时区，唯一时区相关处），title `YYYY-MM-DD HH:mm`；无带时刻任务时 `axis = null`；
 *   落在压缩带内或带边 ±16px 的刻度剔除。
 * - 依赖边：正交圆角折线，自由走廊路由（源 stub 8、目标 stub 24、tip gap 8、轨 y+72）；
 *   自环/缺失端点跳过，环各自独立布线，不产生 NaN。
 * - 兼容：`stages` 与 `lanes` 一一对应（旧 FlowCanvas 不迁移也能编译渲染），`stageLinks`
 *   恒为 `[]`；`FlowLayoutNode.column` 是 `laneIndex` 的旧名。空计划（无节点）为 24×24。
 *
 * 纯函数：只读输入 `flow`，不读时钟/随机数/浏览器全局；同一输入两次调用 deepEqual 相同。
 */
export function flowLayoutOf(flow: FlowView): FlowLayout {
  // 0. 空计划：最小 24×24（= 两侧 padding），无泳道/轴/固定区/边。
  if (flow.nodes.length === 0) {
    return {
      width: FLOW_PADDING * 2,
      height: FLOW_PADDING * 2,
      nodes: [],
      edges: [],
      lanes: [],
      axis: null,
      backlog: null,
      ticks: [],
      stages: [],
      stageLinks: [],
    }
  }

  interface FlowLaneDraft {
    key: string
    index: number
    roleId?: string
    name: string
    count: number
    allDone: boolean
    /** 有时刻任务（计划下标，计划序）。 */
    timed: number[]
    /** 无 startAt 任务（计划下标，计划序）。 */
    backlog: number[]
  }

  // 1. 角色泳道：key 与展示名分离（同 roleName 不同 roleId 不能合并）；首次出现顺序 = 泳道顺序。
  const draftLanes: FlowLaneDraft[] = []
  const laneByKey = new Map<string, FlowLaneDraft>()
  flow.nodes.forEach((node, planIndex) => {
    const key = node.roleId ?? node.roleName ?? FLOW_ROLE_FALLBACK
    let lane = laneByKey.get(key)
    if (lane === undefined) {
      const draft: FlowLaneDraft = {
        key,
        index: draftLanes.length,
        name: flowRoleNameOf(node),
        count: 0,
        allDone: true,
        timed: [],
        backlog: [],
      }
      if (node.roleId !== undefined) draft.roleId = node.roleId
      draftLanes.push(draft)
      laneByKey.set(key, draft)
      lane = draft
    }
    lane.count += 1
    if (node.status !== 'done') lane.allDone = false
    const start = flowStartOf(node)
    if (start === null) lane.backlog.push(planIndex)
    else lane.timed.push(planIndex)
  })

  // 2. 时间域：t0 = min(startAt)、t1 = max(end)。结束 = endAt（≥开始）否则 start + ms；不读时钟。
  const starts = new Map<number, number>()
  const ends = new Map<number, number>()
  let t0 = Number.POSITIVE_INFINITY
  let t1 = Number.NEGATIVE_INFINITY
  let timedCount = 0
  flow.nodes.forEach((node, planIndex) => {
    const start = flowStartOf(node)
    if (start === null) return
    const end = flowEndOf(node, start)
    starts.set(planIndex, start)
    ends.set(planIndex, end)
    timedCount += 1
    if (start < t0) t0 = start
    if (end > t1) t1 = end
  })
  const hasTimeline = timedCount > 0
  if (hasTimeline && t1 <= t0) t1 = t0 + 60_000

  const backlogCount = draftLanes.reduce((sum, lane) => sum + lane.backlog.length, 0)
  const hasBacklog = backlogCount > 0
  // 无固定区 148 / 有固定区 352。
  const timeX0 =
    FLOW_PADDING +
    FLOW_LANE_HEAD_WIDTH +
    FLOW_ZONE_GAP +
    (hasBacklog ? FLOW_BACKLOG_WIDTH + FLOW_ZONE_GAP : 0)
  const backlogX = FLOW_PADDING + FLOW_LANE_HEAD_WIDTH + FLOW_ZONE_GAP

  // 3. 刻度规划与分段 x 投影（r71 空白压缩：无任务覆盖且 > 3h 的相邻事件区间固定 96px）。
  let tickPlan: FlowTickPlan | null = null
  let plotWidth = 0
  const segments: FlowTimeSegment[] = []
  const gaps: FlowGapView[] = []
  if (hasTimeline) {
    tickPlan = flowTickPlan(t0, t1)
    const rawEvents = [t0, t1, ...starts.values(), ...ends.values()]
      .filter((at) => Number.isFinite(at))
      .sort((p, q) => p - q)
    const events: number[] = []
    for (const at of rawEvents) {
      if (events.length === 0 || events[events.length - 1] !== at) events.push(at)
    }
    interface FlowInterval {
      from: number
      to: number
      durationMs: number
      gap: boolean
    }
    const intervals: FlowInterval[] = []
    let linearMs = 0
    let gapCount = 0
    for (let i = 0; i + 1 < events.length; i += 1) {
      const from = events[i]!
      const to = events[i + 1]!
      const durationMs = to - from
      if (!(durationMs > 0)) continue
      let covered = 0
      for (const [planIndex, start] of starts) {
        const end = ends.get(planIndex)!
        if (start <= from && end >= to) covered += 1
      }
      const gap = covered === 0 && durationMs > FLOW_GAP_THRESHOLD_MS
      intervals.push({ from, to, durationMs, gap })
      if (gap) gapCount += 1
      else linearMs += durationMs
    }
    const minLinearWidth = Math.max(0, FLOW_TIMELINE_MIN_WIDTH - gapCount * FLOW_GAP_WIDTH)
    const linearWidth = Math.max(
      minLinearWidth,
      linearMs > 0 ? Math.ceil((linearMs / tickPlan.stepMs) * FLOW_TICK_SPACING) : 0,
    )
    const scale = linearMs > 0 ? linearWidth / linearMs : 0
    plotWidth = linearWidth + gapCount * FLOW_GAP_WIDTH
    let unroundedX = timeX0
    for (const interval of intervals) {
      const width = interval.gap ? FLOW_GAP_WIDTH : interval.durationMs * scale
      const nextX = unroundedX + width
      const seg: FlowTimeSegment = {
        from: interval.from,
        to: interval.to,
        x: round2(unroundedX),
        width: round2(nextX - unroundedX),
        kind: interval.gap ? 'gap' : 'linear',
      }
      segments.push(seg)
      if (interval.gap) {
        const durationLabel = flowGapDurationLabel(interval.durationMs)
        gaps.push({
          from: interval.from,
          to: interval.to,
          durationMs: interval.durationMs,
          x: seg.x,
          width: seg.width,
          label: `⋯ 间隔 ${durationLabel}`,
          title: `已压缩的时间空档：${flowTickViewOf(interval.from, seg.x, 'start').title} → ${
            flowTickViewOf(interval.to, seg.x, 'start').title
          }，间隔 ${durationLabel}`,
        })
      }
      unroundedX = nextX
    }
  }
  const xOfTime = (at: number): number => flowXOfTime(at, segments)

  // 4. 同泳道子行堆叠：按计划序贪心放最小可行行（像素右缘 + 时间尾都不撞）。
  interface FlowPlacement {
    laneIndex: number
    row: number
    zone: FlowZone
    x: number
    y: number
  }
  const placements: FlowPlacement[] = new Array<FlowPlacement>(flow.nodes.length)
  interface FlowRow {
    right: number
    end: number
  }
  interface FlowLaneGeometry {
    key: string
    index: number
    roleId?: string
    name: string
    count: number
    x: number
    y: number
    height: number
    rows: number
    headY: number
    allDone: boolean
  }
  const geometries: FlowLaneGeometry[] = []
  let laneTop = FLOW_NODE_TOP

  for (const lane of draftLanes) {
    const rows: FlowRow[] = []
    // r71 ②：同泳道按开始时间升序（同刻按结束、再按计划序）贪心排行。
    const timedOrder = lane.timed.slice().sort((p, q) => {
      const startDiff = starts.get(p)! - starts.get(q)!
      if (startDiff !== 0) return startDiff
      const endDiff = ends.get(p)! - ends.get(q)!
      if (endDiff !== 0) return endDiff
      return p - q
    })
    for (const planIndex of timedOrder) {
      const start = starts.get(planIndex)!
      const end = ends.get(planIndex)!
      const x = xOfTime(start)
      let row = rows.findIndex(
        (occupied) => occupied.right + FLOW_NODE_GAP_X <= x && occupied.end <= start,
      )
      if (row < 0) {
        row = rows.length
        rows.push({ right: x + FLOW_NODE_WIDTH, end })
      } else {
        const occupied = rows[row]!
        occupied.right = x + FLOW_NODE_WIDTH
        occupied.end = Math.max(occupied.end, end)
      }
      placements[planIndex] = {
        laneIndex: lane.index,
        row,
        zone: 'timeline',
        x,
        y: laneTop + row * FLOW_ROW_STEP,
      }
    }
    // 固定区：按计划序每个任务占一行（row 从 0 起，与时间行共用同一坐标系）。
    lane.backlog.forEach((planIndex, row) => {
      placements[planIndex] = {
        laneIndex: lane.index,
        row,
        zone: 'backlog',
        x: backlogX + FLOW_BACKLOG_PAD,
        y: laneTop + row * FLOW_ROW_STEP,
      }
    })
    const laneRows = Math.max(1, rows.length, lane.backlog.length)
    // height = rows*80 - (80-64) = rows*80 - 16；headY 在泳道内垂直居中（整数）。
    const height = laneRows * FLOW_ROW_STEP - (FLOW_ROW_STEP - FLOW_NODE_HEIGHT)
    const headY = laneTop + (height - FLOW_LANE_HEAD_HEIGHT) / 2
    const geometry: FlowLaneGeometry = {
      key: lane.key,
      index: lane.index,
      name: lane.name,
      count: lane.count,
      x: FLOW_PADDING,
      y: laneTop,
      height,
      rows: laneRows,
      headY,
      allDone: lane.allDone,
    }
    if (lane.roleId !== undefined) geometry.roleId = lane.roleId
    geometries.push(geometry)
    laneTop += laneRows * FLOW_ROW_STEP
  }

  // 5. 画布尺寸：宽由时间跨度或无轴固定区决定；高由最后一条泳道底 + padding 决定。
  const lastGeometry = geometries[geometries.length - 1]
  const lanesBottom =
    lastGeometry !== undefined ? lastGeometry.y + lastGeometry.height : FLOW_NODE_TOP
  const height = lanesBottom + FLOW_PADDING
  const width = hasTimeline
    ? timeX0 + plotWidth + FLOW_NODE_WIDTH + FLOW_PADDING
    : backlogX + FLOW_BACKLOG_WIDTH + FLOW_PADDING

  // 6. 泳道视图（新契约 lanes + 旧兼容别名 stages，语义 = 角色泳道）。
  const lanes: FlowLaneView[] = geometries.map((geometry) => {
    const lane: FlowLaneView = {
      key: geometry.key,
      index: geometry.index,
      name: geometry.name,
      count: geometry.count,
      x: geometry.x,
      y: geometry.y,
      height: geometry.height,
      rows: geometry.rows,
      headY: geometry.headY,
    }
    if (geometry.roleId !== undefined) lane.roleId = geometry.roleId
    return lane
  })
  const stages: FlowStageView[] = geometries.map((geometry) => {
    const stage: FlowStageView = {
      key: geometry.key,
      index: geometry.index,
      name: geometry.name,
      count: geometry.count,
      x: geometry.x,
      y: geometry.headY,
      width: width - FLOW_PADDING * 2,
      height: geometry.height,
      rows: geometry.rows,
      headY: geometry.headY,
      laneIndex: geometry.index,
      allDone: geometry.allDone,
    }
    if (geometry.roleId !== undefined) stage.roleId = geometry.roleId
    return stage
  })

  // 7. 节点：保持计划序；column 是 laneIndex 的旧兼容别名，zone 区分时间轴/固定区。
  const nodes: FlowLayoutNode[] = flow.nodes.map((node, planIndex) => {
    const placement = placements[planIndex]!
    return {
      node,
      cell: flowNodeViewOf(node),
      x: placement.x,
      y: placement.y,
      column: placement.laneIndex,
      laneIndex: placement.laneIndex,
      row: placement.row,
      zone: placement.zone,
    }
  })

  // 8. 时间轴与刻度：无带时刻任务时 axis = null；label/title 是唯一与本地时区相关处。
  //    r71：剔除落在压缩带内或带左右 16px 禁入区的刻度；不足 2 个（原候选 >1）只留起点 t0。
  const axisTicks: FlowTickView[] = []
  let axis: FlowAxisView | null = null
  if (hasTimeline && tickPlan !== null) {
    const rawAts = tickPlan.ats
    let ats = rawAts.filter((at) => {
      for (const gap of gaps) {
        if (at > gap.from && at < gap.to) return false
        const x = flowXOfTime(at, segments)
        if (x >= gap.x - FLOW_TICK_GAP_CLEARANCE && x <= gap.x + gap.width + FLOW_TICK_GAP_CLEARANCE) {
          return false
        }
      }
      return true
    })
    if (ats.length > FLOW_TICK_TARGET_MAX) {
      const stride = Math.ceil(ats.length / FLOW_TICK_TARGET_MAX)
      ats = ats.filter((_, index) => index % stride === 0)
    }
    if (ats.length === 0 || (ats.length < FLOW_TICK_TARGET_MIN && rawAts.length > 1)) ats = [t0]
    ats.forEach((at, index) => {
      const align: FlowTickAlign =
        ats.length === 1 || index === 0 ? 'start' : index === ats.length - 1 ? 'end' : 'center'
      axisTicks.push(flowTickViewOf(at, xOfTime(at), align))
    })
    axis = {
      x: timeX0,
      y: FLOW_AXIS_TOP,
      width: plotWidth,
      height: FLOW_AXIS_HEIGHT,
      from: t0,
      to: t1,
      stepMs: tickPlan.stepMs,
      ticks: axisTicks,
      segments,
      gaps,
    }
  }
  const backlog: FlowBacklogView | null = hasBacklog
    ? {
        x: backlogX,
        y: FLOW_AXIS_TOP,
        width: FLOW_BACKLOG_WIDTH,
        height: height - FLOW_AXIS_TOP,
        count: backlogCount,
      }
    : null

  // 9. 依赖边：自由走廊路由（§4.5）；自环/缺失端点/非有限坐标一律跳过，不产生 NaN。
  const byId = new Map<string, FlowLayoutNode>()
  for (const entry of nodes) {
    if (!byId.has(entry.node.id)) byId.set(entry.node.id, entry)
  }
  const edges: FlowLayoutEdge[] = []
  for (const edge of flow.edges as readonly FlowEdgeView[]) {
    if (edge.from === edge.to) continue
    const from = byId.get(edge.from)
    const to = byId.get(edge.to)
    if (from === undefined || to === undefined) continue
    const d = orthoEdgePath(flowEdgePointsOf(from, to, nodes, width))
    if (d === '') continue
    edges.push({ key: `${edge.from}->${edge.to}`, d, upstreamDone: edge.upstreamDone })
  }

  return {
    width,
    height,
    nodes,
    edges,
    lanes,
    axis,
    backlog,
    ticks: axisTicks,
    stages,
    stageLinks: [],
  }
}

/* ───────────── 记忆行 ───────────── */

export interface MemoryRowView {
  key: string
  name: string
  title: string
  tokenText: string
  tokenTitle: string
  timeText: string
}

/** 记忆行：token 一律带 `≈`（估算口径），并解释它是按字符数推的、不是 provider 上报值。 */
export function memoryRowOf(item: MemoryItemView): MemoryRowView {
  const estimate = usableNumber(item.tokenEstimate) ? Math.round(item.tokenEstimate) : 0
  return {
    key: `${item.track}/${item.name}`,
    name: item.name,
    title: item.title || item.name,
    tokenText: `≈${groupDigits(String(estimate))} token`,
    tokenTitle: '按字符数估算（≈ 字符数 / 2），不是 provider 上报值',
    timeText: item.createdAt
      ? `建立 ${formatStamp(item.createdAt)} · 修改 ${formatStamp(item.updatedAt)}`
      : `修改 ${formatStamp(item.updatedAt)}`,
  }
}

/* ───────────── r23 记忆条目视图（面板记忆页；宿主解析，客户端只排版） ───────────── */

/**
 * 主题标题：与宿主目录的标题保持一致，仅用于展示。
 *
 * 注意：这里**不解析 md、不拼来源/时间/修正次数** —— 那些一律用宿主下发的
 * `MemoryEntryView.text / sourceText / stamp / revisions`，避免客户端与宿主各写一套格式。
 */
const MEMORY_TOPIC_LABELS: Record<string, string> = {
  conventions: '团队约定',
  architecture: '架构与契约',
  commands: '构建与门禁命令',
  pitfalls: '失败与教训',
  workflow: '流程与协作',
  ui: '界面与样式',
  host: '宿主集成',
  domain: '业务与项目',
}

/** 旧快照没有 `quotas` 时的兜底上限：与宿主 `PROJECT_MAX_FILES` / `PUBLIC_MAX_FILES` 同口径。 */
const MEMORY_DEFAULT_MAX_FILES: Record<MemoryTrack, number> = { project: 8, public: 6 }
/** 旧快照没有 `maxEntriesPerFile` 时的兜底上限（宿主 `ENTRIES_PER_FILE`）。 */
const MEMORY_DEFAULT_MAX_ENTRIES = 40

export type MemoryWarningTone = 'info' | 'warn' | 'danger'

export interface MemoryWarningView {
  key: string
  tone: MemoryWarningTone
  text: string
}

export interface MemoryQuotaRowView {
  track: MemoryTrack
  files: number
  maxFiles: number
  totalEntries: number
  maxEntriesPerFile: number
  /** 顶栏文案，例：`项目记忆 5/8 · 63 条`（中文由客户端拼，数字全部来自宿主）。 */
  text: string
  tone: 'ok' | 'warn' | 'danger'
  warnings: MemoryWarningView[]
  legacyFileCount: number
}

/**
 * 配额行：宿主只给数字，中文提示在这里单点拼。
 *
 * `quota` 缺省（旧快照）时用 `files` 的 canonical 计数兜底；**不猜**未下发的上限，
 * 只退回与宿主常量同口径的默认值，并在提示里明确这是「未下发」而不是真实统计。
 */
export function memoryQuotaRowOf(
  track: MemoryTrack,
  quota: MemoryQuotaView | undefined,
  files: readonly MemoryFileView[],
  legacyFileCount?: number,
): MemoryQuotaRowView {
  const canonical = files.filter((file) => file.track === track && file.canonical && !file.legacy)
  const fallbackFiles = canonical.length
  const fallbackEntries = canonical.reduce((sum, file) => sum + (usableNumber(file.active) ? file.active : 0), 0)
  const maxFiles = usableNumber(quota?.maxFiles) && quota.maxFiles > 0
    ? Math.round(quota.maxFiles)
    : MEMORY_DEFAULT_MAX_FILES[track]
  const count = usableNumber(quota?.files) ? Math.round(quota.files) : fallbackFiles
  const totalEntries = usableNumber(quota?.totalEntries) ? Math.round(quota.totalEntries) : fallbackEntries
  const maxEntriesPerFile = usableNumber(quota?.maxEntriesPerFile) && quota.maxEntriesPerFile > 0
    ? Math.round(quota.maxEntriesPerFile)
    : MEMORY_DEFAULT_MAX_ENTRIES
  const nearFiles = quota === undefined ? count >= maxFiles - 1 : quota.nearFiles === true
  const overFiles = quota === undefined ? count > maxFiles : quota.overFiles === true
  const nearFullFiles = Array.isArray(quota?.nearFullFiles) ? quota.nearFullFiles.filter((name) => typeof name === 'string') : []
  const fullFiles = Array.isArray(quota?.fullFiles) ? quota.fullFiles.filter((name) => typeof name === 'string') : []
  const legacy = usableNumber(legacyFileCount) ? Math.round(legacyFileCount) : 0

  const warnings: MemoryWarningView[] = []
  if (overFiles) {
    warnings.push({
      key: 'over-files',
      tone: 'danger',
      text: `主题文件数 ${count}/${maxFiles} 已超出上限：请手工删除多余的主题文件`,
    })
  } else if (nearFiles) {
    warnings.push({
      key: 'near-files',
      tone: 'warn',
      text: `主题文件数 ${count}/${maxFiles} 已接近上限：继续沉淀会先淘汰旧条目`,
    })
  }
  if (fullFiles.length > 0) {
    warnings.push({
      key: 'full-files',
      tone: 'warn',
      text: `${fullFiles.join('、')} 已满 ${maxEntriesPerFile} 条：新写入会先淘汰最旧的 P2`,
    })
  }
  if (nearFullFiles.length > 0) {
    warnings.push({
      key: 'near-full-files',
      tone: 'warn',
      text: `${nearFullFiles.join('、')} 接近满（${maxEntriesPerFile} 条上限）：建议清理低优先级条目，或把要保留的升为 P0`,
    })
  }

  const tone: MemoryQuotaRowView['tone'] = overFiles ? 'danger' : warnings.some((item) => item.tone === 'warn') ? 'warn' : 'ok'
  return {
    track,
    files: count,
    maxFiles,
    totalEntries,
    maxEntriesPerFile,
    text: `${track === 'public' ? '公共记忆' : '项目记忆'} ${count}/${maxFiles} · ${totalEntries} 条`,
    tone,
    warnings,
    legacyFileCount: legacy,
  }
}

export interface MemoryFileRowView {
  key: string
  name: string
  /** 主题标题；不是 canonical 主题（misc/手写文件）时退回文件名。 */
  title: string
  distributionText: string
  distributionTitle: string
  countText: string
  metaText: string
  readOnly: boolean
  active: number
  superseded: number
}

/** 单个记忆文件的行文案：等级分布与条目数全部来自 `file.levels / active / superseded`。 */
export function memoryFileRowOf(file: MemoryFileView): MemoryFileRowView {
  const label = file.topic === null ? '' : MEMORY_TOPIC_LABELS[file.topic] ?? ''
  const active = usableNumber(file.active) ? Math.max(0, Math.round(file.active)) : 0
  const superseded = usableNumber(file.superseded) ? Math.max(0, Math.round(file.superseded)) : 0
  const levels = file.levels ?? { P0: 0, P1: 0, P2: 0 }
  const distributionText = memoryLevelsTextOf(levels)
  const meta: string[] = [file.name]
  if (file.readOnly) meta.push('只读（手工维护）')
  else if (!file.canonical) meta.push('非主题文件')
  return {
    key: `${file.track}/${file.name}`,
    name: file.name,
    title: label !== '' ? label : file.name,
    distributionText,
    distributionTitle: '活动条目的等级分布：P0 铁律 / P1 教训 / P2 常规',
    countText: superseded > 0 ? `活动 ${active} 条 · 已作废 ${superseded}` : `活动 ${active} 条`,
    metaText: meta.join(' · '),
    readOnly: file.readOnly === true,
    active,
    superseded,
  }
}

function memoryLevelsTextOf(levels: { P0: number; P1: number; P2: number }): string {
  const parts: string[] = []
  for (const level of ['P0', 'P1', 'P2'] as const) {
    const value = levels[level]
    const count = usableNumber(value) ? Math.max(0, Math.round(value)) : 0
    if (count > 0) parts.push(`${level} ${count}`)
  }
  return parts.length === 0 ? '暂无活动条目' : parts.join(' · ')
}

export type MemoryEntryTone = 'strong' | 'normal' | 'muted'

export interface MemoryEntryRowView {
  key: string
  id: string
  level: MemoryLevel
  levelText: string
  text: string
  /** 宿主格式化好的 `来源：… · … · 修正 N`；客户端不做二次格式化。 */
  sourceText: string
  revisions: number
  superseded: boolean
  supersededText: string
  tone: MemoryEntryTone
}

export function memoryEntryRowOf(entry: MemoryEntryView): MemoryEntryRowView {
  const level: MemoryLevel = entry.level === 'P0' || entry.level === 'P1' ? entry.level : 'P2'
  const text = typeof entry.text === 'string' ? entry.text : ''
  const sourceText = typeof entry.sourceText === 'string' ? entry.sourceText : ''
  return {
    key: typeof entry.id === 'string' && entry.id !== '' ? entry.id : `${entry.file}:${entry.at}:${entry.level}`,
    id: typeof entry.id === 'string' ? entry.id : '',
    level,
    levelText: level,
    text: text.trim() === '' ? '（空条目）' : text,
    sourceText: sourceText.trim() === '' ? `来源：${entry.source}` : sourceText,
    revisions: usableNumber(entry.revisions) ? Math.max(1, Math.round(entry.revisions)) : 1,
    superseded: entry.superseded === true,
    supersededText: '已作废',
    tone: level === 'P0' ? 'strong' : level === 'P1' ? 'normal' : 'muted',
  }
}

export interface MemoryEntriesView {
  active: MemoryEntryRowView[]
  superseded: MemoryEntryRowView[]
}

/** 活动/已作废分栏：宿主字段直接过滤，不解析正文。 */
export function memoryEntriesOf(entries: readonly MemoryEntryView[]): MemoryEntriesView {
  const active: MemoryEntryRowView[] = []
  const superseded: MemoryEntryRowView[] = []
  for (const entry of entries) {
    const row = memoryEntryRowOf(entry)
    if (row.superseded) superseded.push(row)
    else active.push(row)
  }
  return { active, superseded }
}

export interface MemoryCurationReportView {
  phase: 'preview' | 'done'
  headline: string
  counts: string[]
  warnings: string[]
  canApply: boolean
  applyLabel: string
  closeLabel: string
}

/** 整理报告：dry-run 只报「将新增 / 已存在 / 已满」，执行完才显示已写入。 */
export function memoryCurationReportOf(report: MemoryCurateReport): MemoryCurationReportView {
  const preview = report.dryRun === true
  const added = usableNumber(report.added) ? Math.max(0, Math.round(report.added)) : 0
  const extracted = usableNumber(report.extracted) ? Math.max(0, Math.round(report.extracted)) : 0
  const scanned = usableNumber(report.scannedFiles) ? Math.max(0, Math.round(report.scannedFiles)) : 0
  const skippedExisting = usableNumber(report.skippedExisting) ? Math.max(0, Math.round(report.skippedExisting)) : 0
  const skippedFull = usableNumber(report.skippedFull) ? Math.max(0, Math.round(report.skippedFull)) : 0
  const skippedInvalid = usableNumber(report.skippedInvalid) ? Math.max(0, Math.round(report.skippedInvalid)) : 0
  const target = report.target
  const counts = [`扫描旧流水 ${scanned} 个文件`, `提取 ${extracted} 条`, `已存在 ${skippedExisting} 条`, `已满跳过 ${skippedFull} 条`]
  if (skippedInvalid > 0) counts.push(`无法解析 ${skippedInvalid} 个文件`)
  if (target !== undefined && typeof target.name === 'string') {
    counts.push(`目标 ${target.name}：${target.before} → ${target.after} 条`)
  }
  const warnings = Array.isArray(report.warnings)
    ? report.warnings.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
    : []
  return {
    phase: preview ? 'preview' : 'done',
    headline: preview
      ? `预演完成：将新增 ${added} 条 P1 教训`
      : added > 0
        ? `整理完成：新增 ${added} 条 P1 教训`
        : '整理完成：没有需要新增的条目',
    counts,
    warnings,
    canApply: preview && added > 0,
    applyLabel: `确认写入 ${added} 条`,
    closeLabel: preview ? '取消预览' : '关闭报告',
  }
}

export interface MemoryCurationOutcome {
  ok: boolean
  message?: string
  report?: MemoryCurateReport
  notices: string[]
}

/**
 * `act({type:'curateMemory'})` 的解包口（`feedbackOf` 的姊妹函数）。
 *
 * 为什么要单独一个：整理报告在 `ActResult.curation`，而 `feedbackOf` 会把它丢掉；
 * 组件里直接 `result.data.curation` 又会让「整包赋值」那一族 bug 复活。
 */
export function memoryCurationOutcomeOf(result: unknown): MemoryCurationOutcome {
  if (result === null || result === undefined) return { ok: true, notices: [] }
  const box = result as Record<string, unknown>
  const transportError = str(box.error)
  if (transportError !== '') return { ok: false, message: transportError, notices: [] }

  const payload = (box.data ?? box) as Record<string, unknown>
  if (payload === null || typeof payload !== 'object') return { ok: true, notices: [] }

  const notices = Array.isArray(payload.notices)
    ? payload.notices.filter((item): item is string => typeof item === 'string')
    : []
  const rejected = payload.rejected as Record<string, unknown> | undefined
  if (rejected !== undefined && rejected !== null && typeof rejected === 'object') {
    const message = str(rejected.message).trim()
    const code = str(rejected.code).trim()
    return { ok: false, message: message !== '' ? message : code !== '' ? code : '整理被拒绝', notices }
  }

  const report = payload.curation
  if (report === null || report === undefined || typeof report !== 'object') {
    return { ok: true, notices }
  }
  const typed = report as MemoryCurateReport
  if (typed.ok === false) {
    const message = Array.isArray(typed.warnings) ? typed.warnings.find((item) => typeof item === 'string') : undefined
    return { ok: false, message: message ?? '整理失败', report: typed, notices }
  }
  return { ok: true, report: typed, notices }
}

/* ───────────── 确认弹窗 ───────────── */

export interface ConfirmVerb {
  title: string
  action: string
  confirm: string
  object: 'task' | 'run'
}

const CONFIRM_VERBS: Record<string, ConfirmVerb> = {
  cancel: { title: '终止运行', action: '取消运行', confirm: '终止运行', object: 'run' },
  cancelTask: { title: '中断成员', action: '中断成员', confirm: '中断成员', object: 'task' },
  skipTask: { title: '跳过任务', action: '跳过任务', confirm: '跳过任务', object: 'task' },
  updateAcceptance: { title: '重新门禁', action: '重跑门禁', confirm: '重新门禁', object: 'task' },
  forceParallel: { title: '强制并行', action: '强制并行', confirm: '强制并行', object: 'task' },
  // r24：收口一条残留计划（终态 run 幂等返回 unchanged，有存活成员则被宿主拒绝）。
  closeRun: { title: '终止残留计划', action: '终止计划', confirm: '终止计划', object: 'run' },
}

const FALLBACK_VERB: ConfirmVerb = { title: '不可逆操作', action: '执行动作', confirm: '确认执行', object: 'task' }

/** 弹窗标题/按钮文案：动词短语，绝不用「确定」（DESIGN §2.6）。 */
export function confirmVerbOf(action: string): ConfirmVerb {
  return CONFIRM_VERBS[action] ?? FALLBACK_VERB
}

export interface ConfirmDialogView {
  title: string
  actionLabel: string
  objectText: string
  summary: string
  waitedText: string
  confirmLabel: string
  rejectLabel: string
  irreversibleText: string
}

export function confirmDialogOf(pending: PendingConfirmationView): ConfirmDialogView {
  const verb = confirmVerbOf(pending.action)
  return {
    title: `确认${verb.title}？`,
    actionLabel: `${verb.action}（${pending.action}）`,
    objectText: verb.object === 'task' ? `任务 ${pending.taskId ?? '（未知）'}` : `运行 ${pending.runId}`,
    summary: pending.summary,
    waitedText: pending.waitedText || '刚刚',
    confirmLabel: verb.confirm,
    rejectLabel: '取消',
    irreversibleText: '此操作不可撤销',
  }
}

/* ───────────── 装配：任务 / 流转 / 角色 / run 详情 ───────────── */

export interface TaskDetailContext {
  roleName: string
  usage?: UsageCell
  duration?: DurationCell
  messageCount: number
}

/** 没有计时来源时的兜底：未开始的状态词 = 未开始，其余 = 不可得。 */
function fallbackDurationOf(status: TaskStatus): DurationCell {
  switch (status) {
    case 'pending':
    case 'blocked':
    case 'ready':
    case 'waiting':
      return { state: 'not-started', text: NOT_STARTED_TEXT }
    default:
      return { state: 'unavailable', text: UNAVAILABLE_TEXT }
  }
}

/**
 * 逐任务详情装配。
 *
 * 第二参故意**不叫 `ctx`**：宿主的 `ctx` 是服务定位器，client 侧有守卫断言
 * 「client 里出现的 `ctx.<x>` 必须是 inject 过的服务」（test/host-contract.test.ts），
 * 这里只是普通的装配入参，用 `ctx` 会被静态守卫误判成服务访问。
 */
export function buildTaskDetail(task: PlanTask, parts: TaskDetailContext): TaskCardSource {
  const detail: TaskCardSource = {
    id: task.id,
    title: task.title,
    roleId: task.roleId,
    roleName: parts.roleName || task.roleId,
    status: progressOf(task).status,
    dependsOn: [...(task.dependsOn ?? [])],
    acceptance: task.acceptance ?? '',
    usage: usageCellOr(parts.usage, '该任务没有可用用量事件'),
    duration: parts.duration ?? fallbackDurationOf(progressOf(task).status),
    messageCount: parts.messageCount,
  }
  if (task.writeScopes) detail.writeScopes = [...task.writeScopes]
  // r71：成员自述的大白话总结原样带入卡片来源，否则 plainSummaryOf 只能回落到通用模板。
  if (task.plainSummary !== undefined) detail.plainSummary = task.plainSummary
  if (task.evidence) detail.evidence = task.evidence
  // r72：先红证明事实位原样带入卡片来源（当前快照 PlanTask → TaskCardSource），缺席不补。
  if (task.requireRedProof === true) detail.requireRedProof = true
  if (task.redProof !== undefined) detail.redProof = { ...task.redProof }
  if (typeof task.attempts === 'number') detail.attempts = task.attempts
  const waitReason = waitReasonOf(task)
  if (waitReason) detail.waitReason = waitReason
  // r65：blocked 的「在等哪几个任务」原样带入（`PlanTask.waitingOn`；缺席不按 dependsOn 猜）。
  if (Array.isArray(task.waitingOn) && task.waitingOn.length > 0) {
    detail.waitingOn = task.waitingOn.filter((id) => typeof id === 'string' && id.trim() !== '')
  }
  // r21：快照任务直接把修订/作废事实位带进卡片视图（历史 `TaskDetailView` 没有这些字段）。
  if (typeof task.revisedAt === 'number') detail.revisedAt = task.revisedAt
  if (typeof task.revisionNote === 'string') detail.revisionNote = task.revisionNote
  if (typeof task.cancelledAt === 'number') detail.cancelledAt = task.cancelledAt
  if (typeof task.cancelReason === 'string') detail.cancelReason = task.cancelReason
  if (task.cancelledBy !== undefined) detail.cancelledBy = task.cancelledBy
  // r33：宿主算好的待回执布尔与观察事实原样带入卡片（客户端不重推「谁停了」）。
  // `PlanTask` 本身没有 `awaitingReceipt`（它在快照行的 `PanelTaskView` 上），按事实位读取。
  const facts = task as PlanTask & AwaitingReceiptFact
  if (facts.awaitingReceipt !== undefined) detail.awaitingReceipt = facts.awaitingReceipt
  if (facts.silentFinish !== undefined) detail.silentFinish = { ...facts.silentFinish }
  // t46：代跑事实同样原样带入（`PlanTask.autoReceipt`；旧数据缺席就不显示，不补 0）。
  if (task.autoReceipt !== undefined) detail.autoReceipt = { ...task.autoReceipt }
  // r42：人工验收结论原样带入（`PlanTask.review`；旧快照/历史 run 缺席就不显示）。
  if (task.review !== undefined) detail.review = task.review
  // t5：投递失败原因原样带入（宿主 r64 写入；缺席 = 没失败过，不显示该行）。
  if (typeof task.lastDispatchError === 'string') detail.lastDispatchError = task.lastDispatchError
  return detail
}

export interface FlowCells {
  usage?: Record<string, UsageCell>
  durations?: Record<string, DurationCell>
}

/**
 * 依赖拓扑 → 流转图。列 = 最长依赖深度（0 起），行 = 同列内计划顺序。
 *
 * 环（坏计划 / 历史脏数据）不能让渲染死循环：遇到回边按深度 0 处理，图仍然画得出来。
 */
export function buildFlow(
  tasks: PlanTask[],
  cells: FlowCells = {},
  roleNameOf?: (roleId: string) => string,
): FlowView {
  const byId = new Map(tasks.map((task) => [task.id, task]))
  const depth = new Map<string, number>()
  const visiting = new Set<string>()
  const depthOf = (id: string): number => {
    const cached = depth.get(id)
    if (cached !== undefined) return cached
    if (visiting.has(id)) return 0
    const task = byId.get(id)
    if (!task) return 0
    visiting.add(id)
    let value = 0
    for (const dep of task.dependsOn ?? []) {
      if (!byId.has(dep)) continue
      value = Math.max(value, depthOf(dep) + 1)
    }
    visiting.delete(id)
    depth.set(id, value)
    return value
  }
  const rowCursor = new Map<number, number>()
  const nodes: FlowNodeView[] = []
  for (const task of tasks) {
    const column = depthOf(task.id)
    const row = rowCursor.get(column) ?? 0
    rowCursor.set(column, row + 1)
    const node: FlowNodeView = {
      id: task.id,
      title: task.title,
      status: progressOf(task).status,
      // r16 AC-12：角色归属必须随节点下发（宿主 flowOf 同样填），客户端据此分列；
      // column/row 仍是旧的依赖深度，只为兼容旧消费方，不再参与角色列布局。
      roleId: task.roleId,
      column,
      row,
      usage: usageCellOr(cells.usage?.[task.id], '该任务没有可用用量事件'),
      duration: cells.durations?.[task.id] ?? fallbackDurationOf(progressOf(task).status),
    }
    // r14 AC-5：节点首行显示角色名。PlanTask 只有 roleId，名字由调用方给（快照路径取 roles 表）。
    if (roleNameOf !== undefined) node.roleName = roleNameOf(task.roleId)
    nodes.push(node)
  }
  const edges: FlowEdgeView[] = []
  for (const task of tasks) {
    for (const dep of task.dependsOn ?? []) {
      const upstream = byId.get(dep)
      if (!upstream) continue
      edges.push({ from: dep, to: task.id, upstreamDone: progressOf(upstream).status === 'done' })
    }
  }
  const columns = nodes.reduce((max, node) => Math.max(max, node.column + 1), 0)
  const rows = nodes.reduce((max, node) => Math.max(max, node.row + 1), 0)
  return { nodes, edges, columns, rows }
}

/**
 * 用量合计：全部任务都有来源才敢给一个数。
 *
 * 部分缺失时**不**把已知项加起来 —— 那会得出一个比真实值小的数字，比「不可得」更误导。
 */
function sumUsage(cells: readonly UsageCell[], missingReason: string): UsageCell {
  let total = 0
  let available = 0
  for (const cell of cells) {
    if (cell.source === 'provider' && cell.tokens) {
      total += cell.tokens.total
      available += 1
    }
  }
  if (available === 0) return { source: 'unavailable', reason: missingReason }
  if (available < cells.length) return { source: 'unavailable', reason: '部分任务没有可用用量事件' }
  return { source: 'provider', tokens: { total } }
}

/**
 * 逐角色聚合：只列真正有任务的角色（没任务的角色不占位置）。
 *
 * r14 AC-7/AC-8/AC-9：状态 / 当前任务 / 用时走 `shared/role-view.ts#roleStateOf`，
 * 用量走同文件的 `roleUsageCellOf` —— 与宿主 `library.rolesOf` **同一份实现**，
 * 所以右栏与抽屉里的文案逐字相等（AC-17）。r13 里这里另写了一份「部分缺失即不可得」
 * 的合计，宿主却把已知项加起来（QA D2），两边因此对同一张角色卡说两种话。
 */
export function roleUsageOf(tasks: readonly TaskDetailView[], roles: readonly Role[]): RoleUsageView[] {
  const order: string[] = []
  const groups = new Map<string, TaskDetailView[]>()
  for (const task of tasks) {
    const list = groups.get(task.roleId)
    if (list) list.push(task)
    else {
      groups.set(task.roleId, [task])
      order.push(task.roleId)
    }
  }
  return order.map((roleId) => {
    const list = groups.get(roleId) ?? []
    const known = roles.find((role) => role.id === roleId)
    const state = roleStateOf(list)
    const view: RoleUsageView = {
      roleId,
      name: known?.name ?? list[0]?.roleName ?? roleId,
      tasks: list.length,
      usage: roleUsageCellOf(list.map((task) => task.usage)),
      done: state.done,
      state: state.state,
      stateText: state.stateText,
      duration: state.duration,
      // r16 AC-16：角色卡 refs 行按计划顺序列出该角色的任务编号（只加可选字段，旧快照安全）。
      taskRefs: list.map((task) => ({ id: task.id, status: task.status })),
    }
    if (state.activeTaskId !== undefined) view.activeTaskId = state.activeTaskId
    if (state.activeTaskTitle !== undefined) view.activeTaskTitle = state.activeTaskTitle
    return view
  })
}

/** 左右栏（snapshot / library）共用的装配输入。 */
export interface RunDetailSource {
  snapshot: PanelSnapshot | null
  runDetail?: RunDetailView
  library?: LibraryView | null
}

/**
 * **唯一**的 run 详情装配入口（AC-18）：右栏传 snapshot，左栏传 library / 历史详情。
 *
 * 三源优先级：显式 `runDetail` → `library.detail` → `snapshot`。带 `runId` 时只有明确
 * 指向该 run 的来源才可用，否则返回 `null`（渲染空态），绝不把 A 的详情贴到 B 的标题下。
 */
export function buildRunDetail(source: RunDetailSource, runId?: string): RunDetailView | null {
  const direct = source.runDetail ?? source.library?.detail
  if (direct && (runId === undefined || direct.runId === runId)) return direct

  const snapshot = source.snapshot
  const snapshotRunId = snapshot?.runId
  if (!snapshot || typeof snapshotRunId !== 'string' || snapshotRunId === '') return null
  if (runId !== undefined && snapshotRunId !== runId) return null

  const tasks = Array.isArray(snapshot.tasks) ? snapshot.tasks : []
  const roles = Array.isArray(snapshot.roles) ? snapshot.roles : []
  const messages = Array.isArray(snapshot.messages) ? snapshot.messages : []
  const roleNameOf = (roleId: string): string => roles.find((role) => role.id === roleId)?.name ?? roleId
  const taskViews = tasks.map((task) =>
    buildTaskDetail(task, {
      roleName: roleNameOf(task.roleId),
      usage: snapshot.taskUsage?.[task.id],
      duration: snapshot.taskDurations?.[task.id],
      messageCount: messages.filter((message) => message.taskId === task.id).length,
    }),
  )
  const duration: DurationCell = snapshot.runDuration ?? { state: 'unavailable', text: UNAVAILABLE_TEXT }
  // 宿主快照**永远**带 `runUsage`（没有用量事件时是 `unavailable` 单元格而不是缺字段），
  // 所以这里不能用 `??` 判「缺」：r17 真机实测 `runUsage={source:'unavailable'}` 时
  // `??` 永不回退，`sumUsage` 的聚合分支成了单测里才走得到的死代码 —— 即使任务级用量
  // 已经打通，面板「成员合计」仍会恒显示「不可得」。优先级：
  //   ① 宿主 run 合计（provider）= 权威值，直接采用；
  //   ② 否则若任务级有数据（完整才给数、部分缺失仍不可得，不低估），用聚合值；
  //   ③ 再否则保留宿主给的 unavailable 原因（如「尚无用量事件」），没有才用兜底文案。
  const taskUsageCells = taskViews.map((task) => task.usage)
  const aggregatedUsage = sumUsage(taskUsageCells, '该 run 没有可用用量事件')
  const hasTaskUsage = taskUsageCells.some((cell) => cell.source === 'provider' && cell.tokens !== undefined)
  const usage: UsageCell =
    snapshot.runUsage?.source === 'provider'
      ? snapshot.runUsage
      : aggregatedUsage.source === 'provider' || hasTaskUsage
        ? aggregatedUsage
        : (snapshot.runUsage ?? aggregatedUsage)
  const detail: RunDetailView = {
    runId: snapshotRunId,
    // 快照不带会话 id（会话是请求维度而非 run 维度）；T7 在需要时由 api 层补齐。
    sessionId: '',
    planStatus: snapshot.planStatus ?? 'draft',
    usage,
    duration,
    roles: roleUsageOf(taskViews, roles),
    tasks: taskViews,
    flow: buildFlow(tasks, { usage: snapshot.taskUsage, durations: snapshot.taskDurations }, roleNameOf),
  }
  if (snapshot.project) detail.project = snapshot.project
  if (snapshot.plannedAt) detail.plannedAt = snapshot.plannedAt
  if (duration.endAt) detail.finishedAt = duration.endAt
  if (snapshot.pendingConfirmation) detail.pendingConfirmation = snapshot.pendingConfirmation
  const termination = typeof snapshot.terminationReason === 'string' ? snapshot.terminationReason.trim() : ''
  if (termination !== '') detail.terminationReason = termination
  return detail
}

/* ─────────── r33：角色卡 / 任务行 / 流程图节点 → 成员会话（唯一判定点） ─────────── */

/** 三个入口的入参形状：组件只负责把自家数据塞成这个形状，判定一律走 `memberJumpOf`。 */
export type MemberJumpSource =
  | { kind: 'role'; roleId: string; taskId?: string }
  | { kind: 'task'; roleId: string; taskId: string }
  | { kind: 'node'; roleId?: string; taskId: string }

/** 跳转判定结果：`available` 决定跳不跳，其余字段全是给界面直接贴的文案。 */
export interface MemberJumpView {
  available: boolean
  /** 可跳转时的成员 id（与宿主会话 id 同源，直接交给会话服务）。 */
  memberId?: string
  /** 不可跳转的原因（人话）：未派发 / 已回收 / 节点没记录角色。 */
  reason?: string
  /**
   * 命中的成员：角色卡的成员态 chip 直接用它，避免第二次查找。
   * 不可跳转时通常为 undefined；唯一例外是角色卡「多人歧义」（t5）——
   * 那时仍回填一个成员供 chip 显示，但不下发 `memberId`，即**不可跳**。
   */
  member?: MemberView
  /** 任务行按钮上的可见文案（角色卡与流程图节点不渲染这句，只取 title/label）。 */
  actionText: string
  /** 悬停提示：可跳转 = 打开哪个成员；不可跳转 = 为什么点不动。 */
  title: string
  /** aria-label：入口自己的语义 + 跳转结果（传了 `base` 时合并）。 */
  label: string
}

/** 入口原有的 title / aria-label（流程图节点的摘要），与跳转文案合并而不是互相覆盖。 */
export interface MemberJumpBase {
  title?: string
  label?: string
  /**
   * 入口已知的**任务名**（任务行 = 该行标题；流程图节点 = 对应任务标题；角色卡 = `activeTaskTitle`）。
   *
   * 给了就用它当主信息，成员名与 taskId 退成副信息（`t1 · dev-1-abcd12`）；
   * 没给（或给空串）时回退成员名 —— **绝不显示空串**。
   */
  taskTitle?: string
  /**
   * 入口所属 run 是否**已结束**（历史 run / 已收口的 run，r53）。
   *
   * 结束的 run 里成员会话可能已被宿主回收：此时快照 `members` 也找不到这个成员，
   * 就不能再说「未派发」（那是还在跑的计划的说法），必须说「已结束、会话已回收」。
   * 成员仍然活着（在当前快照 `members` 里找得到）时照常可跳 —— 判据始终是「有没有成员」，
   * 本标记只决定**没有成员时**说哪句人话。
   */
  closedRun?: boolean
}

/** 入口前缀（组件只传数据，中文拼装留在本文件，见文件头「文案集中」纪律）。 */
export function roleJumpLabelOf(roleName: string): string {
  return `角色：${roleName}`
}

export function taskJumpLabelOf(taskId: string): string {
  return `任务 ${taskId}`
}

function latestMemberOf(list: readonly MemberView[]): MemberView {
  let best = list[0]
  for (const member of list) {
    if (member.lastEventAt > best.lastEventAt) best = member
    else if (member.lastEventAt === best.lastEventAt && member.memberId < best.memberId) best = member
  }
  return best
}

/**
 * 成员名下是否包含该任务（r47）：一个成员可被多个任务复用，所以先看 `taskIds` 全集，
 * 再兼容旧快照 / 单绑定形态的 `taskId`（t3 在宿主侧补 `taskIds`，字段缺席时按可选读）。
 */
function memberOwnsTask(member: MemberView, taskId: string): boolean {
  if (member.taskId === taskId) return true
  const ids = member.taskIds
  return Array.isArray(ids) && ids.includes(taskId)
}

/**
 * 给一个计划任务找执行它的成员（三入口共用；原在 `nav.ts`，r33 移到纯投影层）。
 *
 * 优先级：**名下包含该 taskId 的成员** > 正在跑的成员 > 最近活跃的成员。
 * 角色可能先后有多个成员（返工/续聊会新建），所以不能按 roleId 取第一个。
 *
 * r47 根因①：**给了 taskId 就只认这条任务的成员**。一个都没有 = 该任务没有可跳转的成员，
 * 直接返回 undefined（上层给「未派发」人话原因），绝不回退到同角色其它任务的成员 ——
 * 那种回退会让未派发任务显示为可跳转，点下去打开别人的会话。
 */
export function memberForRole(
  members: readonly MemberView[] | null | undefined,
  roleId: string,
  taskId?: string,
): MemberView | undefined {
  const list = Array.isArray(members) ? members.filter((member) => member.roleId === roleId) : []
  if (list.length === 0) return undefined
  if (typeof taskId === 'string' && taskId !== '') {
    const owners = list.filter((member) => memberOwnsTask(member, taskId))
    return owners.length > 0 ? latestMemberOf(owners) : undefined
  }
  const running = list.filter((member) => member.status === 'running')
  if (running.length > 0) return latestMemberOf(running)
  return latestMemberOf(list)
}

/**
 * 同角色成员数（t5）：过滤条件与 `memberForRole` 完全一致，避免「判定说 1 个、查找却命中 2 个」。
 * r9：`roleCardJumpOf` 不再按人数分支（≥1 就跳最后开启者），本函数保留导出供其它判定/测试复用。
 */
export function memberCountOfRole(
  members: readonly MemberView[] | null | undefined,
  roleId: string,
): number {
  return Array.isArray(members) ? members.filter((member) => member.roleId === roleId).length : 0
}

/* 跳转相关的可见文案（组件里禁止再拼一份，见文件头纪律 1）。 */
export const MEMBER_JUMP_NO_MEMBER_TEXT = '子智能体 · 未派发'
export const MEMBER_JUMP_NO_ROLE_REASON = '该节点没有记录角色，无法定位成员'
export const MEMBER_JUMP_NO_MEMBER_REASON = '该任务还没有可跳转的成员：可能尚未派发，或成员已回收'
export const MEMBER_JUMP_NO_MEMBER_ROLE_REASON = '该角色还没有可跳转的成员：任务可能尚未派发，或成员已回收'
/**
 * r53：run 已结束、且该成员已不在当前快照 `members` 里 → 不可跳转。
 *
 * 与「未派发」分开说，是因为两者的补救动作完全不同：未派发要等宿主起成员，
 * 已结束的 run 再怎么等也不会有会话，只能去历史里看。
 */
export const MEMBER_JUMP_CLOSED_RUN_TEXT = '子智能体 · 不可跳转'
export const MEMBER_JUMP_CLOSED_RUN_REASON = '该运行已结束，子智能体会话已回收'
export const MEMBER_JUMP_SERVICE_MISSING_TEXT = '没有跳转：宿主未提供会话导航服务，无法打开成员会话'
export const MEMBER_JUMP_REJECTED_TEXT = '没有跳转：宿主拒绝了这次会话切换，请再点一次'
export const MEMBER_JUMP_NOT_READY_TEXT = '没有跳转：会话导航尚未就绪，请稍后重试'

/**
 * 角色卡多人歧义的人话原因（t5，唯一出处）。
 *
 * r9：`roleCardJumpOf` 已不再调用它（无运行成员时改跳「最后开启者」），此函数保留导出
 * 以免其它引用断掉，但不要再在新代码里用它当角色卡的兜底文案。
 */
export function roleCardMultiMemberReasonOf(count: number): string {
  return `该角色有 ${count} 个子智能体，请从任务行进入`
}

/** 「有成员 / 没成员」的统一出参：三入口共用，文案与合并规则只在这里写一次。 */
function memberJumpViewOf(
  member: MemberView | undefined,
  source: MemberJumpSource,
  base: MemberJumpBase,
): MemberJumpView {
  if (member === undefined) {
    // r53：结束的 run 里成员会话多半已回收 —— 说「已结束」而不是「未派发」。
    // 唯一的例外是「节点连角色都没记录」：那是数据缺失，与 run 是否结束无关，原因照旧更准确。
    const closed = base.closedRun === true && !(source.kind === 'node' && source.roleId === undefined)
    const reason = closed
      ? MEMBER_JUMP_CLOSED_RUN_REASON
      : source.kind === 'role'
        ? MEMBER_JUMP_NO_MEMBER_ROLE_REASON
        : source.kind === 'node' && source.roleId === undefined
          ? MEMBER_JUMP_NO_ROLE_REASON
          : MEMBER_JUMP_NO_MEMBER_REASON
    return {
      available: false,
      reason,
      actionText: closed ? MEMBER_JUMP_CLOSED_RUN_TEXT : MEMBER_JUMP_NO_MEMBER_TEXT,
      title: base.title === undefined ? reason : `${base.title} · ${reason}`,
      label: base.label === undefined ? reason : `${base.label}，${reason}`,
    }
  }
  const open = memberJumpOpenTextOf(base.taskTitle, source.taskId, member.name)
  return {
    available: true,
    memberId: member.memberId,
    member,
    actionText: `子智能体 · ${truncateCodePoints(memberJumpNameOf(base.taskTitle, member.name))} →`,
    title: base.title === undefined ? open : `${base.title} · ${open}`,
    label: base.label === undefined ? open : `${base.label}，${open}`,
  }
}

/** 运行中且未停止（t2）：角色卡「有活人」的唯一口径。 */
function runningMembersOfRole(
  members: readonly MemberView[] | null | undefined,
  roleId: string,
): MemberView[] {
  if (!Array.isArray(members)) return []
  return members.filter(
    (member) => member.roleId === roleId && member.status === 'running' && member.stoppedAt === undefined,
  )
}

/**
 * 「最后开启」的取值（t2）：spawnedAt 优先；旧快照 / legacy 兜底缺这个事实时回退 lastEventAt。
 * 只在这一处做回退，别在下标处复用 `lastEventAt` 冒充任命时刻。
 */
function openedAtOf(member: MemberView): number {
  if (typeof member.spawnedAt === 'number' && Number.isFinite(member.spawnedAt)) return member.spawnedAt
  return typeof member.lastEventAt === 'number' && Number.isFinite(member.lastEventAt)
    ? member.lastEventAt
    : Number.NEGATIVE_INFINITY
}

/**
 * 成员的最近活动时刻；旧快照缺这个事实时按 -Infinity（第二级比较中不会赢得平局）。
 * 注意：这里只读 `lastEventAt` 本身，不参与 `openedAtOf` 的「spawnedAt 缺失才回退」语义。
 */
function lastEventAtOf(member: MemberView): number {
  return typeof member.lastEventAt === 'number' && Number.isFinite(member.lastEventAt)
    ? member.lastEventAt
    : Number.NEGATIVE_INFINITY
}

/**
 * 多个运行中成员里取「最后开启」（t2；t1 改为三级比较键）：
 *   ① openedAt desc —— 即 `openedAtOf`（spawnedAt 优先，缺失才回退 lastEventAt，见 :3404）；
 *   ② lastEventAt desc —— 同一开启时刻的多个成员里，取最近还有活动的那一个；
 *   ③ memberId asc —— 前两级都并列时取字典序最小。
 * 第三级兜底不是「更精确」，而是为了让同一批数据每次点都打开同一个会话（确定性），
 * 否则并列成员的落点会随快照/遍历顺序漂移。
 */
function latestOpenedMemberOf(list: readonly MemberView[]): MemberView {
  let best = list[0]
  for (const member of list) {
    const at = openedAtOf(member)
    const bestAt = openedAtOf(best)
    if (at !== bestAt) {
      if (at > bestAt) best = member
      continue
    }
    const eventAt = lastEventAtOf(member)
    const bestEventAt = lastEventAtOf(best)
    if (eventAt !== bestEventAt) {
      if (eventAt > bestEventAt) best = member
      continue
    }
    if (member.memberId < best.memberId) best = member
  }
  return best
}

/**
 * 运行中成员的跳转出参（t2）：文案必须先说清「正在运行」与任务名 ——
 * 角色卡没记录点的是哪个成员，运行时按「最后开启」定位后不说明，用户会以为还在乱跳。
 *
 * 任务名属于角色卡传入的 `source.taskId`（activeTaskId）；若选中的运行成员承接的是**别的**
 * 任务，用传入的任务名会张冠李戴，此时退成成员名（taskId 仍按成员自己的来）。
 */
function runningMemberJumpViewOf(
  member: MemberView,
  source: Extract<MemberJumpSource, { kind: 'role' }>,
  base: MemberJumpBase,
): MemberJumpView {
  const memberTaskId = member.taskId
  const sameTask =
    source.taskId === undefined || memberTaskId === undefined || memberTaskId === source.taskId
  const taskTitle = sameTask ? base.taskTitle : undefined
  const open = `${memberJumpOpenTextOf(taskTitle, memberTaskId ?? source.taskId, member.name)} · 正在运行`
  return {
    available: true,
    memberId: member.memberId,
    member,
    actionText: `子智能体 · 正在运行 · ${truncateCodePoints(memberJumpNameOf(taskTitle, member.name))} →`,
    title: base.title === undefined ? open : `${base.title} · ${open}`,
    label: base.label === undefined ? open : `${base.label}，${open}`,
  }
}

/**
 * 角色卡的跳转判定（t5，r50 t2 改语义，r9 再改）：**只要能唯一落点就跳**。
 *
 * ① 有运行中成员 → 跳「最后开启」的那个（文案带「正在运行」）：运行中成员有唯一的活动会话，
 *    点开就是它。多个运行中成员按三级比较键（`latestOpenedMemberOf`）取最大。
 * ② 没有运行中成员、但该角色名下有 ≥1 个成员 → 用**同一三级键**取「最后开启」的那个直接跳，
 *    文案走通用 `memberJumpViewOf`（不带「正在运行」）。
 *    r9 的动机：任务 done 后成员 status 变 done、会话其实还在，旧逻辑会退回「多人歧义不跳」，
 *    用户频繁点到一条死路；而「最后开启者」在同一批数据上是确定的，落点不会漂。
 * ③ 一个成员都没有 → 原因照旧：`closedRun` 用已结束文案，否则 `MEMBER_JUMP_NO_MEMBER_ROLE_REASON`。
 *
 * r53：`base.closedRun` 只改「一个成员都没有」时的那句人话（已结束 / 未派发），
 * 不改变能否跳 —— 成员还活着就照常跳。
 */
export function roleCardJumpOf(
  source: Extract<MemberJumpSource, { kind: 'role' }>,
  members: readonly MemberView[] | null | undefined,
  base: MemberJumpBase = {},
): MemberJumpView {
  const running = runningMembersOfRole(members, source.roleId)
  if (running.length > 0) {
    return runningMemberJumpViewOf(latestOpenedMemberOf(running), source, base)
  }
  const all = Array.isArray(members) ? members.filter((member) => member.roleId === source.roleId) : []
  if (all.length > 0) {
    return memberJumpViewOf(latestOpenedMemberOf(all), source, base)
  }
  return memberJumpViewOf(undefined, source, base)
}

/**
 * 三入口的**唯一**跳转判定：有成员 → 可跳转并给 memberId；没成员 → 不可跳转并给人话原因。
 * 组件只调它，不许各处各写一套「找成员 + 拼原因」；
 * 角色卡的「运行中优先 / 多人歧义」规则也在本文件（`roleCardJumpOf`），由 role 分支转调。
 * r53：`base.closedRun` 让「没成员」的原因区分「已结束/已回收」与「未派发」（三入口同源）。
 */
export function memberJumpOf(
  source: MemberJumpSource,
  members: readonly MemberView[] | null | undefined,
  base: MemberJumpBase = {},
): MemberJumpView {
  if (source.kind === 'role') return roleCardJumpOf(source, members, base)
  const member =
    source.kind === 'node'
      ? source.roleId === undefined
        ? undefined
        : memberForRole(members, source.roleId, source.taskId)
      : memberForRole(members, source.roleId, source.taskId)
  return memberJumpViewOf(member, source, base)
}

/** 跳转入口的主信息：优先任务名（去掉首尾空白后非空才算），否则回退成员名。 */
export function memberJumpNameOf(taskTitle: string | undefined, memberName: string): string {
  const title = (taskTitle ?? '').trim()
  return title === '' ? memberName : title
}

/**
 * 可跳转时的悬停/朗读文案（唯一出处）：
 *
 * - 有任务名：`打开子智能体会话：<任务名>（t1 · dev-1-abcd12）` —— 任务名是主信息，id 与成员名是副信息；
 * - 没有任务名：`打开子智能体会话：<成员名>`（旧行为，保持既有断言与旧快照可用）。
 */
export function memberJumpOpenTextOf(
  taskTitle: string | undefined,
  taskId: string | undefined,
  memberName: string,
): string {
  const title = (taskTitle ?? '').trim()
  if (title === '') return `打开子智能体会话：${memberName}`
  const id = (taskId ?? '').trim()
  const scope = id === '' ? memberName : `${taskRefOf(id)} · ${memberName}`
  return `打开子智能体会话：${title}（${scope}）`
}

/** 会话打开结局：`no-member` 只在 memberId 为空时出现（正常路径由 `memberJumpOf` 先挡住）。 */
export type MemberSessionOutcome = 'opened' | 'unavailable' | 'rejected' | 'no-member'

/** 结局 → 一行提示；`undefined` = 成功，调用方清掉提示，不渲染空行。 */
export function memberJumpNoticeOf(
  outcome: MemberSessionOutcome | null,
  jump: MemberJumpView,
): string | undefined {
  if (outcome === 'opened') return undefined
  if (outcome === null) return MEMBER_JUMP_NOT_READY_TEXT
  if (outcome === 'unavailable') return MEMBER_JUMP_SERVICE_MISSING_TEXT
  if (outcome === 'rejected') return MEMBER_JUMP_REJECTED_TEXT
  return jump.reason ?? MEMBER_JUMP_NO_MEMBER_REASON
}
