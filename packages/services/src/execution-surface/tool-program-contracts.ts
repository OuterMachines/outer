import { ProgramActivitySchema } from "@outer/gate/contracts/program-activity"
import { redactCredentialTextForModel } from "@outer/utils/credential-text"
import { Data, Effect, Context as EffectContext, Schema } from "effect"

export const TOOL_PROGRAM_LIFECYCLE_OBSERVER_SCHEMA_VERSION =
  "tool-program-lifecycle-observer.v1" as const

const NonEmptyTrimmedString = Schema.Trim.check(Schema.isMinLength(1))
const NonNegativeFiniteNumber = Schema.Number.check(
  Schema.isFinite(),
  Schema.isGreaterThanOrEqualTo(0),
)
const NonNegativeInteger = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
const PositiveInteger = Schema.Int.check(Schema.isGreaterThan(0))
const Timestamp = NonEmptyTrimmedString

export const ToolProgramBudget = Schema.Struct({
  maxToolCalls: Schema.optionalKey(NonNegativeInteger),
  timeoutMs: Schema.optionalKey(PositiveInteger),
}).check(
  Schema.makeFilter((budget) =>
    budget.maxToolCalls !== undefined || budget.timeoutMs !== undefined
      ? undefined
      : "A program budget needs a call or active-time limit.",
  ),
)
export type ToolProgramBudget = typeof ToolProgramBudget.Type

export const ToolProgramRuntimeRunnerConfig = Schema.Struct({
  programBudget: Schema.optionalKey(ToolProgramBudget),
  initialYieldMs: Schema.optional(NonNegativeInteger),
  timeoutMs: Schema.optional(PositiveInteger),
  pauseLeaseMs: Schema.optional(PositiveInteger),
  memoryLimitBytes: Schema.optional(PositiveInteger),
  maxStackSizeBytes: Schema.optional(PositiveInteger),
  maxToolCalls: Schema.optional(NonNegativeInteger),
  maxConcurrentToolCalls: Schema.optional(PositiveInteger),
  maxLiveExecutions: Schema.optional(PositiveInteger),
  maxOutputBytes: Schema.optional(PositiveInteger),
  maxOutputTokens: Schema.optional(PositiveInteger),
  inlineCatalogTokenBudget: Schema.optional(NonNegativeInteger),
})
export type ToolProgramRuntimeRunnerConfig = Schema.Schema.Type<
  typeof ToolProgramRuntimeRunnerConfig
>

export const TaskValueKey = Schema.String.check(Schema.isMinLength(1))

export const TaskValueRequest = Schema.Union([
  Schema.Struct({ operation: Schema.Literal("keys") }),
  Schema.Struct({ operation: Schema.Literal("load"), key: TaskValueKey }),
  Schema.Struct({
    operation: Schema.Literal("store"),
    key: TaskValueKey,
    value: Schema.Json,
  }),
])
export type TaskValueRequest = Schema.Schema.Type<typeof TaskValueRequest>

export const TaskValueResult = Schema.Union([
  Schema.Struct({
    operation: Schema.Literal("keys"),
    keys: Schema.Array(TaskValueKey),
  }),
  Schema.Struct({
    operation: Schema.Literal("load"),
    key: TaskValueKey,
    found: Schema.Boolean,
    value: Schema.optional(Schema.Json),
  }),
  Schema.Struct({ operation: Schema.Literal("store"), key: TaskValueKey }),
])
export type TaskValueResult = Schema.Schema.Type<typeof TaskValueResult>

export const ProgramReplayOutcome = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("value"),
    value: Schema.optional(Schema.Json),
  }),
  Schema.Struct({
    kind: Schema.Literal("threw"),
    message: Schema.String,
    denied: Schema.Boolean,
  }),
])
export type ProgramReplayOutcome = Schema.Schema.Type<
  typeof ProgramReplayOutcome
>

export const ProgramReplayCall = Schema.Struct({
  index: PositiveInteger,
  path: Schema.String,
  inputDigest: Schema.String,
  readings: Schema.Array(Schema.Finite),
  outcome: Schema.optional(ProgramReplayOutcome),
})
export type ProgramReplayCall = Schema.Schema.Type<typeof ProgramReplayCall>

export const ProgramReplayInFlightCall = Schema.Struct({
  callId: PositiveInteger,
  callIndex: PositiveInteger,
  operationId: NonEmptyTrimmedString,
  bridgeKind: Schema.Literals(["tool", "registered_bridge"]),
  path: Schema.String,
  observation: Schema.Literals(["unobserved", "observed", "handled"]),
  input: Schema.optional(Schema.Json),
})
export type ProgramReplayInFlightCall = Schema.Schema.Type<
  typeof ProgramReplayInFlightCall
>

export const ProgramEffectItem = Schema.Struct({
  operationId: Schema.String.check(
    Schema.isPattern(/^operation:[1-9][0-9]{0,15}$/u),
  ),
  name: Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9_.:-]{1,160}$/u)),
  receiptId: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u)),
  ),
})
export type ProgramEffectItem = typeof ProgramEffectItem.Type

const receiptList = Schema.Array(ProgramEffectItem).check(
  Schema.isMaxLength(32),
)
export const ProgramEffectHistory = Schema.Struct({
  completed: receiptList,
  unconfirmed: receiptList,
  omittedCompleted: NonNegativeInteger,
  omittedUnconfirmed: NonNegativeInteger,
})
export type ProgramEffectHistory = typeof ProgramEffectHistory.Type

const programFile = Schema.NonEmptyString.check(Schema.isMaxLength(4096))
const toolAlias = Schema.NonEmptyString.check(Schema.isMaxLength(2048))
export const ProgramReplayCapture = Schema.Struct({
  version: Schema.Literal("outer.program-restore.v1"),
  executionId: Schema.optionalKey(
    Schema.String.check(
      Schema.isPattern(
        /^program_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
      ),
    ),
  ),
  scope: Schema.optionalKey(
    Schema.NonEmptyString.check(Schema.isMaxLength(16384)),
  ),
  host: Schema.Literals(["outer.runtime.v1", "outer.places.v1"]),
  entry: programFile,
  files: Schema.Record(programFile, Schema.String).check(
    Schema.makeFilter((files) =>
      Object.keys(files).length <= 16 &&
      Object.values(files).reduce(
        (total, source) => total + new TextEncoder().encode(source).byteLength,
        0,
      ) <= 262144
        ? undefined
        : "The captured program graph exceeds its limits.",
    ),
  ),
  compiler: Schema.NonEmptyString.check(Schema.isMaxLength(96)),
  input: Schema.optionalKey(Schema.Json),
  aliases: Schema.Array(
    Schema.Struct({ path: toolAlias, address: toolAlias }),
  ).check(Schema.isMaxLength(4096)),
  effects: ProgramEffectHistory,
})
export type ProgramReplayCapture = typeof ProgramReplayCapture.Type

export const ProgramReplaySnapshot = Schema.Struct({
  frozen: Schema.optionalKey(ProgramReplayCapture),
  format: Schema.Literal("cryo-v1"),
  wasmSha256: NonEmptyTrimmedString,
  sourceSha256: NonEmptyTrimmedString,
  bytesBase64: NonEmptyTrimmedString,
  nextRuntimeToolCallIndex: PositiveInteger,
  nextOperationIndex: PositiveInteger,
  nextTimerId: PositiveInteger,
  admittedToolCalls: NonNegativeInteger,
  activeTimeMs: NonNegativeInteger,
  logs: Schema.Array(Schema.String),
  inFlightCalls: Schema.Array(ProgramReplayInFlightCall),
})
export type ProgramReplaySnapshot = Schema.Schema.Type<
  typeof ProgramReplaySnapshot
>

export const ProgramReplayRequest = Schema.Union([
  Schema.Struct({
    operation: Schema.Literal("open"),
    controllerToolCallId: NonEmptyTrimmedString,
  }),
  Schema.Struct({
    operation: Schema.Literal("intend"),
    controllerToolCallId: NonEmptyTrimmedString,
    call: ProgramReplayCall,
  }),
  Schema.Struct({
    operation: Schema.Literal("settle"),
    controllerToolCallId: NonEmptyTrimmedString,
    index: PositiveInteger,
    outcome: ProgramReplayOutcome,
  }),
  Schema.Struct({
    operation: Schema.Literal("checkpoint"),
    controllerToolCallId: NonEmptyTrimmedString,
    snapshot: ProgramReplaySnapshot,
  }),
])
export type ProgramReplayRequest = Schema.Schema.Type<
  typeof ProgramReplayRequest
>

export const ProgramReplayResult = Schema.Union([
  Schema.Struct({
    operation: Schema.Literal("open"),
    recording: Schema.Literal(false),
  }),
  Schema.Struct({
    operation: Schema.Literal("open"),
    recording: Schema.Literal(true),
    calls: Schema.Array(ProgramReplayCall),
    values: Schema.optional(Schema.Record(TaskValueKey, Schema.Json)),
    snapshot: Schema.optional(ProgramReplaySnapshot),
  }),
  Schema.Struct({ operation: Schema.Literal("intend") }),
  Schema.Struct({ operation: Schema.Literal("settle") }),
  Schema.Struct({ operation: Schema.Literal("checkpoint") }),
])
export type ProgramReplayResult = Schema.Schema.Type<typeof ProgramReplayResult>

export const TOOL_PROGRAM_MAX_DATA_DEPTH = 32
export const TOOL_PROGRAM_BLOCKED_DATA_MEMBERS = [
  "__proto__",
  "prototype",
  "constructor",
] as const
const ToolProgramBlockedDataMemberSet = new Set<string>(
  TOOL_PROGRAM_BLOCKED_DATA_MEMBERS,
)

type ToolProgramBridgeValue = Schema.Schema.Type<typeof Schema.Unknown>

function optionalProperties<TProperties extends object>(
  include: boolean,
  properties: TProperties,
): Partial<TProperties> {
  return include ? properties : {}
}

export type ToolProgramPlainData =
  | null
  | boolean
  | number
  | string
  | ReadonlyArray<ToolProgramPlainData>
  | { readonly [key: string]: ToolProgramPlainData }

export const ToolProgramDataBoundaryMode = Schema.Literals([
  "inbound_argument",
  "outbound_result",
  "pause_payload",
  "console_display",
])
export type ToolProgramDataBoundaryMode = Schema.Schema.Type<
  typeof ToolProgramDataBoundaryMode
>

export const ToolProgramDataFailureCode = Schema.Literals([
  "nested_undefined",
  "array_hole",
  "non_finite_number",
  "bigint_not_data",
  "symbol_not_data",
  "function_not_data",
  "promise_not_data",
  "cyclic_data",
  "accessor_not_data",
  "non_plain_prototype",
  "blocked_member",
  "depth_exceeded",
  "unsupported_value",
])
export type ToolProgramDataFailureCode = Schema.Schema.Type<
  typeof ToolProgramDataFailureCode
>

export const ToolProgramDataFailure = Schema.Struct({
  code: ToolProgramDataFailureCode,
  path: NonEmptyTrimmedString,
  message: NonEmptyTrimmedString,
  depth: Schema.optional(NonNegativeFiniteNumber),
})
export type ToolProgramDataFailure = Schema.Schema.Type<
  typeof ToolProgramDataFailure
>

function dataFailure(input: {
  readonly code: ToolProgramDataFailureCode
  readonly path: string
  readonly message: string
  readonly depth?: number
}): ToolProgramDataFailure {
  return {
    code: input.code,
    path: input.path,
    message: input.message,
    ...(input.depth === undefined ? {} : { depth: input.depth }),
  }
}

function childDataPath(parent: string, key: string) {
  return /^[A-Za-z_$][\w$]*$/.test(key)
    ? `${parent}.${key}`
    : `${parent}[${JSON.stringify(key)}]`
}

export type ToolProgramPlainDataCopyResult =
  | {
      readonly ok: true
      readonly value: ToolProgramPlainData | undefined
    }
  | {
      readonly ok: false
      readonly failure: ToolProgramDataFailure
    }

type ToolProgramDataCopyFrame =
  | {
      readonly kind: "visit"
      readonly value: unknown
      readonly path: string
      readonly depth: number
      readonly topLevel: true
      readonly assign: (value: ToolProgramPlainData | undefined) => void
    }
  | {
      readonly kind: "visit"
      readonly value: unknown
      readonly path: string
      readonly depth: number
      readonly topLevel: false
      readonly assign: (value: ToolProgramPlainData) => void
    }
  | {
      readonly kind: "leave"
      readonly value: object
    }

function copyFailure(
  failure: ToolProgramDataFailure,
): ToolProgramPlainDataCopyResult {
  return { ok: false, failure }
}

export function copyToolProgramPlainData(input: {
  readonly value: unknown
  readonly mode: ToolProgramDataBoundaryMode
  readonly maxDepth?: number
}): ToolProgramPlainDataCopyResult {
  const maxDepth = input.maxDepth ?? TOOL_PROGRAM_MAX_DATA_DEPTH
  const ancestors = new WeakSet<object>()
  let copied: ToolProgramPlainData | undefined
  const frames: ToolProgramDataCopyFrame[] = [
    {
      kind: "visit",
      value: input.value,
      path: "$",
      depth: 0,
      topLevel: true,
      assign: (value) => {
        copied = value
      },
    },
  ]

  while (frames.length > 0) {
    const frame = frames.pop()!
    if (frame.kind === "leave") {
      ancestors.delete(frame.value)
      continue
    }
    const { value, path, depth, topLevel, assign } = frame
    if (depth > maxDepth) {
      return copyFailure(
        dataFailure({
          code: "depth_exceeded",
          path,
          depth,
          message: `Tool Program data exceeds the maximum depth of ${maxDepth}.`,
        }),
      )
    }
    if (value === undefined) {
      if (topLevel && input.mode === "inbound_argument") {
        assign(undefined)
        continue
      }
      if (topLevel && input.mode === "outbound_result") {
        assign(null)
        continue
      }
      return copyFailure(
        dataFailure({
          code: "nested_undefined",
          path,
          message: "Undefined is allowed only as an absent top-level argument.",
        }),
      )
    }
    if (
      value === null ||
      typeof value === "boolean" ||
      typeof value === "string"
    ) {
      assign(value)
      continue
    }
    if (typeof value === "number") {
      if (!Number.isFinite(value)) {
        return copyFailure(
          dataFailure({
            code: "non_finite_number",
            path,
            message: "Tool Program data numbers must be finite.",
          }),
        )
      }
      assign(value)
      continue
    }
    if (typeof value === "bigint") {
      return copyFailure(
        dataFailure({
          code: "bigint_not_data",
          path,
          message: "Bigint values are not Tool Program plain data.",
        }),
      )
    }
    if (typeof value === "symbol") {
      return copyFailure(
        dataFailure({
          code: "symbol_not_data",
          path,
          message: "Symbol values are not Tool Program plain data.",
        }),
      )
    }
    if (typeof value === "function") {
      return copyFailure(
        dataFailure({
          code: "function_not_data",
          path,
          message: "Functions are not Tool Program plain data.",
        }),
      )
    }
    if (typeof value !== "object") {
      return copyFailure(
        dataFailure({
          code: "unsupported_value",
          path,
          message: "The value is not Tool Program plain data.",
        }),
      )
    }

    if (ancestors.has(value)) {
      return copyFailure(
        dataFailure({
          code: "cyclic_data",
          path,
          message: "Tool Program data cannot contain cycles.",
        }),
      )
    }

    let prototype: object | null
    let descriptors: Record<PropertyKey, PropertyDescriptor>
    try {
      prototype = Object.getPrototypeOf(value)
      // SAFETY: Reflect.ownKeys below handles every PropertyKey returned by
      // the descriptor table, including symbols omitted by the lib typing.
      descriptors = Object.getOwnPropertyDescriptors(value) as Record<
        PropertyKey,
        PropertyDescriptor
      >
    } catch {
      return copyFailure(
        dataFailure({
          code: "unsupported_value",
          path,
          message: "The value cannot be inspected as Tool Program plain data.",
        }),
      )
    }

    if (value instanceof Promise) {
      return copyFailure(
        dataFailure({
          code: "promise_not_data",
          path,
          message: "Promises and thenables are not Tool Program plain data.",
        }),
      )
    }

    if (Array.isArray(value)) {
      if (prototype !== Array.prototype) {
        return copyFailure(
          dataFailure({
            code: "non_plain_prototype",
            path,
            message: "Arrays must use the ordinary Array prototype.",
          }),
        )
      }
      const output: ToolProgramPlainData[] = []
      assign(output)
      ancestors.add(value)
      frames.push({ kind: "leave", value })
      for (const key of Reflect.ownKeys(descriptors)) {
        if (typeof key === "symbol") {
          return copyFailure(
            dataFailure({
              code: "symbol_not_data",
              path: `${path}[symbol]`,
              message: "Symbol members are not Tool Program plain data.",
            }),
          )
        }
        if (key === "length" || /^(?:0|[1-9]\d*)$/.test(key)) continue
        return copyFailure(
          dataFailure({
            code: ToolProgramBlockedDataMemberSet.has(key)
              ? "blocked_member"
              : "unsupported_value",
            path: childDataPath(path, key),
            message: "Arrays cannot carry named Tool Program data members.",
          }),
        )
      }
      for (let index = value.length - 1; index >= 0; index -= 1) {
        const descriptor = descriptors[String(index)]
        const itemPath = `${path}[${index}]`
        if (!descriptor) {
          return copyFailure(
            dataFailure({
              code: "array_hole",
              path: itemPath,
              message: "Sparse arrays are not Tool Program plain data.",
            }),
          )
        }
        if (descriptor.get || descriptor.set) {
          return copyFailure(
            dataFailure({
              code: "accessor_not_data",
              path: itemPath,
              message: "Accessors are not Tool Program plain data.",
            }),
          )
        }
        frames.push({
          kind: "visit",
          value: descriptor.value,
          path: itemPath,
          depth: depth + 1,
          topLevel: false,
          assign: (member) => {
            output[index] = member
          },
        })
      }
      continue
    }

    if (prototype !== Object.prototype && prototype !== null) {
      return copyFailure(
        dataFailure({
          code: "non_plain_prototype",
          path,
          message: "Tool Program records must use a plain or null prototype.",
        }),
      )
    }

    const thenDescriptor = descriptors.then
    if (
      thenDescriptor &&
      !thenDescriptor.get &&
      !thenDescriptor.set &&
      typeof thenDescriptor.value === "function"
    ) {
      return copyFailure(
        dataFailure({
          code: "promise_not_data",
          path,
          message: "Promises and thenables are not Tool Program plain data.",
        }),
      )
    }

    const output: Record<string, ToolProgramPlainData> = Object.create(null)
    assign(output)
    ancestors.add(value)
    frames.push({ kind: "leave", value })
    const entries = Reflect.ownKeys(descriptors)
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const key = entries[index]!
      if (typeof key === "symbol") {
        return copyFailure(
          dataFailure({
            code: "symbol_not_data",
            path: `${path}[symbol]`,
            message: "Symbol members are not Tool Program plain data.",
          }),
        )
      }
      const descriptor = descriptors[key]!
      const memberPath = childDataPath(path, key)
      if (ToolProgramBlockedDataMemberSet.has(key)) {
        return copyFailure(
          dataFailure({
            code: "blocked_member",
            path: memberPath,
            message: `The member ${JSON.stringify(key)} is blocked.`,
          }),
        )
      }
      if (descriptor.get || descriptor.set) {
        return copyFailure(
          dataFailure({
            code: "accessor_not_data",
            path: memberPath,
            message: "Accessors are not Tool Program plain data.",
          }),
        )
      }
      if (input.mode === "inbound_argument" && descriptor.value === undefined) {
        continue
      }
      frames.push({
        kind: "visit",
        value: descriptor.value,
        path: memberPath,
        depth: depth + 1,
        topLevel: false,
        assign: (member) => {
          output[key] = member
        },
      })
    }
  }

  return { ok: true, value: copied }
}

export function inspectToolProgramPlainData(input: {
  readonly value: unknown
  readonly mode: ToolProgramDataBoundaryMode
  readonly maxDepth?: number
}): ToolProgramDataFailure | undefined {
  const result = copyToolProgramPlainData(input)
  if (!result.ok) {
    return result.failure
  }
  return undefined
}

export function toolProgramPlainDataSchema(mode: ToolProgramDataBoundaryMode) {
  return Schema.Unknown.check(
    Schema.makeFilter((value) => {
      const failure = inspectToolProgramPlainData({ value, mode })
      return failure
        ? `${failure.code} at ${failure.path}: ${failure.message}`
        : undefined
    }),
  )
}

export const ToolProgramPlainData =
  toolProgramPlainDataSchema("outbound_result")

export const ToolProgramPublicDiagnosticKind = Schema.Literals([
  "parse_error",
  "unsupported_syntax",
  "invalid_data_value",
  "unknown_tool",
  "invalid_tool_input",
  "invalid_tool_output",
  "tool_refusal",
  "tool_defect",
  "permission_denied",
  "host_pause_expired",
  "timeout_exceeded",
  "resource_limit_exceeded",
  "cancelled",
  "execution_lost",
  "script_error",
  "internal_error",
])
export type ToolProgramPublicDiagnosticKind = Schema.Schema.Type<
  typeof ToolProgramPublicDiagnosticKind
>

export const ToolProgramSourceLocation = Schema.Struct({
  source: Schema.optional(NonEmptyTrimmedString),
  line: PositiveInteger,
  column: PositiveInteger,
})
export type ToolProgramSourceLocation = Schema.Schema.Type<
  typeof ToolProgramSourceLocation
>

export const ToolProgramPublicDiagnostic = Schema.Struct({
  kind: ToolProgramPublicDiagnosticKind,
  code: NonEmptyTrimmedString,
  message: NonEmptyTrimmedString,
  sourceLocation: Schema.optional(ToolProgramSourceLocation),
  suggestions: Schema.optional(Schema.Array(NonEmptyTrimmedString)),
  retryable: Schema.Boolean,
  correlationId: Schema.optional(NonEmptyTrimmedString),
})
export type ToolProgramPublicDiagnostic = Schema.Schema.Type<
  typeof ToolProgramPublicDiagnostic
>

export const ToolProgramFailureSource = Schema.Literals([
  "typescript_parse",
  "quickjs_parse",
  "unsupported_syntax",
  "boundary",
  "unknown_tool",
  "invalid_tool_input",
  "invalid_tool_output",
  "tool_refusal",
  "tool_defect",
  "unhandled_tool_rejection",
  "permission_denied",
  "host_pause_expired",
  "tool_call_limit",
  "timeout",
  "cancelled",
  "execution_lost",
  "script_error",
  "internal",
])
export type ToolProgramFailureSource = Schema.Schema.Type<
  typeof ToolProgramFailureSource
>

export const TOOL_PROGRAM_REFUSAL_PREFIX =
  /^(?:read|run|write|tool|image)_refused: /u

const TOOL_PROGRAM_FAILURE_DIAGNOSTICS = {
  typescript_parse: {
    kind: "parse_error",
    code: "TOOL_PROGRAM_TYPESCRIPT_PARSE_FAILED",
    message: "Tool Program TypeScript could not be parsed.",
    retryable: false,
  },
  quickjs_parse: {
    kind: "parse_error",
    code: "TOOL_PROGRAM_JAVASCRIPT_PARSE_FAILED",
    message: "Tool Program JavaScript could not be parsed.",
    retryable: false,
  },
  unsupported_syntax: {
    kind: "unsupported_syntax",
    code: "TOOL_PROGRAM_UNSUPPORTED_SYNTAX",
    message:
      "Tool Program source uses syntax unavailable in this execution surface.",
    retryable: false,
  },
  boundary: {
    kind: "invalid_data_value",
    code: "INVALID_TOOL_PROGRAM_DATA",
    message: "Tool Program execution produced an invalid plain-data value.",
    retryable: false,
  },
  unknown_tool: {
    kind: "unknown_tool",
    code: "TOOL_PROGRAM_UNKNOWN_TOOL",
    message: "The requested tool is not available in this execution surface.",
    retryable: false,
  },
  invalid_tool_input: {
    kind: "invalid_tool_input",
    code: "TOOL_PROGRAM_INVALID_TOOL_INPUT",
    message: "The tool refused the supplied input.",
    retryable: false,
  },
  invalid_tool_output: {
    kind: "invalid_tool_output",
    code: "TOOL_PROGRAM_INVALID_TOOL_OUTPUT",
    message:
      "The tool returned output that does not match its declared contract.",
    retryable: false,
  },
  tool_refusal: {
    kind: "tool_refusal",
    code: "TOOL_PROGRAM_TOOL_REFUSED",
    message: "The tool refused this request.",
    retryable: false,
  },
  tool_defect: {
    kind: "tool_defect",
    code: "TOOL_PROGRAM_TOOL_DEFECT",
    message: "A tool failed unexpectedly.",
    retryable: false,
  },
  unhandled_tool_rejection: {
    kind: "tool_defect",
    code: "UNHANDLED_TOOL_REJECTION",
    message:
      "unhandled_tool_rejection: a Tool Program operation failed without being observed; await the call or attach catch().",
    retryable: false,
    suggestions: [
      "Await the tool call or attach catch() to observe its rejection.",
    ],
  },
  permission_denied: {
    kind: "permission_denied",
    code: "TOOL_PROGRAM_PERMISSION_DENIED",
    message: "The host denied permission for this tool operation.",
    retryable: false,
  },
  host_pause_expired: {
    kind: "host_pause_expired",
    code: "TOOL_PROGRAM_HOST_PAUSE_EXPIRED",
    message: "The host decision lease expired before the operation resumed.",
    retryable: true,
  },
  tool_call_limit: {
    kind: "resource_limit_exceeded",
    code: "TOOL_PROGRAM_TOOL_CALL_LIMIT",
    message: "Tool Program execution exceeded its tool-call limit.",
    retryable: false,
  },
  timeout: {
    kind: "timeout_exceeded",
    code: "TOOL_PROGRAM_TIMEOUT",
    message:
      "Tool Program execution timed out after exceeding its active-time limit. Launch long-running commands with run(cmd, { detached: true }) and poll with wait(handle, { timeoutMs }) (which does not consume active time) instead of keeping a long foreground run() or nohup background job alive.",
    retryable: true,
    suggestions: [
      "Launch long-running commands with run(cmd, { detached: true }) and poll with wait(handle, { timeoutMs }) instead of keeping a long foreground run() or nohup background job alive.",
    ],
  },
  cancelled: {
    kind: "cancelled",
    code: "TOOL_PROGRAM_TERMINATED",
    message: "Tool Program execution was terminated.",
    retryable: false,
  },
  execution_lost: {
    kind: "execution_lost",
    code: "TOOL_PROGRAM_EXECUTION_LOST",
    message: "Tool Program execution state could not be reconstructed.",
    retryable: true,
  },
  script_error: {
    kind: "script_error",
    code: "TOOL_PROGRAM_SCRIPT_ERROR",
    message: "Tool Program execution threw an uncaught exception.",
    retryable: false,
  },
  internal: {
    kind: "internal_error",
    code: "TOOL_PROGRAM_FAILED",
    message: "Tool Program execution failed.",
    retryable: false,
  },
} as const satisfies Record<
  ToolProgramFailureSource,
  {
    readonly kind: ToolProgramPublicDiagnosticKind
    readonly code: string
    readonly message: string
    readonly retryable: boolean
    readonly suggestions?: ReadonlyArray<string>
  }
>

const TOOL_PROGRAM_PUBLIC_MESSAGE_MAX_CHARS = 1024

export function sanitizeToolProgramPublicMessage(text: string): string {
  const withoutDataUrls = text.replace(
    /data:[^\s,;'"`]*;base64,[A-Za-z0-9+/=]{16,}/giu,
    "[data-url]",
  )
  const redactedSchemes = withoutDataUrls.replace(
    /\b(Bearer|Basic)\s+[A-Za-z0-9._+/=-]{8,}/giu,
    "$1 [redacted]",
  )
  const redacted = redactCredentialTextForModel(redactedSchemes)
  const collapsed = redacted.replace(/\s*\r?\n+\s*/gu, " ").trim()
  if (collapsed.length <= TOOL_PROGRAM_PUBLIC_MESSAGE_MAX_CHARS) {
    return collapsed
  }
  return `${collapsed.slice(0, TOOL_PROGRAM_PUBLIC_MESSAGE_MAX_CHARS - 3)}...`
}

export function normalizeToolProgramFailure(input: {
  readonly source: ToolProgramFailureSource
  readonly correlationId?: string
  readonly declaredCode?: string
  readonly declaredMessage?: string
  readonly retryable?: boolean
  readonly suggestions?: ReadonlyArray<string>
}): ToolProgramPublicDiagnostic {
  const normalized: {
    readonly kind: ToolProgramPublicDiagnosticKind
    readonly code: string
    readonly message: string
    readonly retryable: boolean
    readonly suggestions?: ReadonlyArray<string>
  } = TOOL_PROGRAM_FAILURE_DIAGNOSTICS[input.source]
  const declaredRefusal = input.source === "tool_refusal"
  const allowsDeclaredMessage =
    input.source === "tool_refusal" ||
    input.source === "script_error" ||
    input.source === "typescript_parse" ||
    input.source === "quickjs_parse"
  const sanitizedDeclaredMessage =
    allowsDeclaredMessage && input.declaredMessage
      ? sanitizeToolProgramPublicMessage(input.declaredMessage)
      : ""
  const suggestions = input.suggestions ?? normalized.suggestions
  return {
    kind: normalized.kind,
    code:
      declaredRefusal && input.declaredCode
        ? input.declaredCode
        : normalized.code,
    message:
      sanitizedDeclaredMessage.length > 0
        ? sanitizedDeclaredMessage
        : normalized.message,
    retryable:
      declaredRefusal && typeof input.retryable === "boolean"
        ? input.retryable
        : normalized.retryable,
    ...optionalProperties(Boolean(suggestions?.length), {
      suggestions: suggestions ? [...suggestions] : undefined,
    }),
    ...optionalProperties(Boolean(input.correlationId), {
      correlationId: input.correlationId,
    }),
  }
}

export const ToolProgramPrivateFault = Schema.Struct({
  correlationId: NonEmptyTrimmedString,
  diagnosticKind: ToolProgramPublicDiagnosticKind,
  occurredAt: Timestamp,
  unsafeMessage: Schema.optional(Schema.String),
  stack: Schema.optional(Schema.String),
  cause: Schema.optional(Schema.Unknown),
  unsafeInput: Schema.optional(Schema.Unknown),
  unsafeDetails: Schema.optional(Schema.Unknown),
  expiresAt: Schema.optional(Timestamp),
})
export type ToolProgramPrivateFault = Schema.Schema.Type<
  typeof ToolProgramPrivateFault
>

export interface ToolProgramPrivateFaultServiceApi {
  readonly record: (
    fault: ToolProgramPrivateFault,
  ) => Effect.Effect<void, ToolProgramPublicDiagnostic>
  readonly get: (
    correlationId: string,
  ) => Effect.Effect<
    ToolProgramPrivateFault | undefined,
    ToolProgramPublicDiagnostic
  >
  readonly eraseExpired: (
    now: string,
  ) => Effect.Effect<number, ToolProgramPublicDiagnostic>
  readonly erase: (
    correlationIds: ReadonlyArray<string>,
  ) => Effect.Effect<number, ToolProgramPublicDiagnostic>
  readonly maintenanceFailure: () => Effect.Effect<
    ToolProgramPublicDiagnostic | undefined
  >
  readonly dispose: () => Effect.Effect<void>
}

export class ToolProgramPrivateFaultService extends EffectContext.Service<
  ToolProgramPrivateFaultService,
  ToolProgramPrivateFaultServiceApi
>()("@outer/ToolProgramPrivateFaultService") {}

export const ToolProgramBridgeGuestPath = Schema.String.check(
  Schema.makeFilter((value) =>
    /^(?:[A-Za-z_$][A-Za-z0-9_$]*)(?:\.[A-Za-z_$][A-Za-z0-9_$]*)*$/.test(
      value,
    ) &&
    !value
      .split(".")
      .some((segment) => ToolProgramBlockedDataMemberSet.has(segment))
      ? undefined
      : "Bridge guest paths must contain safe identifier segments.",
  ),
)

export const ToolProgramBridgeExtensionDescriptor = Schema.Struct({
  guestPath: ToolProgramBridgeGuestPath,
  inputBoundaryMode: ToolProgramDataBoundaryMode,
  outputBoundaryMode: ToolProgramDataBoundaryMode,
  cancellationSupported: Schema.Boolean,
  admissionBudget: Schema.Literal("tool_call"),
  operationKind: Schema.Literals(["tool_dispatch", "llm", "registered_bridge"]),
})
export type ToolProgramBridgeExtensionDescriptor = Schema.Schema.Type<
  typeof ToolProgramBridgeExtensionDescriptor
>

export interface ToolProgramBridgeExtension {
  readonly descriptor: ToolProgramBridgeExtensionDescriptor
  readonly handler: (
    input: ToolProgramBridgeValue,
    context: {
      readonly signal: AbortSignal
      readonly callId: string
      readonly executionId: string
      readonly waitsOutside?: (statement: string | null) => void
      readonly readResources?:
        | (() => Promise<
            import("@outer/services/sandbox/runner").RunnerPlaceListResult["resources"]
          >)
        | undefined
    },
  ) => Effect.Effect<ToolProgramBridgeValue, ToolProgramPublicDiagnostic>
}

export interface ToolProgramBridgeRegistryServiceApi {
  readonly register: (
    extension: ToolProgramBridgeExtension,
  ) => Effect.Effect<void, ToolProgramPublicDiagnostic>
  readonly list: () => Effect.Effect<ReadonlyArray<ToolProgramBridgeExtension>>
}

export class ToolProgramBridgeRegistryService extends EffectContext.Service<
  ToolProgramBridgeRegistryService,
  ToolProgramBridgeRegistryServiceApi
>()("@outer/ToolProgramBridgeRegistryService") {}

export const ToolProgramOperationKind = Schema.Literals([
  "tool_dispatch",
  "llm",
  "registered_bridge",
])
export type ToolProgramOperationKind = Schema.Schema.Type<
  typeof ToolProgramOperationKind
>

export const ToolProgramOperationLifecycle = Schema.Literals([
  "queued",
  "running",
  "cancelling",
  "completed",
  "failed",
  "cancelled",
])
export type ToolProgramOperationLifecycle = Schema.Schema.Type<
  typeof ToolProgramOperationLifecycle
>

export const ToolProgramOperationObservation = Schema.Literals([
  "unobserved",
  "observed",
  "handled",
])
export type ToolProgramOperationObservation = Schema.Schema.Type<
  typeof ToolProgramOperationObservation
>

export const ToolProgramCancellationReason = Schema.Literals([
  "race_lost",
  "parent_failed",
  "timeout",
  "terminated",
  "process_teardown",
  "pause_lease_expired",
])
export type ToolProgramCancellationReason = Schema.Schema.Type<
  typeof ToolProgramCancellationReason
>

export const ToolProgramOperationExit = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("completed"),
    completedAt: Timestamp,
  }),
  Schema.Struct({
    status: Schema.Literal("failed"),
    completedAt: Timestamp,
    diagnostic: ToolProgramPublicDiagnostic,
  }),
  Schema.Struct({
    status: Schema.Literal("cancelled"),
    completedAt: Timestamp,
    reason: ToolProgramCancellationReason,
    acknowledged: Schema.Literal(true),
  }),
])
export type ToolProgramOperationExit = Schema.Schema.Type<
  typeof ToolProgramOperationExit
>

const ToolProgramOperationRecordFields = Schema.Struct({
  operationId: NonEmptyTrimmedString,
  controllerId: NonEmptyTrimmedString,
  parentCallId: Schema.optional(NonEmptyTrimmedString),
  kind: ToolProgramOperationKind,
  lifecycle: ToolProgramOperationLifecycle,
  observation: ToolProgramOperationObservation,
  admittedAt: Timestamp,
  startedAt: Schema.optional(Timestamp),
  traceSlotId: NonEmptyTrimmedString,
  cancellationReason: Schema.optional(ToolProgramCancellationReason),
  exit: Schema.optional(ToolProgramOperationExit),
})
export const ToolProgramOperationRecord =
  ToolProgramOperationRecordFields.check(
    Schema.makeFilter((operation) => {
      const terminal = ["completed", "failed", "cancelled"].includes(
        operation.lifecycle,
      )
      if (terminal !== (operation.exit !== undefined)) {
        return "A terminal operation must have exactly one exit and a nonterminal operation cannot have one."
      }
      if (operation.exit && operation.exit.status !== operation.lifecycle) {
        return "The operation lifecycle and exit status must match."
      }
      if (
        operation.lifecycle !== "queued" &&
        operation.startedAt === undefined
      ) {
        return "A started operation lifecycle requires startedAt."
      }
      if (
        (operation.lifecycle === "cancelling") !==
        (operation.cancellationReason !== undefined)
      ) {
        return "Only a cancelling operation carries a pending cancellation reason."
      }
      return undefined
    }),
  )
export type ToolProgramOperationRecord = Schema.Schema.Type<
  typeof ToolProgramOperationRecord
>

export const ToolProgramOperationTransition = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("start"),
    at: Timestamp,
  }),
  Schema.Struct({
    kind: Schema.Literal("cancel"),
    at: Timestamp,
    reason: ToolProgramCancellationReason,
  }),
  Schema.Struct({
    kind: Schema.Literal("complete"),
    at: Timestamp,
  }),
  Schema.Struct({
    kind: Schema.Literal("fail"),
    at: Timestamp,
    diagnostic: ToolProgramPublicDiagnostic,
  }),
  Schema.Struct({
    kind: Schema.Literal("acknowledge_cancellation"),
    at: Timestamp,
  }),
])
export type ToolProgramOperationTransition = Schema.Schema.Type<
  typeof ToolProgramOperationTransition
>

export class ToolProgramOperationTransitionError extends Data.TaggedError(
  "ToolProgramOperationTransitionError",
)<{
  readonly operationId: string
  readonly lifecycle: ToolProgramOperationLifecycle
  readonly transition: ToolProgramOperationTransition["kind"]
}> {}

export function observeToolProgramOperation(
  operation: ToolProgramOperationRecord,
  observation: "observed" | "handled",
): ToolProgramOperationRecord {
  if (
    operation.observation === "handled" ||
    operation.observation === observation
  ) {
    return operation
  }
  return { ...operation, observation }
}

export function transitionToolProgramOperation(
  operation: ToolProgramOperationRecord,
  transition: ToolProgramOperationTransition,
): Effect.Effect<
  ToolProgramOperationRecord,
  ToolProgramOperationTransitionError
> {
  const refuse = () =>
    Effect.fail(
      new ToolProgramOperationTransitionError({
        operationId: operation.operationId,
        lifecycle: operation.lifecycle,
        transition: transition.kind,
      }),
    )

  switch (transition.kind) {
    case "start":
      return operation.lifecycle === "queued"
        ? Effect.succeed({
            ...operation,
            lifecycle: "running" as const,
            startedAt: transition.at,
          })
        : refuse()
    case "cancel":
      return operation.lifecycle === "queued" ||
        operation.lifecycle === "running"
        ? Effect.succeed({
            ...operation,
            lifecycle: "cancelling" as const,
            startedAt: operation.startedAt ?? transition.at,
            cancellationReason: transition.reason,
          })
        : refuse()
    case "complete":
      return operation.lifecycle === "running"
        ? Effect.succeed({
            ...operation,
            lifecycle: "completed" as const,
            exit: { status: "completed" as const, completedAt: transition.at },
          })
        : refuse()
    case "fail":
      return operation.lifecycle === "queued" ||
        operation.lifecycle === "running"
        ? Effect.succeed({
            ...operation,
            lifecycle: "failed" as const,
            startedAt: operation.startedAt ?? transition.at,
            exit: {
              status: "failed" as const,
              completedAt: transition.at,
              diagnostic: transition.diagnostic,
            },
          })
        : refuse()
    case "acknowledge_cancellation":
      return operation.lifecycle === "cancelling" &&
        operation.cancellationReason
        ? Effect.succeed({
            ...operation,
            lifecycle: "cancelled" as const,
            cancellationReason: undefined,
            exit: {
              status: "cancelled" as const,
              completedAt: transition.at,
              reason: operation.cancellationReason,
              acknowledged: true as const,
            },
          })
        : refuse()
  }
  return transition satisfies never
}

export const ToolProgramPromiseCombinator = Schema.Literals([
  "direct_await",
  "then",
  "catch",
  "finally",
  "all",
  "allSettled",
  "race",
  "any",
  "resolve",
  "reject",
])
export type ToolProgramPromiseCombinator = Schema.Schema.Type<
  typeof ToolProgramPromiseCombinator
>

const ParentTerminalStatus = Schema.Literals([
  "completed",
  "failed",
  "terminated",
  "lost",
  "expired",
])

export const ToolProgramOperationScopeSnapshot = Schema.Struct({
  controllerId: NonEmptyTrimmedString,
  admissionOpen: Schema.Boolean,
  parentStatus: Schema.Union([
    Schema.Literals(["pending", "running", "paused"]),
    ParentTerminalStatus,
  ]),
  operations: Schema.Array(ToolProgramOperationRecord),
}).check(
  Schema.makeFilter((scope) => {
    if (
      new Set(scope.operations.map((operation) => operation.operationId))
        .size !== scope.operations.length
    ) {
      return "A Tool Program operation scope cannot contain duplicate operation ids."
    }
    const parentTerminal = [
      "completed",
      "failed",
      "terminated",
      "lost",
      "expired",
    ].includes(scope.parentStatus)
    if (!parentTerminal) return undefined
    if (scope.admissionOpen) {
      return "A terminal Tool Program operation scope cannot admit new work."
    }
    return scope.operations.some((operation) =>
      ["queued", "running", "cancelling"].includes(operation.lifecycle),
    )
      ? "A terminal Tool Program cannot retain nonterminal admitted operations."
      : undefined
  }),
)
export type ToolProgramOperationScopeSnapshot = Schema.Schema.Type<
  typeof ToolProgramOperationScopeSnapshot
>

export const ToolProgramModelResumeAction = Schema.Literals([
  "respond",
  "decline",
  "cancel",
])
export type ToolProgramModelResumeAction = Schema.Schema.Type<
  typeof ToolProgramModelResumeAction
>

export const ToolProgramModelPauseResponse = Schema.Struct({
  pauseId: NonEmptyTrimmedString,
  authority: Schema.Literal("model"),
  action: ToolProgramModelResumeAction,
  content: Schema.optional(toolProgramPlainDataSchema("pause_payload")),
})
export type ToolProgramModelPauseResponse = Schema.Schema.Type<
  typeof ToolProgramModelPauseResponse
>

export const ToolProgramHostDecision = Schema.Literals([
  "allow",
  "deny",
  "cancel",
])
export type ToolProgramHostDecision = Schema.Schema.Type<
  typeof ToolProgramHostDecision
>

export const ToolProgramHostResolutionCommand = Schema.Struct({
  resolutionId: NonEmptyTrimmedString,
  taskId: NonEmptyTrimmedString,
  attemptId: NonEmptyTrimmedString,
  executionId: NonEmptyTrimmedString,
  pauseId: NonEmptyTrimmedString,
  childToolCallId: NonEmptyTrimmedString,
  toolPath: NonEmptyTrimmedString,
  requestedActionDigest: NonEmptyTrimmedString,
  decision: ToolProgramHostDecision,
  issuer: NonEmptyTrimmedString,
  issuedAt: Timestamp,
  expiresAt: Timestamp,
})
export type ToolProgramHostResolutionCommand = Schema.Schema.Type<
  typeof ToolProgramHostResolutionCommand
>

export const ToolProgramHostResolutionConsumption = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("consumed"),
    resolutionId: NonEmptyTrimmedString,
    consumedAt: Timestamp,
  }),
  Schema.Struct({
    status: Schema.Literals(["replayed", "refused"]),
    resolutionId: NonEmptyTrimmedString,
    diagnostic: ToolProgramPublicDiagnostic,
  }),
])
export type ToolProgramHostResolutionConsumption = Schema.Schema.Type<
  typeof ToolProgramHostResolutionConsumption
>

export interface ToolProgramHostControlServiceApi {
  readonly resolvePause: (
    command: ToolProgramHostResolutionCommand,
  ) => Effect.Effect<
    ToolProgramHostResolutionConsumption,
    ToolProgramPublicDiagnostic
  >
}

export class ToolProgramHostControlService extends EffectContext.Service<
  ToolProgramHostControlService,
  ToolProgramHostControlServiceApi
>()("@outer/ToolProgramHostControlService") {}

export const ToolProgramExecutionAccessAddress = Schema.Struct({
  taskId: NonEmptyTrimmedString,
  attemptId: NonEmptyTrimmedString,
  surfaceId: NonEmptyTrimmedString,
  runtimeManifestFingerprint: NonEmptyTrimmedString,
})
export type ToolProgramExecutionAccessAddress = Schema.Schema.Type<
  typeof ToolProgramExecutionAccessAddress
>

export const ToolProgramExecutionOwner = Schema.Struct({
  ...ToolProgramExecutionAccessAddress.fields,
  controllerToolCallId: NonEmptyTrimmedString,
})
export type ToolProgramExecutionOwner = Schema.Schema.Type<
  typeof ToolProgramExecutionOwner
>

export const ToolProgramDurableExecutionStatus = Schema.Literals([
  "pending",
  "running",
  "paused",
  "completed",
  "failed",
  "terminated",
  "lost",
  "expired",
])
export type ToolProgramDurableExecutionStatus = Schema.Schema.Type<
  typeof ToolProgramDurableExecutionStatus
>

export const ATTEMPT_RUNTIME_LEASE_EPOCH = 1

export const ToolProgramRuntimeLease = Schema.Struct({
  leaseId: NonEmptyTrimmedString,
  epoch: PositiveInteger,
  ownerAddress: NonEmptyTrimmedString,
  acquiredAt: Timestamp,
  renewedAt: Timestamp,
  expiresAt: Timestamp,
})
export type ToolProgramRuntimeLease = Schema.Schema.Type<
  typeof ToolProgramRuntimeLease
>

const ToolProgramLifecycleObserverEventFields = {
  schemaVersion: Schema.Literal(TOOL_PROGRAM_LIFECYCLE_OBSERVER_SCHEMA_VERSION),
  eventId: NonEmptyTrimmedString,
  sequence: NonNegativeInteger,
  executionId: NonEmptyTrimmedString,
  owner: ToolProgramExecutionOwner,
  runtimeAbi: NonEmptyTrimmedString,
  manifestFingerprint: NonEmptyTrimmedString,
  runtimeLease: ToolProgramRuntimeLease,
  occurredAt: Timestamp,
} as const

export const ToolProgramLifecycleObserverEvent = Schema.Union([
  Schema.Struct({
    ...ToolProgramLifecycleObserverEventFields,
    kind: Schema.Literal("opened"),
    activity: Schema.optionalKey(ProgramActivitySchema),
    limits: Schema.Record(Schema.String, Schema.Unknown),
  }),
  Schema.Struct({
    ...ToolProgramLifecycleObserverEventFields,
    kind: Schema.Literal("heartbeat"),
    activeTimeMs: NonNegativeFiniteNumber,
  }),
  Schema.Struct({
    ...ToolProgramLifecycleObserverEventFields,
    kind: Schema.Literal("paused"),
    activity: Schema.optionalKey(ProgramActivitySchema),
    pauseId: NonEmptyTrimmedString,
    pauseLeaseExpiresAt: Timestamp,
    authority: Schema.Literals(["host", "model"]),
    childToolCallId: Schema.optional(NonEmptyTrimmedString),
    toolPath: Schema.optional(NonEmptyTrimmedString),
    requestedActionDigest: NonEmptyTrimmedString,
    publicTraceRef: Schema.optional(NonEmptyTrimmedString),
  }),
  Schema.Struct({
    ...ToolProgramLifecycleObserverEventFields,
    kind: Schema.Literal("host_resolution_requested"),
    pauseId: NonEmptyTrimmedString,
    childToolCallId: NonEmptyTrimmedString,
    toolPath: NonEmptyTrimmedString,
    requestedActionDigest: NonEmptyTrimmedString,
  }),
  Schema.Struct({
    ...ToolProgramLifecycleObserverEventFields,
    kind: Schema.Literal("resumed"),
    pauseId: NonEmptyTrimmedString,
    authority: Schema.Literals(["host", "model"]),
  }),
  Schema.Struct({
    ...ToolProgramLifecycleObserverEventFields,
    kind: Schema.Literal("terminal"),
    activity: Schema.optionalKey(ProgramActivitySchema),
    status: Schema.Literals(["completed", "failed", "terminated", "expired"]),
    publicTraceRef: Schema.optional(NonEmptyTrimmedString),
    retentionExpiresAt: Timestamp,
  }),
  Schema.Struct({
    ...ToolProgramLifecycleObserverEventFields,
    kind: Schema.Literal("lease_released"),
    reason: Schema.Literals([
      "completed",
      "failed",
      "terminated",
      "expired",
      "runner_closing",
    ]),
  }),
])
export type ToolProgramLifecycleObserverEvent = Schema.Schema.Type<
  typeof ToolProgramLifecycleObserverEvent
>

export type ToolProgramLifecycleObserverApi = {
  readonly observe: (
    event: ToolProgramLifecycleObserverEvent,
  ) => Effect.Effect<void, ToolProgramPublicDiagnostic>
}

export const ToolProgramLifecycleLedgerRecord = Schema.Struct({
  executionId: NonEmptyTrimmedString,
  owner: ToolProgramExecutionOwner,
  status: ToolProgramDurableExecutionStatus,
  activeTimeMs: NonNegativeFiniteNumber,
  activeStartedAt: Schema.optional(Timestamp),
  pauseId: Schema.optional(NonEmptyTrimmedString),
  pauseLeaseExpiresAt: Schema.optional(Timestamp),
  pausedChildToolCallId: Schema.optional(NonEmptyTrimmedString),
  pausedToolPath: Schema.optional(NonEmptyTrimmedString),
  pausedActionDigest: Schema.optional(NonEmptyTrimmedString),
  runtimeAbi: NonEmptyTrimmedString,
  manifestFingerprint: NonEmptyTrimmedString,
  runtimeLease: Schema.optional(ToolProgramRuntimeLease),
  publicTraceRef: Schema.optional(NonEmptyTrimmedString),
  reconciliationReason: Schema.optional(
    Schema.Literals([
      "runtime_lease_lost",
      "pause_lease_expired",
      "explicit_termination",
    ]),
  ),
  startedAt: Timestamp,
  updatedAt: Timestamp,
  terminalAt: Schema.optional(Timestamp),
  retentionExpiresAt: Schema.optional(Timestamp),
})
export type ToolProgramLifecycleLedgerRecord = Schema.Schema.Type<
  typeof ToolProgramLifecycleLedgerRecord
>

export const ToolProgramExecutionLookupStatus = Schema.Literals([
  "found",
  "not_found",
])
export type ToolProgramExecutionLookupStatus = Schema.Schema.Type<
  typeof ToolProgramExecutionLookupStatus
>

export const ToolProgramLifecycleLookup = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("found"),
    execution: ToolProgramLifecycleLedgerRecord,
  }),
  Schema.Struct({
    status: Schema.Literal("not_found"),
    executionId: NonEmptyTrimmedString,
  }),
])
export type ToolProgramLifecycleLookup = Schema.Schema.Type<
  typeof ToolProgramLifecycleLookup
>
