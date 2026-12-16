import {
  addressedSource,
  taskCommandAddressedKind,
} from "#outer/task/core/addressed-command-kinds"
import { handleHome } from "#outer/handles/home"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import {
  taskAskCommandKind,
  TaskAskCommandSchema,
  type TaskAskCommand,
  TaskAskResultSchema,
  type TaskAskResult,
} from "@outer/gate/contracts/journal-command-kinds"
import { decodeTaskGraphProposal } from "@outer/gate/contracts/task-graph"
import { Data, Effect, Option, Result, Schema, type Types } from "effect"
import {
  JournalCommandRelayError,
  type JournalCommandReceiveInput,
} from "#outer/fleet/journal-command-relay"
import { taskSeatRoute } from "#outer/journal/person-command"
import { TaskAuthorityRepository } from "#outer/roots/authority-repository"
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
import {
  carriedMessageFilesHere,
  filesOfAsk,
} from "#outer/fleet/carried-message-files"
import { AttemptSchedulerService } from "#outer/task/invocation/scheduler-contracts"
import { AskedFromElsewhere, AskRefused } from "#outer/task/core/task-ask-error"
import { jsonObject, taskAskCommandId } from "#outer/task/core/task-ask-relay"
import { TaskInteractionService } from "#outer/task/ingress/interaction-delivery"
import { TaskQueryService } from "#outer/task/queries/service"

class TaskAskDeliveryError extends Data.TaggedError("TaskAskDeliveryError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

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
  readonly sourceComputerId: string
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
    if (ask.automatic?.length && ask.parentTaskId !== parent.taskId)
      return yield* new AskRefused({
        message:
          "The asking Task can request automatic placement only for its own children.",
      })
    const automatic = new Set(ask.automatic)
    const decisions = new Map(
      ask.gatewayHandles?.map(({ key, digest }) => [key, digest]),
    )
    if (automatic.size > 0 || ask.gatewayHandles !== undefined) {
      if (
        !attempt ||
        parent.attempts.at(-1)?.execution.attemptRef.attemptId !==
          payload.attemptId ||
        (attempt.status !== "running" &&
          attempt.status !== "waiting" &&
          attempt.status !== "blocked")
      )
        return yield* new AskRefused({
          message:
            "Only the current parent Attempt can request automatic placement.",
        })
      if (
        ask.gatewayHandles === undefined ||
        decisions.size !== ask.gatewayHandles.length ||
        decisions.size !== automatic.size ||
        [...automatic].some((key) => !decisions.has(key))
      )
        return yield* new AskRefused({
          message:
            "Automatic placement needs the asking Gateway to confirm inherited handles. Update both computers and try again.",
        })
    }
    const host = [...decisions.values()].some((digest) => digest !== null)
      ? ((yield* handleHome(parent).pipe(
          Effect.mapError(
            (cause) => new AskRefused({ message: cause.message }),
          ),
        )) ?? input.sourceComputerId)
      : input.sourceComputerId
    const admission: Types.Mutable<TaskGraphAdmissionInput> = {
      ...(ask.automatic === undefined
        ? {}
        : {
            automatic,
            gatewayHandles: new Map(
              [...decisions].map(([key, digest]) => [
                key,
                { computerId: host, digest },
              ]),
            ),
          }),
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
        "This computer has not seen the asking computer hold the Task yet.",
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
    const askedOf =
      input.sourceEntry.kind === taskCommandAddressedKind.kind
        ? payload.rootId
        : payload.askingTaskId
    if (
      !addressedSource(input) ||
      input.command.kind !== taskAskCommandKind(payload.ask) ||
      input.command.commandId !== payload.commandId ||
      input.command.target !== askedOf ||
      input.target.subject !== askedOf ||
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
    yield* carriedMessageFilesHere(filesOfAsk(payload.ask), {
      sourceEntry: input.sourceEntry,
      sourceComputer: input.sourceComputer,
      personId: payload.person.contextIdentityId,
    })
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
        `Task ${payload.rootId} is held by another computer, which this computer reaches only once the connection to its lead comes.`,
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
      Effect.flatMap((parent) =>
        admitAsk({ payload, parent, sourceComputerId: input.sourceComputerId }),
      ),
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
