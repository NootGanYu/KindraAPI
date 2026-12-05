import type { FieldDoc, JsonFieldType } from './types'
import { splitPointer } from './jsonFields'

/**
 * 展示用响应示例补全。
 *
 * 规则：
 * - 以真实 raw 为底，raw 已有值优先，raw 中未登记的字段原样保留；
 * - 结构由字段文档决定，非必填字段同样补入；
 * - 空数组生成一个元素，已有元素保留并补齐缺失字段；
 * - 取值顺序 example → default → enum[0] → 类型占位；nullable 不默认填 null。
 *
 * 纯函数：不修改 raw 字符串，也不写回任何持久化状态。
 */
export interface FilledResponseExample {
  /** raw 为空或不是合法 JSON 时为 false，调用方应降级展示原始 raw。 */
  ok: boolean
  value: unknown
}

interface DocNode {
  doc?: FieldDoc
  children: Map<string, DocNode>
}

function buildDocTree(docs: FieldDoc[] | undefined): DocNode {
  const root: DocNode = { children: new Map() }
  for (const doc of docs ?? []) {
    if (!doc || typeof doc.pointer !== 'string') continue
    if (doc.pointer === '') {
      root.doc = doc
      continue
    }
    const parts = splitPointer(doc.pointer)
    if (parts.length === 0) continue
    let node = root
    for (const part of parts) {
      let child = node.children.get(part)
      if (!child) {
        child = { children: new Map() }
        node.children.set(part, child)
      }
      node = child
    }
    node.doc = doc
  }
  return root
}

interface DocumentedValue {
  present: boolean
  value: unknown
}

function documentedValue(doc: FieldDoc | undefined): DocumentedValue {
  if (!doc) return { present: false, value: undefined }
  if (doc.example !== undefined) return { present: true, value: doc.example }
  if (doc.default !== undefined) return { present: true, value: doc.default }
  if (Array.isArray(doc.enum) && doc.enum.length > 0) return { present: true, value: doc.enum[0] }
  return { present: false, value: undefined }
}

function nodeType(node: DocNode): JsonFieldType {
  const declared = node.doc?.type
  if (declared && declared !== 'unknown') return declared
  if (node.children.has('*')) return 'array'
  if (node.children.size > 0) return 'object'
  return declared ?? 'unknown'
}

function placeholder(type: JsonFieldType): unknown {
  switch (type) {
    case 'string':
      return ''
    case 'integer':
    case 'number':
      return 0
    case 'boolean':
      return false
    case 'object':
      return {}
    case 'array':
      return []
    default:
      return null
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function fillArray(node: DocNode, raw: unknown[] | undefined): unknown[] {
  const element = node.children.get('*')
  if (!element) return raw ? [...raw] : []
  if (raw && raw.length > 0) return raw.map(item => fillNode(element, item, true))
  return [fillNode(element, undefined, false)]
}

function fillObject(node: DocNode, raw: Record<string, unknown> | undefined): Record<string, unknown> {
  const result: Record<string, unknown> = raw ? { ...raw } : {}
  for (const [token, child] of node.children) {
    if (token === '*') continue
    const hasRaw = raw ? Object.prototype.hasOwnProperty.call(raw, token) : false
    // defineProperty 而非赋值：字段名为 "__proto__" 时也写成普通自有属性，不触发原型 setter、不丢字段。
    Object.defineProperty(result, token, {
      value: fillNode(child, hasRaw ? raw![token] : undefined, hasRaw),
      enumerable: true,
      writable: true,
      configurable: true
    })
  }
  return result
}

function fillNode(node: DocNode, rawValue: unknown, hasRaw: boolean): unknown {
  if (!hasRaw) {
    const picked = documentedValue(node.doc)
    if (picked.present) {
      // example/default 只作值来源：容器仍按字段文档补齐缺失子字段（example/default 值优先），标量直接返回。
      if (Array.isArray(picked.value)) return fillArray(node, picked.value)
      if (isPlainObject(picked.value)) return fillObject(node, picked.value)
      return picked.value
    }
  }
  // raw 的结构与值优先；结构缺省时再按字段文档合成。
  if (Array.isArray(rawValue)) return fillArray(node, rawValue)
  if (isPlainObject(rawValue)) return fillObject(node, rawValue)
  if (hasRaw) return rawValue
  const type = nodeType(node)
  if (type === 'array') return fillArray(node, undefined)
  if (type === 'object') return fillObject(node, undefined)
  return placeholder(type)
}

export function fillResponseExample(
  raw: string | undefined,
  docs: FieldDoc[] | undefined
): FilledResponseExample {
  const text = (raw ?? '').trim()
  if (!text) return { ok: false, value: undefined }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { ok: false, value: undefined }
  }
  return { ok: true, value: fillNode(buildDocTree(docs), parsed, true) }
}
