import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import {
  TASK_ASK_COMMAND,
  TaskAskCommandSchema,
  type TaskAskCommand,
  TaskAskResultSchema,
  type TaskAskResult,
} from "@outer/gate/contracts/journal-command-kinds"
import { decodeTaskGraphProposal } from "@outer/gate/contracts/task-graph"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Data, Effect, Option, Result, Schema, type Types } from "effect"
import {
  JournalCommandRelayError,
  type JournalCommandReceiveInput,
} from "#outer/fleet/journal-command-relay"
import { personCommandRequestedKind } from "#outer/journal/command-kinds"
import {
  deliverPersonCommands,
  taskSeatActsHere,
  taskSeatRoute,
} from "#outer/journal/person-command"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { TaskAuthorityRepository } from "#outer/roots/authority-repository"
import { takeSeatFromAwayHolder } from "#outer/task/ingress/away-seat"
import { TaskCommandService } from "#outer/task/commands/service"
import {
  type TaskGraphAdmissionInput,
  TaskGraphAdmissionRefused,
  TaskGraphAdmissionService,
} from "#outer/task/composition/task-graph-admission"
import {
  RelatedTaskAdmission,
  RelatedTaskAdmissionError,
  type RelatedTaskAdmissionInput,
} from "#outer/task/core/related-task-admission"
import { forwardedTurnMessage } from "#outer/conversation/forwarded-turns"
import { carriedMessageFilesHere } from "#outer/fleet/carried-message-files"
import { handBackOf, wantHandBack } from "#outer/fleet/hand-back"
import { AttemptSchedulerService } from "#outer/task/invocation/scheduler-contracts"
import { AskedFromElsewhere, AskRefused } from "#outer/task/core/task-ask-error"
import { jsonObject, taskAskCommandId } from "#outer/task/core/task-ask-relay"
import { TaskInteractionService } from "#outer/task/ingress/interaction-delivery"
import { announceTaskCommit } from "#outer/task/persistence/task-commits"
import { TaskQueryService } from "#outer/task/queries/service"

class TaskAskDeliveryError extends Data.TaggedError("TaskAskDeliveryError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

export function deliverTaskAsks(commandId?: string) {
  return Effect.gen(function* () {
    const kernel = yield* TaskCommandService
    const database = yield* SqliteGatewayDatabase
    const local = yield* LocalComputerIdentity
    return yield* deliverPersonCommands({
      kind: TASK_ASK_COMMAND,
      ...(commandId === undefined ? {} : { commandId }),
      withSourceLock: (command, commit) =>
        kernel.withTaskLease(command.target, commit),
      address: (command) =>
        Effect.gen(function* () {
          const payload = yield* Schema.decodeUnknownEffect(
            TaskAskCommandSchema,
          )(command.payload, { onExcessProperty: "error" })
          if (
            payload.commandId !== command.commandId ||
            payload.askingTaskId !== command.target
          )
            return yield* new TaskAskDeliveryError({
              message: "The queued ask changed its committed address.",
            })
          const route = yield* taskSeatRoute({
            taskId: payload.rootId,
            spaceId: payload.spaceId,
          })
          const here = yield* local.current()
          const taken =
            route.kind === "remote" &&
            (yield* takeSeatFromAwayHolder({
              person: payload.person,
              spaceId: payload.spaceId,
              taskId: payload.rootId,
              holder: route.computer.computerId,
              reason: (computer) =>
                `${computer} is away, so this computer took this tree over so that a Task in it could go on with its request.`,
            }))
          return {
            person: payload.person,
            spaceId: payload.spaceId,
            holder: taken || route.kind === "local" ? here : route.computer,
          }
        }),
      afterDelivered: ({ command, result }) =>
        Effect.gen(function* () {
          const decided =
            yield* Schema.decodeUnknownEffect(TaskAskResultSchema)(result)
          if (decided.kind === "admitted" && decided.waits.length > 0)
            yield* kernel
              .addDependencies({
                taskId: command.target,
                dependsOn: decided.waits.map((taskId) => ({ taskId })),
                reason: "The Task waits on what it asked of its tree.",
              })
              .pipe(
                Effect.catch((cause) =>
                  Effect.logWarning(
                    "The Task that asked no longer takes its wait on this computer.",
                    { taskId: command.target, cause },
                  ),
                ),
              )
          yield* announceTaskCommit(database, command.target)
        }),
    })
  })
}

function encodeResult(result: TaskAskResult) {
  return Schema.encodeEffect(TaskAskResultSchema)(result).pipe(
    Effect.flatMap((encoded) => jsonObject(JSON.stringify(encoded))),
    Effect.map((encoded) => ({ result: encoded })),
  )
}

function notYet(message: string, cause?: unknown) {
  return new JournalCommandRelayError({ message, cause })
}

function admitAsk(input: {
  readonly payload: TaskAskCommand
  readonly parent: Effect.Success<ReturnType<typeof requireAsker>>
}) {
  const { payload, parent } = input
  return Effect.gen(function* () {
    const ask = payload.ask
    const attempt =
      parent.attempts.find(
        (candidate) =>
          candidate.execution.attemptRef.attemptId === payload.attemptId,
      ) ?? null
    if (ask.kind === "related") {
      const admission: Types.Mutable<RelatedTaskAdmissionInput> = {
        parent,
        attempt,
        key: ask.key,
        label: ask.label,
        plan: ask.plan,
        selection: ask.selection,
        wait: ask.wait,
        returnResult: ask.returnResult,
      }
      if (ask.title !== undefined)
        admission.numberedTitle = Effect.succeed(ask.title)
      if (ask.opening !== undefined) admission.opening = ask.opening
      const admitted = yield* (yield* RelatedTaskAdmission).admit(admission)
      return [{ label: ask.label, taskId: admitted.taskId }]
    }
    if (ask.kind === "request") {
      const registered = yield* (yield* TaskInteractionService).registerAsked({
        interaction: ask.interaction,
        review: ask.review,
        appliedByDomain: ask.appliedByDomain,
      })
      return [{ label: "request", taskId: registered.requestTaskId }]
    }
    const kernel = yield* TaskCommandService
    const scheduler = yield* AttemptSchedulerService
    const root = yield* (yield* TaskAuthorityRepository).getRoot(payload.rootId)
    if (Option.isNone(root) || root.value.kind !== "ordinary")
      return yield* new AskRefused({
        message: `The root Task of Task ${parent.taskId} is no longer open to new Tasks.`,
      })
    const admission: Types.Mutable<TaskGraphAdmissionInput> = {
      proposal: decodeTaskGraphProposal({
        proposalId: ask.key,
        rootId: root.value.rootId,
        expectedPriorHeadRevisionId: root.value.graphHeadRevisionId,
        rootGoalRef: root.value.goalHead,
        parentTaskId: ask.parentTaskId,
        originEvidenceRef: ask.originEvidenceRef,
        trees: ask.trees,
        fileHandoff: ask.fileHandoff,
      }),
      actorAttemptId: payload.attemptId,
      authorityRefs: ask.authorityRefs,
      proposedAt: ask.proposedAt,
      forkedConversation: ask.forkedConversation,
      onCommitted: (committed) =>
        Effect.gen(function* () {
          for (const each of ask.forwarded ?? []) {
            const taskId = committed.labelMap.find(
              (entry) => entry.label === each.key,
            )?.taskRef.taskId
            if (taskId === undefined) continue
            for (const turn of each.turns)
              yield* scheduler.queueBeforeStart(
                forwardedTurnMessage({
                  actorTaskId: parent.taskId,
                  personId: parent.identity.personId,
                  authorityRefs: ask.authorityRefs,
                  taskId,
                  turn,
                  requestedAt: ask.proposedAt,
                }),
              )
          }
          yield* kernel.releaseWithin(
            committed.labelMap.map((entry) => entry.taskRef.taskId),
          )
        }).pipe(
          Effect.mapError(
            (cause) =>
              new TaskAskDeliveryError({
                message: "The admitted Tasks could not be released.",
                cause,
              }),
          ),
        ),
    }
    if (ask.delivery !== undefined) admission.delivery = ask.delivery
    if (ask.senderPersonId !== undefined)
      admission.sender = { personId: ask.senderPersonId }
    const receipt = yield* (yield* TaskGraphAdmissionService).admit(admission)
    return receipt.labelMap.map((entry) => ({
      label: entry.label,
      taskId: entry.taskRef.taskId,
    }))
  })
}

function requireAsker(input: {
  readonly payload: TaskAskCommand
  readonly sourceComputerId: string
}) {
  const { payload } = input
  return Effect.gen(function* () {
    const found = yield* (yield* TaskQueryService).getTask(payload.askingTaskId)
    if (Option.isNone(found))
      return yield* notYet(
        "The Task that asks has not arrived on this computer.",
      )
    const asking = found.value
    if (
      asking.rootRef.taskId !== payload.rootId ||
      asking.spaceRef.spaceId !== payload.spaceId ||
      asking.identity.personId !== payload.person.contextIdentityId
    )
      return yield* new AskRefused({
        message: "The ask names a Task outside its own root Task or person.",
      })
    if (asking.settlement?.lifecycle === "terminal")
      return yield* new AskRefused({
        message: `Task ${asking.taskId} has settled, so what it asked is not admitted.`,
      })
    if (payload.attemptId === null) return asking
    const seat = yield* taskSeatRoute({
      taskId: asking.taskId,
      spaceId: asking.spaceRef.spaceId,
    })
    if (seat.computer.computerId !== input.sourceComputerId)
      return yield* notYet(
        "This computer has not seen the asking computer hold the Task's seat yet.",
      )
    if (
      !asking.attempts.some(
        (attempt) =>
          attempt.execution.attemptRef.attemptId === payload.attemptId,
      )
    )
      return yield* notYet(
        "The Attempt that asks has not arrived on this computer.",
      )
    return asking
  })
}

export function receiveTaskAsk(input: JournalCommandReceiveInput) {
  return Effect.gen(function* () {
    const payload = yield* Schema.decodeUnknownEffect(TaskAskCommandSchema)(
      input.command.payload,
      { onExcessProperty: "error" },
    )
    if (
      input.sourceEntry.kind !== personCommandRequestedKind.kind ||
      input.sourceEntry.subject !== payload.commandId ||
      input.command.commandId !== payload.commandId ||
      input.command.target !== payload.askingTaskId ||
      input.target.subject !== payload.askingTaskId ||
      input.target.spaceId !== payload.spaceId ||
      payload.commandId !==
        (yield* taskAskCommandId({
          rootId: payload.rootId,
          askingTaskId: payload.askingTaskId,
          key: payload.ask.key,
        }))
    )
      return yield* notYet(
        "The ask changed its signed source entry, its root Task or its Task.",
      )
    if (!ownerPrincipalRefsEqual(payload.person, input.sourceOwner))
      return yield* encodeResult({
        kind: "refused",
        message:
          "The ask names a person other than the one whose computer signed it.",
      })
    if (payload.ask.kind === "graph")
      yield* carriedMessageFilesHere(
        (payload.ask.forwarded ?? []).flatMap((each) =>
          each.turns.flatMap((turn) => turn.files),
        ),
        input,
      )
    return yield* decideAsk({
      payload,
      sourceComputerId: input.sourceComputer.computerId,
    })
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof JournalCommandRelayError
        ? cause
        : notYet(
            "The root Task's computer could not admit the ask yet.",
            cause,
          ),
    ),
  )
}

export function decideAsk(input: {
  readonly payload: TaskAskCommand
  readonly sourceComputerId: string
}) {
  const { payload } = input
  return Effect.gen(function* () {
    const rootSeat = yield* taskSeatRoute({
      taskId: payload.rootId,
      spaceId: payload.spaceId,
    })
    if (rootSeat.kind === "remote")
      return yield* notYet(
        "The root Task's seat moved before the ask was admitted; it goes to the new holder.",
      )
    const database = yield* SqliteGatewayDatabase
    const goingTo = yield* handBackOf(database, payload.rootId)
    if (Option.isSome(goingTo)) {
      yield* wantHandBack(database, payload.rootId)
      yield* Effect.logInfo(
        "An ask reached this computer for a Task tree it is handing back, so the tree goes back first and the ask follows it there.",
        {
          rootId: payload.rootId,
          askingTaskId: payload.askingTaskId,
          successor: goingTo.value,
        },
      )
      return yield* notYet(
        "The root Task is going back to the computer its Space's Tasks run on; the ask goes to it there.",
      )
    }
    if (
      rootSeat.held &&
      !(yield* taskSeatActsHere({
        taskId: payload.rootId,
        spaceId: payload.spaceId,
      }))
    )
      return yield* notYet(
        "This computer holds the root Task's seat but may have been away, so it first hears from its paired computers whether another took the Task over before it admits the ask.",
      )
    const waits = new Set<string>()
    const askerSeat = yield* taskSeatRoute({
      taskId: payload.askingTaskId,
      spaceId: payload.spaceId,
    })
    const outcome = yield* requireAsker({
      payload,
      sourceComputerId: input.sourceComputerId,
    }).pipe(
      Effect.flatMap((parent) => admitAsk({ payload, parent })),
      Effect.provideService(AskedFromElsewhere, {
        askingTaskId: askerSeat.kind === "remote" ? payload.askingTaskId : null,
        anchorTurnId: payload.anchorTurnId,
        placements: payload.ask.kind === "graph" ? payload.ask.placements : {},
        waits,
      }),
      Effect.result,
    )
    if (Result.isSuccess(outcome))
      return yield* encodeResult({
        kind: "admitted",
        created: outcome.success,
        waits:
          payload.ask.kind === "request"
            ? payload.ask.wait && askerSeat.kind === "remote"
              ? outcome.success.map((created) => created.taskId)
              : []
            : [...waits],
      })
    const cause = outcome.failure
    if (cause instanceof AskRefused)
      return yield* encodeResult({ kind: "refused", message: cause.message })
    if (
      cause instanceof RelatedTaskAdmissionError &&
      cause.disposition === "cannot_run"
    )
      return yield* encodeResult({ kind: "refused", message: cause.message })
    if (
      cause instanceof TaskGraphAdmissionRefused &&
      cause.refusal.kind !== "stale_task_head" &&
      cause.refusal.kind !== "dependency_unreadable"
    )
      return yield* encodeResult({
        kind: "refused",
        message: `${cause.refusal.kind}: ${cause.message}`,
      })
    return yield* Effect.fail(cause)
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof JournalCommandRelayError
        ? cause
        : notYet(
            "The root Task's computer could not admit the ask yet.",
            cause,
          ),
    ),
  )
}
