import { useImperativeHandle, useLayoutEffect, useMemo, useRef } from 'react'
import { Compartment, EditorState, type Range } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, keymap, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { highlightJsonHtml } from '@shared/jsonHighlight'

export const LARGE_JSON_CHARS = 32 * 1024

interface Props {
  className: string
  label: string
  value: string
  onChange?: (value: string) => void
  selectRef?: React.Ref<(index: number) => void>
  highlight: boolean
  response?: boolean
  wrap?: boolean
  positions?: number[]
  selected?: number
  queryLength?: number
}

type Marks = Pick<Props, 'highlight' | 'response' | 'positions' | 'selected' | 'queryLength'>

function viewportMarks({ highlight, response, positions, selected, queryLength = 0 }: Marks) {
  // A viewport can start inside a JSON string on a long, minified line. Cache
  // the quote/escape state every 4096 characters to avoid rescanning its prefix.
  const stride = 4096
  let cachedLine = ''
  const prefixes = ['']
  function stringPrefix(view: EditorView, from: number): string {
    const line = view.state.doc.lineAt(from)
    const offset = from - line.from
    if (!offset) return ''
    if (cachedLine !== line.text) {
      cachedLine = line.text
      prefixes.length = 1
    }
    const block = Math.min(prefixes.length - 1, Math.floor(offset / stride))
    let prefix = prefixes[block]
    for (let i = block * stride; i < offset; i++) {
      const ch = cachedLine[i]
      if (prefix === '"\\') prefix = '"'
      else if (ch === '"') prefix = prefix ? '' : '"'
      else if (ch === '\\' && prefix) prefix = '"\\'
      if ((i + 1) % stride === 0) prefixes.push(prefix)
    }
    return prefix
  }

  function draw(view: EditorView): DecorationSet {
    const marks: Range<Decoration>[] = []
    for (const { from, to } of view.visibleRanges) {
      if (from === to) continue
      if (positions?.length) {
        for (let i = 0; i < positions.length && positions[i] < to; i++) {
          const end = positions[i] + queryLength
          if (end <= from) continue
          const mark = Decoration.mark({ tagName: 'mark', class: i === selected ? 'current' : '' })
          marks.push(mark.range(Math.max(from, positions[i]), Math.min(to, end)))
        }
      } else if (highlight) {
        const prefix = stringPrefix(view, from)
        const base = from - prefix.length
        highlightJsonHtml(prefix + view.state.sliceDoc(from, to), response, (start, end, className) => {
          marks.push(Decoration.mark({ class: className }).range(Math.max(from, base + start), base + end))
        })
      }
    }
    return Decoration.set(marks)
  }
  return ViewPlugin.fromClass(class {
    decorations: DecorationSet
    constructor(view: EditorView) { this.decorations = draw(view) }
    update(update: ViewUpdate): void {
      if (update.docChanged || update.viewportChanged) this.decorations = draw(update.view)
    }
  }, { decorations: plugin => plugin.decorations })
}

export default function LargeJsonEditor(props: Props): JSX.Element {
  const { value, className, label, wrap, positions, selected = 0, highlight, response, queryLength } = props
  const readOnly = !props.onChange
  const host = useRef<HTMLDivElement>(null)
  const editor = useRef<EditorView | null>(null)
  const latest = useRef(props)
  latest.current = props
  const documentValue = useRef(value)
  const display = useMemo(() => new Compartment(), [])
  const style = useMemo(() => [
    viewportMarks({ highlight, response, positions, selected, queryLength }),
    wrap ? EditorView.lineWrapping : []
  ], [highlight, response, positions, selected, queryLength, wrap])
  const currentStyle = useRef(style)

  const createState = useMemo(() => (doc: string) => EditorState.create({
    doc,
    extensions: [
      EditorState.lineSeparator.of('\n'),
      EditorState.readOnly.of(readOnly),
      EditorView.contentAttributes.of({ 'aria-label': label, 'aria-readonly': String(readOnly), spellcheck: 'false' }),
      readOnly ? [] : history(),
      keymap.of([...defaultKeymap, ...historyKeymap]),
      display.of(currentStyle.current),
      EditorView.updateListener.of(update => {
        if (!update.docChanged) return
        const next = update.state.doc.toString()
        documentValue.current = next
        latest.current.onChange?.(next)
      })
    ]
  }), [readOnly, label, display])

  useLayoutEffect(() => {
    const view = new EditorView({ parent: host.current!, state: createState(latest.current.value) })
    documentValue.current = latest.current.value
    editor.current = view
    return () => { view.destroy(); editor.current = null }
  }, [createState])

  useLayoutEffect(() => {
    const view = editor.current!
    if (documentValue.current !== value) {
      // Formatting, switching examples and undoing an edit outside the editor replace the document.
      documentValue.current = value
      currentStyle.current = style
      view.setState(createState(value))
    }
    if (currentStyle.current !== style) {
      currentStyle.current = style
      view.dispatch({ effects: display.reconfigure(style) })
    }
    const pos = positions?.[selected]
    if (pos !== undefined) {
      view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: 'center', x: 'center' }) })
    }
  }, [value, display, style, positions, selected, createState])

  useImperativeHandle(props.selectRef, () => index => {
    const view = editor.current!
    const length = view.state.doc.length
    const anchor = Math.max(0, Math.min(index, length - 1))
    if (readOnly) {
      view.dispatch({ effects: EditorView.scrollIntoView(anchor, { y: 'center', x: 'center' }) })
      return
    }
    view.focus()
    view.dispatch({ selection: { anchor, head: Math.min(anchor + 1, length) }, scrollIntoView: true })
  }, [readOnly])

  return <div className={`large-json ${className}`} ref={host} />
}
