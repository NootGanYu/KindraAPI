import { useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Input } from 'antd'
import type { TextAreaRef } from 'antd/es/input/TextArea'
import { highlightJsonHtml } from '@shared/jsonHighlight'
import LargeJsonEditor, { LARGE_JSON_CHARS } from './LargeJsonEditor'

interface Props {
  value: string
  highlight: boolean
  'aria-label': string
  placeholder?: string
  readOnly?: boolean
  onChange: (value: string) => void
  onBlur?: () => void
  selectRef?: React.Ref<(index: number) => void>
  example?: boolean
}

export default function JsonBodyInput(props: Props): JSX.Element {
  const { value, highlight, readOnly, onBlur, onChange, example, selectRef, placeholder } = props
  const large = highlight && value.length >= LARGE_JSON_CHARS
  // Keep the focused control through a paste, undo or IME composition across the threshold.
  const [editing, setEditing] = useState<boolean>()
  const virtual = editing ?? large
  return <div className={example ? 'json-example-input' : 'json-input-host'} onFocus={() => setEditing(virtual)} onBlur={() => {
    setEditing(undefined)
    onBlur?.()
  }}>
    {virtual ? (
      <LargeJsonEditor className={`json-body-input${readOnly ? ' is-readonly' : ''}`}
        label={props['aria-label']} value={value} highlight={highlight} wrap selectRef={selectRef}
        onChange={readOnly ? undefined : onChange} />
    ) : example ? (
      <Input.TextArea aria-label={props['aria-label']} rows={large ? 12 : undefined} autoSize={large ? false : { minRows: 8, maxRows: 24 }}
        value={value} readOnly={readOnly} onChange={event => onChange(event.target.value)} />
    ) : (
      <SmallJsonInput value={value} highlight={highlight && !large} selectRef={selectRef}
        aria-label={props['aria-label']} onChange={onChange} readOnly={readOnly} placeholder={placeholder} />
    )}
  </div>
}

function SmallJsonInput({ value, highlight, onChange, selectRef, ...props }: Props): JSX.Element {
  const input = useRef<TextAreaRef>(null)
  const backdrop = useRef<HTMLPreElement>(null)
  useImperativeHandle(selectRef, () => index => {
    const textarea = input.current?.resizableTextArea?.textArea
    if (!textarea) return
    const length = textarea.value.length
    const start = Math.max(0, Math.min(index, length - 1))
    textarea.focus()
    textarea.setSelectionRange(start, Math.min(length, start + 1))
  }, [])
  const content = useMemo(
    () => (highlight ? { __html: highlightJsonHtml(value) } : null),
    [value, highlight]
  )

  const sync = (): void => {
    const textarea = input.current?.resizableTextArea?.textArea
    const layer = backdrop.current
    if (!textarea || !layer) return
    // Match the editable viewport, including the space taken by its scrollbar.
    layer.style.width = `${textarea.clientWidth}px`
    layer.style.height = `${textarea.clientHeight}px`
    layer.scrollTop = textarea.scrollTop
    layer.scrollLeft = textarea.scrollLeft
  }

  useLayoutEffect(() => {
    sync()
  }, [value, highlight])

  useLayoutEffect(() => {
    const textarea = input.current?.resizableTextArea?.textArea
    if (!textarea) return
    const observer = new ResizeObserver(sync)
    observer.observe(textarea)
    return () => observer.disconnect()
  }, [])

  return (
    <div className={`json-body-input${highlight ? ' is-highlighted' : ''}${props.readOnly ? ' is-readonly' : ''}`}>
      {highlight && content && (
        <pre
          ref={backdrop}
          className="json-code-layer"
          aria-hidden="true"
          dangerouslySetInnerHTML={{ __html: content.__html + '\u200b' }}
        />
      )}
      <Input.TextArea
        {...props}
        ref={input}
        value={value}
        className="editor-input"
        spellCheck={false}
        onChange={event => onChange(event.target.value)}
        onScroll={sync}
      />
    </div>
  )
}
