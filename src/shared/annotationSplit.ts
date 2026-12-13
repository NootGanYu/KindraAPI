/// <reference lib="dom" />

/** 桌面、在线分享和离线 HTML 共用。每个对照区独立调整，表格负责让换行后的两列保持同行。 */
export const ANNOTATION_SPLIT_CSS = `
.annot-split{--split:52%;position:relative;min-width:260px;white-space:normal}
.annot-split .annot-head{display:grid;grid-template-columns:var(--split) 1fr;background:#faf8f3;border-bottom:1px solid #ece5d9;user-select:none}
.annot-split .annot-head button{display:flex;gap:5px;align-items:center;min-width:0;width:fit-content;max-width:100%;min-height:26px;padding:0 12px;border:0;background:none;font:12px/1.4 system-ui,sans-serif;color:#786443;cursor:pointer;white-space:nowrap}
.annot-split .annot-head button:disabled{opacity:.5;cursor:default}
.annot-split .annot-head button:not(:disabled):hover,.annot-split .annot-head button:focus-visible{color:#664914;background:#f3ebdb}
.annot-copy{position:absolute;z-index:1;top:2px;right:4px;width:20px;height:20px;border:0;border-radius:4px;padding:0;background:transparent;color:#8a795f;cursor:pointer}
.annot-copy[data-column="json"]{right:calc(100% - var(--split) + 8px)}
.annot-copy:is(:hover,:focus-visible){background:#f2eadb;color:#654d2d}
.annot-copy:disabled{display:none}
.annot-copy:before,.annot-copy:after{content:"";position:absolute;box-sizing:border-box;border:1.2px solid currentColor;border-radius:1.5px;width:9px;height:11px;left:7px;top:6px}
.annot-copy:before{left:4px;top:3px;border-right:0;border-bottom:0}
.annot-copy.copied:before{display:none}
.annot-copy.copied:after{width:6px;height:11px;left:7px;top:3px;border-width:0 2px 2px 0;border-radius:0;transform:rotate(45deg);color:#207850}
.annot-split .annot-divider{position:absolute;top:0;bottom:0;left:var(--split);width:12px;transform:translateX(-50%);cursor:col-resize;touch-action:none;user-select:none;z-index:1;outline:none}
.annot-split .annot-divider:before{content:"";position:absolute;inset:0 5.5px;background:#dacdb8}
.annot-split .annot-divider:after{content:"";display:block;width:4px;height:14px;margin:6px auto;border-radius:3px;background:#baa787;position:relative}
.annot-split .annot-divider:is(:hover,:focus-visible,.dragging):before{background:#9e7a40;inset:0 5px}
.annot-split .annot-divider:is(:hover,:focus-visible,.dragging):after{background:#8a6b3b}
.annot-split>table{width:100%;table-layout:fixed;border-collapse:collapse;font:inherit;user-select:text}
.annot-split col:first-child{width:3.5em}
.annot-split col:last-child{width:calc(100% - var(--split))}
.annot-split>table td{vertical-align:top;white-space:pre-wrap;overflow-wrap:anywhere;word-break:normal;padding:0 12px}
.annot-split>table tr:first-child td{padding-top:3px;height:24px}
.annot-split>table tr:first-child td:not(:first-child){padding-right:32px}
.annot-split>table td:first-child{padding:0 8px 0 0;text-align:right;white-space:nowrap;user-select:none;font-variant-numeric:tabular-nums}
.annot-split>table td:nth-child(2){padding-left:0}
.annot-split>table td:last-child{background:#fdfcf9;color:#70634f}
.annot-split>table tbody tr:hover td{background:#fbf7ee}
.annot-split[data-select="json"] td:last-child::selection,
.annot-split[data-select="desc"] td:nth-child(2)::selection,
.annot-split[data-select="desc"] td:nth-child(2) *::selection{background:transparent;color:inherit}
`

/** 此函数也作为静态脚本交给分享页，不能依赖模块作用域或拼入接口数据。 */
export function bindAnnotationSplit(root: HTMLElement, copy?: (text: string) => Promise<boolean>): () => void {
  const divider = root.querySelector<HTMLElement>('.annot-divider')!
  const events = new AbortController()
  const options = { signal: events.signal }
  let value = 52
  const resize = (percent: number): void => {
    if (!root.clientWidth) return
    // col 和分隔线同用一个百分比。窗口变窄后，仍为两侧各留至少 110px。
    const min = Math.max(15, 100 * 110 / root.clientWidth)
    value = Math.max(min, Math.min(100 - min, percent))
    root.style.setProperty('--split', value + '%')
    divider.setAttribute('aria-valuenow', String(Math.round(value)))
    divider.setAttribute('aria-valuemin', String(Math.round(min)))
    divider.setAttribute('aria-valuemax', String(Math.round(100 - min)))
  }
  const observer = new ResizeObserver(() => resize(value))
  observer.observe(root)
  events.signal.addEventListener('abort', () => observer.disconnect())
  let offset = 0
  divider.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !event.isPrimary) return
    event.preventDefault()
    divider.focus({ preventScroll: true })
    const rect = divider.getBoundingClientRect()
    offset = event.clientX - rect.left - rect.width / 2
    divider.setPointerCapture(event.pointerId)
    divider.classList.add('dragging')
  }, options)
  divider.addEventListener('pointermove', event => {
    if (!divider.hasPointerCapture(event.pointerId)) return
    const rect = root.getBoundingClientRect()
    resize((event.clientX - rect.left - offset) * 100 / rect.width)
  }, options)
  divider.addEventListener('lostpointercapture', () => divider.classList.remove('dragging'), options)
  divider.addEventListener('dblclick', () => resize(52), options)
  divider.addEventListener('keydown', event => {
    if (event.key === 'ArrowLeft') resize(value - 3)
    else if (event.key === 'ArrowRight') resize(value + 3)
    else if (event.key === 'Home') resize(0)
    else if (event.key === 'End') resize(100)
    else if (event.key === 'Enter') resize(52)
    else return
    event.preventDefault()
  }, options)

  if (!copy) return () => events.abort()

  function columnText(desc: boolean, range?: Range): string {
    const parts: string[] = []
    root.querySelectorAll(desc ? 'td:last-child' : 'td:nth-child(2)').forEach(cell => {
      if (!cell.textContent || (range && !range.intersectsNode(cell))) return
      if (!range) { parts.push(cell.textContent); return }
      // 仅截取首尾行被选中的字符。行号、另一栏、自动换行均不写入剪贴板。
      const piece = document.createRange()
      piece.selectNodeContents(cell)
      if (cell.contains(range.startContainer)) piece.setStart(range.startContainer, range.startOffset)
      if (cell.contains(range.endContainer)) piece.setEnd(range.endContainer, range.endOffset)
      if (!piece.collapsed) parts.push(piece.toString())
    })
    return parts.join('\n')
  }
  root.addEventListener('click', async event => {
    const button = (event.target as Element).closest('button[data-column]')
    if (!button) return
    const desc = button.getAttribute('data-column') === 'desc'
    if (await copy(columnText(desc))) {
      button.classList.add('copied')
      setTimeout(() => button.classList.remove('copied'), 1300)
    }
  }, options)
  root.addEventListener('pointerdown', event => {
    const cell = (event.target as Element).closest('td')
    if (!cell) return
    const column = cell.cellIndex === 2 ? 'desc' : 'json'
    const selection = window.getSelection()
    if (root.dataset.select !== column && selection && root.contains(selection.anchorNode)) selection.removeAllRanges()
    root.dataset.select = column
  }, options)
  document.addEventListener('copy', event => {
    if (event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement) return
    const selection = window.getSelection()
    const anchor = selection?.anchorNode
    if (!anchor || !selection || selection.isCollapsed || !event.clipboardData || !root.contains(anchor)) return
    const cell = (anchor instanceof Element ? anchor : anchor.parentElement)?.closest('td')
    if (!cell || cell.cellIndex === 0) return
    event.clipboardData.setData('text/plain', columnText(cell.cellIndex === 2, selection.getRangeAt(0)))
    event.preventDefault()
  }, options)
  return () => events.abort()
}
