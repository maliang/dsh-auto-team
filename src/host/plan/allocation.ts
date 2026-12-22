/**
 * r88：计划分配模式（solo / team）推导与 solo 角色约束。**纯函数**，零 IO —— 只 import types/scope，
 * 因此可被 `node --test` 直接跑，也可被 buildPlan / extendPlan / revisePlan 与工具入口共用。
 *
 * 推导规则（按顺序，命中即停）：
 *  1. ≤1 张任务卡 → solo（一个人做，没有并行的对象）；
 *  2. 出现 ≥2 个不同角色 → team（多角色必须协作）；
 *  3. 同一角色存在一对任务：依赖关系**双向传递闭包都不可达**（谁都不依赖谁）、两边写域都非空、
 *     且 `conflictingScopes` 为空（写域不冲突）→ team（同角色也能并行）；
 *  4. 其余 → solo（同角色但互相依赖 / 写域冲突 / 写域为空，串行即可）。
 *
 * 「旧计划无 allocation 字段」的判断不在本模块：本模块只回答「这组任务推导成什么」，
 * 兼容性由 plan.ts 侧（没有字段就不调用这里）保证。
 */
import type { AllocationMode } from '../../shared/types.ts'
import { conflictingScopes } from './scope.ts'

/** 推导只需要任务的结构子集：PlanDraftTask 与 PlanTask 都能直接传入。 */
export interface AllocationTask {
  id?: string
  roleId?: string
  dependsOn?: readonly string[]
  writeScopes?: readonly string[]
}

export interface AllocationDecision {
  allocation: AllocationMode
  /** 人话理由（落盘到 Plan.allocationReason，面板原样展示）。 */
  reason: string
}

export type SoloRoleCheck = { ok: true } | { ok: false; reason: string }

function roleOf(task: AllocationTask | undefined): string {
  return String(task?.roleId ?? '').trim()
}

/** 错误/理由文案里的任务称呼：有 id 用 id，没有就用序号（不抛异常）。 */
function labelOf(tasks: readonly AllocationTask[], index: number): string {
  const id = String(tasks[index]?.id ?? '').trim()
  return id === '' ? `第 ${index + 1} 个任务` : id
}

/** 写域清洗（只在本模块内判空）：非字符串 / 空串忽略，保持声明顺序。 */
function scopesOf(task: AllocationTask | undefined): string[] {
  const raw = task?.writeScopes
  if (!Array.isArray(raw)) return []
  const scopes: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const scope = item.trim()
    if (scope !== '') scopes.push(scope)
  }
  return scopes
}

/** 不同角色列表（去空、去首尾空白，保持首现顺序）。 */
function rolesOf(tasks: readonly AllocationTask[]): string[] {
  const seen = new Set<string>()
  const roles: string[] = []
  for (const task of tasks) {
    const role = roleOf(task)
    if (role === '' || seen.has(role)) continue
    seen.add(role)
    roles.push(role)
  }
  return roles
}

/** 角色清单文案：最多列 3 个，避免多角色计划把理由撑成一大段。 */
function rolesText(roles: readonly string[]): string {
  const shown = roles.slice(0, 3).join('、')
  return roles.length > 3 ? `${shown} 等 ${roles.length} 个` : shown
}

/**
 * 从 startIndex 出发沿 `dependsOn` 正向可达的任务下标集合（传递闭包，不包含 start 自身——
 * 除非依赖成环绕回自身时才包含；环上两个任务因此被判为互相可达，不会误判成可并行）。
 * 未知依赖 id / 空 id 直接忽略，不抛异常。
 */
function reachableFrom(tasks: readonly AllocationTask[], startIndex: number): Set<number> {
  const indexById = new Map<string, number>()
  tasks.forEach((task, index) => {
    const id = String(task?.id ?? '').trim()
    if (id !== '' && !indexById.has(id)) indexById.set(id, index)
  })
  const visited = new Set<number>()
  const stack: number[] = []
  const push = (task: AllocationTask | undefined): void => {
    for (const dep of task?.dependsOn ?? []) {
      const at = indexById.get(String(dep ?? '').trim())
      if (at !== undefined && !visited.has(at)) {
        visited.add(at)
        stack.push(at)
      }
    }
  }
  push(tasks[startIndex])
  while (stack.length > 0) {
    const current = stack.pop() as number
    push(tasks[current])
  }
  return visited
}

/**
 * 推导计划分配模式。空数组/单任务也安全返回（solo），不修改入参。
 */
export function deriveAllocation(tasks: readonly AllocationTask[]): AllocationDecision {
  if (tasks.length <= 1) {
    return {
      allocation: 'solo',
      reason:
        tasks.length === 0
          ? '没有任务：按 solo 分配（单 agent 串行）'
          : '只有 1 张任务卡：按 solo 分配（单 agent 串行）',
    }
  }

  const roles = rolesOf(tasks)
  if (roles.length > 1) {
    return {
      allocation: 'team',
      reason: `涉及 ${roles.length} 个角色（${rolesText(roles)}）：按 team 分配（多 agent 协作，可并行）`,
    }
  }
  if (roles.length === 0) {
    return { allocation: 'solo', reason: '任务都没有记录角色，无法确认同角色可并行：按 solo 分配（单 agent 串行）' }
  }

  const reach = tasks.map((_, index) => reachableFrom(tasks, index))
  for (let i = 0; i < tasks.length; i += 1) {
    for (let j = i + 1; j < tasks.length; j += 1) {
      if (roleOf(tasks[i]) !== roleOf(tasks[j])) continue
      const left = scopesOf(tasks[i])
      const right = scopesOf(tasks[j])
      // 写域为空 = 不限/不参与互斥，不能据此证明「可并行」
      if (left.length === 0 || right.length === 0) continue
      // 依赖互不可达：任一方沿 dependsOn 传递闭包能到达另一方都要串行
      if (reach[i].has(j) || reach[j].has(i)) continue
      if (conflictingScopes(left, right).length > 0) continue
      return {
        allocation: 'team',
        reason: `角色「${roleOf(tasks[i])}」的 ${labelOf(tasks, i)} 与 ${labelOf(tasks, j)} 互不依赖且写域互不冲突，可以并行：按 team 分配（多 agent 并行）`,
      }
    }
  }

  return {
    allocation: 'solo',
    reason: `同一角色「${roles[0]}」的任务没有可并行的组合（任务间有依赖 / 写域冲突 / 写域为空）：按 solo 分配（单 agent 串行）`,
  }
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
export function validateSoloRoles(tasks: readonly AllocationTask[], lockedRoleId?: string): SoloRoleCheck {
  const locked = lockedRoleId === undefined ? undefined : String(lockedRoleId).trim()

  if (locked !== undefined) {
    for (let index = 0; index < tasks.length; index += 1) {
      const role = roleOf(tasks[index])
      if (role === locked) continue
      return {
        ok: false,
        reason: `单 agent（solo）计划只能由角色「${locked}」完成，但任务 ${labelOf(tasks, index)} 的角色是「${role === '' ? '未指定' : role}」`,
      }
    }
    return { ok: true }
  }

  const roles = rolesOf(tasks)
  if (roles.length > 1) {
    const details: string[] = []
    const seen = new Set<string>()
    for (let index = 0; index < tasks.length; index += 1) {
      const role = roleOf(tasks[index])
      if (role === '' || seen.has(role)) continue
      seen.add(role)
      details.push(`${labelOf(tasks, index)}=${role}`)
    }
    return {
      ok: false,
      reason: `单 agent（solo）计划只能由一个角色完成，但任务里出现了多个角色：${details.join('、')}`,
    }
  }
  return { ok: true }
}
