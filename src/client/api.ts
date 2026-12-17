/**
 * 面板数据访问层 —— client 半**唯一**的 HTTP 出口。
 *
 * 契约与 host/http.ts 一一对应（改一边必须改另一边）：
 *   GET  {BRIDGE_ROUTE}/snapshot?sessionId=…                    → PanelSnapshot
 *   GET  {BRIDGE_ROUTE}/memory?track=&name=[&sessionId=][&workspace=] → {track,name,body,chars}（新增，修 D7）
 *   GET  {BRIDGE_ROUTE}/library?[sessionId=][&runId=]           → LibraryView（r13：左栏 + 历史详情）
 *   POST {BRIDGE_ROUTE}/act  { sessionId, action }              → ActResult
 *
 * r13 为什么历史详情也走 `/library`：路由条数被 AC-22 冻结为 4，历史详情是
 * `library(runId=…)` 的一个分支（返回 `detail: RunDetailView`），不新开第 5 条路由 ——
 * 每多一条路由就多一个解包点、多一套失败文案。
 *
 * 纪律（本项目历史踩坑）：
 *  1. 返回一定是 `{ data }` 或 `{ error }` 的**包装**，调用方必须解构 —— 整包赋值就是
 *     「点了没反应 / 永远空」那一族 bug 的成因；
 *  2. **解包只允许发生在 `request()` 这一个函数里**（组件、store 都不许再解第二次）。
 *     新增接口也必须复用 `request()`，禁止自己写一套 fetch + json + 判空。
 */
import type {
  ActResult,
  LibraryView,
  MemoryEntryView,
  MemoryFileView,
  MemoryTrack,
  PanelAction,
  PanelSnapshot,
  Result,
} from '../shared/types.ts'
// 前缀是 host/client 两半的共同契约，单一定义在 shared（client 不允许 import host 半，见 D6）。
import { BRIDGE_ROUTE } from '../shared/const.ts'

/** `GET /memory` 的 data 载荷（面板记忆页「先读正文再编辑」，修 D7）。 */
export interface MemoryBodyPayload {
  track: MemoryTrack
  name: string
  body: string
  chars: number
  /** r23：宿主解析后的文件视图；旧宿主缺省，面板退回整文件正文。 */
  file?: MemoryFileView
  /** r23：宿主解析后的条目视图（面板禁止自己解析 md）。 */
  entries?: MemoryEntryView[]
}

/**
 * 技能正文载荷（r10 AC-17）：**复用同一条 `GET /memory` 路由**（`track=skill&name=<id>`）。
 *
 * 为什么不新开 `/skill` 路由：AC-25 把「路由仍 3 条」冻结成判据；更重要的是正文读取
 * 已经有一条通了的 `{data,error}` 通道，再开第二条就多一处解包、多一种失败文案，
 * 这正是本项目历史 bug 族（「两条链路给出不同结论」）的成因。
 */
export interface SkillBodyPayload {
  id: string
  title: string
  body: string
  chars: number
}

export interface PanelApi {
  /**
   * r79：`runId` 非空 ⇒ 返回**该 run**的快照（顶部选中的 run 卡）；缺省 = 最新 run（旧语义）。
   * 目标 run 不属于该会话时宿主返回 404，由 store 的 refresh 降级探测并回落默认。
   */
  snapshot(sessionId: string, runId?: string): Promise<Result<PanelSnapshot>>
  /**
   * 发一个面板动作。
   *
   * 注意返回类型是 **Result<ActResult>** 而不是 ActResult：传输层失败（路由未注册 / 宿主没起）
   * 与业务拒绝（`data.rejected`）是两种事，前者必须能被界面说出来，否则按钮看起来「点了没反应」。
   */
  /**
   * r79：`runId` 非空 ⇒ 目标 run（run 级动作必须显式带该 runId）；缺省 = 旧语义
   * （宿主按动作作用域解析：run 级缺省 = 最新 run，会话级忽略）。
   */
  act(sessionId: string, action: PanelAction, runId?: string): Promise<Result<ActResult>>
  /** 读记忆正文：编辑已有文件前必须先读，否则保存会把已有内容清空（D7）。 */
  readMemory(
    sessionId: string,
    track: MemoryTrack,
    name: string,
    /** r13：左栏读的是**别的项目**的记忆，必须带上目标工作区（缺省 = 当前会话的项目）。 */
    workspace?: string,
  ): Promise<Result<MemoryBodyPayload>>
  /**
   * 项目库（r13 AC-23）：左栏项目列表 / 项目详情 / 历史 run 详情共用这一个出口。
   *
   * `runId` 非空 ⇒ 宿主额外装配 `detail: RunDetailView`（历史详情不新开路由，AC-22 冻结 4 条）。
   * 只在**左栏真的被打开**或**用户点开某条历史**时调用；snapshot 轮询期间绝不触发它（AC-23）。
   */
  library(sessionId: string, runId?: string): Promise<Result<LibraryView>>
  /**
   * 读技能正文（r10 AC-17）：编辑弹层打开时才读，读完才把 textarea 从骨架换成正文。
   * 走的是 memory 路由的 `track=skill` 分支（auth 与错误处理完全复用）。
   */
  readSkill(sessionId: string, id: string): Promise<Result<SkillBodyPayload>>
}

export interface ApiOptions {
  /** 缺省同源；测试或非标准部署时可注入。 */
  baseUrl?: string
  fetchImpl?: typeof fetch
}

/** 一次客户端请求失败的只读记录（`clientErrorLog()` 返回的条目）。 */
export interface ClientErrorEntry {
  /** 失败发生时刻（`Date.now()`）。 */
  at: number
  /** 请求方法（大写，如 `GET` / `POST`）。 */
  method: string
  /** 请求路径（已去掉 query，避免把会话值写进日志）。 */
  path: string
  /** HTTP 状态码；网络异常 / 环境缺少 fetch 时为 `null`。 */
  status: number | null
  /** 返回给调用方的错误文案（与 `{ error }` 一致）。 */
  message: string
}

const CLIENT_ERROR_LOG_LIMIT = 20
const CLIENT_ERROR_DETAIL_LIMIT = 300

/** 模块级环形缓冲：只保留最近 20 条，旧记录在超过上限时被挤掉。 */
const clientErrorEntries: ClientErrorEntry[] = []

/**
 * 读取客户端请求错误记录（只读副本，旧 → 新）。
 *
 * 返回的是逐条复制的数组与对象，调用方修改它不会影响缓冲里的记录。
 */
export function clientErrorLog(): readonly ClientErrorEntry[] {
  return clientErrorEntries.map((entry) => ({ ...entry }))
}

// 读取口面向宿主控制台/诊断（没有客户端内部调用方）。挂到 globalThis 上既方便在真实
// 宿主里查看失败记录，也让打包器不会把未内部引用的导出函数摇掉（lib/client.js 需可检索）。
if (typeof globalThis !== 'undefined') {
  ;(globalThis as { __dshAutoTeamClientErrorLog?: typeof clientErrorLog }).__dshAutoTeamClientErrorLog =
    clientErrorLog
}

function errorPathOf(path: string): string {
  const queryAt = path.indexOf('?')
  return queryAt === -1 ? path : path.slice(0, queryAt)
}

function collapseDetail(value: string): string {
  return Array.from(value.replace(/\s+/g, ' ').trim()).slice(0, CLIENT_ERROR_DETAIL_LIMIT).join('')
}

function recordClientError(method: string, path: string, status: number | null, message: string): void {
  clientErrorEntries.push({ at: Date.now(), method, path, status, message })
  if (clientErrorEntries.length > CLIENT_ERROR_LOG_LIMIT) {
    clientErrorEntries.splice(0, clientErrorEntries.length - CLIENT_ERROR_LOG_LIMIT)
  }
  if (typeof console !== 'undefined') {
    console.warn(`[auto-team] 面板请求失败（${method} ${path}）：${message}`)
  }
}

/**
 * 非 2xx 响应的错误详情：`response.text()` 只读一次。
 *
 * 优先取 JSON 顶层 string 且非空的 `error`，否则回退到折叠空白后的纯文本；
 * 两者都先折叠空白（连续空白变一个空格、去首尾）再截到 300 字符。
 * 空体或读取失败返回空串，由调用方给出不含详情的错误文案。
 */
async function readFailureDetail(response: Response): Promise<string> {
  let raw = ''
  try {
    raw = await response.text()
  } catch {
    return ''
  }
  const plain = collapseDetail(raw)
  if (plain === '') return ''
  try {
    const parsed: unknown = JSON.parse(raw)
    if (parsed !== null && typeof parsed === 'object') {
      const candidate = (parsed as { error?: unknown }).error
      if (typeof candidate === 'string') {
        const detail = collapseDetail(candidate)
        if (detail !== '') return detail
      }
    }
  } catch {
    // 不是合法 JSON：使用纯文本回退（下方返回 plain）。
  }
  return plain
}

export function createPanelApi(options: ApiOptions = {}): PanelApi {
  const base = (options.baseUrl ?? '').replace(/\/+$/, '')
  const doFetch = options.fetchImpl ?? (typeof fetch === 'function' ? fetch.bind(globalThis) : undefined)

  /** 全项目唯一解包点：HTTP 响应 → `{ data }` / `{ error }`。 */
  async function request<T>(path: string, init?: RequestInit): Promise<Result<T>> {
    const method = (init?.method ?? 'GET').toUpperCase()
    const displayPath = errorPathOf(path)
    const fail = (message: string, status: number | null): Result<T> => {
      recordClientError(method, displayPath, status, message)
      return { error: message }
    }

    if (!doFetch) return fail('当前环境没有 fetch，无法读取自动团队面板数据', null)
    try {
      const response = await doFetch(`${base}${path}`, {
        ...init,
        headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
      })
      if (!response.ok) {
        const detail = await readFailureDetail(response)
        const headline = `面板接口失败：HTTP ${response.status}（${method} ${displayPath}）`
        return fail(detail === '' ? headline : `${headline}：${detail}`, response.status)
      }

      let payload: { data?: T; error?: string } | null
      try {
        payload = (await response.json()) as { data?: T; error?: string } | null
      } catch {
        return fail('面板接口返回的不是合法 JSON（宿主版本可能不一致）', response.status)
      }
      if (payload === null || typeof payload !== 'object') {
        return fail('面板接口返回了空数据（契约不一致）', response.status)
      }
      const failure = (payload as { error?: unknown }).error
      if (typeof failure === 'string' && failure !== '') return fail(failure, response.status)
      const data = (payload as { data?: unknown }).data
      if (data === undefined) return fail('面板接口返回了空数据（契约不一致）', response.status)
      return { data: data as T }
    } catch (error) {
      return fail(
        `面板接口不可达（${method} ${displayPath}）：${error instanceof Error ? error.message : String(error)}`,
        null,
      )
    }
  }

  return {
    snapshot(sessionId: string, runId?: string) {
      const query = `sessionId=${encodeURIComponent(sessionId)}${
        runId === undefined || runId === '' ? '' : `&runId=${encodeURIComponent(runId)}`
      }`
      return request<PanelSnapshot>(`${BRIDGE_ROUTE}/snapshot?${query}`)
    },
    act(sessionId: string, action: PanelAction, runId?: string) {
      // r79：缺省不追加 runId 字段 → 旧调用与旧 fetch 断言字节级兼容。
      const body: { sessionId: string; action: PanelAction; runId?: string } = { sessionId, action }
      if (runId !== undefined && runId !== '') body.runId = runId
      return request<ActResult>(`${BRIDGE_ROUTE}/act`, {
        method: 'POST',
        body: JSON.stringify(body),
      })
    },
    readMemory(sessionId: string, track: MemoryTrack, name: string, workspace?: string) {
      const query = `track=${encodeURIComponent(track)}&name=${encodeURIComponent(name)}&sessionId=${encodeURIComponent(sessionId)}${
        workspace === undefined || workspace === '' ? '' : `&workspace=${encodeURIComponent(workspace)}`
      }`
      return request<MemoryBodyPayload>(`${BRIDGE_ROUTE}/memory?${query}`)
    },
    library(sessionId: string, runId?: string) {
      const query = `sessionId=${encodeURIComponent(sessionId)}${
        runId === undefined || runId === '' ? '' : `&runId=${encodeURIComponent(runId)}`
      }`
      return request<LibraryView>(`${BRIDGE_ROUTE}/library?${query}`)
    },
    readSkill(sessionId: string, id: string) {
      // track=skill 是 host/http.ts 里同一个自述式 body 读取口的分支（路由条数不变）
      const query = `track=skill&name=${encodeURIComponent(id)}&sessionId=${encodeURIComponent(sessionId)}`
      return request<SkillBodyPayload>(`${BRIDGE_ROUTE}/memory?${query}`)
    },
  }
}

/** 单例：两个挂载面（开关行与面板）必须共享同一实例，否则开关状态会两处不同步。 */
export const panelApi: PanelApi = createPanelApi()
