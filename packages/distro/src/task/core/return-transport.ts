import { resolveJournalEntry } from "#outer/journal/content"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { FleetFactEnvelopeSchema } from "@outer/gate/contracts/fleet-fact"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Effect, Option, Schema } from "effect"
import {
  JournalCommandReceiver,
  JournalCommandRelayError,
} from "#outer/fleet/journal-command-relay"
import {
  CommandRequestedSchema,
  commandRequestedKind,
} from "#outer/journal/command-kinds"
import { journalSpaceScope } from "#outer/journal/entry"
import { readJournalSubjectRecords } from "#outer/journal/read"
import { SpaceRepository } from "#outer/spaces/space-repository"
import {
  DELEGATED_TASK_COMMAND,
  TaskReturnDeliverySchema,
  type TaskReturn,
} from "@outer/gate/contracts/journal-command-kinds"
import { delegatedRootId } from "#outer/spaces/subtree/delegated-task-command"
import { admitReleasedTaskReturn } from "#outer/task/core/return-delivery"
import { TaskQueryService } from "#outer/task/queries/service"

type Input = Parameters<typeof JournalCommandReceiver.Service.receive>[0]

const refused = (message: string) =>
  Effect.fail(new JournalCommandRelayError({ message }))

function declaredResult(returned: TaskReturn): TaskReturn {
  return {
    ...returned,
    settlement: {
      ...returned.settlement,
      continuation: null,
      evidenceRefs: [],
      resourceUsage: { measurements: [], debitRefs: [], evidenceRefs: [] },
      terminalOutcome:
        returned.settlement.terminalOutcome === null
          ? null
          : { ...returned.settlement.terminalOutcome, evidenceRefs: [] },
    },
  }
}

function requestedDelegation(input: {
  readonly requesterTaskId: string
  readonly requesterSpaceId: string
  readonly targetSpaceId: string
  readonly delegatedTaskId: string
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const rows = yield* readJournalSubjectRecords({
      database,
      scope: journalSpaceScope(input.requesterSpaceId),
      groups: [commandRequestedKind.group],
      subject: input.requesterTaskId,
    })
    for (const row of rows) {
      const entry = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(FleetFactEnvelopeSchema),
      )(row.envelopeJson).pipe(
        Effect.flatMap((envelope) => resolveJournalEntry(envelope, database)),
      )
      if (entry.kind !== commandRequestedKind.kind) continue
      const requested = yield* Schema.decodeUnknownEffect(
        CommandRequestedSchema,
      )(entry.value)
      if (
        requested.kind === DELEGATED_TASK_COMMAND &&
        requested.target === input.targetSpaceId &&
        (yield* delegatedRootId(requested.commandId)) === input.delegatedTaskId
      )
        return true
    }
    return false
  })
}

export function receiveTaskReturn(input: Input) {
  return Effect.gen(function* () {
    const returned = yield* Schema.decodeUnknownEffect(
      TaskReturnDeliverySchema,
    )(input.command.payload, { onExcessProperty: "error" })
    const tasks = yield* TaskQueryService
    const requester = yield* tasks.getTask(returned.returnTo.taskId)
    const scope = input.sourceEntry.scope
    if (
      Option.isNone(requester) ||
      requester.value.rootRef.taskId !== returned.returnTo.rootRef.taskId ||
      input.target.subject !== returned.returnTo.taskId ||
      input.command.target !== returned.returnTo.taskId ||
      input.command.sourceTaskId !== returned.sourceTaskId ||
      input.command.sourceEntryId !== returned.sourceEntryId ||
      input.sourceEntry.subject !== returned.sourceTaskId ||
      scope.kind !== "space"
    )
      return yield* refused(
        "The return changed its signed source Task or its requester.",
      )
    const targetSpaceId = scope.space.spaceId
    const owner = yield* (yield* SpaceRepository).loadSpaceOwner(targetSpaceId)
    const requesterSpaceId = (yield* (yield* SpaceRepository).loadTaskSpace(
      requester.value.taskId,
    )).spaceId
    const returnsHere = Option.exists(
      yield* tasks.getTask(returned.sourceTaskId),
      (source) => source.returnTo?.taskId === requester.value.taskId,
    )
    const ownChild = targetSpaceId === requesterSpaceId && returnsHere
    const awaitedHere =
      returnsHere &&
      requester.value.dependsOn.some(
        (dependency) => dependency.taskId === returned.sourceTaskId,
      )
    if (
      !ownerPrincipalRefsEqual(owner, input.sourceOwner) ||
      !(
        ownChild ||
        awaitedHere ||
        (yield* requestedDelegation({
          requesterTaskId: requester.value.taskId,
          requesterSpaceId,
          targetSpaceId,
          delegatedTaskId: returned.sourceTaskId,
        }))
      )
    )
      return yield* refused(
        "The requester never delegated this Task to the Space that returned it.",
      )
    const admitted = yield* admitReleasedTaskReturn(
      input.command,
      declaredResult(returned),
    )
    return { result: { kind: "accepted", entryId: admitted.entryId } }
  })
}
