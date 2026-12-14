import { personRef } from "@outer/gate/contracts/context-identity"
import type { AppTurnInput } from "@outer/gate/contracts/apps"
import { TaskTranscriptSchema } from "@outer/gate/contracts/task-transcript"
import { TurnOutcomeSchema } from "@outer/gate/contracts/turn-intake"
import { Effect, Option, Schema } from "effect"
import { isPersonalDevice } from "#outer/gateway/http/paired-device-operations"
import {
  badRequest,
  forbidden,
  notFound,
  ok,
  refusal,
} from "#outer/gateway/http/responses"
import type { GatewayRouteInput } from "#outer/gateway/http/routes/context"
import { remoteTaskProxyErrorResponse } from "#outer/gateway/http/routes/task"
import {
  callRemoteRoom,
  fetchRemoteSpaceSummary,
  findJoinedRemoteSpaceRow,
  lookupRememberedRemoteTaskSpace,
} from "#outer/spaces/shared-rooms/guest-room-proxy"
import { TaskQueryService } from "#outer/task/queries/service"

const Transcript = Schema.Struct({ data: TaskTranscriptSchema })
const Admitted = Schema.Struct({
  data: Schema.Struct({ outcome: TurnOutcomeSchema }),
})

function unavailable({ request, options }: GatewayRouteInput) {
  return refusal(request, options, {
    status: 503,
    code: "offline",
    message:
      "The shared Space is unavailable. Check the owner’s connection and try again.",
  })
}

function taskRoom(input: GatewayRouteInput, taskId: string) {
  return Effect.gen(function* () {
    const { auth } = input
    if (!auth || !isPersonalDevice(auth)) return null
    const room = lookupRememberedRemoteTaskSpace(auth.personId, taskId)
    if (room === null) return null
    const local = yield* (yield* TaskQueryService).getTask(taskId)
    return Option.isSome(local) ? null : room
  })
}

function readTranscript(
  input: GatewayRouteInput,
  personId: string,
  spaceRef: string,
  taskId: string,
  conversation: boolean,
) {
  const { request, options } = input
  const search = conversation ? "" : input.url.search
  return Effect.gen(function* () {
    const called = yield* callRemoteRoom({
      personId,
      spaceRef,
      method: "GET",
      path: `/tasks/${encodeURIComponent(taskId)}/transcript${search}`,
    })
    if (called.status === 404) return notFound(request, options)
    if (called.status === 403 || called.status === 401)
      return forbidden(
        request,
        options,
        "Access to the shared Space was declined.",
      )
    if (called.status !== 200) return unavailable(input)
    const result = Schema.decodeUnknownOption(Transcript)(called.body)
    if (Option.isNone(result)) return unavailable(input)
    const transcript = result.value.data
    return ok(
      request,
      options,
      conversation
        ? { viewer: personRef(personId), transcript, questions: [] }
        : transcript,
    )
  }).pipe(
    Effect.catchTag("GuestRoomProxyError", (error) =>
      Effect.succeed(remoteTaskProxyErrorResponse(input, error)),
    ),
  )
}

export function sharedAppConversation(input: GatewayRouteInput, slug: string) {
  const { auth, request, options } = input
  return Effect.gen(function* () {
    if (!auth || !isPersonalDevice(auth)) return notFound(request, options)
    const personId = auth.personId
    const room = yield* findJoinedRemoteSpaceRow(personId, slug)
    if (!room || (room.localSlug !== slug && room.spaceId !== slug))
      return notFound(request, options)
    const summary = yield* fetchRemoteSpaceSummary({ row: room })
    if (!summary || summary.spaceId !== room.spaceId)
      return room.status === "revoked"
        ? forbidden(request, options, "Access to the shared Space was revoked.")
        : unavailable(input)
    if (summary.activeThreadId === null)
      return ok(request, options, {
        viewer: personRef(personId),
        transcript: null,
        questions: [],
      })
    return yield* readTranscript(
      input,
      personId,
      room.spaceId,
      summary.activeThreadId,
      true,
    )
  }).pipe(
    Effect.catchTag("GuestRoomProxyError", (error) =>
      Effect.succeed(remoteTaskProxyErrorResponse(input, error)),
    ),
  )
}

export function sharedAppTranscript(input: GatewayRouteInput, taskId: string) {
  return Effect.gen(function* () {
    const room = yield* taskRoom(input, taskId)
    if (room === null || !input.auth) return null
    return yield* readTranscript(
      input,
      input.auth.personId,
      room,
      taskId,
      false,
    )
  })
}

export function submitSharedAppTurn(
  input: GatewayRouteInput,
  turn: AppTurnInput,
) {
  return Effect.gen(function* () {
    const { auth, request, options } = input
    if (!auth || !isPersonalDevice(auth) || turn.to.kind === "main") return null
    const personId = auth.personId
    const spaceRef =
      turn.to.kind === "space"
        ? turn.to.spaceId
        : yield* taskRoom(input, turn.to.taskId)
    if (!spaceRef || auth.appSpaceIds?.includes(spaceRef)) return null
    const room = yield* findJoinedRemoteSpaceRow(personId, spaceRef)
    if (!room || room.spaceId !== spaceRef) return null
    const { uploadReferences, ...body } = turn
    if (uploadReferences?.length || turn.call)
      return badRequest(
        request,
        options,
        "Calls and uploads require a Space on this Gateway.",
      )
    const called = yield* callRemoteRoom({
      personId,
      spaceRef,
      method: "POST",
      path: "/turns",
      body,
    })
    if (called.status === 403 || called.status === 401)
      return forbidden(
        request,
        options,
        "A shared Space requires contributor access to send messages.",
      )
    if (called.status === 409)
      return refusal(request, options, {
        status: 409,
        code: "conflict",
        message:
          "The shared Space could not take this message. Check the thread and try again.",
      })
    if (called.status === 400)
      return badRequest(
        request,
        options,
        "The shared Space declined this message.",
      )
    if (called.status !== 200 && called.status !== 201)
      return unavailable(input)
    const result = Schema.decodeUnknownOption(Admitted)(called.body)
    if (Option.isNone(result) || result.value.data.outcome.spaceId !== spaceRef)
      return unavailable(input)
    return ok(
      request,
      options,
      { kind: "turn", outcome: result.value.data.outcome },
      called.status,
    )
  }).pipe(
    Effect.catchTag("GuestRoomProxyError", (error) =>
      Effect.succeed(remoteTaskProxyErrorResponse(input, error)),
    ),
  )
}
