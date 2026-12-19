import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Modal } from 'antd'
import { descriptionToHtml, sanitizeRichHtml } from '@shared/richText'
import RichTextEditor from './RichTextEditor'
import { useTargetEditLock } from './TargetEditScope'

interface Props {
  open: boolean
  value: string
  onClose: () => void
  onCommit: (html: string) => void | Promise<boolean>
  busy?: boolean
  notice?: string
  warning?: string
  retryLabel?: string
}

export default function ApiDescriptionDialog({
  open,
  value,
  onClose,
  onCommit,
  busy = false,
  notice,
  warning,
  retryLabel
}: Props): JSX.Element {
  const [html, setHtml] = useState('')
  const [fullscreen, setFullscreen] = useState(false)
  const htmlRef = useRef('')
  const initialRef = useRef('')
  useTargetEditLock(open)

  useEffect(() => {
    if (!open) return
    const initial = descriptionToHtml(value ?? '')
    initialRef.current = initial
    htmlRef.current = initial
    setHtml(initial)
    setFullscreen(false)
  }, [open, value])

  const handleClose = async (explicit = false): Promise<void> => {
    if (busy) return
    const next = sanitizeRichHtml(htmlRef.current)
    if (explicit || next !== sanitizeRichHtml(initialRef.current)) {
      if (await onCommit(next) === false) return
    }
    onClose()
  }

  return (
    <Modal
      open={open}
      onCancel={() => void handleClose()}
      closable={!busy && !warning}
      keyboard={!busy && !warning}
      maskClosable={!busy && !warning}
      footer={warning ? <>
        <Button disabled={busy} onClick={onClose}>放弃输入</Button>
        {retryLabel && <Button danger loading={busy} onClick={() => void handleClose(true)}>{retryLabel}</Button>}
      </> : null}
      width={fullscreen ? '96vw' : 920}
      style={fullscreen ? { top: 8, maxWidth: '96vw' } : undefined}
      title="接口说明"
      destroyOnClose
      className="api-desc-modal"
    >
      {notice && <Alert type="info" showIcon message={notice} />}
      {warning && <Alert type="warning" showIcon message={warning} />}
      <div ref={node => { if (node) node.inert = busy }}>
        <RichTextEditor
          value={html}
          onChange={(next) => {
            htmlRef.current = next
            setHtml(next)
          }}
          onFullscreen={() => setFullscreen((current) => !current)}
          fullscreen={fullscreen}
          lockWhileEditing={false}
          commitDelay={0}
          minHeight={430}
          maxHeight={fullscreen ? 720 : 430}
          className={fullscreen ? 'fullscreen' : ''}
        />
      </div>
    </Modal>
  )
}
