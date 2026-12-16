import { PersonAddressedInteractionRecordSchema } from "@outer/gate/contracts/person-addressed-interaction"
import type { StoredTask } from "#outer/task/persistence/task-attempts"
import type { TaskRecord } from "@outer/gate/contracts/task"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import type { TaskPersonExecutor } from "@outer/gate/contracts/task-execution"
import {
  and,
  asc,
  eq,
  gt,
  gte,
  inArray,
  lte,
  ne,
  or,
  type SQL,
  sql,
} from "drizzle-orm"
import { Effect, Option, Schema } from "effect"
import { outerRequestTaskProjection } from "#outer/database/task-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { heldByOf, shownByOf } from "#outer/task/core/held-asks"
import { readJournalContent } from "#outer/journal/content"
import { journalPersistence, journalRefusal } from "#outer/journal/entry"
import {
  requestLetsItsFilesGo,
  stageFilesOfRequest,
} from "#outer/retention/closed-request-files"

export function requestPersonOf(
  task: Pick<TaskRecord, "external" | "executor">,
): Option.Option<TaskPersonExecutor["person"]> {
  if (task.external?.kind !== "request") return Option.none()
  if (task.external.reviewer !== undefined)
    return Option.some(task.external.reviewer.person)
  return task.executor?.kind === "person"
    ? Option.some(task.executor.person)
    : Option.none()
}

const REQUEST_DEFAULT_EXPIRY_MILLIS = 86_400_000

const RequestExpirySchema = Schema.Struct({
  expiresAt: Schema.optional(Schema.String),
  metadata: Schema.optional(
    Schema.Struct({ expiresAt: Schema.optional(Schema.String) }),
  ),
})

export function requestExpiresAt(record: {
  readonly payload: unknown
  readonly createdAt: string
}) {
  const expiry = Option.getOrUndefined(
    Schema.decodeUnknownOption(RequestExpirySchema)(record.payload),
  )
  return (
    expiry?.expiresAt ??
    expiry?.metadata?.expiresAt ??
    new Date(
      Date.parse(record.createdAt) + REQUEST_DEFAULT_EXPIRY_MILLIS,
    ).toISOString()
  )
}

const spanOf = (count: number, unit: string) =>
  `${count} ${unit}${count === 1 ? "" : "s"}`

export function requestWaitSpan(millis: number) {
  const seconds = Math.max(1, Math.round(millis / 1000))
  if (seconds < 60) return spanOf(seconds, "second")
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return spanOf(minutes, "minute")
  const hours = Math.round(minutes / 60)
  if (hours < 48) return spanOf(hours, "hour")
  return spanOf(Math.round(hours / 24), "day")
}

const EXPIRED_REQUEST_RESPONSE_JSON = canonicalJson({ outcome: "expired" })

export const answeredOrExpiredRequests = or(
  eq(outerRequestTaskProjection.status, "resolved"),
  and(
    eq(outerRequestTaskProjection.status, "expired"),
    eq(outerRequestTaskProjection.responseJson, EXPIRED_REQUEST_RESPONSE_JSON),
  ),
)

export function requestAnswerAwaitsDomain(
  task: Pick<TaskRecord, "external" | "settlement">,
) {
  const result = task.settlement?.externalResult
  return (
    task.external?.kind === "request" &&
    task.external.appliedByDomain &&
    task.settlement?.lifecycle === "terminal" &&
    result?.kind === "request" &&
    (result.outcome === "answered" || result.outcome === "skipped") &&
    result.applied === undefined
  )
}

function externalTaskDueAt(task: Pick<TaskRecord, "external" | "settlement">) {
  if (requestAnswerAwaitsDomain(task))
    return task.settlement?.recordedAt ?? null
  if (task.settlement?.lifecycle === "terminal") return null
  return task.external?.expiresAt ?? null
}

export function taskBaseDueAt(
  task: Pick<TaskRecord, "external" | "settlement" | "dependsOn" | "updatedAt">,
  now = task.updatedAt,
) {
  const external = externalTaskDueAt(task)
  if (external !== null || task.settlement?.lifecycle === "terminal")
    return external
  return (
    task.dependsOn
      .flatMap((dependency) =>
        dependency.deadline !== undefined && dependency.deadline > now
          ? [dependency.deadline]
          : [],
      )
      .toSorted()[0] ?? null
  )
}

export function taskScheduleDueAt(
  task: Pick<TaskRecord, "settlement" | "triggers">,
) {
  if (task.settlement?.lifecycle === "terminal") return null
  return (
    (task.triggers ?? [])
      .flatMap((trigger) => [
        ...(typeof trigger.nextAt === "string" ? [trigger.nextAt] : []),
        ...(trigger.expiresAt === undefined ? [] : [trigger.expiresAt]),
      ])
      .toSorted()[0] ?? null
  )
}

export function taskClockDueAt(
  task: Pick<
    TaskRecord,
    "external" | "settlement" | "dependsOn" | "updatedAt" | "triggers"
  >,
  now = task.updatedAt,
) {
  return (
    [taskBaseDueAt(task, now), taskScheduleDueAt(task)]
      .flatMap((at) => (at === null ? [] : [at]))
      .toSorted()[0] ?? null
  )
}

export const REQUEST_RECOVERY_PAGE = 128
export const SETTLED_REQUEST_RECOVERY_MILLIS = 7 * 24 * 60 * 60 * 1_000

function requestsBelowRoots(
  database: SqliteGatewayDatabaseService,
  after: string,
  where: SQL | undefined,
) {
  return database.db
    .select({ requestTaskId: outerRequestTaskProjection.requestTaskId })
    .from(outerRequestTaskProjection)
    .where(
      and(
        ne(
          outerRequestTaskProjection.taskId,
          outerRequestTaskProjection.rootId,
        ),
        gt(outerRequestTaskProjection.requestTaskId, after),
        where,
      ),
    )
    .orderBy(asc(outerRequestTaskProjection.requestTaskId))
    .limit(REQUEST_RECOVERY_PAGE)
    .all()
    .pipe(Effect.map((rows) => rows.map((row) => row.requestTaskId)))
}

const ApprovedPermissionPayloadSchema = Schema.fromJsonString(
  Schema.Struct({
    permission: Schema.String,
    patterns: Schema.Array(Schema.String),
    metadata: Schema.optional(
      Schema.Struct({
        placeId: Schema.optional(Schema.String),
        placeComputer: Schema.optional(Schema.String),
      }),
    ),
  }),
)

const ResolvedPermissionResponseSchema = Schema.fromJsonString(
  Schema.Struct({
    optionId: Schema.optional(Schema.String),
  }),
)

const McpCallPatternSchema = Schema.fromJsonString(
  Schema.Struct({
    serverId: Schema.String,
    operation: Schema.String,
    scope: Schema.optional(Schema.String),
  }),
)

export function taskApprovalKey(permission: string, pattern: string) {
  if (permission !== "mcp" && permission !== "tool") return pattern
  return Option.match(
    Schema.decodeUnknownOption(McpCallPatternSchema)(pattern),
    {
      onNone: () => pattern,
      onSome: (call) =>
        canonicalJson(
          call.scope === undefined
            ? { serverId: call.serverId, operation: call.operation }
            : {
                serverId: call.serverId,
                operation: call.operation,
                scope: call.scope,
              },
        ),
    },
  )
}

function taskLineage(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskId: string
  readonly spaceId?: string | undefined
  readonly rootId?: string | undefined
  readonly personId?: string | undefined
}) {
  return Effect.gen(function* () {
    const taskIds: Array<string> = []
    const seen = new Set<string>()
    let spaceId = input.spaceId
    let rootId = input.rootId
    let personId = input.personId
    let current: string | undefined = input.taskId
    while (current !== undefined && !seen.has(current)) {
      seen.add(current)
      const rows: ReadonlyArray<{
        readonly taskId: string
        readonly parentId: string | null
        readonly spaceId: string
        readonly rootId: string
        readonly personId: string
      }> = yield* input.database.db
        .select({
          taskId: taskRows.taskId,
          parentId: taskRows.parentId,
          spaceId: taskRows.spaceId,
          rootId: taskRows.rootId,
          personId: taskRows.personId,
        })
        .from(taskRows)
        .where(eq(taskRows.taskId, current))
        .all()
      const row = rows[0]
      if (row === undefined) {
        if (taskIds.length === 0) taskIds.push(current)
        break
      }
      spaceId ??= row.spaceId
      rootId ??= row.rootId
      personId ??= row.personId
      if (
        row.spaceId !== spaceId ||
        row.rootId !== rootId ||
        row.personId !== personId
      )
        break
      taskIds.push(row.taskId)
      current = row.parentId ?? undefined
    }
    return { taskIds, spaceId, rootId, personId }
  })
}

export function approvedForTask(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskId: string
  readonly placeId: string
  readonly computerId?: string | undefined
  readonly spaceId?: string | undefined
  readonly rootId?: string | undefined
  readonly personId?: string | undefined
  readonly permission: string
  readonly patterns: ReadonlyArray<string>
}) {
  if (input.patterns.length === 0) return Effect.succeed(false)
  return Effect.gen(function* () {
    const lineage = yield* taskLineage(input)
    if (lineage.taskIds.length === 0) return false
    const depthOfTask = new Map(lineage.taskIds.map((id, index) => [id, index]))
    const filters: Array<SQL> = [
      inArray(outerRequestTaskProjection.taskId, lineage.taskIds),
      eq(outerRequestTaskProjection.kind, "permission"),
      eq(outerRequestTaskProjection.status, "resolved"),
      sql`json_extract(${outerRequestTaskProjection.responseJson}, '$.optionId') IN ('approve_task', 'deny', 'reject')`,
    ]
    if (lineage.spaceId !== undefined)
      filters.push(eq(outerRequestTaskProjection.spaceId, lineage.spaceId))
    if (lineage.rootId !== undefined)
      filters.push(eq(outerRequestTaskProjection.rootId, lineage.rootId))
    if (lineage.personId !== undefined)
      filters.push(eq(outerRequestTaskProjection.personId, lineage.personId))
    const rows = yield* input.database.db
      .select({
        taskId: outerRequestTaskProjection.taskId,
        requestTaskId: outerRequestTaskProjection.requestTaskId,
        payloadJson: outerRequestTaskProjection.payloadJson,
        responseJson: outerRequestTaskProjection.responseJson,
        createdAt: outerRequestTaskProjection.createdAt,
        updatedAt: outerRequestTaskProjection.updatedAt,
      })
      .from(outerRequestTaskProjection)
      .where(and(...filters))
      .orderBy(
        asc(outerRequestTaskProjection.updatedAt),
        asc(outerRequestTaskProjection.createdAt),
        asc(outerRequestTaskProjection.requestTaskId),
      )
      .all()
    const sorted = [...rows].sort((left, right) => {
      if (left.updatedAt !== right.updatedAt)
        return left.updatedAt < right.updatedAt ? -1 : 1
      const leftDepth = depthOfTask.get(left.taskId) ?? Number.MAX_SAFE_INTEGER
      const rightDepth =
        depthOfTask.get(right.taskId) ?? Number.MAX_SAFE_INTEGER
      if (leftDepth !== rightDepth) return rightDepth - leftDepth
      if (left.createdAt !== right.createdAt)
        return left.createdAt < right.createdAt ? -1 : 1
      return left.requestTaskId < right.requestTaskId
        ? -1
        : left.requestTaskId > right.requestTaskId
          ? 1
          : 0
    })
    const approved = new Set<string>()
    for (const row of sorted) {
      const payload = Schema.decodeUnknownOption(
        ApprovedPermissionPayloadSchema,
      )(row.payloadJson)
      const response = Schema.decodeUnknownOption(
        ResolvedPermissionResponseSchema,
      )(row.responseJson ?? "")
      if (Option.isNone(payload) || Option.isNone(response)) continue
      const optionId = response.value.optionId
      if (
        optionId !== "approve_task" &&
        optionId !== "deny" &&
        optionId !== "reject"
      )
        continue
      const data = payload.value
      if (data.permission !== input.permission) continue
      const sameTask = row.taskId === input.taskId
      const placeMatches = sameTask
        ? (data.metadata?.placeId ?? input.placeId) === input.placeId
        : data.metadata?.placeId === input.placeId
      if (!placeMatches) continue
      const computerMatches =
        input.computerId === undefined ||
        (sameTask
          ? (data.metadata?.placeComputer ?? input.computerId) ===
            input.computerId
          : data.metadata?.placeComputer === input.computerId)
      if (!computerMatches) continue
      if (optionId === "approve_task") {
        for (const pattern of data.patterns)
          approved.add(taskApprovalKey(input.permission, pattern))
      } else {
        for (const pattern of data.patterns)
          approved.delete(taskApprovalKey(input.permission, pattern))
      }
    }
    return input.patterns.every((pattern) =>
      approved.has(taskApprovalKey(input.permission, pattern)),
    )
  })
}

export function settledRequestsBelowRoots(
  database: SqliteGatewayDatabaseService,
  input: {
    readonly since: string
    readonly through: string
    readonly after: string
  },
) {
  return requestsBelowRoots(
    database,
    input.after,
    and(
      ne(outerRequestTaskProjection.status, "pending"),
      gte(outerRequestTaskProjection.updatedAt, input.since),
      lte(outerRequestTaskProjection.updatedAt, input.through),
    ),
  )
}

export function waitingCardsBelowRoots(
  database: SqliteGatewayDatabaseService,
  after: string,
) {
  return requestsBelowRoots(
    database,
    after,
    and(
      eq(outerRequestTaskProjection.status, "pending"),
      sql`coalesce(json_extract(${outerRequestTaskProjection.payloadJson}, '$.ask.to'), '') <> 'parent'`,
    ),
  )
}

export function requestRecordOf(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly task: StoredTask
}) {
  return Effect.gen(function* () {
    const request = input.task.external
    if (request?.kind !== "request") return null
    const result = input.task.settlement?.externalResult
    const resultRef = result?.bodyRef
    const content = yield* readJournalContent({
      database: input.database,
      digests: [request.bodyRef, ...(resultRef ? [resultRef] : [])],
    })
    const body = content.get(request.bodyRef)
    if (body === undefined) return null
    const record = yield* Schema.decodeUnknownEffect(
      PersonAddressedInteractionRecordSchema,
    )(body).pipe(
      Effect.mapError((cause) =>
        journalRefusal(
          "invalid_entry",
          "The request Task's body is not an interaction.",
          cause,
        ),
      ),
    )
    if (
      record.id !== request.requestId ||
      record.taskId !== request.askingTaskId ||
      record.attemptId !== request.askingAttemptId ||
      record.rootId !== input.task.rootRef.taskId
    )
      return yield* Effect.fail(
        journalRefusal(
          "invalid_entry",
          "The request body must name its Task's asking Attempt and root Task.",
        ),
      )
    const response = resultRef
      ? content.get(resultRef)
      : result === undefined
        ? null
        : { outcome: result.outcome }
    if (resultRef && response === undefined) return null
    const decodedResponse =
      response === null
        ? null
        : yield* Schema.decodeUnknownEffect(
            Schema.Record(Schema.String, Schema.Unknown),
          )(response).pipe(
            Effect.mapError((cause) =>
              journalRefusal(
                "invalid_entry",
                "The request Task's result is not an answer.",
                cause,
              ),
            ),
          )
    return {
      ...record,
      status:
        result?.kind !== "request"
          ? ("pending" as const)
          : result.outcome === "answered" || result.outcome === "skipped"
            ? ("resolved" as const)
            : ("expired" as const),
      response: decodedResponse,
      updatedAt: input.task.settlement?.recordedAt ?? record.updatedAt,
    }
  })
}

export function projectRequestTask(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly task: StoredTask
  readonly spaceId: string
  readonly rebuilding?: boolean | undefined
}) {
  return Effect.gen(function* () {
    if (
      input.task.external?.kind !== "request" ||
      input.task.external.reviewer !== undefined ||
      input.task.executor?.kind !== "person"
    ) {
      if (input.rebuilding)
        yield* input.database.db
          .delete(outerRequestTaskProjection)
          .where(
            eq(outerRequestTaskProjection.requestTaskId, input.task.taskId),
          )
          .run()
          .pipe(
            Effect.mapError(
              journalPersistence(
                "The superseded request view could not be cleared.",
              ),
            ),
          )
      return false
    }
    const record = yield* requestRecordOf(input)
    if (record === null) return false
    const row = {
      requestTaskId: input.task.taskId,
      interactionId: record.id,
      addressingJson: canonicalJson(record.addressing),
      rootId: record.rootId,
      taskId: record.taskId,
      attemptId: record.attemptId,
      personId: record.personId,
      spaceId: input.spaceId,
      kind: record.kind,
      status: record.status,
      payloadJson: canonicalJson(record.payload),
      responseJson:
        record.response === null ? null : canonicalJson(record.response),
      heldByTaskId: heldByOf(input.task.metadata)?.taskId ?? null,
      shownAt: shownByOf(input.task.metadata)?.at ?? null,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    }
    const lettingGo = requestLetsItsFilesGo(record)
    const earlier = lettingGo
      ? yield* input.database.db
          .select({ status: outerRequestTaskProjection.status })
          .from(outerRequestTaskProjection)
          .where(
            eq(outerRequestTaskProjection.requestTaskId, row.requestTaskId),
          )
          .get()
          .pipe(
            Effect.mapError(
              journalPersistence(
                "The request Task's interaction view could not be read.",
              ),
            ),
          )
      : undefined
    yield* input.database.db
      .insert(outerRequestTaskProjection)
      .values(row)
      .onConflictDoUpdate({
        target: outerRequestTaskProjection.requestTaskId,
        set: row,
      })
      .run()
      .pipe(
        Effect.mapError(
          journalPersistence(
            "The request Task's interaction view could not be rebuilt.",
          ),
        ),
      )
    if (lettingGo && (earlier === undefined || earlier.status === "pending"))
      yield* stageFilesOfRequest({
        database: input.database,
        payload: record.payload,
      }).pipe(
        Effect.mapError(
          journalPersistence(
            "The closed request's files could not be staged for collection.",
          ),
        ),
      )
    return true
  })
}
