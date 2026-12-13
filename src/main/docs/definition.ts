import type { BodyModel, FieldDoc, ResponseExample, Target } from '@shared/types'
import { buildFieldRows, fieldDocsFromSchema, mergeFieldDocs } from '@shared/jsonFields'
import { documentedQuery } from '@shared/fieldRules'
import { generateFromSchema, resolveModelRefs } from '../schema/example'

export function documentedRequestExample(target: Target, displayUrl?: string): string {
  let url = displayUrl ?? target.url ?? ''
  const query = (target.request?.query.parameter ?? []).filter(p => p.key && (p.is_checked > 0 || (p.is_system ?? 0) > 0))
  if (query.length) url += (url.includes('?') ? '&' : '?') + query.map(p => `${encodeURIComponent(p.key)}=${encodeURIComponent(p.value)}`).join('&')
  for (const p of target.request?.restful.parameter ?? []) if (p.key && p.is_checked > 0) {
    url = url.replace(`:${p.key}`, encodeURIComponent(p.value)).replace(`{${p.key}}`, encodeURIComponent(p.value))
  }
  return `${target.method || 'GET'} ${url}`
}

function mergedResponseDocs(example: ResponseExample): FieldDoc[] {
  return mergeFieldDocs(fieldDocsFromSchema(example.expect?.schema), example.field_docs)
}

export function responseDocs(example: ResponseExample): FieldDoc[] {
  return mergedResponseDocs(example).map(doc => ({ ...doc, doc_only: true }))
}

// 必须先识别孤立字段，再转换为独立文档。保留显式添加的仅文档字段和 Schema 规则。
function shareFields(body: BodyModel): FieldDoc[] | undefined {
  const docs = body.field_docs
  const raw = body.raw ?? body.json
  if (body.mode !== 'json' || !raw?.trim() || !docs?.some(doc => !doc.doc_only)) return docs
  const { rows, orphanCount } = buildFieldRows(raw, docs)
  if (!orphanCount) return docs
  const orphaned = new Set(rows.filter(row => row.orphan).map(row => row.pointer))
  return docs.filter(doc => !orphaned.has(doc.pointer))
}

export function modelDocumentationWarnings(target: Target): Array<{ path: string; message: string }> {
  const references = [
    { path: 'body.model_id', id: target.request?.body.model_id },
    ...(target.response?.example ?? []).map(example => ({ path: `response.${example.example_id}.model_id`, id: example.expect?.model_id }))
  ]
  return references.flatMap(ref => ref.id ? resolveModelRefs(target.project_id, { $ref: `kindraapi://model/${ref.id}` }).warnings.map(warning => ({ path: ref.path, message: warning.message })) : [])
}

export function assertModelDocumentation(projectId: string, modelId: string): void {
  const result = resolveModelRefs(projectId, { $ref: `kindraapi://model/${modelId}` })
  if (result.warnings.length) throw new Error('无法保留完整模型定义：' + result.warnings.map(warning => warning.message).join('；'))
}

export function resolveDocumentedTarget(target: Target, purpose: 'read' | 'share' = 'read'): Target {
  const result = structuredClone(target)
  const resolveBody = (body: BodyModel): BodyModel => {
    const docs = purpose === 'share' ? shareFields(body) : body.field_docs
    const documented = { ...body, field_docs: docs?.map(doc => ({ ...doc, doc_only: true })) }
    if (!body.model_id) return documented
    const resolved = resolveModelRefs(target.project_id, { $ref: `kindraapi://model/${body.model_id}` })
    if (resolved.warnings.length) return documented
    const generated = generateFromSchema(target.project_id, resolved.schema)
    return { ...body, raw: JSON.stringify(generated.value, null, 2), field_docs: fieldDocsFromSchema(resolved.schema) }
  }
  if (result.request) {
    result.request.query.parameter = documentedQuery(result.url ?? '', result.request.query.parameter)
    result.request.body = resolveBody(result.request.body)
  }
  if (result.response) {
    result.response.example = (result.response.example ?? []).map(example => {
      const body = resolveBody({ mode: 'json', raw: example.raw, model_id: example.expect?.model_id, field_docs: mergedResponseDocs(example) })
      return { ...example, raw: body.raw, field_docs: body.field_docs }
    })
  }
  return result
}
