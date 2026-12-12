import type { FieldDoc } from './types'

export function descriptionByPath(docs: FieldDoc[] | undefined): Map<string, string> {
  const map = new Map<string, string>()
  for (const doc of docs ?? []) {
    if (typeof doc?.pointer === 'string' && typeof doc.description === 'string' && doc.description.trim()) {
      map.set(doc.pointer, doc.description)
    }
  }
  return map
}

interface AnnotatedJsonLine {
  indent: number
  text: string
  /** 字段路径（数组元素用 `*`）；null 表示闭合行，不显示说明。 */
  path: string[] | null
}

/** 标量或空容器的单行表示；非空容器返回 null 交给多行渲染。 */
function inlineJson(value: unknown): string | null {
  if (Array.isArray(value)) return value.length === 0 ? '[]' : null
  if (value !== null && typeof value === 'object') {
    return Object.keys(value as Record<string, unknown>).length === 0 ? '{}' : null
  }
  return JSON.stringify(value)
}

/** 与 JSON.stringify(value, null, 2) 等价的逐行输出，同时保留每行对应的字段路径。 */
export function buildAnnotatedJsonLines(value: unknown): AnnotatedJsonLine[] {
  const lines: AnnotatedJsonLine[] = []
  const emit = (value: unknown, indent: number, path: string[], prefix: string, comma: boolean): void => {
    const inline = inlineJson(value)
    if (inline !== null) {
      lines.push({ indent, text: prefix + inline + (comma ? ',' : ''), path })
      return
    }
    if (Array.isArray(value)) {
      lines.push({ indent, text: prefix + '[', path })
      value.forEach((item, index) =>
        emit(item, indent + 1, [...path, '*'], '', index < value.length - 1)
      )
      lines.push({ indent, text: ']' + (comma ? ',' : ''), path: null })
      return
    }
    const entries = Object.entries(value as Record<string, unknown>)
    lines.push({ indent, text: prefix + '{', path })
    entries.forEach(([key, item], index) =>
      emit(item, indent + 1, [...path, key], JSON.stringify(key) + ': ', index < entries.length - 1)
    )
    lines.push({ indent, text: '}' + (comma ? ',' : ''), path: null })
  }
  emit(value, 0, [], '', false)
  return lines
}
