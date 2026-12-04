import { coreToolNameRefusal } from "@outer/gate/contracts/task-tools"
import { Option, Predicate, Schema } from "effect"

const AuthoredToolSchema = Schema.Struct({
  toolId: Schema.optional(Schema.Unknown),
  id: Schema.optional(Schema.Unknown),
  name: Schema.optional(Schema.Unknown),
  modelTools: Schema.optional(Schema.Unknown),
  runtime: Schema.optional(Schema.Unknown),
  sourceMetadata: Schema.optional(Schema.Unknown),
})
type AuthoredTool = typeof AuthoredToolSchema.Type

const ProviderCapabilitySchema = Schema.Struct({
  ...AuthoredToolSchema.fields,
  type: Schema.optional(Schema.Unknown),
  tools: Schema.optional(Schema.Unknown),
})

const decodeItems = Schema.decodeUnknownOption(Schema.Array(Schema.Unknown))
const decodeAuthoredTool = Schema.decodeUnknownOption(AuthoredToolSchema)
const decodeProviderCapability = Schema.decodeUnknownOption(
  ProviderCapabilitySchema,
)

function authoredToolsIn(value: unknown) {
  return Schema.is(Schema.Array(Schema.Unknown))(value)
    ? value.flatMap((item) => Option.toArray(decodeAuthoredTool(item)))
    : []
}

function firstName(values: ReadonlyArray<unknown>) {
  return values
    .filter(Predicate.isString)
    .map((value) => value.trim())
    .find((value) => value !== "")
}

function authoredToolRefusals(owner: string, authored: AuthoredTool) {
  const tool = Option.match(decodeAuthoredTool(authored.sourceMetadata), {
    onNone: () => authored,
    onSome: (metadata) => ({ ...authored, ...metadata }),
  })
  const name = firstName([authored.toolId, authored.id, authored.name]) ?? ""
  const modelTools = [
    ...authoredToolsIn(
      Option.getOrUndefined(decodeAuthoredTool(tool.runtime))?.modelTools,
    ),
    ...authoredToolsIn(tool.modelTools),
  ]
  return [
    coreToolNameRefusal({ owner, tool: name }),
    ...modelTools.map((modelTool) =>
      coreToolNameRefusal({
        owner,
        tool:
          firstName([modelTool.name, modelTool.id, modelTool.toolId]) ?? name,
      }),
    ),
  ]
}

export function pluginToolRefusal(input: {
  readonly pluginId: string
  readonly capabilities: unknown
}) {
  const owner = `Plugin "${input.pluginId}"`
  return Option.getOrElse(decodeItems(input.capabilities), () => [])
    .flatMap((item) => Option.toArray(decodeProviderCapability(item)))
    .flatMap((capability) => {
      const tools = authoredToolsIn(capability.tools)
      if (
        capability.type === "processor" ||
        capability.type === "managed_mcp_server"
      )
        return tools.flatMap((tool) => authoredToolRefusals(owner, tool))
      return []
    })
    .find(Predicate.isNotUndefined)
}
