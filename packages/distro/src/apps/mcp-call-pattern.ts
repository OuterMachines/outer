import { canonicalJson } from "@outer/utils/canonical-json"

export function mcpCallPattern(call: {
  readonly serverId: string
  readonly toolName: string
  readonly arguments: Parameters<typeof canonicalJson>[0]
  readonly scope?: string | undefined
}) {
  const operation = `tools/call:${call.toolName}`
  return canonicalJson(
    call.scope === undefined
      ? { serverId: call.serverId, operation, arguments: call.arguments }
      : {
          serverId: call.serverId,
          operation,
          arguments: call.arguments,
          scope: call.scope,
        },
  )
}
