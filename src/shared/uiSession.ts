/**
 * 工作现场（UI Session）：按项目记住退出前的界面位置，启动时还原。
 * 这里只放纯数据结构与纯函数，主进程与渲染进程共用。
 */

export const UI_SESSION_VERSION = 1
export const MAX_SESSION_TABS = 200
export const MAX_SESSION_FOLDERS = 2000
export const MAX_SESSION_TAB_UI = 500

export const UI_SESSION_MODES = ['设计', '调试', '接口用例', '一键压测', 'Mock'] as const
export type UiSessionMode = (typeof UI_SESSION_MODES)[number]

export const UI_SESSION_ROUTES = [
  '/apis',
  '/history',
  '/docs',
  '/schemas',
  '/mqtt',
  '/git',
  '/settings',
  '/automation'
] as const

const ID_RE = /^[A-Za-z0-9_-]{1,80}$/

/** 单个标签内部的子页状态（按 targetId 记忆）。 */
export interface UiTabViewState {
  /** 请求区当前子页：Header / Query / Path / Body / 认证 / Cookie / 预执行操作 / 后执行操作。 */
  requestTab?: string
  /** 响应区当前子页：实时响应 / 响应示例 等。 */
  responseTab?: string
  /** 响应区视图：pretty / raw。 */
  viewMode?: string
}

/** 单个项目的工作现场。 */
export interface UiProjectSession {
  /** 打开的标签 targetId 列表，按显示顺序。 */
  tabs: string[]
  /** 当前激活标签 targetId。 */
  activeId: string | null
  /** 工作模式。 */
  mode: string
  /** 分屏方向。 */
  splitDir: 'vertical' | 'horizontal'
  /** 侧栏路由。 */
  route: string
  /** 接口树展开的目录 id 列表；null 表示沿用默认（全部展开）。 */
  expanded: string[] | null
  /** 接口树滚动位置。 */
  treeScrollTop: number
  /** 按接口 id 记忆的子页状态。 */
  tabUi: Record<string, UiTabViewState>
}

export interface UiWindowState {
  width: number
  height: number
  x?: number
  y?: number
  maximized: boolean
}

export interface UiSession {
  version: number
  lastProjectId: string | null
  window: UiWindowState | null
  projects: Record<string, UiProjectSession>
}

/** 渲染层写入单个项目的增量；未提交字段由主进程保留。 */
export interface UiSessionSaveInput {
  projectId: string
  lastProjectId: string
  patch: UiProjectSession
}

export interface WorkArea {
  x: number
  y: number
  width: number
  height: number
}

export interface WindowRestoreDefaults {
  width: number
  height: number
  minWidth: number
  minHeight: number
}

export interface ResolvedWindowState {
  width: number
  height: number
  x: number
  y: number
  maximized: boolean
}

export function createDefaultProjectSession(): UiProjectSession {
  return {
    tabs: [],
    activeId: null,
    mode: '调试',
    splitDir: 'vertical',
    route: '/apis',
    expanded: null,
    treeScrollTop: 0,
    tabUi: {}
  }
}

export function createEmptyUiSession(): UiSession {
  return {
    version: UI_SESSION_VERSION,
    lastProjectId: null,
    window: null,
    projects: {}
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readString(value: unknown, max = 200): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value.slice(0, max) : undefined
}

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === 'number' && Number.isFinite(value) ? value : fallback
  return Math.min(max, Math.max(min, parsed))
}

/** 过滤非法/重复 id，并截断到上限。 */
export function capIdList(value: unknown, max: number): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of value) {
    if (result.length >= max) break
    if (typeof item !== 'string' || !ID_RE.test(item) || seen.has(item)) continue
    seen.add(item)
    result.push(item)
  }
  return result
}

export function normalizeSessionRoute(value: unknown): string {
  return typeof value === 'string' && (UI_SESSION_ROUTES as readonly string[]).includes(value)
    ? value
    : '/apis'
}

export function normalizeSessionMode(value: unknown): string {
  return typeof value === 'string' && (UI_SESSION_MODES as readonly string[]).includes(value)
    ? value
    : '调试'
}

function normalizeTabUi(value: unknown): Record<string, UiTabViewState> {
  if (!isRecord(value)) return {}
  const result: Record<string, UiTabViewState> = {}
  let count = 0
  for (const [id, raw] of Object.entries(value)) {
    if (count >= MAX_SESSION_TAB_UI) break
    if (!ID_RE.test(id) || !isRecord(raw)) continue
    const entry: UiTabViewState = {}
    const requestTab = readString(raw.requestTab, 40)
    const responseTab = readString(raw.responseTab, 40)
    const viewMode = readString(raw.viewMode, 20)
    if (requestTab) entry.requestTab = requestTab
    if (responseTab) entry.responseTab = responseTab
    if (viewMode) entry.viewMode = viewMode
    result[id] = entry
    count += 1
  }
  return result
}

export function normalizeUiProjectSession(value: unknown): UiProjectSession {
  const defaults = createDefaultProjectSession()
  if (!isRecord(value)) return defaults
  const activeId =
    typeof value.activeId === 'string' && ID_RE.test(value.activeId) ? value.activeId : null
  const expanded = Array.isArray(value.expanded)
    ? capIdList(value.expanded, MAX_SESSION_FOLDERS)
    : null
  return {
    tabs: capIdList(value.tabs, MAX_SESSION_TABS),
    activeId,
    mode: normalizeSessionMode(value.mode),
    splitDir: value.splitDir === 'horizontal' ? 'horizontal' : 'vertical',
    route: normalizeSessionRoute(value.route),
    expanded,
    treeScrollTop: clampNumber(value.treeScrollTop, 0, 0, 10_000_000),
    tabUi: normalizeTabUi(value.tabUi)
  }
}

function normalizeWindow(value: unknown): UiWindowState | null {
  if (!isRecord(value)) return null
  if (typeof value.width !== 'number' || typeof value.height !== 'number') return null
  if (!Number.isFinite(value.width) || !Number.isFinite(value.height)) return null
  const window: UiWindowState = {
    width: Math.round(value.width),
    height: Math.round(value.height),
    maximized: value.maximized === true
  }
  if (typeof value.x === 'number' && Number.isFinite(value.x)) window.x = Math.round(value.x)
  if (typeof value.y === 'number' && Number.isFinite(value.y)) window.y = Math.round(value.y)
  return window
}

export function normalizeUiSession(value: unknown): UiSession {
  const result = createEmptyUiSession()
  if (!isRecord(value)) return result
  result.lastProjectId =
    typeof value.lastProjectId === 'string' && ID_RE.test(value.lastProjectId)
      ? value.lastProjectId
      : null
  result.window = normalizeWindow(value.window)
  if (isRecord(value.projects)) {
    for (const [projectId, project] of Object.entries(value.projects)) {
      if (!ID_RE.test(projectId)) continue
      result.projects[projectId] = normalizeUiProjectSession(project)
    }
  }
  return result
}

/**
 * 恢复时的激活项：优先原激活项；不存在则取原顺序中它前一个仍存在的标签，
 * 再退到第一个仍存在的标签。
 */
export function resolveRestoredActiveId(
  originalIds: string[],
  existingIds: Set<string>,
  activeId: string | null
): string | null {
  if (originalIds.length === 0) return null
  if (activeId && existingIds.has(activeId)) return activeId
  const index = activeId ? originalIds.indexOf(activeId) : -1
  if (index >= 0) {
    for (let next = index - 1; next >= 0; next -= 1) {
      const candidate = originalIds[next]
      if (existingIds.has(candidate)) return candidate
    }
  }
  return originalIds.find((id) => existingIds.has(id)) ?? null
}

function intersectLength(aStart: number, aSize: number, bStart: number, bSize: number): number {
  return Math.min(aStart + aSize, bStart + bSize) - Math.max(aStart, bStart)
}

/** 窗口是否至少有一部分落在某个显示器工作区内，避免恢复到屏幕外。 */
export function isRectVisibleOnWorkAreas(
  rect: WorkArea,
  workAreas: WorkArea[],
  minVisible = 64
): boolean {
  if (workAreas.length === 0) return false
  return workAreas.some((area) => {
    const width = intersectLength(rect.x, rect.width, area.x, area.width)
    const height = intersectLength(rect.y, rect.height, area.y, area.height)
    return width >= Math.min(minVisible, rect.width) && height >= Math.min(minVisible, rect.height)
  })
}

export function resolveWindowState(
  saved: UiWindowState | null,
  workAreas: WorkArea[],
  defaults: WindowRestoreDefaults,
  primaryWorkArea?: WorkArea
): ResolvedWindowState {
  const areas = workAreas.length > 0 ? workAreas : [{ x: 0, y: 0, width: 1920, height: 1080 }]
  const maxWidth = Math.max(...areas.map((area) => area.width), defaults.minWidth)
  const maxHeight = Math.max(...areas.map((area) => area.height), defaults.minHeight)
  const savedWidth = Math.round(
    clampNumber(saved?.width, defaults.width, defaults.minWidth, maxWidth)
  )
  const savedHeight = Math.round(
    clampNumber(saved?.height, defaults.height, defaults.minHeight, maxHeight)
  )
  const hasPosition =
    typeof saved?.x === 'number' &&
    typeof saved?.y === 'number' &&
    isRectVisibleOnWorkAreas(
      { x: saved.x, y: saved.y, width: savedWidth, height: savedHeight },
      areas
    )
  // 位置失效（越界/显示器变化）时回到默认尺寸，而不是沿用旧尺寸。
  const width = hasPosition
    ? savedWidth
    : Math.round(clampNumber(defaults.width, defaults.width, defaults.minWidth, maxWidth))
  const height = hasPosition
    ? savedHeight
    : Math.round(clampNumber(defaults.height, defaults.height, defaults.minHeight, maxHeight))
  const primary = primaryWorkArea ?? areas[0]
  return {
    width,
    height,
    x: hasPosition && typeof saved?.x === 'number'
      ? saved.x
      : Math.round(primary.x + (primary.width - width) / 2),
    y: hasPosition && typeof saved?.y === 'number'
      ? saved.y
      : Math.round(primary.y + (primary.height - height) / 2),
    maximized: saved?.maximized === true
  }
}
