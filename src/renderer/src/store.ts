import { create } from 'zustand'
import {
  preserveCaseRuns,
  sameTargetDefinition,
  toTargetSummary,
  type TargetChangeEvent,
  type TargetSnapshot
} from '@shared/targetSync'
import { createEnvironment, createId, createParam } from '@shared/factories'
import type { DataChangeDomain, DataChangeEvent, DataChangeSource } from '@shared/dataSync'
import type {
  AppPaths,
  AppSettings,
  Environment,
  McpConfig,
  McpStatus,
  McpToolInfo,
  Project,
  ProjectImportRequest,
  ProjectImportResult,
  ResponseExample,
  Result,
  SendRecord,
  Target,
  TargetSummary,
  TargetTransferMode,
  TargetTransferPreview,
  TargetTransferResult
} from '@shared/types'
import { resolveRestoredActiveId } from '@shared/uiSession'
import { applyRestoredTabs, getProjectSession, loadUiSession } from './session'

export interface Tab {
  id: string
  name: string
  dirty: boolean
  /** 打开会话标识；异步读取返回时用于丢弃过期结果。 */
  openKey?: string
  /** 最近一次自动同步的来源，用于轻量反馈。 */
  syncedBy?: string
  /** 存在待处理更新时的外部来源。 */
  externalSource?: string
  syncError?: string
  /** 模型内容变化计数；编辑器据此重新解析引用。 */
  modelEpoch?: number
  /** 强制重建编辑器的次数；加载最新版时递增。 */
  resetKey?: number
}

interface AppState {
  ready: boolean
  project: Project | null
  projects: Project[]
  environments: Environment[]
  currentEnvId: string
  settings: AppSettings | null
  paths: AppPaths | null
  targets: TargetSummary[]
  tabs: Tab[]
  activeId: string | null
  drafts: Record<string, Target>
  /** 每个标签最近一次已保存的快照与并发校验标识。 */
  baselines: Record<string, TargetSnapshot>
  /** 外部更新时因本地编辑而暂缓应用的已保存快照。 */
  pendingUpdates: Record<string, TargetSnapshot>
  /** 弹窗等尚未提交的本地输入持有的锁计数。 */
  editLocks: Record<string, number>
  saveConflict: { id: string; snapshot: TargetSnapshot } | null
  syncNotice: string
  /** 环境/全局变量面板是否存在未保存编辑；外部写入时据此决定是否立即覆盖。 */
  dataEditing: Record<DataChangeDomain, boolean>
  /** 有未保存编辑时收到外部写入，等待用户确认刷新。 */
  pendingData: Record<DataChangeDomain, boolean>
  /** 全局变量数据版本计数；组件据此在无本地编辑时重新拉取。 */
  dataEpoch: { globals: number }
  records: Record<string, SendRecord | null>
  sendingId: string | null
  sendingRequestId: string | null
  mcpConfig: McpConfig | null
  mcpStatus: McpStatus | null
  mcpTools: McpToolInfo[]
  init: () => Promise<void>
  selectProject: (projectId: string) => Promise<void>
  createProject: (name: string) => Promise<void>
  createProjectOnly: (name: string) => Promise<Project>
  renameProject: (projectId: string, name: string) => Promise<void>
  deleteProject: (projectId: string) => Promise<void>
  importProject: (input: ProjectImportRequest) => Promise<ProjectImportResult>
  previewTargetTransfer: (
    id: string,
    destinationProjectId: string,
    mode: TargetTransferMode
  ) => Promise<TargetTransferPreview>
  transferTargetToProject: (
    id: string,
    destinationProjectId: string,
    mode: TargetTransferMode
  ) => Promise<TargetTransferResult>
  reloadTargets: () => Promise<void>
  reloadEnvironments: () => Promise<void>
  refreshProject: () => Promise<'updated' | 'current' | 'pending' | undefined>
  openTarget: (id: string) => Promise<void>
  createTarget: (parentId: string, type: 'folder' | 'api') => Promise<Target>
  cloneTarget: (id: string) => Promise<Target>
  replaceDraft: (target: Target) => void
  addEnvironment: (name?: string) => Promise<Environment>
  saveTarget: (id: string, confirmedRevision?: string) => Promise<void>
  syncTargets: (event?: TargetChangeEvent) => Promise<void>
  syncDataChanges: (event: DataChangeEvent) => Promise<void>
  setDataEditing: (domain: DataChangeDomain, editing: boolean) => void
  clearPendingData: (domain: DataChangeDomain) => void
  applyPendingData: (domain: DataChangeDomain) => Promise<void>
  loadLatest: (id: string) => Promise<void>
  saveCopy: (id: string) => Promise<void>
  lockEditing: (id: string, delta: number) => void
  applyDerivedPatch: (id: string, patch: Partial<Target>) => void
  reorderTargets: (parentId: string, orderedIds: string[]) => Promise<void>
  deleteTarget: (id: string) => Promise<void>
  deleteTargets: (ids: string[]) => Promise<void>
  closeTab: (id: string) => void
  /** 只清理本地标签与草稿，不调用后端删除。 */
  discardTargets: (ids: string[]) => void
  setActive: (id: string) => void
  patchDraft: (id: string, patch: Partial<Target>) => void
  setEnv: (envId: string) => Promise<void>
  sendActive: (targetId?: string) => Promise<SendRecord>
  cancelSend: () => Promise<void>
  saveSettings: (next: AppSettings) => Promise<void>
  reloadMcp: () => Promise<void>
  saveMcp: (next: McpConfig) => Promise<void>
  regenerateMcpToken: () => Promise<void>
}

function unwrap<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.error)
  return result.data
}

let treeReadSequence = 0
let treeReadPending = false
const pendingTargetReads = new Set<string>()
const ownSaves = new Set<string>()
const targetReads = new Map<string, number>()
/** 正在应用延迟外部刷新的领域，避免幂等调用重复拉取。 */
const pendingApplies = new Set<DataChangeDomain>()

export function hasLocalEdits(id: string): boolean {
  const state = useApp.getState()
  return !!state.tabs.find(tab => tab.id === id)?.dirty || (state.editLocks[id] ?? 0) > 0
}

/** 标签上展示的外部更新来源；MCP 之外的协同写入统一记为“外部”。 */
function externalLabel(id: string): string {
  return useApp.getState().tabs.find(tab => tab.id === id)?.externalSource ?? '外部'
}

interface RefreshOptions {
  /** 外部更新的展示来源；local 时忽略。 */
  source?: string
  force?: boolean
  runtimeOnly?: boolean
  modelsChanged?: boolean
  /** 同一次界面操作已由本地应用：只校准并发基线，不显示为外部更新。 */
  local?: boolean
  /** 手动刷新确认已读取的版本，但不丢弃待处理的外部更改。 */
  manual?: boolean
}

async function refreshOpenTarget(id: string, options: RefreshOptions = {}): Promise<void> {
  const { source = '外部', force = false, runtimeOnly = false, modelsChanged = false, local = false, manual = false } = options
  const before = useApp.getState()
  const projectId = before.project?.project_id, tab = before.tabs.find(tab => tab.id === id)
  if (!projectId || !tab) return
  const key = `${projectId}:${id}`, sequence = (targetReads.get(key) ?? 0) + 1
  targetReads.set(key, sequence)
  pendingTargetReads.add(key)
  try {
    const snapshot = unwrap(await window.api.targets.read(projectId, id))
    const state = useApp.getState()
    if (state.project?.project_id !== projectId || state.tabs.find(item => item.id === id)?.openKey !== tab.openKey || targetReads.get(key) !== sequence) return
    if (runtimeOnly && snapshot.target) {
      useApp.setState(current => {
        const draft = current.drafts[id]
        if (!draft) return current
        return { drafts: { ...current.drafts, [id]: preserveCaseRuns(draft, snapshot.target) } }
      })
      return
    }
    const changed = snapshot.revision !== state.baselines[id]?.revision
    if (!force && !changed && !modelsChanged) {
      useApp.setState(current => ({
        ...(current.drafts[id]?.cases?.length ? {
          drafts: { ...current.drafts, [id]: preserveCaseRuns(current.drafts[id], snapshot.target) }
        } : {}),
        tabs: current.tabs.map(item => item.id === id ? {
          ...item, syncError: undefined,
          ...(manual && !current.pendingUpdates[id] ? { syncedBy: undefined } : {})
        } : item)
      }))
      return
    }
    if (!snapshot.target) {
      // 删除永远不丢弃本地内容：没有本地编辑才关闭标签，否则保留草稿并提供复制/另存。
      if (local || !hasLocalEdits(id)) {
        if (!local) {
          useApp.setState(current => ({
            syncNotice: `${source} 已删除「${tab.name}」，标签已关闭`,
            saveConflict: current.saveConflict?.id === id ? null : current.saveConflict
          }))
        }
        useApp.getState().closeTab(id)
        return
      }
      useApp.setState(current => ({
        pendingUpdates: { ...current.pendingUpdates, [id]: snapshot },
        saveConflict: current.saveConflict?.id === id ? { id, snapshot } : current.saveConflict,
        tabs: current.tabs.map(item => item.id === id ? { ...item, externalSource: source, syncError: undefined } : item)
      }))
      return
    }
    if (local && !state.pendingUpdates[id]) {
      const edited = hasLocalEdits(id)
      useApp.setState(current => {
        const pendingUpdates = { ...current.pendingUpdates }
        if (!edited) delete pendingUpdates[id]
        const tabs = edited ? current.tabs : current.tabs.map(item => item.id === id ? {
          ...item, name: snapshot.target!.name, dirty: false, syncError: undefined,
          // 普通保存不需要重建编辑器；只有模型内容变化时才让编辑器重新解析引用。
          modelEpoch: (item.modelEpoch ?? 0) + (modelsChanged ? 1 : 0),
          resetKey: (item.resetKey ?? 0) + (force ? 1 : 0)
        } : item)
        return {
          baselines: { ...current.baselines, [id]: snapshot },
          pendingUpdates,
          ...(edited ? {} : { drafts: { ...current.drafts, [id]: snapshot.target! } }),
          tabs
        }
      })
      return
    }
    if (!force && hasLocalEdits(id)) {
      useApp.setState(current => {
        // 手动重读同一个待处理版本时，保留它原有的更新来源。
        const alreadyPending = manual && current.pendingUpdates[id]?.revision === snapshot.revision
        return {
          pendingUpdates: { ...current.pendingUpdates, [id]: snapshot },
          tabs: current.tabs.map(item => item.id === id ? {
            ...item, externalSource: alreadyPending ? (item.externalSource ?? source) : source, syncError: undefined
          } : item)
        }
      })
      return
    }
    useApp.setState(current => {
      const pendingUpdates = { ...current.pendingUpdates }; delete pendingUpdates[id]
      return {
        drafts: { ...current.drafts, [id]: snapshot.target! },
        baselines: { ...current.baselines, [id]: snapshot }, pendingUpdates,
        saveConflict: current.saveConflict?.id === id ? null : current.saveConflict,
        tabs: current.tabs.map(item => item.id === id ? { ...item, name: snapshot.target!.name, dirty: false,
          externalSource: undefined, syncError: undefined, syncedBy: manual ? undefined : source,
          modelEpoch: (item.modelEpoch ?? 0) + (modelsChanged ? 1 : 0), resetKey: (item.resetKey ?? 0) + (force ? 1 : 0) } : item)
      }
    })
  } catch (error) {
    if (useApp.getState().project?.project_id === projectId && targetReads.get(key) === sequence) {
      useApp.setState(current => ({ tabs: current.tabs.map(item => item.id === id ? { ...item, syncError: (error as Error).message } : item) }))
    }
    throw error
  } finally {
    if (targetReads.get(key) === sequence) pendingTargetReads.delete(key)
  }
}

function updateSummary(targets: TargetSummary[], saved: Target): TargetSummary[] {
  const index = targets.findIndex(item => item.target_id === saved.target_id)
  const items = targets.slice()
  const summary = toTargetSummary(saved)
  if (index < 0) items.push(summary)
  else items[index] = summary
  if (index < 0 || targets[index].sort !== summary.sort) items.sort((a, b) => a.sort - b.sort)
  return items
}

async function submitChecked(projectId: string, target: Target, revision: string) {
  const operationId = createId('save')
  ownSaves.add(operationId)
  try {
    return unwrap(await window.api.targets.saveChecked(projectId, target, revision, operationId))
  } finally {
    // 主进程的变更事件可能晚于 IPC 结果到达。
    setTimeout(() => ownSaves.delete(operationId), 2000)
  }
}

export interface TreeEdit {
  projectId: string
  target: Target
  revision: string
  openKey?: string
}

/** 即使没有打开标签，弹窗也要提示后续变更，但不能把通知当作新的保存基线。 */
export function onTreeEditChange(edit: TreeEdit, notify: (deleted: boolean) => void): () => void {
  return window.api.targets.onChanged(event => {
    if (event.projectId !== edit.projectId || (event.source === 'ui' && ownSaves.has(event.operationId))) return
    const change = event.changes.find(item => item.targetId === edit.target.target_id)
    if (change && change.kind !== 'runtime') notify(change.kind === 'deleted')
  })
}

/** 弹窗显示的初始内容与提交时的校验标识必须来自同一次读取。 */
export async function beginTreeEdit(id: string): Promise<TreeEdit> {
  const state = useApp.getState()
  const projectId = state.project?.project_id
  if (!projectId) throw new Error('项目未就绪')
  const tab = state.tabs.find(tab => tab.id === id)
  if (tab) {
    const revision = state.baselines[id]?.revision
    if (!revision || !state.drafts[id] || !tab.openKey) throw new Error('请先在标签中处理未保存的草稿')
    return { projectId, target: state.drafts[id], revision, openKey: tab.openKey }
  }
  const { target, revision } = unwrap(await window.api.targets.read(projectId, id))
  if (useApp.getState().project?.project_id !== projectId) throw new Error('项目已切换')
  if (!target || !revision) throw new Error('接口或目录已被删除')
  return { projectId, target, revision }
}

/** 无标签的编辑在原弹窗处理冲突。覆盖只提交当前字段，并再次检查刚确认的版本。 */
export async function saveTreeEdit(
  edit: TreeEdit, patch: { name: string } | { description: string }, confirmed?: TargetSnapshot
): Promise<TargetSnapshot | null> {
  const { projectId, openKey } = edit
  const id = edit.target.target_id
  const state = useApp.getState()
  if (state.project?.project_id !== projectId) throw new Error('项目已切换')
  if (openKey) {
    if (state.tabs.find(tab => tab.id === id)?.openKey !== openKey || !state.drafts[id]) {
      throw new Error('标签已关闭，请复制输入后重新编辑')
    }
    state.patchDraft(id, patch)
    try {
      await state.saveTarget(id, edit.revision)
    } catch (error) {
      // 已打开标签的内容保留在草稿中，由统一的保存冲突弹窗继续处理。
      const conflict = useApp.getState().saveConflict
      if (conflict?.id !== id || conflict === state.saveConflict) throw error
    }
    return null
  }
  const { target, revision } = confirmed ?? edit
  if (!target || !revision) throw new Error('接口或目录已被删除')
  if (target.project_id !== projectId || target.target_id !== id) throw new Error('编辑对象已变更')
  const treeBefore = treeReadSequence
  const saved = await submitChecked(projectId, { ...target, ...patch }, revision)
  if (saved.status !== 'saved') return saved
  if (useApp.getState().project?.project_id !== projectId) return null
  const reload = treeReadSequence !== treeBefore || treeReadPending
  useApp.setState(current => ({ targets: updateSummary(current.targets, saved.target) }))
  // 若用户在等待保存期间打开了接口，按当前的编辑状态合并或提示冲突。
  await Promise.all([reload && useApp.getState().reloadTargets(), refreshOpenTarget(id)])
  return null
}

/** 在初始化读取之前订阅；路由切换不影响监听。 */
export function connectTargetSync(): () => void {
  const sync = (event?: TargetChangeEvent): void => { void useApp.getState().syncTargets(event).catch(() => undefined) }
  const off = window.api.targets.onChanged(sync)
  const onFocus = (): void => sync()
  window.addEventListener('focus', onFocus)
  return () => { off(); window.removeEventListener('focus', onFocus) }
}

/** 合并窗口内的来源优先级；保留更高优先级的来源，避免 runtime 吞掉外部写入。 */
const dataSourceRank: Record<DataChangeSource, number> = { ui: 0, runtime: 1, system: 2, agent: 3, mcp: 4 }

/** 环境与全局变量的变更订阅；短时间内合并同一项目的多个领域事件。 */
export function connectDataSync(): () => void {
  const queued = new Map<string, DataChangeEvent>()
  let timer: ReturnType<typeof setTimeout> | null = null
  const flush = (): void => {
    timer = null
    const events = [...queued.values()]
    queued.clear()
    const state = useApp.getState()
    for (const event of events) void state.syncDataChanges(event).catch(() => undefined)
  }
  const onChange = (event: DataChangeEvent): void => {
    const existing = queued.get(event.projectId)
    const source = existing && dataSourceRank[existing.source] > dataSourceRank[event.source]
      ? existing.source
      : event.source
    queued.set(event.projectId, {
      projectId: event.projectId,
      source,
      operationId: event.operationId,
      domains: existing ? [...new Set([...existing.domains, ...event.domains])] : event.domains
    })
    if (timer) clearTimeout(timer)
    timer = setTimeout(flush, 60)
  }
  const off = window.api.data.onChanged((event) => onChange(event as DataChangeEvent))
  return () => { off(); if (timer) clearTimeout(timer); queued.clear() }
}

export function exampleFromRecord(record: SendRecord): ResponseExample {
  const response = record.response
  const headers = Object.entries(response?.headers ?? {}).map(([key, value]) =>
    createParam({ key, value: String(value) })
  )
  const cookies = (response?.cookies ?? []).map((cookie) =>
    createParam({ key: String(cookie.name ?? ''), value: String(cookie.value ?? '') })
  )
  const contentType =
    Object.entries(response?.headers ?? {}).find(
      ([key]) => key.toLowerCase() === 'content-type'
    )?.[1] ?? 'application/json'
  const requestBody =
    record.request.body === undefined || record.request.body === null
      ? ''
      : typeof record.request.body === 'string'
        ? record.request.body
        : JSON.stringify(record.request.body, null, 2)
  return {
    example_id: createId('ex'),
    expect: {
      name: '实时响应',
      code: response?.code ?? 0,
      content_type: String(contentType),
      is_default: 1
    },
    raw: response?.body ?? '',
    raw_parameter: headers,
    headers,
    cookies,
    request: {
      body_mode: record.request.mode,
      method: record.request.method,
      url: record.request.url,
      headers: Object.entries(record.request.headers ?? {}).map(([key, value]) =>
        createParam({ key, value: String(value) })
      ),
      body: requestBody
    }
  }
}

type RestoreLoad =
  | { id: string; status: 'ok'; target: Target; baseline: TargetSnapshot; pending?: TargetSnapshot; agentOwned: boolean }
  | { id: string; status: 'deleted' }
  | { id: string; status: 'transient' }

async function readEditorTab(projectId: string, id: string): Promise<RestoreLoad> {
  const { snapshot, agentDraft } = unwrap(await window.api.targets.open(projectId, id))
  if (!snapshot.target) return { id, status: 'deleted' }
  const stale = agentDraft && agentDraft.baseRevision !== snapshot.revision
  return {
    id, status: 'ok', target: agentDraft?.target ?? snapshot.target, agentOwned: !!agentDraft,
    baseline: stale ? { target: null, revision: agentDraft.baseRevision } : snapshot,
    pending: stale ? snapshot : undefined
  }
}

/** 启动时按会话记录恢复标签；已删除接口跳过，瞬时失败保留位置待下次重试。 */
async function restoreSessionTabs(projectId: string, targets: TargetSummary[]): Promise<void> {
  const saved = getProjectSession(projectId)
  const existing = new Set(targets.map((target) => target.target_id))
  const orderedIds = saved.tabs.filter((id) => existing.has(id))
  if (orderedIds.length === 0) {
    applyRestoredTabs(projectId, [], null)
    return
  }
  const loaded = await Promise.all(
    orderedIds.map(async (id): Promise<RestoreLoad> => {
      try {
        return await readEditorTab(projectId, id)
      } catch {
        // 瞬时读取失败不应永久删掉会话里的标签位置。
        return { id, status: 'transient' }
      }
    })
  )
  // 恢复期间用户可能切换项目；过期结果直接丢弃。
  if (useApp.getState().project?.project_id !== projectId) return
  const deleted = new Set(
    loaded.filter((item) => item.status === 'deleted').map((item) => item.id)
  )
  const persistIds = orderedIds.filter((id) => !deleted.has(id))
  const tabs: Tab[] = []
  const drafts: Record<string, Target> = {}
  const baselines: Record<string, TargetSnapshot> = {}
  const pendingUpdates: Record<string, TargetSnapshot> = {}
  let agentOwned = false
  for (const item of loaded) {
    if (item.status !== 'ok') continue
    tabs.push({
      id: item.id,
      name: item.target.name,
      dirty: item.agentOwned,
      openKey: createId('tab')
    })
    drafts[item.id] = item.target
    baselines[item.id] = item.baseline
    if (item.pending) pendingUpdates[item.id] = item.pending
    agentOwned = agentOwned || item.agentOwned
  }
  const validIds = tabs.map((tab) => tab.id)
  // UI 激活项只在成功打开的标签里回退；持久化激活项可保留瞬时失败的标签。
  const activeId = resolveRestoredActiveId(saved.tabs, new Set(validIds), saved.activeId)
  const persistedActiveId =
    activeId && persistIds.includes(activeId)
      ? activeId
      : saved.activeId && persistIds.includes(saved.activeId)
        ? saved.activeId
        : persistIds[0] ?? null
  useApp.setState((state) => ({
    tabs,
    drafts: { ...state.drafts, ...drafts },
    baselines: { ...state.baselines, ...baselines },
    pendingUpdates: { ...state.pendingUpdates, ...pendingUpdates },
    activeId,
    ...(agentOwned
      ? { syncNotice: '已恢复 Agent 未保存草稿；退出仅暂存，不会自动保存定义。' }
      : {})
  }))
  applyRestoredTabs(projectId, persistIds, persistedActiveId)
}

export const useApp = create<AppState>((set, get) => ({
  ready: false,
  project: null,
  projects: [],
  environments: [],
  currentEnvId: '',
  settings: null,
  paths: null,
  targets: [],
  tabs: [],
  activeId: null,
  drafts: {},
  baselines: {},
  pendingUpdates: {},
  editLocks: {},
  saveConflict: null,
  syncNotice: '',
  dataEditing: { environment: false, globals: false },
  pendingData: { environment: false, globals: false },
  dataEpoch: { globals: 0 },
  records: {},
  sendingId: null,
  sendingRequestId: null,
  mcpConfig: null,
  mcpStatus: null,
  mcpTools: [],

  init: async () => {
    await loadUiSession()
    const project = unwrap(await window.api.projects.ensureDefault())
    const projects = unwrap(await window.api.projects.list())
    let environments = unwrap(await window.api.envs.list(project.project_id))
    if (environments.length === 0) {
      const created = unwrap(
        await window.api.envs.save(project.project_id, {
          env_id: `e${Date.now().toString(16)}`,
          project_id: project.project_id,
          name: '默认环境',
          env_var_list: {},
          server_list: [{ server_id: '1', name: 'default', uri: '', sort: 1000 }],
          sort: 1000,
          is_private: -1,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString()
        } as Environment)
      )
      environments = [created]
    }
    const settings = unwrap(await window.api.settings.get())
    const paths = unwrap(await window.api.paths())
    const currentEnvId =
      environments.find((e) => e.env_id === settings.environment_id)?.env_id ??
      environments[0]?.env_id ??
      ''
    const mcpConfig = unwrap(await window.api.mcp.getConfig())
    const mcpStatus = unwrap(await window.api.mcp.status())
    const mcpTools = unwrap(await window.api.mcp.tools())
    const targets = unwrap(await window.api.targets.list(project.project_id))
    set({
      project,
      projects,
      environments,
      settings,
      paths,
      currentEnvId,
      targets,
      mcpConfig,
      mcpStatus,
      mcpTools
    })
    // 恢复完成后再暴露界面，避免用户在恢复期间打开的标签被整体替换。
    await restoreSessionTabs(project.project_id, get().targets)
    set({ ready: true })
  },

  selectProject: async (projectId) => {
    const previous = get().project
    if (get().sendingRequestId) await get().cancelSend()
    if (previous && previous.project_id !== projectId) {
      try {
        await window.api.mqtt.disconnectAll(previous.project_id)
      } catch {
        // 会话清理失败不应阻止项目切换。
      }
    }
    const projects = get().projects.length
      ? get().projects
      : unwrap(await window.api.projects.list())
    const project = projects.find((item) => item.project_id === projectId)
    if (!project) throw new Error('项目不存在')
    let environments = unwrap(await window.api.envs.list(projectId))
    if (environments.length === 0) {
      const created = unwrap(await window.api.envs.save(projectId, createEnvironment(projectId)))
      environments = [created]
    }
    const settings = unwrap(await window.api.settings.get())
    const paths = unwrap(await window.api.paths())
    const currentEnvId =
      environments.find((e) => e.env_id === settings.environment_id)?.env_id ??
      environments[0]?.env_id ??
      ''
    const targets = unwrap(await window.api.targets.list(projectId))
    set({
      project,
      environments,
      settings,
      paths,
      currentEnvId,
      targets,
      tabs: [],
      activeId: null,
      drafts: {},
      baselines: {},
      pendingUpdates: {},
      editLocks: {},
      saveConflict: null,
      syncNotice: '',
      records: {},
      sendingId: null,
      sendingRequestId: null
    })
    // 切换项目时恢复该项目自己的标签与激活项，避免界面清空、重启后又恢复出旧标签。
    await restoreSessionTabs(projectId, get().targets)
  },

  createProject: async (name) => {
    const project = unwrap(await window.api.projects.create(name))
    const projects = unwrap(await window.api.projects.list())
    set({ projects })
    await get().selectProject(project.project_id)
  },

  createProjectOnly: async (name) => {
    const project = unwrap(await window.api.projects.create(name))
    const projects = unwrap(await window.api.projects.list())
    set({ projects })
    return project
  },

  renameProject: async (projectId, name) => {
    const updated = unwrap(await window.api.projects.rename(projectId, name))
    const projects = unwrap(await window.api.projects.list())
    const current = get().project
    set({
      projects,
      project: current?.project_id === projectId ? updated : current
    })
  },

  deleteProject: async (projectId) => {
    if (get().project?.project_id === projectId) throw new Error('请先切换到其他项目再删除')
    unwrap(await window.api.projects.remove(projectId))
    const projects = unwrap(await window.api.projects.list())
    set({ projects })
  },

  importProject: async (input) => {
    const result = unwrap(await window.api.projects.importFile(input))
    const projects = unwrap(await window.api.projects.list())
    set({ projects })
    if (get().project?.project_id === result.project.project_id) {
      set({ project: result.project })
      await get().reloadTargets()
    } else {
      await get().selectProject(result.project.project_id)
    }
    return result
  },

  previewTargetTransfer: async (id, destinationProjectId, mode) => {
    const project = get().project
    if (!project) throw new Error('项目未就绪')
    return unwrap(
      await window.api.targets.transferPreview(project.project_id, id, destinationProjectId, mode)
    )
  },

  transferTargetToProject: async (id, destinationProjectId, mode) => {
    const project = get().project
    if (!project) throw new Error('项目未就绪')
    const preview = unwrap(
      await window.api.targets.transferPreview(project.project_id, id, destinationProjectId, mode)
    )
    const dirty = preview.target_ids.filter((targetId) => hasLocalEdits(targetId))
    if (dirty.length > 0) {
      const names = dirty
        .map((targetId) => get().tabs.find((tab) => tab.id === targetId)?.name ?? targetId)
        .join('、')
      throw new Error(`以下接口有未保存的修改，请先保存或关闭：${names}`)
    }
    const result = unwrap(
      await window.api.targets.transfer(project.project_id, id, destinationProjectId, mode)
    )
    // 只有移动会让当前项目失去这些节点；复制不动源项目。
    if (mode === 'move') {
      get().discardTargets(result.source_target_ids)
      await get().reloadTargets()
    }
    return result
  },

  reloadTargets: async () => {
    const project = get().project
    if (!project) return
    const sequence = ++treeReadSequence
    treeReadPending = true
    try {
      const targets = unwrap(await window.api.targets.list(project.project_id))
      if (get().project?.project_id === project.project_id && sequence === treeReadSequence) set({ targets })
    } finally {
      if (sequence === treeReadSequence) treeReadPending = false
    }
  },

  reloadEnvironments: async () => {
    const project = get().project
    if (!project) return
    const environments = unwrap(await window.api.envs.list(project.project_id))
    if (get().project?.project_id !== project.project_id) return
    set({
      environments,
      currentEnvId: environments.some((e) => e.env_id === get().currentEnvId)
        ? get().currentEnvId
        : environments[0]?.env_id ?? ''
    })
  },

  refreshProject: async () => {
    const before = get()
    if (!before.project) return
    await Promise.all([
      get().reloadTargets(),
      get().reloadEnvironments(),
      ...before.tabs.map(({ id }) => refreshOpenTarget(id, { manual: true }))
    ])
    const after = get()
    if (after.project !== before.project) return
    if (Object.keys(after.pendingUpdates).length) return 'pending'
    const changed = before.tabs.some(({ id }) =>
      before.baselines[id]?.revision !== after.baselines[id]?.revision
    ) || JSON.stringify(before.targets) !== JSON.stringify(after.targets)
      || JSON.stringify(before.environments) !== JSON.stringify(after.environments)
    return changed ? 'updated' : 'current'
  },

  openTarget: async (id) => {
    const project = get().project
    if (!project) return
    const existing = get().tabs.find((t) => t.id === id)
    if (existing) {
      set({ activeId: id })
      return
    }
    const opened = await readEditorTab(project.project_id, id)
    if (opened.status !== 'ok') return
    const { target, baseline, pending, agentOwned } = opened
    if (get().project?.project_id !== project.project_id || get().tabs.some(tab => tab.id === id)) return
    set((state) => ({
      drafts: { ...state.drafts, [id]: target },
      baselines: { ...state.baselines, [id]: baseline },
      ...(pending ? { pendingUpdates: { ...state.pendingUpdates, [id]: pending } } : {}),
      tabs: [...state.tabs, { id, name: target.name, dirty: agentOwned, openKey: createId('tab') }],
      activeId: id,
      ...(agentOwned ? { syncNotice: '已恢复 Agent 未保存草稿；退出仅暂存，不会自动保存定义。' } : {})
    }))
  },

  createTarget: async (parentId, type) => {
    const project = get().project
    if (!project) throw new Error('项目未就绪')
    const target = unwrap(await window.api.targets.create(project.project_id, parentId, type))
    await get().reloadTargets()
    if (type === 'api') {
      await get().openTarget(target.target_id)
    }
    return target
  },

  cloneTarget: async (id) => {
    const project = get().project
    if (!project) throw new Error('项目未就绪')
    const target = unwrap(await window.api.targets.clone(project.project_id, id))
    await get().reloadTargets()
    await get().openTarget(target.target_id)
    return target
  },

  replaceDraft: (target) => {
    set((state) => ({
      drafts: { ...state.drafts, [target.target_id]: target },
      baselines: { ...state.baselines, [target.target_id]: { target, revision: null } },
      tabs: state.tabs.map((tab) =>
        tab.id === target.target_id
          ? { ...tab, name: target.name, dirty: false }
          : tab
      )
    }))
    void refreshOpenTarget(target.target_id, { local: true }).catch(() => undefined)
  },

  addEnvironment: async (name = '新环境') => {
    const project = get().project
    if (!project) throw new Error('项目未就绪')
    const base = name.trim() || '新环境'
    const used = new Set(get().environments.map((item) => item.name))
    let next = base
    let suffix = 2
    while (used.has(next)) next = `${base} ${suffix++}`
    const env = unwrap(
      await window.api.envs.save(project.project_id, createEnvironment(project.project_id, next))
    )
    await get().reloadEnvironments()
    await get().setEnv(env.env_id)
    return env
  },

  saveTarget: async (id, confirmedRevision) => {
    const project = get().project
    const draft = get().drafts[id]
    if (!project || !draft) return
    const tabKey = get().tabs.find(tab => tab.id === id)?.openKey
    const revision = confirmedRevision ?? get().baselines[id]?.revision
    if (!revision && get().pendingUpdates[id]) {
      set({ saveConflict: { id, snapshot: get().pendingUpdates[id] } })
      throw new Error('接口已更新，请先处理保存冲突')
    }
    if (!revision) throw new Error('正在读取接口最新状态，请稍后保存')
    const payload = draft
    const key = `${project.project_id}:${id}`
    const readBefore = targetReads.get(key)
    const treeBefore = treeReadSequence
    const outcome = await submitChecked(project.project_id, payload, revision)
    if (get().project?.project_id !== project.project_id) return
    if (get().tabs.find(tab => tab.id === id)?.openKey !== tabKey) {
      // The original tab closed while saving. Its event was suppressed, so
      // refresh the tree and reconcile a reopened tab without losing edits.
      if (outcome.status === 'saved') await Promise.all([get().reloadTargets(), refreshOpenTarget(id)])
      return
    }
    if (outcome.status !== 'saved') {
      const snapshot = { target: outcome.target, revision: outcome.revision }
      set(state => ({ pendingUpdates: { ...state.pendingUpdates, [id]: snapshot },
        saveConflict: { id, snapshot }, tabs: state.tabs.map(tab => tab.id === id ? { ...tab, externalSource: tab.externalSource ?? '外部' } : tab) }))
      throw new Error(outcome.status === 'deleted' ? '接口已被删除，请复制内容或另存为新接口' : '接口已更新，请先处理保存冲突')
    }
    // A simultaneous refresh or an external write may have raced the IPC response.
    const recheck = targetReads.get(key) !== readBefore || pendingTargetReads.has(key)
    const reload = treeBefore !== treeReadSequence || treeReadPending
    const source = externalLabel(id)
    set(state => {
      const current = state.drafts[id]
      // 保存期间可能只更新了用例运行结果（不属于定义），不能据此把标签标脏。
      const unchanged = !!current && sameTargetDefinition(current, payload)
      const pendingUpdates = { ...state.pendingUpdates }; delete pendingUpdates[id]
      return {
        targets: updateSummary(state.targets, outcome.target),
        baselines: { ...state.baselines, [id]: { target: outcome.target, revision: outcome.revision } },
        drafts: unchanged ? { ...state.drafts, [id]: outcome.target } : state.drafts,
        tabs: state.tabs.map(tab => tab.id === id ? { ...tab, name: (unchanged ? outcome.target : state.drafts[id]).name,
          dirty: !unchanged, externalSource: undefined, syncedBy: undefined, syncError: undefined } : tab),
        pendingUpdates, saveConflict: null
      }
    })
    await Promise.all([
      reload && get().reloadTargets(),
      recheck && refreshOpenTarget(id, { source })
    ])
  },

  syncTargets: async (event) => {
    const projectId = get().project?.project_id
    if (!projectId || (event && event.projectId !== projectId)) return
    // The checked save response supplies the new baseline and summary. Its event
    // can arrive on either side of that response. Other windows still refresh.
    if (event?.source === 'ui' && ownSaves.has(event.operationId)) return
    const local = event?.source === 'ui'
    const source = event?.source === 'mcp' ? 'MCP' : '外部'
    const runtimeIds = new Set(event ? event.changes.filter(change => change.kind === 'runtime').map(change => change.targetId) : [])
    const ids = new Set(event ? event.changes.map(change => change.targetId) : get().tabs.map(tab => tab.id))
    if (event?.modelsChanged) {
      for (const tab of get().tabs) {
        const target = get().drafts[tab.id]
        if (target?.request?.body.model_id || target?.response?.example?.some(example => example.expect?.model_id)) ids.add(tab.id)
      }
    }
    await Promise.all([
      (!event || event.changes.some(change => change.kind !== 'runtime')) && get().reloadTargets(),
      ...[...ids].filter(id => get().tabs.some(tab => tab.id === id)).map(id =>
        refreshOpenTarget(id, { source, runtimeOnly: runtimeIds.has(id), modelsChanged: !!event?.modelsChanged, local }))
    ])
  },

  syncDataChanges: async (event) => {
    const projectId = get().project?.project_id
    if (!projectId || event.projectId !== projectId) return
    // 界面自身保存已经就地刷新；运行时写入静默处理，不打断编辑。
    if (event.source === 'ui') return
    const external = event.source !== 'runtime'
    const editing = get().dataEditing
    const pending = { ...get().pendingData }
    const epoch = { ...get().dataEpoch }
    const domains = new Set(event.domains)
    let reloadEnv = false
    if (domains.has('environment')) {
      if (editing.environment) {
        if (external) pending.environment = true
      } else {
        // 自动刷新后横幅不再有意义，必须同步清除待处理标记。
        pending.environment = false
        reloadEnv = true
      }
    }
    if (domains.has('globals')) {
      if (editing.globals) {
        if (external) pending.globals = true
      } else {
        pending.globals = false
        epoch.globals += 1
      }
    }
    set({ pendingData: pending, dataEpoch: epoch })
    if (reloadEnv) await get().reloadEnvironments()
  },

  setDataEditing: (domain, editing) => {
    if (get().dataEditing[domain] !== editing) {
      set((current) => ({ dataEditing: { ...current.dataEditing, [domain]: editing } }))
    }
    // 编辑改回原值时，积压的外部写入必须真正拉取，而不只是隐藏横幅。
    // apply 成功后 pending 清除，后续幂等调用不会再次触发，避免循环。
    if (!editing && get().pendingData[domain] && !pendingApplies.has(domain)) {
      pendingApplies.add(domain)
      void get().applyPendingData(domain)
        .catch(() => undefined)
        .finally(() => pendingApplies.delete(domain))
    }
  },

  clearPendingData: (domain) => {
    if (!get().pendingData[domain]) return
    set((state) => ({ pendingData: { ...state.pendingData, [domain]: false } }))
  },

  applyPendingData: async (domain) => {
    if (domain === 'environment') {
      // 先刷新成功再清除待处理；失败时保留横幅并把错误继续抛给调用方。
      await get().reloadEnvironments()
      set((state) => ({ pendingData: { ...state.pendingData, environment: false } }))
      return
    }
    set((state) => ({
      pendingData: { ...state.pendingData, globals: false },
      dataEpoch: { ...state.dataEpoch, globals: state.dataEpoch.globals + 1 }
    }))
  },

  loadLatest: async (id) => { await refreshOpenTarget(id, { source: externalLabel(id), force: true }) },

  saveCopy: async (id) => {
    const projectId = get().project?.project_id, draft = get().drafts[id]
    if (!projectId || !draft) return
    const saved = unwrap(await window.api.targets.saveCopy(projectId, draft))
    if (get().project?.project_id !== projectId) return
    await get().reloadTargets()
    await get().openTarget(saved.target_id)
  },

  lockEditing: (id, delta) => {
    set(state => ({ editLocks: { ...state.editLocks, [id]: Math.max(0, (state.editLocks[id] ?? 0) + delta) } }))
    if (delta < 0 && !hasLocalEdits(id) && get().pendingUpdates[id]) {
      void refreshOpenTarget(id, { source: externalLabel(id) }).catch(() => undefined)
    }
  },

  applyDerivedPatch: (id, patch) => {
    if (hasLocalEdits(id)) return
    set(state => state.drafts[id] ? { drafts: { ...state.drafts, [id]: { ...state.drafts[id], ...patch } } } : state)
  },

  reorderTargets: async (parentId, orderedIds) => {
    const project = get().project
    if (!project) return
    const targets = unwrap(
      await window.api.targets.reorder(project.project_id, parentId, orderedIds)
    )
    set((state) => {
      const drafts = { ...state.drafts }
      for (const summary of targets) {
        const draft = drafts[summary.target_id]
        if (draft) {
          drafts[summary.target_id] = {
            ...draft,
            parent_id: summary.parent_id,
            sort: summary.sort
          }
        }
      }
      return { targets, drafts }
    })
  },

  deleteTarget: async (id) => {
    const project = get().project
    if (!project) return
    unwrap(await window.api.targets.delete(project.project_id, id))
    await get().reloadTargets()
    get().closeTab(id)
    set((state) => {
      const drafts = { ...state.drafts }
      delete drafts[id]
      return { drafts }
    })
  },

  deleteTargets: async (ids) => {
    const project = get().project
    if (!project || ids.length === 0) return
    for (const id of ids) {
      unwrap(await window.api.targets.delete(project.project_id, id))
    }
    await get().reloadTargets()
    get().discardTargets(ids)
  },

  closeTab: (id) => get().discardTargets([id]),

  discardTargets: (ids) => {
    if (ids.length === 0) return
    const removed = new Set(ids)
    set((state) => {
      const activeIndex = state.activeId
        ? state.tabs.findIndex((tab) => tab.id === state.activeId)
        : -1
      const tabs = state.tabs.filter((tab) => !removed.has(tab.id))
      let activeId = state.activeId
      if (activeId && removed.has(activeId)) {
        let next: string | null = null
        for (let index = activeIndex - 1; index >= 0; index -= 1) {
          const candidate = state.tabs[index]
          if (!removed.has(candidate.id)) {
            next = candidate.id
            break
          }
        }
        activeId = next ?? tabs[0]?.id ?? null
      }
      const drafts = { ...state.drafts }
      const baselines = { ...state.baselines }
      const pendingUpdates = { ...state.pendingUpdates }
      const editLocks = { ...state.editLocks }
      for (const id of removed) {
        delete drafts[id]
        delete baselines[id]
        delete pendingUpdates[id]
        delete editLocks[id]
      }
      return {
        tabs,
        activeId,
        drafts,
        baselines,
        pendingUpdates,
        editLocks,
        saveConflict:
          state.saveConflict && removed.has(state.saveConflict.id) ? null : state.saveConflict
      }
    })
  },

  setActive: (id) => set({ activeId: id }),

  patchDraft: (id, patch) => {
    set((state) => {
      const draft = state.drafts[id]
      if (!draft) return state
      const next = { ...draft, ...patch }
      if (sameTargetDefinition(draft, next)) return state
      return {
        drafts: { ...state.drafts, [id]: next },
        tabs: state.tabs.map((t) =>
          t.id === id ? { ...t, dirty: true, name: patch.name ?? t.name, syncedBy: undefined } : t
        )
      }
    })
  },

  setEnv: async (envId) => {
    set({ currentEnvId: envId })
    const settings = get().settings
    if (settings) {
      const next = { ...settings, environment_id: envId }
      set({ settings: next })
      try {
        unwrap(await window.api.settings.save(next))
      } catch {
        // non-fatal
      }
    }
  },

  sendActive: async (targetId) => {
    const { project, drafts, currentEnvId, sendingId } = get()
    const activeId = targetId ?? get().activeId
    if (sendingId) throw new Error('已有请求正在发送，请稍后重试')
    if (!project || !activeId) throw new Error('没有打开接口')
    const draft = drafts[activeId]
    if (!draft) throw new Error('接口草稿不存在')
    const requestId = createId('send')
    set({ sendingId: activeId, sendingRequestId: requestId })
    try {
      const record = unwrap(await window.api.http.send(project.project_id, draft, currentEnvId, requestId))
      set((state) => state.project?.project_id === project.project_id && state.sendingRequestId === requestId
        ? { records: { ...state.records, [activeId]: record } } : {})
      // 运行时写入由 data:changed 事件负责同步，这里不能重新拉取环境，否则会覆盖正在编辑的表单。
      return record
    } finally {
      if (get().sendingRequestId === requestId) set({ sendingId: null, sendingRequestId: null })
    }
  },

  cancelSend: async () => {
    const requestId = get().sendingRequestId
    if (requestId) unwrap(await window.api.http.cancel(requestId))
  },

  saveSettings: async (next) => {
    const saved = unwrap(await window.api.settings.save(next))
    set({ settings: saved })
  },

  reloadMcp: async () => {
    const mcpConfig = unwrap(await window.api.mcp.getConfig())
    const mcpStatus = unwrap(await window.api.mcp.status())
    const mcpTools = unwrap(await window.api.mcp.tools())
    set({ mcpConfig, mcpStatus, mcpTools })
  },

  saveMcp: async (next) => {
    const result = unwrap(await window.api.mcp.saveConfig(next))
    set({ mcpConfig: result.config, mcpStatus: result.status })
  },

  regenerateMcpToken: async () => {
    const result = unwrap(await window.api.mcp.regenerateToken())
    set({ mcpConfig: result.config, mcpStatus: result.status })
  }
}))

/** 模型内容变化后递增，编辑器以此重新解析引用。 */
export function useModelEpoch(targetId: string | null | undefined): number {
  return useApp((state) => state.tabs.find((tab) => tab.id === targetId)?.modelEpoch ?? 0)
}
