/**
 * r70 宿主运行期契约（DSH 0.3.0-rc.2 / Cordis 4.2.0）：
 *
 * 1. `ctx.root` 已不存在：插件 ctx 读它直接抛 `cannot get property "root" without inject`。
 *    `subscribeHostEvent` 第一行曾读 `ctx.root`，7 处订阅调用都被各自的 catch 静默降级。
 *    这里用「读 root 就抛」的 fake ctx 实跑真实订阅函数；静态扫描再堵源码回归。
 * 2. 订阅必须带 `{ global: true }`（跳过作用域过滤）；第三参被拒时退回两参，两次都失败抛原错。
 * 3. 没有 `ctx.on` 时各订阅函数的降级守卫不得再读 `ctx.root`（否则降级路径自己先抛）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  onAgentCreated,
  onCaptainToolResult,
  onHostTriggerEvents,
  onMemberProgress,
  onSessionEvents,
  registerAgentCreated,
  registerToolGuard,
  subscribeHostEvent,
} from '../src/host/adapters.ts'

const ROOT_GETTER_ERROR = 'cannot get property "root" without inject'

interface OnCall {
  event: string
  listener: (...args: unknown[]) => void
  options: unknown
  argc: number
}

function recordingCtx(opts: { rejectThirdArg?: boolean; bothFail?: boolean } = {}) {
  const calls: OnCall[] = []
  const ctx = {
    logger: { warn() {}, info() {} },
    get root(): never {
      throw new Error(ROOT_GETTER_ERROR)
    },
    on(event: string, listener: (...args: unknown[]) => void, options?: unknown) {
      calls.push({ event, listener, options, argc: arguments.length })
      if (opts.rejectThirdArg && arguments.length >= 3) {
        throw new TypeError('third argument not supported')
      }
      if (opts.bothFail) throw new Error('subscribe rejected')
      return () => {
        calls.pop()
      }
    },
  }
  return { ctx, calls }
}

test('r70: 源码里不再出现 ctx.root（整个 src/host）', () => {
  const hostDir = fileURLToPath(new URL('../src/host', import.meta.url))
  const files: string[] = []
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name)
      if (statSync(full).isDirectory()) walk(full)
      else if (full.endsWith('.ts')) files.push(full)
    }
  }
  walk(hostDir)
  assert.ok(files.length > 0, 'src/host 应至少有一个 .ts 文件')
  const hits = files.filter((f) => /ctx\.root(?![\w$])/.test(readFileSync(f, 'utf8')))
  assert.deepEqual(hits, [], '插件 ctx 读 root 在 Cordis 4.2.0 会抛错，必须改用 ctx.on + {global:true}')
})

test('r70: subscribeHostEvent 用 ctx.on(event, listener, {global:true})，不读 ctx.root', () => {
  const { ctx, calls } = recordingCtx()
  const listener = (): void => {}
  const dispose = subscribeHostEvent(ctx as never, 'tools/result', listener)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].event, 'tools/result')
  assert.equal(calls[0].listener, listener)
  assert.equal(calls[0].argc, 3)
  assert.deepEqual(calls[0].options, { global: true })
  assert.equal(typeof dispose, 'function')
})

test('r70: 第三参被拒时退回两参订阅，返回两参的 disposer', () => {
  const { ctx, calls } = recordingCtx({ rejectThirdArg: true })
  const listener = (): void => {}
  const dispose = subscribeHostEvent(ctx as never, 'agent/created', listener)
  assert.equal(calls.length, 2)
  assert.equal(calls[0].argc, 3)
  assert.equal(calls[1].argc, 2)
  assert.equal(calls[1].event, 'agent/created')
  assert.equal(calls[1].listener, listener)
  assert.equal(typeof dispose, 'function')
})

test('r70: 两次订阅都失败抛原始错误（不吞异常）', () => {
  const { ctx } = recordingCtx({ bothFail: true })
  assert.throws(
    () => subscribeHostEvent(ctx as never, 'tools/result', () => {}),
    /subscribe rejected/,
  )
})

test('r70: 宿主没有 on 时 subscribeHostEvent 返回 undefined', () => {
  const ctx = {
    get root(): never {
      throw new Error(ROOT_GETTER_ERROR)
    },
  }
  assert.equal(subscribeHostEvent(ctx as never, 'tools/result', () => {}), undefined)
})

test('r70: 7 处真实订阅函数都走 ctx.on + global（root getter 抛错也不影响）', () => {
  const { ctx, calls } = recordingCtx()
  const host = ctx as never
  const warn = (): void => {}

  onAgentCreated(host, warn)
  onCaptainToolResult(host, warn)
  onMemberProgress(host, warn)
  assert.equal(registerAgentCreated(host, warn), true)
  registerToolGuard(host, () => ({ allow: true }))
  assert.equal(onHostTriggerEvents(host, warn).degraded, false)
  assert.equal(onSessionEvents(host, warn).degraded, false)

  const expected = [
    'agent/created',
    'tools/result',
    'tools/result',
    'agent/status',
    'agent/created',
    'tools/execute',
    'agent/status',
    'subagent/end',
    'agent/error',
    'tools/result',
    'session/event',
  ]
  assert.deepEqual(calls.map((c) => c.event), expected)
  for (const call of calls) {
    assert.equal(call.argc, 3, `${call.event} 必须带第三参`)
    assert.deepEqual(call.options, { global: true }, `${call.event} 必须 global:true`)
  }
})

test('r70: 没有 ctx.on 的降级守卫不读 ctx.root（root getter 抛错时不冒泡）', () => {
  const host = {
    logger: { warn() {}, info() {} },
    get root(): never {
      throw new Error(ROOT_GETTER_ERROR)
    },
  } as never

  assert.doesNotThrow(() => onAgentCreated(host, () => {}))
  assert.doesNotThrow(() => onCaptainToolResult(host, () => {}))
  assert.doesNotThrow(() => {
    const sub = onMemberProgress(host, () => {})
    sub.stop()
  })
  assert.equal(registerAgentCreated(host, () => {}), false)
  assert.doesNotThrow(() => registerToolGuard(host, () => ({ allow: true }))())
  assert.equal(onHostTriggerEvents(host, () => {}).degraded, true)
  assert.equal(onSessionEvents(host, () => {}).degraded, true)
})
