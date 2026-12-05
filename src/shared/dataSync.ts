export type DataChangeDomain = 'environment' | 'globals'

/** 数据写入来源：界面自身、MCP、Agent、请求脚本运行时，以及未标记的内部写入。 */
export type DataChangeSource = 'ui' | 'mcp' | 'agent' | 'runtime' | 'system'

export interface DataChangeEvent {
  projectId: string
  domains: DataChangeDomain[]
  source: DataChangeSource
  operationId: string
}
