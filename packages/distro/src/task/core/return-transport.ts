import { resolveJournalEntry } from "#outer/journal/content"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Clock, Effect, Option, Schema } from "effect"
import {
  LeadFeedEntrySchema,
  leadOwnerId,
  leadTaskHolderKey,
  LeadTaskHolderSchema,
} from "@outer/gate/contracts/lead"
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
import { decodeStoredRecord } from "#outer/journal/stored-record"
import { readJournalEntry } from "#outer/journal/record-reads"
import { type TaskHolder, TaskHolders } from "#outer/lead/task-holders"
import { outerRecords, recordTakesEffect } from "#outer/lead/records-schema"
import { outerLeadFeed } from "#outer/lead/lead-schema"
import { and, eq, gt } from "drizzle-orm"
import { SpaceRepository } from "#outer/spaces/space-repository"
import {
  DELEGATED_TASK_COMMAND,
  TaskReturnDeliverySchema,
  type TaskReturn,
} from "@outer/gate/contracts/journal-command-kinds"
import { delegatedRootId } from "#outer/spaces/subtree/delegated-task-command"
import {
  admitReleasedTaskReturn,
  isSetAsideChildReturn,
} from "#outer/task/core/return-delivery"
import { TaskQueryService } from "#outer/task/queries/service"
import type { AddressedCommand } from "#outer/task/core/addressed-commands"

type Input = Parameters<typeof JournalCommandReceiver.Service.receive>[0]

const refused = (message: string) =>
  Effect.fail(new JournalCommandRelayError({ message }))

const RETURN_SENDER_WAIT_MILLIS = 24 * 60 * 60_000

const decodeFeedEntry = Schema.decodeUnknownOption(
  Schema.fromJsonString(LeadFeedEntrySchema),
)
const decodeHolder = Schema.decodeUnknownOption(LeadTaskHolderSchema)

const heldAfterSource = (input: {
  readonly owner: Parameters<typeof leadOwnerId>[0]
  readonly taskId: string
  readonly sourceEntryId: string
  readonly computer: string
}) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const numbered = yield* database.db
      .select({ revision: outerRecords.revision })
      .from(outerRecords)
      .where(eq(outerRecords.recordId, input.sourceEntryId))
      .get()
    if (numbered?.revision === null || numbered?.revision === undefined)
      return false
    const writes = yield* database.db
      .select({ entryJson: outerLeadFeed.entryJson })
      .from(outerLeadFeed)
      .where(
        and(
          eq(outerLeadFeed.owner, leadOwnerId(input.owner)),
          eq(outerLeadFeed.objectKey, leadTaskHolderKey(input.taskId)),
          eq(outerLeadFeed.kind, "write"),
          gt(outerLeadFeed.revision, numbered.revision),
        ),
      )
      .all()
    return writes.some((row) =>
      Option.exists(
        decodeFeedEntry(row.entryJson),
        (entry) =>
          entry.item.kind === "write" &&
          Option.exists(
            decodeHolder(entry.item.write.body.value),
            (holder) => holder.computer === input.computer,
          ),
      ),
    )
  })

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
      const entry = yield* decodeStoredRecord(row.recordJson).pipe(
        Effect.flatMap((record) =>
          resolveJournalEntry({ record, revision: row.revision }, database),
        ),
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

function admitReturned(input: {
  readonly returned: TaskReturn
  readonly sourceOwner: Input["sourceOwner"]
  readonly targetSpaceId: string
  readonly command: Input["command"]
}) {
  return Effect.gen(function* () {
    const { returned } = input
    const tasks = yield* TaskQueryService
    const requester = yield* tasks.getTask(returned.returnTo.taskId)
    if (Option.isNone(requester))
      return yield* refused("The return's requester is not on this computer.")
    const owner = yield* (yield* SpaceRepository).loadSpaceOwner(
      input.targetSpaceId,
    )
    const requesterSpaceId = (yield* (yield* SpaceRepository).loadTaskSpace(
      requester.value.taskId,
    )).spaceId
    const returnsHere = Option.exists(
      yield* tasks.getTask(returned.sourceTaskId),
      (source) => source.returnTo?.taskId === requester.value.taskId,
    )
    const ownChild = input.targetSpaceId === requesterSpaceId && returnsHere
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
          targetSpaceId: input.targetSpaceId,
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
    ).pipe(
      Effect.catchIf(isSetAsideChildReturn, (kept) =>
        kept.behind
          ? refused(kept.message)
          : Effect.fail(
              new JournalCommandRelayError({
                code: "refused",
                message: kept.message,
              }),
            ),
      ),
    )
    const result: Schema.Schema.Type<typeof Schema.JsonObject> = {
      kind: "accepted",
      entryId: admitted.entryId,
    }
    return { result }
  })
}

export function receiveTaskReturn(input: Input) {
  return Effect.gen(function* () {
    const returned = yield* Schema.decodeUnknownEffect(
      TaskReturnDeliverySchema,
    )(input.command.payload, { onExcessProperty: "error" })
    const requester = yield* (yield* TaskQueryService).getTask(
      returned.returnTo.taskId,
    )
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
    return yield* admitReturned({
      returned,
      sourceOwner: input.sourceOwner,
      targetSpaceId: scope.space.spaceId,
      command: input.command,
    })
  })
}

export function applyAddressedTaskReturn(
  command: AddressedCommand,
  firstHeardAt: number,
) {
  return Effect.gen(function* () {
    const returned = yield* Schema.decodeUnknownEffect(
      TaskReturnDeliverySchema,
    )(command.payload, { onExcessProperty: "error" })
    const author = command.entry.author
    if (
      author.kind !== "runtime" ||
      command.taskId !== returned.returnTo.taskId ||
      (command.commandId !== `return:${returned.sourceEntryId}` &&
        !command.commandId.startsWith(`return:${returned.sourceEntryId}:`))
    )
      return yield* new JournalCommandRelayError({
        code: "refused",
        message: "The return changed its source Task or its requester.",
      })
    const database = yield* SqliteGatewayDatabase
    const sourceEntry = yield* readJournalEntry({
      database,
      entryId: returned.sourceEntryId,
    })
    if (sourceEntry === null)
      return yield* new JournalCommandRelayError({
        message:
          "The return's signed source entry has not reached this computer yet.",
      })
    const takesEffect = yield* database.db
      .select({ recordId: outerRecords.recordId })
      .from(outerRecords)
      .where(
        and(
          eq(outerRecords.recordId, returned.sourceEntryId),
          recordTakesEffect,
        ),
      )
      .get()
    const scope = sourceEntry.scope
    if (
      takesEffect === undefined ||
      sourceEntry.subject !== returned.sourceTaskId ||
      scope.kind !== "space" ||
      !ownerPrincipalRefsEqual(sourceEntry.writtenBy.owner, author.for)
    )
      return yield* new JournalCommandRelayError({
        code: "refused",
        message:
          "The return does not match its signed source entry: that entry was set aside, or names another Task or owner.",
      })
    const sender = command.entry.writtenBy.computer.computerId
    if (sourceEntry.writtenBy.computer.computerId !== sender) {
      const holders = yield* Effect.serviceOption(TaskHolders)
      const holder = Option.isNone(holders)
        ? Option.none<TaskHolder>()
        : yield* holders.value.holder({
            owner: sourceEntry.writtenBy.owner,
            taskId: returned.sourceTaskId,
          })
      const held =
        Option.exists(holder, (current) => current.computer === sender) ||
        (yield* heldAfterSource({
          owner: sourceEntry.writtenBy.owner,
          taskId: returned.sourceTaskId,
          sourceEntryId: returned.sourceEntryId,
          computer: sender,
        }))
      if (!held) {
        if (
          firstHeardAt + RETURN_SENDER_WAIT_MILLIS <
          (yield* Clock.currentTimeMillis)
        ) {
          yield* Effect.logWarning(
            "A Task's return waited a day for this computer to learn that its sender held the source Task, and is no longer taken.",
            {
              code: "task_return_withdrawn",
              taskId: command.taskId,
              sourceTaskId: returned.sourceTaskId,
              sender,
            },
          )
          return yield* new JournalCommandRelayError({
            code: "refused",
            message:
              "The return comes from a computer that neither wrote its source entry nor held its source Task after that entry.",
          })
        }
        return yield* new JournalCommandRelayError({
          message:
            "The return comes from a computer that neither wrote its source entry nor held its source Task after that entry here yet.",
        })
      }
    }
    return (yield* admitReturned({
      returned,
      sourceOwner: sourceEntry.writtenBy.owner,
      targetSpaceId: scope.space.spaceId,
      command: {
        commandId: command.commandId,
        kind: "task.return",
        sourceTaskId: returned.sourceTaskId,
        sourceEntryId: returned.sourceEntryId,
        target: returned.returnTo.taskId,
        payload: command.payload,
      },
    })).result
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof JournalCommandRelayError
        ? cause
        : new JournalCommandRelayError({
            message: "The return could not be admitted yet.",
            cause,
          }),
    ),
  )
}
