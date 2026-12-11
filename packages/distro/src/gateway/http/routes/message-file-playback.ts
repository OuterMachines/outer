import { personRef } from "@outer/gate/contracts/context-identity"
import { UsersAuthService } from "@outer/gate"
import {
  messageFilePlaybackPath,
  messageFilePlaybackTicket,
} from "@outer/gate/contracts/task-files"
import { DateTime, Effect, Option } from "effect"
import { HttpServerResponse } from "effect/http"
import { readStoredImageDimensions } from "#outer/conversation/image-dimensions"
import { messageFileHere } from "#outer/conversation/message-file-fetch"
import { taskMessageFileNamed } from "#outer/conversation/message-file-read"
import { MessageFileStore } from "#outer/conversation/message-file-store"
import { MessageFileTickets } from "#outer/conversation/message-file-tickets"
import { messageFileBaseName } from "#outer/conversation/turn-attachments"
import { headersFor, notFound, ok } from "#outer/gateway/http/responses"
import {
  type GatewayNonApiHandlers,
  type GatewayOperationHandlers,
  type GatewayRouteContext,
  type GatewayRouteInput,
  routeParameter,
} from "#outer/gateway/http/routes/context"
import { nativeRootSpaceVisible } from "#outer/gateway/http/routes/native-root-space-visibility"
import { NO_TASK_CONTENT } from "#outer/task/projections/content"
import { TaskQueryService } from "#outer/task/queries/service"
import { viewerVisibleTask } from "#outer/task/queries/viewer-visible-task"

export function messageFileVisibleTo(input: {
  readonly personId: string
  readonly taskId: string
  readonly sha256: string
}) {
  return Effect.gen(function* () {
    const reader = { kind: "person" as const, personId: input.personId }
    const task = yield* viewerVisibleTask({
      queries: yield* TaskQueryService,
      taskId: input.taskId,
      ownerPrincipal: personRef(input.personId),
      reader,
      window: NO_TASK_CONTENT,
    })
    const store = yield* Effect.serviceOption(MessageFileStore)
    if (Option.isNone(task) || Option.isNone(store)) return Option.none()
    const named = yield* taskMessageFileNamed({
      reader,
      task: task.value,
      sha256: input.sha256,
    }).pipe(Effect.orElseSucceed(() => Option.none()))
    if (Option.isNone(named)) return Option.none()
    return Option.some({
      personId: input.personId,
      file: named.value.file,
      carrier: named.value.carrier,
      store: store.value,
    })
  })
}

function messageFileHeldHere(input: {
  readonly personId: string
  readonly taskId: string
  readonly sha256: string
}) {
  return Effect.gen(function* () {
    const named = yield* messageFileVisibleTo(input)
    if (Option.isNone(named)) return Option.none()
    const here = yield* messageFileHere(named.value).pipe(
      Effect.provideService(MessageFileStore, named.value.store),
    )
    return here ? named : Option.none()
  })
}

function currentPersonId(context: GatewayRouteContext) {
  if (context.auth?.personId) return Effect.succeed(context.auth.personId)
  return UsersAuthService.pipe(Effect.flatMap((auth) => auth.currentPersonId()))
}

function issuePlayback(input: GatewayRouteInput) {
  const { options, request } = input
  return Effect.gen(function* () {
    const personId = yield* currentPersonId(input)
    const taskId = routeParameter(input, "taskId")
    const tickets = yield* Effect.serviceOption(MessageFileTickets)
    const held = yield* messageFileHeldHere({
      personId,
      taskId,
      sha256: routeParameter(input, "sha256"),
    })
    if (Option.isNone(held) || Option.isNone(tickets))
      return notFound(request, options)
    const issued = yield* tickets.value.issue({
      personId,
      taskId,
      file: held.value.file,
    })
    const dimensions = yield* readStoredImageDimensions(
      held.value.store,
      held.value.file,
    )
    const expiresAt = DateTime.formatIso(
      DateTime.makeUnsafe(issued.expiresAtMillis),
    )
    return ok(
      request,
      options,
      Option.isSome(dimensions)
        ? {
            path: messageFilePlaybackPath(issued.ticket),
            expiresAt,
            width: dimensions.value.width,
            height: dimensions.value.height,
          }
        : {
            path: messageFilePlaybackPath(issued.ticket),
            expiresAt,
          },
    )
  })
}

type ByteRange = { readonly offset: number; readonly length: number }

const singleByteRange = /^bytes=(\d*)-(\d*)$/u

function requestedRange(
  header: string | undefined,
  sizeBytes: number,
): Option.Option<ByteRange> | "unsatisfiable" {
  if (header === undefined) return Option.none()
  const parts = singleByteRange.exec(header.trim())
  if (parts === null) return Option.none()
  const [, first = "", last = ""] = parts
  if (first === "" && last === "") return "unsatisfiable"
  if (first === "") {
    const suffix = Math.min(Number(last), sizeBytes)
    return suffix === 0
      ? "unsatisfiable"
      : Option.some({ offset: sizeBytes - suffix, length: suffix })
  }
  const offset = Number(first)
  if (offset >= sizeBytes) return "unsatisfiable"
  const end =
    last === "" ? sizeBytes - 1 : Math.min(Number(last), sizeBytes - 1)
  return end < offset
    ? "unsatisfiable"
    : Option.some({ offset, length: end - offset + 1 })
}

function servePlayback(input: GatewayRouteInput) {
  const { options, request } = input
  return Effect.gen(function* () {
    const ticket = messageFilePlaybackTicket(input.pathname)
    const tickets = yield* Effect.serviceOption(MessageFileTickets)
    const grant =
      ticket === undefined || Option.isNone(tickets)
        ? Option.none()
        : yield* tickets.value.redeem(ticket)
    if (Option.isNone(grant))
      return notFound(request, options, "This playback address has ended")
    const held = yield* messageFileHeldHere({
      personId: grant.value.personId,
      taskId: grant.value.taskId,
      sha256: grant.value.file.sha256,
    })
    if (Option.isNone(held))
      return notFound(request, options, "This playback address has ended")
    const { file, store } = held.value
    const baseHeaders = {
      ...headersFor(request, options),
      "accept-ranges": "bytes",
      "cache-control": "private, max-age=600",
      "content-disposition": `inline; filename="${messageFileBaseName(file.name)}"`,
      "x-content-type-options": "nosniff",
    }
    const headers = {
      ...baseHeaders,
      "content-security-policy":
        file.mediaType === "image/svg+xml"
          ? "default-src 'none'; style-src 'unsafe-inline'; sandbox"
          : "default-src 'none'; sandbox",
    }
    const range = requestedRange(request.headers["range"], file.sizeBytes)
    if (range === "unsatisfiable")
      return HttpServerResponse.empty({
        status: 416,
        headers: { ...headers, "content-range": `bytes */${file.sizeBytes}` },
      })
    if (Option.isNone(range))
      return HttpServerResponse.stream(store.stream(file), {
        contentType: file.mediaType,
        headers: { ...headers, "content-length": String(file.sizeBytes) },
      })
    const { offset, length } = range.value
    return HttpServerResponse.stream(store.streamRange(file, range.value), {
      status: 206,
      contentType: file.mediaType,
      headers: {
        ...headers,
        "content-length": String(length),
        "content-range": `bytes ${offset}-${offset + length - 1}/${file.sizeBytes}`,
      },
    })
  })
}

export const messageFilePlaybackOperations = {
  "task.messageFilePlayback": nativeRootSpaceVisible(issuePlayback),
} satisfies GatewayOperationHandlers

export const messageFilePlaybackNonApiRoutes = {
  "task.messageFilePlayback.serve": servePlayback,
} satisfies GatewayNonApiHandlers
