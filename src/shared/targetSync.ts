import type { Target, TargetSummary } from './types'

export type TargetChangeKind = 'definition' | 'runtime' | 'deleted'
export interface TargetChangeEvent {
  projectId: string
  changes: Array<{ targetId: string; kind: TargetChangeKind }>
  modelsChanged: boolean
  source: 'mcp' | 'ui' | 'system'
  operationId: string
}

export interface TargetSnapshot {
  target: Target | null
  revision: string | null
}

export interface EditorTarget {
  snapshot: TargetSnapshot
  agentDraft: { target: Target; baseRevision: string | null } | null
}

/** 未能确认的条目不在任一列表中，保留标签供重试。 */
export interface EditorSummaryCheck {
  found: TargetSummary[]
  deleted: string[]
}

export type TargetSaveOutcome =
  | { status: 'saved'; target: Target; revision: string }
  | { status: 'conflict' | 'deleted'; target: Target | null; revision: string | null }

// 运行结果和历史元数据不属于用户编辑的定义；移动、排序属于定义。
export function targetDefinition(target: Target): Omit<Target, 'updated_at' | 'created_at' | 'version'> {
  const { updated_at, created_at, version, cases, ...definition } = target
  return {
    ...definition,
    ...(cases ? { cases: cases.map(({ last_run, ...item }) => item) } : {})
  }
}

/** 把已保存内容中的用例运行结果并回待保存的草稿；运行结果不属于用户编辑的定义。 */
export function preserveCaseRuns(next: Target, saved: Target | null): Target {
  if (!next.cases?.length || !saved) return next
  const runs = new Map(saved.cases?.map(item => [item.case_id, item.last_run]))
  let changed = false
  const cases = next.cases.map(item => {
    const last_run = runs.get(item.case_id)
    if (equalJson(last_run, item.last_run)) return item
    changed = true
    return { ...item, last_run }
  })
  return changed ? { ...next, cases } : next
}

// Drafts share most of their subtrees. Match stableJson's treatment of object
// keys, missing optional properties and JSON array values without constructing
// two full strings for every keystroke.
export function equalJson(left: unknown, right: unknown): boolean {
  if (left === right) return true
  if (left == null || right == null || typeof left !== 'object' || typeof right !== 'object') {
    const jsonNull = (v: unknown): boolean => v == null || (typeof v === 'number' && !Number.isFinite(v))
    return jsonNull(left) && jsonNull(right)
  }
  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) return false
    for (let i = 0; i < left.length; i++) {
      if ((i in left) !== (i in right) || !equalJson(left[i], right[i])) return false
    }
    return true
  }
  if (Array.isArray(right)) return false
  const a = left as Record<string, unknown>, b = right as Record<string, unknown>
  const keys = Object.keys(a).filter(key => a[key] !== undefined)
  if (keys.length !== Object.keys(b).filter(key => b[key] !== undefined).length) return false
  return keys.every(key => Object.hasOwn(b, key) && b[key] !== undefined && equalJson(a[key], b[key]))
}

export function sameTargetDefinition(left: Target, right: Target): boolean {
  return left === right || equalJson(targetDefinition(left), targetDefinition(right))
}

export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return `{${Object.keys(record).filter(key => record[key] !== undefined).sort()
      .map(key => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

export function toTargetSummary(t: Target): TargetSummary {
  return {
    target_id: t.target_id,
    target_type: t.target_type,
    parent_id: t.parent_id,
    ...(t.target_type === 'folder' ? { server_id: t.server_id || '0' } : {}),
    name: t.name,
    description: t.description,
    method: t.method,
    url: t.url,
    sort: t.sort,
    status: t.status,
    updated_at: t.updated_at
  }
}
