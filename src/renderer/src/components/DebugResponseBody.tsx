import { useMemo, useRef, useState } from 'react'
import { App, Input, Select, Tooltip } from 'antd'
import { CopyOutlined, DownloadOutlined, SearchOutlined, CloseOutlined, EnterOutlined, UpOutlined, DownOutlined } from '@ant-design/icons'
import { JsonView, PreviewView } from './ResponseViews'
import { isJsonText } from './JsonCode'
import LargeJsonEditor, { LARGE_JSON_CHARS } from './LargeJsonEditor'
import { highlightJsonHtml } from '@shared/jsonHighlight'
import { buildAnnotatedJsonLines, descriptionByPath } from '@shared/annotatedJson'
import ComparisonSplit from './ComparisonSplit'
import { joinPointer } from '@shared/jsonFields'
import type { FieldDoc } from '@shared/types'

interface Props { body: string; mime: string; base64?: string; charset?: string; filename?: string; truncated?: boolean; actions?: React.ReactNode; fieldDocs?: FieldDoc[] }
type View = 'pretty' | 'raw' | 'preview' | 'visual' | 'table'
const formats = ['Auto', 'JSON', 'XML', 'HTML', 'Text']
const encodings = ['utf-8', 'gb2312', 'gbk', 'gb18030', 'iso-8859-1']
const ANNOTATED_MAX_LINES = 2000
const ANNOTATED_MAX_CHARS = 256 * 1024

function findMatches(text: string, query: string): number[] {
  const list: number[] = []
  if (!query || query.length > text.length) return list
  if (query.length > 16000) {
    // Pasting a large fragment can exceed the regexp engine's pattern size limit.
    const lower = text.toLowerCase(), needle = query.toLowerCase()
    const sameOffsets = lower.length === text.length && needle.length === query.length
    const haystack = sameOffsets ? lower : text
    for (let start = 0; list.length < 5000;) {
      const index = haystack.indexOf(sameOffsets ? needle : query, start)
      if (index < 0) break
      list.push(index)
      start = index + query.length
    }
  } else {
    const literal = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu')
    for (const found of text.matchAll(literal)) {
      list.push(found.index)
      if (list.length === 5000) break
    }
  }
  return list
}

function formatted(text: string, format: string, mime: string): { text: string; json?: unknown } {
  const type = format === 'Auto' ? mime : format.toLowerCase()
  if (type.includes('json') || (format === 'Auto' && /^[\s]*[\[{]/.test(text))) {
    try {
      const json = JSON.parse(text)
      return { text: JSON.stringify(json, null, 2), json }
    } catch { return { text } }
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
      return { text: serialize(doc.documentElement) }
    }
  }
  return { text }
}

export default function DebugResponseBody({ body, mime, base64, charset, filename = 'response', truncated, actions, fieldDocs }: Props): JSX.Element {
  const { message } = App.useApp()
  const [view, setView] = useState<View>('pretty')
  const [format, setFormat] = useState('Auto')
  const [encoding, setEncoding] = useState(charset || 'utf-8')
  const [wrap, setWrap] = useState<boolean>()
  const [searching, setSearching] = useState(false)
  const [query, setQuery] = useState('')
  const [match, setMatch] = useState(0)
  const container = useRef<HTMLDivElement>(null)
  const revealMatch = useRef<(index: number) => void>(null)
  const bytes = useMemo(() => {
    if (!base64) return undefined
    const binary = atob(base64)
    const data = new Uint8Array(binary.length)
    for (let i = 0; i < data.length; i++) data[i] = binary.charCodeAt(i)
    return data
  }, [base64])
  const decoded = useMemo(() => {
    try { return bytes ? new TextDecoder(encoding).decode(bytes) : body } catch { return body }
  }, [bytes, body, encoding])
  const { text, json } = useMemo(() => view === 'pretty'
    ? formatted(decoded, format, mime)
    : { text: decoded, json: undefined }, [decoded, view, format, mime])
  const positions = useMemo(() => findMatches(text, searching ? query : ''), [text, query, searching])
  const large = text.length >= LARGE_JSON_CHARS
  const colorLarge = useMemo(() => large && (json !== undefined || isJsonText(text)), [large, json, text])
  const selected = positions.length ? match % positions.length : 0
  const move = (delta: number): void => {
    if (!positions.length) return
    const next = (selected + delta + positions.length) % positions.length
    setMatch(next)
    if (revealMatch.current) {
      // A single result can be off-screen again after manually scrolling.
      if (next === selected) revealMatch.current(positions[next])
    } else {
      requestAnimationFrame(() => container.current?.querySelectorAll('.debug-response-code mark')[next]?.scrollIntoView({ block: 'nearest' }))
    }
  }
  const highlighted = (content: string, offset = 0, first = 0): React.ReactNode => {
    const end = offset + content.length
    if (first >= positions.length || positions[first] >= end) {
      return (json !== null && typeof json === 'object') || isJsonText(content) ? (
        <span dangerouslySetInnerHTML={{ __html: highlightJsonHtml(content, json !== undefined) }} />
      ) : (
        content || '(空响应体)'
      )
    }
    const chunks: React.ReactNode[] = []
    let cursor = 0
    for (let index = first; index < positions.length && positions[index] < end; index++) {
      const position = positions[index] - offset
      chunks.push(content.slice(cursor, position), <mark key={position} className={index === selected ? 'current' : ''}>{content.slice(position, position + query.length)}</mark>)
      cursor = position + query.length
    }
    chunks.push(content.slice(cursor))
    return chunks
  }
  const previewMime = format === 'HTML' ? 'text/html' : format === 'XML' ? 'application/xml' : mime
  const annotated = useMemo(() => {
    if (!json || typeof json !== 'object' || text.length > ANNOTATED_MAX_CHARS) return null
    const descriptions = descriptionByPath(fieldDocs)
    if (!descriptions.size || text.split('\n', ANNOTATED_MAX_LINES + 1).length > ANNOTATED_MAX_LINES) return null
    const rows = buildAnnotatedJsonLines(json).map((line, index) => ({
      index: index + 1,
      code: '  '.repeat(line.indent) + line.text,
      desc: line.path ? descriptions.get(joinPointer(line.path)) ?? '' : ''
    }))
    return rows.some(row => row.desc) ? rows : null
  }, [json, text, fieldDocs])
  const wrapping = wrap ?? Boolean(annotated)
  let offset = 0, first = 0
  const highlightedRows = annotated?.map(row => {
    const content = highlighted(row.code, offset, first)
    offset += row.code.length + 1
    while (first < positions.length && positions[first] < offset) first++
    return <tr key={row.index}>
      <td className="debug-annot-ln">{row.index}</td>
      <td className="debug-annot-json">{content}</td>
      <td className="debug-annot-desc">{row.desc}</td>
    </tr>
  })
  return <div ref={container} className="debug-response-body">
    <div className="resp-toolbar debug-response-toolbar">
      {([['pretty', '美化'], ['raw', '原生'], ['preview', '预览'], ['visual', '可视化'], ['table', '表格']] as const).map(([key, label]) =>
        <button key={key} className={view === key ? 'on' : ''} aria-pressed={view === key} onClick={() => setView(key)}>{label}</button>)}
      <Select aria-label="响应显示格式" size="small" value={format} onChange={setFormat} options={formats.map(value => ({ value, label: value }))} />
      <Select aria-label="响应编码" size="small" value={encoding} disabled={!bytes} onChange={setEncoding} options={[...new Set([charset || 'utf-8', ...encodings])].map(value => ({ value, label: value.toUpperCase() }))} />
      <span className="debug-response-spacer" />
      {actions}
      <Tooltip title="搜索响应"><button aria-label="搜索响应" aria-pressed={searching} onClick={() => { setSearching(!searching); setView('pretty') }}><SearchOutlined /></button></Tooltip>
      {!annotated && <Tooltip title="复制响应体"><button aria-label="复制响应体" onClick={async () => { const result = await window.api.app.copyText(decoded); result.ok ? message.success('响应体已复制') : message.error(result.error) }}><CopyOutlined /></button></Tooltip>}
      <Tooltip title="换行展示"><button aria-label="换行展示" aria-pressed={wrapping} className={wrapping ? 'on' : ''} onClick={() => setWrap(!wrapping)}><EnterOutlined /></button></Tooltip>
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
    {view === 'preview' ? <PreviewView mime={previewMime} body={decoded} base64={truncated ? undefined : base64} /> : view === 'visual' || view === 'table' ? <JsonView mode={view} body={decoded} /> :
      highlightedRows ? (
        <div className={`resp-code debug-response-code annotated-response${wrapping ? ' wrap' : ''}`}>
          <ComparisonSplit>
            <table className="debug-annot"><colgroup><col /><col /><col /></colgroup><tbody>{highlightedRows}</tbody></table>
          </ComparisonSplit>
        </div>
      ) : large ? (
        <LargeJsonEditor className="resp-code debug-response-code" label="响应体" value={text}
          highlight={colorLarge} response={json !== undefined} wrap={wrapping}
          positions={positions} selected={selected} queryLength={query.length} selectRef={revealMatch} />
      ) : (
        <pre className={`resp-code debug-response-code${wrapping ? ' wrap' : ''}`}>{highlighted(text)}</pre>
      )}
  </div>
}
