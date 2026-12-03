export interface VariableRow {
  key: string
  value: string
  initial: string
  description: string
  checked: boolean
}

export type VariableRowFields = Pick<
  VariableRow,
  'key' | 'value' | 'initial' | 'description'
>

/** 用于比较变量表格是否发生未保存修改的稳定元组。 */
export function variableRowSnapshot(
  row: VariableRow
): [string, string, string, string, boolean] {
  return [row.key, row.value, row.initial, row.description, row.checked]
}

/** 含启用状态的变量行快照。 */
export function variableRowsSignature(rows: VariableRow[]): string {
  return JSON.stringify(rows.map(variableRowSnapshot))
}

/** 不含启用状态的变量行快照（如全局变量）。 */
export function globalRowsSignature(rows: VariableRowFields[]): string {
  return JSON.stringify(
    rows.map((row) => [row.key, row.value, row.initial, row.description])
  )
}
