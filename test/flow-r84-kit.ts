/**
 * r84 流程图测试共用夹具（只服务测试；纯类型 + 构造 helper；r86 起按相邻层 straight/down 契约复用）。
 * 依赖层级 + 层内角色容器契约下，旧 flow 测试统一用这里的 nodeOf/flowOf 造 FlowView。
 */
import type { FlowEdgeView, FlowNodeView, FlowView, TaskStatus } from '../src/shared/types.ts'
import type { FlowCardView, FlowLayout, FlowStageView } from '../src/client/viewmodel.ts'

export interface NodeOpts {
  roleId?: string
  roleName?: string
  status?: TaskStatus
  startAt?: number
  endAt?: number
  ms?: number
  title?: string
}

export function nodeOf(id: string, opts: NodeOpts = {}): FlowNodeView {
  const startAt = opts.startAt
  return {
    id,
    title: opts.title ?? `任务 ${id}`,
    status: opts.status ?? 'done',
    ...(opts.roleId === undefined ? {} : { roleId: opts.roleId }),
    ...(opts.roleName === undefined ? {} : { roleName: opts.roleName }),
    column: 0,
    row: 0,
    usage: { source: 'provider', tokens: { total: 0 }, text: '0' },
    duration:
      startAt === undefined
        ? { state: 'not-started', text: '—' }
        : {
            state: 'done',
            text: '1 分钟',
            startAt,
            ...(opts.endAt === undefined ? {} : { endAt: opts.endAt }),
            ...(opts.ms === undefined ? {} : { ms: opts.ms }),
          },
  }
}

export function edgeOf(from: string, to: string, upstreamDone = true): FlowEdgeView {
  return { from, to, upstreamDone }
}

export function flowOf(nodes: FlowNodeView[], edges: FlowEdgeView[] = []): FlowView {
  return { nodes, edges, columns: 1, rows: 1 }
}

export function stageOf(layout: FlowLayout, nodeId: string): FlowStageView {
  const card = cardOf(layout, nodeId)
  const stage = layout.stages[card.stageIndex]
  if (!stage || stage.key !== card.stageKey) throw new Error(`布局缺容器 ${card.stageKey}`)
  return stage
}

export function cardOf(layout: FlowLayout, nodeId: string): FlowCardView {
  const card = layout.nodes.find((c) => c.node.id === nodeId)
  if (!card) throw new Error(`布局缺卡片 ${nodeId}`)
  return card
}

export function idsOf(stage: FlowStageView): string[] {
  return stage.nodes.map((c) => c.node.id)
}

export function near(actual: number, expected: number, msg?: string): void {
  if (Math.abs(actual - expected) > 0.02) {
    throw new Error(`${msg ?? '数值不符'}：实际 ${actual}，期望 ${expected}`)
  }
}
