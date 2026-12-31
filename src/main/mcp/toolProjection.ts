// The Node bridge is the reference. Explicit defaults keep the comparison independent of user settings.
import bridge from '../../../mcp-stdio.cjs'

export function projectTool(
  name: string, input: Record<string, unknown>, defaults: Record<string, string>, schema: boolean
): Record<string, unknown> {
  return schema ? bridge.relaxSchema(name, input, defaults) : bridge.applyDefaults(name, input, defaults)
}
