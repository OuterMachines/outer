import { TaskBusyRefusalCode } from "@outer/gate/contracts/task-intake"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import type { JournalPersonAuthor } from "#outer/journal/journal-service"
import {
  ownerPrincipalRefsEqual,
  type OwnerPrincipalRef,
} from "@outer/gate/contracts/owner-principal"
import {
  TaskCommandRefusal,
  type TaskCommand,
  type TaskSnapshot,
  type TaskVerbCommand,
} from "@outer/gate/contracts/task-commands"
import {
  TASK_TENANCY_OWNER_SCHEMA_VERSION,
  TaskTenancyOwnerQueryService,
} from "@outer/gate/contracts/task-tenancy-owner"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Data, Effect, Option, Result, Schema } from "effect"
import { ComputerAvailability } from "#outer/fleet/computer-availability"
import {
  askPeerProtocol,
  PeerProtocolRefused,
} from "#outer/fleet/peer-protocol"
import {
  JournalCommandRelayError,
  type JournalCommandReceiveInput,
} from "#outer/fleet/journal-command-relay"
import { carriedMessageFilesHere } from "#outer/fleet/carried-message-files"
import { takeTaskSeatParkedHere } from "#outer/fleet/parked-seat"
import { personCommandRequestedKind } from "#outer/journal/command-kinds"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  MEMBER_ACCESS_REVOKED,
  memberAccessRevoked,
} from "#outer/spaces/space-member-access"
import { reachableHolder } from "#outer/fleet/reachable-holder"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import {
  deliverPersonCommands,
  holdRestingSeatHere,
  PersonCommandError,
  queuePersonCommand,
  relayPersonCommand,
  taskDecisionRoute,
  taskGoesTo,
  taskSeatRoute,
} from "#outer/journal/person-command"
import {
  type TaskSeatHold,
  TaskSeatsOnDemand,
  TurnsWaitingForSeat,
} from "#outer/fleet/held-task-seats"
import {
  TaskSpaceAccess,
  RootSpaceAccessError,
} from "#outer/spaces/task-space-access"
import {
  decideTaskCommand,
  executeTaskCommand,
  isPermanentTaskCommandFailure,
  taskCommandRefusalOf,
} from "#outer/roots/command-service"
import { TaskService } from "#outer/roots/service"
import {
  type RelayedCommand,
  TASK_COMMAND_RELAY,
  TaskCommandRelayPayloadSchema,
  TaskCommandRelayResultSchema,
  type TaskCommandRelayResult,
  type TaskCommandSender,
  TASK_COMMAND_RELAY_SCHEMA_VERSION,
} from "@outer/gate/contracts/journal-command-kinds"
import {
  isTaskVerbCommand,
  taskCommandRelayId,
} from "#outer/roots/task-command-relay-contract"
import { taskSnapshotAsOf } from "#outer/roots/task-title"
import { recordRefusedTurn } from "#outer/journal/person-turn-outbound"
import {
  executeTaskVerbLocally,
  PersonTaskVerbRefused,
  visiblePersonTask,
} from "#outer/task/commands/person-task-verbs"
import {
  type TaskQueryFailure,
  TaskQueryService,
} from "#outer/task/queries/service"
import type { TaskView } from "@outer/gate/contracts/task"

export class TaskCommandRelayError extends Data.TaggedError(
  "TaskCommandRelayError",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}

export class TaskCommandMissingRoot extends Data.TaggedError(
  "TaskCommandMissingRoot",
)<{
  readonly rootId: string
}> {}

function permanentRefusalOf(
  commandId: string,
  cause: RootSpaceAccessError | TaskCommandMissingRoot,
) {
  return new TaskCommandRefusal({
    commandId,
    code:
      cause instanceof RootSpaceAccessError && cause.code === "forbidden"
        ? "authority"
        : "not_found",
    evidenceRef: null,
  })
}

function isPermanentRefusal(
  cause: unknown,
): cause is RootSpaceAccessError | TaskCommandMissingRoot {
  return (
    (cause instanceof RootSpaceAccessError && cause.code !== "unavailable") ||
    cause instanceof TaskCommandMissingRoot
  )
}

type LocalTaskCommandInput = {
  readonly rootId: string
  readonly taskId?: string
  readonly owner: OwnerPrincipalRef
  readonly person: JournalPersonAuthor | undefined
  readonly approvedSpaceIds: ReadonlySet<string> | null
  readonly command: TaskCommand
}

export function executeTaskCommandLocally(input: LocalTaskCommandInput) {
  return executeLocally(input, executeTaskCommand)
}

function executeLocally<E, R>(
  input: LocalTaskCommandInput,
  decide: (
    command: Parameters<typeof decideTaskCommand>[0],
  ) => Effect.Effect<
    Effect.Success<ReturnType<typeof decideTaskCommand>>,
    E,
    R
  >,
) {
  return Effect.gen(function* () {
    const access = yield* TaskSpaceAccess
    yield* access.requireRoot({
      rootId: input.rootId,
      viewerPrincipal: input.owner,
      approvedSpaceIds: input.approvedSpaceIds,
    })
    const outcome = yield* decide({
      actor: {
        ownerPrincipal: input.owner,
        ...(input.person === undefined ? {} : { person: input.person }),
        approvedSpaceIds: input.approvedSpaceIds,
      },
      command: input.command,
    })
    const binding = yield* (yield* TaskTenancyOwnerQueryService).require({
      schemaVersion: TASK_TENANCY_OWNER_SCHEMA_VERSION,
      rootRef: { kind: "task", taskId: input.rootId },
    })
    const taskTree = yield* (yield* TaskService).getSubtreeForOwner({
      rootId: input.rootId,
      taskId: input.taskId ?? input.rootId,
      ownerPrincipal: binding.ownerPrincipal,
    })
    if (Option.isNone(taskTree))
      return yield* new TaskCommandMissingRoot({
        rootId: input.rootId,
      })
    return outcome.kind === "journal" && input.person !== undefined
      ? yield* taskSnapshotAsOf({
          snapshot: taskTree.value,
          entries: outcome.entries,
          reader: { kind: "person", personId: input.person.personId },
        })
      : taskTree.value
  })
}

function heldTaskSnapshot(rootId: string) {
  return Effect.gen(function* () {
    const binding = yield* (yield* TaskTenancyOwnerQueryService).require({
      schemaVersion: TASK_TENANCY_OWNER_SCHEMA_VERSION,
      rootRef: { kind: "task", taskId: rootId },
    })
    const taskTree = yield* (yield* TaskService).getRootForOwner({
      rootId,
      ownerPrincipal: binding.ownerPrincipal,
    })
    if (Option.isNone(taskTree))
      return yield* new TaskCommandMissingRoot({ rootId })
    return taskTree.value
  })
}

function queueTaskCommand(input: {
  readonly person: ContextIdentityRef
  readonly rootId: string
  readonly taskId: string
  readonly spaceId: string
  readonly sentBy: TaskCommandSender
  readonly command: RelayedCommand
  readonly dueAt?: string
}) {
  return Effect.gen(function* () {
    const commandId = yield* taskCommandRelayId(input)
    const payload = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(Schema.JsonObject),
    )(
      JSON.stringify(
        yield* Schema.encodeEffect(TaskCommandRelayPayloadSchema)({
          schemaVersion: TASK_COMMAND_RELAY_SCHEMA_VERSION,
          commandId,
          rootId: input.rootId,
          taskId: input.taskId,
          spaceId: input.spaceId,
          person: input.person,
          sentBy: input.sentBy,
          command: input.command,
        }),
      ),
    )
    yield* queuePersonCommand({
      person: input.person,
      kind: TASK_COMMAND_RELAY,
      commandId,
      target: input.taskId,
      payload,
      ...(input.dueAt === undefined ? {} : { dueAt: input.dueAt }),
    })
    return commandId
  }).pipe(
    Effect.mapError(
      (cause) =>
        new PersonCommandError({
          message: "The root Task command could not be recorded.",
          cause,
        }),
    ),
  )
}

export function deliverTaskCommands(commandId?: string) {
  return deliverPersonCommands({
    kind: TASK_COMMAND_RELAY,
    ...(commandId === undefined ? {} : { commandId }),
    refused: (command, message, refusedBy) =>
      Effect.gen(function* () {
        const payload = yield* Schema.decodeUnknownEffect(
          TaskCommandRelayPayloadSchema,
        )(command.payload)
        return {
          person: payload.person,
          result: yield* Schema.encodeEffect(TaskCommandRelayResultSchema)({
            kind: "refused",
            code: refusedBy === "command" ? "refused" : "authority",
            message,
          }).pipe(
            Effect.flatMap((encoded) =>
              Schema.decodeUnknownEffect(Schema.JsonObject)(encoded),
            ),
          ),
        }
      }),
    afterDelivered: ({ command, result }) =>
      recordRefusedTurn({ command, result }),
    address: (command) =>
      Effect.gen(function* () {
        const payload = yield* Schema.decodeUnknownEffect(
          TaskCommandRelayPayloadSchema,
        )(command.payload, { onExcessProperty: "error" })
        if (
          payload.commandId !== command.commandId ||
          payload.taskId !== command.target
        )
          return yield* new TaskCommandRelayError({
            message:
              "The queued root Task command changed its committed address.",
          })
        const elsewhere = yield* taskGoesTo({
          taskId: payload.taskId,
          spaceId: payload.spaceId,
        })
        return {
          person: payload.person,
          spaceId: payload.spaceId,
          holder: Option.isSome(elsewhere)
            ? {
                computerId: yield* reachableHolder({
                  holderComputerId: elsewhere.value,
                  spaceId: payload.spaceId,
                }),
              }
            : yield* (yield* LocalComputerIdentity).current(),
        }
      }),
  })
}

export type RelayedTaskCommand =
  | { readonly kind: "awaiting"; readonly commandId: string }
  | {
      readonly kind: "decided"
      readonly commandId: string
      readonly result: TaskCommandRelayResult
      readonly answered: Schema.Schema.Type<typeof Schema.JsonObject>
    }

export function relayTaskCommand(input: {
  readonly person: ContextIdentityRef
  readonly rootId: string
  readonly taskId: string
  readonly spaceId: string
  readonly sentBy: TaskCommandSender
  readonly command: RelayedCommand
  readonly holderComputerId: string
}) {
  return Effect.gen(function* () {
    const reachable = yield* reachableHolder(input)
    yield* askPeerProtocol({
      database: yield* SqliteGatewayDatabase,
      peerComputerId: reachable,
      localComputerId: (yield* (yield* LocalComputerIdentity).current())
        .computerId,
    }).pipe(
      Effect.mapError(
        (refused) =>
          new PeerProtocolRefused({
            message: `${refused.message} The command was not sent; send it again once that computer is updated.`,
            refusal: refused.refusal,
          }),
      ),
    )
    const relayed = yield* relayPersonCommand({
      person: input.person,
      queue: queueTaskCommand(input),
      deliver: deliverTaskCommands,
      holder: reachable,
    })
    if (Option.isNone(relayed.decided))
      return {
        kind: "awaiting",
        commandId: relayed.commandId,
      } satisfies RelayedTaskCommand
    return {
      kind: "decided",
      commandId: relayed.commandId,
      result: yield* Schema.decodeUnknownEffect(TaskCommandRelayResultSchema)(
        relayed.decided.value,
      ),
      answered: relayed.decided.value,
    } satisfies RelayedTaskCommand
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof PeerProtocolRefused
        ? cause
        : new TaskCommandRelayError({
            message: "The root Task command could not be relayed.",
            cause,
          }),
    ),
  )
}

function encodeResult(result: TaskCommandRelayResult) {
  return Schema.encodeEffect(TaskCommandRelayResultSchema)(result).pipe(
    Effect.flatMap((encoded) =>
      Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.JsonObject))(
        JSON.stringify(encoded),
      ),
    ),
    Effect.map((result) => ({ result })),
  )
}

export function receiveTaskCommand(input: JournalCommandReceiveInput) {
  return Effect.gen(function* () {
    const payload = yield* Schema.decodeUnknownEffect(
      TaskCommandRelayPayloadSchema,
    )(input.command.payload, { onExcessProperty: "error" })
    if (
      input.sourceEntry.kind !== personCommandRequestedKind.kind ||
      input.sourceEntry.subject !== payload.commandId ||
      input.command.commandId !== payload.commandId ||
      input.command.target !== payload.taskId ||
      input.target.subject !== payload.taskId ||
      input.target.spaceId !== payload.spaceId ||
      payload.commandId !==
        (yield* taskCommandRelayId({
          rootId: payload.rootId,
          sentBy: payload.sentBy,
          command: payload.command,
        })) ||
      (!isTaskVerbCommand(payload.command) &&
        (payload.command.kind === "admit" ||
          payload.command.rootId !== payload.rootId)) ||
      (isTaskVerbCommand(payload.command) &&
        payload.command.taskId !== payload.taskId)
    )
      return yield* new JournalCommandRelayError({
        code: "refused",
        message:
          "The root Task command changed its signed source entry, its root Task or its Task.",
      })
    const refused = (
      code: Extract<TaskCommandRelayResult, { kind: "refused" }>["code"],
      message: string,
    ) => encodeResult({ kind: "refused", code, message })
    if (!ownerPrincipalRefsEqual(payload.person, input.sourceOwner))
      return yield* refused(
        "authority",
        "The root Task command names a person other than the one whose computer signed it.",
      )
    if (
      payload.command.kind !== "task.stop" &&
      payload.command.kind !== "task.cancel" &&
      (yield* memberAccessRevoked(yield* SqliteGatewayDatabase, {
        spaceId: payload.spaceId,
        memberId: payload.person.contextIdentityId,
      }))
    )
      return yield* refused("authority", MEMBER_ACCESS_REVOKED)
    if (isTaskVerbCommand(payload.command)) {
      if (payload.command.kind === "task.turn")
        yield* carriedMessageFilesHere(
          payload.command.fromTask?.files ?? [],
          input,
        )
      yield* takeTaskSeatParkedHere({
        taskId: payload.taskId,
        spaceId: payload.spaceId,
      }).pipe(
        Effect.catch((cause) =>
          Effect.logInfo(
            "A Task's seat handed to this computer could not be taken yet to decide a command sent to it; the command is tried again.",
            { taskId: payload.taskId, cause },
          ),
        ),
      )
      const seatsOnDemand = yield* Effect.serviceOption(TaskSeatsOnDemand)
      const hold =
        payload.command.kind === "task.turn" && Option.isSome(seatsOnDemand)
          ? yield* holdRestingSeatHere(
              { taskId: payload.taskId, spaceId: payload.spaceId },
              seatsOnDemand.value.resume,
            )
          : Option.none<TaskSeatHold>()
      if (Option.isSome(hold) && hold.value.kind === "fenced") {
        const turns = yield* Effect.serviceOption(TurnsWaitingForSeat)
        if (Option.isSome(turns))
          yield* turns.value.wait(payload.taskId, hold.value.until)
        return yield* new JournalCommandRelayError({
          message: `The Task's seat is fenced until ${hold.value.until} after its renewable horizon passed while nothing held it; the turn waits until then.`,
        })
      }
      const outcome = yield* executeTaskVerbLocally({
        person: payload.person,
        sentBy: {
          kind: payload.sentBy,
          personId: payload.person.contextIdentityId,
        },
        command: payload.command,
      }).pipe(Effect.result)
      if (Result.isFailure(outcome)) {
        const cause = outcome.failure
        if (!(cause instanceof PersonTaskVerbRefused))
          return yield* Effect.fail(cause)
        if (cause.code === "seat_not_held" || cause.code === "unavailable") {
          const carried = yield* carryToHolder({
            payload,
            command: payload.command,
            from: input.sourceComputer.computerId,
          })
          if (Option.isSome(carried)) return { result: carried.value }
          return yield* new JournalCommandRelayError({
            message:
              "The Task's seat moved before the command committed; it goes to the new holder.",
            ...(yield* movedTo(payload)),
            cause,
          })
        }
        return yield* refused(
          cause.code === "forbidden"
            ? "authority"
            : cause.code === "not_found"
              ? "not_found"
              : cause.code === TaskBusyRefusalCode
                ? TaskBusyRefusalCode
                : "refused",
          cause.message,
        )
      }
      yield* stopHeldElsewhereBelow({
        person: payload.person,
        sentBy: payload.sentBy,
        command: payload.command,
      }).pipe(
        Effect.mapError(
          (cause) =>
            new JournalCommandRelayError({ message: STOP_NOT_RELAYED, cause }),
        ),
      )
      return yield* encodeResult({
        kind: "decided",
        taskTree: yield* heldTaskSnapshot(payload.rootId),
      })
    }
    const commandId = payload.command.provenance.commandId
    const taskTree = yield* executeLocally(
      {
        rootId: payload.rootId,
        owner: payload.person,
        person: {
          kind: payload.sentBy,
          personId: payload.person.contextIdentityId,
        },
        approvedSpaceIds: null,
        command: payload.command,
      },
      decideTaskCommand,
    ).pipe(
      Effect.map((snapshot): TaskSnapshot | TaskCommandRefusal => snapshot),
      Effect.catchIf(isPermanentTaskCommandFailure, (cause) =>
        Effect.succeed(taskCommandRefusalOf(commandId)(cause)),
      ),
      Effect.catchIf(isPermanentRefusal, (cause) =>
        Effect.succeed(permanentRefusalOf(commandId, cause)),
      ),
      Effect.catch((cause) =>
        taskCommandRefusalOf(commandId)(cause).code === "seat_not_held"
          ? movedTo({ taskId: payload.rootId, spaceId: payload.spaceId }).pipe(
              Effect.flatMap((moved) =>
                Effect.fail(
                  new JournalCommandRelayError({
                    message:
                      "The root Task seat moved before the command committed; it goes to the new holder.",
                    ...moved,
                    cause,
                  }),
                ),
              ),
            )
          : Effect.fail(cause),
      ),
    )
    if (taskTree instanceof TaskCommandRefusal)
      return yield* refused(
        taskTree.code,
        `The computer that holds the root Task's Task refused the command (${taskTree.code}).`,
      )
    return yield* encodeResult({ kind: "decided", taskTree })
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof JournalCommandRelayError
        ? cause
        : new JournalCommandRelayError({
            message:
              "The root Task's computer could not decide the command yet.",
            cause,
          }),
    ),
  )
}

function movedTo(task: { readonly taskId: string; readonly spaceId: string }) {
  return taskDecisionRoute(task).pipe(
    Effect.map((route) => ({
      waiting: "task_moved" as const,
      ...(route.kind === "remote"
        ? { holderComputerId: route.computer.computerId }
        : {}),
    })),
    Effect.orElseSucceed(() => ({ waiting: "task_moved" as const })),
  )
}

function carryToHolder(input: {
  readonly payload: Schema.Schema.Type<typeof TaskCommandRelayPayloadSchema>
  readonly command: TaskVerbCommand
  readonly from: string
}) {
  return Effect.gen(function* () {
    const { payload } = input
    const route = yield* taskDecisionRoute({
      taskId: payload.taskId,
      spaceId: payload.spaceId,
    })
    if (route.kind !== "remote" || route.computer.computerId === input.from)
      return Option.none<Schema.Schema.Type<typeof Schema.JsonObject>>()
    const here = yield* (yield* LocalComputerIdentity).current()
    const authors = yield* (yield* FleetFactRepository)
      .resolveCurrentCertifiedComputerAuthor({
        context: payload.person,
        computer: here,
      })
      .pipe(Effect.option)
    if (Option.isNone(authors))
      return Option.none<Schema.Schema.Type<typeof Schema.JsonObject>>()
    const carried = yield* relayTaskCommand({
      person: payload.person,
      rootId: payload.rootId,
      taskId: payload.taskId,
      spaceId: payload.spaceId,
      sentBy: payload.sentBy,
      command: {
        ...input.command,
        commandId: `${input.command.commandId}:carried`,
      },
      holderComputerId: route.computer.computerId,
    })
    if (carried.kind === "awaiting")
      return yield* new JournalCommandRelayError({
        message:
          "The command was carried on to the computer that holds the Task and awaits its answer there.",
      })
    return Option.some(carried.answered)
  })
}

function heldElsewhereBelow(task: TaskView) {
  return Effect.gen(function* () {
    const queries = yield* TaskQueryService
    const found: Array<{ readonly task: TaskView; readonly holder: string }> =
      []
    const visited = new Set<string>([task.taskId])
    const reach = (
      parentTaskId: string,
    ): Effect.Effect<
      void,
      TaskQueryFailure | Effect.Error<ReturnType<typeof taskSeatRoute>>,
      FleetFactRepository | LocalComputerIdentity
    > =>
      Effect.gen(function* () {
        for (const childTaskId of yield* queries.listChildTaskIds(
          parentTaskId,
        )) {
          if (visited.has(childTaskId)) continue
          visited.add(childTaskId)
          const child = yield* queries.getTask(childTaskId)
          if (
            Option.isNone(child) ||
            child.value.settlement?.lifecycle === "terminal"
          )
            continue
          const route = yield* taskSeatRoute({
            taskId: childTaskId,
            spaceId: child.value.spaceRef.spaceId,
          })
          if (route.kind === "remote")
            found.push({ task: child.value, holder: route.computer.computerId })
          else yield* reach(childTaskId)
        }
      })
    yield* reach(task.taskId)
    return found
  })
}

function stopHeldElsewhereBelow(input: {
  readonly person: ContextIdentityRef
  readonly sentBy: TaskCommandSender
  readonly command: TaskVerbCommand
}) {
  return Effect.gen(function* () {
    const command = input.command
    if (command.kind !== "task.stop") return
    const stopped = yield* (yield* TaskQueryService).getTask(command.taskId)
    if (Option.isNone(stopped)) return
    for (const below of yield* heldElsewhereBelow(stopped.value))
      yield* relayTaskCommand({
        person: input.person,
        rootId: below.task.rootRef.taskId,
        taskId: below.task.taskId,
        spaceId: below.task.spaceRef.spaceId,
        sentBy: input.sentBy,
        command: {
          ...command,
          commandId: `${command.commandId}:${below.task.taskId}`,
          taskId: below.task.taskId,
        },
        holderComputerId: below.holder,
      })
  })
}

const STOP_NOT_RELAYED =
  "The Stop could not be sent to the computer that holds part of the stopped Task's tree; that part keeps running until it is stopped there."

type PersonTaskVerbOutcome =
  | { readonly kind: "decided"; readonly task: TaskView }
  | { readonly kind: "awaiting"; readonly task: TaskView }

function personsOwnVerb(command: TaskVerbCommand): TaskVerbCommand {
  if (command.kind !== "task.turn" || command.fromTask === undefined)
    return command
  const { fromTask: _fromTask, ...own } = command
  return own
}

export function requestPersonTaskVerb(request: {
  readonly person: ContextIdentityRef
  readonly sentBy: JournalPersonAuthor["kind"]
  readonly command: TaskVerbCommand
}) {
  const input = { ...request, command: personsOwnVerb(request.command) }
  return Effect.gen(function* () {
    const task = yield* visiblePersonTask({
      person: input.person,
      taskId: input.command.taskId,
    })
    if (task === undefined)
      return yield* new PersonTaskVerbRefused({
        code: "not_found",
        message: `Task ${input.command.taskId} was not found.`,
      })
    if (
      input.command.kind !== "task.stop" &&
      input.command.kind !== "task.cancel" &&
      (yield* memberAccessRevoked(yield* SqliteGatewayDatabase, {
        spaceId: task.spaceRef.spaceId,
        memberId: input.person.contextIdentityId,
      }))
    )
      return yield* new PersonTaskVerbRefused({
        code: "forbidden",
        message: MEMBER_ACCESS_REVOKED,
      })
    const relayedTo = (holderComputerId: string) =>
      relayPersonTaskVerb({ ...input, task, holderComputerId })
    const routeOf = taskDecisionRoute({
      taskId: task.taskId,
      spaceId: task.spaceRef.spaceId,
    })
    const arrived = (moving: boolean) =>
      moving
        ? takeTaskSeatParkedHere({
            taskId: task.taskId,
            spaceId: task.spaceRef.spaceId,
          }).pipe(
            Effect.catch((cause) =>
              Effect.logInfo(
                "A Task's seat handed to this computer could not be taken yet to decide a person's command sent here.",
                { taskId: task.taskId, cause },
              ).pipe(Effect.as(false)),
            ),
          )
        : Effect.succeed(false)
    const routed = yield* routeOf
    const route =
      routed.kind === "local" && (yield* arrived(routed.moving))
        ? yield* routeOf
        : routed
    if (route.kind !== "remote") {
      const seatsOnDemand = yield* Effect.serviceOption(TaskSeatsOnDemand)
      const hold =
        input.command.kind === "task.turn" && Option.isSome(seatsOnDemand)
          ? yield* holdRestingSeatHere(
              { taskId: task.taskId, spaceId: task.spaceRef.spaceId },
              seatsOnDemand.value.resume,
            )
          : Option.none<TaskSeatHold>()
      if (Option.isSome(hold) && hold.value.kind === "fenced") {
        yield* queueTaskCommand({
          person: input.person,
          rootId: task.rootRef.taskId,
          taskId: task.taskId,
          spaceId: task.spaceRef.spaceId,
          sentBy: input.sentBy,
          command: input.command,
          dueAt: hold.value.until,
        })
        const turns = yield* Effect.serviceOption(TurnsWaitingForSeat)
        if (Option.isSome(turns))
          yield* turns.value.wait(task.taskId, hold.value.until)
        const waiting = yield* (yield* TaskQueryService).getTask(task.taskId)
        if (Option.isSome(waiting))
          return {
            kind: "awaiting",
            task: waiting.value,
          } satisfies PersonTaskVerbOutcome
      }
      const decideHere = executeTaskVerbLocally({
        person: input.person,
        sentBy: {
          kind: input.sentBy,
          personId: input.person.contextIdentityId,
        },
        command: input.command,
      }).pipe(Effect.result)
      const first = yield* decideHere
      const rerouted = Result.isFailure(first) ? yield* routeOf : route
      if (rerouted.kind === "remote")
        return yield* relayedTo(rerouted.computer.computerId)
      const local =
        Result.isFailure(first) && (yield* arrived(rerouted.moving))
          ? yield* decideHere
          : first
      if (Result.isFailure(local)) {
        const moved = yield* routeOf
        if (moved.kind === "remote")
          return yield* relayedTo(moved.computer.computerId)
        return yield* Effect.fail(
          moved.moving ||
            (local.failure instanceof PersonTaskVerbRefused &&
              local.failure.code === "seat_not_held")
            ? new PersonTaskVerbRefused({
                code: "seat_unavailable",
                message: `The seat of Task ${task.taskId} is moving to this computer, so nothing was recorded; send the command again.`,
                cause: local.failure,
              })
            : local.failure,
        )
      }
      const decided = local.success
      yield* stopHeldElsewhereBelow(input).pipe(
        Effect.mapError(
          (cause) =>
            new PersonTaskVerbRefused({
              code:
                cause instanceof PeerProtocolRefused
                  ? "peer_protocol_mismatch"
                  : "unavailable",
              message: STOP_NOT_RELAYED,
              cause,
            }),
        ),
      )
      return { kind: "decided", task: decided } satisfies PersonTaskVerbOutcome
    }
    return yield* relayedTo(route.computer.computerId)
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof PersonTaskVerbRefused
        ? cause
        : new PersonTaskVerbRefused({
            code: "unavailable",
            message: "The Task's authority is unavailable.",
            cause,
          }),
    ),
  )
}

function relayPersonTaskVerb(input: {
  readonly person: ContextIdentityRef
  readonly sentBy: JournalPersonAuthor["kind"]
  readonly command: TaskVerbCommand
  readonly task: {
    readonly taskId: string
    readonly rootRef: { readonly taskId: string }
    readonly spaceRef: { readonly spaceId: string }
  }
  readonly holderComputerId: string
}) {
  return Effect.gen(function* () {
    const task = input.task
    const relayed = yield* relayTaskCommand({
      person: input.person,
      rootId: task.rootRef.taskId,
      taskId: task.taskId,
      spaceId: task.spaceRef.spaceId,
      sentBy: input.sentBy,
      command: input.command,
      holderComputerId: input.holderComputerId,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new PersonTaskVerbRefused({
            code:
              cause instanceof PeerProtocolRefused
                ? "peer_protocol_mismatch"
                : "unavailable",
            message: cause.message,
            cause,
          }),
      ),
    )
    if (relayed.kind === "decided" && relayed.result.kind === "refused")
      return yield* new PersonTaskVerbRefused({
        code:
          relayed.result.code === "authority"
            ? "forbidden"
            : relayed.result.code === TaskBusyRefusalCode
              ? TaskBusyRefusalCode
              : "refused",
        message: relayed.result.message,
      })
    const current = yield* (yield* TaskQueryService).getTask(task.taskId)
    if (Option.isNone(current))
      return yield* new PersonTaskVerbRefused({
        code: "not_found",
        message: `Task ${task.taskId} was not found.`,
      })
    const availability = yield* Effect.serviceOption(ComputerAvailability)
    if (
      relayed.kind === "awaiting" &&
      input.command.kind !== "task.turn" &&
      Option.isSome(availability)
    )
      yield* availability.value.awayShownAgain(input.holderComputerId)
    return {
      kind: relayed.kind,
      task: current.value,
    } satisfies PersonTaskVerbOutcome
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof PersonTaskVerbRefused
        ? cause
        : new PersonTaskVerbRefused({
            code: "unavailable",
            message: "The Task's authority is unavailable.",
            cause,
          }),
    ),
  )
}
