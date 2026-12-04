import type {
  ProcessorToolDefinition,
  ProcessorToolInvocationContext,
  RuntimeToolContext,
} from "@outer/processor"
import { Cause, Effect, Exit, Schema } from "effect"

export const PluginAuthoringErrorCode = Schema.Literals([
  "invalid_settings",
  "invalid_json",
  "tool_execution_failed",
  "runtime_context_unavailable",
])
export type PluginAuthoringErrorCode = Schema.Schema.Type<
  typeof PluginAuthoringErrorCode
>

const UnknownRecord = Schema.Record(Schema.String, Schema.Unknown)
type PluginAuthoringDetails = Schema.Schema.Type<typeof UnknownRecord>
const PluginAuthoringBoundaryValueSchema = Schema.Unknown
type PluginAuthoringBoundaryValue = Schema.Schema.Type<
  typeof PluginAuthoringBoundaryValueSchema
>
const decodePluginAuthoringJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(PluginAuthoringBoundaryValueSchema),
)

export class PluginAuthoringError extends Schema.TaggedError<PluginAuthoringError>()(
  "PluginAuthoringError",
  {
    code: PluginAuthoringErrorCode,
    message: Schema.String,
    operation: Schema.String,
    pluginId: Schema.optional(Schema.String),
    details: Schema.optional(UnknownRecord),
    cause: Schema.optional(Schema.Unknown),
  },
) {}

export interface PluginAuthoringErrorInput {
  readonly code: PluginAuthoringErrorCode
  readonly message: string
  readonly operation: string
  readonly pluginId?: string
  readonly details?: PluginAuthoringDetails
  readonly cause?: PluginAuthoringBoundaryValue
}

export type PluginAuthoringResult<T> =
  | {
      readonly status: "success"
      readonly value: T
    }
  | {
      readonly status: "error"
      readonly error: {
        readonly code: PluginAuthoringErrorCode
        readonly message: string
        readonly operation: string
        readonly pluginId?: string
        readonly details?: PluginAuthoringDetails
      }
    }

export interface PluginAuthoringLogRecord {
  readonly level: "error"
  readonly code: PluginAuthoringErrorCode
  readonly message: string
  readonly operation: string
  readonly pluginId?: string
  readonly details?: PluginAuthoringDetails
}

export function pluginAuthoringError(
  input: PluginAuthoringErrorInput,
): PluginAuthoringError {
  return new PluginAuthoringError(input)
}

export function pluginAuthoringErrorToResult(
  error: PluginAuthoringError,
): PluginAuthoringResult<never> {
  const result: PluginAuthoringResult<never> = {
    status: "error",
    error: {
      code: error.code,
      message: error.message,
      operation: error.operation,
    },
  }
  if (error.pluginId) Object.assign(result.error, { pluginId: error.pluginId })
  if (error.details) Object.assign(result.error, { details: error.details })
  return result
}

export function pluginAuthoringErrorToLog(
  error: PluginAuthoringError,
): PluginAuthoringLogRecord {
  const record: PluginAuthoringLogRecord = {
    level: "error",
    code: error.code,
    message: error.message,
    operation: error.operation,
  }
  if (error.pluginId) Object.assign(record, { pluginId: error.pluginId })
  if (error.details) Object.assign(record, { details: error.details })
  return record
}

function runAuthoringEffect<T>(
  effect: Effect.Effect<T, PluginAuthoringError>,
): T {
  const exit = Effect.runSyncExit(effect)
  if (Exit.isSuccess(exit)) return exit.value
  throw Cause.squash(exit.cause)
}

export function parsePluginSettingsEffect<S extends Schema.Decoder<unknown>>(
  schema: S,
  settings: PluginAuthoringBoundaryValue,
  options: {
    readonly operation?: string
    readonly pluginId?: string
  } = {},
): Effect.Effect<S["Type"], PluginAuthoringError> {
  return Effect.try({
    try: () => Schema.decodeUnknownSync(schema)(settings ?? {}),
    catch: (cause) =>
      pluginAuthoringError({
        code: "invalid_settings",
        message: "Plugin settings did not match the expected schema.",
        operation: options.operation ?? "parsePluginSettings",
        ...(options.pluginId ? { pluginId: options.pluginId } : {}),
        cause,
      }),
  })
}

export function parsePluginSettings<S extends Schema.Decoder<unknown>>(
  schema: S,
  settings: PluginAuthoringBoundaryValue,
  options?: {
    readonly operation?: string
    readonly pluginId?: string
  },
): S["Type"] {
  return runAuthoringEffect(
    parsePluginSettingsEffect(schema, settings, options),
  )
}

export function parseJsonWithSchemaEffect<S extends Schema.Decoder<unknown>>(
  schema: S,
  rawJson: string,
  options: {
    readonly operation?: string
    readonly pluginId?: string
  } = {},
): Effect.Effect<S["Type"], PluginAuthoringError> {
  const operation = options.operation ?? "parseJsonWithSchema"
  return Effect.try({
    try: () => decodePluginAuthoringJson(rawJson),
    catch: (cause) =>
      pluginAuthoringError({
        code: "invalid_json",
        message: "Plugin JSON payload could not be parsed.",
        operation,
        ...(options.pluginId ? { pluginId: options.pluginId } : {}),
        cause,
      }),
  }).pipe(
    Effect.flatMap((parsed) =>
      Effect.try({
        try: () => Schema.decodeUnknownSync(schema)(parsed),
        catch: (cause) =>
          pluginAuthoringError({
            code: "invalid_json",
            message: "Plugin JSON payload did not match the expected schema.",
            operation,
            ...(options.pluginId ? { pluginId: options.pluginId } : {}),
            cause,
          }),
      }),
    ),
  )
}

export function parseJsonWithSchema<S extends Schema.Decoder<unknown>>(
  schema: S,
  rawJson: string,
  options?: {
    readonly operation?: string
    readonly pluginId?: string
  },
): S["Type"] {
  return runAuthoringEffect(parseJsonWithSchemaEffect(schema, rawJson, options))
}

export function createEmptyRuntimeToolContext(
  overrides: Partial<RuntimeToolContext> = {},
): RuntimeToolContext {
  return {
    chatJid: "",
    spaceSlug: "",
    ipcDir: "",
    ...overrides,
  }
}

export function runtimeToolContextFromInvocation(
  context: ProcessorToolInvocationContext,
  overrides: Partial<RuntimeToolContext> = {},
): RuntimeToolContext {
  return Object.assign(createEmptyRuntimeToolContext(), context, overrides)
}

export async function executeRuntimeTool<
  Args,
  Result,
  SchemaDefinition extends Schema.Top | undefined = Schema.Top,
>(
  toolDefinition: ProcessorToolDefinition<Args, Result, SchemaDefinition>,
  args: Args,
  context: ProcessorToolInvocationContext,
): Promise<Result> {
  return await Effect.runPromise(
    Effect.tryPromise({
      try: () => toolDefinition.execute(args, context),
      catch: (cause) =>
        pluginAuthoringError({
          code: "tool_execution_failed",
          message: `Runtime tool "${toolDefinition.name}" failed.`,
          operation: "executeRuntimeTool",
          details: { toolName: toolDefinition.name },
          cause,
        }),
    }),
  )
}
