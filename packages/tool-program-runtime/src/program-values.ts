import { StoredToolFileSchema } from "@outer/gate/contracts/task-files"
import { TOOL_PROGRAM_REFUSAL_PREFIX } from "@outer/services/execution-surface"
import { TOOL_RESULT_MAX_BYTES } from "@outer/services/tool"
import {
  type ToolExecutionCatalogEntry,
  type ToolExecutionJsonSchema,
  type ToolExecutionValue,
} from "@outer/services/execution-surface/runtime"
import {
  JsonSchema,
  Schema,
  SchemaRepresentation,
  Result,
  Option,
  Predicate,
} from "effect"

const storedImageRead = Schema.is(
  Schema.Struct({
    image: Schema.String,
    content: Schema.NonEmptyArray(StoredToolFileSchema),
  }),
)

const envelope = Schema.decodeUnknownOption(
  Schema.Struct({
    content: Schema.Array(Schema.Struct({ type: Schema.String })),
    details: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
  }),
)

const structuredRecord = Schema.decodeUnknownOption(
  Schema.Record(Schema.String, Schema.Json),
)

function hasNonTextContent(content: ReadonlyArray<{ readonly type: string }>) {
  return content.some(
    (item) => item.type !== "input_text" && item.type !== "text",
  )
}
const recorded = Schema.decodeUnknownOption(
  Schema.Struct({
    callableAddress: Schema.String,
    toolName: Schema.String,
    result: Schema.Json,
  }),
)
const document = Schema.decodeUnknownSync(
  Schema.Record(Schema.String, Schema.Json),
)
const checks = new WeakMap<
  ToolExecutionJsonSchema,
  (data: Schema.Json) => boolean
>()
function conforms(schema: ToolExecutionJsonSchema, value: Schema.Json) {
  let check = checks.get(schema)
  if (!check) {
    try {
      const decoded = SchemaRepresentation.fromJsonSchemaDocument(
        JsonSchema.fromSchemaDraft2020_12(document(schema)),
        { patterns: "apply" },
      )
      const validate = Schema.decodeUnknownResult(Schema.toType(decoded), {
        onExcessProperty: "error",
      })
      check = (data) => Result.isSuccess(validate(data))
    } catch {
      return false
    }
    checks.set(schema, check)
  }
  return check(value)
}

const TaskRefusalPayloadSchema = Schema.Struct({
  reason: Schema.Literals([
    "invalid_arguments",
    "processes_running",
    "nothing_merged",
    "refused",
  ]),
  explanation: Schema.String,
})

const refusedTaskChange = Schema.decodeUnknownOption(
  Schema.Struct({
    error: Schema.Struct({
      details: Schema.Struct({
        taskRefusal: TaskRefusalPayloadSchema,
      }),
    }),
  }),
)

const directTaskRefusal = Schema.decodeUnknownOption(
  Schema.Struct({
    taskRefusal: TaskRefusalPayloadSchema,
  }),
)

const explicitRefusalDetails = Schema.decodeUnknownOption(
  Schema.Struct({
    error: Schema.optional(
      Schema.Struct({
        code: Schema.optional(Schema.String),
        refused: Schema.optional(Schema.Boolean),
      }),
    ),
    refused: Schema.optional(Schema.Boolean),
    serverId: Schema.optional(Schema.String),
    toolName: Schema.optional(Schema.String),
    isError: Schema.optional(Schema.Boolean),
  }),
)

function boundedRefusalText(text: string) {
  return text.replace(/\s+/g, " ").trim().slice(0, 800)
}

export function taskRefusal(path: string, value: ToolExecutionValue) {
  if (value.ok || value.error.code !== "TOOL_ERROR") return undefined
  const nested = refusedTaskChange(value.error.details)
  const direct = Option.isSome(nested)
    ? Option.none()
    : directTaskRefusal(value.error.details)
  const taskRejection = Option.isSome(nested)
    ? nested.value.error.details.taskRefusal
    : Option.isSome(direct)
      ? direct.value.taskRefusal
      : undefined
  if (taskRejection !== undefined) {
    if (
      taskRejection.reason === "nothing_merged" &&
      path !== "tools.files.task"
    )
      return undefined
    return (
      boundedRefusalText(
        taskRejection.explanation.replace(TOOL_PROGRAM_REFUSAL_PREFIX, ""),
      ) || "Tool request was refused."
    )
  }
  if (TOOL_PROGRAM_REFUSAL_PREFIX.test(value.error.message)) {
    return (
      boundedRefusalText(
        value.error.message.replace(TOOL_PROGRAM_REFUSAL_PREFIX, ""),
      ) || "Tool request was refused."
    )
  }
  const details = explicitRefusalDetails(value.error.details)
  if (Option.isSome(details)) {
    const parsed = details.value
    const isCleanRefusal =
      parsed.refused === true ||
      parsed.error?.refused === true ||
      parsed.error?.code === "invalid_arguments" ||
      (parsed.isError === true &&
        typeof parsed.serverId === "string" &&
        typeof parsed.toolName === "string")
    if (isCleanRefusal) {
      return (
        boundedRefusalText(value.error.message) || "Tool request was refused."
      )
    }
  }
  return undefined
}

export function programValue(
  entry: ToolExecutionCatalogEntry,
  value: ToolExecutionValue,
  path: string,
  retainJob = false,
): ToolExecutionValue {
  if (!value.ok) {
    const explanation = taskRefusal(path, value)
    if (explanation === undefined) return value
    return TOOL_PROGRAM_REFUSAL_PREFIX.test(value.error.message)
      ? value
      : {
          ok: false,
          error: { ...value.error, message: "tool_refused: " + explanation },
        }
  }
  const parsed = envelope(value.data)
  if (Option.isNone(parsed)) return value
  const { content, details } = parsed.value
  const result = entry.program?.result
  const keepContent = retainJob || hasNonTextContent(content)
  if (!result) {
    if (entry.descriptor.source !== "mcp" || keepContent) return value
    const structured = structuredRecord(details?.structuredContent)
    return Option.isSome(structured)
      ? { ok: true, data: structured.value }
      : value
  }
  let data: Schema.Json | undefined
  if (result.field === "callable") {
    const output = recorded(details?.output)
    if (
      Option.isSome(output) &&
      output.value.callableAddress === entry.descriptor.callableAddress &&
      output.value.toolName === entry.program?.method
    )
      data = output.value.result
  } else {
    data =
      result.field === "structuredContent"
        ? details?.structuredContent
        : details
  }
  if (data === undefined || !conforms(result.schema, data)) {
    return {
      ok: false,
      error: {
        code: "invalid_result",
        retryable: false,
        message:
          "The operation returned a value outside its declared output schema. Check the completed operation before trying it again.",
      },
    }
  }
  if (
    path === "tools.files.task" &&
    result.field === "callable" &&
    storedImageRead(data)
  )
    return { ok: true, data }
  if (keepContent) return value
  return { ok: true, data }
}

export const oversizedResult = `tool_refused: This result exceeds the ${TOOL_RESULT_MAX_BYTES}-byte JSON limit. Request fewer items or smaller pages, or keep large output in a file. Check completed effects before retrying.`

const incompatibleResult =
  "tool_refused: The suspended program's older reader cannot receive this result intact. Check prior effects before starting a fresh program_run with smaller pages."

export function resultRefusal(encoded: string | undefined, oldReader: boolean) {
  if (encoded === undefined) return undefined
  if (Buffer.byteLength(encoded, "utf8") > TOOL_RESULT_MAX_BYTES)
    return oversizedResult
  if (oldReader && (encoded.length > 20_000 || /;base64,/iu.test(encoded))) {
    let incompatible = false
    JSON.parse(encoded, (_key, value: Schema.Json) => {
      if (
        Predicate.isString(value) &&
        (value.length > 20_000 || /data:[^,\s"']*;base64,/iu.test(value))
      )
        incompatible = true
      return value
    })
    if (incompatible) return incompatibleResult
  }
  return undefined
}

export function exactResult(encoded: string | undefined, oldReader: boolean) {
  const refusal = resultRefusal(encoded, oldReader)
  if (refusal) throw new Error(refusal)
  return encoded
}
