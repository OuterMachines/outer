import { ContextIdentityOwnerPrincipalRefSchema } from "@outer/gate/contracts/owner-principal"
import {
  AdmittedInteractionAddressingSchema,
  PersonAddressedInteractionRecordSchema,
} from "@outer/gate/contracts/person-addressed-interaction"
import { RequestTaskResultSchema } from "@outer/gate/contracts/task-external"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, asc, eq } from "drizzle-orm"
import { Data, Effect, Context, Layer, Schema, Stream } from "effect"
import { outerRequestTaskProjection } from "#outer/database/task-schema"
import { openTaskCommitHub } from "#outer/task/persistence/task-commits"
import { tableReadFamily } from "#outer/database/table-read-cache"

export const RuntimeInteractionRecordSchema =
  PersonAddressedInteractionRecordSchema

export type RuntimeInteractionRecord = Schema.Codec.Encoded<
  typeof RuntimeInteractionRecordSchema
>

const Text = Schema.Trim.check(Schema.isMinLength(1))
export const SettleInteractionInputSchema = Schema.Struct({
  replyViewer: Schema.optional(ContextIdentityOwnerPrincipalRefSchema),
  personId: Text,
  spaceId: Text,
  rootId: Text,
  taskId: Text,
  attemptId: Schema.NullOr(Text),
  requestId: Text,
  status: Schema.Literals(["resolved", "expired"]),
  outcome: Schema.optional(RequestTaskResultSchema.fields.outcome),
  response: Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)),
  settledAt: Text,
  relayedFrom: Schema.optional(Text),
})
export type SettleRuntimeInteractionInput = Schema.Schema.Type<
  typeof SettleInteractionInputSchema
>
export type ListPendingInteractionsInput = {
  readonly personId: string
  readonly limit?: number
}

export class RuntimeInteractionContractError extends Data.TaggedError(
  "RuntimeInteractionContractError",
)<{ readonly message: string; readonly cause?: unknown }> {}
export class RuntimeInteractionRequestCollisionError extends Data.TaggedError(
  "RuntimeInteractionRequestCollisionError",
)<{ readonly requestId: string; readonly message: string }> {}
export class RuntimeInteractionOwnershipError extends Data.TaggedError(
  "RuntimeInteractionOwnershipError",
)<{
  readonly requestId: string
  readonly message: string
  readonly cause?: unknown
}> {}
export class RuntimeInteractionNotFoundError extends Data.TaggedError(
  "RuntimeInteractionNotFoundError",
)<{ readonly requestId: string; readonly message: string }> {}
export class RuntimeInteractionTerminalCollisionError extends Data.TaggedError(
  "RuntimeInteractionTerminalCollisionError",
)<{ readonly requestId: string; readonly message: string }> {}
export type RuntimeInteractionRepositoryError =
  | RuntimeInteractionContractError
  | RuntimeInteractionRequestCollisionError
  | RuntimeInteractionOwnershipError
  | RuntimeInteractionNotFoundError
  | RuntimeInteractionTerminalCollisionError
export type RuntimeInteractionRegistration = Omit<
  RuntimeInteractionRecord,
  "addressing"
> & { readonly addressee: unknown }

export type OuterInteractionRepositoryApi = {
  readonly listPendingInteractions: (
    input: ListPendingInteractionsInput,
  ) => Effect.Effect<ReadonlyArray<RuntimeInteractionRecord>>
  readonly getInteraction: (input: {
    readonly personId: string
    readonly requestId: string
  }) => Effect.Effect<RuntimeInteractionRecord | null>
  readonly listInteractionsForAttempt: (input: {
    readonly taskId: string
    readonly attemptId: string
  }) => Effect.Effect<ReadonlyArray<RuntimeInteractionRecord>>
  readonly findInteraction: (
    input: { readonly requestId: string } | { readonly requestTaskId: string },
  ) => Effect.Effect<
    (RuntimeInteractionRecord & { readonly requestTaskId: string }) | null
  >
  readonly committed: Stream.Stream<string>
}

export class OuterInteractionRepository extends Context.Service<
  OuterInteractionRepository,
  OuterInteractionRepositoryApi
>()("@outer/distro/OuterInteractionRepository") {}

const decodeAddressing = Schema.decodeUnknownSync(
  Schema.fromJsonString(AdmittedInteractionAddressingSchema),
)
const decodePayload = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
)
const decodeRecord = Schema.decodeUnknownSync(RuntimeInteractionRecordSchema)

export function toInteractionRecord(
  row: typeof outerRequestTaskProjection.$inferSelect,
): RuntimeInteractionRecord {
  return decodeRecord({
    addressing: decodeAddressing(row.addressingJson),
    personId: row.personId,
    spaceId: row.spaceId,
    id: row.interactionId,
    rootId: row.rootId,
    taskId: row.taskId,
    attemptId: row.attemptId,
    kind: row.kind,
    status: row.status,
    payload: decodePayload(row.payloadJson),
    response:
      row.responseJson === null ? null : decodePayload(row.responseJson),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  })
}

const keptInteractions = tableReadFamily<
  typeof outerRequestTaskProjection.$inferSelect | undefined
>(1024)

export const outerInteractionRepositoryLayer = Layer.effect(
  OuterInteractionRepository,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const db = database.db
    const commits = yield* openTaskCommitHub(database)
    const ordered = () =>
      db
        .select()
        .from(outerRequestTaskProjection)
        .orderBy(
          asc(outerRequestTaskProjection.createdAt),
          asc(outerRequestTaskProjection.interactionId),
        )
    return OuterInteractionRepository.of({
      committed: Stream.fromPubSub(commits),
      listPendingInteractions: (input) =>
        Effect.gen(function* () {
          const query = ordered().where(
            and(
              eq(outerRequestTaskProjection.personId, input.personId),
              eq(outerRequestTaskProjection.status, "pending"),
            ),
          )
          const visible = (yield* query.all()).map(toInteractionRecord)
          return input.limit === undefined
            ? visible
            : visible.slice(0, input.limit)
        }).pipe(Effect.orDie),
      getInteraction: (input) =>
        Effect.gen(function* () {
          const row = yield* db
            .select()
            .from(outerRequestTaskProjection)
            .where(
              and(
                eq(outerRequestTaskProjection.personId, input.personId),
                eq(outerRequestTaskProjection.interactionId, input.requestId),
              ),
            )
            .get()
          return row === undefined ? null : toInteractionRecord(row)
        }).pipe(Effect.orDie),
      findInteraction: (input) =>
        Effect.gen(function* () {
          const row = yield* keptInteractions(database).read(
            "requestId" in input
              ? `request:${input.requestId}`
              : `task:${input.requestTaskId}`,
            "",
            db
              .select()
              .from(outerRequestTaskProjection)
              .where(
                "requestId" in input
                  ? eq(
                      outerRequestTaskProjection.interactionId,
                      input.requestId,
                    )
                  : eq(
                      outerRequestTaskProjection.requestTaskId,
                      input.requestTaskId,
                    ),
              )
              .get(),
          )
          return row === undefined
            ? null
            : { ...toInteractionRecord(row), requestTaskId: row.requestTaskId }
        }).pipe(Effect.orDie),
      listInteractionsForAttempt: (input) =>
        ordered()
          .where(
            and(
              eq(outerRequestTaskProjection.taskId, input.taskId),
              eq(outerRequestTaskProjection.attemptId, input.attemptId),
            ),
          )
          .all()
          .pipe(
            Effect.map((rows) => rows.map(toInteractionRecord)),
            Effect.orDie,
          ),
    })
  }),
)
