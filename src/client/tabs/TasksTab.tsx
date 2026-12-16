/**
 * 「任务」页（r14 AC-4 / AC-7 / AC-10 / AC-11；r17 加 run 切换与成员导航）。
 *
 * 组成（DESIGN §1 的自上而下顺序）：
 *   `RunSwitcher`（进行中 run 的行列表；没有进行中的 run 时显示最后一条，r18b t2）
 *   → `RunHeader`（run 头：计划状态、开始时间、合计 token/用时、暂停）
 *   → `RoleGrid`（角色卡片 2 列：状态/当前任务/用量/用时，点卡片打开子智能体）
 *   → `TaskOverview`（左进度环 + 右「未完成/已完成」分组列表，任务行可打开子智能体）
 *   → `FlowCanvas`（r75 竖向阶段流程画布，点节点打开执行该节点的子智能体）
 *
 * 为什么没有「派发」按钮（AC-11）：计划落盘后由宿主自动派发，界面上**不允许**出现一个
 * 「点了也常常失败」的派发按钮。用户能做的只有暂停/继续与任务级可逆动作。
 *
 * 数据全部来自 `buildRunDetail({snapshot})` —— 与左栏历史详情共用同一个装配函数（AC-18），
 * 所以两处的任务表不可能出现不同的 token/用时。历史 run 走显式的 `runDetail` 分支，
 * 且**不提供成员导航**（历史快照没有成员/消息，导过去只会是空页）。
 */
import * as React from 'react'
import type { PanelAction, PlanStatus, PanelSnapshot } from '../../shared/types.ts'
import type { TabProps } from '../Panel.tsx'
import {
  actFeedback,
  awaitingReceiptSummaryOf,
  buildRunDetail,
  hintOf,
  isClosedRun,
  planGoalOf,
  stageOfDetail,
} from '../viewmodel.ts'
import type { InflightState, MemberJumpView, RunStageView } from '../viewmodel.ts'
import { activeRunRowsOf, tasksEmptyStateOf } from '../nav.ts'
import { jumpToMemberSession } from '../member-nav.ts'
import { RunHeader } from '../views/RunHeader.tsx'
import { RunSwitcher } from '../views/RunSwitcher.tsx'
import { RunCloseAction } from '../views/RunCloseAction.tsx'
import { RoleGrid } from '../views/RoleCard.tsx'
import { TaskOverview } from '../views/TaskOverview.tsx'
import { FlowCanvas } from '../views/FlowCanvas.tsx'
import { RunDetails } from '../views/RunDetails.tsx'
import { EmptyState } from '../views/EmptyState.tsx'
import { scrollToTaskRow, useExpandedTask, useTabScroll } from './rows.ts'

/** 派发在途指示：`dispatching` 由快照状态给出，`dispatched` 是离开派发态后的 3 秒成功提示。 */
const DISPATCHED_FLASH_MS = 3_000

function useInflight(snapshot: PanelSnapshot | undefined): InflightState {
  const [flashed, setFlashed] = React.useState(false)
  const previous = React.useRef<PlanStatus | undefined>(undefined)
  const status = snapshot?.planStatus
  const absent = snapshot === undefined

  React.useEffect(() => {
    const before = previous.current
    previous.current = status
    if (before !== 'dispatching' || status === 'dispatching' || absent) return undefined
    setFlashed(true)
    const timer = setTimeout(() => setFlashed(false), DISPATCHED_FLASH_MS)
    return () => clearTimeout(timer)
  }, [status, absent])

  if (status === 'dispatching') return 'dispatching'
  return flashed ? 'dispatched' : 'idle'
}

export function TasksTab(props: TabProps): React.ReactElement {
  const scroll = useTabScroll('tasks')
  const [expanded, toggleTask, expandTask] = useExpandedTask('tasks')
  const snapshot = props.snapshot
  // 历史 run 只有宿主下发的详情，没有 members/messages —— 成员导航必须关掉。
  const historicalRunId =
    props.detailRunId !== null && props.detailRunId !== snapshot?.runId ? props.detailRunId : null
  const detail = React.useMemo(
    () =>
      historicalRunId === null
        ? buildRunDetail({ snapshot: snapshot ?? null })
        : buildRunDetail(
            { snapshot: snapshot ?? null, runDetail: props.detail ?? undefined },
            historicalRunId,
          ),
    [snapshot, props.detail, historicalRunId],
  )
  const inflight = useInflight(snapshot)
  // r26：run 头的阶段与卡片/历史行同源。当前 run 优先用宿主下发的 `runCounts`
  // （t1 已补齐），缺省时从真实任务/成员列表派生；历史 run 无成员信息，members 保持 undefined。
  const stage = React.useMemo<RunStageView | undefined>(() => {
    if (detail === null) return undefined
    const current = historicalRunId === null && snapshot !== undefined
    const counts = current && snapshot.runCounts !== undefined ? snapshot.runCounts : {}
    // 快照里的 members 已是宿主过滤掉 retired 绑定后的列表（见 bridge 的计数口径），
    // 这里不再按状态二次过滤 —— 否则「已完成但绑定还在」的成员会被漏算成 0。
    const memberCount = current ? (snapshot.members ?? []).length : undefined
    return stageOfDetail(detail, memberCount === undefined ? counts : { ...counts, members: memberCount })
  }, [detail, historicalRunId, snapshot])
  // r21：目标与修订史只存在于**当前 run** 的快照上（历史 run 的 RunDetailView 没有 goal/revisions）。
  // 历史视图整块不传，run 头不占位。
  const planGoal = React.useMemo(() => {
    if (historicalRunId !== null || snapshot === undefined || detail === null) return null
    if (detail.runId !== snapshot.runId) return null
    return planGoalOf(snapshot.goal, snapshot.revisions, snapshot.runId)
  }, [historicalRunId, snapshot, detail])
  // 历史详情读取中（D3）：失败后 libraryError 非空，此时既不是 loading，也不能禁用 run 行，
  // 否则用户会被困在「读不到」的页面里连当前 run 都点不回去。
  const detailLoading =
    historicalRunId !== null && detail === null && props.libraryError === null
  // r18b t2：顶部只放「进行中的 run」行（没有则一条最后 run 的兜底行），
  // 展示字段与历史列表同一套投影（`runSummaryRowOf`），不再有切换器/返回按钮。
  const runRows = React.useMemo(
    () => activeRunRowsOf({ snapshot, selectedRunId: historicalRunId }),
    [snapshot, historicalRunId],
  )
  const taskIds = React.useMemo(
    () => (detail === null ? [] : detail.tasks.map((task) => task.id)),
    [detail],
  )
  // r9：成员名单要跟着**正在看的那个 run** 走。当前 run 用快照（宿主已过滤 retired），
  // 历史 run 用它自己的详情（r54 起 `RunDetailView.members` 与快照同口径）。
  // 旧实现历史 run 一律拿空数组 → 角色卡/任务行/流程节点三处全判「不可跳」，
  // 而卡片本身还写着「派发中」，用户看到的就是「点了没反应」。
  const members = historicalRunId === null ? (snapshot?.members ?? []) : (detail?.members ?? [])
  // r53/r9：结束判定同样只看**这个 run 自己**的计划态 —— 不再 `historicalRunId !== null ||`
  // 一律算结束（那会把还在派发中的旧 run 说成「该运行已结束，子智能体会话已回收」）。
  // 宿主没给 members 时列表保持空，原因落回「未派发」，不伪造成员。
  const closedRun =
    historicalRunId === null
      ? snapshot !== undefined && isClosedRun({ status: snapshot.planStatus ?? 'draft' })
      : detail !== null && isClosedRun({ status: detail.planStatus })
  // r33：待回执的聚合提示（只回答「有几件事」，是哪几行由任务行自己的标记回答）。
  const awaitingReceipt = React.useMemo(
    () => awaitingReceiptSummaryOf(detail === null ? [] : detail.tasks),
    [detail],
  )
  // r33：三入口共用一份「点了没跳成」的原因；成功时清空（占位折叠为零高，不留空行）。
  const [jumpNotice, setJumpNotice] = React.useState<string | null>(null)
  // t2：单卡暂停/继续的在飞态与结局。按钮固定渲染（disabled 由矩阵给），
  // 失败/成功都往 live region 写一句人话 —— 不许「点了没反应」。
  /** 逐任务在飞集合：一张卡的动作在飞时**只禁用那张卡**，不能静默吞掉别的卡片的点击。 */
  const [taskActionBusyIds, setTaskActionBusyIds] = React.useState<ReadonlySet<string>>(new Set())
  const taskActionBusyRef = React.useRef(new Set<string>())
  const [taskActionNotice, setTaskActionNotice] = React.useState<string | null>(null)

  /**
   * 角色卡 / 任务行 / 流程图节点的唯一落地动作：判定已由 `memberJumpOf` 做完，
   * 这里只负责「调宿主会话服务 + 把结局翻成人话」。任何没跳成的情况都要留一行原因。
   */
  const jumpToMember = (jump: MemberJumpView): void => {
    setJumpNotice(jumpToMemberSession(jump))
  }
  // r53：历史 run 也传 jumpToMember —— 结束的 run 不再整体置空，而是由 `closedRun` 语义
  // 给「该运行已结束，子智能体会话已回收」；成员仍在当前快照里（还活着）时照常可跳。
  // 写操作 onTaskAction 仍保持 undefined：只读快照不提供写入口。
  const onJump = jumpToMember

  /**
   * 单卡暂停/继续：动作名与 taskId 由 viewmodel 纯函数给出（组件不拼动作字面量）。
   * 解包走 `actFeedback` + `hintOf` —— `rejected` 也要有一句可读文案。
   */
  const runTaskAction = (action: Extract<PanelAction, { taskId: string }>): void => {
    // 同步守卫（ref）防止同一张卡在同一帧里被连点两次；不同卡片可以并行操作。
    if (taskActionBusyRef.current.has(action.taskId)) return
    taskActionBusyRef.current.add(action.taskId)
    setTaskActionBusyIds(new Set(taskActionBusyRef.current))
    setTaskActionNotice(null)
    void actFeedback(props.act, action)
      .then((feedback) => setTaskActionNotice(hintOf(feedback) ?? null))
      .finally(() => {
        taskActionBusyRef.current.delete(action.taskId)
        setTaskActionBusyIds(new Set(taskActionBusyRef.current))
      })
  }
  // 历史 run 是只读快照：不提供单卡暂停入口（与 onJump 同一纪律）。
  const onTaskAction = historicalRunId === null ? runTaskAction : undefined

  const selectRun = (runId: string): void => {
    if (runId === '') return
    if (runId === snapshot?.runId) {
      if (props.detailRunId !== null) props.closeRun()
      return
    }
    if (runId === historicalRunId) return
    void props.openRun(runId)
  }

  const runRowsBar =
    runRows === null ? null : (
      // r24：残留计划的卡下方注入「终止计划」（二次确认 + 失败原因都在 RunCloseAction 里）；
      // 普通卡不传额外节点，结构与 r18 完全一致。
      <RunSwitcher
        view={runRows}
        onSelect={selectRun}
        busy={detailLoading}
        residualAction={(row) =>
          row.residualBadge === undefined ? null : (
            <RunCloseAction
              runId={row.runId}
              badge={row.residualBadge}
              act={props.act}
              variant="card"
            />
          )
        }
      />
    )

  if (detail === null) {
    const empty = tasksEmptyStateOf({
      historicalRunId,
      libraryError: props.libraryError,
    })
    return (
      <div data-region="tasks-tab" data-tab-scroll="tasks" ref={scroll.ref} onScroll={scroll.onScroll}>
        {runRowsBar}
        <EmptyState title={empty.title} hint={empty.hint} next={empty.next} />
      </div>
    )
  }

  return (
    <div data-region="tasks-tab" data-tab-scroll="tasks" ref={scroll.ref} onScroll={scroll.onScroll}>
      {runRowsBar}
      <RunHeader
        detail={detail}
        paused={historicalRunId === null ? props.paused : false}
        pauseBusy={historicalRunId === null ? props.pauseBusy : undefined}
        inflight={inflight}
        // 历史 run 是只读快照：团队级暂停属于「当前 run」的写操作，绝不能挂在历史详情上
        // （旧实现把 onTogglePause 一并传下去：用户在历史 run 上点「暂停团队」会真的冻结当前团队）。
        onTogglePause={historicalRunId === null ? props.onTogglePause : undefined}
        plan={planGoal}
        stage={stage}
      />
      {awaitingReceipt !== null ? (
        // 放在 run 头下方：用户和队长一眼能看到「有人停了、只差回执」，不必先翻任务列表。
        <p data-awaiting-receipt-summary title={awaitingReceipt.title}>
          {awaitingReceipt.text}
        </p>
      ) : null}
      {/* 常驻 live region：内容为空时折叠为零高（不占位），换文案时读屏才会播报。 */}
      <p
        role="status"
        aria-live="polite"
        data-member-jump-notice
        data-empty={jumpNotice === null ? 'true' : undefined}
      >
        {jumpNotice ?? ''}
      </p>
      {/* t2：单卡暂停/继续的结局（成功记一条账本文案，拒绝原样显示宿主原因）。 */}
      <p
        role="status"
        aria-live="polite"
        data-task-action-notice
        data-empty={taskActionNotice === null ? 'true' : undefined}
      >
        {taskActionNotice ?? ''}
      </p>
      <RoleGrid
        roles={detail.roles}
        members={members}
        tasks={detail.tasks}
        onJump={onJump}
        closedRun={closedRun}
      />
      <TaskOverview
        tasks={detail.tasks}
        expandedTaskId={expanded}
        onToggleTask={(taskId) => toggleTask(taskId)}
        members={members}
        onJump={onJump}
        closedRun={closedRun}
        onTaskAction={onTaskAction}
        taskActionBusyIds={taskActionBusyIds}
      />
      <FlowCanvas
        flow={detail.flow}
        members={members}
        onJump={onJump}
        closedRun={closedRun}
        onSelectTask={(taskId) => {
          // 跳转由节点自己的 onJump 负责；这里只保留「选中并滚到任务行」的回退行为。
          expandTask(taskId)
          if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(() => scrollToTaskRow(taskId, taskIds))
          } else {
            scrollToTaskRow(taskId, taskIds)
          }
        }}
      />
      {/* r11 的写域占用 / 执行痕迹数据一直随快照下发，但这些信息此前没有任何可见出口。 */}
      {historicalRunId === null ? <RunDetails snapshot={snapshot} /> : null}
    </div>
  )
}

export default TasksTab
