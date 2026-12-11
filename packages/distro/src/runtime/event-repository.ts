import {
  type RuntimeEventEnvelope,
  RuntimeEventEnvelopeSchema,
} from "@outer/gate"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, asc, count, eq, inArray, max } from "drizzle-orm"
import {
  Effect,
  Context as EffectContext,
  Exit,
  Layer,
  Option,
  Schema,
} from "effect"
import {
  outerRuntimeEventReceipts,
  outerRuntimeEvents,
} from "#outer/database/runtime-event-schema"
import {
  afterSqliteTransactionRollback,
  withSqliteTransaction,
} from "#outer/database/sqlite-transaction"

type RuntimeEventAppendResult = {
  readonly event: RuntimeEventEnvelope
  readonly inserted: boolean
}

type OuterRuntimeEventRepositoryApi = {
  readonly appendRuntimeEvent: (input: {
    readonly event: RuntimeEventEnvelope
    readonly maxReplayEvents: number
  }) => Effect.Effect<RuntimeEventAppendResult>
  readonly getRuntimeEventById: (
    eventId: string,
  ) => Effect.Effect<Option.Option<RuntimeEventEnvelope>>
  readonly replayRuntimeEvents: (input: {
    readonly personId: string
    readonly topic?: string
  }) => Effect.Effect<ReadonlyArray<RuntimeEventEnvelope>>
}

export class OuterRuntimeEventRepository extends EffectContext.Service<
  OuterRuntimeEventRepository,
  OuterRuntimeEventRepositoryApi
>()("@outer/distro/OuterRuntimeEventRepository") {}

const decodeRuntimeEvent = Schema.decodeUnknownSync(RuntimeEventEnvelopeSchema)
const decodeRuntimeEventPropertiesJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
)
const decodeRuntimeEventJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(RuntimeEventEnvelopeSchema),
)

type RuntimeEventOptionalFields = {
  runId?: string
  spaceId?: string
  threadId?: string
  chatJid?: string
  connectionId?: string
}

function toRuntimeEvent(
  row: typeof outerRuntimeEvents.$inferSelect,
): RuntimeEventEnvelope {
  const optional: RuntimeEventOptionalFields = {}
  if (row.runId) optional.runId = row.runId
  if (row.spaceId) optional.spaceId = row.spaceId
  if (row.threadId) optional.threadId = row.threadId
  if (row.chatJid) optional.chatJid = row.chatJid
  if (row.connectionId) optional.connectionId = row.connectionId
  return decodeRuntimeEvent({
    eventId: row.eventId,
    occurredAt: row.occurredAt,
    type: row.type,
    personId: row.personId,
    tenantId: row.tenantId,
    source: row.source,
    requestId: row.requestId,
    ...optional,
    properties: decodeRuntimeEventPropertiesJson(row.propertiesJson),
  })
}

const RECEIPT_PRUNE_BATCH_SLACK = 256

type PersonEventCounters = {
  nextSequence: number
  replayCount: number
  receiptCount: number
}

export const outerRuntimeEventRepositoryLayer = Layer.effect(
  OuterRuntimeEventRepository,
  Effect.gen(function* () {
    const sqlite = yield* SqliteGatewayDatabase
    const db = sqlite.db
    const countersByPerson = new Map<string, PersonEventCounters>()

    return OuterRuntimeEventRepository.of({
      appendRuntimeEvent: (input) =>
        Effect.gen(function* () {
          const event = decodeRuntimeEvent({
            ...input.event,
            personId: input.event.personId,
          })
          return yield* withSqliteTransaction(
            Effect.gen(function* () {
              const tx = db
              const receipt = yield* tx
                .select()
                .from(outerRuntimeEventReceipts)
                .where(eq(outerRuntimeEventReceipts.eventId, event.eventId))
                .get()
              if (receipt) {
                return {
                  event: decodeRuntimeEventJson(receipt.eventJson),
                  inserted: false,
                }
              }

              yield* afterSqliteTransactionRollback(
                Effect.sync(() => {
                  countersByPerson.delete(event.personId)
                }),
                sqlite,
                `runtime-event-counters:${event.personId}`,
              )

              let counters = countersByPerson.get(event.personId)
              if (counters === undefined) {
                const recorded = yield* tx
                  .select({
                    maxSeq: max(outerRuntimeEvents.sequence),
                    total: count(),
                  })
                  .from(outerRuntimeEvents)
                  .where(eq(outerRuntimeEvents.personId, event.personId))
                  .get()
                const receiptRow = yield* tx
                  .select({ value: count() })
                  .from(outerRuntimeEventReceipts)
                  .where(eq(outerRuntimeEventReceipts.personId, event.personId))
                  .get()
                counters = {
                  nextSequence: (recorded?.maxSeq ?? 0) + 1,
                  replayCount: recorded?.total ?? 0,
                  receiptCount: receiptRow?.value ?? 0,
                }
                countersByPerson.set(event.personId, counters)
              }

              const sequence = counters.nextSequence
              const eventJson = JSON.stringify(event)
              const propertiesJson = JSON.stringify(event.properties)
              yield* tx.insert(outerRuntimeEventReceipts).values({
                eventId: event.eventId,
                personId: event.personId,
                eventJson,
                recordedAt: event.occurredAt,
              })
              yield* tx
                .insert(outerRuntimeEvents)
                .values({
                  eventId: event.eventId,
                  occurredAt: event.occurredAt,
                  sequence,
                  type: event.type,
                  personId: event.personId,
                  tenantId: event.tenantId ?? null,
                  source: event.source,
                  requestId: event.requestId,
                  runId: event.runId ?? null,
                  spaceId: event.spaceId ?? null,
                  threadId: event.threadId ?? null,
                  chatJid: event.chatJid ?? null,
                  connectionId: event.connectionId ?? null,
                  propertiesJson,
                })
                .onConflictDoUpdate({
                  target: outerRuntimeEvents.eventId,
                  set: {
                    occurredAt: event.occurredAt,
                    type: event.type,
                    personId: event.personId,
                    tenantId: event.tenantId ?? null,
                    source: event.source,
                    requestId: event.requestId,
                    runId: event.runId ?? null,
                    spaceId: event.spaceId ?? null,
                    threadId: event.threadId ?? null,
                    chatJid: event.chatJid ?? null,
                    connectionId: event.connectionId ?? null,
                    propertiesJson,
                  },
                })
              counters.nextSequence = sequence + 1
              counters.replayCount += 1
              counters.receiptCount += 1

              const overflowCount = Math.max(
                0,
                counters.replayCount - input.maxReplayEvents,
              )
              if (overflowCount > 0) {
                const overflow = yield* tx
                  .select({ eventId: outerRuntimeEvents.eventId })
                  .from(outerRuntimeEvents)
                  .where(eq(outerRuntimeEvents.personId, event.personId))
                  .orderBy(
                    asc(outerRuntimeEvents.occurredAt),
                    asc(outerRuntimeEvents.sequence),
                  )
                  .limit(overflowCount)
                  .all()
                if (overflow.length > 0) {
                  yield* tx.delete(outerRuntimeEvents).where(
                    inArray(
                      outerRuntimeEvents.eventId,
                      overflow.map((eventRow) => eventRow.eventId),
                    ),
                  )
                  counters.replayCount = Math.max(
                    0,
                    counters.replayCount - overflow.length,
                  )
                }
              }
              const maxReceipts = Math.max(input.maxReplayEvents * 4, 10_000)
              if (
                counters.receiptCount >=
                maxReceipts + RECEIPT_PRUNE_BATCH_SLACK
              ) {
                const receiptOverflow = counters.receiptCount - maxReceipts
                const staleReceipts = yield* tx
                  .select({ eventId: outerRuntimeEventReceipts.eventId })
                  .from(outerRuntimeEventReceipts)
                  .where(eq(outerRuntimeEventReceipts.personId, event.personId))
                  .orderBy(asc(outerRuntimeEventReceipts.recordedAt))
                  .limit(receiptOverflow)
                  .all()
                if (staleReceipts.length > 0) {
                  yield* tx.delete(outerRuntimeEventReceipts).where(
                    inArray(
                      outerRuntimeEventReceipts.eventId,
                      staleReceipts.map((row) => row.eventId),
                    ),
                  )
                  counters.receiptCount = Math.max(
                    0,
                    counters.receiptCount - staleReceipts.length,
                  )
                }
              }
              return { event, inserted: true }
            }),
            sqlite,
          ).pipe(
            Effect.onExit((exit) =>
              Exit.isFailure(exit)
                ? Effect.sync(() => {
                    countersByPerson.delete(event.personId)
                  })
                : Effect.void,
            ),
          )
        }).pipe(Effect.orDie),
      getRuntimeEventById: (eventId) =>
        Effect.gen(function* () {
          const receipt = yield* db
            .select()
            .from(outerRuntimeEventReceipts)
            .where(eq(outerRuntimeEventReceipts.eventId, eventId))
            .get()
          return receipt
            ? Option.some(decodeRuntimeEventJson(receipt.eventJson))
            : Option.none()
        }).pipe(Effect.orDie),
      replayRuntimeEvents: (input) =>
        Effect.gen(function* () {
          const personId = input.personId
          const where = input.topic
            ? and(
                eq(outerRuntimeEvents.personId, personId),
                eq(outerRuntimeEvents.type, input.topic),
              )
            : eq(outerRuntimeEvents.personId, personId)
          const rows = yield* db
            .select()
            .from(outerRuntimeEvents)
            .where(where)
            .orderBy(
              asc(outerRuntimeEvents.occurredAt),
              asc(outerRuntimeEvents.sequence),
            )
            .all()
          return rows.map(toRuntimeEvent)
        }).pipe(Effect.orDie),
    })
  }),
)
