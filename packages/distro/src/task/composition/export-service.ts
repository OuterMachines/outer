import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import type { EvidenceRecord } from "@outer/gate/contracts/evidence"
import {
  type OwnerPrincipalRef,
  OwnerPrincipalRefSchema,
  ownerPrincipalRefsEqual,
} from "@outer/gate/contracts/owner-principal"
import {
  decodeTaskExportBundle,
  type TaskAddressRef,
  type TaskExportBundle,
  type TaskChildLink,
  type TaskEvidenceRef,
  type TaskExportSelection,
  TaskExportSelectionSchema,
  crossRootLineage,
  type TaskLineageRef,
  type TaskRecord,
  TaskSettlementSchema,
  type TaskSummary,
  type TaskView,
} from "@outer/gate/contracts/task"
import { and, eq, inArray, type SQL, sql } from "drizzle-orm"
import { Effect, Context as EffectContext, Layer, Option, Schema } from "effect"
import { outerJournalContent, outerRecords } from "#outer/lead/records-schema"
import { conversationTurnKind } from "#outer/conversation/conversation-kinds"
import { journalScopeIdentityId, journalSpaceScope } from "#outer/journal/entry"
import { cachedTaskPlace } from "#outer/task/persistence/task-space"
import { messageFromUnknown } from "#outer/shared/message-from-unknown"
import { taskEvidenceRefFromRecord } from "#outer/evidence/refs"
import { taskEvidenceOf } from "#outer/task/outputs/task-evidence"
import { TaskQueryService } from "#outer/task/queries/service"
import type { TaskShellError } from "#outer/task/errors"
import { AS_WRITTEN_FIELD } from "#outer/journal/as-written"

const TaskExportInputSchema = Schema.Struct({
  taskId: Schema.Trim.check(Schema.isMinLength(1)),
  ownerPrincipal: OwnerPrincipalRefSchema,
  selection: Schema.optional(TaskExportSelectionSchema),
  exportedAt: Schema.optional(Schema.Trim.check(Schema.isMinLength(1))),
  exportedBy: Schema.optional(Schema.Trim.check(Schema.isMinLength(1))),
})
export type TaskExportInput = Schema.Schema.Type<typeof TaskExportInputSchema>

const exportedTaskSettlement = Schema.decodeUnknownSync(TaskSettlementSchema)

const TaskExportServiceErrorSchema = Schema.Struct({
  _tag: Schema.Literal("TaskExportServiceError"),
  code: Schema.Literals([
    "task_export_input_invalid",
    "task_export_task_not_found",
    "task_export_owner_binding_invalid",
    "task_export_owner_mismatch",
    "task_export_too_large",
    "task_export_failed",
  ]),
  message: Schema.String,
  data: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
})
export type TaskExportServiceError = Schema.Schema.Type<
  typeof TaskExportServiceErrorSchema
>

export type OuterTaskExportAuthorityServiceApi = {
  readonly filterEvidenceRefs: (input: {
    readonly evidenceRecords: ReadonlyArray<EvidenceRecord>
    readonly evidenceRefs: ReadonlyArray<TaskEvidenceRef>
    readonly selection: TaskExportSelection
    readonly task: TaskView
  }) => Effect.Effect<ReadonlyArray<TaskEvidenceRef>, TaskShellError>
}

export class OuterTaskExportAuthorityService extends EffectContext.Service<
  OuterTaskExportAuthorityService,
  OuterTaskExportAuthorityServiceApi
>()("@outer/distro/OuterTaskExportAuthorityService") {}

export type OuterTaskExportServiceApi = {
  readonly exportTask: (
    input: TaskExportInput,
  ) => Effect.Effect<TaskExportBundle, TaskExportServiceError>
}

export class OuterTaskExportService extends EffectContext.Service<
  OuterTaskExportService,
  OuterTaskExportServiceApi
>()("@outer/distro/OuterTaskExportService") {}

function activeGrantScopes(task: TaskRecord) {
  const now = Date.now()
  return new Set(
    task.authority.grants.flatMap((grant) => {
      if (grant.expiresAt === undefined || grant.expiresAt === null) {
        return [grant.scope]
      }
      const expiresAt = Date.parse(grant.expiresAt)
      return Number.isNaN(expiresAt) || expiresAt <= now ? [] : [grant.scope]
    }),
  )
}

function addressTaskId(ref: TaskAddressRef) {
  return "taskId" in ref ? ref.taskId : undefined
}

function hasRefToTask(input: {
  readonly ref: TaskAddressRef
  readonly taskId: string
}) {
  return addressTaskId(input.ref) === input.taskId
}

export function hasDeclaredCrossTaskReference(input: {
  readonly requestingTask: TaskView
  readonly referencedTaskId: string
}) {
  if (input.requestingTask.taskId === input.referencedTaskId) return true
  const sourceReference = input.requestingTask.content.turns
    .flatMap((turn) => turn.submission.parts)
    .some(
      (part) =>
        part.ref &&
        hasRefToTask({ ref: part.ref, taskId: input.referencedTaskId }),
    )
  if (sourceReference) return true
  if (
    input.requestingTask.dependsOn.some(
      (dependency) => dependency.taskId === input.referencedTaskId,
    )
  )
    return true
  return (input.requestingTask.lineage ?? []).some(
    (lineage) =>
      crossRootLineage(lineage) &&
      hasRefToTask({
        ref: lineage.taskRef,
        taskId: input.referencedTaskId,
      }),
  )
}

function sameIdentityScope(input: {
  readonly requestingTask: TaskView
  readonly referencedTask: TaskRecord
}) {
  if (
    input.requestingTask.identity.personId !==
    input.referencedTask.identity.personId
  ) {
    return false
  }
  if (
    input.requestingTask.identity.spaceId !==
    input.referencedTask.identity.spaceId
  ) {
    return false
  }
  return true
}

function hasReadGrant(input: {
  readonly scopes: ReadonlySet<string>
  readonly evidenceRecord: EvidenceRecord
  readonly referencedTask?: TaskRecord
}) {
  if (input.scopes.has(`evidence:${input.evidenceRecord.evidenceId}`)) {
    return true
  }
  if (input.scopes.has(`task:${input.evidenceRecord.taskId}`)) return true
  if (input.scopes.has("cross_task_reference")) return true
  if (
    input.referencedTask &&
    input.scopes.has(`space:${input.referencedTask.identity.spaceId}`)
  ) {
    return true
  }
  if (input.scopes.has("operator")) return true
  if (
    input.referencedTask &&
    input.scopes.has(`operator:${input.referencedTask.identity.personId}`)
  ) {
    return true
  }
  return false
}

export function canReadEvidenceRecord(input: {
  readonly requestingTask: TaskView
  readonly evidenceRecord: EvidenceRecord
  readonly referencedTask?: TaskRecord
}) {
  if (input.evidenceRecord.taskId === input.requestingTask.taskId) return true
  const scopes = activeGrantScopes(input.requestingTask)
  if (
    hasReadGrant({
      scopes,
      evidenceRecord: input.evidenceRecord,
      referencedTask: input.referencedTask,
    })
  ) {
    return true
  }
  switch (input.evidenceRecord.visibility) {
    case "private":
      return false
    case "task":
      return hasDeclaredCrossTaskReference({
        requestingTask: input.requestingTask,
        referencedTaskId: input.evidenceRecord.taskId,
      })
    case "space":
      return input.referencedTask
        ? sameIdentityScope({
            requestingTask: input.requestingTask,
            referencedTask: input.referencedTask,
          })
        : false
    case "shared":
      // Shared eligibility is evaluated only by the exact Share disclosure
      // boundary. It never becomes ambient Task-to-Task read authority.
      return false
    case "administrator":
      return input.referencedTask
        ? input.referencedTask.identity.personId ===
            input.requestingTask.identity.personId
        : false
  }
  return input.evidenceRecord.visibility satisfies never
}

function serviceError(input: TaskExportServiceError): TaskExportServiceError {
  return Schema.decodeUnknownSync(TaskExportServiceErrorSchema)(input)
}

function ownerFailure(input: {
  readonly cause: unknown
  readonly ownerPrincipal: OwnerPrincipalRef
  readonly taskId: string
}) {
  const tenancyCode = Schema.is(Schema.Struct({ code: Schema.String }))(
    input.cause,
  )
    ? input.cause.code
    : "binding_invalid"
  return serviceError({
    _tag: "TaskExportServiceError",
    code:
      tenancyCode === "owner_mismatch"
        ? "task_export_owner_mismatch"
        : "task_export_owner_binding_invalid",
    message:
      tenancyCode === "owner_mismatch"
        ? "The requested Task belongs to a different stable root Task owner."
        : "Task export requires a valid stable root Task owner binding.",
    data: {
      ownerPrincipal: input.ownerPrincipal,
      tenancyCode,
      taskId: input.taskId,
    },
  })
}

function nowIso() {
  return new Date().toISOString()
}

function include(
  selection: TaskExportSelection,
  key: keyof TaskExportSelection,
): boolean {
  return selection[key] !== false
}

function evidenceRefFromRecord(record: EvidenceRecord): TaskEvidenceRef {
  return taskEvidenceRefFromRecord(record)
}

function uniqueEvidenceRefs(
  refs: ReadonlyArray<TaskEvidenceRef>,
): ReadonlyArray<TaskEvidenceRef> {
  const seen = new Set<string>()
  const output: TaskEvidenceRef[] = []
  for (const ref of refs) {
    const key = `${ref.taskId}:${ref.evidenceId}:${ref.kind}`
    if (seen.has(key)) continue
    seen.add(key)
    output.push(ref)
  }
  return output
}

function artifactAddressFromEvidence(
  record: EvidenceRecord,
): TaskAddressRef | null {
  if (record.subject?.kind === "artifact") return record.subject
  if (record.source.ref?.kind === "artifact") return record.source.ref
  return null
}

function uniqueAddressRefs(
  refs: ReadonlyArray<TaskAddressRef>,
): ReadonlyArray<TaskAddressRef> {
  const seen = new Set<string>()
  const output: TaskAddressRef[] = []
  for (const ref of refs) {
    const key = JSON.stringify(ref)
    if (seen.has(key)) continue
    seen.add(key)
    output.push(ref)
  }
  return output
}

export const TASK_EXPORT_MOST_BYTES = 64 * 1024 * 1024

type TreeTask = Pick<TaskSummary, "taskId" | "rootRef" | "status" | "lineage">

const decodeTurnTextBytes = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ bytes: Schema.Number })),
)

function turnTextBytes(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly spaceId: string
  readonly taskId: string
}) {
  const referenced = (only: SQL) =>
    sql`coalesce((select sum(length(cast(${only} as blob))) from json_each(turns."texts") as ref join ${outerJournalContent} as stored on stored.digest = ref.value where ref.key like '/parts/%/text' and json_valid(stored.value_json)), 0)`
  return input.database.db
    .all(
      sql`with turns as (select json_remove(${outerJournalContent.valueJson}, '$.${sql.raw(AS_WRITTEN_FIELD)}') as "value", ${outerJournalContent.textsJson} as "texts" from ${outerRecords} indexed by outer_records_record_idx join ${outerJournalContent} on ${outerJournalContent.digest} = json_extract(${outerRecords.recordJson}, '$.body.value.content[0]') where ${and(
        eq(outerRecords.scopeKind, "space"),
        eq(
          outerRecords.scopeIdentityId,
          journalScopeIdentityId(journalSpaceScope(input.spaceId)),
        ),
        eq(outerRecords.recordFamily, "conversation"),
        inArray(outerRecords.recordSchemaVersion, [
          ...conversationTurnKind.recordSchemaVersions,
        ]),
        eq(outerRecords.recordRef, input.taskId),
      )}) select case when (select coalesce(sum(length(cast("value" as blob)) + ${referenced(sql`stored.value_json`)}), 0) from turns) <= ${TASK_EXPORT_MOST_BYTES} then 0 else (select coalesce(sum((case when json_valid("value") then (select coalesce(sum(length(cast(leaf.value as blob))), 0) from json_tree("value", '$.parts') as leaf where leaf.key = 'text' and leaf.type = 'text') else 0 end) + ${referenced(sql`json_extract(stored.value_json, '$')`)}), 0) from turns) end as "bytes"`,
    )
    .pipe(
      Effect.flatMap(decodeTurnTextBytes),
      Effect.map((rows) => rows[0]?.bytes ?? 0),
    )
}

function childLinksForTask(
  parent: TaskRecord,
  allTask: ReadonlyArray<TreeTask>,
): ReadonlyArray<TaskChildLink> {
  const links: TaskChildLink[] = []
  const seen = new Set<string>()
  const pushLink = (link: TaskChildLink) => {
    const key = JSON.stringify({ childTaskRef: link.childTaskRef })
    if (seen.has(key)) return
    seen.add(key)
    links.push(link)
  }
  const statusByTaskId = new Map(
    allTask.map((task) => [task.taskId, task.status] as const),
  )
  for (const lineage of parent.lineage ?? []) {
    if (lineage.relation !== "child") continue
    if (lineage.taskRef.kind !== "task") continue
    const status = statusByTaskId.get(lineage.taskRef.taskId)
    pushLink({
      rootRef: lineage.rootRef,
      childTaskRef: lineage.taskRef,
      status,
      evidenceRefs: lineage.evidenceRefs,
      createdAt: lineage.createdAt,
    })
  }
  for (const candidate of allTask) {
    for (const lineage of candidate.lineage ?? []) {
      if (lineage.taskRef.kind !== "task") continue
      if (lineage.taskRef.taskId !== parent.taskId) continue
      pushLink({
        rootRef: candidate.rootRef,
        childTaskRef: { kind: "task", taskId: candidate.taskId },
        status: statusByTaskId.get(candidate.taskId),
        evidenceRefs: lineage.evidenceRefs,
        createdAt: lineage.createdAt,
      })
    }
  }
  return links
}

function parentLinksForTask(task: TaskRecord): ReadonlyArray<TaskLineageRef> {
  return (task.lineage ?? []).filter((lineage) => lineage.relation !== "child")
}

export const outerTaskExportAuthorityPolicyLayer = Layer.succeed(
  OuterTaskExportAuthorityService,
  OuterTaskExportAuthorityService.of({
    filterEvidenceRefs: (input) =>
      Effect.succeed(
        input.evidenceRefs.filter((ref) => {
          const record = input.evidenceRecords.find(
            (evidence) =>
              evidence.evidenceId === ref.evidenceId &&
              evidence.taskId === ref.taskId,
          )
          return record
            ? canReadEvidenceRecord({
                requestingTask: input.task,
                evidenceRecord: record,
                referencedTask: input.task,
              })
            : false
        }),
      ),
  }),
)

export const outerTaskExportServiceLayer = Layer.effect(
  OuterTaskExportService,
  Effect.gen(function* () {
    const taskQueries = yield* TaskQueryService
    const database = yield* SqliteGatewayDatabase
    const evidenceRepository = taskEvidenceOf(database)
    const authority = yield* OuterTaskExportAuthorityService
    const decodeInput = Schema.decodeUnknownEffect(TaskExportInputSchema)

    return OuterTaskExportService.of({
      exportTask: (input) =>
        Effect.gen(function* () {
          const decoded = yield* decodeInput(input).pipe(
            Effect.mapError((error) =>
              serviceError({
                _tag: "TaskExportServiceError",
                code: "task_export_input_invalid",
                message: "Invalid Task export input.",
                data: { error: String(error) },
              }),
            ),
          )
          const rootOwnerBinding = yield* taskQueries
            .getTaskOwnerBinding(decoded.taskId)
            .pipe(
              Effect.mapError((cause) =>
                ownerFailure({
                  cause,
                  ownerPrincipal: decoded.ownerPrincipal,
                  taskId: decoded.taskId,
                }),
              ),
            )
          if (!rootOwnerBinding) {
            return yield* Effect.fail(
              serviceError({
                _tag: "TaskExportServiceError",
                code: "task_export_task_not_found",
                message: `Task "${decoded.taskId}" was not found.`,
              }),
            )
          }
          if (
            !ownerPrincipalRefsEqual(
              rootOwnerBinding.ownerPrincipal,
              decoded.ownerPrincipal,
            )
          ) {
            return yield* Effect.fail(
              ownerFailure({
                cause: { code: "owner_mismatch" },
                ownerPrincipal: decoded.ownerPrincipal,
                taskId: decoded.taskId,
              }),
            )
          }
          const selection = decoded.selection ?? {}
          const place = yield* cachedTaskPlace(database, decoded.taskId)
          const textBytes =
            place === undefined ||
            !include(selection, "includeSubmissionHistory")
              ? 0
              : yield* turnTextBytes({
                  database,
                  spaceId: place.spaceId,
                  taskId: decoded.taskId,
                })
          if (textBytes > TASK_EXPORT_MOST_BYTES)
            return yield* Effect.fail(
              serviceError({
                _tag: "TaskExportServiceError",
                code: "task_export_too_large",
                message: `Task ${decoded.taskId}'s turns hold ${Math.ceil(textBytes / (1024 * 1024))} MiB of text, more than the ${TASK_EXPORT_MOST_BYTES / (1024 * 1024)} MiB an export carries. Export it with includeSubmissionHistory=false to leave its turns out.`,
                data: { taskId: decoded.taskId, textBytes },
              }),
            )
          const maybeTask = yield* taskQueries
            .getTaskForOwner({
              taskId: decoded.taskId,
              ownerPrincipal: decoded.ownerPrincipal,
            })
            .pipe(
              Effect.mapError((cause) =>
                ownerFailure({
                  cause,
                  ownerPrincipal: decoded.ownerPrincipal,
                  taskId: decoded.taskId,
                }),
              ),
            )
          if (Option.isNone(maybeTask)) {
            return yield* Effect.fail(
              serviceError({
                _tag: "TaskExportServiceError",
                code: "task_export_task_not_found",
                message: `Task "${decoded.taskId}" was not found.`,
              }),
            )
          }

          const task = maybeTask.value
          const allTask = include(selection, "includeLineage")
            ? yield* taskQueries
                .listTaskSummariesForRootOwners({
                  roots: [
                    {
                      rootRef: task.rootRef,
                      ownerPrincipal: decoded.ownerPrincipal,
                    },
                  ],
                })
                .pipe(
                  Effect.mapError((cause) =>
                    ownerFailure({
                      cause,
                      ownerPrincipal: decoded.ownerPrincipal,
                      taskId: decoded.taskId,
                    }),
                  ),
                )
            : []
          const evidenceRecords = yield* evidenceRepository.listEvidenceForTask(
            task.taskId,
          )
          const requestedEvidenceRefs = uniqueEvidenceRefs([
            ...task.evidenceRefs,
            ...evidenceRecords.map(evidenceRefFromRecord),
          ])
          const evidenceRefs = uniqueEvidenceRefs([
            ...(yield* authority.filterEvidenceRefs({
              evidenceRecords,
              evidenceRefs: include(selection, "includeEvidence")
                ? requestedEvidenceRefs
                : [],
              selection,
              task,
            })),
          ])
          const allowedEvidenceIds = new Set(
            evidenceRefs.map((ref) => ref.evidenceId),
          )
          const visibleEvidenceRecords = evidenceRecords.filter((record) =>
            allowedEvidenceIds.has(record.evidenceId),
          )

          return decodeTaskExportBundle({
            schemaVersion: task.schemaVersion,
            rootRef: task.rootRef,
            taskRef: { kind: "task", taskId: task.taskId },
            title: task.title,
            status: task.status,
            goal: task.goal,
            goalContent: task.goalContent,
            exportedAt: decoded.exportedAt ?? nowIso(),
            exportedBy: decoded.exportedBy,
            selection,
            origin: task.origin,
            originEvidenceRefs: evidenceRefs,
            turns: include(selection, "includeSubmissionHistory")
              ? task.content.turns
              : [],
            outputs: include(selection, "includeOutputs")
              ? task.content.outputs
              : [],
            currentOutputId: include(selection, "includeOutputs")
              ? task.currentOutputId
              : null,
            parentLinks: include(selection, "includeLineage")
              ? parentLinksForTask(task)
              : [],
            childLinks: include(selection, "includeLineage")
              ? childLinksForTask(task, allTask)
              : [],
            attempts: include(selection, "includeAttempts")
              ? task.attempts.map((attempt) => {
                  const settlement = attempt.settlement
                  const exportedSettlement =
                    settlement &&
                    (settlement.lifecycle === "waiting" ||
                      settlement.lifecycle === "blocked" ||
                      settlement.lifecycle === "terminal")
                      ? {
                          ...exportedTaskSettlement(settlement),
                          evidenceRefs: settlement.evidenceRefs.filter((ref) =>
                            allowedEvidenceIds.has(ref.evidenceId),
                          ),
                          terminalOutcome: settlement.terminalOutcome
                            ? {
                                ...settlement.terminalOutcome,
                                evidenceRefs:
                                  settlement.terminalOutcome.evidenceRefs.filter(
                                    (ref) =>
                                      allowedEvidenceIds.has(ref.evidenceId),
                                  ),
                              }
                            : null,
                        }
                      : undefined
                  return {
                    attempt,
                    ...(exportedSettlement
                      ? { settlement: exportedSettlement }
                      : {}),
                    evidenceRefs: attempt.evidenceRefs.filter((ref) =>
                      allowedEvidenceIds.has(ref.evidenceId),
                    ),
                  }
                })
              : [],
            evidenceRefs,
            artifactRefs: include(selection, "includeArtifacts")
              ? uniqueAddressRefs(
                  visibleEvidenceRecords.flatMap((record) => {
                    const ref = artifactAddressFromEvidence(record)
                    return ref ? [ref] : []
                  }),
                )
              : [],
            authoritySummary: include(selection, "includeAuthority")
              ? task.authority
              : undefined,
            resourceSummary: include(selection, "includeResources")
              ? task.resources
              : undefined,
            metadata: task.metadata,
          })
        }).pipe(
          Effect.mapError((error) =>
            Schema.is(TaskExportServiceErrorSchema)(error)
              ? error
              : serviceError({
                  _tag: "TaskExportServiceError",
                  code: "task_export_failed",
                  message: "Failed to export Task bundle.",
                  data: {
                    error:
                      error instanceof Error
                        ? String(error)
                        : messageFromUnknown(error),
                  },
                }),
          ),
        ),
    })
  }),
)
