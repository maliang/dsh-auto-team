/**
 * 可平移的无限流转画布（r14 AC-4 / AC-5 / AC-22 · r16 AC-12 / AC-13 / AC-14 · r70 时间轴）。
 *
 * 结构：`[data-flow-canvas]`（固定视口，overflow:hidden、touch-action:none）
 *      → `[data-flow-viewport]`（可平移层，`transform: translate3d(x, y, 0)`）
 *        → 角色泳道背景带 + 时间轴上带 + 左侧未开始固定区 + 边 SVG + 绝对定位节点（180×64）。
 *
 * r70 起 x = **时间**（任务开始时刻）、y = **角色泳道**（泳道内子行）；几何一律来自
 * `flowLayoutOf()` —— 组件不读 `node.column/node.row`，也不自己投影时间/分组。
 * 无 startAt 的任务进左侧「未开始 / 无时间记录」固定区。节点三行：第一行 `tN` + 标题 +
 * 状态胶囊，第二行 token · 用时，第三行角色名（`data-flow-node-role`，与泳道头同源）。
 * 时间轴上的压缩空档按 `layout.axis.gaps` 渲染断轴带，不在渲染层重算映射。
 *
 * 为什么拖动**不走 React state**：60 帧拖动如果每帧 setState，就是 60 次 re-render +
 * 重排，AC-22 的「平均帧间隔 ≤20ms」直接崩。这里 pointermove 只写
 * `viewport.style.transform`（rAF 合帧：一帧最多一次写），`pointerup` 才落 state/ref。
 *
 * 4px 阈值用**累计位移**（`Math.hypot`），不是单帧位移：单帧位移会让慢速拖动一帧一帧地
 * 触发拖动，尾随的 `click` 就把节点选中了。拖动结束后第一次 `click` 被一次性抑制
 * （`suppressClickRef`，并在 0ms 后自动清空，避免吞掉下一次真实点击）。
 *
 * 键盘（画布可聚焦）：方向键 ±24px、`Home`/`r`/`R` 复位；平移上限 ±20000px（防止把
 * 画布甩到永远找不回来的地方）。
 */
import * as React from 'react'
import type { FlowView, MemberView } from '../../shared/types.ts'
import { flowLayoutOf, memberJumpOf } from '../viewmodel.ts'
import type { MemberJumpView } from '../viewmodel.ts'

export interface FlowCanvasProps {
  flow: FlowView
  onSelectTask: (taskId: string) => void
  /** r17/r33：点节点 = 跳到执行它的子智能体会话；没有成员时退回选中任务。 */
  members?: MemberView[]
  onJump?: (jump: MemberJumpView) => void
  /** r53：所属 run 已结束（历史 / 已收口）—— 节点没成员时原因说「已结束」而不是「未派发」。 */
  closedRun?: boolean
}

/** 平移上限（±）：与 DESIGN §2.4 一致，够远但不会迷失。 */
export const FLOW_PAN_LIMIT = 20000
/** 拖动判定阈值（累计位移，px）。 */
export const FLOW_DRAG_THRESHOLD = 4
/** 键盘单步（px）。 */
export const FLOW_KEY_STEP = 24
/** 复位动画时长（ms）—— 与 styles.ts 的 transition 一致。 */
const RESET_MS = 180

function clampPan(value: number): number {
  return Math.max(-FLOW_PAN_LIMIT, Math.min(FLOW_PAN_LIMIT, value))
}

/**
 * 任务边的端点：`key` 契约是 `<from>-><to>`（t1 的 `flowLayoutOf` 产出），
 * 组件不重新推导依赖，只按契约切开，供 `data-from` / `data-to` 与悬停高亮关联。
 * 切不开（脏 key）返回空串，宁可不高亮也不猜错关联。
 */
export function edgeEndpointsOf(key: string): { from: string; to: string } {
  const split = key.indexOf('->')
  if (split <= 0) return { from: '', to: '' }
  const from = key.slice(0, split)
  const to = key.slice(split + 2)
  if (to === '') return { from: '', to: '' }
  return { from, to }
}

export function FlowCanvas(props: FlowCanvasProps): React.ReactElement {
  const { flow, onSelectTask, members, onJump, closedRun } = props
  const layout = React.useMemo(() => flowLayoutOf(flow), [flow])
  const instanceId = React.useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const markerId = `auto-team-flow-arrow-${instanceId}`

  const viewportRef = React.useRef<HTMLDivElement | null>(null)
  const panRef = React.useRef({ x: 0, y: 0 })
  const frameRef = React.useRef<number | null>(null)
  const pendingRef = React.useRef<{ x: number; y: number } | null>(null)
  const dragRef = React.useRef<{
    pointerId: number
    startX: number
    startY: number
    baseX: number
    baseY: number
    moved: boolean
  } | null>(null)
  const suppressClickRef = React.useRef(false)
  const resetTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const [dragging, setDragging] = React.useState(false)
  const [resetting, setResetting] = React.useState(false)
  /** 当前被鼠标悬停/键盘聚焦的节点：只影响边的明暗，不改布局。 */
  const [hoverNodeId, setHoverNodeId] = React.useState<string | null>(null)
  /**
   * 悬停高亮的有效值：轮询刷新可能把悬停中的节点删掉，而节点消失后不会再有
   * pointerleave —— 不在这里收口，就会留下「全部边永久降噪」的幽灵状态。
   */
  const focusNodeId = React.useMemo(() => {
    if (hoverNodeId === null) return null
    return layout.nodes.some(({ node }) => node.id === hoverNodeId) ? hoverNodeId : null
  }, [hoverNodeId, layout])

  const paint = React.useCallback((x: number, y: number) => {
    const viewport = viewportRef.current
    if (viewport === null) return
    viewport.style.transform = `translate3d(${x}px, ${y}px, 0)`
  }, [])

  /** rAF 合帧：同一帧内的多次 pointermove 只保留最后一次待写值。 */
  const schedulePaint = React.useCallback(
    (x: number, y: number) => {
      panRef.current = { x, y }
      if (typeof requestAnimationFrame !== 'function') {
        paint(x, y)
        return
      }
      pendingRef.current = { x, y }
      if (frameRef.current !== null) return
      frameRef.current = requestAnimationFrame(() => {
        frameRef.current = null
        const next = pendingRef.current
        pendingRef.current = null
        if (next !== null) paint(next.x, next.y)
      })
    },
    [paint],
  )

  const cancelFrame = React.useCallback(() => {
    if (frameRef.current === null) return
    if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frameRef.current)
    frameRef.current = null
  }, [])

  const resetView = React.useCallback(() => {
    cancelFrame()
    pendingRef.current = null
    panRef.current = { x: 0, y: 0 }
    setDragging(false)
    setResetting(true)
    paint(0, 0)
    if (resetTimerRef.current !== null) clearTimeout(resetTimerRef.current)
    resetTimerRef.current = setTimeout(() => {
      resetTimerRef.current = null
      setResetting(false)
    }, RESET_MS)
  }, [cancelFrame, paint])

  React.useEffect(() => {
    return () => {
      cancelFrame()
      if (resetTimerRef.current !== null) clearTimeout(resetTimerRef.current)
    }
  }, [cancelFrame])

  const clearSuppressLater = () => {
    // `click` 在 pointerup 之后、同一个任务里同步派发；0ms 定时器在它之后才跑，
    // 所以既能抑制「拖动尾随的一次点击」，又不会吞掉下一次真实点击。
    setTimeout(() => {
      suppressClickRef.current = false
    }, 0)
  }

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    const target = event.target as HTMLElement | null
    if (target !== null && target.closest('[data-canvas-reset]') !== null) return
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      baseX: panRef.current.x,
      baseY: panRef.current.y,
      moved: false,
    }
    suppressClickRef.current = false
  }

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (drag === null || drag.pointerId !== event.pointerId) return
    const dx = event.clientX - drag.startX
    const dy = event.clientY - drag.startY
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < FLOW_DRAG_THRESHOLD) return
      drag.moved = true
      setDragging(true)
      setResetting(false)
      if (resetTimerRef.current !== null) {
        clearTimeout(resetTimerRef.current)
        resetTimerRef.current = null
      }
      try {
        event.currentTarget.setPointerCapture(event.pointerId)
      } catch {
        // 老浏览器/合成事件没有 pointer capture：不影响平移，只是移出画布后收不到 move。
      }
    }
    schedulePaint(clampPan(drag.baseX + dx), clampPan(drag.baseY + dy))
  }

  const onPointerEnd = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (drag === null || drag.pointerId !== event.pointerId) return
    dragRef.current = null
    if (!drag.moved) return
    suppressClickRef.current = true
    clearSuppressLater()
    setDragging(false)
    try {
      event.currentTarget.releasePointerCapture(event.pointerId)
    } catch {
      // 同上：没捕获成功就不用释放。
    }
  }

  const onClickCapture = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!suppressClickRef.current) return
    suppressClickRef.current = false
    event.preventDefault()
    event.stopPropagation()
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const { key } = event
    if (key === 'Home' || key === 'r' || key === 'R') {
      event.preventDefault()
      resetView()
      return
    }
    let dx = 0
    let dy = 0
    if (key === 'ArrowLeft') dx = -FLOW_KEY_STEP
    else if (key === 'ArrowRight') dx = FLOW_KEY_STEP
    else if (key === 'ArrowUp') dy = -FLOW_KEY_STEP
    else if (key === 'ArrowDown') dy = FLOW_KEY_STEP
    else return
    event.preventDefault()
    schedulePaint(clampPan(panRef.current.x + dx), clampPan(panRef.current.y + dy))
  }

  const empty = layout.nodes.length === 0
  const axis = layout.axis
  const backlog = layout.backlog
  const lastLane = layout.lanes[layout.lanes.length - 1]
  const lanesBottom = lastLane === undefined ? layout.height : lastLane.y + lastLane.height
  // 刻度网格线从轴内 28px 处垂到最后一泳道底（无泳道时高度为 0，绝不出现负值）。
  const tickLineHeight = axis === null ? 0 : Math.max(0, lanesBottom - (axis.y + 28))

  if (empty) {
    return (
      <section data-region="task-flow" aria-label="任务流转">
        <p data-flow-empty>计划里还没有任务，落盘后这里会画出依赖关系</p>
      </section>
    )
  }

  return (
    <section data-region="task-flow" aria-label="任务流转">
      <div
        data-flow-canvas
        data-dragging={dragging ? 'true' : undefined}
        data-resetting={resetting ? 'true' : undefined}
        tabIndex={0}
        role="group"
        aria-label={`任务流转图，横向时间轴，纵向角色泳道，可拖动平移，方向键移动，R 键重置${
          axis !== null && axis.gaps.length > 0
            ? `，时间轴省略了 ${axis.gaps.length} 段空白`
            : ''
        }`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onClickCapture={onClickCapture}
        onKeyDown={onKeyDown}
      >
        <div
          data-flow-viewport
          ref={viewportRef}
          style={{ width: `${layout.width}px`, height: `${layout.height}px` }}
        >
          {layout.lanes.map((lane) => (
            <div
              key={lane.key}
              data-flow-lane
              data-lane-index={String(lane.index)}
              data-role-id={lane.roleId}
              style={{ top: lane.y, width: layout.width - 24, height: lane.height }}
            >
              <div
                data-flow-lane-head
                style={{ top: lane.headY - lane.y }}
                title={`角色泳道 ${lane.name}，${lane.count} 个任务`}
                aria-label={`角色泳道 ${lane.name}，${lane.count} 个任务`}
              >
                <span data-flow-lane-name title={lane.name}>
                  {lane.name}
                </span>
                <span data-flow-lane-count>{`×${lane.count}`}</span>
              </div>
            </div>
          ))}
          {axis === null ? null : (
            <div
              data-flow-axis
              aria-hidden="true"
              style={{ left: axis.x, top: axis.y, width: axis.width, height: axis.height }}
            >
              {axis.ticks.map((tick) => (
                <span
                  key={tick.at}
                  data-flow-tick
                  data-tick-align={tick.align}
                  data-tick-at={String(tick.at)}
                  title={tick.title}
                  style={{ left: tick.x - axis.x }}
                >
                  {tick.label}
                </span>
              ))}
              {axis.ticks.map((tick) => (
                <span
                  key={`line-${tick.at}`}
                  data-flow-tick-line
                  style={{ left: tick.x - axis.x, height: tickLineHeight }}
                />
              ))}
              {axis.gaps.map((gap) => (
                <span
                  key={`gap-${gap.from}`}
                  data-flow-gap
                  data-gap-from={gap.from}
                  data-gap-to={gap.to}
                  data-gap-duration-ms={gap.durationMs}
                  style={{ left: gap.x - axis.x, width: gap.width }}
                  title={gap.title}
                >
                  {gap.label}
                </span>
              ))}
            </div>
          )}
          {backlog === null ? null : (
            <div
              data-flow-backlog
              style={{
                left: backlog.x,
                top: backlog.y,
                width: backlog.width,
                height: backlog.height,
              }}
              title={`未开始 / 无时间记录，${backlog.count} 个任务`}
              aria-label={`未开始 / 无时间记录，${backlog.count} 个任务`}
            >
              <div data-flow-backlog-head>
                <span>未开始 / 无时间记录</span>
                <span data-flow-backlog-count>{`×${backlog.count}`}</span>
              </div>
            </div>
          )}
          <svg
            data-flow-edges
            width={layout.width}
            height={layout.height}
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            aria-hidden="true"
          >
            <defs>
              <marker
                id={`${markerId}-done`}
                data-flow-arrow="done"
                viewBox="0 0 8 8"
                refX="8"
                refY="4"
                markerWidth="8"
                markerHeight="8"
                markerUnits="userSpaceOnUse"
                orient="auto-start-reverse"
              >
                <path d="M 0 0 L 8 4 L 0 8 Z" />
              </marker>
              <marker
                id={`${markerId}-undone`}
                data-flow-arrow="undone"
                viewBox="0 0 8 8"
                refX="8"
                refY="4"
                markerWidth="8"
                markerHeight="8"
                markerUnits="userSpaceOnUse"
                orient="auto-start-reverse"
              >
                <path d="M 0 0 L 8 4 L 0 8 Z" />
              </marker>
            </defs>
            {layout.edges.map((edge) => {
              const ends = edgeEndpointsOf(edge.key)
              // 悬停/聚焦某个节点：它的入边与出边保持高亮，其余边降噪（具体数值在 styles.ts）。
              const related =
                focusNodeId !== null &&
                (ends.from === focusNodeId || ends.to === focusNodeId)
              return (
                <path
                  key={edge.key}
                  data-flow-edge={edge.key}
                  data-from={ends.from}
                  data-to={ends.to}
                  data-edge-focus={focusNodeId === null ? undefined : related ? 'on' : 'off'}
                  data-upstream-done={edge.upstreamDone ? 'true' : 'false'}
                  d={edge.d}
                  fill="none"
                  markerEnd={`url(#${markerId}-${edge.upstreamDone ? 'done' : 'undone'})`}
                />
              )
            })}
          </svg>
          {layout.nodes.map(({ node, cell, x, y, laneIndex, row, zone }) => {
            // 三入口同一判定：能不能跳、跳到谁、为什么不能跳，都由 memberJumpOf 一次给出。
            const jump = memberJumpOf(
              { kind: 'node', roleId: node.roleId, taskId: node.id },
              members,
              { title: cell.title, label: cell.label, taskTitle: cell.taskTitle, closedRun },
            )
            return (
              <button
                key={node.id}
                type="button"
                data-flow-node={node.id}
                data-status={node.status}
                data-flow-lane-index={String(laneIndex)}
                data-flow-zone={zone}
                data-flow-row={String(row)}
                data-member-jump={jump.available ? 'available' : 'unavailable'}
                data-member-id={jump.memberId}
                style={{ left: `${x}px`, top: `${y}px` }}
                title={jump.title}
                aria-label={jump.label}
                onPointerEnter={() => setHoverNodeId(node.id)}
                onPointerLeave={() =>
                  setHoverNodeId((current) => (current === node.id ? null : current))
                }
                onFocus={() => setHoverNodeId(node.id)}
                onBlur={() =>
                  setHoverNodeId((current) => (current === node.id ? null : current))
                }
                onClick={() => {
                  // 可跳转：有 onJump 就打开成员会话；不可跳转：先把原因交上去（禁止静默），
                  // 两种情况都保留原有的「选中任务并定位」行为作为回退。
                  if (jump.available) {
                    if (onJump !== undefined) {
                      onJump(jump)
                      return
                    }
                  } else {
                    onJump?.(jump)
                  }
                  onSelectTask(node.id)
                }}
              >
                <span data-flow-line="title">
                  <span data-flow-node-id>{node.id}</span>
                  <span data-flow-node-title title={node.title}>
                    {cell.taskTitle}
                  </span>
                  <span data-flow-status data-tone={cell.tone}>
                    {cell.statusText}
                  </span>
                </span>
                <span data-flow-line="meta">
                  <span data-cell="token" data-usage-source={node.usage.source}>
                    {cell.tokenText}
                  </span>
                  <span data-flow-sep aria-hidden="true">
                    ·
                  </span>
                  <span data-cell="duration" data-duration-state={node.duration.state}>
                    {cell.durationText}
                  </span>
                </span>
                <span data-flow-line="role">
                  <span data-flow-node-role title={cell.roleText}>
                    {cell.roleText}
                  </span>
                </span>
              </button>
            )
          })}
        </div>
        <button
          type="button"
          data-canvas-reset
          aria-label="重置画布视图"
          onClick={resetView}
        >
          重置视图
        </button>
        <p
          data-flow-legend
          title="实线：上游任务已完成；虚线：上游任务未完成。横轴是任务开始时间（本地时区），纵轴是角色泳道"
        >
          <span data-legend-line="solid" aria-hidden="true" />
          {'实线 = 上游已完成'}
          <span data-legend-line="dashed" aria-hidden="true" />
          {'虚线 = 上游未完成'}
        </p>
      </div>
    </section>
  )
}

export default FlowCanvas
