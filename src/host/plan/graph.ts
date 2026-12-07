import type { PlanTask } from '../../shared/types.ts'

/**
 * 纯函数：任务依赖图。全部为纯计算，无 IO、无本地 import —— 可被 `node --test` 直接跑。
 *
 * 三件事：
 *  1. validateGraph：结构合法性（空、重复 id、未知依赖、自依赖、环）；
 *  2. readyTasks：当前可派发的集合（依赖全部满足且自身未开始）；
 *  3. blockedTasks：依赖未满足的集合（面板显示「被谁挡着」）。
 *  4. depSatisfied：「依赖是否已满足」的唯一判定（done 与 skipped 满足，cancelled 不满足）。
 *  5. settleUnreachable：级联终结 —— 依赖已被取消/失败、永远不可能满足的 blocked/pending/ready 任务一并作废。
 */

export interface GraphNode {
  id: string
  dependsOn: string[]
}

export type GraphCheck = { ok: true } | { ok: false; reason: string }

/** 结构校验。返回第一个问题即停（面板只展示一条明确原因，不堆栈）。 */
export function validateGraph(nodes: GraphNode[]): GraphCheck {
  if (nodes.length === 0) return { ok: false, reason: '计划为空：至少需要一个任务' }

  const ids = new Set<string>()
  for (const node of nodes) {
    const id = (node.id ?? '').trim()
    if (id === '') return { ok: false, reason: '存在 id 为空的任务' }
    if (ids.has(id)) return { ok: false, reason: `任务 id 重复：${id}` }
    ids.add(id)
  }

  for (const node of nodes) {
    for (const dep of node.dependsOn ?? []) {
      if (dep === node.id) return { ok: false, reason: `任务 ${node.id} 依赖了自己` }
      if (!ids.has(dep)) return { ok: false, reason: `任务 ${node.id} 依赖了不存在的任务：${dep}` }
    }
  }

  const cycle = findCycle(nodes)
  if (cycle) return { ok: false, reason: `依赖成环：${cycle.join(' → ')}` }

  return { ok: true }
}

/**
 * 找出一条环（用于报错信息）。Kahn 拓扑排序剥不掉的节点集合即「在环上或依赖环」，
 * 再在其中沿依赖走一圈取真实环路，保证提示可定位。
 */
export function findCycle(nodes: GraphNode[]): string[] | null {
  const indegree = new Map<string, number>()
  const children = new Map<string, string[]>()
  for (const node of nodes) {
    if (!indegree.has(node.id)) indegree.set(node.id, 0)
    children.set(node.id, children.get(node.id) ?? [])
  }
  for (const node of nodes) {
    for (const dep of node.dependsOn ?? []) {
      if (!indegree.has(node.id) || !indegree.has(dep)) continue
      indegree.set(node.id, (indegree.get(node.id) ?? 0) + 1)
      const list = children.get(dep) ?? []
      list.push(node.id)
      children.set(dep, list)
    }
  }

  const queue: string[] = []
  for (const [id, degree] of indegree) if (degree === 0) queue.push(id)

  const removed = new Set<string>()
  while (queue.length > 0) {
    const id = queue.shift() as string
    removed.add(id)
    for (const child of children.get(id) ?? []) {
      const next = (indegree.get(child) ?? 0) - 1
      indegree.set(child, next)
      if (next === 0) queue.push(child)
    }
  }

  if (removed.size === nodes.length) return null

  const remaining = nodes.filter((node) => !removed.has(node.id))
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const path: string[] = []
  const seen = new Map<string, number>()
  let cursor: string | undefined = remaining[0]?.id

  while (cursor !== undefined) {
    const at = seen.get(cursor)
    if (at !== undefined) return [...path.slice(at), cursor]
    seen.set(cursor, path.length)
    path.push(cursor)
    const node: GraphNode | undefined = byId.get(cursor)
    // 只在「仍在剩余集合里」的依赖上继续走，才能保证下一步仍在环内。
    cursor = (node?.dependsOn ?? []).find((dep) => !removed.has(dep))
  }

  return remaining.map((node) => node.id)
}

export interface TaskLike extends GraphNode {
  status: string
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
export function depSatisfied(status: string): boolean {
  return status === 'done' || status === 'skipped'
}

/** 可派发集合：自身状态为 pending/ready/rework，且所有依赖都已满足。 */
export function readyTasks(tasks: TaskLike[]): string[] {
  const satisfiedIds = new Set(tasks.filter((task) => depSatisfied(task.status)).map((task) => task.id))
  return tasks
    .filter((task) => task.status === 'pending' || task.status === 'ready' || task.status === 'rework')
    .filter((task) => (task.dependsOn ?? []).every((dep) => satisfiedIds.has(dep)))
    .map((task) => task.id)
}

/** 被阻塞集合 → 阻挡它的未满足依赖列表。 */
export function blockedTasks(tasks: TaskLike[]): Array<{ id: string; waitingOn: string[] }> {
  const satisfiedIds = new Set(tasks.filter((task) => depSatisfied(task.status)).map((task) => task.id))
  return tasks
    .filter((task) => task.status === 'pending' || task.status === 'ready' || task.status === 'rework')
    .map((task) => ({
      id: task.id,
      waitingOn: (task.dependsOn ?? []).filter((dep) => !satisfiedIds.has(dep)),
    }))
    .filter((entry) => entry.waitingOn.length > 0)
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
const DEAD_UPSTREAM_STATUSES: ReadonlySet<string> = new Set(['cancelled', 'failed'])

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
const UNREACHABLE_CANDIDATE_STATUSES: ReadonlySet<string> = new Set(['blocked', 'pending', 'ready'])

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
export function settleUnreachable(
  tasks: PlanTask[],
  at: number,
  reason?: string,
): { tasks: PlanTask[]; changed: number } {
  const context = (reason ?? '').trim()
  const suffix = context === '' ? '' : `（${context}）`
  let current = tasks
  let changed = 0
  for (;;) {
    const byId = new Map(current.map((task) => [task.id, task]))
    let round = 0
    const next = current.map((task) => {
      if (!UNREACHABLE_CANDIDATE_STATUSES.has(task.status)) return task
      const unmet = (task.dependsOn ?? []).filter((dep) => {
        const upstream = byId.get(dep)
        return upstream !== undefined && !depSatisfied(upstream.status)
      })
      if (unmet.length === 0) return task
      const dead = unmet.every((dep) => DEAD_UPSTREAM_STATUSES.has(byId.get(dep)?.status ?? ''))
      if (!dead) return task
      round += 1
      // 死因文案区分：有 failed 上游就说「已失败」，否则沿用「已取消」。
      // `cancelledBy` 不区分：两者都是 `'upstream'`（上游死了，下游无法满足），
      // 不为文案差异新增枚举值，避免再扩一轮 union。
      const failedUpstream = unmet.find((dep) => byId.get(dep)?.status === 'failed')
      const cause =
        failedUpstream === undefined
          ? `上游 ${unmet[0]} 已取消，依赖无法满足`
          : `上游 ${failedUpstream} 已失败，依赖无法满足`
      return {
        ...task,
        status: 'cancelled' as const,
        cancelledAt: at,
        cancelReason: `${cause}${suffix}`,
        cancelledBy: 'upstream' as const,
        // 作废后不再「等上游」：清掉 blocked 期间的等待说明，避免面板把它画成还在排队。
        waitingOn: undefined,
        waitReason: undefined,
      }
    })
    if (round === 0) break
    changed += round
    current = next
  }
  return { tasks: current, changed }
}

/** 拓扑层（并行度参考）：同一层内任务互不依赖，可同时派发。 */
export function topoLayers(tasks: GraphNode[]): string[][] {
  const done = new Set<string>()
  const layers: string[][] = []
  let guard = 0
  while (done.size < tasks.length && guard <= tasks.length) {
    guard += 1
    const layer = tasks
      .filter((task) => !done.has(task.id))
      .filter((task) => (task.dependsOn ?? []).every((dep) => done.has(dep)))
      .map((task) => task.id)
    if (layer.length === 0) break
    for (const id of layer) done.add(id)
    layers.push(layer)
  }
  return layers
}
