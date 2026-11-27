/**
 * r63：面板 store 的快照竞态（「暂停/继续后有时像没反应」的客户端成因）。
 *
 * 两个必须守住的顺序：
 *  ① 点击动作之后，**点击前发出的轮询响应**不许把动作结果覆盖回旧状态；
 *  ② 连点两个动作时，先发出的响应晚回来，不许覆盖后发出的较新快照。
 *
 * 这里直接驱动 `createPanelStore` 的纯 store（不挂 React），用可控 deferred 模拟两个在飞请求。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import type { PanelAction, PanelSnapshot, Result, ActResult } from '../src/shared/types.ts'
import { createPanelStore } from '../src/client/state.ts'
import type { PanelApi } from '../src/client/api.ts'

function snapshotOf(status: 'running' | 'paused' | 'done'): PanelSnapshot {
  return {
    enabled: true,
    runId: 'run-race',
    planStatus: 'dispatching',
    tasks: [{ id: 't1', title: '任务', roleId: 'dev', dependsOn: [], acceptance: 'exit 0', status }],
    members: [],
    messages: [],
    routeAudits: [],
    concurrency: { limit: 3, used: 0, source: 'host' },
    memory: { injectedChars: 0, budget: 4000, truncated: false, files: [] },
  } as unknown as PanelSnapshot
}

function statusOf(store: ReturnType<typeof createPanelStore>): string {
  return String(store.getView().snapshot?.tasks[0]?.status ?? '')
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve: (value: T) => void = () => {}
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function ok<T>(data: T): Result<T> {
  return { data }
}

test('act 落地后，点击前发出的轮询响应不得把状态覆盖回去', async () => {
  const polling = deferred<Result<PanelSnapshot>>()
  const api = {
    snapshot: () => polling.promise,
    act: async () => ok({ snapshot: snapshotOf('paused') } as ActResult),
    library: async () => ok({}),
    readMemory: async () => ok({}),
    readSkill: async () => ok({}),
  } as unknown as PanelApi

  const store = createPanelStore(api, { sessionId: 's-race' })
  const refreshing = store.refresh()
  const acting = store.act({ type: 'pauseTask', taskId: 't1' } as PanelAction)
  await acting
  assert.equal(statusOf(store), 'paused', '动作结果必须立即落地')

  // 旧轮询这时才回来（它携带的是点击前的 running）。
  polling.resolve(ok(snapshotOf('running')))
  await refreshing
  assert.equal(statusOf(store), 'paused', '旧响应不得覆盖较新的动作快照')
  store.dispose()
})

test('连点两个动作：先发后到的旧快照不得覆盖后发的较新快照', async () => {
  const first = deferred<Result<ActResult>>()
  const second = deferred<Result<ActResult>>()
  const responses = [first, second]
  let calls = 0
  const api = {
    snapshot: async () => ok(snapshotOf('running')),
    act: () => {
      const slot = responses[calls]
      calls += 1
      return slot.promise
    },
    library: async () => ok({}),
    readMemory: async () => ok({}),
    readSkill: async () => ok({}),
  } as unknown as PanelApi

  const store = createPanelStore(api, { sessionId: 's-race' })
  const firstAct = store.act({ type: 'pauseTask', taskId: 't1' } as PanelAction)
  const secondAct = store.act({ type: 'resumeTask', taskId: 't1' } as PanelAction)

  // 后发的动作先回来（done），先发的动作后回来（paused）：最终必须停在较新的 done。
  second.resolve(ok({ snapshot: snapshotOf('done') } as ActResult))
  await secondAct
  assert.equal(statusOf(store), 'done')

  first.resolve(ok({ snapshot: snapshotOf('paused') } as ActResult))
  await firstAct
  assert.equal(statusOf(store), 'done', '旧动作的晚到响应必须被丢弃')
  store.dispose()
})
