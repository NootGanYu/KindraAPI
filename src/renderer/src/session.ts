import {
  createDefaultProjectSession,
  createEmptyUiSession,
  normalizeSessionMode,
  normalizeSessionRoute,
  normalizeUiProjectSession,
  normalizeUiSession,
  type UiProjectSession,
  type UiSession,
  type UiTabViewState
} from '@shared/uiSession'
import { useApp } from './store'

/**
 * 渲染层的工作现场记录器。
 * - 启动时加载文件，恢复标签后调用 applyRestoredTabs 写回内存。
 * - 组件把模式/路由/树/子页变更写入内存，统一节流 500ms 落盘。
 * - 切换项目时不改写新项目的标签，避免用空标签覆盖历史记录。
 */

let session: UiSession = createEmptyUiSession()
let currentProjectId: string | null = null
let saveTimer: ReturnType<typeof setTimeout> | null = null
let unsubscribe: (() => void) | null = null
let initialized = false

const SAVE_DELAY = 500

export async function loadUiSession(): Promise<UiSession> {
  try {
    const result = await window.api.session.get()
    session = result.ok ? normalizeUiSession(result.data) : createEmptyUiSession()
  } catch {
    session = createEmptyUiSession()
  }
  initialized = true
  return session
}

export function getProjectSession(projectId: string | null): UiProjectSession {
  if (!projectId) return createDefaultProjectSession()
  return session.projects[projectId] ?? createDefaultProjectSession()
}

function ensureProjectSession(projectId: string): UiProjectSession {
  let project = session.projects[projectId]
  if (!project) {
    project = createDefaultProjectSession()
    session.projects[projectId] = project
  }
  return project
}

/** 启动恢复标签后写回内存，保证后续保存不会把存活标签丢掉。 */
export function applyRestoredTabs(
  projectId: string,
  tabs: string[],
  activeId: string | null
): void {
  const project = ensureProjectSession(projectId)
  project.tabs = tabs
  project.activeId = activeId
  currentProjectId = projectId
  scheduleSave()
}

export function setSessionMode(projectId: string, mode: string): void {
  ensureProjectSession(projectId).mode = normalizeSessionMode(mode)
  scheduleSave()
}

export function setSessionSplitDir(
  projectId: string,
  splitDir: 'vertical' | 'horizontal'
): void {
  ensureProjectSession(projectId).splitDir = splitDir
  scheduleSave()
}

export function setSessionRoute(projectId: string, route: string): void {
  ensureProjectSession(projectId).route = normalizeSessionRoute(route)
  scheduleSave()
}

export function setTreeExpanded(projectId: string, expanded: string[] | null): void {
  ensureProjectSession(projectId).expanded = expanded
  scheduleSave()
}

export function setTreeScrollTop(projectId: string, top: number): void {
  ensureProjectSession(projectId).treeScrollTop = Math.max(0, Math.round(top))
  scheduleSave()
}

export function getTabUiState(projectId: string, targetId: string): UiTabViewState {
  return getProjectSession(projectId).tabUi[targetId] ?? {}
}

export function setTabUiState(
  projectId: string,
  targetId: string,
  patch: UiTabViewState
): void {
  const project = ensureProjectSession(projectId)
  project.tabUi[targetId] = { ...project.tabUi[targetId], ...patch }
  scheduleSave()
}

function scheduleSave(): void {
  if (!initialized || !currentProjectId) return
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveTimer = null
    void persist(currentProjectId)
  }, SAVE_DELAY)
}

/**
 * projectId 决定写哪个项目的现场；lastProjectId 决定“上次项目”指向。
 * 切换项目时要保存旧项目标签，但“上次项目”必须立即指向新项目，
 * 否则异常终止后会回到切走的旧项目。
 */
async function persist(projectId: string | null, lastProjectId?: string): Promise<void> {
  if (!initialized || !projectId) return
  const project = session.projects[projectId]
  if (!project) return
  const patch = normalizeUiProjectSession(project)
  const targetLastId = lastProjectId ?? projectId
  try {
    const result = await window.api.session.save({
      projectId,
      lastProjectId: targetLastId,
      patch
    })
    if (result.ok) session.lastProjectId = targetLastId
  } catch (error) {
    // 会话是尽力而为：写失败不阻塞使用，下一次变更会重试。
    console.error('保存工作现场失败', error)
  }
}

/** 立即落盘；窗口隐藏到托盘与真正退出前调用。 */
export async function flushUiSession(): Promise<void> {
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
  await persist(currentProjectId)
}

/** 订阅 store 的标签变化；项目切换时只保存旧项目，不覆盖新项目。 */
export function connectUiSessionRecorder(): () => void {
  if (unsubscribe) return unsubscribe
  const initial = useApp.getState()
  currentProjectId = initial.project?.project_id ?? null
  if (currentProjectId) ensureProjectSession(currentProjectId)

  unsubscribe = useApp.subscribe((state, prev) => {
    const nextId = state.project?.project_id ?? null
    const prevId = prev.project?.project_id ?? null
    if (nextId !== prevId) {
      // 切走前保存旧项目的最近标签；“上次项目”同时指向新项目。
      if (prevId) void persist(prevId, nextId ?? undefined)
      currentProjectId = nextId
      if (nextId) ensureProjectSession(nextId)
      return
    }
    if (!nextId) return
    // 名称、同步提示和草稿状态不属于持久化的标签位置。
    const orderChanged = state.tabs !== prev.tabs && (state.tabs.length !== prev.tabs.length ||
      state.tabs.some((tab, index) => tab.id !== prev.tabs[index].id))
    if (orderChanged || state.activeId !== prev.activeId) {
      const project = ensureProjectSession(nextId)
      project.tabs = state.tabs.map((tab) => tab.id)
      project.activeId = state.activeId
      scheduleSave()
    }
  })

  return () => {
    unsubscribe?.()
    unsubscribe = null
  }
}
