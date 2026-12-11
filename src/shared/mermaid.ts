export interface MermaidBlock {
  source: string
  /** Inclusive offset in the original string. */
  start: number
  /** Exclusive offset in the original string (before any newline after the closing fence). */
  end: number
}

interface FenceLine {
  start: number
  end: number
  length: number
}

/** Extracts only complete Mermaid fences; offsets always address the unmodified input. */
export function extractMermaidBlocks(text: string): MermaidBlock[] {
  const closers = { '`': [] as FenceLine[], '~': [] as FenceLine[] }
  const lines = Array.from(text.matchAll(/^ {0,3}(`{3,}|~{3,})([^\r\n]*)/gm))
  const candidates: Array<{ start: number; sourceStart: number; close: FenceLine }> = []

  for (let i = lines.length - 1; i >= 0; i--) {
    const { 0: line, 1: fence, 2: tail, index: start } = lines[i]
    const marker = fence[0] as keyof typeof closers
    const stack = closers[marker]
    if (!tail.trim()) {
      // A nearer closing fence supersedes more distant ones of equal or lesser length.
      while (stack.length && stack[stack.length - 1].length <= fence.length) stack.pop()
      stack.push({ start, end: start + line.length, length: fence.length })
      continue
    }
    if (!/^\s*mermaid(?:\s|$)/i.test(tail) || (marker === '`' && tail.includes('`'))) continue

    // Lengths are in descending order; the last compatible one is the nearest.
    let lo = 0
    let hi = stack.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (stack[mid].length >= fence.length) lo = mid + 1
      else hi = mid
    }
    if (lo > 0) candidates.push({ start, sourceStart: start + line.length, close: stack[lo - 1] })
  }

  const blocks: MermaidBlock[] = []
  let end = 0
  // Prefer the earliest complete opener; ignore any nested candidates it contains.
  for (let i = candidates.length - 1; i >= 0; i--) {
    const { start, sourceStart, close } = candidates[i]
    if (start < end) continue
    const source = text
      .slice(sourceStart, close.start)
      .replace(/\r\n?/g, '\n')
      .replace(/^\n+|\n$/g, '')
    end = close.end
    blocks.push({ source, start, end })
  }
  return blocks
}

export function hasMermaidClass(value: string): boolean {
  return value.split(/[\t\n\f\r ]+/).includes('mermaid')
}

/** Checks a pre tag's raw attributes; HTML keeps the first occurrence of a duplicate attribute. */
export function hasMermaidPreClass(attributes: string): boolean {
  const pattern = /([^\t\n\f\r "'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g
  for (const [, name, double, single, bare] of attributes.matchAll(pattern)) {
    if (name.toLowerCase() !== 'class') continue
    const value = (double ?? single ?? bare ?? '').replace(
      /&#(x[\da-f]+|\d+);?|&(Tab|NewLine);/gi,
      (match, numeric?: string, whitespace?: string) => {
        if (whitespace === 'Tab') return '\t'
        if (whitespace === 'NewLine') return '\n'
        if (!numeric) return match
        const code = /^x/i.test(numeric) ? parseInt(numeric.slice(1), 16) : Number(numeric)
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match
      }
    )
    return hasMermaidClass(value)
  }
  return false
}

// Keep quoted attribute values intact, including a literal `>` inside a quote.
const HTML_TOKEN = /<!--[\s\S]*?(?:-->|$)|<(\/?)([a-z][\w:-]*)(?=[\s/>])((?:"[^"]*"|'[^']*'|[^'">])*)>/gi
const OPAQUE_TAGS = new Set([
  'script', 'style', 'iframe', 'object', 'embed', 'svg', 'math', 'template', 'form', 'button'
])
const EDITOR_LINE_TAGS = new Set(['div', 'p', 'br'])

interface HtmlMermaid {
  blocks: MermaidBlock[]
  hasPlaceholder: boolean
}

/** Scan literal fences in HTML text, including line breaks encoded by contentEditable markup. */
export function scanHtmlMermaid(html: string): HtmlMermaid {
  const blocks: MermaidBlock[] = []
  const markup: Array<{ start: number; end: number; mermaidPre: boolean }> = []
  let hasPlaceholder = false
  let textParts: string[] = []
  let lineBreaks: Array<{ index: number; extra: number }> = []
  let textLength = 0
  let regionStart = 0
  let cursor = 0

  const append = (text: string): void => {
    if (!text) return
    textParts.push(text)
    textLength += text.length
  }
  const flush = (): void => {
    let i = 0
    let extra = regionStart
    const originalOffset = (offset: number): number => {
      while (i < lineBreaks.length && lineBreaks[i].index < offset) {
        extra += lineBreaks[i++].extra
      }
      return offset + extra
    }
    for (const block of extractMermaidBlocks(textParts.join(''))) {
      // A projected break occupies one character; the underlying tag is not part of the fence.
      blocks.push({ ...block, start: originalOffset(block.start), end: originalOffset(block.end) })
    }
    textParts = []
    lineBreaks = []
    textLength = 0
  }

  const tokens = new RegExp(HTML_TOKEN)
  let token: RegExpExecArray | null
  while ((token = tokens.exec(html))) {
    const tag = token[2]?.toLowerCase()
    const closing = token[1] === '/'
    append(html.slice(cursor, token.index))
    cursor = tokens.lastIndex
    const mermaidPre = !closing && tag === 'pre' && hasMermaidPreClass(token[3])
    if (!tag || mermaidPre || (!closing && OPAQUE_TAGS.has(tag))) {
      flush()
      if (tag) {
        hasPlaceholder ||= mermaidPre
        if (tag !== 'embed' && !((tag === 'svg' || tag === 'math') && /\/>$/.test(token[0]))) {
          const endTag = new RegExp(`</${tag}\\s*>`, 'gi')
          endTag.lastIndex = cursor
          const end = endTag.exec(html)
          cursor = tokens.lastIndex = end ? endTag.lastIndex : html.length
        }
      }
      regionStart = cursor
    } else if (EDITOR_LINE_TAGS.has(tag)) {
      // </div><div> is one editor line break, not two.
      if (closing && tag !== 'br') {
        const next = tokens.exec(html)
        const nextTag = next?.[2]?.toLowerCase()
        if (next?.index === cursor && !next[1] && (nextTag === 'div' || nextTag === 'p')) {
          cursor = tokens.lastIndex
        } else {
          tokens.lastIndex = cursor
        }
      }
      lineBreaks.push({ index: textLength, extra: cursor - token.index - 1 })
      append('\n')
    } else {
      // Do not interpret line breaks inside attributes as fence boundaries.
      append(token[0].replace(/[\r\n]/g, ' '))
    }
    markup.push({ start: token.index, end: cursor, mermaidPre })
  }
  append(html.slice(cursor))
  flush()

  // Literal fences take precedence over editor markup: tags in their source are text.
  // Do not promote fences from inside HTML attributes, comments, or existing placeholders.
  let spanIndex = 0
  const literal = extractMermaidBlocks(html).filter(({ start, end }) => {
    while (spanIndex < markup.length && markup[spanIndex].end <= start) spanIndex++
    for (let i = spanIndex; i < markup.length && markup[i].start < end; i++) {
      const span = markup[i]
      if (span.start < start || span.end > end || span.mermaidPre) return false
    }
    return true
  })
  let literalIndex = 0
  const projected = blocks.filter(({ start, end }) => {
    while (literalIndex < literal.length && literal[literalIndex].end <= start) literalIndex++
    return literalIndex === literal.length || literal[literalIndex].start >= end
  })
  return { blocks: [...literal, ...projected].sort((a, b) => a.start - b.start), hasPlaceholder }
}

export function containsMermaid(value: string): boolean {
  const text = String(value ?? '')
  if (!text.includes('<')) return extractMermaidBlocks(text).length > 0
  const { blocks, hasPlaceholder } = scanHtmlMermaid(text)
  return hasPlaceholder || blocks.length > 0 || extractMermaidBlocks(text).length > 0
}
