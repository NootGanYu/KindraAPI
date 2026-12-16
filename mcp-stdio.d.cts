type Settings = Record<string, string>
type Fields = Record<string, unknown>

export function applyDefaults(tool: string, args: Fields, defaults?: Settings): Fields
export function relaxSchema(tool: string, schema: Fields, defaults?: Settings): Fields
export function buildInstructions(defaults?: Settings): string
