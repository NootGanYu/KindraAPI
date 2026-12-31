import { buildFieldMetadata, buildFieldSchema, canonicalPointer, isJsonFieldType } from '../../shared/jsonFields'
import type { FieldDoc } from '../../shared/types'

// rust-anything reference for the two main-process projections. Empty results
// indicate that the caller must use the original TypeScript implementation.
export function projectDocumentFields(raw: string, docsJson: string, schema: boolean): Record<string, unknown> {
  if (!/^[ \t\n\r]*[\[{]/.test(raw)) return {}
  let docs: FieldDoc[]
  try {
    docs = JSON.parse(docsJson)
  } catch {
    return {}
  }
  if (!Array.isArray(docs) || docs.some(doc =>
    typeof doc?.pointer !== 'string' || canonicalPointer(doc.pointer) !== doc.pointer ||
    (doc.type !== undefined && !isJsonFieldType(doc.type)) ||
    (doc.order !== undefined && !Number.isFinite(doc.order)) ||
    (doc.required !== undefined && typeof doc.required !== 'boolean') ||
    (doc.description !== undefined && typeof doc.description !== 'string') ||
    (doc.doc_only !== undefined && typeof doc.doc_only !== 'boolean')
  )) return {}
  if (schema) {
    const result = buildFieldSchema(raw, docs)
    return result.ok ? { schema: result.schema, hasFields: result.hasFields } : {}
  }
  const rows = buildFieldMetadata(raw, docs)
  return rows ? { rows: rows.map(row => [row.pointer, row.type, row.synthetic]) } : {}
}
