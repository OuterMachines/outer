import {
  HandleDeclarationSchema,
  resolveHandleDefaults,
} from "@outer/gate/contracts/handles"
import { ManagedMcpToolDescriptorSchema } from "@outer/gate/contracts/space-resources"
import { Option, Schema } from "effect"
import {
  type GatewayPluginRuntimeSource,
  sourceProviderCapabilities,
} from "#outer/plugins/runtime-source-schema"

const named = Schema.is(Schema.Struct({ name: Schema.String }))
const decodeTool = Schema.decodeUnknownOption(ManagedMcpToolDescriptorSchema, {
  onExcessProperty: "error",
})

export function managedToolExecution(
  sources: readonly GatewayPluginRuntimeSource[],
  serverId: string,
  toolName: string,
) {
  const declarations = sources.flatMap((source) =>
    sourceProviderCapabilities(source, "managed_mcp_server").flatMap(
      (server) => {
        if (server.serverId !== serverId || !Array.isArray(server.tools))
          return []
        return server.tools.flatMap((tool) =>
          named(tool) && tool.name === toolName ? [{ server, tool }] : [],
        )
      },
    ),
  )
  const match = declarations[0]
  if (
    !match ||
    !declarations.some(({ tool }) => Object.hasOwn(tool, "execution"))
  )
    return undefined
  const { server, tool } = match
  const policy = Option.getOrUndefined(decodeTool(tool))?.execution
  const refused = { route: "refused", localOnly: true } as const
  if (!policy || declarations.length !== 1) return refused
  const localOnly = policy.residency === "local"
  if (policy.mode === "distributed") return { route: "job", localOnly } as const
  if (policy.network !== "inherit" || policy.residency === "external")
    return refused
  if (policy.mode === "hosted")
    return server.runs === "gateway" &&
      server.transport === "stdio" &&
      !server.appPlace &&
      !server.handles
      ? ({ route: "gateway", localOnly } as const)
      : refused
  if (policy.mode === "current")
    return server.runs !== "gateway" &&
      server.transport === "stdio" &&
      !server.handles &&
      !server.appPlace
      ? ({ route: "current", localOnly } as const)
      : refused
  if (server.handles && server.appPlace) return refused
  if (server.handles) {
    const declaration = Schema.decodeUnknownOption(HandleDeclarationSchema)(
      server.handles,
    )
    if (Option.isNone(declaration)) return refused
    const runsOnGateway = server.runs === "gateway"
    const { scope } = resolveHandleDefaults(declaration.value, {
      serverId,
      runsOnGateway,
    })
    if (scope === "gateway")
      return runsOnGateway ? ({ route: "handle", localOnly } as const) : refused
    return !runsOnGateway && server.transport === "stdio"
      ? ({ route: "device", localOnly } as const)
      : refused
  }
  if (server.appPlace) return { route: "app", localOnly } as const
  return Array.isArray(server.needs) &&
    server.needs.length &&
    server.transport === "stdio"
    ? ({ route: "device", localOnly } as const)
    : refused
}
