import {
  Action,
  Resource,
  type ResourceObserverPublisher,
} from "@outer/constellation"
import { Context, Effect, Layer, Schema, Semaphore, type Scope } from "effect"

import {
  DictationSelectionSchema,
  TranscriptionResultSchema,
} from "@outer/gate/contracts/dictation-transcription"
import type { ClientGatewayFetch } from "#internal/gateway-request"
type DictationSelection = typeof DictationSelectionSchema.Type

export const OuterClientDictationUnavailable = Schema.TaggedStruct(
  "OuterClientDictationUnavailable",
  {
    version: Schema.Literal(1),
    reason: Schema.Literals(["dictation-unavailable", "transcription-failed"]),
    redacted: Schema.Literal(true),
  },
)
export type OuterClientDictationUnavailable =
  typeof OuterClientDictationUnavailable.Type

export const dictationUnavailable = (
  reason: OuterClientDictationUnavailable["reason"],
): OuterClientDictationUnavailable => ({
  _tag: "OuterClientDictationUnavailable",
  version: 1,
  reason,
  redacted: true,
})

export interface OuterClientDictationService {
  readonly observe: (input: {
    readonly publish: ResourceObserverPublisher<DictationSelection>
    readonly space?: string | undefined
  }) => Effect.Effect<void, OuterClientDictationUnavailable, Scope.Scope>
  readonly select: (input: {
    readonly dictationServiceId: string | null
  }) => Effect.Effect<void, OuterClientDictationUnavailable>
  readonly transcribe: (
    input: DictationTranscription,
  ) => Effect.Effect<string, OuterClientDictationUnavailable>
}

export class OuterClientDictation extends Context.Service<
  OuterClientDictation,
  OuterClientDictationService
>()("@outer/client/internal/OuterClientDictation") {}

export const OuterDictationResourceInputSchema = Schema.Struct({
  version: Schema.Literal(1),
  space: Schema.optional(Schema.NonEmptyString),
  refreshKey: Schema.optional(Schema.String),
})

const DictationTranscriptionSchema = Schema.Struct({
  dictationServiceId: Schema.NonEmptyString,
  spaceSlug: Schema.NonEmptyString,
  mimeType: Schema.String,
  dataBase64: Schema.NonEmptyString,
})
type DictationTranscription = typeof DictationTranscriptionSchema.Type

const DICTATION_KEY = "dictation" as const

export const OuterDictationResource = Resource.define({
  id: "outer.dictation.selection",
  input: OuterDictationResourceInputSchema,
  value: DictationSelectionSchema,
  failure: OuterClientDictationUnavailable,
  requires: [OuterClientDictation] as const,
  key: {
    codec: Schema.String,
    select: (input) =>
      `${DICTATION_KEY}:${input.space ?? ""}:${input.refreshKey ?? ""}`,
  },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: typeof OuterDictationResourceInputSchema.Type
    readonly key: string
    readonly publish: ResourceObserverPublisher<DictationSelection>
  }): Effect.Effect<
    void,
    OuterClientDictationUnavailable,
    OuterClientDictation | Scope.Scope
  > =>
    Effect.gen(function* () {
      const dictation = yield* OuterClientDictation
      yield* dictation.observe({
        publish: input.publish,
        space: input.input.space,
      })
    }),
})

const DictationSelectInputSchema = Schema.Struct({
  version: Schema.Literal(1),
  dictationServiceId: Schema.NullOr(Schema.NonEmptyString),
})
const DictationSelectSuccessSchema = Schema.Struct({
  version: Schema.Literal(1),
})
const DictationSelectFailureSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("dictation-select-failure"),
  reason: OuterClientDictationUnavailable.fields.reason,
  redacted: Schema.Literal(true),
})

export const DictationSelectAction = Action.define({
  id: "dictation.select",
  input: DictationSelectInputSchema,
  success: DictationSelectSuccessSchema,
  failure: DictationSelectFailureSchema,
  requires: [OuterClientDictation],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: () => ({ label: "The dictation service could not be saved." }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const dictation = yield* OuterClientDictation
      yield* dictation
        .select({ dictationServiceId: input.dictationServiceId })
        .pipe(
          Effect.mapError(
            (failure) =>
              ({
                version: 1,
                _tag: "dictation-select-failure",
                reason: failure.reason,
                redacted: true,
              }) as const,
          ),
        )
      return { version: 1 as const }
    }),
})

const DictationTranscribeInputSchema = Schema.Struct({
  version: Schema.Literal(1),
  requestId: Schema.optional(Schema.NonEmptyString),
  transcription: DictationTranscriptionSchema,
})
const DictationTranscribeSuccessSchema = Schema.Struct({
  version: Schema.Literal(1),
  requestId: Schema.optional(Schema.NonEmptyString),
  text: Schema.String,
})
const DictationTranscribeFailureSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("dictation-transcribe-failure"),
  requestId: Schema.optional(Schema.NonEmptyString),
  reason: OuterClientDictationUnavailable.fields.reason,
  redacted: Schema.Literal(true),
})

export const DictationTranscribeAction = Action.define({
  id: "dictation.transcribe",
  input: DictationTranscribeInputSchema,
  success: DictationTranscribeSuccessSchema,
  failure: DictationTranscribeFailureSchema,
  requires: [OuterClientDictation],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({
      label: Schema.String,
      requestId: Schema.optional(Schema.NonEmptyString),
    }),
    map: (failure) => ({
      label: "Your dictation could not be transcribed. Please try again.",
      requestId: failure.requestId,
    }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const dictation = yield* OuterClientDictation
      const text = yield* dictation.transcribe(input.transcription).pipe(
        Effect.mapError(
          (failure) =>
            ({
              version: 1,
              _tag: "dictation-transcribe-failure",
              requestId: input.requestId,
              reason: failure.reason,
              redacted: true,
            }) as const,
        ),
      )
      return { version: 1 as const, requestId: input.requestId, text }
    }),
})

export const DictationCommandSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("list"),
    space: Schema.optional(Schema.NonEmptyString),
  }),
  Schema.Struct({
    kind: Schema.Literal("select"),
    dictationServiceId: Schema.NullOr(Schema.NonEmptyString),
  }),
  Schema.Struct({
    kind: Schema.Literal("transcribe"),
    transcription: DictationTranscriptionSchema,
  }),
])
export type DictationCommand = typeof DictationCommandSchema.Type
export const DictationResultSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("success"),
    selection: DictationSelectionSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("transcribed"),
    text: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("failed"),
    failure: OuterClientDictationUnavailable,
  }),
])
export type DictationResult = typeof DictationResultSchema.Type

export const makeDictationLayer = (
  invoke: (command: DictationCommand) => Promise<DictationResult>,
) =>
  Layer.effect(
    OuterClientDictation,
    Effect.gen(function* () {
      const semaphore = yield* Semaphore.make(1)
      const subscribers = new Set<
        ResourceObserverPublisher<DictationSelection>
      >()
      const send = (command: DictationCommand) =>
        Effect.tryPromise(() => invoke(command)).pipe(
          Effect.timeout("2 minutes"),
          Effect.flatMap(Schema.decodeUnknownEffect(DictationResultSchema)),
          Effect.mapError(() => dictationUnavailable("dictation-unavailable")),
        )
      const request = (command: DictationCommand) =>
        send(command).pipe(
          Effect.flatMap((result) =>
            result.kind === "success"
              ? Effect.succeed(result.selection)
              : Effect.fail(
                  result.kind === "failed"
                    ? result.failure
                    : dictationUnavailable("dictation-unavailable"),
                ),
          ),
        )
      return {
        observe: ({ publish, space }) =>
          Effect.gen(function* () {
            yield* semaphore.withPermit(
              Effect.gen(function* () {
                const selection = yield* request(
                  space === undefined
                    ? { kind: "list" }
                    : { kind: "list", space },
                )
                yield* publish.initial(selection)
                yield* publish.drain
                subscribers.add(publish)
                yield* Effect.addFinalizer(() =>
                  Effect.sync(() => {
                    subscribers.delete(publish)
                  }),
                )
              }),
            )
            yield* Effect.never
          }),
        select: ({ dictationServiceId }) =>
          semaphore.withPermit(
            Effect.gen(function* () {
              const selection = yield* request({
                kind: "select",
                dictationServiceId,
              })
              yield* Effect.forEach(
                subscribers,
                (subscriber) => subscriber.live(selection),
                { discard: true },
              )
            }),
          ),
        transcribe: (transcription) =>
          send({ kind: "transcribe", transcription }).pipe(
            Effect.flatMap((result) =>
              result.kind === "transcribed"
                ? Effect.succeed(result.text)
                : Effect.fail(
                    result.kind === "failed"
                      ? result.failure
                      : dictationUnavailable("transcription-failed"),
                  ),
            ),
          ),
      }
    }),
  )

const dictationPath = "/gateway/v1/internal/users/me/dictation"
const transcriptionPath = "/gateway/v1/internal/users/me/transcription"

const transcribeOverGateway = (
  request: ClientGatewayFetch,
  transcription: DictationTranscription,
) =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise((signal) =>
      request({
        method: "POST",
        path: transcriptionPath,
        body: {
          dataBase64: transcription.dataBase64,
          mimeType: transcription.mimeType,
          filename: transcription.mimeType.includes("wav")
            ? "dictation.wav"
            : "dictation.webm",
          dictationServiceId: transcription.dictationServiceId,
          spaceSlug: transcription.spaceSlug,
        },
        signal,
      }),
    )
    if (response.status < 200 || response.status >= 300)
      return yield* Effect.fail(dictationUnavailable("transcription-failed"))
    const result = yield* Schema.decodeUnknownEffect(
      Schema.Struct({
        ok: Schema.Literal(true),
        data: TranscriptionResultSchema,
      }),
    )(response.body)
    return { kind: "transcribed" as const, text: result.data.text.trim() }
  }).pipe(
    Effect.timeout("100 seconds"),
    Effect.catch(() =>
      Effect.succeed({
        kind: "failed" as const,
        failure: dictationUnavailable("transcription-failed"),
      }),
    ),
  )

const selectionOverGateway = (
  request: ClientGatewayFetch,
  command: Exclude<DictationCommand, { readonly kind: "transcribe" }>,
) =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise((signal) =>
      request(
        command.kind === "select"
          ? {
              method: "POST",
              path: `${dictationPath}/service`,
              body: { dictationServiceId: command.dictationServiceId },
              signal,
            }
          : {
              method: "GET",
              path:
                command.space === undefined
                  ? dictationPath
                  : `${dictationPath}?space=${encodeURIComponent(command.space)}`,
              signal,
            },
      ),
    )
    if (response.status < 200 || response.status >= 300)
      return yield* Effect.fail(dictationUnavailable("dictation-unavailable"))
    const result = yield* Schema.decodeUnknownEffect(
      Schema.Struct({
        ok: Schema.Literal(true),
        data: DictationSelectionSchema,
      }),
    )(response.body)
    return { kind: "success" as const, selection: result.data }
  }).pipe(
    Effect.timeout("25 seconds"),
    Effect.catch(() =>
      Effect.succeed({
        kind: "failed" as const,
        failure: dictationUnavailable("dictation-unavailable"),
      }),
    ),
  )

export const makeDictationGatewayCommand =
  (input: { readonly request: ClientGatewayFetch }) =>
  (value: DictationCommand): Effect.Effect<DictationResult> =>
    Schema.decodeUnknownEffect(DictationCommandSchema, {
      onExcessProperty: "error",
    })(value).pipe(
      Effect.flatMap(
        (command): Effect.Effect<DictationResult> =>
          command.kind === "transcribe"
            ? transcribeOverGateway(input.request, command.transcription)
            : selectionOverGateway(input.request, command),
      ),
      Effect.catch(() =>
        Effect.succeed({
          kind: "failed" as const,
          failure: dictationUnavailable("dictation-unavailable"),
        }),
      ),
    )

export { DictationSelectionSchema, type DictationSelection }
