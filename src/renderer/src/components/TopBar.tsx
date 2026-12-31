import { useState } from 'react'
import { App as AntApp, Dropdown, Input, Modal, Tooltip } from 'antd'
import type { MenuProps } from 'antd'
import {
  ApiOutlined,
  DeleteOutlined,
  DownOutlined,
  EditOutlined,
  FolderAddOutlined,
  FolderOutlined,
  PlusOutlined,
  ReloadOutlined,
  ThunderboltOutlined
} from '@ant-design/icons'
import type { Project } from '@shared/types'
import { useNavigate } from 'react-router-dom'
import { sameProjectSession, useApp } from '../store'
import { useRefreshFeedback } from '../useRefreshFeedback'
import ProjectImportModal from './ProjectImportModal'

export default function TopBar(): JSX.Element {
  const { message, modal } = AntApp.useApp()
  const navigate = useNavigate()
  const project = useApp((s) => s.project)
  const projects = useApp((s) => s.projects)
  const paths = useApp((s) => s.paths)
  const selectProject = useApp((s) => s.selectProject)
  const createProject = useApp((s) => s.createProject)
  const renameProject = useApp((s) => s.renameProject)
  const deleteProject = useApp((s) => s.deleteProject)
  const refreshProject = useApp((s) => s.refreshProject)
  const mcpConfig = useApp((s) => s.mcpConfig)
  const mcpStatus = useApp((s) => s.mcpStatus)
  const saveMcp = useApp((s) => s.saveMcp)

  const [projectModal, setProjectModal] = useState(false)
  const [importModal, setImportModal] = useState(false)
  const [newName, setNewName] = useState('')
  const [projectMenuOpen, setProjectMenuOpen] = useState(false)
  const [renamingProject, setRenamingProject] = useState<Project | null>(null)
  const [renameName, setRenameName] = useState('')
  const { refreshing, run: runRefreshFeedback } = useRefreshFeedback()

  const openLocation = (): void => {
    if (paths) void window.api.app.openPath(paths.projectRoot)
  }

  const refresh = (): void => {
    void runRefreshFeedback(async () => {
      const before = useApp.getState()
      try {
        const result = await refreshProject()
        if (result === 'updated') message.success('项目已更新')
        if (result === 'current') message.success('项目已是最新')
        if (result === 'pending') message.warning('刷新完成，有外部更新待处理，未保存的草稿已保留')
      } catch (error) {
        if (sameProjectSession(before, useApp.getState())) {
          message.error(`项目刷新失败：${(error as Error).message}`)
        }
      }
    })
  }

  const toggleMcp = async (): Promise<void> => {
    if (!mcpConfig) return
    try {
      await saveMcp({ ...mcpConfig, enabled: !mcpConfig.enabled })
    } catch (error) {
      message.error((error as Error).message)
    }
  }

  const submitProject = async (): Promise<void> => {
    const name = newName.trim()
    if (!name) {
      message.warning('请输入项目名称')
      return
    }
    try {
      await createProject(name)
      setProjectModal(false)
      setNewName('')
      message.success('项目已创建')
    } catch (error) {
      message.error((error as Error).message)
    }
  }

  const openRename = (item: Project): void => {
    setProjectMenuOpen(false)
    setRenamingProject(item)
    setRenameName(item.name)
  }

  const submitRename = async (): Promise<void> => {
    if (!renamingProject) return
    const name = renameName.trim()
    if (!name) {
      message.warning('请输入项目名称')
      return
    }
    try {
      await renameProject(renamingProject.project_id, name)
      setRenamingProject(null)
      setRenameName('')
      message.success('项目已重命名')
    } catch (error) {
      message.error((error as Error).message)
    }
  }

  const confirmDelete = (item: Project): void => {
    setProjectMenuOpen(false)
    if (item.project_id === project?.project_id) {
      message.warning('请先切换到其他项目再删除')
      return
    }
    modal.confirm({
      title: `删除项目「${item.name}」？`,
      content: '将删除该项目的全部接口、文档、环境等数据，且无法恢复。',
      okText: '删除',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: async () => {
        try {
          await deleteProject(item.project_id)
          message.success('项目已删除')
        } catch (error) {
          message.error((error as Error).message)
          throw error
        }
      }
    })
  }

  const projectItems: MenuProps['items'] = [
    ...projects.map((item) => {
      const isCurrent = item.project_id === project?.project_id
      return {
        key: item.project_id,
        label: (
          <div className="project-menu-item">
            <span className="project-menu-name" title={item.name}>
              {item.name}
            </span>
            {isCurrent ? <span className="project-menu-current">当前</span> : null}
            <span className="project-menu-actions">
              <button
                type="button"
                className="project-menu-action"
                title="重命名"
                aria-label={`重命名项目 ${item.name}`}
                onClick={(event) => {
                  event.stopPropagation()
                  openRename(item)
                }}
              >
                <EditOutlined />
              </button>
              <button
                type="button"
                className="project-menu-action danger"
                title={isCurrent ? '当前项目不可删除，请先切换' : '删除项目'}
                aria-label={`删除项目 ${item.name}`}
                disabled={isCurrent}
                onClick={(event) => {
                  event.stopPropagation()
                  confirmDelete(item)
                }}
              >
                <DeleteOutlined />
              </button>
            </span>
          </div>
        )
      }
    }),
    { type: 'divider' as const },
    { key: '__new', label: '新建项目' },
    { key: '__import', label: '导入项目', icon: <FolderAddOutlined /> }
  ]

  return (
    <header className="topbar">
      <div className="top-left">
        <div className="brand">
          <span className="logo">
            <ApiOutlined style={{ fontSize: 11 }} />
          </span>
          <span>KindraAPI</span>
        </div>
        <Dropdown
          trigger={['click']}
          menu={{
            items: [
              { key: 'new', label: '新建项目', icon: <PlusOutlined /> },
              { key: 'import', label: '导入项目', icon: <FolderAddOutlined /> }
            ],
            onClick: ({ key }) => {
              if (key === 'new') setProjectModal(true)
              if (key === 'import') setImportModal(true)
            }
          }}
        >
          <button className="new-project">
            <PlusOutlined style={{ fontSize: 11 }} /> 新建/导入项目
          </button>
        </Dropdown>
      </div>

      <div className="top-center">
        <Dropdown
          trigger={['click']}
          open={projectMenuOpen}
          onOpenChange={setProjectMenuOpen}
          menu={{
            items: projectItems,
            onClick: ({ key }) => {
              if (key === '__new') setProjectModal(true)
              else if (key === '__import') setImportModal(true)
              else void selectProject(key).catch((error: Error) => message.error(error.message))
            }
          }}
        >
          <button className="project-switch">
            <FolderOutlined style={{ fontSize: 14 }} /> {project?.name ?? '默认项目'}
            <DownOutlined style={{ fontSize: 9 }} />
          </button>
        </Dropdown>
        <button className="text-btn" onClick={openLocation}>
          打开位置
        </button>
        <Tooltip title="刷新项目">
          <button
            className={`icon-btn${refreshing ? ' is-refreshing' : ''}`}
            aria-label="刷新项目"
            aria-busy={refreshing}
            disabled={refreshing}
            onClick={refresh}
          >
            <ReloadOutlined style={{ fontSize: 14 }} />
          </button>
        </Tooltip>
      </div>

      <div className="top-right">
        <button className="ai" onClick={() => navigate('/automation')}>
          <ThunderboltOutlined style={{ fontSize: 11 }} /> AI 执行计划
        </button>
        <Tooltip
          title={
            mcpStatus?.error
              ? `MCP：${mcpStatus.error}`
              : mcpStatus?.running
                ? `MCP 运行中 · ${mcpStatus.host}:${mcpStatus.port}`
                : 'MCP 未启动'
          }
        >
          <button className="mcp" onClick={() => void toggleMcp()}>
            <span
              className="green-dot"
              style={{ background: mcpStatus?.running ? 'var(--green-2)' : '#c9bfa9' }}
            />
            MCP连接 {mcpStatus?.running ? '运行中' : '未启动'}
            <span className={`toggle${mcpConfig?.enabled ? ' on' : ''}`}>
              <i />
            </span>
          </button>
        </Tooltip>
      </div>

      <Modal
        title="新建项目"
        open={projectModal}
        okText="创建"
        cancelText="取消"
        onOk={() => void submitProject()}
        onCancel={() => setProjectModal(false)}
        destroyOnClose
      >
        <Input
          autoFocus
          placeholder="项目名称"
          maxLength={64}
          value={newName}
          onChange={(event) => setNewName(event.target.value)}
          onPressEnter={() => void submitProject()}
        />
        <div className="muted" style={{ marginTop: 8, fontSize: 12 }}>
          创建空白项目；如需导入 Postman / OpenAPI 数据，请使用“导入项目”。
        </div>
      </Modal>

      <Modal
        title="重命名项目"
        open={Boolean(renamingProject)}
        okText="保存"
        cancelText="取消"
        onOk={() => void submitRename()}
        onCancel={() => setRenamingProject(null)}
        destroyOnClose
      >
        <Input
          autoFocus
          placeholder="项目名称"
          maxLength={64}
          value={renameName}
          onChange={(event) => setRenameName(event.target.value)}
          onPressEnter={() => void submitRename()}
        />
      </Modal>

      <ProjectImportModal open={importModal} onClose={() => setImportModal(false)} />
    </header>
  )
}
