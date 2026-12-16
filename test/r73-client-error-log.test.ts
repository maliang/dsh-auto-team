/**
 * r73（e1）：客户端请求失败记录 —— src/client/api.ts 的 request() 错误详情 / 环形缓冲 / 告警。
 *
 * 全部通过注入 fetchImpl 的 createPanelApi 驱动，不依赖真实网络：
 *  - 非 2xx：JSON {error} 详情、纯文本回退、空体、无效 JSON、超长截断（空白折叠先于截断）；
 *  - 网络异常：文案带方法与路径，记录 status 为 null；
 *  - 环形缓冲：最多 20 条、旧 → 新顺序、只读副本；
 *  - console.warn：每条失败恰好一条含方法与路径的告警；
 *  - 成功请求与全部既有成功路径：不写记录、不告警。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createPanelApi, clientErrorLog, type ClientErrorEntry } from '../src/client/api.ts'

interface SeenRequest {
  url: string
  method: string
}

function apiWith(
  response: Response | ((seen: SeenRequest) => Response | Promise<Response>),
  seen?: SeenRequest[],
  baseUrl = 'http://panel.invalid',
) {
  return createPanelApi({
    baseUrl,
    fetchImpl: ((input: unknown, init?: RequestInit) => {
      const record: SeenRequest = { url: String(input), method: init?.method ?? 'GET' }
      seen?.push(record)
      return Promise.resolve(typeof response === 'function' ? response(record) : response)
    }) as unknown as typeof fetch,
  })
}

/** 非 2xx 的假响应：只实现 request() 会用到的 ok / status / text() / json()。 */
function fakeNonOk(status: number, body: string | (() => Promise<string>)) {
  let textCalls = 0
  const response = {
    ok: false,
    status,
    async text(): Promise<string> {
      textCalls += 1
      return typeof body === 'function' ? body() : body
    },
    async json(): Promise<never> {
      throw new Error('非 2xx 响应不应调用 response.json()')
    },
  }
  return { response: response as unknown as Response, textCalls: () => textCalls }
}

/** 2xx 成功响应：既有路径走 response.json()。 */
function fakeOk(payload: unknown) {
  let textCalls = 0
  let jsonCalls = 0
  const response = {
    ok: true,
    status: 200,
    async text(): Promise<string> {
      textCalls += 1
      return JSON.stringify(payload)
    },
    async json(): Promise<unknown> {
      jsonCalls += 1
      return payload
    },
  }
  return {
    response: response as unknown as Response,
    textCalls: () => textCalls,
    jsonCalls: () => jsonCalls,
  }
}

function lastEntry(): ClientErrorEntry {
  const log = clientErrorLog()
  const entry = log[log.length - 1]
  assert.ok(entry, 'clientErrorLog() 至少有一条记录')
  return entry
}

test('非 2xx JSON {error}：详情折叠空白，文案带状态/方法/路径（不含 query），text() 只读一次', async () => {
  const before = clientErrorLog().length
  const { response, textCalls } = fakeNonOk(500, JSON.stringify({ error: '  数据库 \n\t连接   失败  ' }))
  const seen: SeenRequest[] = []
  const api = apiWith(response, seen)

  const result = await api.snapshot('session-secret')

  assert.deepEqual(result, {
    error: '面板接口失败：HTTP 500（GET /api/auto-team/snapshot）：数据库 连接 失败',
  })
  assert.equal(textCalls(), 1, '非 2xx 响应必须只读一次 response.text()')
  assert.equal(seen.length, 1)
  assert.equal(seen[0]?.method, 'GET')
  assert.equal(seen[0]?.url, 'http://panel.invalid/api/auto-team/snapshot?sessionId=session-secret')

  const log = clientErrorLog()
  assert.equal(log.length, before + 1)
  const entry = lastEntry()
  assert.equal(entry.method, 'GET')
  assert.equal(entry.path, '/api/auto-team/snapshot', '记录里的 path 必须去掉 query 里的会话值')
  assert.equal(entry.status, 500)
  assert.equal(entry.message, '面板接口失败：HTTP 500（GET /api/auto-team/snapshot）：数据库 连接 失败')
  assert.equal(typeof entry.at, 'number')
  assert.ok(Number.isFinite(entry.at) && entry.at > 0, 'at 必须是有效时间戳')
  assert.ok(Math.abs(Date.now() - entry.at) < 60_000, 'at 应接近失败发生的当前时间')
})

test('非 2xx 纯文本回退：折叠空白并保留前 300 字符，前缀带状态/方法/路径', async () => {
  const { response } = fakeNonOk(502, '  上游网关\n\n  502   Bad Gateway  ')
  const result = await apiWith(response).snapshot('s1')

  assert.deepEqual(result, {
    error: '面板接口失败：HTTP 502（GET /api/auto-team/snapshot）：上游网关 502 Bad Gateway',
  })
  assert.equal(lastEntry().status, 502)
  assert.equal(lastEntry().message, '面板接口失败：HTTP 502（GET /api/auto-team/snapshot）：上游网关 502 Bad Gateway')
})

test('非 2xx 空体与纯空白体：保留「面板接口失败：HTTP <status>」基础文案且不抛异常', async () => {
  for (const body of ['', '   \n\t  ']) {
    const { response } = fakeNonOk(503, body)
    const api = apiWith(response)
    const result = await api.snapshot('s1')

    assert.deepEqual(result, {
      error: '面板接口失败：HTTP 503（GET /api/auto-team/snapshot）',
    })
    assert.equal(lastEntry().status, 503)
    assert.equal(lastEntry().message, '面板接口失败：HTTP 503（GET /api/auto-team/snapshot）')
  }
})

test('非 2xx 无效 JSON：不抛异常，按纯文本回退（折叠空白）', async () => {
  const { response } = fakeNonOk(400, '  {broken  json \n 片段  ')
  const result = await apiWith(response).snapshot('s1')

  assert.deepEqual(result, {
    error: '面板接口失败：HTTP 400（GET /api/auto-team/snapshot）：{broken json 片段',
  })
  assert.equal(lastEntry().status, 400)
})

test('非 2xx JSON error 为空串/非字符串时回退纯文本', async () => {
  const emptyError = fakeNonOk(500, JSON.stringify({ error: '   ' }))
  const r1 = await apiWith(emptyError.response).snapshot('s1')
  assert.deepEqual(r1, {
    error: '面板接口失败：HTTP 500（GET /api/auto-team/snapshot）：{"error":" "}',
  })

  const numericError = fakeNonOk(500, JSON.stringify({ error: 42 }))
  const r2 = await apiWith(numericError.response).snapshot('s1')
  assert.deepEqual(r2, {
    error: '面板接口失败：HTTP 500（GET /api/auto-team/snapshot）：{"error":42}',
  })
})

test('超长详情截断到 300 字符：JSON error 与纯文本都适用，且空白折叠先于截断', async () => {
  const longError = 'x'.repeat(400)
  const { response } = fakeNonOk(500, JSON.stringify({ error: `  ${longError}  ` }))
  const r1 = await apiWith(response).snapshot('s1')
  assert.deepEqual(r1, {
    error: `面板接口失败：HTTP 500（GET /api/auto-team/snapshot）：${'x'.repeat(300)}`,
  })
  const detail1 = (r1 as { error: string }).error.slice('面板接口失败：HTTP 500（GET /api/auto-team/snapshot）：'.length)
  assert.equal(detail1.length, 300, 'JSON error 详情必须截到 300 字符')

  const longPlain = 'y'.repeat(350)
  const plain = fakeNonOk(500, `  ${longPlain}\n`)
  const r2 = await apiWith(plain.response).snapshot('s1')
  const detail2 = (r2 as { error: string }).error.slice('面板接口失败：HTTP 500（GET /api/auto-team/snapshot）：'.length)
  assert.equal(detail2.length, 300, '纯文本回退详情必须截到 300 字符')
  assert.equal(detail2, `${'y'.repeat(300)}`)

  // 500 个空格若在截断之后才折叠，结果会只剩空白；必须先折叠成一个空格。
  const spaced = fakeNonOk(500, JSON.stringify({ error: `a${' '.repeat(500)}b` }))
  const r3 = await apiWith(spaced.response).snapshot('s1')
  assert.deepEqual(r3, {
    error: '面板接口失败：HTTP 500（GET /api/auto-team/snapshot）：a b',
  })
})

test('网络异常：文案包含方法与路径，记录 status 为 null；POST 方法同样带出', async () => {
  const before = clientErrorLog().length
  const api = createPanelApi({
    baseUrl: 'http://panel.invalid',
    fetchImpl: (() => Promise.reject(new Error('socket hang up'))) as unknown as typeof fetch,
  })

  const result = await api.act('session-secret', { type: 'cancel' })

  assert.deepEqual(result, {
    error: '面板接口不可达（POST /api/auto-team/act）：socket hang up',
  })
  const log = clientErrorLog()
  assert.equal(log.length, before + 1)
  const entry = lastEntry()
  assert.equal(entry.method, 'POST')
  assert.equal(entry.path, '/api/auto-team/act')
  assert.equal(entry.status, null)
  assert.equal(entry.message, '面板接口不可达（POST /api/auto-team/act）：socket hang up')
  assert.ok(Math.abs(Date.now() - entry.at) < 60_000)
})

test('网络异常：默认 GET 请求同样带方法与路径', async () => {
  const api = createPanelApi({
    baseUrl: 'http://panel.invalid',
    fetchImpl: (() => Promise.reject(new Error('offline'))) as unknown as typeof fetch,
  })

  const result = await api.library('s1', 'run-1')

  assert.deepEqual(result, {
    error: '面板接口不可达（GET /api/auto-team/library）：offline',
  })
  const entry = lastEntry()
  assert.equal(entry.method, 'GET')
  assert.equal(entry.path, '/api/auto-team/library')
  assert.equal(entry.status, null)
})

test('环形缓冲：最多 20 条，保留最近 20 条且按旧 → 新顺序', async () => {
  let seq = 0
  const api = apiWith(() => {
    seq += 1
    return fakeNonOk(500, `失败#${seq}`).response
  })

  for (let i = 0; i < 25; i += 1) await api.snapshot('s1')

  const log = clientErrorLog()
  assert.equal(log.length, 20, '缓冲上限必须是 20 条')
  for (let i = 0; i < 20; i += 1) {
    const expectedSeq = 6 + i // 25 次失败后，最旧的 5 条被挤掉
    const entry = log[i] as ClientErrorEntry
    assert.equal(entry.message, `面板接口失败：HTTP 500（GET /api/auto-team/snapshot）：失败#${expectedSeq}`)
    assert.equal(entry.method, 'GET')
    assert.equal(entry.path, '/api/auto-team/snapshot')
    assert.equal(entry.status, 500)
  }
  // 顺序：相邻记录时间戳不倒退，且消息序号递增（旧 → 新）。
  for (let i = 1; i < log.length; i += 1) {
    assert.ok((log[i] as ClientErrorEntry).at >= (log[i - 1] as ClientErrorEntry).at, '记录按时间升序')
  }
})

test('clientErrorLog() 返回只读副本：修改返回值不影响缓冲内部状态', async () => {
  const { response } = fakeNonOk(500, 'original')
  await apiWith(response).snapshot('s1')

  const snapshot = clientErrorLog()
  const mutable = snapshot as ClientErrorEntry[]
  const last = mutable[mutable.length - 1] as ClientErrorEntry
  const originalMessage = last.message
  last.message = 'tampered'
  mutable.push({ at: 0, method: 'GET', path: '/x', status: 1, message: 'injected' })
  mutable.splice(0, 1)

  const fresh = clientErrorLog()
  assert.notEqual(fresh, snapshot)
  assert.equal(fresh.length, 20, '外部改动不能让缓冲长度变化')
  assert.equal((fresh[fresh.length - 1] as ClientErrorEntry).message, originalMessage)
  assert.ok(fresh.every((entry) => entry.message !== 'tampered' && entry.path !== '/x'))
})

test('console.warn：每次失败恰好一条告警，含方法与路径', async () => {
  const originalWarn = console.warn
  const warnings: unknown[][] = []
  console.warn = (...args: unknown[]) => {
    warnings.push(args)
  }
  try {
    const before = clientErrorLog().length
    const { response } = fakeNonOk(500, JSON.stringify({ error: 'boom' }))
    await apiWith(response).library('secret-session')

    assert.equal(warnings.length, 1, '一次失败只能发一条告警')
    const text = warnings[0]?.map((part) => String(part)).join(' ')
    assert.ok(text !== undefined)
    assert.match(text, /GET/)
    assert.match(text, /\/api\/auto-team\/library/)
    assert.ok(!text.includes('secret-session'), '告警不应带 query 里的会话值')
    assert.ok(before + 1 >= 20 ? clientErrorLog().length === 20 : clientErrorLog().length === before + 1)
    assert.equal(lastEntry().status, 500)

    // 网络异常也告警一条，含方法与路径。
    const failing = createPanelApi({
      baseUrl: 'http://panel.invalid',
      fetchImpl: (() => Promise.reject(new Error('offline'))) as unknown as typeof fetch,
    })
    await failing.act('s1', { type: 'cancel' })
    assert.equal(warnings.length, 2)
    const networkText = warnings[1]?.map((part) => String(part)).join(' ')
    assert.ok(networkText !== undefined)
    assert.match(networkText, /POST/)
    assert.match(networkText, /\/api\/auto-team\/act/)
  } finally {
    console.warn = originalWarn
  }
})

test('成功请求不写记录、不告警，继续走 response.json()', async () => {
  const originalWarn = console.warn
  const warnings: unknown[][] = []
  console.warn = (...args: unknown[]) => {
    warnings.push(args)
  }
  try {
    const before = clientErrorLog().length
    const { response, textCalls, jsonCalls } = fakeOk({ data: { roles: ['a'], stage: 'ok' } })
    const result = await apiWith(response).snapshot('s1')

    assert.deepEqual(result, { data: { roles: ['a'], stage: 'ok' } })
    assert.equal(textCalls(), 0, '成功路径不应读取 response.text()')
    assert.equal(jsonCalls(), 1, '成功路径继续读 response.json() 一次')
    assert.equal(clientErrorLog().length, before, '成功请求不写错误记录')
    assert.equal(warnings.length, 0, '成功请求不告警')
  } finally {
    console.warn = originalWarn
  }
})

test('2xx 业务错误与非法 JSON：仍返回既有 {error} 契约，并按失败记录', async () => {
  const rejection = fakeOk({ error: '会话未启用' })
  const r1 = await apiWith(rejection.response).snapshot('s1')
  assert.deepEqual(r1, { error: '会话未启用' })
  assert.equal(lastEntry().status, 200)
  assert.equal(lastEntry().message, '会话未启用')

  const invalidJson = {
    ok: true,
    status: 200,
    async json(): Promise<never> {
      throw new SyntaxError('Unexpected token')
    },
  } as unknown as Response
  const r2 = await apiWith(invalidJson).snapshot('s1')
  assert.deepEqual(r2, { error: '面板接口返回的不是合法 JSON（宿主版本可能不一致）' })
  assert.equal(lastEntry().status, 200)

  const nullPayload = fakeOk(null)
  const r3 = await apiWith(nullPayload.response).snapshot('s1')
  assert.deepEqual(r3, { error: '面板接口返回了空数据（契约不一致）' })

  const noData = fakeOk({})
  const r4 = await apiWith(noData.response).snapshot('s1')
  assert.deepEqual(r4, { error: '面板接口返回了空数据（契约不一致）' })
})
