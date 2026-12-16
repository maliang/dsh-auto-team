/**
 * 任务表（r13 AC-3 / AC-4 / AC-16 / AC-17；r14 AC-11 / AC-12）。
 *
 * 为什么不是单行表格：320px 面板的内容宽只有 296px 五个字段放不进一行，硬塞会把
 * token 数字截断 —— 截断数字等于造假。所以：
 *   第一行：标题（弹性）+ 状态 badge（最坏 58px）
 *   第二行：角色 / token / 用时（tabular-nums，窄容器里靠 ellipsis 省字，**不省数字**）
 *
 * r14 的两种形态：
 *  - 默认（历史页/抽屉等宽容器）：`[data-task-head]` 表头 + 单一 `ul`；
 *  - `grouped`（右栏任务总览 220px 列表）：**去掉 sticky 表头**（220px 塞不下 r13 的
 *    `1fr 76px 84px` 网格，硬留会把 token 截断），改成两个分组 `进行中 · N` / `最近完成 · N`，
 *    组头 sticky 24px。分组与进度环**同源**：都调 `taskOverviewOf`（AC-11 的同帧一致）。
 *    r74：列表只列进行中任务，只有没有进行中任务时才放最近完成的一个（过滤全部发生在
 *    `taskOverviewOf`，本组件不做二次过滤 —— 否则列表与环会分叉）；**空组整组不渲染**
 *    （含组头，两组都空时整块列表不渲染）：全部完成时只有「最近完成 · N」，不会出现「进行中 · 0」。
 *
 * 交互：整行是一个按钮（点击展开/收起），`aria-expanded` + `aria-controls` 指向详情块；
 * 展开是内联的（DESIGN §3.2），不做抽屉 —— 抽屉会把面板里的其它任务全遮住。
 *
 * 可逆动作（重试、跳过、取消）由 T7 在详情块里挂按钮；本组件只渲染事实，不执行动作，
 * 也不做确认判断（确认闸在宿主，客户端不得自行乐观放行）。
 */
import * as React from 'react'
import type { MemberView, PanelAction, TaskDetailView } from '../../shared/types.ts'
import type { MemberJumpView, TaskRowView } from '../viewmodel.ts'
import {
  TASK_TABLE_HEADER,
  memberJumpOf,
  roleJumpLabelOf,
  taskActionCommandOf,
  taskDetailOf,
  taskJumpLabelOf,
  taskOverviewOf,
  taskPauseCommandOf,
  taskRowOf,
} from '../viewmodel.ts'
import { EmptyState } from './EmptyState.tsx'

export interface TaskTableProps {
  tasks: TaskDetailView[]
  expandedTaskId?: string
  onToggleTask: (taskId: string) => void
  /** r14：右栏任务总览用的分组形态（两组 + 组头，无表头）。 */
  grouped?: boolean
  /** r17：当前 run 的成员，用于「任务行 → 子智能体」；历史 run 不传。 */
  members?: MemberView[]
  /** r33：点任务行里的「子智能体」按钮 = 跳到该成员的宿主会话（判定来自 memberJumpOf）。 */
  onJump?: (jump: MemberJumpView) => void
  /** r53：所属 run 已结束（历史 / 已收口）—— 没成员时原因说「已结束」而不是「未派发」。 */
  closedRun?: boolean
  /**
   * t2：单卡暂停/继续。`paused` 行发 `resumeTask`，其余发 `pauseTask`（命令由 viewmodel 纯函数给）。
   * 历史 run 不传 → 整颗按钮不渲染（只读快照不提供写入口）。
   */
  onTaskAction?: (action: Extract<PanelAction, { taskId: string }>) => void
  /** 逐任务在飞集合：只禁用对应行，避免同一张卡被连点两次。 */
  taskActionBusyIds?: ReadonlySet<string>
}

/**
 * 组头文案（r74）：`open` 是进行中任务，`done` 是没有进行中任务时选出的最近完成一个。
 * 文案只允许出现在这里（TaskTable 是 props 驱动，历史详情页也用同一个组件）。
 */
const GROUP_LABEL: Record<'open' | 'done', string> = {
  open: '进行中',
  done: '最近完成',
}

function TaskRow(props: {
  row: TaskRowView
  task: TaskDetailView
  done: boolean
  onToggleTask: (taskId: string) => void
  jump: MemberJumpView
  /**
   * t5：第二行第一列的角色标记也是入口（同一个成员，但文案按「角色」说）。
   * 判定仍走 `memberJumpOf`（父组件用该行的 roleId+taskId 算好），组件只渲染。
   */
  roleJump: MemberJumpView
  onJump?: (jump: MemberJumpView) => void
  onTaskAction?: (action: Extract<PanelAction, { taskId: string }>) => void
  taskActionBusy?: boolean
}): React.ReactElement {
  const { row, task, done, onToggleTask, jump, roleJump, onJump, onTaskAction, taskActionBusy } = props
  const panel = row.expanded ? taskDetailOf(task) : null
  const detailId = `auto-team-task-detail-${task.id}`
  /** 改验收是唯一需要输入的任务动作：编辑器只在这一行展开时存在。 */
  const [editingAcceptance, setEditingAcceptance] = React.useState(false)
  const [acceptanceDraft, setAcceptanceDraft] = React.useState('')

  // 收起详情时同步关掉编辑器：保留一个看不见的 textarea 会在下次展开时把旧草稿带回来。
  React.useEffect(() => {
    if (!row.expanded) setEditingAcceptance(false)
  }, [row.expanded])

  function openAcceptanceEditor(): void {
    setAcceptanceDraft(panel?.acceptance ?? '')
    setEditingAcceptance(true)
  }

  function saveAcceptance(): void {
    if (onTaskAction === undefined) return
    const acceptance = acceptanceDraft.trim()
    if (acceptance === '') return
    onTaskAction(taskActionCommandOf('edit-acceptance', task.id, acceptance))
    setEditingAcceptance(false)
  }
  return (
    <li
      data-task-row
      // r13：行上直接给出任务 id —— 展开定位/深链不必再靠「第 n 行」推断，
      // 左栏与右栏复用同一组件时也能一眼对上是哪个任务。
      data-task-id={task.id}
      data-status={task.status}
      data-expanded={row.expanded ? 'true' : 'false'}
    >
      <button
        type="button"
        data-task-toggle
        aria-expanded={row.expanded}
        aria-controls={detailId}
        onClick={() => onToggleTask(task.id)}
      >
        <span data-task-line="title">
          {done ? (
            <span data-done-mark aria-hidden="true">
              ✓
            </span>
          ) : null}
          <span data-task-ref title={`任务 ${row.ref}`}>
            {row.ref}
          </span>
          <span data-task-title title={row.title} data-done={done ? 'true' : 'false'}>
            {row.title}
          </span>
          {row.revisedText ? (
            // r21：宿主写了 `revisedAt` 才有这个徽标；悬停给完整修订说明。
            <span data-task-revised title={row.revisionNote ?? row.revisedText}>
              {row.revisedText}
            </span>
          ) : null}
          <span data-badge data-tone={row.badge.tone} title={`状态：${row.badge.text}`}>
            <span aria-hidden="true">{row.badge.icon}</span> {row.badge.text}
          </span>
          {row.awaitingReceipt ? (
            // r33：附加标记，不改上面那枚状态徽标 —— 任务仍是执行中，缺的是回执。
            <span
              data-awaiting-receipt
              data-awaiting-receipt-scope="task"
              title={row.awaitingReceipt.title}
            >
              {row.awaitingReceipt.text}
            </span>
          ) : null}
          {row.waitScopeText ? (
            // r21：等写域是「为什么还没跑」的具体原因，悬停给宿主生成的等待说明。
            <span data-task-wait-scope title={task.waitReason ?? row.waitScopeText}>
              {row.waitScopeText}
            </span>
          ) : null}
          {row.blockedWait ? (
            // r65：blocked 不许只显示「阻塞」—— 这里给出「在等谁」（全文进 title）。
            <span data-task-blocked-wait title={row.blockedWait.title}>
              {row.blockedWait.text}
            </span>
          ) : null}
          {row.cancelHistoryText ? (
            // r65：历史脏数据（状态 blocked、身上带取消事实）→ 让人看出「曾被取消」。
            <span data-task-cancel-history title={row.cancelHistoryText}>
              {row.cancelHistoryText}
            </span>
          ) : null}
        </span>
        <span data-task-line="meta">
          {/* t5：角色标记本身是第二个入口 —— 该行 roleId+taskId 能唯一定位成员。
              它在 data-task-toggle **内部**（几何上就是第二行第一列），所以点击与
              Enter/Space 都必须 stopPropagation，否则会顺带把卡片展开/收起。
              历史 run（onJump 缺省）保持纯展示：不给 role=button、不进 Tab 序列。 */}
          <span
            data-task-role
            data-member-jump={onJump === undefined ? undefined : roleJump.available ? 'available' : 'unavailable'}
            data-member-id={roleJump.memberId}
            title={onJump === undefined ? `角色：${row.roleName}` : roleJump.title}
            role={onJump === undefined ? undefined : 'button'}
            tabIndex={onJump === undefined ? undefined : 0}
            aria-label={onJump === undefined ? undefined : roleJump.label}
            onClick={
              onJump === undefined
                ? undefined
                : (event) => {
                    event.stopPropagation()
                    onJump(roleJump)
                  }
            }
            onKeyDown={
              onJump === undefined
                ? undefined
                : (event) => {
                    if (event.key !== 'Enter' && event.key !== ' ') return
                    event.preventDefault()
                    event.stopPropagation()
                    onJump(roleJump)
                  }
            }
          >
            {row.roleName}
          </span>
          <span data-cell="token" data-usage-source={row.tokenSource} title={row.tokenTitle}>
            {row.tokenText}
          </span>
          <span data-cell="duration" data-duration-state={row.durationState} title={row.durationTitle}>
            {row.durationText}
          </span>
        </span>
        {row.revisionNote ? (
          // r21：修订说明（宿主的 revisionNote，原样展示）。单行截断，title 兜底全文。
          <span data-task-line="note" data-task-note="revision" title={row.revisionNote}>
            修订：{row.revisionNote}
          </span>
        ) : null}
        {row.cancelReason ? (
          <span data-task-line="note" data-task-note="cancelled" title={row.cancelReason}>
            取消原因：{row.cancelReason}
          </span>
        ) : null}
        {row.plainSummary ? (
          // r71：终态任务的一句话总结（单行截断由现有样式承担）。
          <span data-task-line="note" data-task-plain-summary title={row.plainSummary}>
            总结：{row.plainSummary}
          </span>
        ) : null}
      </button>
      {onJump !== undefined ? (
        // 与展开按钮是**兄弟**而不是父子：点击不会冒泡到 data-task-toggle，
        // 因此展开态不受影响，也不需要 stopPropagation（嵌套可交互元素才是真冲突）。
        // 无成员时按钮仍渲染并可点：点了由任务页给一行原因，禁止「点了没反应」。
        <button
          type="button"
          data-task-open-member
          data-task-id={task.id}
          data-member-id={jump.memberId}
          data-member-jump={jump.available ? 'available' : 'unavailable'}
          title={jump.title}
          aria-label={jump.label}
          onClick={() => onJump(jump)}
        >
          {jump.actionText}
        </button>
      ) : null}
      {onTaskAction !== undefined ? (
        // t2：单卡暂停/继续。与展开按钮是兄弟（不嵌进 button），
        // data-task-action="pause" 与 cancel/skip/acceptance 同构；
        // 状态徽标仍占标题行，窄宽下按钮独占一行，不会把徽标挤掉。
        <div data-task-actions>
          <button
            type="button"
            data-task-action="pause"
            data-task-id={task.id}
            data-paused={task.status === 'paused' ? 'true' : 'false'}
            aria-pressed={task.status === 'paused'}
            aria-label={row.pauseAction.ariaLabel}
            title={row.pauseAction.title ?? row.pauseAction.reason}
            disabled={row.pauseAction.disabled || taskActionBusy === true}
            onClick={() => onTaskAction(taskPauseCommandOf(task.id, task.status))}
          >
            {row.pauseAction.label}
          </button>
        </div>
      ) : null}
      {panel ? (
        <div id={detailId} data-task-detail>
          {panel.plainSummary ? (
            <p data-detail-plain-summary>一句话总结：{panel.plainSummary}</p>
          ) : null}
          <dl data-task-detail-grid>
            <dt>验收</dt>
            <dd>
              <code data-detail-acceptance>{panel.acceptance}</code>
            </dd>
            <dt>依赖</dt>
            <dd data-detail-depends>{panel.dependsText}</dd>
            <dt>写域</dt>
            <dd data-detail-scope>{panel.scopeText}</dd>
            <dt>消息</dt>
            <dd data-detail-messages>{panel.messageText}</dd>
            {panel.attemptsText ? (
              <>
                <dt>尝试</dt>
                <dd data-detail-attempts>{panel.attemptsText}</dd>
              </>
            ) : null}
            {panel.reworkNotice ? (
              // t5：返工为什么没接 —— 投递失败 / 返工第 n 次 / 已转人工。
              // 文案（含截断与全文）全部来自 viewmodel.reworkNoticeOf；这里只渲染。
              <>
                <dt>{panel.reworkNotice.label}</dt>
                <dd
                  data-detail-rework
                  data-rework-state={panel.reworkNotice.state}
                  title={panel.reworkNotice.title}
                >
                  {panel.reworkNotice.text}
                </dd>
              </>
            ) : null}
            {panel.waitReason ? (
              <>
                {/* r65：blocked 的等待说明在行内已截断，详情给全文悬停（无 title 时退回原文）。 */}
                <dt>等待</dt>
                <dd data-wait-reason title={panel.waitReasonTitle ?? panel.waitReason}>
                  {panel.waitReason}
                </dd>
              </>
            ) : null}
            {panel.cancelHistoryText ? (
              // r65：历史脏数据「已被取消但状态还写着 blocked」—— 让人看出「曾被取消」。
              <>
                <dt>取消史</dt>
                <dd data-cancel-history title={panel.cancelHistoryText}>
                  {panel.cancelHistoryText}
                </dd>
              </>
            ) : null}
            {panel.usageReason ? (
              <>
                <dt>用量</dt>
                <dd data-detail-reason>{panel.usageReason}</dd>
              </>
            ) : null}
            {panel.usageMetrics ? (
              <>
                <dt>用量</dt>
                <dd data-detail-usage>
                  <ul data-usage-metrics>
                    {panel.usageMetrics.map((metric) => (
                      <li
                        key={metric.key}
                        data-usage-metric={metric.key}
                        data-available={metric.available ? 'true' : 'false'}
                      >
                        <span data-usage-metric-label>{metric.label}</span>
                        <b data-usage-metric-value>{metric.text}</b>
                      </li>
                    ))}
                  </ul>
                </dd>
              </>
            ) : null}
            {panel.durationReason ? (
              <>
                <dt>用时</dt>
                <dd data-detail-reason>{panel.durationReason}</dd>
              </>
            ) : null}
            {panel.evidence ? (
              <>
                <dt>门禁</dt>
                <dd data-gate-evidence>
                  <span data-gate-exit data-exit-ok={panel.evidence.exitOk ? 'true' : 'false'}>
                    {panel.evidence.exitText}
                  </span>
                  <code data-gate-command>{panel.evidence.command}</code>
                  {panel.evidence.tail.length > 0 ? (
                    <pre data-gate-tail>{panel.evidence.tail.join('\n')}</pre>
                  ) : null}
                  {panel.evidence.artifacts.length > 0 ? (
                    <span data-gate-artifacts>{panel.evidence.artifacts.join(' · ')}</span>
                  ) : null}
                  <span data-gate-at>{panel.evidence.atText}</span>
                </dd>
              </>
            ) : null}
            {panel.requireRedProof || panel.redProof ? (
              // r72：先红证明（先红后绿）—— 紧跟绿门禁证据显示「无修复时新测试失败的一条证据」。
              // 有红证才展示命令/退出码/输出尾；任务要求先红证明却缺红证时只显示缺失提示，
              // 既不伪造红证也不占位；旧快照（两个字段都缺席）整行不渲染。
              <>
                <dt>红证</dt>
                <dd
                  data-detail-red-proof
                  data-red-proof-missing={panel.requireRedProof && !panel.redProof ? 'true' : 'false'}
                >
                  {panel.redProof ? (
                    <>
                      <span data-red-proof-exit data-exit-ok={String(panel.redProof.exitOk)}>
                        {panel.redProof.exitText}
                      </span>
                      <code data-red-proof-command>{panel.redProof.command}</code>
                      <pre data-red-proof-tail>{panel.redProof.tail}</pre>
                      <span data-red-proof-at>{panel.redProof.atText}</span>
                    </>
                  ) : (
                    <span data-red-proof-missing>未提交先红证明</span>
                  )}
                </dd>
              </>
            ) : null}
            {panel.review ? (
              // r42：门禁过了之后人点头了没。只认宿主写下的 `task.review`，旧快照没有就不显示。
              // dt 用「结论」而不是「验收结论」：展开区 dt 列只有 36px，两字以内的标签才不会挤成两行。
              // 顺序 = 结论 → 验人 → 理由（先回答「行不行」，再回答「谁说的」「凭什么」）。
              <>
                <dt>结论</dt>
                <dd data-detail-review data-review-verdict={panel.review.verdict} title={panel.review.title}>
                  <span data-review-verdict-text>{panel.review.verdictText}</span>
                  {' · '}
                  <span data-review-by>{panel.review.byText}</span>
                  {' · '}
                  <span data-review-reason title={panel.review.reasonText}>
                    {panel.review.reasonText}
                  </span>
                </dd>
              </>
            ) : null}
            {panel.autoReceipt ? (
              <>
                <dt>回执</dt>
                <dd data-auto-receipt title={panel.autoReceipt.title}>
                  {panel.autoReceipt.text}
                </dd>
              </>
            ) : null}
            {panel.awaitingReceipt ? (
              <>
                <dt>回执</dt>
                <dd
                  data-awaiting-receipt
                  data-awaiting-receipt-scope="detail"
                  title={panel.awaitingReceipt.title}
                >
                  {panel.awaitingReceipt.text}
                </dd>
              </>
            ) : null}
          </dl>

          {/*
           * r11 的三动作（取消 / 跳过 / 改验收）早已有允许矩阵、确认闸与宿主执行体，
           * 但 TaskTable 一直只渲染了「暂停」——这一组按钮是它们唯一的可见出口。
           * 只放在展开态：收起时任务行保持「标题 + 状态 + 用量」的紧凑形态。
           */}
          {onTaskAction === undefined ? null : (
            <div data-task-actions data-task-actions-scope="detail">
              {row.actions.map((action) => {
                const actionName = action.action
                // 暂停是行内独立按钮（见下方 data-task-action="pause"），这里不再重复渲染。
                if (actionName === 'pause') return null
                return (
                  <button
                    key={actionName}
                    type="button"
                    data-task-action={actionName}
                    data-task-id={task.id}
                    aria-label={action.ariaLabel}
                    title={action.title ?? action.reason}
                    disabled={action.disabled || taskActionBusy === true}
                    onClick={() => {
                      if (actionName === 'edit-acceptance') {
                        openAcceptanceEditor()
                        return
                      }
                      onTaskAction(taskActionCommandOf(actionName, task.id))
                    }}
                  >
                    {action.label}
                    {taskActionBusy === true ? <span data-task-action-spinner aria-hidden="true" /> : null}
                  </button>
                )
              })}
            </div>
          )}

          {editingAcceptance && onTaskAction !== undefined ? (
            <div data-acceptance-editor role="group" aria-label={`修改任务 ${task.id} 的验收命令`}>
              <div data-acceptance-editor-head>
                <span data-acceptance-editor-title>修改验收 · {task.id}</span>
              </div>
              <textarea
                data-acceptance-input
                aria-label="验收命令"
                value={acceptanceDraft}
                disabled={taskActionBusy === true}
                onChange={(event) => setAcceptanceDraft(event.currentTarget.value)}
              />
              <p data-acceptance-hint>保存后由宿主决定是否重跑门禁（已完成的任务会先重新验证）。</p>
              <div data-acceptance-actions>
                <button
                  type="button"
                  data-acceptance-cancel
                  disabled={taskActionBusy === true}
                  onClick={() => setEditingAcceptance(false)}
                >
                  取消
                </button>
                <button
                  type="button"
                  data-acceptance-save
                  disabled={taskActionBusy === true || acceptanceDraft.trim() === ''}
                  onClick={saveAcceptance}
                >
                  保存并重跑
                </button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </li>
  )
}

export function TaskTable(props: TaskTableProps): React.ReactElement {
  const {
    tasks,
    expandedTaskId,
    onToggleTask,
    grouped,
    members,
    onJump,
    closedRun,
    onTaskAction,
    taskActionBusyIds,
  } = props
  if (tasks.length === 0) {
    return (
      <EmptyState
        title="尚未生成计划"
        hint="告诉队长要达成的目标，计划落盘后会自动开跑"
        next="对队长说一句话即可"
      />
    )
  }

  if (grouped === true) {
    // 与进度环同一派生函数（AC-11）：环的比例与两个分组的计数不可能分叉。
    const overview = taskOverviewOf(tasks, expandedTaskId)
    const byId = new Map(tasks.map((task) => [task.id, task]))
    // r74：分组数据已由 taskOverviewOf 过滤（只列进行中；没有进行中时只放最近完成一个）；
    // 空组（含组头）依旧整组不渲染 —— 全部完成时只出「最近完成 · N」，不会出现「进行中 · 0」。
    // 组件不做二次过滤；环仍由 taskOverviewOf 按全量任务算，不受影响。
    const groups = (['open', 'done'] as const)
      .map((key) => ({ key, rows: overview.groups[key] }))
      .filter((group) => group.rows.length > 0)
    if (groups.length === 0) {
      // 两组都空（任务列表本身为空）：整块分组列表不渲染。
      // 环在 TaskOverview 里，仍然照常显示 0/0。
      return <React.Fragment />
    }
    return (
      <div data-region="task-list" data-grouped="true">
        {groups.map(({ key, rows }) => (
          <section key={key} data-task-group={key}>
            <div data-group-head>
              {`${GROUP_LABEL[key]} · ${rows.length}`}
            </div>
            <ul data-task-rows>
              {rows.map((row) => {
                const task = byId.get(row.id)
                if (task === undefined) return null
                return (
                  <TaskRow
                    key={row.id}
                    row={row}
                    task={task}
                    done={key === 'done'}
                    onToggleTask={onToggleTask}
                    jump={memberJumpOf(
                      { kind: 'task', roleId: task.roleId, taskId: task.id },
                      members,
                      { label: taskJumpLabelOf(task.id), taskTitle: task.title, closedRun },
                    )}
                    roleJump={memberJumpOf(
                      { kind: 'task', roleId: task.roleId, taskId: task.id },
                      members,
                      { label: roleJumpLabelOf(task.roleName), taskTitle: task.title, closedRun },
                    )}
                    onJump={onJump}
                    onTaskAction={onTaskAction}
                    taskActionBusy={taskActionBusyIds?.has(task.id) === true}
                  />
                )
              })}
            </ul>
          </section>
        ))}
      </div>
    )
  }

  return (
    <div data-region="task-list">
      <div data-task-head aria-hidden="true">
        <span data-head-cell="left">{TASK_TABLE_HEADER.left}</span>
        <span data-head-cell="token">{TASK_TABLE_HEADER.token}</span>
        <span data-head-cell="duration">{TASK_TABLE_HEADER.duration}</span>
      </div>
      <ul data-task-rows>
        {tasks.map((task) => (
          <TaskRow
            key={task.id}
            row={taskRowOf(task, expandedTaskId === task.id)}
            task={task}
            done={task.status === 'done'}
            onToggleTask={onToggleTask}
            jump={memberJumpOf(
              { kind: 'task', roleId: task.roleId, taskId: task.id },
              members,
              { label: taskJumpLabelOf(task.id), taskTitle: task.title, closedRun },
            )}
            roleJump={memberJumpOf(
              { kind: 'task', roleId: task.roleId, taskId: task.id },
              members,
              { label: roleJumpLabelOf(task.roleName), taskTitle: task.title, closedRun },
            )}
            onJump={onJump}
            onTaskAction={onTaskAction}
            taskActionBusy={taskActionBusyIds?.has(task.id) === true}
          />
        ))}
      </ul>
    </div>
  )
}

export default TaskTable
