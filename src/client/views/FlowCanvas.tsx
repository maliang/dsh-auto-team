/**
 * 角色泳道流程画布（r82，取代 r81 的并行链路分线）。
 *
 * 结构：`[data-flow-canvas]` 视口（固定高度上限 480px、溢出隐藏、可拖拽平移）
 *      → `[data-flow-viewport]` 内容层（内联 width/height + translate3d 平移）
 *        → 依赖连线 SVG（有效依赖边 from→to：同列上下直连、跨列走列间走廊 + 8×8 箭头）
 *        → 角色列（同一角色一列；列头：序号/图标/角色名/×N + 卡片按钮单列纵向）
 *      → `[data-flow-legend]`（画布下方文档流；并列或多线时出现）
 *
 * 几何一律来自纯函数 `flowLayoutOf(flow, width)` —— 组件只量宽度、渲染、派发点击与平移；
 * 平移夹紧/阈值/键盘步进/复位几何来自 `flowDragMoved`/`flowPanMaxOf`/`clampFlowPan`/`flowPanByKey`。
 * 拖拽仅在累计位移达到阈值后才算拖动（并捕获指针、抑制紧随的 click）；子元素点击只由
 * button 自身的 onClick 处理，不因 pointerdown 被吞。
 */
import * as React from 'react'
import type { FlowView, MemberView } from '../../shared/types.ts'
import {
  clampFlowPan,
  durationTitleOf,
  FLOW_KEY_STEP,
  flowDragMoved,
  flowLayoutOf,
  flowPanByKey,
  flowPanMaxOf,
  memberJumpOf,
} from '../viewmodel.ts'
import type { FlowIconKind, FlowPan, MemberJumpView } from '../viewmodel.ts'

export interface FlowCanvasProps {
  flow: FlowView
  onSelectTask: (taskId: string) => void
  /** r17/r33：点节点 = 跳到执行它的子智能体会话；没有成员时退回选中任务。 */
  members?: MemberView[]
  onJump?: (jump: MemberJumpView) => void
  /** r53：所属 run 已结束（历史 / 已收口）—— 节点没成员时原因说「已结束」而不是「未派发」。 */
  closedRun?: boolean
}

/** 首帧未量到宽度时的缺省值：右栏 320 扣掉区域左右内边距 24 后 = 296。 */
export const FLOW_DEFAULT_WIDTH = 296

/** 首帧未量到高度时的缺省值（与视口上限一致的保守值；量到后立即替换）。 */
export const FLOW_DEFAULT_HEIGHT = 480

/** 阶段图标路径（16×16 viewBox，无外部依赖；只作装饰，语义由阶段名承担）。 */
const STAGE_ICON_PATHS: Record<FlowIconKind, string> = {
  doc: 'M3.5 2.5h6l3 3v8h-9z M9.5 2.5v3h3',
  design: 'M3 13l1-4 6-6 3 3-6 6z M9 4l3 3',
  code: 'M5.5 5L2.5 8l3 3 M10.5 5l3 3-3 3 M9 3.5L7 12.5',
  check: 'M2.5 8.5l3 3 7-7',
  review: 'M2.5 3.5h11v8h-6l-2.5 2v-2h-2.5z',
  generic: 'M8 2.5l5.5 5.5L8 13.5 2.5 8z',
}

interface FlowSize {
  width: number
  height: number
}

interface FlowDragState {
  pointerId: number
  startX: number
  startY: number
  base: FlowPan
  moved: boolean
}

const RESET_ANIMATION_MS = 180

export function FlowCanvas(props: FlowCanvasProps): React.ReactElement {
  const { flow, onSelectTask, members, onJump, closedRun } = props
  const empty = flow.nodes.length === 0
  const canvasRef = React.useRef<HTMLDivElement | null>(null)
  const viewportRef = React.useRef<HTMLDivElement | null>(null)
  const focusedNodeIdRef = React.useRef<string | null>(null)
  const panRef = React.useRef<FlowPan>({ x: 0, y: 0 })
  const dragRef = React.useRef<FlowDragState | null>(null)
  const frameRef = React.useRef<number | null>(null)
  const pendingRef = React.useRef<FlowPan | null>(null)
  const suppressClickRef = React.useRef(false)
  const resetTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const [size, setSize] = React.useState<FlowSize>({ width: 0, height: 0 })
  const [dragging, setDragging] = React.useState(false)
  const [panned, setPanned] = React.useState(false)
  const [resetting, setResetting] = React.useState(false)

  const layout = React.useMemo(
    () => flowLayoutOf(flow, size.width > 0 ? size.width : FLOW_DEFAULT_WIDTH),
    [flow, size.width],
  )

  // 视口尺寸（Node 无布局时恒 0 → 不可平移；SSR/测试环境保持静态渲染）。
  const bounds = React.useMemo(
    () => flowPanMaxOf(layout.width, layout.height, size.width, size.height),
    [layout.width, layout.height, size.width, size.height],
  )
  const boundsRef = React.useRef(bounds)
  boundsRef.current = bounds
  // 尚未量到视口（size 0：首帧 / 无布局环境）时不可平移，避免在得到视口尺寸前把整图当溢出。
  const canPan = !empty && size.width > 0 && size.height > 0 && (bounds.maxX > 0 || bounds.maxY > 0)

  const paint = React.useCallback((next: FlowPan): void => {
    panRef.current = next
    const el = viewportRef.current
    if (el !== null) el.style.transform = `translate3d(${next.x}px, ${next.y}px, 0)`
    setPanned(next.x !== 0 || next.y !== 0)
  }, [])

  const schedulePaint = React.useCallback(
    (next: FlowPan): void => {
      pendingRef.current = next
      if (frameRef.current !== null) return
      if (typeof requestAnimationFrame !== 'function') {
        pendingRef.current = null
        paint(next)
        return
      }
      frameRef.current = requestAnimationFrame(() => {
        frameRef.current = null
        const pending = pendingRef.current
        pendingRef.current = null
        if (pending !== null) paint(pending)
      })
    },
    [paint],
  )

  const resetPan = React.useCallback(
    (animate: boolean): void => {
      if (frameRef.current !== null) {
        cancelAnimationFrame(frameRef.current)
        frameRef.current = null
      }
      pendingRef.current = null
      if (resetTimerRef.current !== null) {
        clearTimeout(resetTimerRef.current)
        resetTimerRef.current = null
      }
      setDragging(false)
      paint({ x: 0, y: 0 })
      if (animate) {
        setResetting(true)
        resetTimerRef.current = setTimeout(() => {
          resetTimerRef.current = null
          setResetting(false)
        }, RESET_ANIMATION_MS)
      } else {
        setResetting(false)
      }
    },
    [paint],
  )

  // 量测 `[data-flow-canvas]` 的 clientWidth / clientHeight（不含边框）；空态分支不渲染画布，
  // 所以 effect 依赖 [empty]，从空态变为有数据时重新绑定观察器。
  React.useLayoutEffect(() => {
    if (empty) return
    const el = canvasRef.current
    if (el === null) return
    const apply = (rawW: number, rawH: number): void => {
      const w = rawW > 0 && Number.isFinite(rawW) ? rawW : 0
      const h = rawH > 0 && Number.isFinite(rawH) ? rawH : 0
      if (w === 0 || h === 0) return
      setSize((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }))
    }
    const measure = () => apply(el.clientWidth, el.clientHeight)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect
      if (rect !== undefined) apply(rect.width, rect.height)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [empty])

  // 布局尺寸变化（换 run / 改宽 / 省略号收窄）后把已有平移量夹回新范围；只夹紧，不重置。
  React.useLayoutEffect(() => {
    if (empty) {
      if (frameRef.current !== null) {
        cancelAnimationFrame(frameRef.current)
        frameRef.current = null
      }
      pendingRef.current = null
      if (resetTimerRef.current !== null) {
        clearTimeout(resetTimerRef.current)
        resetTimerRef.current = null
      }
      dragRef.current = null
      panRef.current = { x: 0, y: 0 }
      if (viewportRef.current !== null) viewportRef.current.style.transform = ''
      setPanned(false)
      setDragging(false)
      setResetting(false)
      return
    }
    const current = panRef.current
    const next = clampFlowPan(current, bounds.maxX, bounds.maxY)
    if (next.x !== current.x || next.y !== current.y) paint(next)
  }, [empty, bounds.maxX, bounds.maxY, paint])

  // 卸载：取消未执行的 rAF / 复位定时器。
  React.useEffect(
    () => () => {
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current)
      if (resetTimerRef.current !== null) clearTimeout(resetTimerRef.current)
    },
    [],
  )

  // 轮询重绘后原聚焦卡片已不在布局里（任务被删/重排）→ 焦点回到画布，绝不掉到 body。
  React.useEffect(() => {
    const focusedId = focusedNodeIdRef.current
    if (focusedId === null) return
    if (layout.nodes.some(({ node }) => node.id === focusedId)) return
    focusedNodeIdRef.current = null
    canvasRef.current?.focus()
  }, [layout.nodes])

  const instanceId = React.useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const markerId = `auto-team-flow-arrow-${instanceId}`

  const endDrag = (event: React.PointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current
    if (drag === null || drag.pointerId !== event.pointerId) return
    dragRef.current = null
    if (!drag.moved) return
    suppressClickRef.current = true
    setTimeout(() => { suppressClickRef.current = false }, 0)
    setDragging(false)
    const el = canvasRef.current
    if (el !== null && typeof el.hasPointerCapture === 'function' && el.hasPointerCapture(event.pointerId)) {
      el.releasePointerCapture(event.pointerId)
    }
  }

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 || event.isPrimary === false) return
    if (!canPan || dragRef.current !== null) return
    suppressClickRef.current = false
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      base: { x: panRef.current.x, y: panRef.current.y },
      moved: false,
    }
  }

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current
    if (drag === null || drag.pointerId !== event.pointerId) return
    const dx = event.clientX - drag.startX
    const dy = event.clientY - drag.startY
    if (!drag.moved) {
      if (!flowDragMoved(dx, dy)) return
      drag.moved = true
      setDragging(true)
      setResetting(false)
      if (resetTimerRef.current !== null) {
        clearTimeout(resetTimerRef.current)
        resetTimerRef.current = null
      }
      const el = canvasRef.current
      if (el !== null && typeof el.setPointerCapture === 'function') {
        try {
          el.setPointerCapture(event.pointerId)
        } catch {
          // 指针已失效（指针在 move 前被系统取消）时忽略；后续 up 仍会结束拖动。
        }
      }
    }
    const max = boundsRef.current
    const next = clampFlowPan(
      { x: drag.base.x + dx, y: drag.base.y + dy },
      max.maxX,
      max.maxY,
    )
    schedulePaint(next)
  }

  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>): void => {
    endDrag(event)
  }
  const onPointerCancel = (event: React.PointerEvent<HTMLDivElement>): void => {
    endDrag(event)
  }
  const onLostPointerCapture = (event: React.PointerEvent<HTMLDivElement>): void => {
    endDrag(event)
  }

  const onClickCapture = (event: React.MouseEvent<HTMLDivElement>): void => {
    if (!suppressClickRef.current) return
    suppressClickRef.current = false
    event.preventDefault()
    event.stopPropagation()
  }

  const onDoubleClick = (event: React.MouseEvent<HTMLDivElement>): void => {
    if (!canPan || !panned) return
    const target = event.target as Element | null
    if (target !== null && typeof target.closest === 'function' && target.closest('[data-flow-node]') !== null) return
    resetPan(true)
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.target !== event.currentTarget) return
    if (!canPan) return
    const max = boundsRef.current
    const next = flowPanByKey(panRef.current, event.key, max.maxX, max.maxY)
    if (next === null) return
    event.preventDefault()
    if (next.x === 0 && next.y === 0) {
      resetPan(true)
      return
    }
    setResetting(false)
    schedulePaint(clampFlowPan(next, max.maxX, max.maxY))
  }

  const onResetClick = (): void => {
    resetPan(true)
    canvasRef.current?.focus()
  }

  if (empty) {
    return (
      <section data-region="task-flow" aria-label="角色流程">
        <p data-flow-empty>计划里还没有任务，落盘后这里会按角色列出任务</p>
      </section>
    )
  }

  const hasLanes = layout.stages.length > 1
  const hasLinks = layout.stageLinks.length > 0
  const canvasLabel = `角色流程，共 ${layout.stages.length} 个角色列、${layout.nodes.length} 个任务，同一角色的任务在同一列按时间自上而下排列${
    hasLinks ? '；实线箭头表示上游已完成，虚线表示上游未完成' : ''
  }${hasLanes ? '；并排的多个角色列相互独立' : ''}${
    canPan ? '；可拖动平移，方向键移动，Home 键复位' : ''
  }`
  const panStepHint = `方向键平移 ${FLOW_KEY_STEP}px`

  return (
    <section data-region="task-flow" aria-label="角色流程">
      {canPan ? (
        <div data-flow-toolbar>
          <span data-flow-pan-hint title={panStepHint}>
            拖动平移
          </span>
          <button
            type="button"
            data-flow-reset
            disabled={!panned}
            onClick={onResetClick}
          >
            复位视图
          </button>
        </div>
      ) : null}
      <div
        ref={canvasRef}
        data-flow-canvas
        data-can-pan={canPan ? 'true' : 'false'}
        data-dragging={dragging ? 'true' : 'false'}
        data-resetting={resetting ? 'true' : 'false'}
        tabIndex={canPan ? 0 : -1}
        role="group"
        aria-label={canvasLabel}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onLostPointerCapture={onLostPointerCapture}
        onClickCapture={onClickCapture}
        onDoubleClick={onDoubleClick}
        onKeyDown={onKeyDown}
      >
        <div
          ref={viewportRef}
          data-flow-viewport
          style={{ width: layout.width, height: layout.height }}
        >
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
            {layout.stageLinks.map((link) => (
              <path
                key={link.key}
                data-flow-stage-link={link.key}
                data-flow-link-kind={link.kind}
                data-flow-link-from={link.fromTask}
                data-flow-link-to={link.toTask}
                data-upstream-done={link.upstreamDone ? 'true' : 'false'}
                d={link.d}
                fill="none"
                markerEnd={`url(#${markerId}-${link.upstreamDone ? 'done' : 'undone'})`}
              />
            ))}
          </svg>
          {layout.stages.map((stage) => (
            <div
              key={stage.key}
              data-flow-stage={stage.key}
              data-flow-stage-index={String(stage.index)}
              data-flow-lane-index={String(stage.laneIndex)}
              style={{
                left: stage.x,
                top: stage.y,
                width: stage.width,
                height: stage.height,
              }}
            >
              <div
                data-flow-stage-head
                role="heading"
                aria-level={3}
                aria-label={`角色列 ${stage.displayIndex}：${stage.name}，共 ${stage.count} 个任务${
                  stage.allDone ? '，全部完成' : ''
                }`}
                style={{ width: stage.headWidth, height: stage.headHeight }}
              >
                <span data-flow-stage-badge aria-hidden="true">
                  {stage.displayIndex}
                </span>
                <svg
                  data-flow-stage-icon
                  data-icon={stage.icon}
                  viewBox="0 0 16 16"
                  width="16"
                  height="16"
                  aria-hidden="true"
                  focusable="false"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={1.5}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d={STAGE_ICON_PATHS[stage.icon]} />
                </svg>
                <span data-flow-stage-name title={stage.name} aria-hidden="true">
                  {stage.name}
                </span>
                {stage.count > 1 ? (
                  <span data-flow-stage-count aria-hidden="true">
                    {`×${stage.count}`}
                  </span>
                ) : null}
              </div>
              {stage.nodes.map((card) => {
                const { node, cell } = card
                // 三入口同一判定：能不能跳、跳到谁、为什么不能跳，都由 memberJumpOf 一次给出。
                const jump = memberJumpOf(
                  { kind: 'node', roleId: node.roleId, taskId: node.id },
                  members,
                  {
                    title: cell.title,
                    label: cell.label,
                    taskTitle: cell.taskTitle,
                    closedRun,
                  },
                )
                const depCount = card.upstream.length
                const depTitle =
                  depCount > 0
                    ? `上游：${card.upstream.join('、')}（${
                        card.upstreamPending > 0
                          ? `${card.upstreamPending} 项未完成`
                          : '均已完成'
                      }）`
                    : undefined
                const depSummary =
                  depCount > 0
                    ? `上游 ${card.upstream.join('、')}（${
                        card.upstreamPending > 0
                          ? `${card.upstreamPending} 项未完成`
                          : '均已完成'
                      }）`
                    : ''
                const titleText =
                  depSummary === '' ? jump.title : `${jump.title}；${depSummary}`
                const labelText =
                  depCount > 0
                    ? `${jump.label}，上游 ${depCount} 项，${card.upstreamPending} 项未完成`
                    : jump.label
                return (
                  <button
                    key={node.id}
                    type="button"
                    data-flow-node={node.id}
                    data-status={node.status}
                    data-tone={cell.tone}
                    data-flow-stage-index={String(stage.index)}
                    data-flow-row={String(card.row)}
                    data-flow-col={String(card.col)}
                    data-member-jump={jump.available ? 'available' : 'unavailable'}
                    data-member-id={jump.memberId}
                    style={{
                      left: card.x - stage.x,
                      top: card.y - stage.y,
                      width: card.width,
                      height: card.height,
                    }}
                    title={titleText}
                    aria-label={labelText}
                    onFocus={() => {
                      focusedNodeIdRef.current = node.id
                    }}
                    onBlur={() => {
                      if (focusedNodeIdRef.current === node.id) {
                        focusedNodeIdRef.current = null
                      }
                    }}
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
                      <span data-flow-node-role title={cell.roleText}>
                        {cell.roleText}
                      </span>
                      <span data-flow-sep aria-hidden="true">
                        {' · '}
                      </span>
                      <span data-flow-node-title title={node.title}>
                        {cell.taskTitle}
                      </span>
                    </span>
                    <span data-flow-line="meta">
                      <span
                        data-cell="duration"
                        data-duration-state={node.duration.state}
                        title={durationTitleOf(node.duration)}
                      >
                        {cell.durationText}
                      </span>
                      {depCount > 0 ? (
                        <span
                          data-flow-dep
                          data-pending={String(card.upstreamPending)}
                          title={depTitle}
                          aria-hidden="true"
                        >
                          {`↑${depCount}`}
                        </span>
                      ) : null}
                      <span
                        data-flow-status
                        data-tone={cell.tone}
                        title={cell.statusText}
                      >
                        <span data-flow-status-icon aria-hidden="true">
                          {cell.statusIcon}
                        </span>
                        {cell.statusText}
                      </span>
                      <span data-flow-node-jump aria-hidden="true">
                        ↗
                      </span>
                    </span>
                  </button>
                )
              })}
            </div>
          ))}
        </div>
      </div>
      {hasLinks || hasLanes ? (
        <p
          data-flow-legend
          title={[
            ...(hasLanes ? ['同角色的任务在同一列 = 按时间自上而下'] : []),
            ...(hasLinks ? ['实线 = 上游已完成', '虚线 = 上游未完成'] : []),
          ].join('；')}
        >
          {hasLanes ? (
            <span data-legend-lanes="parallel">同角色的任务在同一列 = 按时间自上而下</span>
          ) : null}
          {hasLanes && hasLinks ? '；' : null}
          {hasLinks ? (
            [
              <span key="solid" data-legend-line="solid" aria-hidden="true" />,
              '实线 = 上游已完成',
              '；',
              <span key="dashed" data-legend-line="dashed" aria-hidden="true" />,
              '虚线 = 上游未完成',
            ]
          ) : null}
        </p>
      ) : null}
    </section>
  )
}

export default FlowCanvas
