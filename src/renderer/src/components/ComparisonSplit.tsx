import { useCallback, useEffect, useRef, type ReactNode } from 'react'
import { App, Tooltip } from 'antd'
import { CopyOutlined } from '@ant-design/icons'
import { ANNOTATION_SPLIT_CSS, bindAnnotationSplit } from '@shared/annotationSplit'

interface Column {
  title: string
  text: string
}

interface Props {
  label?: string
  className?: string
  /** 不传时使用逐行对齐的 JSON 和说明表，复制时保留展示内容。 */
  columns?: [Column, Column]
  children: ReactNode
}

export default function ComparisonSplit({ label, className = '', columns, children }: Props): JSX.Element {
  const root = useRef<HTMLDivElement>(null)
  const { message } = App.useApp()
  const annotated = !columns
  const copy = useCallback(async (value: string, title?: string): Promise<boolean> => {
    try {
      const result = await window.api.app.copyText(value)
      if (!result.ok) message.error(result.error)
      else if (title) message.success(title + '已复制')
      return result.ok
    } catch {
      message.error('复制失败，请重试')
      return false
    }
  }, [message])
  useEffect(() => {
    if (root.current) return bindAnnotationSplit(root.current, annotated ? copy : undefined)
  }, [annotated, copy])

  return <div ref={root} className={`annot-split ${className}`} aria-label={label}>
    <style>{ANNOTATION_SPLIT_CSS}</style>
    {columns ? <div className="annot-head">
      {columns.map(({ title, text }, index) =>
        <button type="button" key={index} title={`复制${title}`} aria-label={`复制${title}`}
          disabled={!text} onClick={() => void copy(text, title)}>
          <CopyOutlined /><span className="comparison-label">{title}</span>
        </button>
      )}
    </div> : <>
      <Tooltip title="复制 JSON">
        <button type="button" className="annot-copy" data-column="json" aria-label="复制 JSON" />
      </Tooltip>
      <Tooltip title="复制字段说明">
        <button type="button" className="annot-copy" data-column="desc" aria-label="复制字段说明" />
      </Tooltip>
    </>}
    <div className="annot-divider" role="separator" tabIndex={0} aria-orientation="vertical"
      aria-label={annotated ? '调整 JSON 和字段说明宽度' : '调整左右栏宽度'}
      aria-valuenow={52} title="左右拖动调整宽度，双击恢复默认" />
    {columns ? <div className="comparison-panes">{children}</div> : children}
  </div>
}
