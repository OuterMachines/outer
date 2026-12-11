import { Buffer } from "node:buffer"
import {
  GatewayRequestAuth,
  McpTranscriptionRequestSchema,
  type TranscriptionRequestInput,
  TranscriptionRequestInputSchema,
  type TranscriptionResult,
  TranscriptionResultSchema,
  TranscriptionService,
  UsersAuthService,
} from "@outer/gate"
import type { SpaceRulesDictation } from "@outer/gate/contracts/space-rules"
import type { RunnerHostMcpRequestResult } from "@outer/services/sandbox"
import type {
  RuntimeTranscriptionInput,
  RuntimeTranscriptionServiceApi,
} from "@outer/services/transcription"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { Data, Effect, Layer, Option, Schema, type Types } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import {
  COMPUTER_TRANSCRIPTION_PEER_MAXIMUM_BYTES,
  type ComputerTranscriptionPeerReply,
  type ComputerTranscriptionPeerRequest,
} from "@outer/gate/contracts/computer-setup"
import {
  transcribeOnAnotherComputer,
  transcriptionPlacement,
} from "#outer/apps/services/computer-transcription"
import { capturedServices } from "#outer/effect/captured-services"
import {
  metadataString,
  providerCapabilities,
} from "#outer/plugins/runtime-source-schema"
import { listActiveGatewayPluginRuntimeSourcesForUser } from "#outer/plugins/plugin-sources"
import { artifactTranscriptionRuntime } from "#outer/runtime/services/plugin-runtime/artifact-service-proxies"
import { spaceRulesForSpace } from "#outer/spaces/space-rules"
import { TaskPlaces, taskPlaceFiles } from "#outer/execution-host/task-places"
import {
  readRunnerFilePages,
  type RunnerFilePage,
} from "#outer/task/invocation/runtime/place-runner-service"
import { spaceIdOrMain } from "#outer/spaces/designations"
import { messageFromUnknown } from "#outer/shared/message-from-unknown"
import { audioForService } from "#outer/apps/services/transcription-audio"
import {
  readSpaceDictationState,
  spaceAgentDictation,
} from "#outer/apps/services/dictation-service"
import {
  listDictationServices,
  resolveSelectedDictation,
} from "#outer/apps/services/dictation-selection"

export class TranscriptionRefused extends Data.TaggedError(
  "TranscriptionRefused",
)<{
  readonly code:
    | "person_mismatch"
    | "person_required"
    | "service_not_selected"
    | "audio_required"
    | "service_unavailable"
    | "audio_unconvertible"
  readonly message: string
}> {}

const decodeTranscriptionInput = Schema.decodeUnknownSync(
  TranscriptionRequestInputSchema,
)
const decodeTranscriptionResult = Schema.decodeUnknownSync(
  TranscriptionResultSchema,
)
const RuntimeDictationServiceRecordSchema = Schema.Struct({
  dictationServiceId: Schema.String,
  transcriptionServiceId: Schema.optional(Schema.String),
})

function stringOrEmpty(value: string | undefined): string {
  return value?.trim() ?? ""
}

function explicitTranscriptionPersonId(inputPersonId: string) {
  return Effect.gen(function* () {
    const personId = inputPersonId
    const requestAuth = yield* Effect.serviceOption(GatewayRequestAuth)
    if (
      Option.isSome(requestAuth) &&
      requestAuth.value.auth &&
      requestAuth.value.auth.personId !== personId
    ) {
      return yield* new TranscriptionRefused({
        code: "person_mismatch",
        message: "Transcription operation user does not match request auth.",
      })
    }
    return personId
  })
}

function resolveTranscriptionPersonId(input: TranscriptionRequestInput) {
  return Effect.gen(function* () {
    const inputPersonId = input.personId?.trim()
    if (inputPersonId)
      return yield* explicitTranscriptionPersonId(inputPersonId)
    const auth = yield* UsersAuthService
    const personId = yield* auth.currentPersonId()
    if (personId) return personId
    return yield* new TranscriptionRefused({
      code: "person_required",
      message: "Transcription operation requires a user context.",
    })
  })
}

function selectedTranscriptionService(input: TranscriptionRequestInput) {
  return Effect.gen(function* () {
    const transcriptionServiceId = stringOrEmpty(input.transcriptionServiceId)
    if (transcriptionServiceId) return transcriptionServiceId
    const dictationServiceId = stringOrEmpty(input.dictationServiceId)
    if (dictationServiceId) {
      const personId = yield* resolveTranscriptionPersonId(input)
      const backing = yield* backingTranscriptionServiceForDictationService({
        personId,
        dictationServiceId,
      })
      if (backing) return backing
    }
    const providerId = stringOrEmpty(input.providerId)
    if (providerId) return providerId
    const explicitService = input.service?.trim()
    if (explicitService) return explicitService
    if (input.inferSelectedDictationService) {
      const personId = yield* resolveTranscriptionPersonId(input)
      const state = yield* readSpaceDictationState({
        personId,
        spaceSlug: stringOrEmpty(input.spaceSlug) || null,
      })
      const selected = resolveSelectedDictation({
        state,
        services: yield* listDictationServices({ personId }),
      })
      if (selected === null) return null
      return (
        selected.transcriptionServiceId ??
        (yield* backingTranscriptionServiceForDictationService({
          personId,
          dictationServiceId: selected.dictationServiceId,
        }))
      )
    }
    return null
  })
}

function runtimeSourcesForService(input: {
  readonly personId: string
  readonly transcriptionServiceId: string
}) {
  return Effect.gen(function* () {
    return (yield* listActiveGatewayPluginRuntimeSourcesForUser(
      input.personId,
    )).filter((source) =>
      providerCapabilities(source.providers, "transcription_service").some(
        (provide) =>
          metadataString(provide.transcriptionServiceId) ===
            input.transcriptionServiceId ||
          metadataString(provide.id) === input.transcriptionServiceId,
      ),
    )
  })
}

function backingTranscriptionServiceForDictationService(input: {
  readonly personId: string
  readonly dictationServiceId: string
}) {
  return Effect.gen(function* () {
    const dictationServiceId = input.dictationServiceId.trim()
    if (!dictationServiceId) return null
    for (const source of yield* listActiveGatewayPluginRuntimeSourcesForUser(
      input.personId,
    )) {
      for (const record of providerCapabilities(
        source.providers,
        "dictation_service",
      )) {
        const decoded = Schema.decodeUnknownOption(
          RuntimeDictationServiceRecordSchema,
        )(record)
        if (decoded._tag === "None") continue
        if (decoded.value.dictationServiceId.trim() !== dictationServiceId) {
          continue
        }
        return decoded.value.transcriptionServiceId?.trim() || null
      }
    }
    return null
  })
}

function resolveRuntime(input: {
  readonly personId: string
  readonly spaceId: string
  readonly transcriptionServiceId: string
}) {
  return Effect.gen(function* () {
    for (const source of yield* runtimeSourcesForService({
      personId: input.personId,
      transcriptionServiceId: input.transcriptionServiceId,
    })) {
      return yield* artifactTranscriptionRuntime({
        source,
        personId: input.personId,
        spaceId: input.spaceId,
        transcriptionServiceId: input.transcriptionServiceId,
      })
    }
    return null
  })
}

function fileServiceForMime(mimeType: string): string {
  if (mimeType.includes("wav")) return "wav"
  if (mimeType.includes("webm")) return "webm"
  if (mimeType.includes("mpeg") || mimeType.includes("mp3")) return "mp3"
  if (mimeType.includes("mp4")) return "mp4"
  if (mimeType.includes("ogg")) return "ogg"
  return "bin"
}

function dictationHint(input: {
  readonly personId: string
  readonly spaceId: string
}) {
  return Effect.gen(function* () {
    const agent = (yield* spaceAgentDictation(input)).dictation
    const space = (yield* spaceRulesForSpace(input.spaceId))?.file.dictation
    const model = space?.model ?? agent?.model
    const words = space?.words
    const hint: Types.Mutable<SpaceRulesDictation> = {}
    if (model !== undefined) hint.model = model
    if (words !== undefined) hint.words = words
    return hint
  })
}

function recordingFormatOf(input: {
  readonly personId: string
  readonly transcriptionServiceId: string
}) {
  return Effect.gen(function* () {
    for (const source of yield* listActiveGatewayPluginRuntimeSourcesForUser(
      input.personId,
    ))
      for (const record of providerCapabilities(
        source.providers,
        "dictation_service",
      ))
        if (
          metadataString(record.transcriptionServiceId) ===
            input.transcriptionServiceId &&
          metadataString(record.recordingFormat) !== null
        )
          return metadataString(record.recordingFormat)
    return null
  })
}

function transcribeWithRuntime(input: {
  readonly decoded: TranscriptionRequestInput
  readonly service: RuntimeTranscriptionServiceApi
  readonly hint: SpaceRulesDictation | undefined
  readonly transcriptionServiceId: string
  readonly recordingFormat: string | null
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const mimeType =
      stringOrEmpty(input.decoded.mimeType) ||
      stringOrEmpty(input.decoded.mime) ||
      "application/octet-stream"
    const filename =
      stringOrEmpty(input.decoded.filename) ||
      `dictation.${fileServiceForMime(mimeType)}`
    const tempRoot = yield* fileSystem.makeTempDirectory({
      prefix: "outer-transcription-",
    })
    const rawExt = path.extname(filename).replace(/[^a-zA-Z0-9.]/g, "")
    const safeExt =
      rawExt.startsWith(".") && rawExt.length > 1 && rawExt.length <= 16
        ? rawExt.toLowerCase()
        : `.${fileServiceForMime(mimeType)}`
    const filePath = path.join(tempRoot, `input${safeExt}`)
    return yield* Effect.gen(function* () {
      yield* fileSystem.writeFile(
        filePath,
        Buffer.from(input.decoded.dataBase64 ?? "", "base64"),
      )
      const audio = yield* audioForService({
        path: filePath,
        filename,
        mimeType,
        service: input.transcriptionServiceId,
        recordingFormat: input.recordingFormat,
      }).pipe(
        Effect.mapError(
          (cause) =>
            new TranscriptionRefused({
              code: "audio_unconvertible",
              message: cause.message,
            }),
        ),
      )
      const request: Types.Mutable<RuntimeTranscriptionInput> = {
        path: audio.path,
        filename: audio.filename,
        mimeType: audio.mimeType,
      }
      if (input.hint?.model) request.model = input.hint.model
      if (input.hint?.words?.length) request.words = input.hint.words
      return yield* Effect.promise(() => input.service.transcribeFile(request))
    }).pipe(
      Effect.ensuring(
        fileSystem
          .remove(tempRoot, { recursive: true, force: true })
          .pipe(Effect.ignore),
      ),
    )
  }).pipe(Effect.provide(BunFileSystem.layer), Effect.provide(BunPath.layer))
}

function placeTranscription(input: {
  readonly personId: string
  readonly transcriptionServiceId: string
}) {
  return Effect.gen(function* () {
    const source = (yield* runtimeSourcesForService(input))[0]
    return source === undefined
      ? ({ kind: "here" } as const)
      : yield* transcriptionPlacement({
          personId: input.personId,
          pluginId: source.pluginId,
        })
  })
}

export function answerComputerTranscription(
  input: ComputerTranscriptionPeerRequest,
) {
  return Effect.gen(function* () {
    const personId = input.person.contextIdentityId
    const placed = yield* placeTranscription({
      personId,
      transcriptionServiceId: input.transcriptionServiceId,
    })
    if (placed.kind !== "here")
      return {
        kind: "refused",
        message: "This computer is not set up for this service.",
      } satisfies ComputerTranscriptionPeerReply
    const spaceId = yield* spaceIdOrMain(personId, input.space)
    const runtime = yield* resolveRuntime({
      personId,
      spaceId,
      transcriptionServiceId: input.transcriptionServiceId,
    })
    if (!runtime)
      return {
        kind: "refused",
        message: `Transcription service "${input.transcriptionServiceId}" is unavailable on this computer.`,
      } satisfies ComputerTranscriptionPeerReply
    const result = yield* transcribeWithRuntime({
      decoded: decodeTranscriptionInput({
        dataBase64: input.dataBase64,
        mimeType: input.mimeType,
        ...(input.filename === undefined ? {} : { filename: input.filename }),
      }),
      service: runtime,
      hint: yield* dictationHint({ personId, spaceId }),
      transcriptionServiceId: input.transcriptionServiceId,
      recordingFormat: yield* recordingFormatOf({
        personId,
        transcriptionServiceId: input.transcriptionServiceId,
      }),
    })
    return {
      kind: "transcribed",
      text: result.text,
      model: result.model,
      backend: result.backend,
      durationSeconds: result.durationSeconds,
    } satisfies ComputerTranscriptionPeerReply
  }).pipe(
    Effect.catch((cause) =>
      Effect.succeed({
        kind: "refused",
        message: messageFromUnknown(cause),
      } satisfies ComputerTranscriptionPeerReply),
    ),
  )
}

function transcribeAudio(input: TranscriptionRequestInput) {
  return Effect.gen(function* () {
    const decoded = decodeTranscriptionInput(input)
    const explicitPersonId = decoded.personId?.trim()
      ? yield* explicitTranscriptionPersonId(decoded.personId)
      : null
    const selectedService = yield* selectedTranscriptionService(decoded)
    if (decoded.text?.trim()) {
      const given: Types.Mutable<TranscriptionResult> = {
        text: decoded.text.trim(),
        model: stringOrEmpty(decoded.model) || selectedService || "none",
        backend: stringOrEmpty(decoded.backend) || selectedService || "none",
        durationSeconds: decoded.durationSeconds ?? 0,
      }
      if (selectedService) given.transcriptionServiceId = selectedService
      return decodeTranscriptionResult(given)
    }
    if (!selectedService) {
      return yield* new TranscriptionRefused({
        code: "service_not_selected",
        message: "No transcription service is selected for this space.",
      })
    }
    if (!decoded.dataBase64) {
      return yield* new TranscriptionRefused({
        code: "audio_required",
        message: "Transcription requires audio content.",
      })
    }
    const personId =
      explicitPersonId ?? (yield* resolveTranscriptionPersonId(decoded))
    const spaceId = yield* spaceIdOrMain(
      personId,
      stringOrEmpty(decoded.spaceSlug) || null,
    )
    const placed = yield* placeTranscription({
      personId,
      transcriptionServiceId: selectedService,
    })
    if (placed.kind === "nowhere")
      return yield* new TranscriptionRefused({
        code: "service_unavailable",
        message: placed.reason,
      })
    if (placed.kind === "elsewhere") {
      const reply = yield* transcribeOnAnotherComputer({
        personId,
        computers: placed.computers,
        request: {
          space: spaceId,
          transcriptionServiceId: selectedService,
          dataBase64: decoded.dataBase64,
          mimeType:
            stringOrEmpty(decoded.mimeType) ||
            stringOrEmpty(decoded.mime) ||
            "application/octet-stream",
          ...(stringOrEmpty(decoded.filename)
            ? { filename: stringOrEmpty(decoded.filename) }
            : {}),
        },
      })
      if (reply.kind === "refused")
        return yield* new TranscriptionRefused({
          code: "service_unavailable",
          message: reply.message,
        })
      return decodeTranscriptionResult({
        text: reply.text,
        model: reply.model,
        backend: reply.backend,
        durationSeconds: reply.durationSeconds,
        transcriptionServiceId: selectedService,
      })
    }
    const runtime = yield* resolveRuntime({
      personId,
      spaceId,
      transcriptionServiceId: selectedService,
    })
    if (!runtime) {
      return yield* new TranscriptionRefused({
        code: "service_unavailable",
        message: `Transcription service "${selectedService}" is unavailable for this space.`,
      })
    }
    const result = yield* transcribeWithRuntime({
      decoded,
      service: runtime,
      hint: yield* dictationHint({ personId, spaceId }),
      transcriptionServiceId: selectedService,
      recordingFormat: yield* recordingFormatOf({
        personId,
        transcriptionServiceId: selectedService,
      }),
    })
    return decodeTranscriptionResult({
      ...result,
      transcriptionServiceId: selectedService,
    })
  })
}

export const outerTranscriptionServiceLayer = Layer.effect(
  TranscriptionService,
  Effect.gen(function* () {
    const services =
      yield* capturedServices<
        Effect.Services<ReturnType<typeof transcribeAudio>>
      >()
    return TranscriptionService.of({
      transcribe: (input) =>
        transcribeAudio(input).pipe(Effect.provide(services)),
    })
  }),
)

const TRANSCRIPTION_FILE_MAXIMUM_BYTES =
  (COMPUTER_TRANSCRIPTION_PEER_MAXIMUM_BYTES / 4) * 3

function taskDefaultPlace(taskId: string) {
  return Effect.gen(function* () {
    const places = yield* Effect.serviceOption(TaskPlaces)
    const place = Option.isNone(places)
      ? undefined
      : yield* places.value.placeInUseQuiet(taskId)
    if (place === undefined)
      return yield* Effect.fail(
        new Error(
          "This Task has no place in use to read the file from; name one with place.",
        ),
      )
    return place
  })
}

function placeFilePages(input: {
  readonly taskId: string
  readonly attemptId: string
  readonly runnerPlace: string | undefined
  readonly place: string
  readonly path: string
  readonly use: string
}) {
  return Effect.gen(function* () {
    const places = yield* Effect.serviceOption(TaskPlaces)
    const key = Option.isNone(places)
      ? input.place
      : yield* places.value.keyOf(input.taskId, input.place)
    if (key === input.runnerPlace) {
      const pages = yield* readRunnerFilePages({
        attemptId: input.attemptId,
        path: input.path,
      })
      return { first: pages.first, read: pages.page }
    }
    if (Option.isNone(places))
      return yield* Effect.fail(
        new Error(
          "This Gateway does not reach a Task's places, so the file was not read.",
        ),
      )
    const files = taskPlaceFiles(places.value, input.taskId, input.use)
    const read = (offset: number) =>
      files.read({ place: input.place, path: input.path, offset })
    return { first: yield* read(0), read }
  })
}

function assembledFile(input: {
  readonly first: RunnerFilePage
  readonly read: (offset: number) => Effect.Effect<RunnerFilePage, Error>
  readonly path: string
  readonly where: string
  readonly maximumBytes: number
  readonly use: string
}) {
  return Effect.gen(function* () {
    const first = input.first
    if (first.sizeBytes > input.maximumBytes)
      return yield* Effect.fail(
        new Error(
          `${input.path} in ${input.where} is ${String(first.sizeBytes)} bytes; a file over ${String(input.maximumBytes)} bytes is not ${input.use}.`,
        ),
      )
    const bytes = new Uint8Array(first.sizeBytes)
    let offset = 0
    let page = first
    while (offset < first.sizeBytes) {
      if (
        page.sizeBytes !== first.sizeBytes ||
        page.revision !== first.revision
      )
        return yield* Effect.fail(
          new Error(
            `${input.path} changed in ${input.where} while it was being read, so it was not ${input.use}.`,
          ),
        )
      if (
        page.bytes.length === 0 ||
        offset + page.bytes.length > first.sizeBytes
      )
        return yield* Effect.fail(
          new Error(
            `${input.where} did not answer with the whole of ${input.path}, so it was not ${input.use}.`,
          ),
        )
      bytes.set(page.bytes, offset)
      offset += page.bytes.length
      if (offset < first.sizeBytes) page = yield* input.read(offset)
    }
    return bytes
  })
}

export function readTaskPlaceFile(input: {
  readonly taskId: string
  readonly attemptId: string
  readonly runnerPlace: string | undefined
  readonly place: string | undefined
  readonly path: string
  readonly maximumBytes: number
  readonly use: string
}) {
  return Effect.gen(function* () {
    const place = input.place ?? (yield* taskDefaultPlace(input.taskId))
    const { first, read } = yield* placeFilePages({ ...input, place })
    return yield* assembledFile({ ...input, first, read, where: place })
  })
}

export function readAttemptFolderFile(input: {
  readonly attemptId: string
  readonly path: string
  readonly maximumBytes: number
  readonly use: string
}) {
  return Effect.gen(function* () {
    const pages = yield* readRunnerFilePages({
      attemptId: input.attemptId,
      path: input.path,
    })
    return yield* assembledFile({
      ...input,
      first: pages.first,
      read: pages.page,
      where: "this Task's folder",
    })
  })
}

export function answerTranscriptionRequest(input: {
  readonly spaceId: string
  readonly taskId: string
  readonly attemptId: string
  readonly runnerPlace: string | undefined
  readonly callId: string
  readonly params: unknown
}) {
  return Effect.gen(function* () {
    const request = yield* Schema.decodeUnknownEffect(
      McpTranscriptionRequestSchema,
    )(input.params, { onExcessProperty: "error" }).pipe(
      Effect.mapError(
        () =>
          new Error(
            "A transcription request names only its call, the audio file's path, its place and its media type.",
          ),
      ),
    )
    if (request.callId !== input.callId)
      return yield* Effect.fail(
        new Error("A transcription request answers only its own call."),
      )
    const audio = yield* readTaskPlaceFile({
      taskId: input.taskId,
      attemptId: input.attemptId,
      runnerPlace: input.runnerPlace,
      place: request.place,
      path: request.path,
      maximumBytes: TRANSCRIPTION_FILE_MAXIMUM_BYTES,
      use: "transcribed",
    })
    if (audio.length === 0)
      return yield* Effect.fail(
        new Error(
          `${request.path} is empty, so there is nothing to transcribe.`,
        ),
      )
    const transcription: Types.Mutable<TranscriptionRequestInput> = {
      spaceSlug: input.spaceId,
      inferSelectedDictationService: true,
      dataBase64: Buffer.from(audio).toString("base64"),
      mimeType: request.mimeType,
      filename: yield* Path.pipe(
        Effect.map((path) => path.basename(request.path)),
        Effect.provide(BunPath.layer),
      ),
    }
    const transcribed = yield* transcribeAudio(transcription)
    const answered: RunnerHostMcpRequestResult = {
      ok: true,
      result: { ...transcribed },
    }
    return answered
  }).pipe(
    Effect.catch((cause) =>
      Effect.succeed<RunnerHostMcpRequestResult>({
        ok: false,
        code: "transcription_refused",
        message: messageFromUnknown(cause),
      }),
    ),
  )
}
