import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Alert,
  App as AntApp,
  Button,
  Checkbox,
  Collapse,
  Input,
  InputNumber,
  Select,
  Space,
  Switch,
  Tag,
  Tooltip
} from 'antd'
import {
  ApiOutlined,
  ApartmentOutlined,
  CopyOutlined,
  DeleteOutlined,
  GithubOutlined,
  InfoCircleOutlined,
  PlusOutlined,
  ReloadOutlined,
  SaveOutlined,
  SettingOutlined
} from '@ant-design/icons'
import type {
  AppSettings,
  DebugConfig,
  DebugState,
  Environment,
  GlobalVars,
  McpConfig
} from '@shared/types'
import { useLocation } from 'react-router-dom'
import { useApp } from '../store'
import CustomAttributesPanel from '../components/CustomAttributesPanel'
import ExternalUpdateAlert from '../components/ExternalUpdateAlert'
import {
  variableRowSnapshot,
  variableRowsSignature
} from '../components/variableSignatures'

interface VarRow {
  key: string
  value: string
  initial: string
  description: string
  checked: boolean
}

type SettingsSection = 'general' | 'env' | 'integration' | 'about'

const REPOSITORY_URL = 'https://github.com/NootGanYu/KindraAPI'

const SETTINGS_SECTIONS: Array<{
  key: SettingsSection
  label: string
  icon: JSX.Element
}> = [
  { key: 'general', label: '常规', icon: <SettingOutlined /> },
  { key: 'env', label: '环境与变量', icon: <ApartmentOutlined /> },
  { key: 'integration', label: '集成', icon: <ApiOutlined /> },
  { key: 'about', label: '关于', icon: <InfoCircleOutlined /> }
]

const HASH_SECTION: Record<string, SettingsSection> = {
  project: 'general',
  attributes: 'general',
  send: 'general',
  env: 'env',
  globals: 'env',
  mcp: 'integration',
  debug: 'integration',
  about: 'about'
}

function envToRows(env: Environment | null): VarRow[] {
  if (!env) return []
  return Object.entries(env.env_var_list).map(([key, value]) => ({
    key,
    value: value.current_value ?? '',
    initial: value.initial_value ?? '',
    description: value.description ?? '',
    checked: value.is_checked > 0
  }))
}

function envRowSignature(name: string, baseUrl: string, rows: VarRow[]): string {
  return JSON.stringify({
    name,
    baseUrl,
    rows: rows.map(variableRowSnapshot)
  })
}

function globalsToRows(globals: GlobalVars | null): VarRow[] {
  if (!globals) return []
  return Object.entries(globals.vars).map(([key, value]) => ({
    key,
    value: value.current_value ?? '',
    initial: value.initial_value ?? '',
    description: value.description ?? '',
    checked: true
  }))
}

function duplicateKeys(rows: Array<{ key: string }>): string[] {
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  for (const row of rows) {
    const key = row.key.trim()
    if (!key) continue
    if (seen.has(key)) duplicates.add(key)
    else seen.add(key)
  }
  return [...duplicates]
}

export default function SettingsPage(): JSX.Element {
  const { message, modal } = AntApp.useApp()
  const project = useApp((s) => s.project)
  const projects = useApp((s) => s.projects)
  const paths = useApp((s) => s.paths)
  const environments = useApp((s) => s.environments)
  const settings = useApp((s) => s.settings)
  const reloadEnvironments = useApp((s) => s.reloadEnvironments)
  const pendingData = useApp((s) => s.pendingData)
  const dataEpoch = useApp((s) => s.dataEpoch)
  const setDataEditing = useApp((s) => s.setDataEditing)
  const clearPendingData = useApp((s) => s.clearPendingData)
  const applyPendingData = useApp((s) => s.applyPendingData)
  const saveSettings = useApp((s) => s.saveSettings)
  const mcpConfig = useApp((s) => s.mcpConfig)
  const mcpStatus = useApp((s) => s.mcpStatus)
  const mcpTools = useApp((s) => s.mcpTools)
  const saveMcp = useApp((s) => s.saveMcp)
  const regenerateMcpToken = useApp((s) => s.regenerateMcpToken)
  const location = useLocation()

  const [section, setSection] = useState<SettingsSection>('general')
  const [version, setVersion] = useState('')

  useEffect(() => {
    const id = location.hash.replace(/^#/, '')
    if (!id) return
    const next = HASH_SECTION[id]
    if (next) setSection(next)
  }, [location.hash])

  useEffect(() => {
    void window.api.app.version().then((result) => {
      if (result.ok) setVersion(result.data)
    })
  }, [])

  const [envId, setEnvId] = useState(environments[0]?.env_id ?? '')
  const [envName, setEnvName] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [envRows, setEnvRows] = useState<VarRow[]>([])
  const [globalRows, setGlobalRows] = useState<VarRow[]>([])
  const [form, setForm] = useState<AppSettings | null>(settings)
  const [mcpForm, setMcpForm] = useState<McpConfig | null>(mcpConfig)
  const [mcpInfo, setMcpInfo] = useState('')
  const [mcpStdio, setMcpStdio] = useState('')
  const [mcpPathError, setMcpPathError] = useState('')
  const [debugForm, setDebugForm] = useState<DebugConfig>({ enabled: false, port: 9222 })
  const [debugActive, setDebugActive] = useState<DebugState | null>(null)

  const envBaseline = useRef('')
  const globalsBaseline = useRef('')

  const env = useMemo(
    () => environments.find((e) => e.env_id === envId) ?? environments[0] ?? null,
    [environments, envId]
  )

  useEffect(() => {
    if (!env) return
    const nextName = env.name
    const nextBaseUrl = env.server_list?.[0]?.uri ?? ''
    const nextRows = envToRows(env)
    setEnvName(nextName)
    setBaseUrl(nextBaseUrl)
    setEnvRows(nextRows)
    envBaseline.current = envRowSignature(nextName, nextBaseUrl, nextRows)
  }, [env])

  useEffect(() => {
    if (!project) return
    let cancelled = false
    void window.api.globals
      .get(project.project_id)
      .then((result) => {
        if (cancelled) return
        if (!result.ok) {
          message.error(result.error)
          return
        }
        const nextRows = globalsToRows(result.data)
        setGlobalRows(nextRows)
        globalsBaseline.current = variableRowsSignature(nextRows)
      })
      .catch((error: Error) => {
        if (!cancelled) message.error(error.message)
      })
    return () => {
      cancelled = true
    }
  }, [project, dataEpoch.globals, message])

  useEffect(() => {
    void reloadEnvironments().catch((error) => {
      message.error((error as Error).message)
    })
    clearPendingData('environment')
    clearPendingData('globals')
    return () => {
      setDataEditing('environment', false)
      setDataEditing('globals', false)
    }
  }, [reloadEnvironments, clearPendingData, setDataEditing, message])

  useEffect(() => {
    if (!envBaseline.current) { setDataEditing('environment', false); return }
    setDataEditing('environment', envRowSignature(envName, baseUrl, envRows) !== envBaseline.current)
  }, [envName, baseUrl, envRows, setDataEditing])

  useEffect(() => {
    if (!globalsBaseline.current) { setDataEditing('globals', false); return }
    setDataEditing('globals', variableRowsSignature(globalRows) !== globalsBaseline.current)
  }, [globalRows, setDataEditing])

  useEffect(() => {
    if (settings) setForm(settings)
  }, [settings])

  useEffect(() => {
    if (mcpConfig) setMcpForm(mcpConfig)
  }, [mcpConfig])

  useEffect(() => {
    void window.api.debug.get().then((result) => {
      if (!result.ok) return
      setDebugActive(result.data)
      setDebugForm({ enabled: result.data.enabled, port: result.data.port })
    })
  }, [])

  useEffect(() => {
    void window.api.mcp.infoPath().then((result) => {
      if (result.ok) setMcpInfo(result.data)
      else setMcpPathError(result.error)
    })
    void window.api.mcp.stdioPath().then((result) => {
      if (result.ok) setMcpStdio(result.data)
      else setMcpPathError(result.error)
    })
  }, [])

  const saveEnv = async (): Promise<void> => {
    if (!project || !env) return
    const duplicated = duplicateKeys(envRows)
    if (duplicated.length) {
      message.error(`变量名重复：${duplicated.join('、')}`)
      return
    }
    const envVarList: Environment['env_var_list'] = {}
    for (const row of envRows) {
      if (!row.key.trim()) continue
      envVarList[row.key.trim()] = {
        current_value: row.value,
        initial_value: row.initial,
        description: row.description,
        is_checked: row.checked ? 1 : -1
      }
    }
    const first = env.server_list?.[0]
    const serverList = first
      ? [{ ...first, uri: baseUrl.trim() }, ...(env.server_list ?? []).slice(1)]
      : [{ server_id: '1', name: 'default', uri: baseUrl.trim(), sort: 1000 }]
    const next: Environment = {
      ...env,
      name: envName.trim() || env.name,
      env_var_list: envVarList,
      server_list: serverList
    }
    const result = await window.api.envs.save(project.project_id, next)
    if (result.ok) {
      message.success('环境已保存')
      try {
        await reloadEnvironments()
      } catch (error) {
        message.error((error as Error).message)
      }
      clearPendingData('environment')
    } else message.error(result.error)
  }

  const saveGlobals = async (): Promise<void> => {
    if (!project) return
    const duplicated = duplicateKeys(globalRows)
    if (duplicated.length) {
      message.error(`变量名重复：${duplicated.join('、')}`)
      return
    }
    const vars: GlobalVars['vars'] = {}
    for (const row of globalRows) {
      if (!row.key.trim()) continue
      vars[row.key.trim()] = {
        current_value: row.value,
        initial_value: row.initial,
        description: row.description
      }
    }
    const result = await window.api.globals.save(project.project_id, {
      project_id: project.project_id,
      vars,
      updated_at: new Date().toISOString()
    })
    if (result.ok) {
      globalsBaseline.current = variableRowsSignature(globalRows)
      clearPendingData('globals')
      setDataEditing('globals', false)
      message.success('全局变量已保存')
    } else message.error(result.error)
  }

  const refreshPending = (domain: 'environment' | 'globals'): void => {
    void applyPendingData(domain).catch((error) => {
      message.error((error as Error).message)
    })
  }

  const saveForm = async (): Promise<void> => {
    if (!form) return
    try {
      await saveSettings(form)
      message.success('设置已保存')
    } catch (e) {
      message.error((e as Error).message)
    }
  }

  const saveMcpForm = async (): Promise<void> => {
    if (!mcpForm) return
    try {
      await saveMcp(mcpForm)
      message.success('MCP 配置已保存，服务已重启')
    } catch (e) {
      message.error((e as Error).message)
    }
  }

  const saveDebug = async (): Promise<void> => {
    const result = await window.api.debug.save(debugForm)
    if (!result.ok) {
      message.error(result.error)
      return
    }
    const state = await window.api.debug.get()
    const active = state.ok ? state.data : null
    setDebugActive(active)
    setDebugForm({ enabled: result.data.enabled, port: result.data.port })
    message.success('调试设置已保存')
    const needsRestart = result.data.enabled
      ? active?.active_port !== result.data.port
      : active?.active_port !== null
    if (needsRestart) {
      modal.confirm({
        title: '需要重启应用',
        content: 'CDP 调试开关在应用启动时生效，是否立即重启？',
        okText: '立即重启',
        cancelText: '稍后',
        onOk: () => {
          void window.api.app.relaunch()
        }
      })
    }
  }

  const requestSaveDebug = (): void => {
    const activePort = debugActive?.active_port ?? null
    if (debugForm.enabled && activePort === null) {
      modal.confirm({
        title: '启用远程调试？',
        content:
          'CDP 没有鉴权。启用后，本机任意程序都能通过 DevTools 协议控制本应用（读写项目、发送请求）。请在调试结束后关闭。',
        okText: '启用',
        okButtonProps: { danger: true },
        cancelText: '取消',
        onOk: () => void saveDebug()
      })
      return
    }
    void saveDebug()
  }

  const copyText = async (text: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text)
      message.success('已复制')
    } catch {
      message.error('复制失败，请手动选择文本')
    }
  }

  const openRepository = async (): Promise<void> => {
    const result = await window.api.app.openExternal(REPOSITORY_URL)
    if (!result.ok) message.error(result.error)
  }

  const useNodeStdio = mcpStdio.endsWith('.cjs')
  const mcpSnippet = mcpStdio && mcpInfo && JSON.stringify(
    {
      mcpServers: {
        KindraAPI: {
          command: useNodeStdio ? 'node' : mcpStdio,
          args: useNodeStdio ? [mcpStdio] : [],
          env: {
            KINDRAAPI_MCP_INFO: mcpInfo
          }
        }
      }
    },
    null,
    2
  )

  return (
    <div className="settings-page settings-page-split">
      <aside className="settings-nav" role="tablist" aria-label="设置分类">
        {SETTINGS_SECTIONS.map((item) => (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={section === item.key}
            className={`settings-nav-item${section === item.key ? ' active' : ''}`}
            onClick={() => setSection(item.key)}
          >
            <span className="settings-nav-icon">{item.icon}</span>
            <span>{item.label}</span>
          </button>
        ))}
      </aside>

      <div className="settings-content">
        <section className="settings-section" hidden={section !== 'general'}>
          <header className="settings-section-head">
            <h2>常规</h2>
            <p>项目信息、自定义属性与请求发送设置。</p>
          </header>

          <div className="settings-card" id="project">
            <div className="section-title">项目</div>
            <Space direction="vertical" size={4}>
              <div>
                名称：<b>{project?.name ?? '-'}</b>
              </div>
              <div className="muted">项目 ID：{project?.project_id ?? '-'}</div>
              <div className="muted">
                存储位置：<span className="mono">{paths?.projectRoot}</span>
              </div>
            </Space>
          </div>

          <div className="settings-card" id="attributes">
            <CustomAttributesPanel projectId={project?.project_id} />
          </div>

          <div className="settings-card" id="send">
            <div className="section-title">发送设置</div>
            {form ? (
              <Space direction="vertical" size={10} style={{ width: '100%' }}>
                <Space>
                  <span style={{ width: 120 }} className="muted">
                    请求超时
                  </span>
                  <InputNumber
                    min={0}
                    step={1000}
                    value={form.send_timeout}
                    onChange={(value) => setForm({ ...form, send_timeout: Number(value ?? 0) })}
                  />
                  <span className="muted">毫秒，0 表示不限制</span>
                </Space>
                <Space>
                  <span style={{ width: 120 }} className="muted">
                    最大重定向次数
                  </span>
                  <InputNumber
                    min={0}
                    value={form.max_redirect_time}
                    onChange={(value) => setForm({ ...form, max_redirect_time: Number(value ?? 0) })}
                  />
                </Space>
                <Checkbox
                  checked={form.auto_redirect > 0}
                  onChange={(e) => setForm({ ...form, auto_redirect: e.target.checked ? 1 : -1 })}
                >
                  自动跟随重定向
                </Checkbox>
                <Checkbox
                  checked={form.follow_original_method > 0}
                  onChange={(e) =>
                    setForm({ ...form, follow_original_method: e.target.checked ? 1 : -1 })
                  }
                >
                  重定向后保持原请求方法
                </Checkbox>
                <Tooltip title="开发调试常用；生产环境建议关闭">
                  <Checkbox
                    checked={form.ignore_tls > 0}
                    onChange={(e) => setForm({ ...form, ignore_tls: e.target.checked ? 1 : -1 })}
                  >
                    忽略 TLS 证书错误
                  </Checkbox>
                </Tooltip>
                <Button type="primary" icon={<SaveOutlined />} onClick={() => void saveForm()}>
                  保存发送设置
                </Button>
              </Space>
            ) : null}
          </div>
        </section>

        <section className="settings-section" hidden={section !== 'env'}>
          <header className="settings-section-head">
            <h2>环境与变量</h2>
            <p>管理环境前缀、环境变量与项目级全局变量。</p>
          </header>

          <div className="settings-card" id="env">
            <div className="section-title">环境与请求前缀</div>
            {pendingData.environment ? (
              <ExternalUpdateAlert
                style={{ marginBottom: 12 }}
                onRefresh={() => refreshPending('environment')}
              />
            ) : null}
            <Space style={{ marginBottom: 12 }}>
              <Select
                value={envId || undefined}
                style={{ width: 180 }}
                onChange={(next) => {
                  setEnvId(next)
                  clearPendingData('environment')
                  void reloadEnvironments().catch((error) => {
                    message.error((error as Error).message)
                  })
                }}
                options={environments.map((item) => ({ value: item.env_id, label: item.name }))}
                placeholder="选择环境"
              />
              <Input
                value={envName}
                onChange={(e) => setEnvName(e.target.value)}
                style={{ width: 180 }}
                placeholder="环境名称"
              />
              <Input
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                style={{ width: 320 }}
                placeholder="服务前缀，例如 https://api.example.com"
              />
              <Button type="primary" icon={<SaveOutlined />} onClick={() => void saveEnv()}>
                保存环境
              </Button>
            </Space>
            <VarEditor rows={envRows} onChange={setEnvRows} nameLabel="变量名" />
            <div className="muted" style={{ marginTop: 6 }}>
              请求 URL 不以 http(s) 开头时，会拼接到该前缀；变量用 {'{{name}}'} 引用。
            </div>
          </div>

          <div className="settings-card" id="globals">
            <div className="section-title">全局变量</div>
            {pendingData.globals ? (
              <ExternalUpdateAlert
                style={{ marginBottom: 12 }}
                onRefresh={() => refreshPending('globals')}
              />
            ) : null}
            <VarEditor rows={globalRows} onChange={setGlobalRows} nameLabel="变量名" />
            <Button
              type="primary"
              icon={<SaveOutlined />}
              onClick={() => void saveGlobals()}
              style={{ marginTop: 10 }}
            >
              保存全局变量
            </Button>
          </div>
        </section>

        <section className="settings-section" hidden={section !== 'integration'}>
          <header className="settings-section-head">
            <h2>集成</h2>
            <p>连接外部 AI Agent 与开发调试通道。</p>
          </header>

          <div className="settings-card" id="mcp">
            <div className="section-title">MCP 服务</div>
            {mcpForm ? (
              <Space direction="vertical" size={10} style={{ width: '100%' }}>
                <Space wrap>
                  <span className="muted" style={{ width: 120 }}>
                    服务状态
                  </span>
                  <Switch
                    checked={mcpForm.enabled}
                    onChange={(enabled) => setMcpForm({ ...mcpForm, enabled })}
                  />
                  {mcpStatus?.running ? (
                    <Tag color="success">
                      运行中 · {mcpStatus.host}:{mcpStatus.port}
                    </Tag>
                  ) : mcpStatus?.error ? (
                    <Tag color="error">{mcpStatus.error}</Tag>
                  ) : (
                    <Tag>未启动</Tag>
                  )}
                </Space>

                <Space wrap>
                  <span className="muted" style={{ width: 120 }}>
                    监听地址
                  </span>
                  <Input value={mcpForm.host} disabled style={{ width: 150 }} />
                  <InputNumber
                    min={1024}
                    max={65535}
                    value={mcpForm.port}
                    onChange={(value) => setMcpForm({ ...mcpForm, port: Number(value ?? 39121) })}
                    style={{ width: 130 }}
                  />
                  <span className="muted">仅监听本机回环地址</span>
                </Space>

                <Space wrap>
                  <span className="muted" style={{ width: 120 }}>
                    访问 token
                  </span>
                  <Input.Password
                    value={mcpForm.token}
                    onChange={(event) => setMcpForm({ ...mcpForm, token: event.target.value })}
                    style={{ width: 360 }}
                  />
                  <Tooltip title="复制 token">
                    <Button icon={<CopyOutlined />} onClick={() => void copyText(mcpForm.token)} />
                  </Tooltip>
                  <Button
                    icon={<ReloadOutlined />}
                    onClick={() => {
                      void regenerateMcpToken()
                        .then(() => message.success('token 已重新生成，服务已重启'))
                        .catch((error: Error) => message.error(error.message))
                    }}
                  >
                    重新生成
                  </Button>
                </Space>

                <Space wrap>
                  <span className="muted" style={{ width: 120 }}>
                    写入权限
                  </span>
                  <Switch
                    checked={mcpForm.allow_write}
                    onChange={(allow_write) => setMcpForm({ ...mcpForm, allow_write })}
                  />
                  <span className="muted">允许创建 / 更新 / 删除接口、环境、变量与流程</span>
                </Space>

                <Space wrap>
                  <span className="muted" style={{ width: 120 }}>
                    执行权限
                  </span>
                  <Switch
                    checked={mcpForm.allow_execute}
                    onChange={(allow_execute) => setMcpForm({ ...mcpForm, allow_execute })}
                  />
                  <span className="muted">允许执行接口与流程</span>
                </Space>

                <div>
                  <div className="muted" style={{ marginBottom: 4 }}>
                    授权项目
                  </div>
                  <Checkbox.Group
                    options={projects.map((item) => ({
                      label: item.name,
                      value: item.project_id
                    }))}
                    value={mcpForm.allowed_project_ids}
                    onChange={(values) =>
                      setMcpForm({
                        ...mcpForm,
                        allowed_project_ids: values.map((value) => String(value))
                      })
                    }
                  />
                </div>

                <Space>
                  <Button type="primary" icon={<SaveOutlined />} onClick={() => void saveMcpForm()}>
                    保存 MCP 配置
                  </Button>
                  <Button disabled={!mcpSnippet} icon={<CopyOutlined />} onClick={() => void copyText(mcpSnippet)}>
                    复制 Claude Desktop 配置
                  </Button>
                </Space>

                <div className="muted" style={{ fontSize: 11, lineHeight: 1.7 }}>
                  描述文件：<span className="mono">{mcpInfo || '—'}</span>
                  <br />
                  stdio 入口：<span className="mono">{mcpStdio || '—'}</span>
                  {mcpStdio && <div>{useNodeStdio ? '使用兼容脚本，客户端需要 Node.js。' : '使用内置程序，无需安装 Node.js。'}连接期间请保持 KindraAPI 运行。</div>}
                </div>

                <pre
                  style={{
                    margin: 0,
                    background: 'var(--color-bg-page)',
                    border: '1px solid var(--color-border)',
                    padding: 8,
                    borderRadius: 4,
                    maxHeight: 180,
                    overflow: 'auto',
                    fontFamily:
                      'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace',
                    fontSize: 11.5,
                    lineHeight: 1.55,
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-all'
                  }}
                >
                  {mcpSnippet || mcpPathError || '正在读取 MCP 配置…'}
                </pre>

                <Collapse
                  size="small"
                  items={[
                    {
                      key: 'mcp-tools',
                      label: `已注册工具（${mcpTools.length}）`,
                      children: (
                        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11 }}>
                          <thead>
                            <tr>
                              <th align="left" style={{ padding: '4px 6px', borderBottom: '1px solid var(--color-border)' }}>
                                工具
                              </th>
                              <th align="left" style={{ padding: '4px 6px', borderBottom: '1px solid var(--color-border)' }}>
                                权限
                              </th>
                              <th align="left" style={{ padding: '4px 6px', borderBottom: '1px solid var(--color-border)' }}>
                                说明
                              </th>
                            </tr>
                          </thead>
                          <tbody>
                            {mcpTools.map((tool) => (
                              <tr key={tool.name}>
                                <td className="mono" style={{ padding: '4px 6px', borderBottom: '1px solid var(--color-border)' }}>
                                  {tool.name}
                                </td>
                                <td style={{ padding: '4px 6px', borderBottom: '1px solid var(--color-border)' }}>
                                  {tool.requires_write ? <Tag color="warning">write</Tag> : null}
                                  {tool.requires_execute ? <Tag color="processing">execute</Tag> : null}
                                  {!tool.requires_write && !tool.requires_execute ? (
                                    <Tag>read</Tag>
                                  ) : null}
                                </td>
                                <td style={{ padding: '4px 6px', borderBottom: '1px solid var(--color-border)' }}>
                                  {tool.description}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )
                    }
                  ]}
                />
              </Space>
            ) : (
              <div className="muted">MCP 配置未加载</div>
            )}
          </div>

          <div className="settings-card" id="debug">
            <div className="section-title">开发者调试（CDP）</div>
            <Space direction="vertical" size={10} style={{ width: '100%' }}>
              <Space wrap>
                <span className="muted" style={{ width: 120 }}>
                  远程调试
                </span>
                <Switch
                  checked={debugForm.enabled}
                  onChange={(enabled) => setDebugForm({ ...debugForm, enabled })}
                />
                {debugActive?.active_port ? (
                  debugForm.enabled ? (
                    <Tag color="warning">
                      已生效 · 127.0.0.1:{debugActive.active_port}
                    </Tag>
                  ) : (
                    <Tag color="warning">已保存关闭，重启后停止监听</Tag>
                  )
                ) : debugForm.enabled ? (
                  <Tag color="processing">已保存，重启后生效</Tag>
                ) : (
                  <Tag>未启用</Tag>
                )}
              </Space>

              <Space wrap>
                <span className="muted" style={{ width: 120 }}>
                  调试端口
                </span>
                <InputNumber
                  min={1024}
                  max={65535}
                  value={debugForm.port}
                  disabled={!debugForm.enabled}
                  onChange={(value) => setDebugForm({ ...debugForm, port: Number(value ?? 9222) })}
                  style={{ width: 130 }}
                />
                <span className="muted">仅监听本机回环地址</span>
              </Space>

              <Alert
                type="warning"
                showIcon
                message="CDP 没有鉴权"
                description="启用后，本机任意程序都能通过 DevTools 协议控制本应用（读写项目、发送请求、修改设置）。仅在需要调试时开启，用完请关闭；正式分发时保持关闭。"
              />

              {debugActive?.active_port ? (
                <div className="muted" style={{ fontSize: 11 }}>
                  调试地址：
                  <span className="mono">http://127.0.0.1:{debugActive.active_port}/json</span>
                  <Button
                    size="small"
                    type="link"
                    icon={<CopyOutlined />}
                    onClick={() =>
                      void copyText(`http://127.0.0.1:${debugActive.active_port}/json`)
                    }
                  >
                    复制
                  </Button>
                </div>
              ) : null}

              <Button type="primary" icon={<SaveOutlined />} onClick={requestSaveDebug}>
                保存调试设置
              </Button>
            </Space>
          </div>
        </section>

        <section className="settings-section" hidden={section !== 'about'}>
          <header className="settings-section-head">
            <h2>关于</h2>
            <p>当前版本与项目仓库。</p>
          </header>

          <div className="settings-card">
            <div className="section-title">版本</div>
            <Space direction="vertical" size={4}>
              <div>
                KindraAPI <b>{version || '—'}</b>
              </div>
              <div className="muted">当前运行版本</div>
            </Space>
          </div>

          <div className="settings-card">
            <div className="section-title">项目仓库</div>
            <Space direction="vertical" size={10}>
              <span className="mono muted">{REPOSITORY_URL}</span>
              <Button icon={<GithubOutlined />} onClick={() => void openRepository()}>
                打开 GitHub 仓库
              </Button>
            </Space>
          </div>
        </section>
      </div>
    </div>
  )
}

function VarEditor({
  rows,
  onChange,
  nameLabel
}: {
  rows: VarRow[]
  onChange: (rows: VarRow[]) => void
  nameLabel: string
}): JSX.Element {
  const update = (index: number, patch: Partial<VarRow>): void => {
    onChange(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)))
  }
  return (
    <div>
      <div className="kv-row muted" style={{ fontSize: 11 }}>
        <span>{nameLabel}</span>
        <span>当前值</span>
        <span>初始值</span>
        <span>说明</span>
        <span>启用</span>
        <span />
      </div>
      {rows.map((row, index) => (
        <div className="kv-row" key={index}>
          <Input
            size="small"
            value={row.key}
            onChange={(e) => update(index, { key: e.target.value })}
            placeholder="变量名"
          />
          <Input
            size="small"
            value={row.value}
            onChange={(e) => update(index, { value: e.target.value })}
            placeholder="当前值"
          />
          <Input
            size="small"
            value={row.initial}
            onChange={(e) => update(index, { initial: e.target.value })}
            placeholder="初始值"
          />
          <Input
            size="small"
            value={row.description}
            onChange={(e) => update(index, { description: e.target.value })}
            placeholder="说明"
          />
          <Checkbox
            checked={row.checked}
            onChange={(e) => update(index, { checked: e.target.checked })}
          />
          <Button
            size="small"
            type="text"
            icon={<DeleteOutlined />}
            onClick={() => onChange(rows.filter((_, i) => i !== index))}
          />
        </div>
      ))}
      <Button
        size="small"
        type="dashed"
        icon={<PlusOutlined />}
        onClick={() => onChange([...rows, { key: '', value: '', initial: '', description: '', checked: true }])}
      >
        添加变量
      </Button>
    </div>
  )
}
