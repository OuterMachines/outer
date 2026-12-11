import { personRef } from "@outer/gate/contracts/context-identity"
import { COMPUTER_REMOVED } from "#outer/computers/removed-computer-starts"
import { UsersAuthService } from "@outer/gate"
import { TurnSchema } from "@outer/gate/contracts/turn-intake"
import { TaskBusyRefusalCode } from "@outer/gate/contracts/task-intake"
import { Effect, Option } from "effect"
import { TaskQueryService } from "#outer/task/queries/service"
import { decodeRequest } from "#outer/gateway/http/request-decode"
import { sentByPerson } from "#outer/conversation/typed-by-person"
import {
  badRequest,
  jsonResponse,
  ok,
  readJsonBody,
  refusal,
} from "#outer/gateway/http/responses"
import { journalSeatRefusedIn } from "#outer/journal/commit-refusal"
import type {
  GatewayOperationHandlers,
  GatewayRouteContext,
} from "#outer/gateway/http/routes/context"
import {
  namedTaskRefusalResponse,
  routeNamedTask,
  viewerReadsCandidate,
} from "#outer/gateway/http/routes/task-short-id"
import {
  type TurnIntakeError,
  TurnIntake,
  turnChoices,
} from "#outer/task/ingress/turn-intake"
import {
  callRemoteRoom,
  findJoinedRemoteSpaceRow,
  lookupRememberedRemoteTaskSpace,
} from "#outer/spaces/shared-rooms/guest-room-proxy"

const decodeTurn = decodeRequest(TurnSchema, {
  onExcessProperty: "error",
})

function currentPersonId(context: GatewayRouteContext) {
  return context.auth?.personId
    ? Effect.succeed(context.auth.personId)
    : UsersAuthService.pipe(Effect.flatMap((auth) => auth.currentPersonId()))
}

export function turnRefusalResponse(
  context: GatewayRouteContext,
  error: TurnIntakeError,
) {
  const { options, request } = context
  if (error.committedTaskId !== undefined)
    return jsonResponse(
      request,
      options,
      {
        _tag: "OuterBadRequestError",
        name: "OuterBadRequestError",
        data: {
          message: `${error.code}: ${error.message}`,
          committedTaskId: error.committedTaskId,
        },
      },
      400,
    )
  if (error.code === "failed" && journalSeatRefusedIn(error))
    return refusal(request, options, {
      status: 503,
      code: "seat_unavailable",
      message: `seat_unavailable: ${error.message} Its seat moved between your computers while the turn was taken, so nothing was recorded; send the turn again.`,
    })
  return error.code === "conflict" ||
    error.code === "setup_not_finished" ||
    error.code === "peer_protocol_mismatch" ||
    error.code === TaskBusyRefusalCode ||
    error.code === COMPUTER_REMOVED
    ? refusal(request, options, {
        status: 409,
        code: error.code,
        message: `${error.code}: ${error.message}`,
      })
    : badRequest(request, options, `${error.code}: ${error.message}`)
}

export const turnsOperations = {
  "turns.submit": (input) => {
    const { options, request } = input
    return Effect.gen(function* () {
      const turn = yield* decodeTurn((yield* readJsonBody(request)) ?? {})
      const personId = yield* currentPersonId(input)
      let remoteSpaceId: string | null = null
      if (turn.to.kind === "space") {
        remoteSpaceId =
          (yield* findJoinedRemoteSpaceRow(personId, turn.to.spaceId))
            ?.spaceId ?? null
      } else if (turn.to.kind === "task") {
        const targetTaskId = turn.to.taskId
        const localTask = yield* (yield* TaskQueryService)
          .getTask(targetTaskId)
          .pipe(Effect.orElseSucceed(() => Option.none()))
        remoteSpaceId = Option.isSome(localTask)
          ? null
          : lookupRememberedRemoteTaskSpace(personId, targetTaskId)
      }
      if (remoteSpaceId !== null) {
        return yield* callRemoteRoom({
          personId,
          spaceRef: remoteSpaceId,
          method: "POST",
          path: "/turns",
          body:
            turn.to.kind === "space"
              ? { ...turn, to: { kind: "space", spaceId: remoteSpaceId } }
              : turn,
        }).pipe(
          Effect.map((called) =>
            jsonResponse(request, options, called.body, called.status),
          ),
          Effect.catchTag("GuestRoomProxyError", (error) =>
            Effect.succeed(
              refusal(request, options, {
                status:
                  error.status === 400 ||
                  error.status === 401 ||
                  error.status === 403 ||
                  error.status === 404 ||
                  error.status === 409 ||
                  error.status === 503
                    ? error.status
                    : 503,
                code: error.code,
                message: error.message,
              }),
            ),
          ),
        )
      }
      const author = personRef(personId)
      if (turn.to.kind === "task") {
        const named = yield* routeNamedTask({
          named: "task",
          text: turn.to.taskId,
          spaceIds: Effect.succeed([]),
          readable: viewerReadsCandidate(author),
        })
        if (named.kind !== "named")
          return namedTaskRefusalResponse(request, options, named)
      }
      const outcome = yield* (yield* TurnIntake)
        .submit({
          key: turn.idempotencyKey,
          author,
          to: turn.to,
          origin: { kind: "user", source: "gateway.turns" },
          sentBy: sentByPerson(input.auth) ? "person" : "runtime",
          submission: turn.submission,
          requestedAt: turn.requestedAt,
          start: { kind: "agent" },
          ...turnChoices(turn),
        })
        .pipe(Effect.result)
      if (outcome._tag === "Failure")
        return turnRefusalResponse(input, outcome.failure)
      return ok(
        request,
        options,
        {
          outcome: {
            kind: outcome.success.kind,
            spaceId: outcome.success.spaceId,
            rootId: outcome.success.rootId,
            taskId: outcome.success.taskId,
          },
        },
        outcome.success.kind === "task_created" ? 201 : 200,
      )
    })
  },
} satisfies GatewayOperationHandlers
