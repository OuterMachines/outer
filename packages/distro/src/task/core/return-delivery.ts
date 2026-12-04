import { personRef } from "@outer/gate/contracts/context-identity"
import { outerTaskReturns } from "#outer/database/task-return-schema"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq } from "drizzle-orm"
import { FleetFactJsonValueSchema } from "@outer/gate/contracts/fleet-fact"
import { Clock, Effect, Option, Schema } from "effect"
import { ConversationReader } from "#outer/conversation/conversation-reader"
import { dispatchOutbox } from "#outer/journal/command-outbox"
import { Journal } from "#outer/journal/journal"
import { resolveTaskSpaceAccess } from "#outer/spaces/task-space-access"
import {
  TaskReturnAcceptedSchema,
  TaskReturnDeliverySchema,
} from "@outer/gate/contracts/journal-command-kinds"
import {
  taskReturnedKind,
  taskReturnAcknowledgedKind,
} from "#outer/task/core/return-kinds"
import { commitTaskEntry } from "#outer/task/persistence/task-stream"
import {
  directGateReads,
  rulesChangeNotes,
} from "#outer/task/core/dependency-gates"
import { TaskQueryService } from "#outer/task/queries/service"
import { AttemptSchedulerService } from "#outer/task/invocation/scheduler"
import { TaskCommandService } from "#outer/task/commands/service"
import { JournalCommandRelay } from "#outer/fleet/journal-command-relay"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import {
  resolveCurrentTaskFleetSeatDecision,
  seatTakenOver,
} from "#outer/fleet/task-seat-authority"
import { journalSpaceScope } from "#outer/journal/entry"
import { readJournalEntry } from "#outer/journal/seated-stream"
import { taskSeatRoute } from "#outer/journal/person-command"
import { lateDecisionsRecorded } from "#outer/fleet/task-late-decisions"
import {
  attestedReaders,
  audienceOf,
  carriedAudience,
  recordTaskRead,
  requireTaskDisclosure,
  widenedAudience,
  taskAudienceReaders,
} from "#outer/task/core/read-restriction"
import {
  type TaskResultValue,
  type TaskView,
  withoutProgramDiagnostics,
} from "@outer/gate/contracts/task"
import type { JournalContentObject } from "@outer/gate/contracts/journal"
import { verifyJournalContent } from "#outer/journal/content"
import { vouchedReaders } from "#outer/task/core/read-restriction-record"
import type { OutboxCommand } from "@outer/gate/contracts/journal-command"
import { taskRows } from "#outer/execution-core/task-row-schema"

function admitTaskReturn(command: OutboxCommand) {
  return Effect.gen(function* () {
    const queries = yield* TaskQueryService
    const returned = yield* Schema.decodeUnknownEffect(
      TaskReturnDeliverySchema,
    )(command.payload)
    const requester = yield* queries.getTask(returned.returnTo.taskId)
    const source = yield* queries.getTask(returned.sourceTaskId)
    if (
      Option.isNone(requester) ||
      Option.isNone(source) ||
      requester.value.rootRef.taskId !== returned.returnTo.rootRef.taskId ||
      source.value.rootRef.taskId !== returned.sourceRootRef.taskId ||
      source.value.returnTo?.taskId !== returned.returnTo.taskId ||
      source.value.returnTo?.rootRef.taskId !==
        returned.returnTo.rootRef.taskId ||
      command.sourceTaskId !== returned.sourceTaskId ||
      command.sourceEntryId !== returned.sourceEntryId
    )
      return yield* Effect.fail(
        new Error(
          "A returned result no longer matches its admitted source and requester.",
        ),
      )
    const principal = personRef(requester.value.identity.personId)
    yield* resolveTaskSpaceAccess({
      rootId: returned.sourceRootRef.taskId,
      principal,
    })
    const admitted = yield* admitReleasedTaskReturn(command, returned)
    return { ...admitted, source: source.value }
  })
}

export function admitReleasedTaskReturn(
  command: OutboxCommand,
  returned: Schema.Schema.Type<typeof TaskReturnDeliverySchema>,
) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const queries = yield* TaskQueryService
    const journal = yield* Journal
    const conversations = yield* ConversationReader
    const scheduler = yield* AttemptSchedulerService
    const kernel = yield* TaskCommandService
    const requester = yield* queries.getTask(returned.returnTo.taskId)
    if (
      Option.isNone(requester) ||
      requester.value.rootRef.taskId !== returned.returnTo.rootRef.taskId ||
      command.sourceTaskId !== returned.sourceTaskId ||
      command.sourceEntryId !== returned.sourceEntryId ||
      command.target !== returned.returnTo.taskId
    )
      return yield* Effect.fail(
        new Error(
          "The released return changed its exact requester or source entry.",
        ),
      )
    const prior = yield* database.db
      .select()
      .from(outerTaskReturns)
      .where(
        and(
          eq(outerTaskReturns.taskId, returned.returnTo.taskId),
          eq(outerTaskReturns.sourceTaskId, returned.sourceTaskId),
          eq(outerTaskReturns.sourceEntryId, returned.sourceEntryId),
        ),
      )
      .get()
    if (prior !== undefined) {
      const entry = yield* readJournalEntry({
        database,
        entryId: prior.entryId,
      })
      if (entry === null)
        return yield* Effect.fail(
          new Error("The admitted return has no durable target entry."),
        )
      yield* scheduler
        .release({ taskIds: [returned.sourceTaskId] })
        .pipe(
          Effect.catch((cause) =>
            Effect.logWarning(
              "The admitted return's dependents are released at the next computer start.",
              { taskId: returned.sourceTaskId, cause },
            ),
          ),
        )
      return {
        entryId: prior.entryId,
        outcomeEntry: entry.envelope,
        returned: yield* Schema.decodeUnknownEffect(
          Schema.fromJsonString(TaskReturnDeliverySchema),
        )(prior.valueJson),
      }
    }
    const { valueContent, ...admitted } = yield* admittedByRequester(returned)
    const values = yield* returnedValueContent({
      values: admitted.values ?? [],
      content: valueContent ?? [],
    })
    yield* recordTaskRead({
      taskId: admitted.returnTo.taskId,
      spaceIds: admitted.readRestriction ?? [],
    })
    const encoded = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(FleetFactJsonValueSchema),
    )(JSON.stringify(admitted))
    const result = yield* journal.content(encoded)
    const committed = yield* kernel.withTaskTransactions(
      [returned.returnTo.taskId],
      commitTaskEntry({
        journal,
        place: yield* conversations.placeOfTask(returned.returnTo.taskId),
        taskId: returned.returnTo.taskId,
        author: {
          kind: "runtime",
          personId: requester.value.identity.personId,
        },
        kind: taskReturnedKind,
        value: {
          sourceTaskId: returned.sourceTaskId,
          sourceEntryId: returned.sourceEntryId,
          sourceResultRef: returned.sourceResultRef,
          requesterTaskId: returned.returnTo.taskId,
          resultRef: result.digest,
          outcome: admitted.settlement.terminalOutcome?.kind ?? null,
          sequence: admitted.settlement.sequence,
        },
        contentObjects: [result, ...values],
        content: [],
        idempotencyKey: [command.commandId],
      }).pipe(Effect.tap(() => kernel.releaseWithin([returned.sourceTaskId]))),
    )
    const entry = committed.entries[0]
    if (entry === undefined)
      return yield* Effect.fail(
        new Error("The requester did not commit a return outcome."),
      )
    return {
      entryId: entry.entryId,
      outcomeEntry: entry.envelope,
      returned: admitted,
    }
  })
}

type ReturnDelivery = Schema.Schema.Type<typeof TaskReturnDeliverySchema>

function returnedValueContent(input: {
  readonly values: ReadonlyArray<TaskResultValue>
  readonly content: ReadonlyArray<JournalContentObject>
}) {
  return Effect.gen(function* () {
    const verified = new Map(
      (yield* verifyJournalContent(input.content)).map(
        (object) => [object.digest, object] as const,
      ),
    )
    const ordered: Array<JournalContentObject> = []
    for (const value of input.values) {
      const object = verified.get(value.ref)
      if (object === undefined)
        return yield* Effect.fail(
          new Error(
            `The return hands on the stored value ${value.name} without its content.`,
          ),
        )
      ordered.push(object)
    }
    if (verified.size !== ordered.length)
      return yield* Effect.fail(
        new Error(
          "The return carries content for a stored value it does not hand on.",
        ),
      )
    return ordered
  })
}

function withheld(returned: ReturnDelivery, message: string): ReturnDelivery {
  const settlement = returned.settlement
  const {
    readers: _readers,
    values: _values,
    valueContent: _valueContent,
    ...kept
  } = returned
  return {
    ...kept,
    settlement: {
      ...withoutProgramDiagnostics(settlement),
      terminalOutcome:
        settlement.terminalOutcome === null ||
        settlement.terminalOutcome === undefined
          ? settlement.terminalOutcome
          : {
              ...settlement.terminalOutcome,
              kind: "failed" as const,
              summary: message,
            },
    },
    readRestriction: [],
    refusal: { code: "disclosure_widening", message },
    body: message,
  }
}

function returnWrittenAt(input: {
  readonly returned: ReturnDelivery
  readonly source: TaskView
}) {
  const settlement = input.returned.settlement
  return (
    input.source.attempts?.find(
      (attempt) => attempt.attemptId === input.returned.sourceResultRef,
    )?.settlement?.recordedAt ??
    settlement.terminalOutcome?.recordedAt ??
    settlement.recordedAt
  )
}

function releasedReturn(input: {
  readonly returned: ReturnDelivery
  readonly source: TaskView
}) {
  return Effect.gen(function* () {
    const route = input.source.returnTo?.route
    const requester =
      route === undefined
        ? Option.getOrUndefined(
            yield* (yield* TaskQueryService).getTask(
              input.returned.returnTo.taskId,
            ),
          )
        : undefined
    const requesterSpaceId = route?.spaceId ?? requester?.spaceRef.spaceId
    const audience =
      route?.audience ??
      (requester === undefined
        ? null
        : yield* taskAudienceReaders(requester.taskId))
    if (requesterSpaceId === undefined || audience === null)
      return withheld(
        input.returned,
        "The readers of the Task this result returns to are unknown on this computer, so the result is withheld.",
      )
    const restriction = input.returned.readRestriction ?? []
    return yield* requireTaskDisclosure({
      taskId: input.returned.sourceTaskId,
      targetSpaceId: requesterSpaceId,
      port: "return",
      restriction,
      audience,
    }).pipe(
      Effect.andThen(
        attestedReaders({
          taskId: input.returned.sourceTaskId,
          spaceIds: restriction,
        }),
      ),
      Effect.andThen((readers) =>
        Effect.gen(function* () {
          const notes = yield* rulesChangeNotes({
            task: input.source,
            reads: directGateReads(yield* SqliteGatewayDatabase),
            writtenAt: returnWrittenAt(input),
          })
          const delivery: ReturnDelivery = {
            ...input.returned,
            readers,
            ...(notes.length === 0
              ? {}
              : {
                  body: [input.returned.body, ...notes]
                    .filter((part) => part !== undefined && part !== "")
                    .join("\n\n"),
                }),
          }
          return delivery
        }),
      ),
      Effect.catchTag("TaskDisclosureRefused", (refusal) =>
        Effect.succeed(withheld(input.returned, refusal.message)),
      ),
    )
  })
}

function admittedByRequester(returned: ReturnDelivery) {
  return Effect.gen(function* () {
    const requesterTaskId = returned.returnTo.taskId
    const audience = yield* taskAudienceReaders(requesterTaskId)
    const requester = yield* (yield* TaskQueryService).getTask(requesterTaskId)
    if (Option.isNone(requester))
      return yield* Effect.fail(
        new Error("The return's requester Task is unavailable."),
      )
    const widened = yield* widenedAudience({
      restriction: returned.readRestriction ?? [],
      recipients: audience === null ? null : audienceOf(audience),
      recipientsSpaceId: requester.value.spaceRef.spaceId,
      attested: yield* Effect.cached(
        carriedAudience(requesterTaskId).pipe(
          Effect.map((carried) => [...vouchedReaders(returned), ...carried]),
        ),
      ),
    })
    return widened.length === 0
      ? returned
      : withheld(
          returned,
          `The returned result read content from ${widened.join(", ")}, which some readers of the requesting Task cannot read or whose readers this computer does not know, so the result is withheld.`,
        )
  })
}

function requesterSeatRoute(input: {
  readonly requesterTaskId: string
  readonly rootId: string
  readonly spaceId: string
}) {
  return Effect.gen(function* () {
    const requester = yield* taskSeatRoute({
      taskId: input.requesterTaskId,
      spaceId: input.spaceId,
    })
    if (
      requester.kind === "remote" ||
      requester.held ||
      input.rootId === input.requesterTaskId
    )
      return requester
    const root = yield* taskSeatRoute({
      taskId: input.rootId,
      spaceId: input.spaceId,
    })
    return root.kind === "remote" ? root : requester
  })
}

export function deliverTaskReturns() {
  return Effect.gen(function* () {
    const queries = yield* TaskQueryService
    const journal = yield* Journal
    const conversations = yield* ConversationReader
    const relay = yield* Effect.serviceOption(JournalCommandRelay)
    const computer = yield* LocalComputerIdentity
    const facts = yield* FleetFactRepository
    const database = yield* SqliteGatewayDatabase
    const scheduler = yield* AttemptSchedulerService
    const parkedUntil = (source: TaskView) =>
      Effect.gen(function* () {
        const at = new Date(yield* Clock.currentTimeMillis).toISOString()
        const decision = yield* resolveCurrentTaskFleetSeatDecision(facts, {
          taskId: source.taskId,
          scope: journalSpaceScope(source.spaceRef.spaceId),
          at,
          inspectLifecycle: true,
        }).pipe(
          Effect.map(Option.some),
          Effect.catchIf(
            (cause) => cause.code === "seat_absent",
            () => Effect.succeedNone,
          ),
        )
        const recovered = Option.isNone(decision)
          ? undefined
          : seatTakenOver(decision.value)
        return recovered === undefined ||
          at >= recovered.prior.maxRenewableUntil ||
          (yield* lateDecisionsRecorded({
            database,
            spaceId: source.spaceRef.spaceId,
            taskId: source.taskId,
            recoveryId: recovered.transition.recoveryId,
          }))
          ? undefined
          : recovered.prior.maxRenewableUntil
      })
    const requesterSeatLapsed = (returned: ReturnDelivery) =>
      Effect.gen(function* () {
        const local = (yield* computer.current()).computerId
        const requesterTaskId = returned.returnTo.taskId
        if (
          returned.returnTo.route !== undefined &&
          returned.returnTo.route.computer.computerId !== local
        )
          return false
        const requester = yield* database.db
          .select({
            spaceId: taskRows.spaceId,
            settlementJson: taskRows.settlementJson,
          })
          .from(taskRows)
          .where(eq(taskRows.taskId, requesterTaskId))
          .get()
        if (requester === undefined) return false
        const admitted = yield* database.db
          .select({ entryId: outerTaskReturns.entryId })
          .from(outerTaskReturns)
          .where(
            and(
              eq(outerTaskReturns.taskId, requesterTaskId),
              eq(outerTaskReturns.sourceTaskId, returned.sourceTaskId),
              eq(outerTaskReturns.sourceEntryId, returned.sourceEntryId),
            ),
          )
          .get()
        if (admitted !== undefined) return false
        const at = new Date(yield* Clock.currentTimeMillis).toISOString()
        const decision = yield* resolveCurrentTaskFleetSeatDecision(facts, {
          taskId: requesterTaskId,
          scope: journalSpaceScope(requester.spaceId),
          at,
          inspectLifecycle: true,
        }).pipe(Effect.option)
        return (
          Option.isSome(decision) &&
          decision.value.seat.holderComputer.computerId === local &&
          at > decision.value.seat.leaseNotAfter &&
          (requester.settlementJson !== null ||
            decision.value.seat.status !== "active")
        )
      })
    const settledSeatEndedHere = (source: TaskView) =>
      Effect.gen(function* () {
        if (source.settlement?.lifecycle !== "terminal") return false
        const at = new Date(yield* Clock.currentTimeMillis).toISOString()
        const { seat } = yield* resolveCurrentTaskFleetSeatDecision(facts, {
          taskId: source.taskId,
          scope: journalSpaceScope(source.spaceRef.spaceId),
          at,
          inspectLifecycle: true,
        })
        return (
          seat.holderComputer.computerId !==
            (yield* computer.current()).computerId ||
          seat.status !== "active" ||
          at > seat.leaseNotAfter
        )
      })
    const releasedOf = (command: OutboxCommand) =>
      Schema.decodeUnknownEffect(TaskReturnDeliverySchema)(command.payload)
    const releaseWaitersOf = (sent: OutboxCommand) =>
      sent.sourceTaskId === null
        ? Effect.void
        : scheduler
            .release({ taskIds: [sent.sourceTaskId] })
            .pipe(
              Effect.catch((cause) =>
                Effect.logWarning(
                  "The Tasks waiting on a return that could not be delivered are released at the next computer start.",
                  { taskId: sent.sourceTaskId, cause },
                ),
              ),
            )
    return yield* dispatchOutbox({
      kind: "task.return",
      deliver: (sent, delivery) =>
        Effect.gen(function* () {
          const released = yield* releasedOf(sent)
          if (yield* requesterSeatLapsed(released))
            return { kind: "waits_for_requester_seat" as const }
          const source = yield* queries.getTask(released.sourceTaskId)
          if (Option.isNone(source))
            return yield* Effect.fail(
              new Error("The return's source Task is unavailable."),
            )
          const parked = yield* parkedUntil(source.value)
          if (parked !== undefined)
            return yield* Effect.fail(
              new Error(
                `Task ${source.value.taskId} was taken over from a computer that stopped answering, which may also have returned a result; its return waits until that computer is back and has recorded what it did, or until ${parked}.`,
              ),
            )
          const route = source.value.returnTo?.route
          const returned = yield* releasedReturn({
            returned: released,
            source: source.value,
          })
          const command = {
            ...sent,
            payload: yield* Schema.decodeUnknownEffect(
              Schema.fromJsonString(Schema.JsonObject),
            )(JSON.stringify(returned)),
          }
          const sourcePlace = yield* conversations.placeOfTask(
            source.value.taskId,
          )
          const requesterSpace = yield* database.db
            .select({ spaceId: taskRows.spaceId })
            .from(taskRows)
            .where(eq(taskRows.taskId, returned.returnTo.taskId))
            .get()
          if (requesterSpace === undefined)
            return yield* Effect.fail(
              new Error(
                "The Task the result goes back to has not reached this computer yet.",
              ),
            )
          const routed =
            route !== undefined &&
            route.computer.computerId !== (yield* computer.current()).computerId
              ? route
              : yield* requesterSeatRoute({
                  requesterTaskId: returned.returnTo.taskId,
                  rootId: returned.returnTo.rootRef.taskId,
                  spaceId: requesterSpace.spaceId,
                }).pipe(
                  Effect.map((seat) =>
                    seat.kind === "remote"
                      ? {
                          owner: sourcePlace.owner,
                          computer: seat.computer,
                          spaceId: sourcePlace.spaceId,
                        }
                      : undefined,
                  ),
                )
          if (routed === undefined)
            return {
              kind: "delivered" as const,
              ...(yield* admitTaskReturn(command)),
            }
          if (Option.isNone(relay))
            return yield* Effect.fail(
              new Error("The return awaits its paired command transport."),
            )
          const request = {
            command,
            sourceOwner: sourcePlace.owner,
            sourceSpaceId: sourcePlace.spaceId,
            target: {
              owner: routed.owner,
              computer: routed.computer,
              spaceId: routed.spaceId,
              subject: returned.returnTo.taskId,
            },
          }
          const inspect = !delivery.triedBefore
            ? Option.none()
            : yield* relay.value
                .deliver({
                  ...request,
                  command: { ...command, payload: {} },
                  phase: "inspect",
                })
                .pipe(Effect.option)
          const outcome = Option.isSome(inspect)
            ? inspect.value
            : yield* relay.value.deliver(request)
          yield* Schema.decodeUnknownEffect(TaskReturnAcceptedSchema)(
            outcome.result,
          )
          return {
            kind: "delivered" as const,
            entryId: outcome.entryId,
            outcomeEntry: outcome.outcomeEntry,
            returned,
            source: source.value,
          }
        }).pipe(Effect.tapError(() => releaseWaitersOf(sent))),
      isDelivered: (outcome) => outcome.kind === "delivered",
      heldUntilMadeDue: (outcome) =>
        outcome.kind === "waits_for_requester_seat",
      holdStillStands: (command) =>
        releasedOf(command).pipe(Effect.flatMap(requesterSeatLapsed)),
      recordOutcome: (command, outcome) =>
        Effect.gen(function* () {
          if (outcome.kind !== "delivered") return
          if (yield* settledSeatEndedHere(outcome.source)) {
            yield* Effect.logInfo(
              "A settled Task's return was admitted after its seat here ended, so its own history records no acknowledgement.",
              {
                commandId: command.commandId,
                taskId: outcome.source.taskId,
                requesterTaskId: outcome.returned.returnTo.taskId,
              },
            )
            return
          }
          yield* commitTaskEntry({
            journal,
            place: yield* conversations.placeOfTask(outcome.source.taskId),
            taskId: outcome.source.taskId,
            author: {
              kind: "runtime",
              personId: outcome.source.identity.personId,
            },
            kind: taskReturnAcknowledgedKind,
            value: {
              commandId: command.commandId,
              outcomeEntryId: outcome.entryId,
              outcomeEntry: outcome.outcomeEntry,
              requesterTaskId: outcome.returned.returnTo.taskId,
            },
            content: [],
            idempotencyKey: [command.commandId],
          })
        }),
    })
  })
}
