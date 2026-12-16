import {
  jobProcesses,
  runningProcessRefusal,
} from "#outer/task/commands/running-processes"
import { DeclaredJobHost } from "#outer/execution-host/declared-job-peer"
import { notePersonStart } from "#outer/task/triggers/schedule-pacing"
import { TaskBusyRefusalCode } from "@outer/gate/contracts/task-intake"
import {
  COMPUTER_REMOVED,
  COMPUTER_REMOVED_MESSAGE,
  removedFromPersonHere,
} from "#outer/computers/removed-computer-starts"
import { TaskSteeringRefusedError } from "#outer/task/errors"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import type { TaskVerbCommand } from "@outer/gate/contracts/task-commands"
import {
  TASK_TENANCY_OWNER_SCHEMA_VERSION,
  TaskTenancyOwnerQueryService,
} from "@outer/gate/contracts/task-tenancy-owner"
import { eq, sql } from "drizzle-orm"
import { Clock, Data, Effect, Option, Schema, type Types } from "effect"
import { TaskHolders } from "#outer/lead/task-holders"
import { SpaceRepository } from "#outer/spaces/space-repository"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { ExecutionCoreRefusal } from "#outer/execution-core/ports"
import type { JournalPersonAuthor } from "#outer/journal/journal-service"
import {
  journalClaimUnreachedIn,
  journalSeatRefusedIn,
} from "#outer/journal/commit-refusal"
import { taskSeatRoute } from "#outer/journal/person-command"
import { afterDeclaredRootEnded } from "#outer/spaces/declared-root-switch"
import {
  requireTaskControlAuthorPrincipal,
  requireTaskTreeControlAuthorPrincipal,
  TaskControlAuthorRecordSchema,
  taskControlOperationForVerb,
} from "#outer/task/authority/task-control-author"
import { AttemptSchedulerService } from "#outer/task/invocation/scheduler"
import type { MessageInput } from "#outer/task/invocation/scheduler-contracts"
import { TaskCommandService } from "#outer/task/commands/service"
import { resolveSharedSpaceTaskVisibility } from "#outer/roots/shared-space-visibility"
import { recordTurnAuthorOnRoot } from "#outer/task/ingress/task-authoring-admission"
import { ConversationReader } from "#outer/conversation/conversation-reader"
import { TaskQueryService } from "#outer/task/queries/service"
import { type TaskView, UNMERGED_SOURCE } from "@outer/gate/contracts/task"
import { requestSettle } from "#outer/execution-core/turn-end-requests"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import {
  personSettlesTurnText,
  placesAwayText,
  unmergedDroppedText,
} from "#outer/task/core/merge-turns"
import { unmergedWithin } from "#outer/task/core/unmerged"

export class PersonTaskVerbRefused extends Data.TaggedError(
  "PersonTaskVerbRefused",
)<{
  readonly code:
    | "not_found"
    | "forbidden"
    | "refused"
    | "unavailable"
    | "seat_not_held"
    | "seat_unavailable"
    | "thread_resolved"
    | "peer_protocol_mismatch"
    | "task_settled"
    | typeof TaskBusyRefusalCode
    | typeof COMPUTER_REMOVED
  readonly message: string
  readonly cause?: unknown
}> {}

function messageOf(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause)
}

function currentTask(taskId: string) {
  return Effect.gen(function* () {
    const found = yield* (yield* TaskQueryService).getTask(taskId)
    if (Option.isNone(found))
      return yield* new PersonTaskVerbRefused({
        code: "not_found",
        message: `Task ${taskId} was not found after its turn.`,
      })
    return found.value
  })
}

function verbOf(command: TaskVerbCommand) {
  return command.kind === "task.turn"
    ? "steer"
    : command.kind === "task.stop"
      ? "interrupt"
      : "cancel"
}

const takenOverForPerson = (input: {
  readonly taskId: string
  readonly spaceId: string
  readonly from: string
  readonly stops: boolean
}) =>
  Effect.gen(function* () {
    const holders = yield* Effect.serviceOption(TaskHolders)
    const spaces = yield* Effect.serviceOption(SpaceRepository)
    if (Option.isNone(holders) || Option.isNone(spaces)) return false
    const owner = yield* spaces.value.loadSpaceOwner(input.spaceId)
    yield* holders.value.claim({ owner, taskId: input.taskId, takeOver: true })
    const scheduler = yield* Effect.serviceOption(AttemptSchedulerService)
    if (Option.isSome(scheduler))
      yield* scheduler.value.cutOffTakenOver({
        taskId: input.taskId,
        from: input.from,
        ...(input.stops ? { unwoken: true as const } : {}),
      })
    return true
  }).pipe(Effect.orElseSucceed(() => false))

const leftToTheFirstRanked = (input: {
  readonly taskId: string
  readonly spaceId: string
}) =>
  Effect.gen(function* () {
    const holders = yield* Effect.serviceOption(TaskHolders)
    const spaces = yield* Effect.serviceOption(SpaceRepository)
    if (
      Option.isNone(holders) ||
      Option.isNone(spaces) ||
      holders.value.holdsHere(input.taskId)
    )
      return false
    const owner = yield* spaces.value.loadSpaceOwner(input.spaceId)
    const free = yield* holders.value.freeClaimIn({
      owner,
      spaceId: input.spaceId,
    })
    return free.kind === "after"
  }).pipe(Effect.orElseSucceed(() => false))

export function executeTaskVerbLocally(input: {
  readonly person: ContextIdentityRef
  readonly sentBy: JournalPersonAuthor
  readonly command: TaskVerbCommand
}) {
  return Effect.gen(function* () {
    const addressed = yield* visiblePersonTask({
      person: input.person,
      taskId: input.command.taskId,
    })
    const replyTaskId =
      addressed === undefined ||
      input.command.kind !== "task.turn" ||
      input.command.fromTask !== undefined
        ? undefined
        : yield* threadReplyTask(addressed.taskId)
    const task =
      replyTaskId === undefined || replyTaskId === addressed?.taskId
        ? addressed
        : yield* visiblePersonTask({
            person: input.person,
            taskId: replyTaskId,
          })
    if (task === undefined || task.origin === null)
      return yield* new PersonTaskVerbRefused({
        code: "not_found",
        message: `Task ${input.command.taskId} was not found.`,
      })
    const operation = taskControlOperationForVerb(verbOf(input.command))
    const tenancyOwner = (yield* (yield* TaskTenancyOwnerQueryService).require({
      schemaVersion: TASK_TENANCY_OWNER_SCHEMA_VERSION,
      rootRef: task.rootRef,
    })).ownerPrincipal
    yield* requireTaskControlAuthorPrincipal({
      task: { ...task, origin: task.origin },
      caller: input.person,
      operation,
      tenancyOwner,
    }).pipe(
      Effect.andThen(
        input.command.kind === "task.turn"
          ? Effect.void
          : requireTaskTreeControlAuthorPrincipal({
              taskId: task.taskId,
              caller: input.person,
              operation,
              tenancyOwner,
            }),
      ),
      Effect.mapError(
        (cause) =>
          new PersonTaskVerbRefused({
            code: "forbidden",
            message: cause.message,
            cause,
          }),
      ),
    )
    const seat = yield* taskSeatRoute({
      taskId: task.taskId,
      spaceId: task.spaceRef.spaceId,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new PersonTaskVerbRefused({
            code: "unavailable",
            message: "Which computer holds the Task could not be read.",
            cause,
          }),
      ),
    )
    if (
      seat.kind === "remote" &&
      !(yield* takenOverForPerson({
        taskId: task.taskId,
        spaceId: task.spaceRef.spaceId,
        from: seat.computer.computerId,
        stops:
          input.command.kind === "task.stop" ||
          input.command.kind === "task.cancel" ||
          input.command.kind === "task.settle",
      }))
    )
      return yield* new PersonTaskVerbRefused({
        code: "seat_not_held",
        message: `Task ${task.taskId} is held by another computer, so what you asked is sent to it.`,
      })
    if (
      seat.kind !== "remote" &&
      !seat.held &&
      (yield* leftToTheFirstRanked({
        taskId: task.taskId,
        spaceId: task.spaceRef.spaceId,
      }))
    )
      return yield* new PersonTaskVerbRefused({
        code: "seat_not_held",
        message: `Task ${task.taskId} is held by no computer, so what you asked is sent to the computer that ranks first for it.`,
      })
    if (
      input.command.kind === "task.turn" &&
      (yield* removedFromPersonHere(input.person.contextIdentityId).pipe(
        Effect.mapError(
          (cause) =>
            new PersonTaskVerbRefused({
              code: "unavailable",
              message:
                "Whether this computer was removed from your computers could not be read.",
              cause,
            }),
        ),
      ))
    )
      return yield* new PersonTaskVerbRefused({
        code: COMPUTER_REMOVED,
        message: COMPUTER_REMOVED_MESSAGE,
      })
    const scheduler = yield* AttemptSchedulerService
    const commands = yield* TaskCommandService
    const requestedAt = new Date(yield* Clock.currentTimeMillis).toISOString()
    const command = input.command
    const authorship = recordTurnAuthorOnRoot({
      task,
      commandKey: command.commandId,
      submissionKey: command.commandId,
      author: input.person,
    })
    const recordsWith =
      command.kind === "task.turn" &&
      command.fromTask === undefined &&
      task.rootRef.taskId === task.taskId
        ? authorship.pipe(
            Effect.provide(
              yield* Effect.context<Effect.Services<typeof authorship>>(),
            ),
          )
        : undefined
    return yield* (
      command.kind === "task.turn"
        ? scheduler
            .accept({
              ...turnMessage(command, task.taskId, input.sentBy, requestedAt),
              ...(recordsWith === undefined ? {} : { recordsWith }),
            })
            .pipe(
              Effect.tap((taken) =>
                input.sentBy.kind === "person" &&
                command.fromTask === undefined &&
                taken.kind === "started"
                  ? notePersonStart([task.taskId])
                  : Effect.void,
              ),
              Effect.andThen(currentTask(task.taskId)),
            )
        : command.kind === "task.stop"
          ? scheduler.interruptTask({
              stopJobs: input.sentBy.kind === "person",
              taskId: task.taskId,
              reason: command.reason,
              commandKey: command.commandId,
              requestedAt,
            })
          : command.kind === "task.settle"
            ? settleTask(scheduler, commands, {
                taskId: task.taskId,
                reason: command.reason,
                commandKey: command.commandId,
                requestedAt,
                personId:
                  input.sentBy.kind === "person" ? input.sentBy.personId : null,
              })
            : scheduler.cancelTask({
                taskId: task.taskId,
                reason: command.reason,
                commandKey: command.commandId,
              })
    ).pipe(
      Effect.tap((ended) =>
        (command.kind === "task.cancel" ||
          (command.kind === "task.settle" &&
            ended.settlement?.lifecycle === "terminal")) &&
        input.sentBy.kind === "person"
          ? afterDeclaredRootEnded({
              rootId: task.taskId,
              author: { kind: "person", personId: input.sentBy.personId },
            }).pipe(
              Effect.catch((cause) =>
                Effect.logError(
                  "A declared root that ended was not switched off or replaced in its Space",
                  { taskId: task.taskId, cause },
                ),
              ),
            )
          : Effect.void,
      ),
      Effect.mapError((cause) =>
        journalSeatRefusedIn(cause)
          ? new PersonTaskVerbRefused({
              code: "seat_not_held",
              message: `Task ${task.taskId} is held by another computer, so what you asked is sent to it.`,
              cause,
            })
          : journalClaimUnreachedIn(cause)
            ? new PersonTaskVerbRefused({
                code: "seat_not_held",
                message: `Task ${task.taskId} could not be taken here while its lead is out of reach, so what you asked waits here and goes on once the lead is back.`,
                cause,
              })
            : cause instanceof ExecutionCoreRefusal &&
                cause.reason === "task_closed"
              ? new PersonTaskVerbRefused({
                  code: "task_settled",
                  message: `Task ${task.taskId} is already settled.`,
                  cause,
                })
              : new PersonTaskVerbRefused({
                  code:
                    cause instanceof TaskSteeringRefusedError &&
                    cause.reason === TaskBusyRefusalCode
                      ? TaskBusyRefusalCode
                      : "refused",
                  message: messageOf(cause),
                  cause,
                }),
      ),
    )
  })
}

function turnMessage(
  command: Extract<TaskVerbCommand, { readonly kind: "task.turn" }>,
  taskId: string,
  sentBy: JournalPersonAuthor,
  requestedAt: string,
) {
  const message: Types.Mutable<MessageInput> = {
    actorTaskId: command.fromTask?.taskId ?? taskId,
    steeredBy: sentBy,
    guidance: command.text,
    taskId,
    commandKey: command.commandId,
    requestedAt,
  }
  if (command.whenBusy !== undefined) message.whenBusy = command.whenBusy
  if (command.fromTask?.forwardedFrom !== undefined)
    message.forwardedFrom = command.fromTask.forwardedFrom
  if (command.fromTask?.forwarded !== undefined)
    message.forwarded = command.fromTask.forwarded
  if (command.fromTask?.forwardedNote !== undefined)
    message.forwardedNote = command.fromTask.forwardedNote
  if (command.fromTask?.files !== undefined)
    message.files = command.fromTask.files
  if (command.fromTask?.passesOnFiles !== undefined)
    message.passesOnFiles = command.fromTask.passesOnFiles
  return message
}

function settleTask(
  scheduler: AttemptSchedulerService["Service"],
  commands: TaskCommandService["Service"],
  input: {
    readonly taskId: string
    readonly reason: string
    readonly commandKey: string
    readonly requestedAt: string
    readonly personId: string | null
  },
) {
  return Effect.gen(function* () {
    const before = yield* currentTask(input.taskId)
    if (before.settlement?.lifecycle === "terminal") return before
    const host = Option.getOrUndefined(
      yield* Effect.serviceOption(DeclaredJobHost),
    )
    const jobs = yield* jobProcesses(
      host,
      input.taskId,
      yield* Clock.currentTimeMillis,
    ).pipe(
      Effect.mapError(
        (cause) =>
          new PersonTaskVerbRefused({
            code: "unavailable",
            message: cause.message,
            cause,
          }),
      ),
    )
    const blocked = runningProcessRefusal(input.taskId, false, jobs)
    if (blocked)
      return yield* new PersonTaskVerbRefused({
        code: "refused",
        message: blocked.message,
      })
    if (before.status !== "done")
      yield* scheduler
        .interruptTask(input)
        .pipe(Effect.catchTag("TaskStopRefusedError", () => Effect.void))
    const unmerged = yield* unmergedOf(before)
    const program = before.executor?.kind === "program"
    if (!program && (unmerged.text !== "" || unmerged.waits)) {
      if (input.personId === null)
        return yield* new PersonTaskVerbRefused({
          code: "refused",
          message: `unmerged_changes: Task ${before.taskId} has changes that are not merged, so it was not settled: ${[unmerged.text, unmerged.waits ? "a merge that waits to land" : ""].filter((part) => part !== "").join("; ")}.`,
        })
      yield* requestSettle({
        taskId: before.taskId,
        reason: input.reason,
        endsStanding: true,
        personId: input.personId,
        at: input.requestedAt,
      })
      if (unmerged.text !== "")
        yield* scheduler.accept({
          actorTaskId: before.taskId,
          taskId: before.taskId,
          guidance: personSettlesTurnText(unmerged.text),
          origin: {
            kind: "system",
            personId: before.identity.personId,
            source: UNMERGED_SOURCE,
            occurredAt: input.requestedAt,
          },
          commandKey: `${UNMERGED_SOURCE}:${input.commandKey}`,
          requestedAt: input.requestedAt,
        })
      return yield* currentTask(input.taskId)
    }
    yield* commands.settleTask({
      taskId: input.taskId,
      outcome: "succeeded",
      summary: input.reason,
      endsStanding: true,
      ...((program && unmerged.text !== "") || unmerged.away.length > 0
        ? {
            said: [
              program && unmerged.text !== ""
                ? unmergedDroppedText(unmerged.text)
                : "",
              placesAwayText(unmerged.away, "its"),
            ]
              .filter((part) => part !== "")
              .join(" "),
          }
        : {}),
    })
    return yield* currentTask(input.taskId)
  })
}

function unmergedOf(task: TaskView) {
  return Effect.gen(function* () {
    const folders = yield* Effect.serviceOption(SpaceFolderRuntimeService)
    if (Option.isNone(folders)) return { text: "", waits: false, away: [] }
    const queries = yield* TaskQueryService
    return yield* unmergedWithin({
      merges: yield* folders.value.taskMerges,
      task,
      recordOf: (taskId) =>
        queries.getTask(taskId).pipe(Effect.map(Option.getOrUndefined)),
    })
  })
}

function threadReplyTask(taskId: string) {
  return Effect.gen(function* () {
    const thread = yield* (yield* ConversationReader).thread(taskId).pipe(
      Effect.mapError(
        (cause) =>
          new PersonTaskVerbRefused({
            code: "unavailable",
            message: "The Task's thread could not be read.",
            cause,
          }),
      ),
    )
    if (thread.resolved)
      return yield* new PersonTaskVerbRefused({
        code: "thread_resolved",
        message: "This thread is resolved. Reopen it to send more messages.",
      })
    return thread.tasks.at(-1) ?? taskId
  })
}

const decodeOrigin = Schema.decodeUnknownEffect(
  Schema.NullOr(
    Schema.fromJsonString(TaskControlAuthorRecordSchema.fields.origin),
  ),
)

export function visiblePersonTask(input: {
  readonly person: ContextIdentityRef
  readonly taskId: string
}) {
  return Effect.gen(function* () {
    const row = yield* (yield* SqliteGatewayDatabase).db
      .select({
        rootId: taskRows.rootId,
        spaceId: taskRows.spaceId,
        personId: taskRows.personId,
        origin: sql<
          string | null
        >`json_extract(${taskRows.definitionJson}, '$.origin')`,
      })
      .from(taskRows)
      .where(eq(taskRows.taskId, input.taskId))
      .get()
    if (row === undefined) return undefined
    const visible = yield* resolveSharedSpaceTaskVisibility({
      rootId: row.rootId,
      viewer: input.person,
    })
    if (Option.isNone(visible)) return undefined
    return {
      taskId: input.taskId,
      rootRef: { kind: "task" as const, taskId: row.rootId },
      spaceRef: { spaceId: row.spaceId },
      identity: { personId: row.personId },
      origin: yield* decodeOrigin(row.origin),
    }
  })
}
