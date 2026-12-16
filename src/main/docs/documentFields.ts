import {
  buildFieldMetadata, buildFieldSchema, pointerToPath, splitPointer,
  type FieldMetadata, type FieldSchemaResult
} from '@shared/jsonFields'
import type { FieldDoc, JsonFieldType } from '@shared/types'
import { loadNativeAddon } from '../nativeAddon'

type DocumentSchema = Omit<FieldSchemaResult, 'rootValue'>
type Projection = {
  rows?: [string, JsonFieldType, boolean][]
  schema?: Record<string, unknown>
  hasFields?: boolean
}

type Project = (raw: string, docsJson: string, schema: boolean) => string
let project: Project | null | undefined

function nativeProjection(raw: string, docs: FieldDoc[], schema: boolean): Projection | undefined {
  const mode = process.env.KINDRA_JSON_FIELDS
  if (mode === 'typescript' || typeof raw !== 'string') return
  // The measured win is on repeated object arrays, not wide single objects.
  // This cheap hint only selects an implementation. Both validate the full JSON.
  if (mode !== 'rust' && (raw.length < 8192 || !raw.includes('[') || !/}\s*,\s*{/.test(raw))) return
  // N-API converts a lone UTF-16 surrogate to U+FFFD, potentially merging keys.
  if (!raw.isWellFormed()) return
  if (project === null && mode !== 'rust') return
  try {
    if (!project) {
      const binding = loadNativeAddon('json-fields')
      if (typeof binding.projectDocumentFields !== 'function') {
        throw new Error('JSON 字段模块版本不兼容')
      }
      project = binding.projectDocumentFields as Project
    }
    return JSON.parse(project(raw, JSON.stringify(docs), schema))
  } catch (error) {
    if (mode === 'rust') throw error
    if (!project) project = null
    console.warn('[docs] 原生字段推导不可用，回退至 TypeScript', String(error))
  }
}

export function documentFields(raw: string, docs: FieldDoc[]): FieldMetadata[] {
  const rows = nativeProjection(raw, docs, false)?.rows
  if (!rows) return buildFieldMetadata(raw, docs) ?? []
  const byPointer = new Map(docs.map(doc => [doc.pointer, doc]))
  return rows.map(([pointer, type, synthetic]) => {
    const token = splitPointer(pointer).at(-1)
    return {
      pointer,
      name: token === '*' ? '[]' : token ?? '',
      path: pointerToPath(pointer),
      type,
      synthetic,
      doc: byPointer.get(pointer)
    }
  })
}

export function documentSchema(raw: string, docs: FieldDoc[]): DocumentSchema {
  const native = nativeProjection(raw, docs, true)
  if (native?.schema && typeof native.hasFields === 'boolean') {
    return { ok: true, schema: native.schema, hasFields: native.hasFields }
  }
  const { ok, schema, hasFields } = buildFieldSchema(raw, docs)
  return { ok, schema, hasFields }
}
