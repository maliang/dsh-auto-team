/**
 * 竖向阶段流程画布（r75，取代 r70/r71 的「横向时间轴 + 角色泳道」）。
 *
 * 结构：`[data-flow-canvas]`（宽度自适应、横向滚动只在 <240px 时出现）
 *      → `[data-flow-viewport]`（内容层，内联 width/height）
 *        → 阶段连接线 SVG（相邻波次间：源波底中线分叉到目标波每块顶中线 + 8×8 箭头）
 *        → 阶段块（同波多角色块宽屏并排、窄屏退化竖排；阶段头：序号/图标/阶段名/[同时]/×N + 卡片按钮）
 *      → `[data-flow-legend]`（画布下方文档流，有连线或同波多块时出现）
 *
 * 几何一律来自纯函数 `flowLayoutOf(flow, width)` —— 组件只量宽度（`clientWidth` /
 * `ResizeObserver`）、渲染、派发点击，不自己投影分组/行/列，也不读 `node.column`。
 * 所有内容都在宽度内（≥240），纵向由页面滚动；不再有拖拽平移/复位。
 *
 * 卡片整卡是一个 `<button type="button">`：可跳成员时 `onJump`；不可跳时把原因交给
 * `onJump` 并选中任务（`onSelectTask`）滚到任务行。`jump` 由 `memberJumpOf` 一次给出。
 * 轮询重绘后若当前聚焦的卡片已消失，焦点回到 `[data-flow-canvas]`，不掉到 body。
 */
import * as React from 'react'
import type { FlowView, MemberView } from '../../shared/types.ts'
import { durationTitleOf, flowLayoutOf, memberJumpOf } from '../viewmodel.ts'
import type { FlowIconKind, MemberJumpView } from '../viewmodel.ts'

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

/** 阶段图标路径（16×16 viewBox，无外部依赖；只作装饰，语义由阶段名承担）。 */
const STAGE_ICON_PATHS: Record<FlowIconKind, string> = {
  doc: 'M3.5 2.5h6l3 3v8h-9z M9.5 2.5v3h3',
  design: 'M3 13l1-4 6-6 3 3-6 6z M9 4l3 3',
  code: 'M5.5 5L2.5 8l3 3 M10.5 5l3 3-3 3 M9 3.5L7 12.5',
  check: 'M2.5 8.5l3 3 7-7',
  review: 'M2.5 3.5h11v8h-6l-2.5 2v-2h-2.5z',
  generic: 'M8 2.5l5.5 5.5L8 13.5 2.5 8z',
}

export function FlowCanvas(props: FlowCanvasProps): React.ReactElement {
  const { flow, onSelectTask, members, onJump, closedRun } = props
  const empty = flow.nodes.length === 0
  const canvasRef = React.useRef<HTMLDivElement | null>(null)
  const focusedNodeIdRef = React.useRef<string | null>(null)
  const [width, setWidth] = React.useState(0)

  const layout = React.useMemo(
    () => flowLayoutOf(flow, width > 0 ? width : FLOW_DEFAULT_WIDTH),
    [flow, width],
  )

  // 量测 `[data-flow-canvas]` 的 clientWidth（不含 2px 边框）；空态分支不渲染画布，
  // 所以 effect 依赖 [empty]，从空态变为有数据时重新绑定观察器。
  React.useLayoutEffect(() => {
    if (empty) return
    const el = canvasRef.current
    if (el === null) return
    const measure = () => {
      const next = el.clientWidth
      if (next > 0) setWidth(next)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver((entries) => {
      const next = entries[0]?.contentRect.width
      if (typeof next === 'number' && Number.isFinite(next) && next > 0) setWidth(next)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [empty])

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

  if (empty) {
    return (
      <section data-region="task-flow" aria-label="阶段流程">
        <p data-flow-empty>计划里还没有任务，落盘后这里会按阶段列出任务</p>
      </section>
    )
  }

  const hasConcurrent = layout.stages.some((stage) => stage.waveBlocks > 1)
  const canvasLabel = `阶段流程，共 ${layout.stages.length} 个阶段、${layout.nodes.length} 个任务，自上而下${
    layout.stageLinks.length > 0 ? '；实线箭头表示上一波次全部完成，虚线表示未全部完成' : ''
  }${hasConcurrent ? '；并排或标「同时」的阶段块属于同一波次，同时进行' : ''}`

  return (
    <section data-region="task-flow" aria-label="阶段流程">
      <div
        ref={canvasRef}
        data-flow-canvas
        tabIndex={-1}
        role="group"
        aria-label={canvasLabel}
      >
        <div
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
              data-flow-wave-layout={stage.waveLayout}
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
                aria-label={`阶段 ${stage.displayIndex}：${stage.name}，共 ${stage.count} 个任务${
                  stage.allDone ? '，全部完成' : ''
                }${stage.waveBlocks > 1 ? `，与同波次其他 ${stage.waveBlocks - 1} 块同时进行` : ''}`}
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
                {stage.waveLayout === 'stacked' ? (
                  <span data-flow-stage-concurrent aria-hidden="true">
                    同时
                  </span>
                ) : null}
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
      {layout.stageLinks.length > 0 || hasConcurrent ? (
        <p
          data-flow-legend
          title={[
            ...(layout.stageLinks.length > 0
              ? ['实线 = 上一波次全部完成', '虚线 = 上一波次未全部完成']
              : []),
            ...(hasConcurrent ? ['并排或标「同时」的阶段块 = 同一波次同时进行'] : []),
          ].join('；')}
        >
          {hasConcurrent ? '并排或标「同时」的阶段块 = 同一波次同时进行' : null}
          {layout.stageLinks.length > 0
            ? [
                <span key="solid" data-legend-line="solid" aria-hidden="true" />,
                '实线 = 上一波次全部完成',
                <span key="dashed" data-legend-line="dashed" aria-hidden="true" />,
                '虚线 = 上一波次未全部完成',
              ]
            : null}
        </p>
      ) : null}
    </section>
  )
}

export default FlowCanvas
