import { PlacePreparationInputSchema } from "@outer/services/place"
import { canonicalJson as sharedCanonicalJson } from "@outer/utils/canonical-json"
import { requireFactStorageClass } from "@outer/fleet-virtual-endpoint/fact-contract"
import { createHash } from "node:crypto"
import { GatewayJsonValueSchema } from "@outer/gate/contracts/common"
import {
  type TaskPlaceBinding,
  TaskPlaceBindingSchema,
  TaskPlaceStateSchema,
  type WorkspaceIsolationOwner,
  WorkspaceIsolationOwnerSchema,
  TASK_PLACE_SCHEMA_VERSION,
} from "@outer/gate/contracts/place"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { and, desc, eq, inArray, type SQL } from "drizzle-orm"
import { Context, Data, Effect, Layer, Option, PubSub, Schema } from "effect"
import { outerTaskPlaces } from "#outer/database/execution-host-schema"
import {
  afterSqliteTransactionCommit,
  withSqliteTransaction,
} from "#outer/database/sqlite-transaction"
import { tableReadFamily } from "#outer/database/table-read-cache"

const TASK_PLACE_RECORD_SCHEMA_VERSION = "task-place-record.v1" as const

const releasedHubs = new WeakMap<object, PubSub.PubSub<string>>()

export function openPlaceReleasedHub(database: SqliteGatewayDatabaseService) {
  return Effect.gen(function* () {
    const existing = releasedHubs.get(database.db)
    if (existing !== undefined) return existing
    const hub = yield* PubSub.unbounded<string>()
    const raced = releasedHubs.get(database.db)
    if (raced !== undefined) return raced
    releasedHubs.set(database.db, hub)
    return hub
  })
}

function announcePlaceReleased(
  database: SqliteGatewayDatabaseService,
  taskId: string,
) {
  const hub = releasedHubs.get(database.db)
  return hub === undefined
    ? Effect.void
    : afterSqliteTransactionCommit(
        PubSub.publish(hub, taskId).pipe(Effect.asVoid),
        database,
        `place-released:${taskId}`,
      )
}

const Sha256 = Schema.TemplateLiteral(["sha256:", Schema.String]).check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
)

type GatewayJsonValue = Schema.Schema.Type<typeof GatewayJsonValueSchema>

const RECOVERABLE_STATES = [
  "allocating",
  "ready",
  "active",
  "recovery_pending",
  "releasing",
] as const

export const TaskPlaceRecordSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_PLACE_RECORD_SCHEMA_VERSION),
  binding: TaskPlaceBindingSchema,
  state: TaskPlaceStateSchema,
  activeAttemptId: Schema.NullOr(Schema.NonEmptyString),
  admittedAttemptIds: Schema.optional(Schema.Array(Schema.NonEmptyString)),
  preparation: Schema.optional(PlacePreparationInputSchema),
  releasedAt: Schema.optional(Schema.NonEmptyString),
  recoveryHandle: Schema.NullOr(GatewayJsonValueSchema),
  resultFingerprint: Schema.NullOr(Sha256),
  processorHarnessSessions: Schema.optional(Schema.Unknown),
  createdAt: Schema.NonEmptyString,
  updatedAt: Schema.NonEmptyString,
})
export type TaskPlaceRecord = Schema.Schema.Type<typeof TaskPlaceRecordSchema>

const decodeTaskPlaceRecordJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(TaskPlaceRecordSchema),
)

export function latestTaskPlaceBinding(taskId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const held = yield* database.db
      .select({ recordJson: outerTaskPlaces.recordJson })
      .from(outerTaskPlaces)
      .where(eq(outerTaskPlaces.taskId, taskId))
      .orderBy(desc(outerTaskPlaces.generation))
      .limit(1)
      .pipe(Effect.orElseSucceed(() => []))
    return Option.map(
      Option.flatMap(Option.fromNullishOr(held[0]?.recordJson), (json) =>
        decodeTaskPlaceRecordJson(json),
      ),
      (record) => record.binding,
    )
  })
}

export class TaskPlaceRepositoryError extends Data.TaggedError(
  "TaskPlaceRepositoryError",
)<{
  readonly code: "invalid" | "conflict" | "missing" | "io"
  readonly message: string
  readonly cause?: unknown
}> {}

export type TaskPlacePreparationRecord = {
  readonly taskId: string
  readonly providerId: string
  readonly profileId: string
  readonly workspaceIsolationOwner: WorkspaceIsolationOwner
  readonly bindingFingerprint: `sha256:${string}`
  readonly keeps?: string | null
  readonly now?: string
}

export type TaskPlaceRepositoryApi = {
  readonly prepare: (
    input: TaskPlacePreparationRecord,
  ) => Effect.Effect<TaskPlaceRecord, TaskPlaceRepositoryError>
  readonly bindPreparation: (input: {
    readonly binding: TaskPlaceBinding
    readonly preparation: Schema.Schema.Type<typeof PlacePreparationInputSchema>
    readonly recoveryHandle: TaskPlaceRecord["recoveryHandle"]
    readonly ready: boolean
  }) => Effect.Effect<TaskPlaceRecord, TaskPlaceRepositoryError>
  readonly attach: (
    input: TaskPlacePreparationRecord & {
      readonly attemptId: string
    },
  ) => Effect.Effect<TaskPlaceRecord, TaskPlaceRepositoryError>
  readonly detach: (input: {
    readonly binding: TaskPlaceBinding
    readonly attemptId: string
    readonly now?: string
  }) => Effect.Effect<TaskPlaceRecord, TaskPlaceRepositoryError>
  readonly beginRelease: (input: {
    readonly binding: TaskPlaceBinding
    readonly now?: string
  }) => Effect.Effect<TaskPlaceRecord, TaskPlaceRepositoryError>
  readonly completeRelease: (input: {
    readonly binding: TaskPlaceBinding
    readonly now?: string
  }) => Effect.Effect<TaskPlaceRecord, TaskPlaceRepositoryError>
  readonly get: (
    placeId: string,
  ) => Effect.Effect<TaskPlaceRecord | null, TaskPlaceRepositoryError>
  readonly getForAttempt: (input: {
    readonly taskId: string
    readonly attemptId: string
  }) => Effect.Effect<TaskPlaceRecord | null, TaskPlaceRepositoryError>
  readonly listRecoverable: (
    taskId?: string,
  ) => Effect.Effect<ReadonlyArray<TaskPlaceRecord>, TaskPlaceRepositoryError>
}

export class TaskPlaceRepository extends Context.Service<
  TaskPlaceRepository,
  TaskPlaceRepositoryApi
>()("@outer/distro/TaskPlaceRepository") {}

function repositoryError(
  code: TaskPlaceRepositoryError["code"],
  message: string,
  cause?: unknown,
) {
  return new TaskPlaceRepositoryError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

function digest(value: GatewayJsonValue): `sha256:${string}` {
  return `sha256:${createHash("sha256")
    .update(sharedCanonicalJson(value))
    .digest("hex")}`
}

function placeId(taskId: string, generation: number) {
  return `place:${digest({ taskId, generation }).slice(7)}`
}

const decodeRecord = Schema.decodeUnknownSync(TaskPlaceRecordSchema, {
  onExcessProperty: "error",
})

function exactBinding(left: TaskPlaceBinding, right: TaskPlaceBinding) {
  return sharedCanonicalJson(left) === sharedCanonicalJson(right)
}

function admittedAttemptIds(record: TaskPlaceRecord) {
  return [
    ...new Set([
      ...(record.admittedAttemptIds ?? []),
      ...(record.activeAttemptId === null ? [] : [record.activeAttemptId]),
    ]),
  ]
}

const keptPlaceRows = tableReadFamily<
  { readonly recordJson: string } | undefined
>()

export const taskPlaceRepositoryLayer = Layer.effect(
  TaskPlaceRepository,
  Effect.gen(function* () {
    yield* requireFactStorageClass({
      recordKind: "task_place",
      storageClass: { kind: "computer_local_operational_authority" },
    }).pipe(
      Effect.mapError((cause) =>
        repositoryError(
          "invalid",
          "Task places and their optional Processor cache must remain computer-local operational authority.",
          cause,
        ),
      ),
    )
    const database = yield* SqliteGatewayDatabase
    const storedJsonByRecord = new WeakMap<object, string>()
    const decodeStored = (recordJson: string) =>
      Effect.try({
        try: () => {
          const record = decodeRecord(JSON.parse(recordJson))
          storedJsonByRecord.set(record, recordJson)
          return record
        },
        catch: (cause) =>
          repositoryError("invalid", "Stored Task place is malformed.", cause),
      })

    const get = (id: string) =>
      keptPlaceRows(database)
        .read(
          id,
          "",
          database.db
            .select({ recordJson: outerTaskPlaces.recordJson })
            .from(outerTaskPlaces)
            .where(eq(outerTaskPlaces.placeId, id))
            .get(),
        )
        .pipe(
          Effect.mapError((cause) =>
            repositoryError("io", "Task place lookup failed.", cause),
          ),
          Effect.flatMap((row) =>
            row ? decodeStored(row.recordJson) : Effect.succeed(null),
          ),
        )

    const listWhere = (where: SQL | undefined) =>
      database.db
        .select({ recordJson: outerTaskPlaces.recordJson })
        .from(outerTaskPlaces)
        .where(where)
        .all()
        .pipe(
          Effect.mapError((cause) =>
            repositoryError("io", "Task places could not be listed.", cause),
          ),
          Effect.flatMap((values) =>
            Effect.forEach(values, (value) => decodeStored(value.recordJson)),
          ),
          Effect.map((values) =>
            values.sort((left, right) =>
              left.binding.generation === right.binding.generation
                ? left.binding.placeId < right.binding.placeId
                  ? -1
                  : 1
                : left.binding.generation - right.binding.generation,
            ),
          ),
        )

    const listForTask = (taskId: string) =>
      listWhere(eq(outerTaskPlaces.taskId, taskId))

    const updateExact = (input: {
      readonly current: TaskPlaceRecord
      readonly next: TaskPlaceRecord
    }) =>
      withSqliteTransaction(
        Effect.gen(function* () {
          return yield* database.db
            .update(outerTaskPlaces)
            .set({
              fence: input.next.binding.fence,
              state: input.next.state,
              activeAttemptId: input.next.activeAttemptId,
              recoveryHandleJson:
                input.next.recoveryHandle === null
                  ? null
                  : sharedCanonicalJson(input.next.recoveryHandle),
              recordJson: sharedCanonicalJson(input.next),
              updatedAt: input.next.updatedAt,
            })
            .where(
              and(
                eq(outerTaskPlaces.placeId, input.current.binding.placeId),
                eq(outerTaskPlaces.fence, input.current.binding.fence),
                eq(outerTaskPlaces.state, input.current.state),
                eq(
                  outerTaskPlaces.recordJson,
                  storedJsonByRecord.get(input.current) ??
                    sharedCanonicalJson(input.current),
                ),
              ),
            )
            .returning({
              placeId: outerTaskPlaces.placeId,
            })
            .get()
            .pipe(
              Effect.mapError((cause) =>
                repositoryError("io", "Task place CAS failed.", cause),
              ),
              Effect.flatMap((updated) =>
                updated
                  ? Effect.succeed(input.next)
                  : Effect.fail(
                      repositoryError(
                        "conflict",
                        `Task place ${input.current.binding.placeId} changed concurrently.`,
                      ),
                    ),
              ),
            )
        }),
        database,
      )

    const prepare: TaskPlaceRepositoryApi["prepare"] = (input) =>
      withSqliteTransaction(
        Effect.gen(function* () {
          const records = yield* listForTask(input.taskId)
          const latest = records.at(-1)
          if (
            records.some(
              (record) =>
                record.state === "recovery_pending" ||
                record.state === "releasing",
            )
          )
            return yield* repositoryError(
              "conflict",
              "A Task place with unresolved recovery cannot prepare another place.",
            )
          const current = records.findLast(
            (record) =>
              (record.state === "allocating" || record.state === "ready") &&
              record.activeAttemptId === null &&
              record.binding.providerId === input.providerId &&
              record.binding.profileId === input.profileId &&
              record.binding.workspaceIsolationOwner ===
                input.workspaceIsolationOwner &&
              record.binding.bindingFingerprint === input.bindingFingerprint,
          )
          if (current !== undefined) return current
          if (
            records.some(
              (record) =>
                record.state === "allocating" ||
                record.state === "ready" ||
                record.state === "active",
            )
          )
            return yield* repositoryError(
              "conflict",
              "The previous Task place must close before preparing a different selection.",
            )
          const now = input.now ?? new Date().toISOString()
          const generation = (latest?.binding.generation ?? 0) + 1
          const binding: TaskPlaceBinding = {
            schemaVersion: TASK_PLACE_SCHEMA_VERSION,
            placeId: placeId(input.taskId, generation),
            taskId: input.taskId,
            generation,
            fence: 1,
            workspaceIsolationOwner: input.workspaceIsolationOwner,
            providerId: input.providerId,
            profileId: input.profileId,
            bindingFingerprint: input.bindingFingerprint,
          }
          const record: TaskPlaceRecord = {
            schemaVersion: TASK_PLACE_RECORD_SCHEMA_VERSION,
            binding,
            state: "allocating",
            activeAttemptId: null,
            admittedAttemptIds: [],
            recoveryHandle: null,
            resultFingerprint: null,
            createdAt: now,
            updatedAt: now,
          }
          yield* database.db
            .insert(outerTaskPlaces)
            .values({
              placeId: binding.placeId,
              taskId: binding.taskId,
              generation: binding.generation,
              fence: binding.fence,
              workspaceIsolationOwner: binding.workspaceIsolationOwner,
              providerId: binding.providerId,
              profileId: binding.profileId,
              state: record.state,
              bindingFingerprint: binding.bindingFingerprint,
              activeAttemptId: record.activeAttemptId,
              recoveryHandleJson: null,
              recordJson: sharedCanonicalJson(record),
              updatedAt: now,
            })
            .run()
            .pipe(
              Effect.mapError((cause) =>
                repositoryError(
                  "conflict",
                  `Task place generation ${generation} could not be acquired.`,
                  cause,
                ),
              ),
            )
          return record
        }),
        database,
      )

    return TaskPlaceRepository.of({
      prepare,
      bindPreparation: (input) =>
        Effect.gen(function* () {
          const current = yield* get(input.binding.placeId)
          if (
            !current ||
            !exactBinding(current.binding, input.binding) ||
            (current.state !== "allocating" && current.state !== "ready") ||
            current.activeAttemptId !== null ||
            input.preparation.taskId !== input.binding.taskId ||
            input.preparation.provider.providerId !==
              input.binding.providerId ||
            input.preparation.profileId !== input.binding.profileId ||
            (current.preparation !== undefined &&
              sharedCanonicalJson(current.preparation) !==
                sharedCanonicalJson(input.preparation)) ||
            (current.recoveryHandle !== null &&
              sharedCanonicalJson(current.recoveryHandle) !==
                sharedCanonicalJson(input.recoveryHandle))
          )
            return yield* repositoryError(
              "conflict",
              `Task preparation must preserve its exact place and physical recovery identity (state=${current?.state ?? "missing"}, attached=${current?.activeAttemptId ?? "none"}, preparation=${current?.preparation === undefined ? "none" : sharedCanonicalJson(current.preparation) === sharedCanonicalJson(input.preparation) ? "same" : "changed"}, physical=${current?.recoveryHandle === null ? "none" : sharedCanonicalJson(current?.recoveryHandle) === sharedCanonicalJson(input.recoveryHandle) ? "same" : "changed"}).`,
            )
          return yield* updateExact({
            current,
            next: {
              ...current,
              preparation: input.preparation,
              recoveryHandle: input.recoveryHandle,
              state: input.ready ? "ready" : "allocating",
              updatedAt: new Date().toISOString(),
            },
          })
        }),
      detach: (input) =>
        Effect.gen(function* () {
          const current = yield* get(input.binding.placeId)
          if (!current || !exactBinding(current.binding, input.binding))
            return yield* repositoryError(
              "conflict",
              "Detachment must name the exact Task place generation and fence.",
            )
          if (
            current.activeAttemptId === null &&
            current.state === "ready" &&
            admittedAttemptIds(current).includes(input.attemptId)
          )
            return current
          if (
            current.state !== "active" ||
            current.activeAttemptId !== input.attemptId
          )
            return yield* repositoryError(
              "conflict",
              "Only the attached Attempt may detach its place authority.",
            )
          return yield* updateExact({
            current,
            next: {
              ...current,
              state: "ready",
              activeAttemptId: null,
              admittedAttemptIds: admittedAttemptIds(current),
              updatedAt: input.now ?? new Date().toISOString(),
            },
          })
        }),
      attach: (input) =>
        withSqliteTransaction(
          Effect.gen(function* () {
            Schema.decodeUnknownSync(WorkspaceIsolationOwnerSchema)(
              input.workspaceIsolationOwner,
            )
            const records = yield* listForTask(input.taskId)
            const exactActivePlace = (attemptId: string) => {
              const matches = records.filter(
                (record) =>
                  record.state === "active" &&
                  record.activeAttemptId === attemptId,
              )
              return matches.length === 1 ? (matches[0] ?? null) : null
            }
            const exactReplay = exactActivePlace(input.attemptId)
            if (exactReplay !== null) {
              if (
                exactReplay.binding.providerId !== input.providerId ||
                exactReplay.binding.profileId !== input.profileId ||
                exactReplay.binding.workspaceIsolationOwner !==
                  input.workspaceIsolationOwner ||
                exactReplay.binding.bindingFingerprint !==
                  input.bindingFingerprint
              ) {
                return yield* Effect.fail(
                  repositoryError(
                    "conflict",
                    "An exact Attempt replay changed its place binding.",
                  ),
                )
              }
              return exactReplay
            }

            if (
              records.some(
                (record) =>
                  record.state !== "released" &&
                  admittedAttemptIds(record).includes(input.attemptId),
              )
            ) {
              return yield* Effect.fail(
                repositoryError(
                  "conflict",
                  "An admitted Attempt cannot acquire a second place frontier.",
                ),
              )
            }

            if (
              records.some(
                (record) =>
                  record.state === "recovery_pending" ||
                  record.state === "releasing",
              )
            ) {
              return yield* Effect.fail(
                repositoryError(
                  "conflict",
                  "A Task place with unresolved recovery cannot authorize another Attempt.",
                ),
              )
            }

            const now = input.now ?? new Date().toISOString()
            const kept =
              input.keeps == null
                ? undefined
                : records.find(
                    (record) =>
                      record.binding.placeId === input.keeps &&
                      record.state === "active",
                  )
            if (kept !== undefined) {
              if (
                kept.binding.providerId !== input.providerId ||
                kept.binding.profileId !== input.profileId ||
                kept.binding.workspaceIsolationOwner !==
                  input.workspaceIsolationOwner ||
                kept.binding.bindingFingerprint !== input.bindingFingerprint
              )
                return yield* Effect.fail(
                  repositoryError(
                    "conflict",
                    `Task ${input.taskId} keeps its place while a child runs in its workspace, and this Attempt would run in a different one; it starts after that child settles or is canceled.`,
                  ),
                )
              return yield* updateExact({
                current: kept,
                next: {
                  ...kept,
                  activeAttemptId: input.attemptId,
                  admittedAttemptIds: [
                    ...admittedAttemptIds(kept),
                    input.attemptId,
                  ],
                  updatedAt: now,
                },
              })
            }
            const prepared = yield* prepare(input)
            return yield* updateExact({
              current: prepared,
              next: {
                ...prepared,
                state: "active",
                activeAttemptId: input.attemptId,
                admittedAttemptIds: [
                  ...admittedAttemptIds(prepared),
                  input.attemptId,
                ],
                updatedAt: now,
              },
            })
          }),
          database,
        ),
      beginRelease: (input) =>
        Effect.gen(function* () {
          const current = yield* get(input.binding.placeId)
          if (!current || !exactBinding(current.binding, input.binding)) {
            return yield* Effect.fail(
              repositoryError(
                "conflict",
                "Release must bind the exact place generation and fence.",
              ),
            )
          }
          if (current.state === "releasing" || current.state === "released")
            return current
          if (
            current.state !== "active" &&
            current.state !== "ready" &&
            current.state !== "allocating" &&
            current.state !== "recovery_pending"
          ) {
            return yield* Effect.fail(
              repositoryError(
                "conflict",
                "Only an allocated place can begin release.",
              ),
            )
          }
          return yield* updateExact({
            current,
            next: {
              ...current,
              state: "releasing",
              updatedAt: input.now ?? new Date().toISOString(),
            },
          })
        }),
      completeRelease: (input) =>
        Effect.gen(function* () {
          const current = yield* get(input.binding.placeId)
          if (!current || !exactBinding(current.binding, input.binding)) {
            return yield* Effect.fail(
              repositoryError(
                "conflict",
                "Release completion must bind the exact place generation and fence.",
              ),
            )
          }
          if (current.state === "released") return current
          if (current.state !== "releasing") {
            return yield* Effect.fail(
              repositoryError(
                "conflict",
                "Release completion requires a durable releasing frontier.",
              ),
            )
          }
          const releasedAt = input.now ?? new Date().toISOString()
          const released = yield* updateExact({
            current,
            next: {
              ...current,
              admittedAttemptIds: admittedAttemptIds(current),
              state: "released",
              activeAttemptId: null,
              recoveryHandle: null,
              releasedAt,
              updatedAt: releasedAt,
            },
          })
          yield* announcePlaceReleased(database, current.binding.taskId)
          return released
        }),
      get,
      getForAttempt: (input) =>
        listForTask(input.taskId).pipe(
          Effect.map(
            (records) =>
              records.findLast((record) =>
                admittedAttemptIds(record).includes(input.attemptId),
              ) ?? null,
          ),
        ),
      listRecoverable: (taskId) =>
        listWhere(
          and(
            taskId === undefined
              ? undefined
              : eq(outerTaskPlaces.taskId, taskId),
            inArray(outerTaskPlaces.state, RECOVERABLE_STATES),
          ),
        ).pipe(
          Effect.map((records) =>
            records.filter((record) =>
              RECOVERABLE_STATES.some((state) => state === record.state),
            ),
          ),
        ),
    })
  }),
)
