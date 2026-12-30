function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export function assertObject(value: unknown, label: string): asserts value is Record<string, unknown> {
  if (!isObject(value)) {
    throw new Error(`${label} response must be an object.`)
  }
}

export function assertStringField(value: Record<string, unknown>, field: string, label: string): void {
  if (typeof value[field] !== 'string') {
    throw new Error(`${label} response is missing string field "${field}".`)
  }
}

export function assertArray(value: unknown, label: string): asserts value is unknown[] {
  if (!Array.isArray(value)) {
    throw new Error(`${label} response must be an array.`)
  }
}
