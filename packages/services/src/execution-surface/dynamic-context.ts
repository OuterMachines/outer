import { canonicalJson as sharedCanonicalJson } from "@outer/utils/canonical-json"
import { Data, Effect, Context as EffectContext, Schema } from "effect"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

type DynamicContextValue = Schema.Schema.Type<typeof Schema.Unknown>

function optionalProperties<TProperties extends object>(
  include: boolean,
  properties: TProperties,
): Partial<TProperties> {
  return include ? properties : {}
}

const NonEmptyTrimmedString = Schema.Trim.check(Schema.isMinLength(1))
const PositiveInteger = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThan(0),
)
const NonNegativeInteger = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)

export const DynamicContextSourceKindSchema = Schema.Literals(["skill"])
export type DynamicContextSourceKind = Schema.Schema.Type<
  typeof DynamicContextSourceKindSchema
>

export const DynamicContextSyntaxSchema = Schema.Literals(["inline", "fenced"])
export type DynamicContextSyntax = Schema.Schema.Type<
  typeof DynamicContextSyntaxSchema
>

export const DynamicContextPolicySchema = Schema.Struct({
  enabled: Schema.Boolean,
  timeoutMs: PositiveInteger,
  maxCommands: PositiveInteger,
  maxOutputBytes: PositiveInteger,
})
export type DynamicContextPolicy = Schema.Schema.Type<
  typeof DynamicContextPolicySchema
>

export const DynamicContextCommandSchema = Schema.Struct({
  id: NonEmptyTrimmedString,
  syntax: DynamicContextSyntaxSchema,
  command: NonEmptyTrimmedString,
  start: NonNegativeInteger,
  end: PositiveInteger,
})
export type DynamicContextCommand = Schema.Schema.Type<
  typeof DynamicContextCommandSchema
>

export const DynamicContextExecutionRequestSchema = Schema.Struct({
  commandId: NonEmptyTrimmedString,
  command: NonEmptyTrimmedString,
  sourceKind: DynamicContextSourceKindSchema,
  sourceId: NonEmptyTrimmedString,
  cwd: NonEmptyTrimmedString,
  env: Schema.Record(Schema.String, Schema.String),
  timeoutMs: PositiveInteger,
  maxOutputBytes: PositiveInteger,
})
export type DynamicContextExecutionRequest = Schema.Schema.Type<
  typeof DynamicContextExecutionRequestSchema
>

export const DynamicContextExecutionResultSchema = Schema.Struct({
  exitCode: Schema.Int,
  stdout: Schema.String,
  stderr: Schema.String,
  startedAt: NonEmptyTrimmedString,
  finishedAt: NonEmptyTrimmedString,
  executionRef: Schema.optional(NonEmptyTrimmedString),
  evidenceRefs: Schema.optional(Schema.Array(NonEmptyTrimmedString)),
})
export type DynamicContextExecutionResult = Schema.Schema.Type<
  typeof DynamicContextExecutionResultSchema
>

export const DynamicContextCaptureSchema = Schema.Struct({
  kind: Schema.Literal("outer.dynamic-context.capture"),
  version: Schema.Literal("1"),
  commandId: NonEmptyTrimmedString,
  syntax: DynamicContextSyntaxSchema,
  command: NonEmptyTrimmedString,
  commandContentAddress: NonEmptyTrimmedString,
  outputContentAddress: NonEmptyTrimmedString,
  exitCode: Schema.Int,
  stdout: Schema.String,
  stderr: Schema.String,
  startedAt: NonEmptyTrimmedString,
  finishedAt: NonEmptyTrimmedString,
  executionRef: Schema.optional(NonEmptyTrimmedString),
  evidenceRefs: Schema.optional(Schema.Array(NonEmptyTrimmedString)),
})
export type DynamicContextCapture = Schema.Schema.Type<
  typeof DynamicContextCaptureSchema
>

export const DynamicContextMaterializationSchema = Schema.Struct({
  kind: Schema.Literal("outer.dynamic-context.materialization"),
  version: Schema.Literal("1"),
  sourceKind: DynamicContextSourceKindSchema,
  sourceId: NonEmptyTrimmedString,
  text: Schema.String,
  contentAddress: NonEmptyTrimmedString,
  captures: Schema.Array(DynamicContextCaptureSchema),
})
export type DynamicContextMaterialization = Schema.Schema.Type<
  typeof DynamicContextMaterializationSchema
>

export class DynamicContextError extends Data.TaggedError(
  "DynamicContextError",
)<{
  readonly code:
    | "disabled"
    | "command_limit_exceeded"
    | "execution_failed"
    | "output_limit_exceeded"
    | "invalid_result"
  readonly message: string
  readonly commandId?: string
  readonly details?: Readonly<Record<string, DynamicContextValue>>
}> {}

export interface DynamicContextExecutorServiceApi {
  readonly execute: (
    request: DynamicContextExecutionRequest,
  ) => Effect.Effect<DynamicContextExecutionResult, DynamicContextError>
}

export class DynamicContextExecutorService extends EffectContext.Service<
  DynamicContextExecutorService,
  DynamicContextExecutorServiceApi
>()("@outer/DynamicContextExecutorService") {}

type LocatedCommand = DynamicContextCommand & {
  readonly replacementStart: number
  readonly replacementEnd: number
}

const inlineCommandPattern = /!`([^`\r\n]+)`/g
const fencedCommandPattern = /^```![ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*$/gm
const markdownFencePattern =
  /^(?:```|~~~)[^\r\n]*\r?\n[\s\S]*?\r?\n(?:```|~~~)[ \t]*$/gm

function locatedCommands(text: string): readonly LocatedCommand[] {
  const commands: LocatedCommand[] = []
  const fencedRanges = [...text.matchAll(markdownFencePattern)].flatMap(
    (match) =>
      match.index === undefined
        ? []
        : [{ start: match.index, end: match.index + match[0].length }],
  )
  let ordinal = 0
  for (const match of text.matchAll(fencedCommandPattern)) {
    const command = match[1]?.trim()
    if (!command || match.index === undefined) continue
    const start = match.index
    const end = start + match[0].length
    ordinal += 1
    commands.push({
      id: `dynamic-context:${ordinal}`,
      syntax: "fenced",
      command,
      start,
      end,
      replacementStart: start,
      replacementEnd: end,
    })
  }
  for (const match of text.matchAll(inlineCommandPattern)) {
    const command = match[1]?.trim()
    if (!command || match.index === undefined) continue
    const start = match.index
    const end = start + match[0].length
    if (start > 0 && text[start - 1] === "\\") continue
    if (
      fencedRanges.some(
        (candidate) => start >= candidate.start && end <= candidate.end,
      )
    ) {
      continue
    }
    ordinal += 1
    commands.push({
      id: `dynamic-context:${ordinal}`,
      syntax: "inline",
      command,
      start,
      end,
      replacementStart: start,
      replacementEnd: end,
    })
  }
  return commands
    .sort((left, right) => left.start - right.start)
    .map((command, index) => ({
      ...command,
      id: `dynamic-context:${index + 1}`,
    }))
}

export function parseDynamicContextCommands(
  text: string,
): readonly DynamicContextCommand[] {
  return locatedCommands(text).map(
    ({
      replacementStart: _replacementStart,
      replacementEnd: _replacementEnd,
      ...command
    }) => command,
  )
}

const canonicalJson = sharedCanonicalJson

function sha256ContentAddress(value: string) {
  return Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const digest = yield* crypto.digest(
      "SHA-256",
      new TextEncoder().encode(value),
    )
    return `sha256:${Hex.encode(digest)}`
  }).pipe(
    Effect.mapError(
      (cause) =>
        new DynamicContextError({
          code: "invalid_result",
          message: "Dynamic context content hashing failed.",
          details: { cause: String(cause) },
        }),
    ),
  )
}

function outputBytes(value: string) {
  return new TextEncoder().encode(value).byteLength
}

export function materializeDynamicContext(input: {
  readonly text: string
  readonly sourceKind: DynamicContextSourceKind
  readonly sourceId: string
  readonly cwd: string
  readonly env?: Readonly<Record<string, string>>
  readonly policy: DynamicContextPolicy
}): Effect.Effect<
  DynamicContextMaterialization,
  DynamicContextError,
  DynamicContextExecutorService | Crypto.Crypto
> {
  return Effect.gen(function* () {
    const commands = locatedCommands(input.text)
    if (commands.length === 0) {
      const contentAddress = yield* sha256ContentAddress(input.text)
      return {
        kind: "outer.dynamic-context.materialization" as const,
        version: "1" as const,
        sourceKind: input.sourceKind,
        sourceId: input.sourceId,
        text: input.text,
        contentAddress,
        captures: [],
      }
    }
    if (!input.policy.enabled) {
      return yield* Effect.fail(
        new DynamicContextError({
          code: "disabled",
          message: `Dynamic context shell execution is disabled for ${input.sourceKind} "${input.sourceId}".`,
        }),
      )
    }
    if (commands.length > input.policy.maxCommands) {
      return yield* Effect.fail(
        new DynamicContextError({
          code: "command_limit_exceeded",
          message: `Dynamic context declared ${commands.length} commands; the policy limit is ${input.policy.maxCommands}.`,
        }),
      )
    }

    const executor = yield* DynamicContextExecutorService
    const replacements: Array<{
      readonly start: number
      readonly end: number
      readonly output: string
    }> = []
    const captures: DynamicContextCapture[] = []
    for (const command of commands) {
      const result = yield* executor.execute({
        commandId: command.id,
        command: command.command,
        sourceKind: input.sourceKind,
        sourceId: input.sourceId,
        cwd: input.cwd,
        env: { ...input.env },
        timeoutMs: input.policy.timeoutMs,
        maxOutputBytes: input.policy.maxOutputBytes,
      })
      const decoded = yield* Schema.decodeUnknownEffect(
        DynamicContextExecutionResultSchema,
      )(result).pipe(
        Effect.mapError(
          (cause) =>
            new DynamicContextError({
              code: "invalid_result",
              commandId: command.id,
              message: "Dynamic context executor returned an invalid result.",
              details: { cause: String(cause) },
            }),
        ),
      )
      if (decoded.exitCode !== 0) {
        return yield* Effect.fail(
          new DynamicContextError({
            code: "execution_failed",
            commandId: command.id,
            message: `Dynamic context command failed with exit code ${decoded.exitCode}.`,
            details: {
              command: command.command,
              stderr: decoded.stderr,
            },
          }),
        )
      }
      if (outputBytes(decoded.stdout) > input.policy.maxOutputBytes) {
        return yield* Effect.fail(
          new DynamicContextError({
            code: "output_limit_exceeded",
            commandId: command.id,
            message: `Dynamic context command output exceeded ${input.policy.maxOutputBytes} bytes.`,
          }),
        )
      }
      const commandContentAddress = yield* sha256ContentAddress(command.command)
      const outputContentAddress = yield* sha256ContentAddress(decoded.stdout)
      captures.push({
        kind: "outer.dynamic-context.capture",
        version: "1",
        commandId: command.id,
        syntax: command.syntax,
        command: command.command,
        commandContentAddress,
        outputContentAddress,
        exitCode: decoded.exitCode,
        stdout: decoded.stdout,
        stderr: decoded.stderr,
        startedAt: decoded.startedAt,
        finishedAt: decoded.finishedAt,
        ...optionalProperties(Boolean(decoded.executionRef), {
          executionRef: decoded.executionRef,
        }),
        ...optionalProperties(Boolean(decoded.evidenceRefs?.length), {
          evidenceRefs: decoded.evidenceRefs
            ? [...decoded.evidenceRefs]
            : undefined,
        }),
      })
      replacements.push({
        start: command.replacementStart,
        end: command.replacementEnd,
        output: decoded.stdout,
      })
    }

    let text = input.text
    for (const replacement of [...replacements].reverse()) {
      text = `${text.slice(0, replacement.start)}${replacement.output}${text.slice(replacement.end)}`
    }
    const contentAddress = yield* sha256ContentAddress(
      canonicalJson({
        sourceKind: input.sourceKind,
        sourceId: input.sourceId,
        text,
        captures,
      }),
    )
    return {
      kind: "outer.dynamic-context.materialization",
      version: "1",
      sourceKind: input.sourceKind,
      sourceId: input.sourceId,
      text,
      contentAddress,
      captures,
    }
  })
}
