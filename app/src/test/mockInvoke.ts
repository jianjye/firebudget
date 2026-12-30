/**
 * Tauri invoke stub. Tests register handlers per Tauri command name, and the
 * stub routes calls to them. Unregistered commands throw so typos surface
 * loudly instead of returning undefined.
 */

type Handler = (args: Record<string, unknown>) => unknown | Promise<unknown>

const handlers = new Map<string, Handler>()

export function mockInvoke(command: string, handler: Handler): void {
  handlers.set(command, handler)
}

export function resetMockInvoke(): void {
  handlers.clear()
}

export async function invokeMock(
  command: string,
  args?: Record<string, unknown>,
): Promise<unknown> {
  const handler = handlers.get(command)
  if (!handler) {
    throw new Error(`mockInvoke: no handler registered for command "${command}"`)
  }
  return await handler(args ?? {})
}
