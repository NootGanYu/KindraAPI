import { useEffect, useMemo, useRef, useState } from 'react'
import { App, Input, Select, Tooltip } from 'antd'
import { CopyOutlined, DownloadOutlined, SearchOutlined, CloseOutlined, EnterOutlined, UpOutlined, DownOutlined } from '@ant-design/icons'
import { JsonView, PreviewView } from './ResponseViews'
import { isJsonText } from './JsonCode'
import { highlightJsonHtml } from '@shared/jsonHighlight'
import {
  ANNOTATED_JSON_MAX_BYTES,
  ANNOTATED_JSON_MAX_LINES,
  prepareAnnotatedJson,
  type AnnotatedJsonRow
} from '@shared/annotatedJson'
import type { FieldDoc } from '@shared/types'

interface Props {
  body: string
  mime: string
  base64?: string
  charset?: string
  filename?: string
  truncated?: boolean
  fieldDocs?: FieldDoc[]
  actions?: React.ReactNode
}
type View = 'pretty' | 'raw' | 'preview' | 'visual' | 'table'
interface RowMatch {
  start: number
  end: number
  matchIndex: number
}
const formats = ['Auto', 'JSON', 'XML', 'HTML', 'Text']
const encodings = ['utf-8', 'gb2312', 'gbk', 'gb18030', 'iso-8859-1']

function isJsonDisplay(text: string, format: string, mime: string): boolean {
  const type = format === 'Auto' ? mime.toLowerCase() : format.toLowerCase()
  return type.includes('json') || (format === 'Auto' && /^[\s]*[\[{]/.test(text))
}

function formatted(text: string, format: string, mime: string): string {
  const type = format === 'Auto' ? mime : format.toLowerCase()
  if (isJsonDisplay(text, format, mime)) {
    try { return JSON.stringify(JSON.parse(text), null, 2) } catch { return text }
  }
  if (type.includes('xml')) {
    const doc = new DOMParser().parseFromString(text, 'application/xml')
    if (!doc.querySelector('parsererror')) {
      const serialize = (node: Node, depth = 0): string => {
        const prefix = '  '.repeat(depth)
        if (!node.childNodes.length || [...node.childNodes].some(child => child.nodeType === 3 && child.textContent?.trim())) return prefix + new XMLSerializer().serializeToString(node)
        const children = [...node.childNodes].filter(child => child.nodeType !== 3 || child.textContent?.trim())
        const shell = new XMLSerializer().serializeToString(node.cloneNode(false)).replace(/\s*\/>$/, '>')
        return `${prefix}${shell}\n${children.map(child => serialize(child, depth + 1)).join('\n')}\n${prefix}</${node.nodeName}>`
      }
      return serialize(doc.documentElement)
    }
  }
  return text
}

function renderRowCode(
  row: AnnotatedJsonRow,
  highlightedHtml: string,
  matches: RowMatch[] | undefined,
  selected: number
): React.ReactNode {
  if (!matches || matches.length === 0) {
    return <span dangerouslySetInnerHTML={{ __html: highlightedHtml }} />
  }
  const chunks: React.ReactNode[] = []
  let cursor = 0
  for (const item of matches) {
    if (item.start > cursor) chunks.push(row.code.slice(cursor, item.start))
    chunks.push(
      <mark
        key={item.matchIndex}
        data-match-index={item.matchIndex}
        className={item.matchIndex === selected ? 'current' : ''}
      >
        {row.code.slice(item.start, item.end)}
      </mark>
    )
    cursor = item.end
  }
  if (cursor < row.code.length) chunks.push(row.code.slice(cursor))
  return chunks
}

export default function DebugResponseBody({ body, mime, base64, charset, filename = 'response', truncated, fieldDocs, actions }: Props): JSX.Element {
  const { message } = App.useApp()
  const [view, setView] = useState<View>('pretty')
  const [format, setFormat] = useState('Auto')
  const [encoding, setEncoding] = useState(charset || 'utf-8')
  const [wrap, setWrap] = useState(false)
  const [searching, setSearching] = useState(false)
  const [query, setQuery] = useState('')
  const [match, setMatch] = useState(0)
  const [activeRow, setActiveRow] = useState<number | null>(null)
  const code = useRef<HTMLElement>(null)
  const tableRef = useRef<HTMLTableElement>(null)
  const draggingRef = useRef(false)
  const bytes = useMemo(() => base64 ? Uint8Array.from(atob(base64), c => c.charCodeAt(0)) : undefined, [base64])
  const decoded = useMemo(() => {
    try { return bytes ? new TextDecoder(encoding).decode(bytes) : body } catch { return body }
  }, [bytes, body, encoding])

  const annotated = useMemo(() => {
    if (view !== 'pretty' || !isJsonDisplay(decoded, format, mime)) {
      return { mode: 'plain' as const, reason: 'not-json' as const }
    }
    return prepareAnnotatedJson(decoded, fieldDocs)
  }, [view, decoded, format, mime, fieldDocs])

  const highlightedRows = useMemo(() => {
    if (annotated.mode !== 'annotated') return []
    return annotated.rows.map(row => highlightJsonHtml(row.code))
  }, [annotated])

  const text = useMemo(() => {
    if (annotated.mode === 'annotated') return annotated.rows.map(row => row.code).join('\n')
    return view === 'pretty' ? formatted(decoded, format, mime) : decoded
  }, [annotated, view, decoded, format, mime])

  const setSelectionColumn = (column: 'json' | 'desc' | null): void => {
    const table = tableRef.current
    if (!table) return
    draggingRef.current = column !== null
    table.classList.toggle('select-json', column === 'json')
    table.classList.toggle('select-desc', column === 'desc')
  }

  useEffect(() => {
    if (annotated.mode !== 'annotated') return
    const releaseIfCollapsed = (): void => {
      if (draggingRef.current) return
      const table = tableRef.current
      if (!table) return
      const selection = window.getSelection()
      if (!selection || selection.isCollapsed || !table.contains(selection.anchorNode)) {
        table.classList.remove('select-json', 'select-desc')
      }
    }
    const onMouseUp = (): void => {
      draggingRef.current = false
      releaseIfCollapsed()
    }
    document.addEventListener('selectionchange', releaseIfCollapsed)
    window.addEventListener('mouseup', onMouseUp)
    window.addEventListener('blur', onMouseUp)
    return () => {
      draggingRef.current = false
      document.removeEventListener('selectionchange', releaseIfCollapsed)
      window.removeEventListener('mouseup', onMouseUp)
      window.removeEventListener('blur', onMouseUp)
    }
  }, [annotated.mode])

  useEffect(() => {
    if (activeRow === null) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setActiveRow(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [activeRow])

  const positions = useMemo(() => {
    const list: number[] = []
    if (query && searching) {
      const source = text.toLowerCase(), needle = query.toLowerCase()
      let start = 0, found: number
      while ((found = source.indexOf(needle, start)) >= 0 && list.length < 5000) { list.push(found); start = found + needle.length }
    }
    return list
  }, [text, query, searching])

  const rowMatches = useMemo(() => {
    if (annotated.mode !== 'annotated' || positions.length === 0) return null
    const map = new Map<number, RowMatch[]>()
    let offset = 0
    let cursor = 0
    for (let rowIndex = 0; rowIndex < annotated.rows.length; rowIndex += 1) {
      const rowEnd = offset + annotated.rows[rowIndex].code.length
      while (cursor < positions.length && positions[cursor] < rowEnd) {
        if (positions[cursor] >= offset) {
          const start = positions[cursor] - offset
          const end = Math.min(annotated.rows[rowIndex].code.length, start + query.length)
          const bucket = map.get(rowIndex) ?? []
          bucket.push({ start, end, matchIndex: cursor })
          map.set(rowIndex, bucket)
        }
        cursor += 1
      }
      offset = rowEnd + 1
    }
    return map
  }, [annotated, positions, query.length])

  const selected = positions.length ? match % positions.length : 0
  const move = (delta: number): void => {
    if (!positions.length) return
    const next = (selected + delta + positions.length) % positions.length
    setMatch(next)
    requestAnimationFrame(() => {
      const target =
        code.current?.querySelector(`mark[data-match-index="${next}"]`) ??
        code.current?.querySelectorAll('mark')[next]
      target?.scrollIntoView({ block: 'nearest' })
    })
  }
  const highlighted = (): React.ReactNode => {
    if (!positions.length) {
      return isJsonText(text) ? (
        <span dangerouslySetInnerHTML={{ __html: highlightJsonHtml(text) }} />
      ) : (
        text || '(空响应体)'
      )
    }
    const chunks: React.ReactNode[] = []; let cursor = 0
    positions.forEach((position, index) => {
      chunks.push(text.slice(cursor, position), <mark key={position} className={index === selected ? 'current' : ''}>{text.slice(position, position + query.length)}</mark>)
      cursor = position + query.length
    })
    chunks.push(text.slice(cursor))
    return chunks
  }
  const handleRowClick = (lineNumber: number): void => {
    const selection = window.getSelection()
    if (selection && !selection.isCollapsed) return
    setSelectionColumn(null)
    setActiveRow(prev => (prev === lineNumber ? null : lineNumber))
  }
  const showTooLargeNotice =
    annotated.mode === 'plain' &&
    annotated.reason === 'too-large' &&
    !truncated &&
    (format === 'JSON' || mime.toLowerCase().includes('json'))

  const previewMime = format === 'HTML' ? 'text/html' : format === 'XML' ? 'application/xml' : mime

  const renderBody = (): React.ReactNode => {
    if (view === 'preview') {
      return <PreviewView mime={previewMime} body={decoded} base64={truncated ? undefined : base64} />
    }
    if (view === 'visual' || view === 'table') {
      return <JsonView mode={view} body={decoded} />
    }
    if (annotated.mode === 'annotated') {
      return (
        <div
          ref={code as React.RefObject<HTMLDivElement>}
          className={`resp-code debug-response-code debug-response-annotated${wrap ? ' wrap' : ''}`}
        >
          <table ref={tableRef} className="debug-annot">
            <tbody>
              {annotated.rows.map((row, rowIndex) => (
                <tr
                  key={row.lineNumber}
                  className={activeRow === row.lineNumber ? 'debug-annot-active' : undefined}
                  onClick={() => handleRowClick(row.lineNumber)}
                >
                  <td className="debug-annot-ln" onMouseDown={() => setSelectionColumn(null)}>
                    {row.lineNumber}
                  </td>
                  <td className="debug-annot-json" onMouseDown={() => setSelectionColumn('json')}>
                    {renderRowCode(row, highlightedRows[rowIndex], rowMatches?.get(rowIndex), selected)}
                  </td>
                  <td className="debug-annot-desc" onMouseDown={() => setSelectionColumn('desc')}>
                    {row.description}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    }
    return (
      <pre ref={code as React.RefObject<HTMLPreElement>} className={`resp-code debug-response-code${wrap ? ' wrap' : ''}`}>
        {highlighted()}
      </pre>
    )
  }

  return <div className="debug-response-body">
    <div className="resp-toolbar debug-response-toolbar">
      {([['pretty', '美化'], ['raw', '原生'], ['preview', '预览'], ['visual', '可视化'], ['table', '表格']] as const).map(([key, label]) =>
        <button key={key} className={view === key ? 'on' : ''} aria-pressed={view === key} onClick={() => setView(key)}>{label}</button>)}
      <Select aria-label="响应显示格式" size="small" value={format} onChange={setFormat} options={formats.map(value => ({ value, label: value }))} />
      <Select aria-label="响应编码" size="small" value={encoding} disabled={!bytes} onChange={setEncoding} options={[...new Set([charset || 'utf-8', ...encodings])].map(value => ({ value, label: value.toUpperCase() }))} />
      <span className="debug-response-spacer" />
      {actions}
      <Tooltip title="搜索响应"><button aria-label="搜索响应" aria-pressed={searching} onClick={() => { setSearching(!searching); setView('pretty') }}><SearchOutlined /></button></Tooltip>
      <Tooltip title="复制响应体"><button aria-label="复制响应体" onClick={async () => { const result = await window.api.app.copyText(decoded); result.ok ? message.success('响应体已复制') : message.error(result.error) }}><CopyOutlined /></button></Tooltip>
      <Tooltip title="换行展示"><button aria-label="换行展示" aria-pressed={wrap} className={wrap ? 'on' : ''} onClick={() => setWrap(!wrap)}><EnterOutlined /></button></Tooltip>
      <Tooltip title="下载响应"><button aria-label="下载响应" onClick={() => {
        const extension = mime.includes('json') ? 'json' : mime.includes('xml') ? 'xml' : mime.includes('html') ? 'html' : mime.startsWith('image/') ? mime.split('/')[1].split('+')[0] : 'txt'
        const url = URL.createObjectURL(new Blob([bytes ?? decoded], { type: mime || 'text/plain' }))
        const anchor = document.createElement('a'); anchor.href = url; anchor.download = `${filename.replace(/[^\p{L}\p{N}_.-]/gu, '_')}${truncated ? '.partial' : ''}.${extension}`; anchor.click()
        setTimeout(() => URL.revokeObjectURL(url), 1000)
      }}><DownloadOutlined /></button></Tooltip>
    </div>
    {searching && <div className="debug-response-search">
      <Input size="small" autoFocus placeholder="搜索响应内容" aria-label="搜索响应内容" value={query} onChange={event => { setQuery(event.target.value); setMatch(0) }} onPressEnter={event => move(event.shiftKey ? -1 : 1)} />
      <span aria-live="polite">{positions.length ? selected + 1 : 0}/{positions.length}{positions.length === 5000 ? '+' : ''}</span>
      <button aria-label="上一个匹配" disabled={!positions.length} onClick={() => move(-1)}><UpOutlined /></button>
      <button aria-label="下一个匹配" disabled={!positions.length} onClick={() => move(1)}><DownOutlined /></button>
      <button aria-label="关闭搜索" onClick={() => setSearching(false)}><CloseOutlined /></button>
    </div>}
    {showTooLargeNotice && (
      <div className="debug-response-notice" role="status">
        响应内容较大（超过 {ANNOTATED_JSON_MAX_LINES} 行或 {Math.round(ANNOTATED_JSON_MAX_BYTES / 1024)} KB），已降级为纯 JSON 视图以保持流畅
      </div>
    )}
    {renderBody()}
  </div>
}
