import { connectAgentDraftSync, flushAgentDrafts } from './agentDraftSync'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { UI_SESSION_ROUTES } from '@shared/uiSession'
import { App as AntApp, Spin } from 'antd'
import { connectDataSync, connectTargetSync, useApp } from './store'
import {
  connectUiSessionRecorder,
  flushUiSession,
  getProjectSession,
  setSessionRoute
} from './session'
import TargetSyncGuard from './components/TargetSyncGuard'
import TopBar from './components/TopBar'
import LeftNav from './components/LeftNav'
import ApisPage from './pages/ApisPage'
import HistoryPage from './pages/HistoryPage'
import SettingsPage from './pages/SettingsPage'
import AutomationPage from './pages/AutomationPage'
import SchemasPage from './pages/SchemasPage'
import DocsPage from './pages/DocsPage'
import GitPage from './pages/GitPage'
import MqttPage from './pages/MqttPage'
import AgentDock from './components/AgentDock'

/**
 * 未知路径的兜底：首次进入（`/`）跳到上次路由，其余未知路径回 `/apis`。
 * 这样恢复路由只发生一次，不会和记录逻辑互相覆盖。
 */
function SessionRouteFallback(): JSX.Element {
  const { pathname } = useLocation()
  const projectId = useApp((s) => s.project?.project_id ?? null)
  const target = pathname === '/' && projectId ? getProjectSession(projectId).route : '/apis'
  return <Navigate to={target} replace />
}

/** 只记录用户实际停留的已知路由；切换项目后的第一次效果不写入。 */
function SessionRouteRecorder(): JSX.Element {
  const { pathname } = useLocation()
  const projectId = useApp((s) => s.project?.project_id ?? null)
  const lastProject = useRef<string | null>(null)

  useEffect(() => {
    if (!projectId) {
      lastProject.current = null
      return
    }
    // 切换项目时不把旧项目的当前路由写进新项目。
    if (lastProject.current !== projectId) {
      lastProject.current = projectId
      return
    }
    if (!(UI_SESSION_ROUTES as readonly string[]).includes(pathname)) return
    setSessionRoute(projectId, pathname)
  }, [projectId, pathname])

  return <></>
}

function Shell(): JSX.Element {
  return (
    <div className="app-shell">
      <SessionRouteRecorder />
      <TopBar />
      <div className="shell">
        <LeftNav />
        <div className="main">
          <Routes>
            <Route path="/apis" element={<ApisPage />} />
            <Route path="/history" element={<HistoryPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/docs" element={<DocsPage />} />
            <Route path="/schemas" element={<SchemasPage />} />
            <Route path="/automation" element={<AutomationPage />} />
            <Route path="/git" element={<GitPage />} />
            <Route path="/mqtt" element={<MqttPage />} />
            <Route path="*" element={<SessionRouteFallback />} />
          </Routes>
        </div>
      </div>
      <AgentDock />
    </div>
  )
}

function useQuitGuard(): () => void {
  const { message, modal } = AntApp.useApp()
  const closing = useRef(false)

  useEffect(() => {
    const offHidden = window.api.app.onWindowHidden(() => {
      void flushUiSession()
    })
    const onBeforeUnload = (): void => {
      void flushUiSession()
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => {
      offHidden()
      window.removeEventListener('beforeunload', onBeforeUnload)
    }
  }, [])

  const requestClose = useCallback(() => {
    if (closing.current) return
    closing.current = true
    void (async () => {
      try {
        const active = await window.api.flows.activeRuns()
        if (!active.ok) throw new Error(active.error)
        if (active.data.length) {
          const confirmed = await new Promise<boolean>((resolve) => modal.confirm({
            title: '退出将终止活动运行',
            content: `当前有 ${active.data.length} 个活动 Run。已完成结果会保留；在途请求的远端结果可能未知，重启后不会自动续跑。`,
            okText: '终止运行并退出', cancelText: '留在应用',
            onOk: () => resolve(true), onCancel: () => resolve(false)
          }))
          if (!confirmed) { closing.current = false; return }
        }
        await flushAgentDrafts()
        const activity = await window.api.agent.getActivity()
        if (!activity.ok) throw new Error(activity.error)
        if (activity.data.running) {
          const confirmed = await new Promise<boolean>(resolve => modal.confirm({ title: '退出将停止 Agent 任务', content: `当前有 ${activity.data.running} 个 Agent 任务。退出仅暂存 Agent 草稿，不保存定义；重启不会自动重放请求。`, okText: '停止并退出', cancelText: '继续工作', onOk: () => resolve(true), onCancel: () => resolve(false) }))
          if (!confirmed) { await window.api.app.cancelClose(); closing.current = false; return }
        }
        const prepared = await window.api.agent.prepareQuit()
        if (!prepared.ok) throw new Error(prepared.error)
        await flushAgentDrafts()
        const state = useApp.getState()
        for (const tab of state.tabs.filter(tab => tab.dirty)) {
          if (!state.project || !state.drafts[tab.id]) continue
          const saved = await window.api.agent.saveManualDraftOnQuit(state.project.project_id, state.drafts[tab.id], state.baselines[tab.id]?.revision ?? '')
          if (!saved.ok) throw new Error(saved.error)
        }
        await flushUiSession()
        await window.api.app.confirmClose()
      } catch (error) {
        // 保存失败时不退出，避免丢失未保存内容；用户可修正后再次关闭。
        await window.api.app.cancelClose()
        closing.current = false
        message.error(`自动保存失败，窗口保持打开：${(error as Error).message}`)
      }
    })()
  }, [message, modal])

  useEffect(() => window.api.app.onRequestClose(requestClose), [requestClose])
  return requestClose
}

function AppContent(): JSX.Element {
  const requestClose = useQuitGuard()
  const init = useApp((s) => s.init)
  const ready = useApp((s) => s.ready)
  const projects = useApp((s) => s.projects)
  const [failure, setFailure] = useState<{ message: string; projectId?: string }>()
  const start = useCallback((projectId?: string) => {
    setFailure(undefined)
    void init(projectId).catch((e: Error) => setFailure({ message: e.message, projectId }))
  }, [init])

  useEffect(() => {
    const off = connectTargetSync()
    const offData = connectDataSync()
    const offAgent = connectAgentDraftSync()
    const offSession = connectUiSessionRecorder()
    start()
    return () => { off(); offData(); offAgent(); offSession() }
  }, [start])

  if (failure) {
    return <div style={{ padding: 32 }}>
      <p role="alert" style={{ color: '#ff583e' }}>初始化失败：{failure.message}</p>
      <button onClick={() => start(failure.projectId)}>重试</button>
      {projects.length > 1 && (
        <select aria-label="打开其他项目" defaultValue="" onChange={e => start(e.target.value)}>
          <option disabled value="">打开其他项目…</option>
          {projects.map(item => <option key={item.project_id} value={item.project_id}>{item.name}</option>)}
        </select>
      )}
      <button onClick={requestClose}>退出</button>
    </div>
  }

  if (!ready) {
    return (
      <div style={{ height: '100%', display: 'grid', placeItems: 'center' }}>
        <div role="status"><Spin /> 正在加载项目…</div>
      </div>
    )
  }

  return (
    <>
      <Shell />
      <TargetSyncGuard />
    </>
  )
}

export default function App(): JSX.Element {
  return <AntApp><AppContent /></AntApp>
}
