import { decodeRequest } from "#outer/gateway/http/request-decode"
import {
  DictationService,
  TranscriptionRequestInputSchema,
  TranscriptionService,
  UsersAuthService,
} from "@outer/gate"
import { ByteSize, Effect, Predicate } from "effect"
import { HttpIncomingMessage } from "effect/http"
import {
  dictationSelection,
  listDictationServices,
} from "#outer/apps/services/dictation-selection"
import { nullableStringField } from "#outer/gateway/http/fields"
import { spaceSlugOrMain } from "#outer/spaces/designations"
import {
  DictationNeedsAgent,
  readSpaceDictationState,
} from "#outer/apps/services/dictation-service"
import {
  badRequest,
  ok,
  readJsonBody,
  refusal,
} from "#outer/gateway/http/responses"
import type {
  GatewayOperationHandlers,
  GatewayRouteContext,
  GatewayRouteInput,
} from "#outer/gateway/http/routes/context"
import * as Base64 from "effect/encoding/Base64"

const decodeTranscriptionInput = decodeRequest(TranscriptionRequestInputSchema)

function headerString(
  headers: Record<string, string | undefined>,
  name: string,
): string | undefined {
  const value = headers[name.toLowerCase()] ?? headers[name]
  return Predicate.isString(value) && value.trim() ? value.trim() : undefined
}

const MAX_DICTATION_AUDIO_BYTES = 25 * 1024 * 1024

function readRawTranscriptionInput(
  context: GatewayRouteContext,
  personId: string,
) {
  return Effect.gen(function* () {
    const buffer = yield* context.request.arrayBuffer.pipe(
      Effect.provideService(
        HttpIncomingMessage.MaxBodySize,
        ByteSize.bytes(MAX_DICTATION_AUDIO_BYTES),
      ),
    )
    const headers = context.request.headers
    const mimeType =
      headerString(headers, "x-outer-mime-type") ??
      headerString(headers, "content-type") ??
      "application/octet-stream"
    return {
      personId,
      spaceSlug: yield* spaceSlugOrMain(
        personId,
        headerString(headers, "x-outer-space-slug"),
      ),
      filename: headerString(headers, "x-outer-filename") ?? "dictation.webm",
      mimeType,
      dictationServiceId: headerString(headers, "x-outer-dictation-service-id"),
      transcriptionServiceId: headerString(
        headers,
        "x-outer-transcription-service-id",
      ),
      inferSelectedDictationService: true,
      dataBase64: Base64.encode(new Uint8Array(buffer)),
      byteLength: buffer.byteLength,
    }
  })
}

function readTranscriptionInput(
  context: GatewayRouteContext,
  personId: string,
) {
  const contentType = headerString(context.request.headers, "content-type")
  if (contentType?.includes("application/json")) {
    return readJsonBody(context.request).pipe(
      Effect.map((body) => {
        const fields =
          Predicate.isObject(body) && !Array.isArray(body) ? body : {}
        return { ...fields, personId }
      }),
      Effect.flatMap((input) => decodeTranscriptionInput(input)),
    )
  }
  return readRawTranscriptionInput(context, personId).pipe(
    Effect.flatMap((input) => decodeTranscriptionInput(input)),
  )
}

function dictationPerson(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    const auth = yield* UsersAuthService
    return input.auth?.personId ?? (yield* auth.currentPersonId())
  })
}

function readDictation(input: GatewayRouteInput) {
  const { options, request } = input
  return Effect.gen(function* () {
    const dictation = yield* DictationService
    const personId = yield* dictationPerson(input)
    const services = yield* listDictationServices({ personId })
    const space = input.url.searchParams.get("space")
    const state =
      space === null || space.trim() === ""
        ? yield* dictation.getState({ personId })
        : yield* readSpaceDictationState({ personId, spaceSlug: space })
    return ok(request, options, dictationSelection(state, services))
  })
}

function selectDictationService(input: GatewayRouteInput) {
  const { options, request } = input
  return Effect.gen(function* () {
    const dictation = yield* DictationService
    const personId = yield* dictationPerson(input)
    const body = yield* readJsonBody(request)
    const selectedServiceId = nullableStringField(body, "dictationServiceId")
    const services = yield* listDictationServices({ personId })
    if (selectedServiceId) {
      const service = services.find(
        (candidate) => candidate.dictationServiceId === selectedServiceId,
      )
      if (!service?.available) {
        return badRequest(
          request,
          options,
          service?.reason ??
            `Dictation service "${selectedServiceId}" is not available.`,
        )
      }
    }
    return yield* dictation
      .updateState({
        personId,
        service: selectedServiceId,
        selectionMode: selectedServiceId ? "selected" : "none",
      })
      .pipe(
        Effect.map((state) =>
          ok(request, options, dictationSelection(state, services)),
        ),
        Effect.catchIf(
          (cause): cause is DictationNeedsAgent =>
            cause instanceof DictationNeedsAgent,
          (cause) =>
            Effect.succeed(
              refusal(request, options, {
                status: 409,
                code: "dictation_needs_agent",
                message: cause.message,
              }),
            ),
        ),
      )
  })
}

function transcribe(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    const transcription = yield* TranscriptionService
    const personId = yield* dictationPerson(input)
    return ok(
      input.request,
      input.options,
      yield* transcription.transcribe(
        yield* readTranscriptionInput(input, personId),
      ),
    )
  })
}

export const dictationOperations = {
  "users.me.dictation.get": readDictation,
  "users.me.dictation.service.set": selectDictationService,
  "users.me.transcription.post": transcribe,
} satisfies GatewayOperationHandlers
