import {
  RetentionBlockerSchema,
  RetentionDataClassSchema,
  RetentionDeletionReceiptSchema,
  RetentionJobSchema,
  RetentionParticipantDescriptorSchema,
  RetentionParticipantReceiptSchema,
  RetentionScopeSchema,
  SpaceRetentionPolicySchema,
  SpaceRetentionPreviewSchema,
  SPACE_RETENTION_JOB_SCHEMA_VERSION,
} from "@outer/gate/contracts/retention"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  or,
  sql,
} from "drizzle-orm"
import { Effect, Layer, Option, Schema } from "effect"
import * as EffectContext from "effect/Context"
import {
  outerRetentionDeletionReceipts,
  outerRetentionJobs,
  outerRetentionParticipantReceipts,
  outerRetentionPreviews,
  outerRetentionStreamOwners,
  outerRootRetentionStates,
} from "#outer/database/retention-schema"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { isRootRow } from "#outer/roots/root-space"

export const RETENTION_JOB_PLAN_SCHEMA_VERSION =
  "retention-job-plan.v1" as const

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const IsoTimestampSchema = NonEmptyStringSchema

const TaskRetentionStateSchema = Schema.Struct({
  rootId: NonEmptyStringSchema,
  terminalAt: Schema.NullOr(IsoTimestampSchema),
  evaluatedAt: IsoTimestampSchema,
})
type TaskRetentionState = Schema.Schema.Type<typeof TaskRetentionStateSchema>

export const ROOT_RETENTION_EVALUATION_SCHEMA_VERSION =
  "root-retention-evaluation.v1" as const

export const RootRetentionControlSchema = Schema.Struct({
  action: Schema.Literals(["retain", "expire", "delete"]),
  retainUntil: Schema.NullOr(IsoTimestampSchema),
  committedAt: IsoTimestampSchema,
})
export type RootRetentionControl = Schema.Schema.Type<
  typeof RootRetentionControlSchema
>

export const RootRetentionEvaluationSchema = Schema.Struct({
  schemaVersion: Schema.Literal(ROOT_RETENTION_EVALUATION_SCHEMA_VERSION),
  storeGeneration: Schema.Number,
  taskIds: Schema.Array(NonEmptyStringSchema),
  blockers: Schema.Array(RetentionBlockerSchema),
  control: Schema.NullOr(RootRetentionControlSchema),
})
export type RootRetentionEvaluation = Schema.Schema.Type<
  typeof RootRetentionEvaluationSchema
>

export type SpaceRootRetentionState = {
  readonly rootId: string
  readonly terminalAt: string | null
  readonly stale: boolean
  readonly evaluation: RootRetentionEvaluation | null
}

type RecordedRootRetentionEvaluation = {
  readonly rootId: string
  readonly evaluatedAt: string
  readonly terminalAt?: string
  readonly evaluation: RootRetentionEvaluation
}

const RetentionStreamOwnerSchema = Schema.Struct({
  streamKind: NonEmptyStringSchema,
  streamId: NonEmptyStringSchema,
  spaceId: NonEmptyStringSchema,
  rootId: Schema.NullOr(NonEmptyStringSchema),
  taskId: Schema.NullOr(NonEmptyStringSchema),
  boundAt: IsoTimestampSchema,
})
type RetentionStreamOwner = Schema.Schema.Type<
  typeof RetentionStreamOwnerSchema
>

export const RetentionJobPlanSchema = Schema.Struct({
  schemaVersion: Schema.Literal(RETENTION_JOB_PLAN_SCHEMA_VERSION),
  scope: RetentionScopeSchema,
  dataClass: RetentionDataClassSchema,
  cutoffAt: Schema.optional(IsoTimestampSchema),
  inventoryWatermark: NonEmptyStringSchema,
  declarationHash: Schema.optional(NonEmptyStringSchema),
  requiredParticipants: Schema.Array(RetentionParticipantDescriptorSchema),
})

export const PersistedRetentionJobSchema = Schema.Struct({
  job: RetentionJobSchema,
  idempotencyKey: NonEmptyStringSchema,
  personId: NonEmptyStringSchema,
  spaceId: NonEmptyStringSchema,
  inventoryWatermark: NonEmptyStringSchema,
  plan: RetentionJobPlanSchema,
})
export type PersistedRetentionJob = Schema.Schema.Type<
  typeof PersistedRetentionJobSchema
>

const SaveRetentionPreviewInputSchema = Schema.Struct({
  kind: Schema.Literals(["policy_update", "space_deletion"]),
  personId: NonEmptyStringSchema,
  spaceId: NonEmptyStringSchema,
  preview: SpaceRetentionPreviewSchema,
  proposedPolicy: Schema.optional(SpaceRetentionPolicySchema),
})
type SaveRetentionPreviewInput = Schema.Schema.Type<
  typeof SaveRetentionPreviewInputSchema
>

export const StoredRetentionPreviewSchema = Schema.Struct({
  kind: Schema.Literals(["policy_update", "space_deletion"]),
  personId: NonEmptyStringSchema,
  spaceId: NonEmptyStringSchema,
  preview: SpaceRetentionPreviewSchema,
  proposedPolicy: Schema.optional(SpaceRetentionPolicySchema),
  consumedAt: Schema.NullOr(IsoTimestampSchema),
})
export type StoredRetentionPreview = Schema.Schema.Type<
  typeof StoredRetentionPreviewSchema
>

const UpdateRetentionJobInputSchema = Schema.Struct({
  jobId: NonEmptyStringSchema,
  status: RetentionJobSchema.fields.status,
  attempt: Schema.Number.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(0),
  ),
  updatedAt: IsoTimestampSchema,
  retryAt: Schema.optional(Schema.NullOr(IsoTimestampSchema)),
  completedAt: Schema.optional(Schema.NullOr(IsoTimestampSchema)),
  blockers: Schema.Array(RetentionBlockerSchema),
})
type UpdateRetentionJobInput = Schema.Schema.Type<
  typeof UpdateRetentionJobInputSchema
>

export class RetentionPersistenceError extends Schema.TaggedError<RetentionPersistenceError>()(
  "RetentionPersistenceError",
  {
    operation: NonEmptyStringSchema,
    code: NonEmptyStringSchema,
    message: NonEmptyStringSchema,
    details: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  },
) {}

type RetentionRepositoryApi = {
  readonly readSpaceRootStates: (input: {
    readonly spaceId: string
    readonly rootId?: string
  }) => Effect.Effect<
    ReadonlyArray<SpaceRootRetentionState>,
    RetentionPersistenceError
  >
  readonly openRootEvaluations: (input: {
    readonly rootIds: ReadonlyArray<string>
    readonly openedAt: string
  }) => Effect.Effect<void, RetentionPersistenceError>
  readonly recordRootEvaluations: (
    evaluations: ReadonlyArray<RecordedRootRetentionEvaluation>,
  ) => Effect.Effect<
    ReadonlyMap<string, string | null>,
    RetentionPersistenceError
  >
  readonly recordRootsTerminal: (input: {
    readonly rootIds: ReadonlyArray<string>
    readonly terminalAt: string
  }) => Effect.Effect<void, RetentionPersistenceError>
  readonly getTaskRetentionState: (
    rootId: string,
  ) => Effect.Effect<
    Option.Option<TaskRetentionState>,
    RetentionPersistenceError
  >
  readonly listTerminalTaskStates: (
    spaceId: string,
  ) => Effect.Effect<
    ReadonlyArray<TaskRetentionState>,
    RetentionPersistenceError
  >
  readonly bindStreamOwner: (
    owner: RetentionStreamOwner,
  ) => Effect.Effect<RetentionStreamOwner, RetentionPersistenceError>
  readonly listStreamOwners: (input: {
    readonly spaceId: string
    readonly streamKind?: string
  }) => Effect.Effect<
    ReadonlyArray<RetentionStreamOwner>,
    RetentionPersistenceError
  >
  readonly savePreview: (
    input: SaveRetentionPreviewInput,
  ) => Effect.Effect<StoredRetentionPreview, RetentionPersistenceError>
  readonly getPreview: (
    previewToken: string,
  ) => Effect.Effect<
    Option.Option<StoredRetentionPreview>,
    RetentionPersistenceError
  >
  readonly consumePreview: (input: {
    readonly previewToken: string
    readonly consumedAt: string
  }) => Effect.Effect<boolean, RetentionPersistenceError>
  readonly enqueueJob: (
    job: PersistedRetentionJob,
  ) => Effect.Effect<PersistedRetentionJob, RetentionPersistenceError>
  readonly getJob: (
    jobId: string,
  ) => Effect.Effect<
    Option.Option<PersistedRetentionJob>,
    RetentionPersistenceError
  >
  readonly listSpaceJobs: (
    spaceId: string,
  ) => Effect.Effect<
    ReadonlyArray<PersistedRetentionJob>,
    RetentionPersistenceError
  >
  readonly listResumableJobs: (
    now: string,
  ) => Effect.Effect<
    ReadonlyArray<PersistedRetentionJob>,
    RetentionPersistenceError
  >
  readonly updateJob: (
    input: UpdateRetentionJobInput,
  ) => Effect.Effect<PersistedRetentionJob, RetentionPersistenceError>
  readonly recordParticipantReceipt: (input: {
    readonly jobId: string
    readonly participantVersion: string
    readonly receipt: Schema.Schema.Type<
      typeof RetentionParticipantReceiptSchema
    >
  }) => Effect.Effect<void, RetentionPersistenceError>
  readonly recordDeletionReceipt: (input: {
    readonly spaceId: string
    readonly rootId?: string
    readonly receipt: Schema.Schema.Type<typeof RetentionDeletionReceiptSchema>
  }) => Effect.Effect<void, RetentionPersistenceError>
  readonly listSpaceDeletionReceipts: (
    spaceId: string,
  ) => Effect.Effect<
    ReadonlyArray<Schema.Schema.Type<typeof RetentionDeletionReceiptSchema>>,
    RetentionPersistenceError
  >
  readonly purgeExpiredControlRecords: (
    now: string,
  ) => Effect.Effect<void, RetentionPersistenceError>
}

export class RetentionRepository extends EffectContext.Service<
  RetentionRepository,
  RetentionRepositoryApi
>()("@outer/distro/RetentionRepository") {}

const decodeTaskRetentionState = Schema.decodeUnknownSync(
  TaskRetentionStateSchema,
)
const decodeStoredEvaluation = Schema.decodeUnknownOption(
  Schema.fromJsonString(RootRetentionEvaluationSchema),
)
const encodeEvaluation = Schema.encodeSync(
  Schema.fromJsonString(RootRetentionEvaluationSchema),
)
const ROOTS_PER_STATEMENT = 200

function chunked<A>(values: ReadonlyArray<A>) {
  return Array.from(
    { length: Math.ceil(values.length / ROOTS_PER_STATEMENT) },
    (_, index) =>
      values.slice(
        index * ROOTS_PER_STATEMENT,
        (index + 1) * ROOTS_PER_STATEMENT,
      ),
  )
}
const decodeRetentionStreamOwner = Schema.decodeUnknownSync(
  RetentionStreamOwnerSchema,
)
const decodeSavePreview = Schema.decodeUnknownSync(
  SaveRetentionPreviewInputSchema,
)
const decodeStoredPreview = Schema.decodeUnknownSync(
  StoredRetentionPreviewSchema,
)
const decodePersistedJob = Schema.decodeUnknownSync(PersistedRetentionJobSchema)
const decodeJobPlanJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(RetentionJobPlanSchema),
)
const decodeParticipantReceiptJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(RetentionParticipantReceiptSchema),
)
const decodeDeletionReceiptJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(RetentionDeletionReceiptSchema),
)
const decodePreviewJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(SpaceRetentionPreviewSchema),
)
const decodePolicyJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(SpaceRetentionPolicySchema),
)
const decodeBlockersJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Array(RetentionBlockerSchema)),
)
const decodeUpdateJob = Schema.decodeUnknownSync(UpdateRetentionJobInputSchema)

function persistenceError(operation: string, cause: unknown) {
  return new RetentionPersistenceError({
    operation,
    code: "retention_persistence_failed",
    message: `Retention persistence operation "${operation}" failed.`,
    details: { cause: String(cause) },
  })
}

function boundary<A, E, R>(operation: string, effect: Effect.Effect<A, E, R>) {
  return effect.pipe(
    Effect.mapError((cause) =>
      cause instanceof RetentionPersistenceError
        ? cause
        : persistenceError(operation, cause),
    ),
  )
}

export const retentionRepositoryLayer = Layer.effect(
  RetentionRepository,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const db = database.db
    const participantReceipts = (jobId: string) =>
      db
        .select()
        .from(outerRetentionParticipantReceipts)
        .where(eq(outerRetentionParticipantReceipts.jobId, jobId))
        .orderBy(asc(outerRetentionParticipantReceipts.participantId))
        .all()
        .pipe(
          Effect.map((rows) =>
            rows.map((row) => decodeParticipantReceiptJson(row.receiptJson)),
          ),
        )

    const rowToJob = (row: typeof outerRetentionJobs.$inferSelect) =>
      Effect.gen(function* () {
        const receipts = yield* participantReceipts(row.jobId)
        const plan = decodeJobPlanJson(row.requestJson)
        const blockers = row.lastErrorJson
          ? decodeBlockersJson(row.lastErrorJson)
          : []
        return decodePersistedJob({
          idempotencyKey: row.idempotencyKey,
          personId: row.personId,
          spaceId: row.spaceId,
          inventoryWatermark: row.inventoryWatermark,
          plan,
          job: {
            schemaVersion: SPACE_RETENTION_JOB_SCHEMA_VERSION,
            jobId: row.jobId,
            scope: plan.scope,
            trigger: row.trigger,
            status: row.status,
            policyHash: row.policyHash,
            attempt: row.attempt,
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
            retryAt: row.nextAttemptAt ?? undefined,
            completedAt: row.completedAt ?? undefined,
            blockers,
            participantReceipts: receipts,
          },
        })
      })

    const getJobRaw = (jobId: string) =>
      Effect.gen(function* () {
        const row = yield* db
          .select()
          .from(outerRetentionJobs)
          .where(eq(outerRetentionJobs.jobId, jobId))
          .get()
        return row ? Option.some(yield* rowToJob(row)) : Option.none()
      })

    const requireJob = (jobId: string) =>
      Effect.gen(function* () {
        const job = yield* getJobRaw(jobId)
        if (Option.isSome(job)) return job.value
        return yield* Effect.fail(
          new RetentionPersistenceError({
            operation: "requireJob",
            code: "retention_job_missing",
            message: `Retention job "${jobId}" does not exist.`,
          }),
        )
      })

    return RetentionRepository.of({
      readSpaceRootStates: (input) =>
        boundary(
          "readSpaceRootStates",
          db
            .select({
              rootId: taskRows.rootId,
              terminalAt: outerRootRetentionStates.terminalAt,
              stale: outerRootRetentionStates.stale,
              evaluationJson: outerRootRetentionStates.evaluationJson,
            })
            .from(taskRows)
            .leftJoin(
              outerRootRetentionStates,
              eq(outerRootRetentionStates.rootId, taskRows.taskId),
            )
            .where(
              and(
                isRootRow,
                eq(taskRows.spaceId, input.spaceId),
                input.rootId === undefined
                  ? undefined
                  : eq(taskRows.taskId, input.rootId),
              ),
            )
            .orderBy(asc(taskRows.taskId))
            .all()
            .pipe(
              Effect.map((rows) =>
                rows.map(
                  (row): SpaceRootRetentionState => ({
                    rootId: row.rootId,
                    terminalAt: row.terminalAt,
                    stale: row.stale ?? true,
                    evaluation:
                      row.evaluationJson === null
                        ? null
                        : Option.getOrNull(
                            decodeStoredEvaluation(row.evaluationJson),
                          ),
                  }),
                ),
              ),
            ),
        ),
      openRootEvaluations: (input) =>
        boundary(
          "openRootEvaluations",
          withSqliteTransaction(
            Effect.forEach(
              chunked(input.rootIds),
              (rootIds) =>
                Effect.gen(function* () {
                  const opened = new Set(
                    (yield* db
                      .update(outerRootRetentionStates)
                      .set({ stale: false, evaluationJson: null })
                      .where(inArray(outerRootRetentionStates.rootId, rootIds))
                      .returning({ rootId: outerRootRetentionStates.rootId })
                      .all()).map((row) => row.rootId),
                  )
                  const unopened = rootIds.filter(
                    (rootId) => !opened.has(rootId),
                  )
                  if (unopened.length === 0) return
                  const present = yield* db
                    .select({ rootId: taskRows.taskId })
                    .from(taskRows)
                    .where(and(isRootRow, inArray(taskRows.taskId, unopened)))
                    .all()
                  if (present.length === 0) return
                  yield* db
                    .insert(outerRootRetentionStates)
                    .values(
                      present.map((row) => ({
                        rootId: row.rootId,
                        terminalAt: null,
                        evaluatedAt: input.openedAt,
                        stale: false,
                        evaluationJson: null,
                      })),
                    )
                    .onConflictDoUpdate({
                      target: outerRootRetentionStates.rootId,
                      set: { stale: false, evaluationJson: null },
                    })
                }),
              { discard: true },
            ),
            database,
          ),
        ),
      recordRootEvaluations: (evaluations) =>
        boundary(
          "recordRootEvaluations",
          Effect.gen(function* () {
            const terminalAt = new Map<string, string | null>()
            for (const entries of chunked(evaluations))
              yield* withSqliteTransaction(
                Effect.forEach(
                  entries,
                  (entry) =>
                    db
                      .update(outerRootRetentionStates)
                      .set({
                        evaluatedAt: entry.evaluatedAt,
                        evaluationJson: encodeEvaluation(entry.evaluation),
                        terminalAt: sql`coalesce(${outerRootRetentionStates.terminalAt}, ${entry.terminalAt ?? null})`,
                      })
                      .where(eq(outerRootRetentionStates.rootId, entry.rootId))
                      .returning({
                        terminalAt: outerRootRetentionStates.terminalAt,
                      })
                      .get()
                      .pipe(
                        Effect.map((row) =>
                          terminalAt.set(
                            entry.rootId,
                            row?.terminalAt ?? entry.terminalAt ?? null,
                          ),
                        ),
                      ),
                  { discard: true },
                ),
                database,
              )
            return terminalAt
          }),
        ),
      recordRootsTerminal: (input) =>
        boundary(
          "recordRootsTerminal",
          Effect.forEach(
            chunked(input.rootIds),
            (rootIds) =>
              db
                .update(outerRootRetentionStates)
                .set({ terminalAt: input.terminalAt })
                .where(
                  and(
                    inArray(outerRootRetentionStates.rootId, rootIds),
                    isNull(outerRootRetentionStates.terminalAt),
                  ),
                ),
            { discard: true },
          ),
        ),
      getTaskRetentionState: (rootId) =>
        boundary(
          "getTaskRetentionState",
          db
            .select()
            .from(outerRootRetentionStates)
            .where(eq(outerRootRetentionStates.rootId, rootId))
            .get()
            .pipe(
              Effect.map((row) =>
                row
                  ? Option.some(decodeTaskRetentionState(row))
                  : Option.none(),
              ),
            ),
        ),
      listTerminalTaskStates: (spaceId) =>
        boundary(
          "listTerminalTaskStates",
          db
            .select({
              rootId: outerRootRetentionStates.rootId,
              terminalAt: outerRootRetentionStates.terminalAt,
              evaluatedAt: outerRootRetentionStates.evaluatedAt,
            })
            .from(outerRootRetentionStates)
            .innerJoin(
              taskRows,
              and(
                eq(outerRootRetentionStates.rootId, taskRows.taskId),
                isRootRow,
              ),
            )
            .where(
              and(
                eq(taskRows.spaceId, spaceId),
                isNotNull(outerRootRetentionStates.terminalAt),
              ),
            )
            .orderBy(asc(outerRootRetentionStates.terminalAt))
            .all()
            .pipe(
              Effect.map((rows) =>
                rows.map((row) => decodeTaskRetentionState(row)),
              ),
            ),
        ),
      bindStreamOwner: (input) =>
        boundary(
          "bindStreamOwner",
          Effect.gen(function* () {
            const owner = decodeRetentionStreamOwner(input, {
              onExcessProperty: "error",
            })
            yield* db
              .insert(outerRetentionStreamOwners)
              .values(owner)
              .onConflictDoNothing()
            const row = yield* db
              .select()
              .from(outerRetentionStreamOwners)
              .where(
                and(
                  eq(outerRetentionStreamOwners.streamKind, owner.streamKind),
                  eq(outerRetentionStreamOwners.streamId, owner.streamId),
                ),
              )
              .get()
            if (
              !row ||
              row.spaceId !== owner.spaceId ||
              row.rootId !== owner.rootId ||
              row.taskId !== owner.taskId
            ) {
              return yield* Effect.fail(
                new RetentionPersistenceError({
                  operation: "bindStreamOwner",
                  code: "stream_owner_conflict",
                  message: `Retention stream "${owner.streamKind}:${owner.streamId}" already has another owner.`,
                }),
              )
            }
            return decodeRetentionStreamOwner(row)
          }),
        ),
      listStreamOwners: (input) =>
        boundary(
          "listStreamOwners",
          db
            .select()
            .from(outerRetentionStreamOwners)
            .where(
              input.streamKind
                ? and(
                    eq(outerRetentionStreamOwners.spaceId, input.spaceId),
                    eq(outerRetentionStreamOwners.streamKind, input.streamKind),
                  )
                : eq(outerRetentionStreamOwners.spaceId, input.spaceId),
            )
            .all()
            .pipe(
              Effect.map((rows) =>
                rows.map((row) => decodeRetentionStreamOwner(row)),
              ),
            ),
        ),
      savePreview: (input) =>
        boundary(
          "savePreview",
          Effect.gen(function* () {
            const decoded = decodeSavePreview(input, {
              onExcessProperty: "error",
            })
            yield* db.insert(outerRetentionPreviews).values({
              previewToken: decoded.preview.previewToken,
              kind: decoded.kind,
              personId: decoded.personId,
              spaceId: decoded.spaceId,
              declarationHash: decoded.preview.declarationHash,
              policyHash: decoded.preview.policyHash,
              inventoryWatermark: decoded.preview.inventoryWatermark,
              previewJson: JSON.stringify(decoded.preview),
              proposedPolicyJson: decoded.proposedPolicy
                ? JSON.stringify(decoded.proposedPolicy)
                : null,
              createdAt: decoded.preview.inventory.generatedAt,
              expiresAt: decoded.preview.expiresAt,
              consumedAt: null,
            })
            return decodeStoredPreview({ ...decoded, consumedAt: null })
          }),
        ),
      getPreview: (previewToken) =>
        boundary(
          "getPreview",
          db
            .select()
            .from(outerRetentionPreviews)
            .where(eq(outerRetentionPreviews.previewToken, previewToken))
            .get()
            .pipe(
              Effect.map((row) =>
                row
                  ? Option.some(
                      decodeStoredPreview({
                        kind: row.kind,
                        personId: row.personId,
                        spaceId: row.spaceId,
                        preview: decodePreviewJson(row.previewJson),
                        proposedPolicy: row.proposedPolicyJson
                          ? decodePolicyJson(row.proposedPolicyJson)
                          : undefined,
                        consumedAt: row.consumedAt,
                      }),
                    )
                  : Option.none(),
              ),
            ),
        ),
      consumePreview: (input) =>
        boundary(
          "consumePreview",
          db
            .update(outerRetentionPreviews)
            .set({ consumedAt: input.consumedAt })
            .where(
              and(
                eq(outerRetentionPreviews.previewToken, input.previewToken),
                isNull(outerRetentionPreviews.consumedAt),
              ),
            )
            .returning({ previewToken: outerRetentionPreviews.previewToken })
            .get()
            .pipe(Effect.map(Boolean)),
        ),
      enqueueJob: (input) =>
        boundary(
          "enqueueJob",
          Effect.gen(function* () {
            const decoded = decodePersistedJob(input, {
              onExcessProperty: "error",
            })
            yield* db
              .insert(outerRetentionJobs)
              .values({
                jobId: decoded.job.jobId,
                idempotencyKey: decoded.idempotencyKey,
                scopeKind: decoded.job.scope.kind,
                personId: decoded.personId,
                spaceId: decoded.spaceId,
                rootId:
                  "rootId" in decoded.job.scope
                    ? decoded.job.scope.rootId
                    : null,
                trigger: decoded.job.trigger,
                status: decoded.job.status,
                policyHash: decoded.job.policyHash ?? "none",
                inventoryWatermark: decoded.inventoryWatermark,
                requestJson: JSON.stringify(decoded.plan),
                attempt: decoded.job.attempt,
                createdAt: decoded.job.createdAt,
                updatedAt: decoded.job.updatedAt,
                nextAttemptAt: decoded.job.retryAt ?? null,
                completedAt: decoded.job.completedAt ?? null,
                lastErrorJson: JSON.stringify(decoded.job.blockers),
              })
              .onConflictDoNothing({
                target: outerRetentionJobs.idempotencyKey,
              })
            const existing = yield* db
              .select({ jobId: outerRetentionJobs.jobId })
              .from(outerRetentionJobs)
              .where(
                eq(outerRetentionJobs.idempotencyKey, decoded.idempotencyKey),
              )
              .get()
            if (!existing) {
              return yield* Effect.fail(
                new RetentionPersistenceError({
                  operation: "enqueueJob",
                  code: "retention_job_not_persisted",
                  message: "Retention job was not persisted.",
                }),
              )
            }
            return yield* requireJob(existing.jobId)
          }),
        ),
      getJob: (jobId) => boundary("getJob", getJobRaw(jobId)),
      listSpaceJobs: (spaceId) =>
        boundary(
          "listSpaceJobs",
          Effect.gen(function* () {
            const rows = yield* db
              .select()
              .from(outerRetentionJobs)
              .where(eq(outerRetentionJobs.spaceId, spaceId))
              .orderBy(asc(outerRetentionJobs.createdAt))
              .all()
            return yield* Effect.forEach(rows, rowToJob)
          }),
        ),
      listResumableJobs: (now) =>
        boundary(
          "listResumableJobs",
          Effect.gen(function* () {
            const rows = yield* db
              .select()
              .from(outerRetentionJobs)
              .where(
                or(
                  inArray(outerRetentionJobs.status, [
                    "queued",
                    "rechecking",
                    "deleting",
                  ]),
                  and(
                    eq(outerRetentionJobs.status, "retrying"),
                    lte(outerRetentionJobs.nextAttemptAt, now),
                  ),
                ),
              )
              .orderBy(asc(outerRetentionJobs.createdAt))
              .all()
            return yield* Effect.forEach(rows, rowToJob)
          }),
        ),
      updateJob: (input) =>
        boundary(
          "updateJob",
          Effect.gen(function* () {
            const decoded = decodeUpdateJob(input, {
              onExcessProperty: "error",
            })
            yield* db
              .update(outerRetentionJobs)
              .set({
                status: decoded.status,
                attempt: decoded.attempt,
                updatedAt: decoded.updatedAt,
                nextAttemptAt: decoded.retryAt,
                completedAt: decoded.completedAt,
                lastErrorJson: JSON.stringify(decoded.blockers),
              })
              .where(eq(outerRetentionJobs.jobId, decoded.jobId))
            return yield* requireJob(decoded.jobId)
          }),
        ),
      recordParticipantReceipt: (input) =>
        boundary(
          "recordParticipantReceipt",
          db
            .insert(outerRetentionParticipantReceipts)
            .values({
              jobId: input.jobId,
              participantId: input.receipt.participantId,
              participantVersion: input.participantVersion,
              receiptJson: JSON.stringify(input.receipt),
              recordedAt: input.receipt.completedAt,
            })
            .onConflictDoNothing()
            .pipe(Effect.asVoid),
        ),
      recordDeletionReceipt: (input) =>
        boundary(
          "recordDeletionReceipt",
          db
            .insert(outerRetentionDeletionReceipts)
            .values({
              receiptId: input.receipt.receiptId,
              jobId: input.receipt.jobId,
              scopeKind: input.rootId ? "root" : "space",
              spaceId: input.spaceId,
              rootId: input.rootId ?? null,
              receiptJson: JSON.stringify(input.receipt),
              deletedAt: input.receipt.completedAt,
              expiresAt: input.receipt.expiresAt,
            })
            .onConflictDoNothing()
            .pipe(Effect.asVoid),
        ),
      listSpaceDeletionReceipts: (spaceId) =>
        boundary(
          "listSpaceDeletionReceipts",
          db
            .select({ receiptJson: outerRetentionDeletionReceipts.receiptJson })
            .from(outerRetentionDeletionReceipts)
            .where(eq(outerRetentionDeletionReceipts.spaceId, spaceId))
            .orderBy(asc(outerRetentionDeletionReceipts.deletedAt))
            .all()
            .pipe(
              Effect.map((rows) =>
                rows.map((row) => decodeDeletionReceiptJson(row.receiptJson)),
              ),
            ),
        ),
      purgeExpiredControlRecords: (now) =>
        boundary(
          "purgeExpiredControlRecords",
          Effect.gen(function* () {
            const expiredReceipts = yield* db
              .select({ jobId: outerRetentionDeletionReceipts.jobId })
              .from(outerRetentionDeletionReceipts)
              .where(lte(outerRetentionDeletionReceipts.expiresAt, now))
              .all()
            yield* db
              .delete(outerRetentionPreviews)
              .where(lte(outerRetentionPreviews.expiresAt, now))
            yield* db
              .delete(outerRetentionDeletionReceipts)
              .where(lte(outerRetentionDeletionReceipts.expiresAt, now))
            if (expiredReceipts.length > 0) {
              yield* db.delete(outerRetentionJobs).where(
                inArray(
                  outerRetentionJobs.jobId,
                  expiredReceipts.map((receipt) => receipt.jobId),
                ),
              )
            }
          }),
        ),
    })
  }),
)
