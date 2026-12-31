import AgentCandidates from './AgentCandidates'
import { useCallback, useEffect, useRef, useState } from 'react'
import { methodColor } from '@shared/httpMethods'
import { App as AntApp, Button, Drawer, Empty, Input, Spin, Tag } from 'antd'
import { HistoryOutlined, TagOutlined } from '@ant-design/icons'
import type { Target, TargetVersionSummary } from '@shared/types'
import { useApp } from '../store'

interface Props {
  open: boolean
  projectId: string
  targetId: string
  targetName: string
  onClose: () => void
  onRestored: (target: Target) => void
}

function formatTime(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString('zh-CN', { hour12: false })
}

export default function TargetVersionDrawer({
  open,
  projectId,
  targetId,
  targetName,
  onClose,
  onRestored
}: Props): JSX.Element {
  const { message, modal } = AntApp.useApp()
  const [tab, setTab] = useState<'history' | 'tags'>('history')
  const [versions, setVersions] = useState<TargetVersionSummary[]>([])
  const [loading, setLoading] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [tagDraft, setTagDraft] = useState('')
  const cancelEdit = useRef(false)
  const session = useRef(0)
  const listRequest = useRef(0)

  const load = useCallback(async (): Promise<void> => {
    if (!projectId || !targetId) return
    const request = ++listRequest.current
    setLoading(true)
    try {
      const result = await window.api.targets.versions.list(projectId, targetId)
      if (request !== listRequest.current) return
      if (result.ok) setVersions(result.data)
      else message.error(result.error)
    } catch (error) {
      if (request === listRequest.current) message.error((error as Error).message)
    } finally {
      if (request === listRequest.current) setLoading(false)
    }
  }, [message, projectId, targetId])

  useEffect(() => {
    if (!open) return
    setTab('history')
    setVersions([])
    setEditingId(null)
    setTagDraft('')
    void load()
    return () => {
      session.current++
      listRequest.current++
    }
  }, [open, load])

  const restore = (version: TargetVersionSummary): void => {
    const opened = session.current
    const { pendingUpdates, baselines } = useApp.getState()
    const pending = pendingUpdates[targetId]
    const revision = (pending ?? baselines[targetId])?.revision
    if (!revision) {
      message.error('无法确认接口当前版本，请刷新后重试')
      return
    }
    modal.confirm({
      title: `恢复到 v${version.version}？`,
      content: (pending ? '该接口已有外部更新，恢复将覆盖这次更新。' : '') +
        '将恢复该版本的全部可编辑定义，包括接口用例、参数覆盖、断言和自定义属性。当前未保存内容会被覆盖，实体身份及当前运行记录保留，并正式保存恢复结果。',
      okText: '恢复',
      cancelText: '取消',
      onOk: async () => {
        if (opened !== session.current) return
        const result = await window.api.targets.versions.restore(
          projectId,
          targetId,
          version.version_id,
          revision
        )
        if (opened !== session.current) return
        if (!result.ok) {
          message.error(result.error)
          await useApp.getState().syncTargets()
          return
        }
        onRestored(result.data)
        message.success(`已恢复到 v${version.version}`)
        await load()
      }
    })
  }

  const beginTag = (version: TargetVersionSummary): void => {
    cancelEdit.current = false
    setEditingId(version.version_id)
    setTagDraft(version.label ?? '')
  }

  const closeTag = (): void => {
    setEditingId(null)
    setTagDraft('')
  }

  const saveTag = async (version: TargetVersionSummary): Promise<void> => {
    if (cancelEdit.current) {
      cancelEdit.current = false
      return
    }
    if (editingId !== version.version_id) return
    const label = tagDraft.trim()
    if (label === (version.label ?? '')) {
      closeTag()
      return
    }
    const opened = session.current
    const result = await window.api.targets.versions.tag(
      projectId,
      targetId,
      version.version_id,
      label
    )
    if (opened !== session.current) return
    if (!result.ok) {
      message.error(result.error)
      return
    }
    closeTag()
    message.success(label ? 'Tag 已保存' : 'Tag 已移除')
    await load()
  }

  const shown = tab === 'tags' ? versions.filter((item) => item.label) : versions

  return (
    <Drawer
      open={open}
      onClose={onClose}
      width={960}
      title={`版本管理${targetName ? ` · ${targetName}` : ''}`}
      destroyOnClose
      className="version-drawer"
    >
      <AgentCandidates projectId={projectId} targetId={targetId} />
      <div className="version-tabs">
        <button
          type="button"
          className={tab === 'history' ? 'active' : ''}
          onClick={() => setTab('history')}
        >
          <HistoryOutlined /> 历史记录
          <span className="git-count">{versions.length}</span>
        </button>
        <button
          type="button"
          className={tab === 'tags' ? 'active' : ''}
          onClick={() => setTab('tags')}
        >
          <TagOutlined /> Tag版本
          <span className="git-count">{versions.filter((item) => item.label).length}</span>
        </button>
      </div>

      <div className="version-list">
        {loading ? (
          <div className="version-loading">
            <Spin />
          </div>
        ) : shown.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              tab === 'tags'
                ? '暂无 Tag 版本，可在历史记录中为版本打 Tag'
                : '暂无版本记录，保存接口后会自动生成'
            }
          />
        ) : (
          shown.map((item) => (
            <div className="version-row" key={item.version_id}>
              <div className="version-main">
                <div className="version-head">
                  <span className="version-no">v{item.version}</span>
                  {editingId === item.version_id ? (
                    <Input
                      size="small"
                      autoFocus
                      className="version-tag-input"
                      value={tagDraft}
                      maxLength={60}
                      placeholder="输入 Tag，留空移除"
                      onChange={(event) => setTagDraft(event.target.value)}
                      onPressEnter={() => void saveTag(item)}
                      onBlur={() => void saveTag(item)}
                      onKeyDown={(event) => {
                        if (event.key === 'Escape') {
                          event.preventDefault()
                          cancelEdit.current = true
                          closeTag()
                        }
                      }}
                    />
                  ) : item.label ? (
                    <Tag
                      color="gold"
                      className="version-tag-editable"
                      title="点击修改 Tag"
                      onClick={() => beginTag(item)}
                    >
                      {item.label}
                    </Tag>
                  ) : null}
                  <span className="version-time">{formatTime(item.created_at)}</span>
                </div>
                <div className="version-sub">
                  <span className="method-text" style={{ color: methodColor(item.method) }}>{item.method || 'GET'}</span>
                  <span className="version-name">{item.name || '未命名接口'}</span>
                  <span className="version-url">{item.url || '（未设置 URL）'}</span>
                </div>
              </div>
              <div className="version-actions">
                {!item.label && editingId !== item.version_id ? (
                  <Button size="small" onClick={() => beginTag(item)}>
                    标记 Tag
                  </Button>
                ) : null}
                <Button size="small" type="primary" ghost onClick={() => restore(item)}>
                  恢复
                </Button>
              </div>
            </div>
          ))
        )}
      </div>

    </Drawer>
  )
}
