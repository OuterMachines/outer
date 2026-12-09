import {
  type TaskTriggerEvent,
  TaskTriggerEventSchema,
  TaskTriggeredSchema,
} from "@outer/gate/contracts/task-trigger"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { and, eq } from "drizzle-orm"
import { Effect, Option, Schema } from "effect"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { outerTaskSourceEventRepairs } from "#outer/database/task-schema"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import { IngressArrivalRepository } from "#outer/ingress/arrival-repository"
import { sourceEventForDelivery } from "#outer/ingress/source-intake"
import {
  journalRefusal,
  JournalRefusal,
  type JournalEntry,
} from "#outer/journal/entry"
import { readJournalContent, resolveJournalEntry } from "#outer/journal/content"
import { decodeStoredRecord } from "#outer/journal/stored-record"
import { outerRecords } from "#outer/lead/records-schema"
import { taskTriggeredKind } from "#outer/task/persistence/task-stream"
import { TaskQueryService } from "#outer/task/queries/service"
import { forwardSourceEvent } from "#outer/task/triggers/source-event-forward"

const decodeTriggered = Schema.decodeUnknownOption(TaskTriggeredSchema)
const decodeEvent = Schema.decodeUnknownOption(TaskTriggerEventSchema)

type SourceRepair = {
  readonly recordId: string
  readonly taskId: string
  readonly spaceId: string
}

type SourceEvent = Extract<TaskTriggerEvent, { readonly kind: "source" }>

const forward = <E = never, R = never>(
  input: SourceRepair,
  original?: (
    arrivalId: string,
  ) => Effect.Effect<SourceEvent | undefined, E, R>,
) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const row = yield* database.db
      .select({
        recordJson: outerRecords.recordJson,
        commandId: outerRecords.commandId,
        authorComputerId: outerRecords.authorComputerId,
        state: outerRecords.state,
        revision: outerRecords.revision,
        reason: outerRecords.setAsideReason,
      })
      .from(outerRecords)
      .where(eq(outerRecords.recordId, input.recordId))
      .get()
    if (row?.state !== "set_aside" || row.reason !== "claim_not_current") return
    // The receiver of the original channel event keeps its payload. Other
    // computers can receive the disposition without the private event bytes.
    const here = (yield* (yield* LocalComputerIdentity).current()).computerId
    if (row.authorComputerId !== here) return
    // The holder may already have taken this exact trigger and arrival. Its
    // journal command key covers the Task, trigger and event key across authors.
    if (row.commandId !== null) {
      const heard = yield* database.db
        .select({ id: outerRecords.recordId })
        .from(outerRecords)
        .where(
          and(
            eq(outerRecords.commandId, row.commandId),
            eq(outerRecords.scopeKind, "space"),
            eq(outerRecords.scopeIdentityId, input.spaceId),
            eq(outerRecords.recordRef, input.taskId),
            eq(outerRecords.state, "confirmed"),
          ),
        )
        .limit(1)
        .get()
      if (heard !== undefined) {
        yield* Effect.logInfo(
          "The Task has already taken this source event under an accepted claim.",
          {
            code: "set_aside_event_already_taken",
            recordId: input.recordId,
            acceptedRecordId: heard.id,
            taskId: input.taskId,
          },
        )
        return
      }
    }
    const entry = yield* decodeStoredRecord(row.recordJson).pipe(
      Effect.flatMap((record) =>
        resolveJournalEntry({ record, revision: row.revision }, database),
      ),
    )
    if (entry.kind !== taskTriggeredKind.kind) return
    const triggered = decodeTriggered(entry.value)
    const digest = entry.content[0]
    if (
      Option.isNone(triggered) ||
      triggered.value.outcome !== "fired" ||
      !triggered.value.eventKey.startsWith("source:")
    )
      return
    const payload =
      digest === undefined
        ? undefined
        : (yield* readJournalContent({ database, digests: [digest] })).get(
            digest,
          )
    const decoded = decodeEvent(payload)
    const event =
      Option.isSome(decoded) && decoded.value.kind === "source"
        ? decoded.value
        : yield* (
            original?.(triggered.value.eventKey.slice("source:".length)) ??
              Effect.succeed(undefined)
          )
    if (event === undefined) {
      yield* journalRefusal(
        "content_missing",
        "The original channel event is needed to hand it to the current Task holder.",
      )
      return
    }
    const task = yield* (yield* TaskQueryService).getTask(input.taskId)
    if (Option.isNone(task)) {
      yield* journalRefusal(
        "awaits_record",
        "The Task receiving this saved channel event has not arrived.",
      )
      return
    }
    yield* forwardSourceEvent({
      personId: task.value.identity.personId,
      spaceId: input.spaceId,
      taskId: input.taskId,
      trigger: triggered.value.trigger,
      event,
    })
    yield* Effect.logInfo(
      "A channel message this computer handed to a Task was set aside with this computer's work, so it goes to the computer holding the Task, which takes it once.",
      {
        code: "set_aside_event_forwarded",
        taskId: input.taskId,
        recordId: input.recordId,
        trigger: triggered.value.trigger,
      },
    )
  })

const queueRepair = (
  database: SqliteGatewayDatabaseService,
  input: SourceRepair,
) =>
  database.db
    .insert(outerTaskSourceEventRepairs)
    .values(input)
    .onConflictDoNothing()
    .run()

// A restored author may receive the signed disposition before it has ever
// seen the provisional record on this disk. The receipt needs no event bytes.
export const recoverNewSourceDisposition = (
  database: SqliteGatewayDatabaseService,
  entry: JournalEntry,
  input: SourceRepair,
) => {
  const value = decodeTriggered(entry.value)
  if (
    entry.valueRef === undefined &&
    !(
      Option.isSome(value) &&
      value.value.outcome === "fired" &&
      value.value.eventKey.startsWith("source:")
    )
  )
    return Effect.void
  return queueRepair(database, input)
}

// Keep the repair alongside the disposition when the original sender cannot
// reopen its event yet. Its deterministic command ID makes retries idempotent.
export const forwardSetAsideSourceEvent = (input: SourceRepair) =>
  forward(input).pipe(
    Effect.catchIf(
      (cause) =>
        cause instanceof JournalRefusal &&
        (cause.code === "content_missing" || cause.code === "awaits_record"),
      () =>
        Effect.gen(function* () {
          const database = yield* SqliteGatewayDatabase
          yield* queueRepair(database, input)
        }),
    ),
  )

export const repairSetAsideSourceEvents = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const rows = yield* database.db
    .select()
    .from(outerTaskSourceEventRepairs)
    .all()
  let left = 0
  for (const row of rows) {
    const reconcile = withSqliteTransaction(
      Effect.gen(function* () {
        yield* forward(row, (arrivalId) =>
          Effect.gen(function* () {
            const arrival = yield* (yield* IngressArrivalRepository).getArrival(
              {
                arrivalId,
              },
            )
            return arrival === null
              ? undefined
              : yield* sourceEventForDelivery(arrival)
          }),
        )
        yield* database.db
          .delete(outerTaskSourceEventRepairs)
          .where(eq(outerTaskSourceEventRepairs.recordId, row.recordId))
          .run()
      }),
      database,
    )
    const result = yield* reconcile.pipe(
      Effect.catchIf(
        (cause) =>
          cause instanceof JournalRefusal && cause.code === "content_missing",
        () =>
          Effect.gen(function* () {
            // The accepted receipt or retained inbox usually proves delivery
            // locally. Only fetch missing evidence after releasing the writer.
            const record = yield* database.db
              .select({ json: outerRecords.recordJson })
              .from(outerRecords)
              .where(eq(outerRecords.recordId, row.recordId))
              .get()
            if (record !== undefined) {
              const signed = yield* decodeStoredRecord(record.json)
              yield* readJournalContent({
                database,
                digests: signed.body.content,
              })
            }
            yield* reconcile
          }),
      ),
      Effect.as(true),
      Effect.catch((cause) =>
        Effect.logWarning(
          "A channel event set aside during a takeover is still waiting for recovery.",
          { recordId: row.recordId, taskId: row.taskId, cause },
        ).pipe(Effect.as(false)),
      ),
    )
    if (!result) left += 1
  }
  return left
})
