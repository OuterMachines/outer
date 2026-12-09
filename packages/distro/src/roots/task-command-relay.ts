import {
  addressPersonCommand,
  personsWaitingTurns,
  refuseTurnsBeforeStop,
  type AddressedCommand,
} from "#outer/task/core/addressed-commands"
import {
  type AddressedSender,
  type AddressedStopSaw,
  noteDeclaredEndWaits,
  noteRefusedEnd,
  stopsTheTask,
} from "#outer/task/core/addressed-command-kinds"
import { liveAttemptOf } from "#outer/execution-core/rows"
import {
  type LaterWork,
  laterWorkSinceSaw,
  stopSawPlace,
} from "#outer/task/core/stop-later-turn"
import {
  declaredRootOf,
  rulesNoLongerDeclare,
} from "#outer/spaces/declared-root"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { latestOwnAttempt } from "#outer/task/core/progress"
import { TaskBusyRefusalCode } from "@outer/gate/contracts/task-intake"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import type { JournalPersonAuthor } from "#outer/journal/journal-service"
import { type OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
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
import { Cause, Clock, Data, Effect, Option, Result, Schema } from "effect"
import { ComputerAvailability } from "#outer/fleet/computer-availability"
import { PeerProtocolRefused } from "#outer/fleet/peer-protocol"
import { JournalCommandRelayError } from "#outer/fleet/journal-command-relay"
import { carriedMessageFilesHere } from "#outer/fleet/carried-message-files"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  MEMBER_ACCESS_REVOKED,
  memberAccessRevoked,
} from "#outer/spaces/space-member-access"
import { taskDecisionRoute, taskSeatRoute } from "#outer/journal/person-command"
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
import { leadLevelFor } from "#outer/lead/lead-level"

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

export type RelayedTaskCommand =
  | { readonly kind: "awaiting"; readonly commandId: string }
  | {
      readonly kind: "decided"
      readonly commandId: string
      readonly result: TaskCommandRelayResult
      readonly answered: Schema.Schema.Type<typeof Schema.JsonObject>
    }

function addressedSenderOf(input: {
  readonly sentBy: TaskCommandSender
  readonly command: RelayedCommand
}): AddressedSender {
  return isTaskVerbCommand(input.command) &&
    input.command.kind === "task.turn" &&
    input.command.fromTask?.channel !== undefined
    ? "channel"
    : input.sentBy
}

export function relayTaskCommand(input: {
  readonly person: ContextIdentityRef
  readonly rootId: string
  readonly taskId: string
  readonly spaceId: string
  readonly sentBy: TaskCommandSender
  readonly command: RelayedCommand
  readonly holderComputerId: string | undefined
  readonly appliedHere?: TaskCommandRelayResult
  readonly saw?: AddressedStopSaw | undefined
}) {
  return Effect.gen(function* () {
    const commandId = yield* taskCommandRelayId(input)
    const sentBy = addressedSenderOf(input)
    if (sentBy === "person")
      yield* noteRefusedEnd(
        yield* SqliteGatewayDatabase,
        input.taskId,
        undefined,
      )
    const saw =
      sentBy === "person" &&
      stopsTheTask({
        kind: TASK_COMMAND_RELAY,
        payload: { person: input.person, command: input.command },
      })
        ? (input.saw ??
          (yield* stopSawHere({
            taskId: input.taskId,
            spaceId: input.spaceId,
            personId: input.person.contextIdentityId,
          })))
        : undefined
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
    const addressed = yield* addressPersonCommand({
      person: input.person,
      sentBy,
      ...(saw === undefined ? {} : { saw }),
      kind: TASK_COMMAND_RELAY,
      commandId,
      payload,
      taskId: input.taskId,
      spaceId: input.spaceId,
      appliedHere:
        input.appliedHere === undefined
          ? undefined
          : (yield* encodeResult(input.appliedHere)).result,
    })
    const applied = Option.getOrUndefined(addressed.decided)
    if (applied === undefined)
      return { kind: "awaiting", commandId } satisfies RelayedTaskCommand
    return {
      kind: "decided",
      commandId,
      result: yield* Schema.decodeUnknownEffect(TaskCommandRelayResultSchema)(
        applied,
      ),
      answered: applied,
    } satisfies RelayedTaskCommand
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof TaskCommandRelayError
        ? cause
        : new TaskCommandRelayError({
            message:
              "What you asked of this Task was not saved on this computer, so it was not sent. Ask again.",
            cause,
          }),
    ),
  )
}

function stopSawHere(input: {
  readonly taskId: string
  readonly spaceId: string
  readonly personId: string
}) {
  return Effect.gen(function* () {
    const task = yield* (yield* TaskQueryService).getTask(input.taskId)
    const latest = Option.isSome(task)
      ? latestOwnAttempt(task.value)
      : undefined
    const computerId = (yield* (yield* LocalComputerIdentity).current())
      .computerId
    return {
      attemptId: latest?.attemptId ?? null,
      turns: yield* personsWaitingTurns(input),
      ...(yield* stopSawPlace({ ...input, computerId })),
    } satisfies AddressedStopSaw
  })
}

type EndingVerb = "task.stop" | "task.cancel" | "task.settle"

const LATER_WORK = {
  "task.stop": {
    code: "stop_left_later_work",
    message:
      "A person's stop reached this computer after a turn it did not see had started the Task's work, so that work goes on.",
  },
  "task.cancel": {
    code: "cancel_left_later_work",
    message:
      "This Task was not canceled: someone sent it a turn after the point your cancel saw, so your cancel was not applied to the work that turn started. Cancel it again to end it.",
  },
  "task.settle": {
    code: "settle_after_later_work",
    message:
      "This Task was not settled: it went on with new work after the point your settle saw, so that work was not marked done. Settle it again to settle it.",
  },
} as const

const HISTORY_DIFFERS = {
  "task.stop": {
    code: "stop_left_work_history_differs",
    message:
      "A person's stop reached this computer, which does not hold the Space's history as the stop saw it, as after a change of lead, so it could not tell which turns the stop saw, and the Task's work goes on.",
  },
  "task.cancel": {
    code: "cancel_history_differs",
    message:
      "This Task was not canceled: this computer does not hold the Space's history as your cancel saw it, as after a change of lead, so it could not tell whether a turn you had not seen started its work. Cancel it again to end it.",
  },
  "task.settle": {
    code: "settle_history_differs",
    message:
      "This Task was not settled: this computer does not hold the Space's history as your settle saw it, as after a change of lead, so it could not tell whether the Task went on with work you had not seen. Settle it again to settle it.",
  },
} as const

function laterWorkThan(command: AddressedCommand, verb: EndingVerb) {
  return Effect.gen(function* () {
    const saw = command.saw
    if (command.sentBy !== "person" || saw === undefined)
      return "none" satisfies LaterWork
    const live =
      verb === "task.stop"
        ? (yield* liveAttemptOf(command.taskId))?.attemptId
        : undefined
    const task =
      live === undefined
        ? yield* (yield* TaskQueryService).getTask(command.taskId)
        : Option.none()
    const attemptId =
      live ??
      (Option.isSome(task)
        ? latestOwnAttempt(task.value)?.attemptId
        : undefined)
    if (attemptId === undefined || attemptId === saw.attemptId)
      return "none" satisfies LaterWork
    return yield* laterWorkSinceSaw({
      spaceId: command.spaceId,
      taskId: command.taskId,
      attemptId,
      saw,
      senderComputerId: command.entry.writtenBy.computer.computerId,
      settles: verb === "task.settle",
    })
  })
}

const DECLARED_END_WAITS_MS = 10 * 60_000

function declaredAgain(input: {
  readonly taskId: string
  readonly spaceId: string
  readonly authoredAt: string
  readonly ends: {
    readonly rulesVersionId: string
    readonly rulesRevision: number
  }
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const until = Date.parse(input.authoredAt) + DECLARED_END_WAITS_MS
    const bounded = (yield* Clock.currentTimeMillis) >= until
    const level = yield* leadLevelFor(input.spaceId)
    const view = yield* (yield* SpaceRulesStore).current(input.spaceId)
    const behind = view.revision.revision < input.ends.rulesRevision
    if (!bounded && (!level || behind)) {
      yield* noteDeclaredEndWaits(database, input.taskId, until)
      return yield* new JournalCommandRelayError({
        message: level
          ? "This computer has not yet derived the Space's rules that ended this declared root, so it ends the root once it has."
          : "This computer is not level with its lead yet, so it ends this declared root once it is and has the Space's newest rules.",
      })
    }
    yield* noteDeclaredEndWaits(database, input.taskId, undefined)
    if (!level || behind)
      yield* Effect.logWarning(
        "A declared root's end waited 10 minutes for this computer to be level with its lead and to hold the rules that ended it, so it is judged by the rules this computer holds.",
        {
          code: "declared_root_end_judged_here",
          taskId: input.taskId,
          level,
          behind,
        },
      )
    if (behind) return false
    const root = yield* declaredRootOf(input.taskId)
    return (
      Option.isSome(root) &&
      view.file !== null &&
      !rulesNoLongerDeclare(root.value.declaration, view.file)
    )
  })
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

export function noteRefusedEndHere(
  command: Pick<AddressedCommand, "taskId" | "sentBy" | "payload">,
  result: unknown,
) {
  return Effect.gen(function* () {
    if (command.sentBy !== "person") return
    const payload = Schema.decodeUnknownOption(TaskCommandRelayPayloadSchema)(
      command.payload,
    )
    const refused = Schema.decodeUnknownOption(TaskCommandRelayResultSchema)(
      result,
    )
    if (
      Option.isNone(payload) ||
      Option.isNone(refused) ||
      refused.value.kind !== "refused" ||
      !isTaskVerbCommand(payload.value.command) ||
      (payload.value.command.kind !== "task.cancel" &&
        payload.value.command.kind !== "task.settle")
    )
      return
    yield* noteRefusedEnd(
      yield* SqliteGatewayDatabase,
      command.taskId,
      refused.value.message,
    )
  })
}

export function applyAddressedTaskCommand(command: AddressedCommand) {
  return Effect.gen(function* () {
    const payload = yield* Schema.decodeUnknownEffect(
      TaskCommandRelayPayloadSchema,
    )(command.payload, { onExcessProperty: "error" })
    const author = command.entry.author
    if (
      author.kind !== "person" ||
      author.person.contextIdentityId !== payload.person.contextIdentityId ||
      payload.taskId !== command.taskId ||
      payload.spaceId !== command.spaceId ||
      payload.commandId !== command.commandId ||
      (isTaskVerbCommand(payload.command) &&
        payload.command.taskId !== payload.taskId)
    )
      return yield* encodeResult({
        kind: "refused",
        code: "authority",
        message:
          "The command addressed to the Task names a Task, a Space or a person other than the one whose computer signed it.",
      })
    if (command.sentBy !== addressedSenderOf(payload))
      return yield* encodeResult({
        kind: "refused",
        code: "authority",
        message:
          "The command addressed to the Task names a sender other than the one the command it carries names.",
      })
    const verb = isTaskVerbCommand(payload.command)
      ? payload.command.kind
      : undefined
    const ending =
      verb === "task.stop" || verb === "task.cancel" || verb === "task.settle"
        ? verb
        : undefined
    const left =
      ending === undefined ? "none" : yield* laterWorkThan(command, ending)
    if (ending !== undefined && left !== "none") {
      const later = (left === "later" ? LATER_WORK : HISTORY_DIFFERS)[ending]
      yield* Effect.logInfo(later.message, {
        code: later.code,
        taskId: command.taskId,
        commandId: command.commandId,
      })
      if (ending !== "task.stop")
        return yield* encodeResult({
          kind: "refused",
          code: "refused",
          message: later.message,
        })
      return yield* encodeResult({
        kind: "decided",
        taskTree: yield* heldTaskSnapshot(payload.rootId).pipe(
          Effect.mapError(
            (cause) =>
              new JournalCommandRelayError({
                message: "The Task this stop names could not be read here yet.",
                cause,
              }),
          ),
        ),
      })
    }
    if (
      isTaskVerbCommand(payload.command) &&
      payload.command.kind === "task.cancel" &&
      payload.command.endsDeclaredRoot !== undefined &&
      payload.sentBy !== "runtime"
    )
      return yield* encodeResult({
        kind: "refused",
        code: "authority",
        message: DECLARED_ROOT_END_IS_OUTERS,
      })
    if (
      isTaskVerbCommand(payload.command) &&
      payload.command.kind === "task.cancel" &&
      payload.command.endsDeclaredRoot !== undefined &&
      (yield* declaredAgain({
        taskId: command.taskId,
        spaceId: command.spaceId,
        authoredAt: command.entry.authoredAt,
        ends: payload.command.endsDeclaredRoot,
      }))
    ) {
      yield* Effect.logInfo(
        "The end of a declared root reached the computer that holds it after the Space declared the root again, so the root goes on.",
        {
          code: "declared_root_end_refused",
          taskId: command.taskId,
          commandId: command.commandId,
          rulesVersionId: payload.command.endsDeclaredRoot.rulesVersionId,
        },
      )
      return yield* encodeResult({
        kind: "refused",
        code: "refused",
        message:
          "The Space declares this root again, so its end was not applied.",
      })
    }
    const refused = (
      code: Extract<TaskCommandRelayResult, { kind: "refused" }>["code"],
      message: string,
    ) => encodeResult({ kind: "refused", code, message })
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
        yield* carriedMessageFilesHere(payload.command.fromTask?.files ?? [], {
          sourceEntry: command.entry,
          sourceComputer: command.entry.writtenBy.computer,
          personId: payload.person.contextIdentityId,
        })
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
        if (cause.code === "seat_not_held" || cause.code === "unavailable")
          return yield* new JournalCommandRelayError({
            message: heldElsewhere(payload.taskId),
            ...(yield* movedTo(payload)),
            cause,
          })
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
                    message: heldElsewhere(payload.rootId),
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

function heldElsewhere(taskId: string) {
  return `Task ${taskId} is held by another computer; the command waits until the computer holding it applies it.`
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
      LocalComputerIdentity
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

const DECLARED_ROOT_END_IS_OUTERS =
  "Only Outer ends a root because its Space no longer declares it; cancel the Task without endsDeclaredRoot."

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
      input.command.kind === "task.cancel" &&
      input.command.endsDeclaredRoot !== undefined &&
      input.sentBy !== "runtime"
    )
      return yield* new PersonTaskVerbRefused({
        code: "forbidden",
        message: DECLARED_ROOT_END_IS_OUTERS,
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
    const relayedTo = (holderComputerId: string | undefined) =>
      relayPersonTaskVerb({ ...input, task, holderComputerId })
    const routeOf = taskDecisionRoute({
      taskId: task.taskId,
      spaceId: task.spaceRef.spaceId,
    })
    const route = yield* routeOf
    if (route.kind === "remote") {
      const taken = yield* executeTaskVerbLocally({
        person: input.person,
        sentBy: {
          kind: input.sentBy,
          personId: input.person.contextIdentityId,
        },
        command: input.command,
      }).pipe(Effect.result)
      if (Result.isSuccess(taken))
        return {
          kind: "decided",
          task: taken.success,
        } satisfies PersonTaskVerbOutcome
      if (
        !(taken.failure instanceof PersonTaskVerbRefused) ||
        taken.failure.code !== "seat_not_held"
      )
        return yield* Effect.fail(taken.failure)
      return yield* relayedTo(route.computer.computerId)
    }
    const stopping =
      input.sentBy === "person" &&
      (input.command.kind === "task.stop" ||
        input.command.kind === "task.cancel" ||
        input.command.kind === "task.settle")
    const saw = stopping
      ? yield* stopSawHere({
          spaceId: task.spaceRef.spaceId,
          taskId: task.taskId,
          personId: input.person.contextIdentityId,
        }).pipe(Effect.orElseSucceed(() => undefined))
      : undefined
    const seen = saw?.turns ?? []
    const local = yield* executeTaskVerbLocally({
      person: input.person,
      sentBy: {
        kind: input.sentBy,
        personId: input.person.contextIdentityId,
      },
      command: input.command,
    }).pipe(Effect.result)
    if (Result.isFailure(local)) {
      const moved = yield* routeOf
      if (moved.kind === "remote")
        return yield* relayedTo(moved.computer.computerId)
      if (
        local.failure instanceof PersonTaskVerbRefused &&
        local.failure.code === "seat_not_held"
      )
        return yield* relayedTo(undefined)
      return yield* Effect.fail(local.failure)
    }
    const decided = local.success
    if (stopping)
      yield* refuseTurnsBeforeStop({
        spaceId: task.spaceRef.spaceId,
        taskId: task.taskId,
        personId: input.person.contextIdentityId,
        seen,
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "The person's turns waiting for this Task before their stop could not be refused; each is applied or refused when it is taken.",
            { taskId: task.taskId, cause: Cause.pretty(cause) },
          ),
        ),
      )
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
    if (stopping && !(yield* leadLevelFor(task.spaceRef.spaceId)))
      yield* heldTaskSnapshot(task.rootRef.taskId).pipe(
        Effect.flatMap((taskTree) =>
          relayTaskCommand({
            person: input.person,
            rootId: task.rootRef.taskId,
            taskId: task.taskId,
            spaceId: task.spaceRef.spaceId,
            sentBy: input.sentBy,
            command: input.command,
            holderComputerId: undefined,
            appliedHere: { kind: "decided", taskTree },
            saw,
          }),
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "A stop, cancel or settle made while this computer cannot reach its lead was not also addressed to the Task, so a computer that took the Task over meanwhile goes on with it until it is ended there.",
            { taskId: task.taskId, cause: Cause.pretty(cause) },
          ),
        ),
      )
    return { kind: "decided", task: decided } satisfies PersonTaskVerbOutcome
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
  readonly holderComputerId: string | undefined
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
      input.holderComputerId !== undefined &&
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
