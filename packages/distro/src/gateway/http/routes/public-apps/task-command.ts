import { TaskBusyRefusalCode } from "@outer/gate/contracts/task-intake"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import {
  TaskCommandRefusal,
  taskCommandSubjectTaskId,
  type TaskCommand,
  type TaskVerbCommand,
} from "@outer/gate/contracts/task-commands"
import {
  TASK_TENANCY_OWNER_SCHEMA_VERSION,
  TaskTenancyOwnerQueryService,
} from "@outer/gate/contracts/task-tenancy-owner"
import { Effect, Option } from "effect"
import { sentByPerson } from "#outer/conversation/typed-by-person"
import {
  jsonResponse,
  ok,
  refusal,
  type RefusalStatus,
} from "#outer/gateway/http/responses"
import type { GatewayRouteContext } from "#outer/gateway/http/routes/context"
import { rootResponse } from "#outer/gateway/http/routes/roots"
import { taskSeatRoute } from "#outer/journal/person-command"
import { PeerProtocolRefused } from "#outer/fleet/peer-protocol"
import {
  TaskSpaceAccess,
  RootSpaceAccessError,
} from "#outer/spaces/task-space-access"
import {
  executeTaskCommandLocally,
  relayTaskCommand,
  requestPersonTaskVerb,
} from "#outer/roots/task-command-relay"
import { PersonTaskVerbRefused } from "#outer/task/commands/person-task-verbs"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { subtreeTaskIds } from "#outer/roots/root-space"
import { taskCommandSeatTaskId } from "#outer/roots/task-command-relay-contract"
import { TaskService } from "#outer/roots/service"
import {
  deleteTaskSubtree,
  TaskSubtreeDeleteRefused,
} from "#outer/roots/task-subtree-delete"
import { taskAuthorityRepositoryLayer } from "#outer/roots/authority-repository"
import { domainRefusal } from "#outer/gateway/http/domain-refusals"

const refused = (
  context: Pick<GatewayRouteContext, "request" | "options">,
  status: RefusalStatus,
  code: string,
  message: string,
) => refusal(context.request, context.options, { status, code, message })

const unavailableUnlessKnown = (
  context: Pick<GatewayRouteContext, "request" | "options">,
  cause: unknown,
) => {
  const known = domainRefusal(cause)
  return known === undefined
    ? refused(
        context,
        503,
        "authority_unavailable",
        "The root Task's authority is unavailable.",
      )
    : refusal(context.request, context.options, known)
}

const subtreeHolds = (input: {
  readonly rootId: string
  readonly taskId: string
  readonly held: string
}) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    return (yield* subtreeTaskIds({ database, ...input })).has(input.held)
  })

export const dispatchAppTaskCommand = (input: {
  readonly context: Pick<GatewayRouteContext, "request" | "auth" | "options">
  readonly owner: ContextIdentityRef
  readonly personId: string
  readonly approvedSpaceIds: ReadonlySet<string>
  readonly rootId: string
  readonly taskId: string
  readonly command: TaskCommand
}) =>
  Effect.gen(function* () {
    yield* (yield* TaskSpaceAccess).requireRoot({
      rootId: input.rootId,
      viewerPrincipal: input.owner,
      approvedSpaceIds: input.approvedSpaceIds,
    })
    const binding = yield* (yield* TaskTenancyOwnerQueryService).require({
      schemaVersion: TASK_TENANCY_OWNER_SCHEMA_VERSION,
      rootRef: { kind: "task", taskId: input.rootId },
    })
    const taskTrees = yield* TaskService
    const subjectTree = taskTrees.getSubtreeForOwner({
      rootId: input.rootId,
      taskId: input.taskId,
      ownerPrincipal: binding.ownerPrincipal,
    })
    const held = yield* subjectTree
    if (Option.isNone(held))
      return refused(input.context, 404, "not_found", "root Task not found.")
    const commanded = taskCommandSubjectTaskId(input.command)
    if (input.taskId !== input.rootId && commanded === null)
      return refused(
        input.context,
        400,
        "not_root",
        `Task ${input.taskId} is not a root Task. A ${input.command.kind} command acts on the whole Task tree, so send it to the tree's root, ${input.rootId}.`,
      )
    if (
      commanded !== null &&
      !(yield* subtreeHolds({
        rootId: input.rootId,
        taskId: input.taskId,
        held: commanded,
      }))
    )
      return refused(
        input.context,
        400,
        "not_found",
        `The command acts on Task ${commanded}, which is not Task ${input.taskId} or a Task under it.`,
      )
    const root = held.value.root
    const sentBy = sentByPerson(input.context.auth) ? "person" : "runtime"
    if (
      input.command.kind === "retention" &&
      input.command.action === "delete"
    ) {
      yield* deleteTaskSubtree({
        actor: {
          ownerPrincipal: input.owner,
          person: { kind: sentBy, personId: input.personId },
          approvedSpaceIds: input.approvedSpaceIds,
        },
        personId: input.personId,
        command: input.command,
      }).pipe(Effect.provide(taskAuthorityRepositoryLayer))
      if (commanded === null)
        return ok(
          input.context.request,
          input.context.options,
          rootResponse({ taskTree: held.value }),
          200,
        )
      const remaining = yield* taskTrees.getRootForOwner({
        rootId: input.rootId,
        ownerPrincipal: binding.ownerPrincipal,
      })
      return Option.isNone(remaining)
        ? refused(input.context, 404, "not_found", "root Task not found.")
        : ok(
            input.context.request,
            input.context.options,
            rootResponse({ taskTree: remaining.value }),
            200,
          )
    }
    const seatTaskId = taskCommandSeatTaskId(input.command)
    const seatRoute =
      seatTaskId === null
        ? null
        : yield* taskSeatRoute({
            taskId: seatTaskId,
            spaceId: root.spaceRef.spaceId,
          })
    if (seatTaskId === null || seatRoute?.kind !== "remote") {
      const taskTree = yield* executeTaskCommandLocally({
        rootId: input.rootId,
        taskId: input.taskId,
        owner: input.owner,
        person: { kind: sentBy, personId: input.personId },
        approvedSpaceIds: input.approvedSpaceIds,
        command: input.command,
      })
      return jsonResponse(
        input.context.request,
        input.context.options,
        { ok: true, data: rootResponse({ taskTree }) },
        200,
      )
    }
    const relayed = yield* relayTaskCommand({
      person: input.owner,
      rootId: input.rootId,
      taskId: seatTaskId,
      spaceId: root.spaceRef.spaceId,
      sentBy,
      command: input.command,
      holderComputerId: seatRoute.computer.computerId,
    })
    if (relayed.kind === "awaiting")
      return ok(
        input.context.request,
        input.context.options,
        rootResponse({ taskTree: held.value }),
        202,
      )
    if (relayed.result.kind === "refused")
      return refused(
        input.context,
        relayed.result.code === "stale_head" ||
          relayed.result.code === "idempotency_conflict" ||
          relayed.result.code === TaskBusyRefusalCode
          ? 409
          : 400,
        relayed.result.code,
        relayed.result.message,
      )
    if (input.taskId === input.rootId)
      return ok(
        input.context.request,
        input.context.options,
        rootResponse({ taskTree: relayed.result.taskTree }),
        200,
      )
    const decided = yield* subjectTree
    return Option.isNone(decided)
      ? refused(input.context, 404, "not_found", "Task not found.")
      : ok(
          input.context.request,
          input.context.options,
          rootResponse({ taskTree: decided.value }),
          200,
        )
  }).pipe(
    Effect.catch((cause) =>
      Effect.succeed(
        cause instanceof RootSpaceAccessError && cause.code !== "unavailable"
          ? refused(input.context, 404, "not_found", "root Task not found.")
          : cause instanceof PeerProtocolRefused
            ? refused(input.context, 409, cause.refusal.code, cause.message)
            : cause instanceof TaskSubtreeDeleteRefused
              ? refused(
                  input.context,
                  cause.code === "not_found" ? 404 : 409,
                  cause.code,
                  cause.message,
                )
              : cause instanceof TaskCommandRefusal
                ? refused(
                    input.context,
                    cause.code === "stale_head" ||
                      cause.code === "idempotency_conflict"
                      ? 409
                      : 400,
                    cause.code,
                    `root Task command refused: ${cause.code}.`,
                  )
                : unavailableUnlessKnown(input.context, cause),
      ),
    ),
  )

export const dispatchAppTaskVerb = (input: {
  readonly context: Pick<GatewayRouteContext, "request" | "auth" | "options">
  readonly owner: ContextIdentityRef
  readonly personId: string
  readonly approvedSpaceIds: ReadonlySet<string>
  readonly rootId: string
  readonly taskId: string
  readonly command: TaskVerbCommand
}) =>
  Effect.gen(function* () {
    yield* (yield* TaskSpaceAccess).requireRoot({
      rootId: input.rootId,
      viewerPrincipal: input.owner,
      approvedSpaceIds: input.approvedSpaceIds,
    })
    const binding = yield* (yield* TaskTenancyOwnerQueryService).require({
      schemaVersion: TASK_TENANCY_OWNER_SCHEMA_VERSION,
      rootRef: { kind: "task", taskId: input.rootId },
    })
    const subjectTree = (yield* TaskService).getSubtreeForOwner({
      rootId: input.rootId,
      taskId: input.taskId,
      ownerPrincipal: binding.ownerPrincipal,
    })
    if (
      !(yield* subtreeHolds({
        rootId: input.rootId,
        taskId: input.taskId,
        held: input.command.taskId,
      }))
    )
      return refused(input.context, 404, "not_found", "Task not found.")
    const outcome = yield* requestPersonTaskVerb({
      person: input.owner,
      sentBy: sentByPerson(input.context.auth) ? "person" : "runtime",
      command: input.command,
    })
    const held = yield* subjectTree
    if (Option.isNone(held))
      return refused(input.context, 404, "not_found", "root Task not found.")
    return ok(
      input.context.request,
      input.context.options,
      rootResponse({ taskTree: held.value }),
      outcome.kind === "awaiting" ? 202 : 200,
    )
  }).pipe(
    Effect.catch((cause) =>
      Effect.succeed(
        cause instanceof RootSpaceAccessError && cause.code !== "unavailable"
          ? refused(input.context, 404, "not_found", "root Task not found.")
          : cause instanceof PersonTaskVerbRefused
            ? refused(
                input.context,
                cause.code === "not_found"
                  ? 404
                  : cause.code === "forbidden"
                    ? 403
                    : cause.code === "unavailable" ||
                        cause.code === "seat_unavailable"
                      ? 503
                      : cause.code === TaskBusyRefusalCode ||
                          cause.code === "peer_protocol_mismatch" ||
                          cause.code === "task_settled"
                        ? 409
                        : 400,
                cause.code,
                cause.message,
              )
            : refused(
                input.context,
                503,
                "authority_unavailable",
                "The Task's authority is unavailable.",
              ),
      ),
    ),
  )
