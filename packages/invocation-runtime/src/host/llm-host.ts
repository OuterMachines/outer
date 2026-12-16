import type { ProcessorLlmSession } from "@outer/processor"
import type { LlmHost } from "@outer/services/execution-surface/runtime"
import {
  type LlmAdmission,
  type LlmAdmitRequest,
  type LlmProgramRequest,
  LlmProgramRequestSchema,
  type LlmRefusalCode,
  llmRefusalCodeOf,
  llmRefusalMessage,
} from "@outer/services/model"
import { hookInputOf } from "@outer/services/sandbox"
import {
  afterHooks,
  beforeHooks,
  type ToolCallHook,
} from "@outer/invocation-runtime/host/tool-call-hooks"
import { Data, Effect, JsonSchema, Schema, SchemaRepresentation } from "effect"
import { redactCredentialTextForModel } from "@outer/utils/credential-text"

export const LLM_SYSTEM_PROMPT = [
  "You answer one request from a program that is part of Outer.",
  "Work only from the request and the input it gives you. You have no tools and cannot act on anything.",
  "Reply with the answer alone: no preamble, no follow-up questions.",
].join("\n")

export class LlmRefusal extends Data.TaggedError("LlmRefusal")<{
  readonly code: LlmRefusalCode
  readonly message: string
}> {}

function refusal(code: LlmRefusalCode, message: string) {
  return new LlmRefusal({ code, message: llmRefusalMessage(code, message) })
}

function causeMessage(cause: unknown) {
  return cause instanceof Error && cause.message ? cause.message : String(cause)
}

function typedRefusal(cause: unknown, fallback: LlmRefusalCode) {
  const message = causeMessage(cause)
  const code = llmRefusalCodeOf(message)
  return code ? new LlmRefusal({ code, message }) : refusal(fallback, message)
}

export interface LlmHarness {
  readonly harness: string
  readonly open: (input: {
    readonly executor: LlmAdmission
    readonly sessionIndex: number
  }) => Promise<ProcessorLlmSession>
}

export interface AttemptLlmHostInput {
  readonly admit: (
    request: LlmAdmitRequest,
    context: { readonly signal: AbortSignal },
  ) => Promise<LlmAdmission>
  readonly harness: (admission: LlmAdmission) => LlmHarness | undefined
  readonly attemptSignal: AbortSignal
  readonly toolCallHook: ToolCallHook
}

export interface AttemptLlmHost extends LlmHost {
  readonly close: () => Promise<void>
}

const JsonTextSchema = Schema.fromJsonString(Schema.Json)

type JsonSchemaValue =
  | null
  | boolean
  | number
  | string
  | ReadonlyArray<JsonSchemaValue>
  | { readonly [keyword: string]: JsonSchemaValue | undefined }

type JsonSchemaSubschema =
  | boolean
  | { readonly [keyword: string]: JsonSchemaValue | undefined }

const JsonTypeNameSchema = Schema.Literals([
  "null",
  "boolean",
  "object",
  "array",
  "number",
  "string",
  "integer",
])
const NonNegativeIntegerSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)
const SubschemaSchema: Schema.Codec<JsonSchemaSubschema> = Schema.Union([
  Schema.Boolean,
  Schema.suspend(() => JsonSchemaDocumentSchema),
])
const SubschemaListSchema = Schema.Array(SubschemaSchema).check(
  Schema.isMinLength(1),
)
const SubschemaMapSchema = Schema.Record(Schema.String, SubschemaSchema)
const PatternSchema = Schema.String.check(
  Schema.makeFilter((pattern) => {
    try {
      new RegExp(pattern, "u")
      return undefined
    } catch {
      return `${pattern} is not a regular expression`
    }
  }),
)
const JsonSchemaDocumentSchema = Schema.Struct({
  type: Schema.optional(
    Schema.Union([
      JsonTypeNameSchema,
      Schema.Array(JsonTypeNameSchema).check(Schema.isMinLength(1)),
    ]),
  ),
  properties: Schema.optional(SubschemaMapSchema),
  patternProperties: Schema.optional(SubschemaMapSchema),
  $defs: Schema.optional(SubschemaMapSchema),
  definitions: Schema.optional(SubschemaMapSchema),
  dependentSchemas: Schema.optional(SubschemaMapSchema),
  items: Schema.optional(Schema.Union([SubschemaSchema, SubschemaListSchema])),
  additionalProperties: Schema.optional(SubschemaSchema),
  unevaluatedProperties: Schema.optional(SubschemaSchema),
  unevaluatedItems: Schema.optional(SubschemaSchema),
  propertyNames: Schema.optional(SubschemaSchema),
  contains: Schema.optional(SubschemaSchema),
  not: Schema.optional(SubschemaSchema),
  if: Schema.optional(SubschemaSchema),
  then: Schema.optional(SubschemaSchema),
  else: Schema.optional(SubschemaSchema),
  prefixItems: Schema.optional(SubschemaListSchema),
  allOf: Schema.optional(SubschemaListSchema),
  anyOf: Schema.optional(SubschemaListSchema),
  oneOf: Schema.optional(SubschemaListSchema),
  required: Schema.optional(Schema.Array(Schema.String)),
  dependentRequired: Schema.optional(
    Schema.Record(Schema.String, Schema.Array(Schema.String)),
  ),
  enum: Schema.optional(Schema.Array(Schema.Json)),
  minimum: Schema.optional(Schema.Finite),
  maximum: Schema.optional(Schema.Finite),
  exclusiveMinimum: Schema.optional(
    Schema.Union([Schema.Finite, Schema.Boolean]),
  ),
  exclusiveMaximum: Schema.optional(
    Schema.Union([Schema.Finite, Schema.Boolean]),
  ),
  multipleOf: Schema.optional(Schema.Finite.check(Schema.isGreaterThan(0))),
  minLength: Schema.optional(NonNegativeIntegerSchema),
  maxLength: Schema.optional(NonNegativeIntegerSchema),
  minItems: Schema.optional(NonNegativeIntegerSchema),
  maxItems: Schema.optional(NonNegativeIntegerSchema),
  minProperties: Schema.optional(NonNegativeIntegerSchema),
  maxProperties: Schema.optional(NonNegativeIntegerSchema),
  minContains: Schema.optional(NonNegativeIntegerSchema),
  maxContains: Schema.optional(NonNegativeIntegerSchema),
  uniqueItems: Schema.optional(Schema.Boolean),
  pattern: Schema.optional(PatternSchema),
  format: Schema.optional(Schema.String),
  $ref: Schema.optional(Schema.String),
})

function checkSchemaDocument(document: Schema.Schema.Type<typeof Schema.Json>) {
  return Schema.decodeUnknownEffect(JsonSchemaDocumentSchema)(document).pipe(
    Effect.mapError((issue) =>
      refusal(
        "llm_failed",
        `The schema is not a JSON Schema llm() can check: ${issue.message}`,
      ),
    ),
  )
}

function compileAnswerSchema(document: Schema.Schema.Type<typeof Schema.Json>) {
  return Effect.try({
    try: () => {
      const compiled = SchemaRepresentation.fromJsonSchemaDocument(
        JsonSchema.fromSchemaDraft2020_12(
          Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Json))(
            document,
          ),
        ),
        { patterns: "apply" },
      )
      return Schema.decodeUnknownEffect(Schema.toType(compiled), {
        onExcessProperty: "error",
      })
    },
    catch: (cause) =>
      refusal(
        "llm_failed",
        `The schema is not a JSON Schema llm() can check: ${causeMessage(cause)}`,
      ),
  })
}

function answerText(text: string) {
  const trimmed = text.trim()
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n?```$/u.exec(trimmed)
  return fenced?.[1]?.trim() ?? trimmed
}

function parseAnswer(
  text: string,
  check: ReturnType<typeof compileAnswerSchema> extends Effect.Effect<
    infer Check,
    unknown
  >
    ? Check
    : never,
) {
  return Schema.decodeUnknownEffect(JsonTextSchema)(answerText(text)).pipe(
    Effect.mapError(() => "the reply is not JSON"),
    Effect.flatMap((value) =>
      check(value).pipe(
        Effect.as(value),
        Effect.mapError((issue) => issue.message),
      ),
    ),
  )
}

function renderPrompt(request: LlmProgramRequest) {
  return redactCredentialTextForModel(
    [
      request.prompt,
      ...(request.input === undefined
        ? []
        : [`Input (JSON):\n${JSON.stringify(request.input)}`]),
      ...(request.schema === undefined
        ? []
        : [
            `Reply with only one JSON value that matches this JSON Schema, and no other text:\n${JSON.stringify(request.schema)}`,
          ]),
    ].join("\n\n"),
  )
}

function retryPrompt(prompt: string, previous: string, issue: string) {
  return [
    prompt,
    `Your previous reply did not match the schema (${issue}). It was:\n${previous}`,
    "Reply again with only the corrected JSON value.",
  ].join("\n\n")
}

function executorKey(executor: LlmAdmission, identity: readonly string[]) {
  return JSON.stringify([
    executor.harness,
    executor.model,
    executor.thinking,
    executor.speed,
    executor.maxTokens,
    executor.via,
    executor.egress,
    identity,
  ])
}

export function createAttemptLlmHost(
  input: AttemptLlmHostInput,
): AttemptLlmHost {
  const sessions = new Map<string, Promise<ProcessorLlmSession>>()
  const lifetime = new AbortController()
  let closed = false
  let nextSessionIndex = 0

  const onAttemptAbort = () => lifetime.abort()
  if (input.attemptSignal.aborted) lifetime.abort()
  else input.attemptSignal.addEventListener("abort", onAttemptAbort)

  const session = async (
    harness: LlmHarness,
    executor: LlmAdmission,
    identity: readonly string[],
  ): Promise<ProcessorLlmSession> => {
    if (closed)
      throw new Error(
        llmRefusalMessage("llm_canceled", "The Attempt has ended."),
      )
    const key = executorKey(executor, identity)
    const existing = sessions.get(key)
    if (existing) {
      const current = await existing.catch(() => undefined)
      if (current && !current.ended()) return current
      if (sessions.get(key) === existing) sessions.delete(key)
      if (current) await current.close().catch(() => undefined)
      return session(harness, executor, identity)
    }
    const sessionIndex = nextSessionIndex
    nextSessionIndex += 1
    const opened = harness.open({ executor, sessionIndex })
    sessions.set(key, opened)
    opened.catch(() => {
      if (sessions.get(key) === opened) sessions.delete(key)
    })
    return opened
  }

  const turn = (input: {
    readonly opened: ProcessorLlmSession
    readonly prompt: string
    readonly maxTokens: number | undefined
    readonly signal: AbortSignal
  }) =>
    Effect.tryPromise({
      try: () =>
        input.opened.turn({
          prompt: input.prompt,
          ...(input.maxTokens === undefined
            ? {}
            : { maxTokens: input.maxTokens }),
          signal: input.signal,
        }),
      catch: (cause) =>
        input.signal.aborted
          ? refusal("llm_canceled", "The llm() call was canceled.")
          : typedRefusal(cause, "llm_failed"),
    })

  const invoke = (
    request: LlmProgramRequest,
    context: { readonly signal: AbortSignal; readonly executionId?: string },
  ) =>
    Effect.gen(function* () {
      if (closed)
        return yield* refusal("llm_canceled", "The Attempt has ended.")
      const signal = AbortSignal.any([context.signal, lifetime.signal])
      if (signal.aborted)
        return yield* refusal("llm_canceled", "The llm() call was canceled.")
      if (request.schema !== undefined)
        yield* checkSchemaDocument(request.schema)
      const check =
        request.schema === undefined
          ? undefined
          : yield* compileAnswerSchema(request.schema)
      const {
        prompt: _prompt,
        input: _input,
        schema: _schema,
        ...executorRequest
      } = request
      const selected =
        request.modelAlias !== undefined || request.accountAlias !== undefined
      if (
        selected &&
        (!context.executionId ||
          (request.model !== undefined && request.modelAlias !== undefined))
      )
        return yield* refusal(
          "llm_executor_not_allowed",
          "Use one model from this program's authorized resources.",
        )
      const selection =
        selected && context.executionId
          ? { ...executorRequest, executionId: context.executionId }
          : executorRequest
      const identity = selected
        ? [
            context.executionId ?? "",
            request.modelAlias ?? "",
            request.accountAlias ?? "",
          ]
        : []
      const admitted = yield* Effect.tryPromise({
        try: () => input.admit(selection, { signal }),
        catch: (cause) => typedRefusal(cause, "llm_unavailable"),
      })
      const harness = input.harness(admitted)
      if (!harness || harness.harness !== admitted.harness)
        return yield* refusal(
          "llm_executor_unreachable",
          `This program cannot open ${admitted.harness} for llm().`,
        )
      const opened = yield* Effect.tryPromise({
        try: () => session(harness, admitted, identity),
        catch: (cause) => typedRefusal(cause, "llm_harness_refused"),
      })
      const prompt = renderPrompt(request)
      const first = yield* turn({
        opened,
        prompt,
        maxTokens: admitted.maxTokens,
        signal,
      })
      if (!check) return first.trim()
      const parsed = yield* parseAnswer(first, check).pipe(Effect.result)
      if (parsed._tag === "Success") return parsed.success
      const second = yield* turn({
        opened,
        prompt: retryPrompt(prompt, first, parsed.failure),
        maxTokens: admitted.maxTokens,
        signal,
      })
      return yield* parseAnswer(second, check).pipe(
        Effect.mapError((issue) =>
          refusal(
            "llm_schema_mismatch",
            `The reply did not match the schema after one retry (${issue}).`,
          ),
        ),
      )
    })

  const hookedInvoke = (
    request: LlmProgramRequest,
    context: { readonly signal: AbortSignal; readonly executionId?: string },
  ) =>
    Effect.gen(function* () {
      const before = yield* beforeHooks({
        hook: input.toolCallHook,
        toolName: "llm",
        toolCallId: null,
        input: hookInputOf(request),
      })
      if (before.kind === "refused")
        return yield* refusal("llm_failed", before.message)
      const asked = before.changed
        ? yield* Schema.decodeUnknownEffect(LlmProgramRequestSchema)(
            before.input,
          ).pipe(
            Effect.mapError(() =>
              refusal(
                "llm_failed",
                "A tool-call hook changed this llm() call into one llm() cannot make, so it was refused.",
              ),
            ),
          )
        : request
      if (
        asked.modelAlias !== request.modelAlias ||
        asked.accountAlias !== request.accountAlias ||
        ((request.modelAlias !== undefined ||
          request.accountAlias !== undefined) &&
          (asked.model !== request.model || asked.harness !== request.harness))
      )
        return yield* refusal(
          "llm_executor_not_allowed",
          "A tool-call hook changed the selected model or account.",
        )
      const answer = yield* invoke(asked, context)
      if (!before.afterHooks) return answer
      const after = yield* afterHooks({
        hook: input.toolCallHook,
        toolName: "llm",
        toolCallId: null,
        input: before.input,
        result: answer,
        acceptTrailers: false,
        required: before.afterHooksRequired,
      })
      if (after.kind === "failed")
        return yield* refusal("llm_failed", after.message)
      if (after.changedBy === null) return answer
      const changedBy = after.changedBy
      const mismatch = refusal(
        "llm_schema_mismatch",
        `Plugin ${changedBy}'s after hook changed this llm() call's answer into one llm() cannot return, so it was replaced with this error.`,
      )
      if (asked.schema === undefined)
        return Schema.is(Schema.String)(after.result)
          ? after.result
          : yield* mismatch
      const check = yield* compileAnswerSchema(asked.schema)
      return yield* check(after.result).pipe(
        Effect.as(after.result),
        Effect.mapError(() => mismatch),
      )
    })

  return {
    invoke: (request, context) =>
      Effect.runPromise(
        hookedInvoke(request, context).pipe(
          Effect.mapError((failure) => new Error(failure.message)),
        ),
      ),
    close: async () => {
      if (closed) return
      closed = true
      input.attemptSignal.removeEventListener("abort", onAttemptAbort)
      lifetime.abort()
      const opened = [...sessions.values()]
      sessions.clear()
      await Promise.allSettled(
        opened.map((pending) => pending.then((current) => current.close())),
      )
    },
  }
}

export const llmHostUnavailable: AttemptLlmHost = {
  invoke: () =>
    Promise.reject(
      new Error(
        llmRefusalMessage(
          "llm_unavailable",
          "This Attempt has no harness llm() can reach: its Space offered none when the Attempt started.",
        ),
      ),
    ),
  close: () => Promise.resolve(),
}
