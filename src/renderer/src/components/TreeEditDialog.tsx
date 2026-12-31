import { useLayoutEffect, useRef, useState } from 'react'
import { Alert, App, Input, Modal, type InputRef } from 'antd'
import { htmlToText } from '@shared/richText'
import type { TargetSnapshot } from '@shared/targetSync'
import { onTreeEditChange, saveTreeEdit, type TreeEdit } from '../store'
import ApiDescriptionDialog from './ApiDescriptionDialog'
import { useTargetEditLock } from './TargetEditScope'

interface Props {
  edit: TreeEdit & { field: 'name' | 'description' }
  onClose: () => void
}

function preview(value: string, rich: boolean): string {
  if (!value.trim()) return '空'
  const text = rich ? htmlToText(value) : value
  const excerpt = text.length > 120 ? text.slice(0, 120) + '…' : text
  if (rich && /<img\b/i.test(value)) return excerpt ? excerpt + '（含图片）' : '含图片'
  return excerpt || '含富文本'
}

export default function TreeEditDialog({ edit, onClose }: Props): JSX.Element {
  const { message } = App.useApp()
  const rename = edit.field === 'name'
  useTargetEditLock(rename)
  const input = useRef<InputRef>(null)
  const [name, setName] = useState(edit.target.name)
  const [busy, setBusy] = useState(false)
  const [conflict, setConflict] = useState<TargetSnapshot>()
  const [notice, setNotice] = useState('')
  useLayoutEffect(() => onTreeEditChange(edit, removed => {
    setNotice(removed ? '接口或目录已被删除，请保留当前输入。' : '编辑期间内容已更新，保存时会再次核对。')
  }), [edit])
  const [error, setError] = useState('')
  const deleted = conflict?.target === null
  const field = rename ? '名称' : '说明'
  const latest = conflict?.target
  const current = latest && preview(latest[edit.field] ?? '', !rename)
  const warning = error || (deleted ? '接口或目录已被删除。当前输入已保留，请复制后再关闭。'
    : latest ? `内容已更新，上次读取的${field}为「${current}」。确认后仅覆盖${field}。` : '')
  const confirmText = latest ? `确认覆盖${field}` : '重试'

  const submit = async (value: string): Promise<boolean> => {
    if (busy || deleted) return false
    if (rename && !value.trim()) {
      message.warning('名称不能为空')
      return false
    }
    setBusy(true)
    setNotice('')
    try {
      const next = await saveTreeEdit(edit, rename ? { name: value.trim() } : { description: value }, conflict)
      if (next && conflict && next.target) message.warning('确认期间内容再次更新，请重新确认')
      setConflict(next ?? undefined)
      setError('')
      return !next
    } catch (cause) {
      setError((cause as Error).message)
      return false
    } finally {
      setBusy(false)
    }
  }

  if (!rename) return (
    <ApiDescriptionDialog open value={edit.target.description ?? ''} onCommit={submit} onClose={onClose}
      busy={busy} notice={notice} warning={warning} retryLabel={deleted ? undefined : confirmText} />
  )

  const saveName = async (): Promise<void> => { if (await submit(name)) onClose() }
  return (
    <Modal open title="编辑" okText={warning ? confirmText : '确定'} cancelText={warning ? '放弃输入' : '取消'}
      confirmLoading={busy} okButtonProps={{ disabled: deleted, danger: !!latest }}
      cancelButtonProps={{ disabled: busy }} onOk={() => void saveName()} onCancel={onClose}
      maskClosable={!busy && !warning} keyboard={!busy && !warning} closable={!busy}
      afterOpenChange={open => { if (open) input.current?.focus({ cursor: 'all' }) }}>
      {notice && <Alert type="info" showIcon message={notice} />}
      {warning && <Alert type="warning" showIcon message={warning} />}
      <Input ref={input} value={name} placeholder="名称" readOnly={busy}
        onChange={event => setName(event.target.value)}
        onPressEnter={() => { if (!warning) void saveName() }} />
    </Modal>
  )
}
