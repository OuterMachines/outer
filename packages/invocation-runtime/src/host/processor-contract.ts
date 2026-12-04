/* oxlint-disable typescript-eslint/no-unsafe-type-assertion, outer-anti-slop/require-safety-comment-for-type-assertion -- SAFETY: this module is the single admission boundary that decodes prepared Processor exports before presenting their concrete runtime contract. */
import {
  decodeProcessorModelContentOption,
  type ProcessorModelContent,
  type ProcessorToolDefinition,
  type ProcessorToolInputSchema,
  type ProcessorToolInvocationContext,
  toolFileReferencePath,
} from "@outer/processor"
import { resolveCoreToolPreflight } from "@outer/tools/core-preflight"
import { Option, Predicate, Schema } from "effect"
import { plainObjectSchema } from "../utils/records.js"
import type { AttemptToolDefinition } from "./invocation-session.js"

const decodeRecordOption = Schema.decodeUnknownOption(plainObjectSchema)
type PlainObject = Schema.Schema.Type<typeof plainObjectSchema>
type MutablePlainObject = {
  -readonly [Key in keyof PlainObject]: PlainObject[Key]
}
type DecodedDataUrl = { data: string; mime?: string }
type StructuredToolResult = {
  content: ProcessorModelContent[]
  details?: PlainObject
  isError?: boolean
  title?: string
}
type NormalizedProcessorToolResult = {
  content: ProcessorModelContent[]
  details: PlainObject
  isError?: boolean
  title?: string
}
type StoredImageReference = {
  readonly type: "input_image"
  readonly imageUrl: string
  readonly mime: string
}

type NormalizedPiToolResult = {
  content: Array<PiToolContent | StoredImageReference>
  details: PlainObject
  isError?: boolean
  title?: string
}

function readRecord(
  value: Parameters<typeof decodeRecordOption>[0],
): PlainObject | undefined {
  const result = decodeRecordOption(value)
  return Option.isSome(result) ? result.value : undefined
}

function pluginToolRuntimeContext(
  context: ProcessorToolInvocationContext,
): PlainObject | undefined {
  const runtimeContext: MutablePlainObject = {}
  if (context.runId !== undefined) runtimeContext.runId = context.runId
  if (context.taskId !== undefined) runtimeContext.taskId = context.taskId
  if (context.attemptId !== undefined)
    runtimeContext.attemptId = context.attemptId
  if (context.attemptId !== undefined)
    runtimeContext.attemptId = context.attemptId
  if (context.threadId !== undefined) runtimeContext.threadId = context.threadId
  if (context.processorSessionId !== undefined)
    runtimeContext.processorSessionId = context.processorSessionId
  if (context.spaceSlug !== undefined)
    runtimeContext.spaceSlug = context.spaceSlug
  if (context.chatJid !== undefined) runtimeContext.chatJid = context.chatJid
  if (context.workspacePrimaryDir !== undefined)
    runtimeContext.workspacePrimaryDir = context.workspacePrimaryDir
  if (context.mountedPaths !== undefined)
    runtimeContext.mountedPaths = context.mountedPaths
  if (context.hostHomeDirectory !== undefined)
    runtimeContext.hostHomeDirectory = context.hostHomeDirectory
  if (context.sandboxHomeDirectory !== undefined)
    runtimeContext.sandboxHomeDirectory = context.sandboxHomeDirectory
  if (context.place !== undefined) runtimeContext.place = context.place
  return Object.keys(runtimeContext).length > 0 ? runtimeContext : undefined
}

export function isProcessorToolDefinition(
  value: Parameters<typeof decodeRecordOption>[0],
): value is ProcessorToolDefinition {
  const record = readRecord(value)
  if (!record) return false

  return (
    record.kind === "outer_processor_tool" &&
    Predicate.isString(record.name) &&
    Predicate.isString(record.description) &&
    Predicate.isFunction(record.execute)
  )
}

const PiToolTextContentSchema = Schema.Struct({
  type: Schema.Literal("text"),
  text: Schema.String,
})

const PiToolImageContentSchema = Schema.Struct({
  type: Schema.Literal("image"),
  data: Schema.String,
  mimeType: Schema.String,
})

const PiToolContentSchema = Schema.Union([
  PiToolTextContentSchema,
  PiToolImageContentSchema,
])

type PiToolContent = Schema.Schema.Type<typeof PiToolContentSchema>
const decodePiToolContentOption =
  Schema.decodeUnknownOption(PiToolContentSchema)
const PrimitiveTextToolResultSchema = Schema.Union([
  Schema.String,
  Schema.Finite,
  Schema.Boolean,
])
const decodePrimitiveTextToolResultOption = Schema.decodeUnknownOption(
  PrimitiveTextToolResultSchema,
)

function decodeDataUrl(url: string): DecodedDataUrl | undefined {
  const match = url.match(/^data:([^,]*?),(.*)$/s)
  if (!match) return undefined

  const [, header = "", body = ""] = match
  const [mime] = header.split(";")
  if (header.includes(";base64")) {
    const decoded: DecodedDataUrl = { data: body }
    if (mime) decoded.mime = mime
    return decoded
  }

  const decoded: DecodedDataUrl = {
    data: Buffer.from(decodeURIComponent(body), "utf8").toString("base64"),
  }
  if (mime) decoded.mime = mime
  return decoded
}

function decodeStructuredToolResult(
  value: Parameters<typeof decodeRecordOption>[0],
): StructuredToolResult | undefined {
  const record = readRecord(value)
  if (!record || !Array.isArray(record.content)) {
    return undefined
  }

  const content: ProcessorModelContent[] = []
  for (const entry of record.content) {
    const decoded = decodeProcessorModelContentOption(entry)
    if (Option.isNone(decoded)) return undefined
    content.push(decoded.value)
  }

  const decoded: StructuredToolResult = { content }
  const details = readRecord(record.details)
  if (details) decoded.details = details
  if (Predicate.isBoolean(record.isError)) decoded.isError = record.isError
  if (Predicate.isString(record.title)) decoded.title = record.title
  return decoded
}

function toPiToolContent(
  content: ProcessorModelContent,
): PiToolContent | StoredImageReference {
  if (content.type === "input_text") {
    return {
      type: "text",
      text: content.text,
    }
  }

  if (content.type === "input_image") {
    if (toolFileReferencePath(content.imageUrl) !== undefined)
      return {
        type: "input_image",
        imageUrl: content.imageUrl,
        mime: content.mime,
      }
    const image = decodeDataUrl(content.imageUrl)
    if (!image)
      return {
        type: "text",
        text: `The image at ${content.imageUrl.slice(0, 200)} was not shown: a model is shown only images a tool returns with its result.`,
      }
    return {
      type: "image",
      data: image.data,
      mimeType: content.mime || image.mime || "image/png",
    }
  }

  const _exhaustive: never = content
  void _exhaustive
  throw new Error("Unsupported tool result content type.")
}

function piToolContentToProcessorModelContent(
  content: PiToolContent,
): ProcessorModelContent {
  if (content.type === "text") {
    return {
      type: "input_text",
      text: content.text,
    }
  }

  return {
    type: "input_image",
    imageUrl: `data:${content.mimeType};base64,${content.data}`,
    mime: content.mimeType,
    detail: "auto",
  }
}

export function normalizePiExecutionResult(result: unknown) {
  const record = Schema.decodeUnknownOption(plainObjectSchema)(result).pipe(
    Option.getOrUndefined,
  )
  if (!record || !Array.isArray(record.content)) {
    throw new Error("Pi tool results must return structured content.")
  }

  const content: ProcessorModelContent[] = []
  for (const entry of record.content) {
    const decoded = decodePiToolContentOption(entry)
    if (Option.isNone(decoded)) {
      throw new Error("Pi tool result content must be text or image content.")
    }
    content.push(piToolContentToProcessorModelContent(decoded.value))
  }

  const normalized: NormalizedProcessorToolResult = {
    content,
    details: readRecord(record.details) || {},
  }
  if (Predicate.isBoolean(record.isError)) normalized.isError = record.isError
  if (Predicate.isString(record.title)) normalized.title = record.title
  return normalized
}

function toPiExecutionResult(
  result: Parameters<typeof decodePrimitiveTextToolResultOption>[0],
) {
  const primitive = decodePrimitiveTextToolResultOption(result)
  if (Option.isSome(primitive)) {
    return {
      content: [{ type: "text" as const, text: String(primitive.value) }],
      details: {},
    }
  }

  const structured = decodeStructuredToolResult(result)
  if (!structured) {
    throw new Error(
      "Processor tool results must return structured model content.",
    )
  }

  const details: MutablePlainObject = { ...structured.details }
  const title =
    Predicate.isString(structured.title) && structured.title.trim().length > 0
      ? structured.title.trim()
      : undefined

  if (title && !Predicate.isString(details.title)) {
    details.title = title
  }

  const normalized: NormalizedPiToolResult = {
    content: structured.content.map(toPiToolContent),
    details,
  }
  if (title) normalized.title = title
  if (structured.isError !== undefined) normalized.isError = structured.isError
  return normalized
}

function isProcessorToolInputSchema(
  value: Parameters<typeof decodeRecordOption>[0],
): value is ProcessorToolInputSchema {
  const record = readRecord(value)
  return (
    record !== undefined &&
    Boolean(readRecord(record.jsonSchema)) &&
    Predicate.isFunction(record.parse)
  )
}

function normalizeModelToolParametersSchema(schema: PlainObject): PlainObject {
  if (schema.type === "object") {
    return {
      ...schema,
      properties: readRecord(schema.properties) || {},
    }
  }

  return {
    type: "object",
    properties: {},
    additionalProperties: false,
  }
}

function toToolParametersSchema(tool: ProcessorToolDefinition): PlainObject {
  const inputSchema = tool.inputSchema

  if (isProcessorToolInputSchema(inputSchema)) {
    return normalizeModelToolParametersSchema(inputSchema.jsonSchema)
  }

  return {
    type: "object",
    properties: {},
    additionalProperties: true,
  }
}

type PiToolWithMetadata = AttemptToolDefinition & {
  outerAccessHints?: ProcessorToolDefinition["accessHints"]
  outerEffects?: ProcessorToolDefinition["effects"]
  outerPreflight?: ProcessorToolDefinition["preflight"]
}

export interface ProcessorToolInvocationContextFactoryInput {
  toolCallId: string
  signal?: AbortSignal
}

export type ProcessorToolInvocationContextFactory = (
  input: ProcessorToolInvocationContextFactoryInput,
) => ProcessorToolInvocationContext

export function adaptPiToolToProcessorTool(
  toolDefinition: AttemptToolDefinition,
): ProcessorToolDefinition {
  const annotated = toolDefinition as PiToolWithMetadata
  const parameters =
    annotated.parameters && Predicate.isObject(annotated.parameters)
      ? normalizeModelToolParametersSchema(annotated.parameters)
      : {
          type: "object",
          properties: {},
          additionalProperties: true,
        }

  return {
    kind: "outer_processor_tool",
    name: annotated.name,
    description: annotated.description || annotated.label || annotated.name,
    inputSchema: {
      jsonSchema: parameters,
      parse(input: unknown) {
        const args = Schema.decodeUnknownOption(plainObjectSchema)(input).pipe(
          Option.getOrUndefined,
        )
        if (!args) {
          return {
            success: false,
            issues: ["Tool input must be an object."],
          }
        }
        return {
          success: true,
          data: args,
        }
      },
    },
    effects: annotated.outerEffects,
    accessHints: annotated.outerAccessHints,
    preflight:
      annotated.outerPreflight ||
      resolveCoreToolPreflight(annotated.name, annotated.outerAccessHints),
    async execute(args, context) {
      if (!annotated.execute) {
        return {
          content: [
            {
              type: "input_text" as const,
              text: `Tool ${annotated.name} is not executable.`,
            },
          ],
          details: {},
          isError: true,
        }
      }

      const result = await annotated.execute(
        context.toolCallId,
        args,
        context.abort,
        pluginToolRuntimeContext(context),
      )
      return normalizePiExecutionResult(result)
    },
  } satisfies ProcessorToolDefinition
}

export function adaptProcessorToolToPiTool(
  tool: ProcessorToolDefinition,
  input?: {
    createAttemptContext?: ProcessorToolInvocationContextFactory
  },
): AttemptToolDefinition {
  const adaptedTool: AttemptToolDefinition & {
    outerAccessHints?: ProcessorToolDefinition["accessHints"]
    outerEffects?: ProcessorToolDefinition["effects"]
    outerPreflight?: ProcessorToolDefinition["preflight"]
  } = {
    name: tool.name,
    label:
      typeof tool.displayName === "string" && tool.displayName.trim()
        ? tool.displayName.trim()
        : tool.name,
    description: tool.description,
    parameters: toToolParametersSchema(tool) as any,
    execute: async (
      toolCallId: string,
      params: Parameters<NonNullable<AttemptToolDefinition["execute"]>>[1],
      signal?: AbortSignal,
    ) => {
      const inputSchema = tool.inputSchema

      if (isProcessorToolInputSchema(inputSchema)) {
        const parsed = inputSchema.parse(params)
        if (!parsed.success) {
          const message = parsed.issues.join(", ") || "Invalid tool input"
          return {
            content: [{ type: "text" as const, text: message }],
            details: {},
            isError: true,
          }
        }

        const executionContext = input?.createAttemptContext?.({
          toolCallId,
          signal,
        }) || {
          abort: signal || new AbortController().signal,
          toolCallId,
        }
        const result = await tool.execute(parsed.data, {
          ...executionContext,
        })
        return toPiExecutionResult(result)
      }

      const executionContext = input?.createAttemptContext?.({
        toolCallId,
        signal,
      }) || {
        abort: signal || new AbortController().signal,
        toolCallId,
      }
      const args = readRecord(params) ?? {}
      const result = await tool.execute(args, {
        ...executionContext,
      })
      return toPiExecutionResult(result)
    },
  }

  if (tool.accessHints && tool.accessHints.length > 0) {
    adaptedTool.outerAccessHints = tool.accessHints
  }
  if (tool.effects) {
    adaptedTool.outerEffects = tool.effects
  }
  if (tool.preflight) {
    // oxlint-disable-next-line typescript-eslint/unbound-method -- The Processor tool definition owns a context-free preflight callback, and the adapted registry preserves it verbatim.
    adaptedTool.outerPreflight = tool.preflight
  }

  return adaptedTool
}
