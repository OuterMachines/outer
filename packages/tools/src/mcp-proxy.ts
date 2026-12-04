import type { ProcessorToolDefinition } from "@outer/processor"
import {
  TOOL_FILE_REFERENCE_PREFIX,
  tool,
  toolFileReference,
} from "@outer/processor"
import { Effect, Option, Schema } from "effect"

import type { ToolResult } from "./shared.js"

export interface McpToolDef {
  serverId: string
  serverName: string
  name: string
  description: string
  inputSchema: UnknownRecord
  folderBindingRequired?: boolean
  runsOnce?: boolean
  runsInPlace?: boolean
  standIn?: { readonly suffix: string; readonly system: string }
}

export type McpToolRunOnce = (input: {
  readonly toolCallId: string
  readonly toolName: string
  readonly input: UnknownRecord
  readonly refused: (message: string) => ToolResult
  readonly run: () => Promise<ToolResult>
}) => Promise<ToolResult>

export interface McpResourceDef {
  serverId: string
  serverName: string
  uri: string
  name: string
  description?: string
  mimeType?: string
  folderBindingRequired?: boolean
}

export interface McpPromptDef {
  serverId: string
  serverName: string
  name: string
  description?: string
  arguments?: Array<{
    name: string
    description?: string
    required?: boolean
  }>
  folderBindingRequired?: boolean
}

const MCP_READ_RESOURCE_TOOL_NAME = "mcp_read_resource"
const MCP_GET_PROMPT_TOOL_NAME = "mcp_get_prompt"
const MODEL_TOOL_NAME_MAX_LENGTH = 64

const UnknownRecordSchema = Schema.Record(Schema.String, Schema.Unknown)
type UnknownRecord = Schema.Schema.Type<typeof UnknownRecordSchema>
const McpToolCallContentItemSchema = UnknownRecordSchema
const McpToolTextContentSchema = Schema.Struct({
  type: Schema.Literal("text"),
  text: Schema.String,
})
const ImageMimeTypeSchema = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isPattern(/^image\//i),
)
const ImageDataUrlSchema = Schema.String.check(
  Schema.isPattern(/^data:image\/[^,]+,/i),
)
const McpToolImageContentSchema = Schema.Struct({
  type: Schema.Literal("image"),
  data: Schema.NonEmptyString,
  mimeType: ImageMimeTypeSchema,
})
export const McpProxyToolCallResultSchema = Schema.Struct({
  content: Schema.Array(McpToolCallContentItemSchema),
  isError: Schema.optional(Schema.Boolean),
  structuredContent: Schema.optional(UnknownRecordSchema),
})

const McpResourceContentEntrySchema = Schema.Struct({
  uri: Schema.String,
  text: Schema.optional(Schema.String),
  blob: Schema.optional(Schema.String),
  mimeType: Schema.optional(Schema.String),
})
const McpProxyResourceDataSchema = Schema.Struct({
  contents: Schema.Array(McpResourceContentEntrySchema),
})
const McpResourceReadResponseSchema = Schema.Struct({
  ok: Schema.Boolean,
  data: Schema.optional(McpProxyResourceDataSchema),
  error: Schema.optional(Schema.String),
})
const McpPromptMessageSchema = Schema.Struct({
  role: Schema.String,
  content: Schema.Unknown,
})
const McpProxyPromptDataSchema = Schema.Struct({
  description: Schema.optional(Schema.String),
  messages: Schema.Array(McpPromptMessageSchema),
})
const McpPromptGetResponseSchema = Schema.Struct({
  ok: Schema.Boolean,
  data: Schema.optional(McpProxyPromptDataSchema),
  error: Schema.optional(Schema.String),
})

type McpToolCallContentItem = Schema.Schema.Type<
  typeof McpToolCallContentItemSchema
>

const decodeMcpToolTextContentOption = Schema.decodeUnknownOption(
  McpToolTextContentSchema,
)
const decodeMcpToolImageContentOption = Schema.decodeUnknownOption(
  McpToolImageContentSchema,
)
const decodeImageDataUrlOption = Schema.decodeUnknownOption(ImageDataUrlSchema)
const StoredMcpFileItemSchema = Schema.Struct({
  type: Schema.Literals(["image", "audio", "resource"]),
  mimeType: Schema.NonEmptyString,
  resource: Schema.Struct({
    uri: Schema.String.check(
      Schema.isPattern(new RegExp(`^${TOOL_FILE_REFERENCE_PREFIX}.`, "u")),
    ),
    size: Schema.Finite,
  }),
})
type StoredMcpFileItem = Schema.Schema.Type<typeof StoredMcpFileItemSchema>
const decodeStoredMcpFileItemOption = Schema.decodeUnknownOption(
  StoredMcpFileItemSchema,
)

export function storedMcpFileItem(input: {
  readonly type: StoredMcpFileItem["type"]
  readonly file: {
    readonly path: string
    readonly mimeType: string
    readonly bytes: number
  }
}): StoredMcpFileItem {
  return {
    type: input.type,
    mimeType: input.file.mimeType,
    resource: {
      uri: toolFileReference(input.file.path),
      size: input.file.bytes,
    },
  }
}

function storedFileContent(
  item: StoredMcpFileItem,
): ToolResult["content"][number] {
  if (item.type === "image" && item.mimeType.startsWith("image/"))
    return {
      type: "input_image",
      imageUrl: item.resource.uri,
      mime: item.mimeType,
      detail: "auto",
    }
  return {
    type: "input_text",
    text: JSON.stringify({
      type: "file",
      path: item.resource.uri.slice(TOOL_FILE_REFERENCE_PREFIX.length),
      mimeType: item.mimeType,
      bytes: item.resource.size,
    }),
  }
}
const decodeMcpResourceReadResponseOption = Schema.decodeUnknownOption(
  McpResourceReadResponseSchema,
)
const decodeMcpPromptGetResponseOption = Schema.decodeUnknownOption(
  McpPromptGetResponseSchema,
)
const decodeStringOption = Schema.decodeUnknownOption(Schema.String)

export type McpProxyToolCall = {
  readonly serverId: string
  readonly toolName: string
  readonly arguments: UnknownRecord
  readonly toolCallId: string | undefined
  readonly runId: string | undefined
  readonly threadId: string | undefined
  readonly chatJid: string | undefined
  readonly signal: AbortSignal | undefined
}

export type McpProxyPlaceCall = McpProxyToolCall & {
  readonly place: string | undefined
  readonly modelToolName: string
}

export const MCP_PLACE_PROPERTY = {
  type: "string",
  description:
    "Id of the place to run this tool in, as the places tool lists them; leave it out to run it in the Task's default place",
} as const

const MCP_PLACE_DESCRIPTION =
  "Runs in the Task's default place, or in the place it names."

export type McpProxyRead =
  | {
      readonly kind: "resource"
      readonly serverId: string
      readonly uri: string
    }
  | {
      readonly kind: "prompt"
      readonly serverId: string
      readonly promptName: string
      readonly arguments?: Record<string, string>
    }

export type McpProxyReadData =
  | Schema.Schema.Type<typeof McpProxyResourceDataSchema>
  | Schema.Schema.Type<typeof McpProxyPromptDataSchema>

export type McpProxyReader = (read: McpProxyRead) => Promise<McpProxyReadData>

export interface McpProxyToolsInput {
  readMcp?: McpProxyReader
  toolDefinitions?: McpToolDef[]
  resourceDefinitions?: McpResourceDef[]
  promptDefinitions?: McpPromptDef[]
  runId?: string
  threadId?: string
  chatJid?: string
  callTool: (call: McpProxyToolCall) => Promise<ToolResult>
  callInPlace?: (call: McpProxyPlaceCall) => Promise<ToolResult | undefined>
  runOnce?: McpToolRunOnce
}

export function stableToolNameHash(value: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(36).padStart(7, "0").slice(0, 7)
}

function modelToolNameSegment(value: string): string {
  const base =
    value
      .trim()
      .replaceAll(/[^a-zA-Z0-9_-]+/g, "_")
      .replaceAll(/_+/g, "_")
      .replaceAll(/^_+|_+$/g, "") || "tool"

  return base === value ? base : `${base}_${stableToolNameHash(value)}`
}

export function mcpModelToolName(
  toolDef: Pick<McpToolDef, "serverId" | "name" | "standIn">,
): string {
  return buildMcpToolName(
    toolDef.serverId,
    toolDef.standIn === undefined
      ? toolDef.name
      : `${toolDef.name}_${toolDef.standIn.suffix}`,
  )
}

export function buildMcpToolName(serverId: string, toolName: string): string {
  const safeName = `mcp_${modelToolNameSegment(serverId)}_${modelToolNameSegment(toolName)}`
  if (safeName.length <= MODEL_TOOL_NAME_MAX_LENGTH) return safeName

  const hash = stableToolNameHash(`${serverId}:${toolName}`)
  return `${safeName.slice(0, MODEL_TOOL_NAME_MAX_LENGTH - hash.length - 1)}_${hash}`
}

function humanizeToolName(value: string): string {
  return value
    .trim()
    .split(/[_\-.]+/)
    .filter(Boolean)
    .map((segment) => {
      const upper = segment.toUpperCase()
      if (upper === "MCP") return "MCP"
      if (upper === "API") return "API"
      if (upper === "URL") return "URL"
      if (upper === "ID") return "ID"
      return segment.charAt(0).toUpperCase() + segment.slice(1)
    })
    .join(" ")
}

function buildMcpToolDisplayName(toolDef: McpToolDef): string {
  const toolLabel = humanizeToolName(toolDef.name)
  const serverLabel = toolDef.serverName.trim()
  return serverLabel ? `${serverLabel}: ${toolLabel}` : toolLabel
}

function toTextContent(item: McpToolCallContentItem): string {
  const text = decodeMcpToolTextContentOption(item)
  if (Option.isSome(text)) {
    return text.value.text
  }
  return JSON.stringify(item)
}

function imageMimeTypeFromDataUrl(dataUrl: string): string | undefined {
  const match = /^data:([^;,]+)(?:;[^,]*)?,/i.exec(dataUrl)
  const mimeType = match?.[1]?.trim()
  return mimeType?.toLowerCase().startsWith("image/") ? mimeType : undefined
}

function normalizeMcpImageContent(
  image: Schema.Schema.Type<typeof McpToolImageContentSchema>,
): { imageUrl: string; mime: string } | undefined {
  const dataUrl = decodeImageDataUrlOption(image.data)
  if (Option.isSome(dataUrl)) {
    return {
      imageUrl: dataUrl.value,
      mime: imageMimeTypeFromDataUrl(dataUrl.value) || image.mimeType,
    }
  }

  if (image.data.startsWith("data:")) {
    return undefined
  }

  return {
    imageUrl: `data:${image.mimeType};base64,${image.data}`,
    mime: image.mimeType,
  }
}

function unknownRecordFromValue(value: unknown): UnknownRecord {
  const decoded = Schema.decodeUnknownOption(UnknownRecordSchema)(value)
  return Option.isSome(decoded) ? decoded.value : {}
}

function stringRecordFromValue(
  value: unknown,
): Record<string, string> | undefined {
  const record = Schema.decodeUnknownOption(UnknownRecordSchema)(value)
  if (Option.isNone(record)) return undefined

  const entries = Object.entries(record.value).flatMap(([key, entry]) => {
    const string = decodeStringOption(entry)
    return Option.isSome(string) ? ([[key, string.value]] as const) : []
  })
  return entries.length > 0 ? Object.fromEntries(entries) : undefined
}

function readThroughHost(reader: McpProxyReader, read: McpProxyRead) {
  return Effect.runPromise(
    Effect.tryPromise(() => reader(read)).pipe(
      Effect.match({
        onFailure: (failure): UnknownRecord => ({
          ok: false,
          error: failure.message,
        }),
        onSuccess: (data): UnknownRecord => ({ ok: true, data }),
      }),
    ),
  )
}

const decodeJsonTextOption = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Json),
)

function structuredContentNotInText(
  structuredContent: UnknownRecord,
  texts: ReadonlyArray<string>,
): UnknownRecord | undefined {
  const shown = (value: string) =>
    texts.some((text) => text.includes(value.trim()))
  const serialized = JSON.stringify(structuredContent)
  if (
    shown(serialized) ||
    texts.some((text) =>
      Option.exists(
        decodeJsonTextOption(text),
        (parsed) => JSON.stringify(parsed) === serialized,
      ),
    )
  )
    return undefined
  const unshown = Object.fromEntries(
    Object.entries(structuredContent).filter(
      ([, value]) =>
        !(typeof value === "string" && value.trim().length > 0 && shown(value)),
    ),
  )
  return Object.keys(unshown).length > 0 ? unshown : undefined
}

type McpToolCallDetails = {
  serverId: string
  toolName: string
  isError: boolean
  structuredContent?: UnknownRecord
}

export function mcpToolCallToolResult(input: {
  readonly serverId: string
  readonly toolName: string
  readonly result: {
    readonly content: ReadonlyArray<McpToolCallContentItem>
    readonly isError?: boolean | undefined
    readonly structuredContent?: UnknownRecord | undefined
  }
}): ToolResult {
  const content: ToolResult["content"] = []
  for (const item of input.result.content) {
    const stored = decodeStoredMcpFileItemOption(item)
    if (Option.isSome(stored)) {
      content.push(storedFileContent(stored.value))
      continue
    }
    const image = decodeMcpToolImageContentOption(item)
    if (Option.isSome(image)) {
      const normalized = normalizeMcpImageContent(image.value)
      if (!normalized) {
        content.push({
          type: "input_text",
          text: toTextContent(item),
        })
        continue
      }
      content.push({
        type: "input_image",
        imageUrl: normalized.imageUrl,
        mime: normalized.mime,
        detail: "auto",
      })
      continue
    }

    content.push({
      type: "input_text",
      text: toTextContent(item),
    })
  }
  const structuredContent = input.result.structuredContent
  if (structuredContent) {
    const unshown = structuredContentNotInText(
      structuredContent,
      content.flatMap((item) =>
        item.type === "input_text" ? [item.text] : [],
      ),
    )
    if (unshown !== undefined)
      content.push({ type: "input_text", text: JSON.stringify(unshown) })
  }
  const details: McpToolCallDetails = {
    serverId: input.serverId,
    toolName: input.toolName,
    isError: input.result.isError === true,
  }
  if (structuredContent) details.structuredContent = structuredContent

  return {
    content:
      content.length > 0
        ? content
        : [
            {
              type: "input_text",
              text: "MCP tool completed with no content.",
            },
          ],
    details,
    isError: input.result.isError,
  }
}

function toResourceToolResult(input: {
  serverId: string
  uri: string
  response: unknown
}): ToolResult {
  const response = decodeMcpResourceReadResponseOption(input.response)
  if (Option.isNone(response)) {
    return {
      content: [
        {
          type: "input_text",
          text: "MCP gateway returned an invalid resource read response.",
        },
      ],
      details: {
        serverId: input.serverId,
        uri: input.uri,
      },
      isError: true,
    }
  }

  if (!response.value.ok || !response.value.data) {
    return {
      content: [
        {
          type: "input_text",
          text: response.value.error || "MCP resource read failed.",
        },
      ],
      details: {
        serverId: input.serverId,
        uri: input.uri,
      },
      isError: true,
    }
  }

  const content = response.value.data.contents.map((entry) => ({
    type: "input_text" as const,
    text: entry.text
      ? entry.text
      : JSON.stringify({
          uri: entry.uri,
          mimeType: entry.mimeType,
          blob: entry.blob,
        }),
  }))

  return {
    content:
      content.length > 0
        ? content
        : [
            {
              type: "input_text",
              text: "MCP resource returned no content.",
            },
          ],
    details: {
      serverId: input.serverId,
      uri: input.uri,
    },
  }
}

function toPromptToolResult(input: {
  serverId: string
  promptName: string
  response: unknown
}): ToolResult {
  const response = decodeMcpPromptGetResponseOption(input.response)
  if (Option.isNone(response)) {
    return {
      content: [
        {
          type: "input_text",
          text: "MCP gateway returned an invalid prompt response.",
        },
      ],
      details: {
        serverId: input.serverId,
        promptName: input.promptName,
      },
      isError: true,
    }
  }

  if (!response.value.ok || !response.value.data) {
    return {
      content: [
        {
          type: "input_text",
          text: response.value.error || "MCP prompt retrieval failed.",
        },
      ],
      details: {
        serverId: input.serverId,
        promptName: input.promptName,
      },
      isError: true,
    }
  }

  const lines = [
    ...(response.value.data.description
      ? [`Description: ${response.value.data.description}`, ""]
      : []),
    ...response.value.data.messages.map(
      (message, index) =>
        `Message ${index + 1} (${message.role}): ${JSON.stringify(message.content)}`,
    ),
  ]

  return {
    content: [
      {
        type: "input_text",
        text:
          lines.length > 0
            ? lines.join("\n")
            : "MCP prompt returned no messages.",
      },
    ],
    details: {
      serverId: input.serverId,
      promptName: input.promptName,
    },
  }
}

function placedInputSchema(
  inputSchema: UnknownRecord,
): UnknownRecord | undefined {
  const properties = Schema.decodeUnknownOption(UnknownRecordSchema)(
    inputSchema.properties ?? {},
  )
  if (Option.isNone(properties) || "place" in properties.value) return undefined
  return {
    ...inputSchema,
    type: inputSchema.type ?? "object",
    properties: {
      ...properties.value,
      place: { ...MCP_PLACE_PROPERTY },
    },
  }
}

function placeArguments(
  params: UnknownRecord,
):
  | { readonly place: string | undefined; readonly rest: UnknownRecord }
  | string {
  const { place, ...rest } = params
  if (place === undefined || place === null) return { place: undefined, rest }
  if (typeof place !== "string" || place.trim().length === 0)
    return "place must be the id of one of the Task's places, as the places tool lists them."
  return { place: place.trim(), rest }
}

function createMcpProxyTool(
  toolDef: McpToolDef,
  context: Pick<
    McpProxyToolsInput,
    "runId" | "threadId" | "chatJid" | "callTool" | "callInPlace" | "runOnce"
  >,
): ProcessorToolDefinition<UnknownRecord, ToolResult> {
  const toolName = mcpModelToolName(toolDef)
  const callInPlace = context.callInPlace
  const placed =
    toolDef.runsInPlace === true && callInPlace !== undefined
      ? placedInputSchema(toolDef.inputSchema)
      : undefined
  const own = toolDef.description || `MCP tool from ${toolDef.serverName}`
  const description =
    toolDef.standIn === undefined
      ? own
      : `${own}\n\nThis is ${toolDef.name} as ${toolDef.serverName} offers it on ${toolDef.standIn.system}; on another system the same tool can take other arguments.`
  const refused = (message: string): ToolResult => ({
    content: [{ type: "input_text", text: message }],
    details: { serverId: toolDef.serverId, toolName: toolDef.name },
    isError: true,
  })

  return {
    kind: "outer_processor_tool",
    name: toolName,
    displayName: buildMcpToolDisplayName(toolDef),
    description:
      placed === undefined
        ? description
        : `${description}\n\n${MCP_PLACE_DESCRIPTION}`,
    effects: "mutating",
    inputSchema: {
      jsonSchema: placed ?? toolDef.inputSchema,
      parse(input) {
        return {
          success: true,
          data: unknownRecordFromValue(input),
        }
      },
    },
    async execute(params, attemptContext): Promise<ToolResult> {
      const toolCallId = attemptContext?.toolCallId
      const named = placed === undefined ? undefined : placeArguments(params)
      if (typeof named === "string") return refused(named)
      const given = named === undefined ? params : named.rest
      const fields = {
        serverId: toolDef.serverId,
        toolName: toolDef.name,
        arguments: given,
        toolCallId,
        runId: attemptContext?.runId || context.runId,
        threadId: attemptContext?.threadId || context.threadId,
        chatJid: attemptContext?.chatJid || context.chatJid,
        signal: attemptContext?.abort,
      }
      if (named !== undefined && callInPlace !== undefined) {
        const answered = await callInPlace({
          ...fields,
          place: named.place,
          modelToolName: toolName,
        })
        if (answered !== undefined) return answered
      }
      const call = () => context.callTool(fields)
      const runOnce = context.runOnce
      if (!toolDef.runsOnce || !toolCallId || !runOnce) return call()
      return runOnce({
        toolCallId,
        toolName,
        input: given,
        refused,
        run: call,
      })
    },
  }
}

function createMcpReadResourceTool(input: {
  readMcp: McpProxyReader
  resources: McpResourceDef[]
}) {
  const availableResources = input.resources
    .slice(0, 8)
    .map((resource) => `${resource.serverId}:${resource.uri}`)
    .join(", ")

  return tool({
    name: MCP_READ_RESOURCE_TOOL_NAME,
    displayName: "Read MCP Resource",
    description:
      input.resources.length > 0
        ? `Read a resource exposed by an MCP server. Available resources include: ${availableResources}`
        : "Read a resource exposed by an MCP server.",
    effects: "read_only",
    schema: Schema.Struct({
      serverId: Schema.optionalKey(
        Schema.String.annotate({
          description: "MCP server id that owns the resource",
        }),
      ),
      uri: Schema.optionalKey(
        Schema.String.annotate({
          description: "Exact MCP resource URI to read",
        }),
      ),
    }),
    async execute(params): Promise<ToolResult> {
      const serverId =
        typeof params.serverId === "string" ? params.serverId : ""
      const uri = typeof params.uri === "string" ? params.uri : ""
      if (!serverId || !uri) {
        return {
          content: [
            { type: "input_text", text: "serverId and uri are required." },
          ],
          details: {
            serverId,
            uri,
          },
          isError: true,
        }
      }

      const result = await readThroughHost(input.readMcp, {
        kind: "resource",
        serverId,
        uri,
      })

      return toResourceToolResult({
        serverId,
        uri,
        response: result,
      })
    },
  })
}

function createMcpGetPromptTool(input: {
  readMcp: McpProxyReader
  prompts: McpPromptDef[]
}) {
  const availablePrompts = input.prompts
    .slice(0, 8)
    .map((prompt) => `${prompt.serverId}:${prompt.name}`)
    .join(", ")

  return tool({
    name: MCP_GET_PROMPT_TOOL_NAME,
    displayName: "Get MCP Prompt",
    description:
      input.prompts.length > 0
        ? `Fetch a prompt template from an MCP server. Available prompts include: ${availablePrompts}`
        : "Fetch a prompt template from an MCP server.",
    effects: "read_only",
    schema: Schema.Struct({
      serverId: Schema.optionalKey(
        Schema.String.annotate({
          description: "MCP server id that owns the prompt",
        }),
      ),
      promptName: Schema.optionalKey(
        Schema.String.annotate({
          description: "Exact MCP prompt name to fetch",
        }),
      ),
      arguments: Schema.optionalKey(
        Schema.Record(Schema.String, Schema.Unknown).annotate({
          description: "Optional prompt arguments",
        }),
      ),
    }),
    async execute(params): Promise<ToolResult> {
      const serverId =
        typeof params.serverId === "string" ? params.serverId : ""
      const promptName =
        typeof params.promptName === "string" ? params.promptName : ""
      if (!serverId || !promptName) {
        return {
          content: [
            {
              type: "input_text",
              text: "serverId and promptName are required.",
            },
          ],
          details: {
            serverId,
            promptName,
          },
          isError: true,
        }
      }

      const args = stringRecordFromValue(params.arguments)

      const result = await readThroughHost(
        input.readMcp,
        args === undefined
          ? { kind: "prompt", serverId, promptName }
          : { kind: "prompt", serverId, promptName, arguments: args },
      )

      return toPromptToolResult({
        serverId,
        promptName,
        response: result,
      })
    },
  })
}

export function createMcpProxyTools(input: McpProxyToolsInput): Array<{
  serverId: string
  tool: ProcessorToolDefinition<any, ToolResult>
  mcpToolName?: string
}> {
  const toolDefs = input.toolDefinitions ?? []
  const resourceDefs = input.resourceDefinitions ?? []
  const promptDefs = input.promptDefinitions ?? []
  const readMcp = input.readMcp

  const tools: Array<{
    serverId: string
    tool: ProcessorToolDefinition<any, ToolResult>
    mcpToolName?: string
  }> = toolDefs.map((toolDef) => ({
    serverId: toolDef.serverId,
    mcpToolName: buildMcpToolName(toolDef.serverId, toolDef.name),
    tool: createMcpProxyTool(toolDef, {
      runId: input.runId,
      threadId: input.threadId,
      chatJid: input.chatJid,
      callTool: input.callTool,
      callInPlace: input.callInPlace,
      runOnce: input.runOnce,
    }),
  }))

  if (readMcp && resourceDefs.length > 0) {
    tools.push({
      serverId: "mcp_resources",
      tool: createMcpReadResourceTool({ readMcp, resources: resourceDefs }),
    })
  }

  if (readMcp && promptDefs.length > 0) {
    tools.push({
      serverId: "mcp_prompts",
      tool: createMcpGetPromptTool({ readMcp, prompts: promptDefs }),
    })
  }

  return tools
}
