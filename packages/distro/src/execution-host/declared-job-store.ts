import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import {
  PhysicalExecutionReceiptSchema,
  type PhysicalExecutionReceipt,
} from "@outer/gate/contracts/execution-host"
import { leadDigest } from "@outer/gate/contracts/lead"
import {
  type OwnerPrincipalRef,
  ownerPrincipalRefsEqual,
} from "@outer/gate/contracts/owner-principal"
import {
  DeclaredJobReceiptSchema,
  DeclaredJobRequestSchema,
  jobRequestDigestV1,
  type DeclaredJobReceipt,
  type DeclaredJobRequest,
  type JobReceiptLookup,
  type SpaceResourceFailure,
  type StagedFolderFile,
} from "@outer/gate/contracts/space-resources"
import {
  JobFileAccessSchema,
  JobResultSchema,
  jobResultMatches,
  type JobResult,
} from "@outer/gate/contracts/space-resources/job-peer"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import {
  and,
  desc,
  eq,
  gt,
  inArray,
  like,
  isNotNull,
  isNull,
  or,
  type SQL,
  sql,
} from "drizzle-orm"
import { Clock, Effect, Schema } from "effect"
import { outerDeclaredJobs as jobs } from "#outer/database/joined-place-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"

type Side = "worker" | "holder"
type Access = Schema.Schema.Type<typeof JobFileAccessSchema>
export type RecordedJob = {
  readonly side: Side
  readonly request: DeclaredJobRequest
  readonly access: Access
  readonly receipt: DeclaredJobReceipt | null
  readonly physical: PhysicalExecutionReceipt | null
  readonly canceled: boolean
  readonly commandResult: JobResult | null
  readonly startEntry?: string | undefined
  readonly actorId?: string | undefined
  readonly startedAt?: number | undefined
}

export function jobFailure(
  code: SpaceResourceFailure["code"],
  message: string,
): SpaceResourceFailure {
  const _tag = "SpaceResourceFailure"
  switch (code) {
    case "invalid_request":
      return { _tag, code, message, next: "correct" }
    case "unavailable":
      return { _tag, code, message, next: "wait" }
    case "stale_revision":
      return { _tag, code, message, next: "refresh" }
    case "conflict":
    case "needs_review":
      return { _tag, code, message, next: "reconcile" }
    case "interrupted":
      return { _tag, code, message, next: "resume" }
    default:
      return { _tag, code, message, next: "stop" }
  }
}

const missing = () =>
  jobFailure("not_found", "This job is unavailable to this Task.")
const changed = () =>
  jobFailure(
    "identity_mismatch",
    "The recorded job has different input, authority or placement.",
  )
const unreadable = () =>
  jobFailure(
    "needs_review",
    "The original job record cannot be confirmed. Review it before retrying.",
  )
const stale = () =>
  jobFailure(
    "interrupted",
    "The job changed while it was being reconciled. Query its receipt again.",
  )
const storedPrincipal = (principal: OwnerPrincipalRef) => ({
  principalKind: principal.kind,
  principalId:
    principal.kind === "context_identity"
      ? principal.contextIdentityId
      : principal.collectiveContextId,
})

const operation = (
  request: Pick<DeclaredJobRequest, "principal" | "attempt" | "spaceId">,
) => {
  const { taskId, attemptId, operationId } = request.attempt.operationRef
  return {
    ...storedPrincipal(request.principal),
    spaceId: request.spaceId,
    taskId,
    attemptId,
    operationId,
  }
}
const location = (
  request: Pick<DeclaredJobRequest, "executor" | "attempt">,
) => ({
  origin: request.attempt.taskSeat.holderComputer.computerId,
  executor: request.executor.computerId,
  placeId: request.executor.placeId,
})
export function jobLookup(
  request: DeclaredJobRequest,
): Extract<JobReceiptLookup, { kind: "origin" }> {
  const { principal, spaceId, attempt, executor } = request
  const { principalKind, principalId, ...scope } = operation(request)
  const receiptScope =
    principalKind === "context_identity"
      ? { ...scope, personId: principalId }
      : { ...scope, collectiveContextId: principalId }
  return {
    kind: "origin",
    principal,
    spaceId,
    attempt,
    executor,
    requestDigest: jobRequestDigestV1(request),
    receiptId: leadDigest(
      canonicalJson(["outer.job-receipt.v1", receiptScope, location(request)]),
    ),
  }
}
const decodeRequest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(DeclaredJobRequestSchema),
  { onExcessProperty: "error" },
)
const decodeAccess = Schema.decodeUnknownEffect(
  Schema.fromJsonString(JobFileAccessSchema),
  { onExcessProperty: "error" },
)
const decodeReceipt = Schema.decodeUnknownEffect(
  Schema.fromJsonString(DeclaredJobReceiptSchema),
  { onExcessProperty: "error" },
)
const decodeCommandResult = Schema.decodeUnknownEffect(
  Schema.fromJsonString(JobResultSchema),
  { onExcessProperty: "error" },
)
const decodePhysical = Schema.decodeUnknownEffect(
  Schema.fromJsonString(PhysicalExecutionReceiptSchema),
  { onExcessProperty: "error" },
)

function sameIdentity(
  request: DeclaredJobRequest,
  other: JobReceiptLookup | DeclaredJobReceipt,
) {
  const lookup = jobLookup(request)
  return (
    lookup.receiptId === other.receiptId &&
    lookup.requestDigest === other.requestDigest &&
    ownerPrincipalRefsEqual(request.principal, other.principal) &&
    request.spaceId === other.spaceId &&
    canonicalJson(request.attempt) === canonicalJson(other.attempt) &&
    canonicalJson(request.executor) === canonicalJson(other.executor)
  )
}

function readJob(
  side: Side,
  key: Pick<typeof jobs.$inferSelect, keyof ReturnType<typeof operation>>,
) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const row = yield* database.db
      .select()
      .from(jobs)
      .where(
        and(
          eq(jobs.side, side),
          eq(jobs.principalKind, key.principalKind),
          eq(jobs.principalId, key.principalId),
          eq(jobs.spaceId, key.spaceId),
          eq(jobs.taskId, key.taskId),
          eq(jobs.attemptId, key.attemptId),
          eq(jobs.operationId, key.operationId),
        ),
      )
      .get()
      .pipe(Effect.mapError(unreadable))
    if (row === undefined) return null
    const request = yield* decodeRequest(row.requestJson).pipe(
      Effect.mapError(unreadable),
    )
    const access = yield* decodeAccess(row.accessJson).pipe(
      Effect.mapError(unreadable),
    )
    const receipt =
      row.receiptJson === null
        ? null
        : yield* decodeReceipt(row.receiptJson).pipe(
            Effect.mapError(unreadable),
          )
    const commandResult =
      row.commandResultJson === null
        ? null
        : yield* decodeCommandResult(row.commandResultJson).pipe(
            Effect.mapError(unreadable),
          )
    if (
      commandResult &&
      (!receipt ||
        (receipt.outcome.state !== "completed" &&
          receipt.outcome.state !== "failed") ||
        !jobResultMatches(
          request.job.workload,
          commandResult,
          receipt.outcome.state === "completed",
        ))
    )
      return yield* Effect.fail(unreadable())
    const physical =
      row.physicalJson === null
        ? null
        : yield* decodePhysical(row.physicalJson).pipe(
            Effect.mapError(unreadable),
          )
    const lookup = jobLookup(request)
    if (
      row.id !== lookup.receiptId ||
      row.requestDigest !== lookup.requestDigest ||
      canonicalJson(operation(request)) !== canonicalJson(key) ||
      row.origin !== location(request).origin ||
      row.placeId !== request.executor.placeId ||
      row.executor !== request.executor.computerId ||
      (receipt?.revision ?? 0) !== row.revision ||
      (receipt !== null && !sameIdentity(request, receipt)) ||
      (physical !== null &&
        (physical.executionIdentity.identityClass !== "task" ||
          physical.executionIdentity.taskId !== key.taskId ||
          physical.executionIdentity.attemptId !== key.attemptId))
    )
      return yield* Effect.fail(unreadable())
    return {
      side,
      request,
      access,
      receipt,
      physical,
      canceled: row.canceledAt !== null,
      startEntry: row.startEntry ?? undefined,
      actorId: row.actorId ?? undefined,
      startedAt: row.startedAt ?? undefined,
      commandResult,
    } satisfies RecordedJob
  })
}

type JobScope = {
  readonly side: Side
  readonly spaceId: string
  readonly taskId: string
}
type JobSearch = JobScope & {
  readonly principal: OwnerPrincipalRef
  readonly identity: { receiptId: string } | { operationId: string }
}

export function findJob(input: JobSearch) {
  const principal = storedPrincipal(input.principal)
  return findRecorded(
    input,
    eq(jobs.principalKind, principal.principalKind),
    eq(jobs.principalId, principal.principalId),
    "receiptId" in input.identity
      ? eq(jobs.id, input.identity.receiptId)
      : eq(jobs.operationId, input.identity.operationId),
  )
}

export function findWorkerAssignment(input: {
  readonly spaceId: string
  readonly taskId: string
  readonly receiptId: string
}) {
  return findRecorded(
    { ...input, side: "worker" },
    eq(jobs.id, input.receiptId),
  )
}

function findRecorded(input: JobScope, ...identity: [SQL, ...SQL[]]) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const rows = yield* database.db
      .select({
        principalId: jobs.principalId,
        principalKind: jobs.principalKind,
        spaceId: jobs.spaceId,
        taskId: jobs.taskId,
        attemptId: jobs.attemptId,
        operationId: jobs.operationId,
      })
      .from(jobs)
      .where(
        and(
          eq(jobs.side, input.side),
          eq(jobs.spaceId, input.spaceId),
          eq(jobs.taskId, input.taskId),
          ...identity,
        ),
      )
      .limit(2)
      .all()
      .pipe(Effect.mapError(unreadable))
    if (rows.length > 1) return yield* Effect.fail(unreadable())
    if (!rows[0]) return null
    return yield* readJob(input.side, rows[0])
  })
}

export function originalJob(side: Side, lookup: JobReceiptLookup) {
  return Effect.gen(function* () {
    const recorded = yield* readJob(side, operation(lookup))
    if (recorded === null || !sameIdentity(recorded.request, lookup))
      return yield* Effect.fail(missing())
    return recorded
  })
}

export function rememberJob(
  input: (
    | {
        readonly side: "worker"
        readonly receipt: DeclaredJobReceipt
      }
    | {
        readonly side: "holder"
        readonly receipt?: never
        readonly startEntry: string
        readonly startedAt: number
        readonly actorId: string
      }
  ) & {
    readonly request: DeclaredJobRequest
    readonly access: Access
  },
) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const { side, request, access, receipt } = input
    const key = operation(request)
    if (
      !key.principalId ||
      (receipt !== undefined &&
        (!sameIdentity(request, receipt) ||
          receipt.revision !== 1 ||
          !["admitted", "failed", "needs_review"].includes(
            receipt.outcome.state,
          )))
    )
      return yield* Effect.fail(changed())
    const lookup = jobLookup(request)
    const now = yield* Clock.currentTimeMillis
    return yield* withSqliteTransaction(
      Effect.gen(function* () {
        const written = yield* database.db
          .insert(jobs)
          .values({
            side,
            id: lookup.receiptId,
            ...key,
            ...location(request),
            requestDigest: lookup.requestDigest,
            requestJson: canonicalJson(request),
            accessJson: canonicalJson(access),
            ...(input.side === "holder"
              ? {
                  startEntry: input.startEntry,
                  startedAt: input.startedAt,
                  actorId: input.actorId,
                }
              : {}),
            state: receipt?.outcome.state ?? "starting",
            updatedAt: now,
            receiptJson: receipt ? canonicalJson(receipt) : null,
            revision: receipt?.revision ?? 0,
          })
          .onConflictDoNothing()
          .returning({ id: jobs.id })
          .get()
          .pipe(Effect.mapError(unreadable))
        if (!written && input.side === "holder") {
          yield* database.db
            .update(jobs)
            .set({
              startEntry: input.startEntry,
              actorId: input.actorId,
              startedAt: input.startedAt,
            })
            .where(
              and(
                eq(jobs.id, lookup.receiptId),
                eq(jobs.side, "holder"),
                eq(jobs.requestDigest, lookup.requestDigest),
                isNull(jobs.startEntry),
              ),
            )
            .pipe(Effect.mapError(unreadable))
        }
        const found = yield* readJob(side, key)
        if (
          !found ||
          canonicalJson(access) !== canonicalJson(found.access) ||
          canonicalJson(request) !== canonicalJson(found.request)
        )
          return yield* Effect.fail(changed())
        return { ...found, fresh: written !== undefined }
      }),
      database,
    ).pipe(
      Effect.mapError((failure) =>
        failure._tag === "SpaceResourceFailure" ? failure : unreadable(),
      ),
    )
  })
}

function follows(before: DeclaredJobReceipt, after: DeclaredJobReceipt) {
  if (
    after.reservationId !== before.reservationId ||
    after.revision <= before.revision
  )
    return false
  switch (before.outcome.state) {
    case "admitted":
      return after.outcome.state !== "admitted"
    case "running":
      return (
        after.outcome.state !== "admitted" &&
        (after.outcome.state !== "running" ||
          !before.outcome.independent ||
          after.outcome.independent)
      )
    case "cancel_pending":
      return ["canceled", "needs_review", "completed", "failed"].includes(
        after.outcome.state,
      )
    default:
      return false
  }
}

export function recordJobReceipt(
  record: RecordedJob,
  next: DeclaredJobReceipt,
  physical?: PhysicalExecutionReceipt,
  commandResult?: JobResult,
) {
  return Effect.gen(function* () {
    const receipt = yield* Schema.decodeUnknownEffect(
      DeclaredJobReceiptSchema,
      { onExcessProperty: "error" },
    )(next).pipe(Effect.mapError(changed))
    const prior = record.receipt
    if (!sameIdentity(record.request, receipt))
      return yield* Effect.fail(changed())
    if (
      commandResult &&
      (!(physical ?? record.physical) ||
        (receipt.outcome.state !== "completed" &&
          receipt.outcome.state !== "failed") ||
        !jobResultMatches(
          record.request.job.workload,
          commandResult,
          receipt.outcome.state === "completed",
        ))
    )
      return yield* Effect.fail(changed())
    const commandResultJson = commandResult
      ? canonicalJson(commandResult)
      : undefined
    if (commandResultJson)
      yield* decodeCommandResult(commandResultJson).pipe(
        Effect.mapError(changed),
      )
    if (prior && canonicalJson(receipt) === canonicalJson(prior)) {
      if (
        commandResultJson &&
        canonicalJson(record.commandResult) !== commandResultJson
      )
        return yield* Effect.fail(changed())
      return record
    }
    if (prior && !follows(prior, receipt)) return yield* Effect.fail(stale())
    if (
      physical &&
      record.physical &&
      canonicalJson(record.physical) !== canonicalJson(physical)
    )
      return yield* Effect.fail(changed())
    if (
      record.side === "worker" &&
      receipt.revision !== (prior?.revision ?? 0) + 1
    )
      return yield* Effect.fail(stale())
    const now = yield* Clock.currentTimeMillis
    const database = yield* SqliteGatewayDatabase
    const canceled =
      receipt.outcome.state === "cancel_pending" ||
      receipt.outcome.state === "canceled"
    const saved = yield* database.db
      .update(jobs)
      .set({
        receiptJson: canonicalJson(receipt),
        state: receipt.outcome.state,
        commandResultJson,
        revision: receipt.revision,
        updatedAt: now,
        physicalJson: physical ? canonicalJson(physical) : undefined,
        canceledAt: canceled && !record.canceled ? now : undefined,
      })
      .where(
        and(
          eq(jobs.id, receipt.receiptId),
          eq(jobs.side, record.side),
          eq(jobs.requestDigest, receipt.requestDigest),
          eq(jobs.revision, prior?.revision ?? 0),
          record.canceled ? undefined : isNull(jobs.canceledAt),
        ),
      )
      .returning({ id: jobs.id })
      .get()
      .pipe(Effect.mapError(unreadable))
    if (saved === undefined) return yield* Effect.fail(stale())
    return {
      ...record,
      receipt,
      physical: physical ?? record.physical,
      canceled: record.canceled || canceled,
      commandResult: commandResult ?? record.commandResult,
    }
  })
}

const activeStates = ["starting", "admitted", "running", "cancel_pending"]

export function jobRunning(record: Pick<RecordedJob, "receipt">) {
  return activeStates.includes(record.receipt?.outcome.state ?? "starting")
}

export function jobTaskStatus(taskId: string, spaceId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const row = yield* database.db
      .select({ status: taskRows.status })
      .from(taskRows)
      .where(and(eq(taskRows.taskId, taskId), eq(taskRows.spaceId, spaceId)))
      .get()
      .pipe(Effect.mapError(unreadable))
    if (!row) return "unknown" as const
    return ["canceled", "failed", "succeeded"].includes(row.status)
      ? ("ended" as const)
      : ("open" as const)
  })
}

export function markJobStop(input: {
  readonly taskId: string
  readonly attemptId: string
  readonly actorId: string
  readonly receiptId: string
  readonly requestDigest: string
  readonly startEntry: string
  readonly spaceId: string
  readonly at: number
}) {
  return Effect.gen(function* () {
    const record = yield* findRecorded(
      { ...input, side: "holder" },
      eq(jobs.id, input.receiptId),
    )
    if (!record?.startEntry) return yield* Effect.fail(missing())
    if (
      record.startEntry !== input.startEntry ||
      record.actorId !== input.actorId ||
      record.request.attempt.operationRef.attemptId !== input.attemptId ||
      jobLookup(record.request).requestDigest !== input.requestDigest
    )
      return yield* Effect.fail(changed())
    if (record.canceled || !jobRunning(record)) return yield* Effect.void
    const { db } = yield* SqliteGatewayDatabase
    yield* db
      .update(jobs)
      .set({ canceledAt: input.at, updatedAt: input.at })
      .where(
        and(
          eq(jobs.id, input.receiptId),
          eq(jobs.side, "holder"),
          eq(jobs.startEntry, input.startEntry),
          isNull(jobs.canceledAt),
        ),
      )
      .pipe(Effect.mapError(unreadable))
    return yield* Effect.void
  })
}

type JobReader = {
  readonly taskId: string
  readonly spaceId: string
  readonly personId: string
}

const visibleJob = (input: JobReader) =>
  and(
    eq(jobs.side, "holder"),
    eq(jobs.taskId, input.taskId),
    eq(jobs.spaceId, input.spaceId),
    or(
      eq(jobs.actorId, input.personId),
      and(
        isNull(jobs.actorId),
        eq(jobs.principalKind, "context_identity"),
        eq(jobs.principalId, input.personId),
      ),
    ),
  )

export function listedJobs(
  input: JobReader,
  after: string | undefined,
  limit: number,
) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const keys = yield* db
      .select({ id: jobs.id, taskId: jobs.taskId, spaceId: jobs.spaceId })
      .from(jobs)
      .where(
        and(
          visibleJob(input),
          after === undefined ? undefined : gt(jobs.id, after),
        ),
      )
      .orderBy(jobs.id)
      .limit(limit)
      .pipe(Effect.mapError(unreadable))
    return yield* Effect.forEach(keys, pendingJob, { concurrency: 4 })
  })
}

export function uncertainCommand(input: JobReader, argv: readonly string[]) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const [match] = yield* db
      .select({ id: jobs.id })
      .from(jobs)
      .where(
        and(
          visibleJob(input),
          eq(jobs.state, "needs_review"),
          sql`json_extract(${jobs.requestJson}, '$.job.workload.kind') = 'command'`,
          sql`json_extract(${jobs.requestJson}, '$.job.workload.argv') = json(${canonicalJson(argv)})`,
        ),
      )
      .orderBy(desc(jobs.updatedAt), desc(jobs.id))
      .limit(1)
      .pipe(Effect.mapError(unreadable))
    return match?.id
  })
}
export function uncertainTool(input: JobReader, address: string) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const records = yield* db
      .select({ id: jobs.id, request: jobs.requestJson })
      .from(jobs)
      .where(
        and(
          visibleJob(input),
          inArray(jobs.state, ["starting", "needs_review"]),
        ),
      )
      .orderBy(desc(jobs.updatedAt), desc(jobs.id))
      .pipe(Effect.mapError(unreadable))
    for (const record of records) {
      const { job } = yield* decodeRequest(record.request).pipe(
        Effect.mapError(unreadable),
      )
      if (job.workload.kind === "tool" && job.workload.tool === address)
        return record.id
    }
    return undefined
  })
}
export function jobForStage(input: JobReader, stageId: string) {
  return findRecorded(
    { ...input, side: "holder" },
    visibleJob(input)!,
    eq(jobs.state, "completed"),
    like(jobs.receiptJson, "%" + stageId + "%"),
  )
}

export function jobReceiptsForTurn(input: JobReader) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const rows = yield* db
      .select({ id: jobs.id, state: jobs.state, stopping: jobs.canceledAt })
      .from(jobs)
      .where(
        and(
          visibleJob(input),
          or(
            isNull(jobs.state),
            inArray(jobs.state, [...activeStates, "needs_review"]),
          ),
        ),
      )
      .orderBy(
        desc(inArray(jobs.state, activeStates)),
        desc(jobs.updatedAt),
        desc(jobs.id),
      )
      .limit(9)
      .pipe(Effect.mapError(unreadable))
    if (rows.length === 0) return ""
    return [
      "This Task already started these jobs. Use work() to inspect them, wait({receiptId}) or cancel({receiptId}). Review unconfirmed effects before repeating any command.",
      ...rows
        .slice(0, 8)
        .map(
          (row) =>
            row.id +
            " (" +
            (row.stopping !== null && row.state !== "needs_review"
              ? "cancel_pending"
              : (row.state ?? "unconfirmed")) +
            ")",
        ),
      ...(rows.length > 8
        ? ["Use work() to list the remaining receipts."]
        : []),
    ].join("\n")
  })
}

export function pendingTaskJob(taskId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    return yield* database.db
      .select({ origin: jobs.origin, stopAt: jobs.canceledAt })
      .from(jobs)
      .where(
        and(
          eq(jobs.taskId, taskId),
          eq(jobs.side, "holder"),
          or(isNull(jobs.state), inArray(jobs.state, activeStates)),
        ),
      )
      .orderBy(desc(jobs.canceledAt), desc(jobs.startedAt), jobs.id)
      .limit(1)
      .get()
      .pipe(Effect.mapError(unreadable))
  })
}

export function taskHasJobs(taskId: string) {
  return pendingTaskJob(taskId).pipe(Effect.map((job) => job !== undefined))
}

export function pendingJobKeys(input: {
  readonly taskId?: string
  readonly attemptId?: string
  readonly after?: string | undefined
  readonly limit?: number
}) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const query = db
      .select({
        id: jobs.id,
        spaceId: jobs.spaceId,
        taskId: jobs.taskId,
        revision: jobs.revision,
        stopAt: jobs.canceledAt,
        taskStatus: taskRows.status,
      })
      .from(jobs)
      .leftJoin(
        taskRows,
        and(
          eq(taskRows.taskId, jobs.taskId),
          eq(taskRows.spaceId, jobs.spaceId),
        ),
      )
      .where(
        and(
          eq(jobs.side, "holder"),
          input.taskId === undefined
            ? undefined
            : eq(jobs.taskId, input.taskId),
          input.attemptId === undefined
            ? undefined
            : eq(jobs.attemptId, input.attemptId),
          input.after === undefined ? undefined : gt(jobs.id, input.after),
          or(isNull(jobs.state), inArray(jobs.state, activeStates)),
        ),
      )
      .orderBy(jobs.id)
    return yield* (
      input.limit === undefined ? query : query.limit(input.limit)
    ).pipe(Effect.mapError(unreadable))
  })
}

export function pendingJob(row: {
  readonly id: string
  readonly taskId: string
  readonly spaceId: string
}) {
  return findRecorded({ ...row, side: "holder" }, eq(jobs.id, row.id)).pipe(
    Effect.flatMap((record) =>
      record ? Effect.succeed(record) : Effect.fail(missing()),
    ),
  )
}

export function jobStopRequested(lookup: JobReceiptLookup) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const match = yield* db
      .select({ id: jobs.id })
      .from(jobs)
      .where(
        and(
          eq(jobs.side, "holder"),
          eq(jobs.id, lookup.receiptId),
          eq(jobs.taskId, lookup.attempt.operationRef.taskId),
          eq(jobs.spaceId, lookup.spaceId),
          eq(jobs.requestDigest, lookup.requestDigest),
          isNotNull(jobs.canceledAt),
        ),
      )
      .limit(1)
      .get()
      .pipe(Effect.mapError(unreadable))
    return match !== undefined
  })
}

export function forgetJobIndex() {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    yield* db
      .delete(jobs)
      .where(and(eq(jobs.side, "holder"), isNotNull(jobs.startEntry)))
      .pipe(Effect.mapError(unreadable))
  })
}

export function verifyWorkerStage(input: {
  readonly actor: ContextIdentityRef
  readonly request: DeclaredJobRequest
  readonly lookup: JobReceiptLookup
  readonly source: StagedFolderFile
}) {
  return Effect.gen(function* () {
    if (
      !ownerPrincipalRefsEqual(input.actor, input.request.principal) ||
      !sameIdentity(input.request, input.lookup)
    )
      return yield* Effect.fail(missing())
    const record = yield* originalJob("worker", input.lookup)
    const outcome = record.receipt?.outcome
    if (
      record.canceled ||
      outcome?.state !== "completed" ||
      record.physical === null ||
      !Object.values(outcome.outputs).some(
        (output) => canonicalJson(output) === canonicalJson(input.source),
      )
    )
      return yield* Effect.fail(missing())
    return yield* Effect.void
  })
}
