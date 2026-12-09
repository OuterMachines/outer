import {
  ContentObjects,
  contentObjectKey,
} from "#outer/content-objects/content-objects"
import { RetentionJobPlanSchema } from "#outer/retention/repository"
import {
  eraseSpaceHistoryForRetention,
  listTaskAdmissionRecordsRetainedBeyondErasure,
} from "#outer/spaces/space-retention"
import { type EvidenceObjectRef } from "@outer/gate/contracts/evidence"
import {
  RetentionInventoryCountsSchema,
  RetentionParticipantEraseRequestSchema,
  RetentionParticipantInventoryRequestSchema,
  RetentionParticipantInventorySchema,
  type RetentionParticipantReceipt,
  RetentionParticipantReceiptSchema,
  type RetentionScope,
  RetentionStorageEstimateSchema,
} from "@outer/gate/contracts/retention"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import {
  makeRetentionParticipantRegistryLayer,
  type RetentionParticipant,
  RetentionParticipantError,
} from "@outer/services/retention"
import { and, eq, inArray } from "drizzle-orm"
import { Clock, Effect, Layer, Option, Schema } from "effect"
import {
  outerRetentionJobs,
  outerRootRetentionErasureAdmissions,
  outerRetentionManagedObjectDeletions,
  outerRetentionParticipantOperations,
} from "#outer/database/retention-schema"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import {
  asReadOnlySqliteWork,
  withSqliteTransaction,
} from "#outer/database/sqlite-transaction"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { isRootRow, rootRowWhere, subtreeOf } from "#outer/roots/root-space"
import { readTaskArtifactListings } from "#outer/task/artifacts/task-artifacts"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { recordSpaceDeleted } from "#outer/spaces/space-deleted"
import { contentAddressesStillNamed } from "#outer/retention/named-content"
import { Journal } from "#outer/journal/journal"
import { SpaceRepository } from "#outer/spaces/space-repository"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { commitTaskPurge } from "#outer/roots/task-purge"
import { eraseTaskGraph } from "#outer/roots/task-graph-erase"
import { journalSpaceScope } from "#outer/journal/entry"
import { outerLocalAuthContextBindings } from "#outer/database/context-identity-schema"
import { outerRequestTaskProjection } from "#outer/database/task-schema"
import { commitTaskSubtreePurge } from "#outer/roots/task-subtree-purge"
import { joinedPlacesRetentionParticipant } from "#outer/joined-places/retention"

const CORE_RETENTION_PARTICIPANT_OPERATION_SCHEMA_VERSION =
  "core-retention-participant-operation.v1" as const

const CORE_EVIDENCE_PARTICIPANT_ID = "core.evidence-and-projections"
const CORE_AUTHORITY_PARTICIPANT_ID = "core.execution-authority"

const decodeInventoryRequest = Schema.decodeUnknownSync(
  RetentionParticipantInventoryRequestSchema,
)
const decodeEraseRequest = Schema.decodeUnknownSync(
  RetentionParticipantEraseRequestSchema,
)
const decodeCounts = Schema.decodeUnknownSync(RetentionInventoryCountsSchema)
const decodeInventory = Schema.decodeUnknownSync(
  RetentionParticipantInventorySchema,
)
const decodeReceipt = Schema.decodeUnknownSync(
  RetentionParticipantReceiptSchema,
)

const CoreParticipantOperationStateSchema = Schema.Struct({
  schemaVersion: Schema.Literal(
    CORE_RETENTION_PARTICIPANT_OPERATION_SCHEMA_VERSION,
  ),
  status: Schema.Literals(["prepared", "completed"]),
  idempotencyKey: Schema.Trim.check(Schema.isMinLength(1)),
  deletedCounts: RetentionInventoryCountsSchema,
  deletedStorage: RetentionStorageEstimateSchema,
  receipt: Schema.optional(RetentionParticipantReceiptSchema),
})
type CoreParticipantOperationState = Schema.Schema.Type<
  typeof CoreParticipantOperationStateSchema
>
const decodeOperationState = Schema.decodeUnknownSync(
  CoreParticipantOperationStateSchema,
)
const decodeOperationStateJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(CoreParticipantOperationStateSchema),
)

function getParticipantOperation(
  db: SqliteGatewayDatabaseService["db"],
  jobId: string,
  participantId: string,
) {
  return db
    .select()
    .from(outerRetentionParticipantOperations)
    .where(
      and(
        eq(outerRetentionParticipantOperations.jobId, jobId),
        eq(outerRetentionParticipantOperations.participantId, participantId),
      ),
    )
    .get()
    .pipe(
      Effect.map((row) =>
        row
          ? Option.some(decodeOperationStateJson(row.stateJson))
          : Option.none(),
      ),
    )
}

function prepareParticipantOperation(input: {
  readonly db: SqliteGatewayDatabaseService["db"]
  readonly jobId: string
  readonly participantId: string
  readonly idempotencyKey: string
  readonly deletedCounts: Schema.Schema.Type<
    typeof RetentionInventoryCountsSchema
  >
  readonly deletedStorage: Schema.Schema.Type<
    typeof RetentionStorageEstimateSchema
  >
  readonly now: string
}) {
  return Effect.gen(function* () {
    const state = decodeOperationState({
      schemaVersion: CORE_RETENTION_PARTICIPANT_OPERATION_SCHEMA_VERSION,
      status: "prepared",
      idempotencyKey: input.idempotencyKey,
      deletedCounts: input.deletedCounts,
      deletedStorage: input.deletedStorage,
    })
    yield* input.db
      .insert(outerRetentionParticipantOperations)
      .values({
        jobId: input.jobId,
        participantId: input.participantId,
        idempotencyKey: input.idempotencyKey,
        status: state.status,
        stateJson: JSON.stringify(state),
        createdAt: input.now,
        updatedAt: input.now,
      })
      .onConflictDoNothing()
    const stored = yield* getParticipantOperation(
      input.db,
      input.jobId,
      input.participantId,
    )
    if (
      Option.isNone(stored) ||
      stored.value.idempotencyKey !== input.idempotencyKey
    ) {
      return yield* Effect.fail(
        new RetentionParticipantError({
          participantId: input.participantId,
          operation: "erase",
          code: "participant_idempotency_conflict",
          message:
            "Retention participant operation state conflicts with this request.",
          retryable: false,
        }),
      )
    }
    return stored.value
  })
}

function completeParticipantOperation(input: {
  readonly db: SqliteGatewayDatabaseService["db"]
  readonly jobId: string
  readonly participantId: string
  readonly state: CoreParticipantOperationState
  readonly completedAt: string
}): Effect.Effect<RetentionParticipantReceipt, RetentionParticipantError> {
  return Effect.gen(function* () {
    const receipt = decodeReceipt({
      participantId: input.participantId,
      idempotencyKey: input.state.idempotencyKey,
      completedAt: input.completedAt,
      deletedCounts: input.state.deletedCounts,
      deletedStorage: input.state.deletedStorage,
    })
    const completed = decodeOperationState({
      ...input.state,
      status: "completed",
      receipt,
    })
    yield* input.db
      .update(outerRetentionParticipantOperations)
      .set({
        status: completed.status,
        stateJson: JSON.stringify(completed),
        updatedAt: input.completedAt,
      })
      .where(
        and(
          eq(outerRetentionParticipantOperations.jobId, input.jobId),
          eq(
            outerRetentionParticipantOperations.participantId,
            input.participantId,
          ),
        ),
      )
    return receipt
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof RetentionParticipantError
        ? cause
        : new RetentionParticipantError({
            participantId: input.participantId,
            operation: "erase",
            code: "participant_operation_completion_failed",
            message: String(cause),
            retryable: true,
          }),
    ),
  )
}

const zeroCounts = () =>
  decodeCounts({
    taskTrees: 0,
    taskItems: 0,
    artifacts: 0,
    artifactObjects: 0,
    telemetryRows: 0,
  })

function participantError(input: {
  readonly participantId: string
  readonly operation: "inventory" | "erase"
  readonly cause: unknown
  readonly retryable?: boolean
}) {
  return input.cause instanceof RetentionParticipantError
    ? input.cause
    : new RetentionParticipantError({
        participantId: input.participantId,
        operation: input.operation,
        code: "participant_operation_failed",
        message: `Retention participant "${input.participantId}" failed during ${input.operation}.`,
        retryable: input.retryable ?? true,
        details: { cause: String(input.cause) },
      })
}

function participantBoundary<A, E, R>(
  participantId: string,
  operation: "inventory" | "erase",
  effect: Effect.Effect<A, E, R>,
) {
  return effect.pipe(
    Effect.mapError((cause) =>
      participantError({ participantId, operation, cause }),
    ),
  )
}

function unique(values: ReadonlyArray<string>) {
  return [...new Set(values)].sort((left, right) => left.localeCompare(right))
}

function scopeRootIds(
  db: SqliteGatewayDatabaseService["db"],
  scope: RetentionScope,
) {
  if (scope.kind === "root" || scope.kind === "task") {
    return Effect.succeed([scope.rootId])
  }
  if (scope.kind === "task_set") {
    return Effect.succeed(unique(scope.rootIds))
  }
  if (scope.kind === "space") {
    return db
      .select({ rootId: taskRows.rootId })
      .from(taskRows)
      .where(and(isRootRow, eq(taskRows.spaceId, scope.spaceId)))
      .all()
      .pipe(Effect.map((rows) => rows.map((row) => row.rootId)))
  }
  return db
    .select({ rootId: taskRows.rootId })
    .from(taskRows)
    .where(and(isRootRow, eq(taskRows.personId, scope.personId)))
    .all()
    .pipe(Effect.map((rows) => rows.map((row) => row.rootId)))
}

const ROOTS_PER_TASK_READ = 500

function scopeTaskIds(
  db: SqliteGatewayDatabaseService["db"],
  scope: RetentionScope,
) {
  if (scope.kind === "task")
    return db
      .select({ taskId: taskRows.taskId, parentId: taskRows.parentId })
      .from(taskRows)
      .where(eq(taskRows.rootId, scope.rootId))
      .all()
      .pipe(Effect.map((rows) => [...subtreeOf(rows, scope)]))
  return Effect.gen(function* () {
    const rootIds = yield* scopeRootIds(db, scope)
    const taskIds: Array<string> = []
    for (let at = 0; at < rootIds.length; at += ROOTS_PER_TASK_READ)
      for (const row of yield* db
        .select({ taskId: taskRows.taskId })
        .from(taskRows)
        .where(
          inArray(taskRows.rootId, rootIds.slice(at, at + ROOTS_PER_TASK_READ)),
        )
        .all())
        taskIds.push(row.taskId)
    return taskIds
  })
}

const nowIso = Clock.currentTimeMillis.pipe(
  Effect.map((millis) => new Date(millis).toISOString()),
)

function coreEvidenceParticipant() {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const db = database.db
    const contentObjects = yield* ContentObjects

    const listedArtifacts = (taskIds: ReadonlyArray<string>) =>
      Effect.forEach(taskIds, (taskId) =>
        readTaskArtifactListings({ database, taskId }),
      ).pipe(Effect.map((listings) => listings.flat()))

    const unsharedArtifactAddresses = (
      artifacts: ReadonlyArray<{ readonly contentAddress: string }>,
      taskIds: ReadonlyArray<string>,
    ) =>
      Effect.gen(function* () {
        const addresses = unique(
          artifacts.map((artifact) => artifact.contentAddress),
        )
        const named = yield* contentAddressesStillNamed({
          database,
          addresses,
          besidesTaskIds: taskIds,
          byMessages: false,
        })
        return addresses.filter((contentAddress) => !named.has(contentAddress))
      })

    const descriptor = {
      participantId: CORE_EVIDENCE_PARTICIPANT_ID,
      participantVersion: "1",
      namespaces: ["content-objects"],
      retentionClasses: ["evidence", "projection", "telemetry"],
      storageKinds: ["database", "managed_object", "external"],
    } as const

    const inventory: RetentionParticipant["inventory"] = (rawRequest) =>
      participantBoundary(
        descriptor.participantId,
        "inventory",
        Effect.gen(function* () {
          const request = decodeInventoryRequest(rawRequest, {
            onExcessProperty: "error",
          })
          if (request.dataClass === "telemetry") {
            if (!request.cutoffAt) {
              return yield* Effect.fail(
                new RetentionParticipantError({
                  participantId: descriptor.participantId,
                  operation: "inventory",
                  code: "telemetry_cutoff_missing",
                  message: "Telemetry retention requires an explicit cutoff.",
                  retryable: false,
                }),
              )
            }
            return decodeInventory({
              participant: descriptor,
              counts: {
                ...zeroCounts(),
              },
              storage: { bytes: 0, accuracy: "estimated" },
              blockers: [],
            })
          }
          const taskIds = unique(yield* scopeTaskIds(db, request.scope))
          const artifacts = yield* listedArtifacts(taskIds)
          const managedObjects = yield* unsharedArtifactAddresses(
            artifacts,
            taskIds,
          )
          return decodeInventory({
            participant: descriptor,
            counts: {
              ...zeroCounts(),
              artifacts: artifacts.length,
              artifactObjects: managedObjects.length,
            },
            storage: { bytes: 0, accuracy: "estimated" },
            blockers: [],
          })
        }).pipe(asReadOnlySqliteWork),
      )

    const erase: RetentionParticipant["erase"] = (rawRequest) =>
      participantBoundary(
        descriptor.participantId,
        "erase",
        Effect.gen(function* () {
          const request = decodeEraseRequest(rawRequest, {
            onExcessProperty: "error",
          })
          const existingOperation = yield* getParticipantOperation(
            db,
            request.jobId,
            descriptor.participantId,
          )
          if (
            Option.isSome(existingOperation) &&
            existingOperation.value.status === "completed" &&
            existingOperation.value.receipt
          ) {
            return existingOperation.value.receipt
          }

          if (request.dataClass === "telemetry" && !request.cutoffAt)
            return yield* Effect.fail(
              new RetentionParticipantError({
                participantId: descriptor.participantId,
                operation: "erase",
                code: "telemetry_cutoff_missing",
                message: "Telemetry retention requires an explicit cutoff.",
                retryable: false,
              }),
            )

          const taskIds =
            request.dataClass === "telemetry"
              ? []
              : unique(yield* scopeTaskIds(db, request.scope))
          const artifacts = yield* listedArtifacts(taskIds)
          const deletableObjects = (yield* unsharedArtifactAddresses(
            artifacts,
            taskIds,
          )).map(
            (contentAddress): EvidenceObjectRef => ({
              store: "local",
              key: contentObjectKey(contentAddress),
              mediaType: "application/octet-stream",
              contentAddress,
            }),
          )
          const stagedAt = yield* nowIso
          for (const objectRef of deletableObjects) {
            yield* db
              .insert(outerRetentionManagedObjectDeletions)
              .values({
                jobId: request.jobId,
                participantId: descriptor.participantId,
                store: objectRef.store,
                objectKey: objectRef.key,
                contentAddress: objectRef.contentAddress ?? null,
                status:
                  objectRef.store === "local" ? "staged" : "external_preserved",
                createdAt: stagedAt,
                updatedAt: stagedAt,
              })
              .onConflictDoNothing()
          }

          const expected = Option.isSome(existingOperation)
            ? existingOperation.value
            : yield* prepareParticipantOperation({
                db,
                jobId: request.jobId,
                participantId: descriptor.participantId,
                idempotencyKey: request.idempotencyKey,
                deletedCounts: {
                  ...zeroCounts(),
                  artifacts: artifacts.length,
                  artifactObjects: deletableObjects.length,
                },
                deletedStorage: { bytes: 0, accuracy: "estimated" },
                now: stagedAt,
              })
          if (expected.idempotencyKey !== request.idempotencyKey) {
            return yield* Effect.fail(
              new RetentionParticipantError({
                participantId: descriptor.participantId,
                operation: "erase",
                code: "participant_idempotency_conflict",
                message: "Evidence erasure request changed during retry.",
                retryable: false,
              }),
            )
          }
          return yield* completeParticipantOperation({
            db,
            jobId: request.jobId,
            participantId: descriptor.participantId,
            state: expected,
            completedAt: yield* nowIso,
          })
        }).pipe(asReadOnlySqliteWork),
      )

    const removeStagedObjects = (jobId: string) =>
      participantBoundary(
        descriptor.participantId,
        "erase",
        Effect.gen(function* () {
          const stagedObjects = yield* db
            .select()
            .from(outerRetentionManagedObjectDeletions)
            .where(
              and(
                eq(outerRetentionManagedObjectDeletions.jobId, jobId),
                eq(
                  outerRetentionManagedObjectDeletions.participantId,
                  descriptor.participantId,
                ),
                eq(outerRetentionManagedObjectDeletions.status, "staged"),
              ),
            )
            .all()
          const staged: Array<{
            readonly objectKey: string
            readonly store: string
            readonly contentAddress: string
          }> = []
          for (const stagedObject of stagedObjects) {
            const [prefix, digest, ...rest] = stagedObject.objectKey.split("/")
            if (
              prefix === undefined ||
              digest === undefined ||
              rest.length > 0 ||
              contentObjectKey(`sha256:${digest}`) !== stagedObject.objectKey
            )
              return yield* Effect.fail(
                new RetentionParticipantError({
                  participantId: descriptor.participantId,
                  operation: "erase",
                  code: "managed_object_path_escape",
                  message:
                    "Managed object key does not name one content object.",
                  retryable: false,
                }),
              )
            staged.push({
              objectKey: stagedObject.objectKey,
              store: stagedObject.store,
              contentAddress: `sha256:${digest}`,
            })
          }
          const shared = yield* contentAddressesStillNamed({
            database,
            addresses: staged.map((object) => object.contentAddress),
            besidesTaskIds: [],
            byMessages: true,
          })
          for (const object of staged) {
            const rowIdentity = and(
              eq(outerRetentionManagedObjectDeletions.jobId, jobId),
              eq(
                outerRetentionManagedObjectDeletions.participantId,
                descriptor.participantId,
              ),
              eq(outerRetentionManagedObjectDeletions.store, object.store),
              eq(
                outerRetentionManagedObjectDeletions.objectKey,
                object.objectKey,
              ),
            )
            if (shared.has(object.contentAddress)) {
              yield* db
                .update(outerRetentionManagedObjectDeletions)
                .set({
                  status: "shared_preserved",
                  updatedAt: yield* nowIso,
                })
                .where(rowIdentity)
              continue
            }
            yield* contentObjects.remove(object.contentAddress)
            yield* db
              .update(outerRetentionManagedObjectDeletions)
              .set({ status: "deleted", updatedAt: yield* nowIso })
              .where(rowIdentity)
          }
          return yield* Effect.void
        }).pipe(asReadOnlySqliteWork),
      )

    return {
      participant: {
        descriptor,
        inventory,
        erase,
      } satisfies RetentionParticipant,
      removeStagedObjects,
    }
  })
}

const TASK_ADMISSION_RETAINED_BEYOND_ERASURE =
  "task_admission_retained_beyond_erasure"
const taskAdmissionRetainedBeyondErasureMessage =
  "A root Task outside this erasure keeps an admission record that names an erased root Task."

function coreAuthorityParticipant(
  removeStagedObjects: (
    jobId: string,
  ) => Effect.Effect<void, RetentionParticipantError>,
) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const db = database.db
    const spaces = yield* OuterSpacesRepository
    const purgeContext = yield* Effect.context<
      Journal | SpaceRepository | LocalComputerIdentity | SqliteGatewayDatabase
    >()
    const descriptor = {
      participantId: CORE_AUTHORITY_PARTICIPANT_ID,
      participantVersion: "1",
      namespaces: ["outer_task_*", "outer_user_spaces"],
      retentionClasses: ["authority"],
      storageKinds: ["database"],
    } as const

    const inventory: RetentionParticipant["inventory"] = (rawRequest) =>
      participantBoundary(
        descriptor.participantId,
        "inventory",
        Effect.gen(function* () {
          const request = decodeInventoryRequest(rawRequest, {
            onExcessProperty: "error",
          })
          if (request.dataClass === "telemetry") {
            return decodeInventory({
              participant: descriptor,
              counts: zeroCounts(),
              storage: { bytes: 0, accuracy: "exact" },
              blockers: [],
            })
          }
          const rootIds =
            request.scope.kind === "task"
              ? []
              : unique(yield* scopeRootIds(db, request.scope))
          const taskIds = unique(yield* scopeTaskIds(db, request.scope))
          const retained = yield* listTaskAdmissionRecordsRetainedBeyondErasure(
            rootIds,
          ).pipe(Effect.provideService(SqliteGatewayDatabase, database))
          return decodeInventory({
            participant: descriptor,
            counts: {
              ...zeroCounts(),
              taskTrees: rootIds.length,
              taskItems: taskIds.length,
            },
            storage: { bytes: 0, accuracy: "estimated" },
            blockers: retained.map((receipt) => ({
              code: TASK_ADMISSION_RETAINED_BEYOND_ERASURE,
              message: taskAdmissionRetainedBeyondErasureMessage,
              participantId: descriptor.participantId,
              rootId: receipt.rootId ?? receipt.dedicatedRootId ?? undefined,
              details: { receiptId: receipt.receiptId },
            })),
          })
        }).pipe(asReadOnlySqliteWork),
      )

    const authorityMismatch = new RetentionParticipantError({
      participantId: descriptor.participantId,
      operation: "erase",
      code: "retention_job_authority_mismatch",
      message:
        "root Task erasure must match its deleting durable retention plan.",
      retryable: false,
    })

    const preparedErasure = (
      request: Schema.Schema.Type<
        typeof RetentionParticipantEraseRequestSchema
      >,
    ) =>
      Effect.gen(function* () {
        const existingOperation = yield* getParticipantOperation(
          db,
          request.jobId,
          descriptor.participantId,
        )
        if (
          Option.isSome(existingOperation) &&
          existingOperation.value.status === "completed" &&
          existingOperation.value.receipt
        )
          return {
            kind: "completed" as const,
            receipt: existingOperation.value.receipt,
          }
        const job = yield* db
          .select()
          .from(outerRetentionJobs)
          .where(eq(outerRetentionJobs.jobId, request.jobId))
          .get()
        const plan = job
          ? yield* Schema.decodeUnknownEffect(
              Schema.fromJsonString(RetentionJobPlanSchema),
            )(job.requestJson)
          : undefined
        if (
          !job ||
          !plan ||
          job.status !== "deleting" ||
          JSON.stringify(plan.scope) !== JSON.stringify(request.scope) ||
          (plan.scope.kind === "task" && plan.dataClass !== "task_delete") ||
          plan.dataClass !== request.dataClass ||
          plan.inventoryWatermark !== job.inventoryWatermark ||
          request.idempotencyKey !==
            `${job.idempotencyKey}:${descriptor.participantId}:${descriptor.participantVersion}`
        )
          return yield* Effect.fail(authorityMismatch)
        const expected = Option.isSome(existingOperation)
          ? existingOperation.value
          : yield* inventory({
              scope: request.scope,
              dataClass: request.dataClass,
              cutoffAt: request.cutoffAt,
            }).pipe(
              Effect.flatMap((snapshot) =>
                nowIso.pipe(
                  Effect.flatMap((now) =>
                    prepareParticipantOperation({
                      db,
                      jobId: request.jobId,
                      participantId: descriptor.participantId,
                      idempotencyKey: request.idempotencyKey,
                      deletedCounts: snapshot.counts,
                      deletedStorage: snapshot.storage,
                      now,
                    }),
                  ),
                ),
              ),
            )
        if (expected.idempotencyKey !== request.idempotencyKey)
          return yield* Effect.fail(
            new RetentionParticipantError({
              participantId: descriptor.participantId,
              operation: "erase",
              code: "participant_idempotency_conflict",
              message: "Authority erasure request changed during retry.",
              retryable: false,
            }),
          )
        return { kind: "prepared" as const, job, plan, expected }
      })

    const ownerBoundHere = (personId: string) =>
      db
        .select({ id: outerLocalAuthContextBindings.contextIdentityId })
        .from(outerLocalAuthContextBindings)
        .where(
          and(
            eq(outerLocalAuthContextBindings.contextIdentityId, personId),
            eq(outerLocalAuthContextBindings.status, "active"),
          ),
        )
        .get()
        .pipe(Effect.map((row) => row !== undefined))

    const eraseRootHere = (rootId: string, spaceId: string) =>
      Effect.gen(function* () {
        const tasks = yield* db
          .select({ taskId: taskRows.taskId })
          .from(taskRows)
          .where(eq(taskRows.rootId, rootId))
          .orderBy(taskRows.taskId)
          .all()
        yield* eraseTaskGraph({
          database,
          rootId,
          scope: journalSpaceScope(spaceId),
          subjects: tasks.map((task) => task.taskId),
        })
        yield* db
          .delete(outerRequestTaskProjection)
          .where(eq(outerRequestTaskProjection.rootId, rootId))
          .run()
      })

    const purgeRoot = (input: {
      readonly rootId: string
      readonly job: typeof outerRetentionJobs.$inferSelect
      readonly idempotencyKey: string
    }) =>
      Effect.gen(function* () {
        const existing = yield* db
          .select({ rootId: taskRows.rootId })
          .from(taskRows)
          .where(rootRowWhere(input.rootId))
          .get()
        if (existing === undefined) return
        yield* db
          .insert(outerRootRetentionErasureAdmissions)
          .values({
            rootId: input.rootId,
            jobId: input.job.jobId,
            participantId: descriptor.participantId,
            operationIdempotencyKey: input.idempotencyKey,
            jobIdempotencyKey: input.job.idempotencyKey,
            personId: input.job.personId,
            spaceId: input.job.spaceId,
            policyHash: input.job.policyHash,
            inventoryWatermark: input.job.inventoryWatermark,
          })
          .run()
        if (
          input.job.trigger === "space_delete" &&
          !(yield* ownerBoundHere(input.job.personId))
        )
          yield* eraseRootHere(input.rootId, input.job.spaceId)
        else
          yield* commitTaskPurge({
            rootId: input.rootId,
            author: {
              kind: input.job.trigger === "scheduled" ? "runtime" : "person",
              personId: input.job.personId,
            },
          }).pipe(Effect.provide(purgeContext))
        yield* db
          .delete(outerRootRetentionErasureAdmissions)
          .where(
            and(
              eq(outerRootRetentionErasureAdmissions.rootId, input.rootId),
              eq(outerRootRetentionErasureAdmissions.jobId, input.job.jobId),
            ),
          )
          .run()
      })

    const eraseScopeOwner = (scope: RetentionScope) =>
      Effect.gen(function* () {
        if (scope.kind === "user") {
          for (const space of yield* db
            .select({ id: outerUserSpaces.id })
            .from(outerUserSpaces)
            .where(
              and(
                eq(outerUserSpaces.ownerPrincipalKind, "context_identity"),
                eq(outerUserSpaces.ownerPrincipalId, scope.personId),
              ),
            )
            .all())
            yield* eraseSpaceHistoryForRetention(space.id).pipe(
              Effect.provideService(SqliteGatewayDatabase, database),
            )
        }
        if (scope.kind === "space") {
          const space = yield* db
            .select()
            .from(outerUserSpaces)
            .where(eq(outerUserSpaces.id, scope.spaceId))
            .get()
          if (space) {
            yield* eraseSpaceHistoryForRetention(space.id).pipe(
              Effect.provideService(SqliteGatewayDatabase, database),
            )
            const ownerPrincipal =
              space.ownerPrincipalKind === "context_identity"
                ? {
                    kind: "context_identity" as const,
                    contextIdentityId: space.ownerPrincipalId,
                  }
                : {
                    kind: "collective" as const,
                    collectiveContextId: space.ownerPrincipalId,
                  }
            yield* spaces.deleteUserSpace(ownerPrincipal, space.slug, space.id)
            if (ownerPrincipal.kind === "context_identity")
              yield* recordSpaceDeleted({
                spaceId: space.id,
                owner: ownerPrincipal,
              }).pipe(Effect.provide(purgeContext))
          }
        }
      })

    const erase: RetentionParticipant["erase"] = (rawRequest) =>
      participantBoundary(
        descriptor.participantId,
        "erase",
        Effect.gen(function* () {
          const request = decodeEraseRequest(rawRequest, {
            onExcessProperty: "error",
          })
          const prepared = yield* withSqliteTransaction(
            preparedErasure(request),
            database,
          )
          if (prepared.kind === "completed") {
            yield* removeStagedObjects(request.jobId)
            return prepared.receipt
          }
          const { job, plan, expected } = prepared
          if (request.dataClass !== "telemetry" && plan.scope.kind === "task")
            yield* withSqliteTransaction(
              commitTaskSubtreePurge({
                rootId: plan.scope.rootId,
                taskId: plan.scope.taskId,
                author: { kind: "person", personId: job.personId },
              }).pipe(Effect.provide(purgeContext)),
              database,
            )
          if (request.dataClass !== "telemetry" && plan.scope.kind !== "task") {
            const erasing: Array<string> = []
            for (const rootId of unique(yield* scopeRootIds(db, plan.scope))) {
              const existing = yield* db
                .select({ rootId: taskRows.rootId })
                .from(taskRows)
                .where(rootRowWhere(rootId))
                .get()
              if (existing) erasing.push(rootId)
            }
            const retained =
              yield* listTaskAdmissionRecordsRetainedBeyondErasure(
                erasing,
              ).pipe(Effect.provideService(SqliteGatewayDatabase, database))
            if (retained.length > 0)
              return yield* Effect.fail(
                new RetentionParticipantError({
                  participantId: descriptor.participantId,
                  operation: "erase",
                  code: TASK_ADMISSION_RETAINED_BEYOND_ERASURE,
                  message: taskAdmissionRetainedBeyondErasureMessage,
                  retryable: false,
                }),
              )
            for (const rootId of erasing)
              yield* withSqliteTransaction(
                purgeRoot({
                  rootId,
                  job,
                  idempotencyKey: request.idempotencyKey,
                }),
                database,
              )
          }
          const receipt = yield* withSqliteTransaction(
            Effect.gen(function* () {
              if (request.dataClass !== "telemetry")
                yield* eraseScopeOwner(request.scope)
              return yield* completeParticipantOperation({
                db,
                jobId: request.jobId,
                participantId: descriptor.participantId,
                state: expected,
                completedAt: yield* nowIso,
              })
            }),
            database,
          )
          if (request.dataClass !== "telemetry")
            yield* removeStagedObjects(request.jobId)
          return receipt
        }),
      )

    return { descriptor, inventory, erase } satisfies RetentionParticipant
  })
}

export const coreRetentionParticipantRegistryLayer = Layer.unwrap(
  Effect.gen(function* () {
    const evidence = yield* coreEvidenceParticipant()
    const authority = yield* coreAuthorityParticipant(
      evidence.removeStagedObjects,
    )
    return makeRetentionParticipantRegistryLayer([
      evidence.participant,
      authority,
      yield* joinedPlacesRetentionParticipant,
    ])
  }),
)
