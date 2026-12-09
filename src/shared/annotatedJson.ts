import type { FieldDoc } from './types'
import { joinPointer } from './jsonFields'

export const ANNOTATED_JSON_MAX_BYTES = 200 * 1024
export const ANNOTATED_JSON_MAX_LINES = 2000

export interface AnnotatedJsonLine {
  indent: number
  text: string
  /** 字段路径（数组元素用 `*`）；null 表示闭合行，不显示说明。 */
  path: string[] | null
}

export interface AnnotatedJsonRow {
  lineNumber: number
  code: string
  description: string
  path: string[] | null
}

export interface AnnotatedJsonLimits {
  maxBytes?: number
  maxLines?: number
}

export type AnnotatedJsonResult =
  | { mode: 'annotated'; rows: AnnotatedJsonRow[] }
  | { mode: 'plain'; reason: 'no-docs' | 'not-json' | 'too-large' }

/** 标量或空容器的单行表示；非空容器返回 null 交给多行渲染。 */
function inlineJson(value: unknown): string | null {
  if (Array.isArray(value)) return value.length === 0 ? '[]' : null
  if (value !== null && typeof value === 'object') {
    return Object.keys(value as Record<string, unknown>).length === 0 ? '{}' : null
  }
  return JSON.stringify(value) ?? 'null'
}

/** 无分配提前中止的 UTF-8 字节长度上限检查。 */
function exceedsUtf8Bytes(text: string, maxBytes: number): boolean {
  if (text.length > maxBytes) return true
  let bytes = 0
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code < 0x80) {
      bytes += 1
    } else if (code < 0x800) {
      bytes += 2
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      bytes += 4
      i += 1
    } else {
      bytes += 3
    }
    if (bytes > maxBytes) return true
  }
  return false
}

/**
 * 与 JSON.stringify(value, null, 2) 等价的逐行输出，同时保留每行对应的字段路径。
 * 传入 maxLines 时超过上限会提前中止并返回 null，避免大响应占用过多内存与时间。
 */
export function buildAnnotatedJsonLines(value: unknown): AnnotatedJsonLine[]
export function buildAnnotatedJsonLines(value: unknown, maxLines: number): AnnotatedJsonLine[] | null
export function buildAnnotatedJsonLines(
  value: unknown,
  maxLines?: number
): AnnotatedJsonLine[] | null {
  const lines: AnnotatedJsonLine[] = []
  let exceeded = false
  const push = (line: AnnotatedJsonLine): boolean => {
    if (maxLines !== undefined && lines.length >= maxLines) {
      exceeded = true
      return false
    }
    lines.push(line)
    return true
  }
  const emit = (
    node: unknown,
    indent: number,
    path: string[],
    prefix: string,
    comma: boolean
  ): void => {
    if (exceeded) return
    const inline = inlineJson(node)
    if (inline !== null) {
      push({ indent, text: prefix + inline + (comma ? ',' : ''), path })
      return
    }
    if (Array.isArray(node)) {
      if (!push({ indent, text: prefix + '[', path })) return
      for (let index = 0; index < node.length; index += 1) {
        if (exceeded) return
        emit(node[index], indent + 1, [...path, '*'], '', index < node.length - 1)
      }
      if (exceeded) return
      push({ indent, text: ']' + (comma ? ',' : ''), path: null })
      return
    }
    const entries = Object.entries(node as Record<string, unknown>)
    if (!push({ indent, text: prefix + '{', path })) return
    for (let index = 0; index < entries.length; index += 1) {
      if (exceeded) return
      const [key, item] = entries[index]
      emit(
        item,
        indent + 1,
        [...path, key],
        JSON.stringify(key) + ': ',
        index < entries.length - 1
      )
    }
    if (exceeded) return
    push({ indent, text: '}' + (comma ? ',' : ''), path: null })
  }
  emit(value, 0, [], '', false)
  return exceeded ? null : lines
}

export function descriptionByPath(docs: FieldDoc[] | undefined): Map<string, string> {
  const map = new Map<string, string>()
  for (const doc of docs ?? []) {
    if (
      !doc ||
      typeof doc.pointer !== 'string' ||
      typeof doc.description !== 'string' ||
      !doc.description.trim()
    ) {
      continue
    }
    map.set(doc.pointer, doc.description)
  }
  return map
}

function linesToRows(
  lines: AnnotatedJsonLine[],
  descriptions: Map<string, string>
): AnnotatedJsonRow[] {
  return lines.map((line, index) => ({
    lineNumber: index + 1,
    code: '  '.repeat(line.indent) + line.text,
    description: line.path ? (descriptions.get(joinPointer(line.path)) ?? '') : '',
    path: line.path
  }))
}

/** 将已解析的 JSON 值与字段文档组合为带行号和说明的注解行，供文档分享页与调试页复用。 */
export function buildAnnotatedJsonRows(
  value: unknown,
  docs: FieldDoc[] | undefined
): AnnotatedJsonRow[] {
  return linesToRows(buildAnnotatedJsonLines(value), descriptionByPath(docs))
}

/**
 * 为调试实时响应构建 JSON 注解行；无有效设计说明、无命中说明、非 JSON/解析失败、或超过性能上限时降级为纯文本视图。
 */
export function prepareAnnotatedJson(
  text: string,
  docs: FieldDoc[] | undefined,
  limits?: AnnotatedJsonLimits
): AnnotatedJsonResult {
  const descriptions = descriptionByPath(docs)
  if (descriptions.size === 0) return { mode: 'plain', reason: 'no-docs' }

  const firstNonWs = text.match(/\S/)?.[0]
  if (firstNonWs !== '{' && firstNonWs !== '[') {
    return { mode: 'plain', reason: 'not-json' }
  }

  const maxBytes = limits?.maxBytes ?? ANNOTATED_JSON_MAX_BYTES
  const maxLines = limits?.maxLines ?? ANNOTATED_JSON_MAX_LINES
  if (exceedsUtf8Bytes(text, maxBytes)) return { mode: 'plain', reason: 'too-large' }

  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { mode: 'plain', reason: 'not-json' }
  }
  if (parsed === null || typeof parsed !== 'object') {
    return { mode: 'plain', reason: 'not-json' }
  }

  const lines = buildAnnotatedJsonLines(parsed, maxLines)
  if (!lines) return { mode: 'plain', reason: 'too-large' }

  const rows = linesToRows(lines, descriptions)
  if (!rows.some((row) => row.description)) return { mode: 'plain', reason: 'no-docs' }
  return { mode: 'annotated', rows }
}
