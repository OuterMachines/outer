import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import type { ContextIdentityOwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import {
  TaskInterruptionPageSchema,
  TaskInterruptionQuerySchema,
  type TaskInterruptionPage,
  type TaskInterruptionQuery,
  TASK_INTERRUPTIONS_SCHEMA_VERSION,
} from "@outer/gate/contracts/task-interruptions"
import {
  TASK_TENANCY_OWNER_SCHEMA_VERSION,
  TaskTenancyOwnerQueryService,
} from "@outer/gate/contracts/task-tenancy-owner"
import { Data, Effect, Option, Schema } from "effect"
import { asc, eq } from "drizzle-orm"
import { subtreeOf } from "#outer/roots/root-space"
import { outerRequestTaskProjection } from "#outer/database/task-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { journalEntryEvidenceRef } from "#outer/conversation/conversation-reader"
import { journalSpaceScope, type JournalEntry } from "#outer/journal/entry"
import { JournalReader } from "#outer/journal/read"
import {
  TaskAttemptedSchema,
  taskAdmittedKind,
  taskAttemptedKind,
} from "#outer/task/persistence/task-stream"
import { TaskQueryService } from "#outer/task/queries/service"
import { sha256Hex } from "#outer/crypto/hash"
import { withSqliteReadSnapshot } from "#outer/database/sqlite-transaction"
import { readAddressedInteraction } from "#outer/runtime/interaction-read-authority"
import { OuterInteractionRepository } from "#outer/runtime/interaction-repository"
import { authorizeInteractionAddressee } from "#outer/runtime/person-addressed-interaction-authority"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { TaskSpaceAccess } from "#outer/spaces/task-space-access"

export class TaskInterruptionProjectionError extends Data.TaggedError(
  "TaskInterruptionProjectionError",
)<{
  readonly code: "stale_cursor" | "unavailable"
  readonly message: string
}> {}

function attemptEndKind(entry: JournalEntry) {
  if (entry.kind !== taskAttemptedKind.kind) return null
  const ended = Schema.decodeUnknownOption(TaskAttemptedSchema)(entry.value)
  if (Option.isNone(ended)) return null
  if (ended.value.ended === "stopped")
    return {
      kind: "owner_interruption" as const,
      attemptId: ended.value.attemptId,
    }
  if (ended.value.ended === "waiting")
    return { kind: "parked" as const, attemptId: ended.value.attemptId }
  return null
}

function attemptStartId(entry: JournalEntry) {
  if (entry.kind !== taskAttemptedKind.kind) return null
  const started = Schema.decodeUnknownOption(TaskAttemptedSchema)(entry.value)
  return Option.isSome(started) && started.value.ended === null
    ? started.value.attemptId
    : null
}

export function readTaskInterruptions(input: {
  readonly rootId: string
  readonly taskId: string
  readonly personId: string
  readonly viewer: ContextIdentityOwnerPrincipalRef
  readonly approvedSpaceIds: ReadonlySet<string> | null
  readonly canReadEvidence: boolean
  readonly query: TaskInterruptionQuery
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const reader = yield* JournalReader
    const tasks = yield* TaskQueryService
    const interactions = yield* OuterInteractionRepository
    const history = yield* TaskSpaceAccess
    const tenancy = yield* TaskTenancyOwnerQueryService
    const query = yield* Schema.decodeUnknownEffect(
      TaskInterruptionQuerySchema,
      { onExcessProperty: "error" },
    )(input.query)
    return yield* withSqliteReadSnapshot(
      Effect.gen(function* () {
        yield* tenancy.assertOwner({
          schemaVersion: TASK_TENANCY_OWNER_SCHEMA_VERSION,
          rootRef: { kind: "task", taskId: input.rootId },
          ownerPrincipal: input.viewer,
        })
        const rowsOfTree = yield* database.db
          .select({
            taskId: taskRows.taskId,
            parentId: taskRows.parentId,
            spaceId: taskRows.spaceId,
          })
          .from(taskRows)
          .where(eq(taskRows.rootId, input.rootId))
          .orderBy(asc(taskRows.taskId))
          .all()
        const subtree = subtreeOf(rowsOfTree, input)
        const treeRows = rowsOfTree.filter((row) => subtree.has(row.taskId))
        let completeHistoryVisible = true
        const rows: Array<{
          readonly id: string
          readonly at: string
          readonly item: TaskInterruptionPage["items"][number]
        }> = []
        for (const task of treeRows) {
          const allowed = yield* history
            .requireTask({
              rootId: input.rootId,
              taskId: task.taskId,
              viewerPrincipal: input.viewer,
              approvedSpaceIds: input.approvedSpaceIds,
            })
            .pipe(
              Effect.catchTag("RootSpaceAccessError", (error) =>
                error.code === "forbidden"
                  ? Effect.succeed(null)
                  : Effect.fail(error),
              ),
            )
          if (allowed === null) {
            completeHistoryVisible = false
            continue
          }
          const withheldWhenAsked = (attemptId: string | null) =>
            Effect.gen(function* () {
              if (attemptId === null) return false
              const asks = yield* interactions.listInteractionsForAttempt({
                taskId: task.taskId,
                attemptId,
              })
              for (const ask of asks) {
                const allowed = yield* authorizeInteractionAddressee({
                  addressing: ask.addressing,
                  payload: ask.payload,
                  taskId: ask.taskId,
                  viewer: input.viewer,
                }).pipe(Effect.isSuccess)
                if (!allowed) return true
              }
              return false
            })
          const push = (row: {
            readonly id: string
            readonly at: string
            readonly item: TaskInterruptionPage["items"][number]
          }) => {
            rows.push(row)
          }
          const view = yield* tasks.getTask(task.taskId)
          const stream = yield* reader
            .history({
              reader: { kind: "person", personId: input.personId },
              scope: journalSpaceScope(task.spaceId),
              group: "conversation",
              subject: task.taskId,
            })
            .pipe(
              Effect.mapError(
                () =>
                  new TaskInterruptionProjectionError({
                    code: "unavailable",
                    message: `Task ${task.taskId}'s history is unreadable.`,
                  }),
              ),
            )
          const listed = new Set<string>()
          for (const item of stream) {
            if (item.status !== "read") continue
            const ended = attemptEndKind(item.entry)
            if (ended === null) continue
            const endedOnce = `${ended.kind}:${ended.attemptId}`
            if (listed.has(endedOnce)) continue
            listed.add(endedOnce)
            const attempt = Option.isSome(view)
              ? view.value.attempts.find(
                  (candidate) => candidate.attemptId === ended.attemptId,
                )
              : undefined
            const summary =
              attempt?.settlement?.terminalOutcome?.summary ?? item.summary
            const withheld =
              !input.canReadEvidence ||
              (yield* withheldWhenAsked(ended.attemptId))
            push({
              id: item.entry.entryId,
              at: item.entry.authoredAt,
              item: withheld
                ? { visibility: "withheld" as const }
                : {
                    visibility: "visible" as const,
                    kind: ended.kind,
                    rootId: input.rootId,
                    taskId: task.taskId,
                    attemptId: ended.attemptId,
                    evidenceRef: journalEntryEvidenceRef({
                      taskId: task.taskId,
                      entryId: item.entry.entryId,
                    }),
                    recordedAt: item.entry.authoredAt,
                    summary: summary.slice(0, 4096),
                    summaryTruncated: summary.length > 4096,
                    interaction: null,
                    openRoot: { rootId: input.rootId },
                  },
            })
          }
          const asked = yield* database.db
            .select({
              requestTaskId: outerRequestTaskProjection.requestTaskId,
              interactionId: outerRequestTaskProjection.interactionId,
              attemptId: outerRequestTaskProjection.attemptId,
              createdAt: outerRequestTaskProjection.createdAt,
            })
            .from(outerRequestTaskProjection)
            .where(eq(outerRequestTaskProjection.taskId, task.taskId))
            .all()
          for (const ask of asked) {
            const addressed = yield* readAddressedInteraction({
              viewer: input.viewer,
              requestId: ask.interactionId,
            }).pipe(Effect.option)
            const admitted =
              Option.isSome(addressed) && addressed.value !== null
                ? (yield* reader
                    .history({
                      reader: { kind: "person", personId: input.personId },
                      scope: journalSpaceScope(task.spaceId),
                      group: "conversation",
                      subject: ask.requestTaskId,
                    })
                    .pipe(Effect.orElseSucceed(() => []))).find(
                    (item) =>
                      item.status === "read" &&
                      item.entry.kind === taskAdmittedKind.kind,
                  )
                : undefined
            const asking =
              stream.find(
                (item) =>
                  item.status === "read" &&
                  ask.attemptId !== null &&
                  attemptStartId(item.entry) === ask.attemptId,
              ) ??
              stream.find(
                (item) =>
                  item.status === "read" &&
                  item.entry.kind === taskAdmittedKind.kind,
              )
            if (
              Option.isNone(addressed) ||
              addressed.value === null ||
              admitted?.status !== "read" ||
              asking?.status !== "read" ||
              addressed.value.rootId !== input.rootId
            ) {
              push({
                id: ask.interactionId,
                at: ask.createdAt,
                item: { visibility: "withheld" as const },
              })
              continue
            }
            const presentation = addressed.value.payload.presentation
            const summary = Option.getOrElse(
              Schema.decodeUnknownOption(
                Schema.Struct({ message: Schema.String }),
              )(presentation).pipe(Option.map((value) => value.message)),
              () => "Asked for an answer.",
            )
            push({
              id: ask.interactionId,
              at: ask.createdAt,
              item: {
                visibility: "visible" as const,
                kind: "ask" as const,
                rootId: input.rootId,
                taskId: task.taskId,
                attemptId: ask.attemptId,
                evidenceRef: journalEntryEvidenceRef({
                  taskId: task.taskId,
                  entryId: asking.entry.entryId,
                }),
                recordedAt: ask.createdAt,
                summary: summary.slice(0, 4096),
                summaryTruncated: summary.length > 4096,
                interaction: {
                  requestId: ask.interactionId,
                  status: addressed.value.status,
                },
                openRoot: { rootId: input.rootId },
              },
            })
          }
        }
        rows.sort((left, right) =>
          left.at < right.at
            ? -1
            : left.at > right.at
              ? 1
              : left.id < right.id
                ? -1
                : left.id > right.id
                  ? 1
                  : 0,
        )
        const revision = yield* sha256Hex([
          canonicalJson({
            rootId: input.rootId,
            viewer: input.viewer,
            approvedSpaceIds:
              input.approvedSpaceIds === null
                ? null
                : [...input.approvedSpaceIds].sort(),
            canReadEvidence: input.canReadEvidence,
            completeHistoryVisible,
            rows,
          }),
        ])
        const offset = query.cursor?.offset ?? 0
        if (
          (query.cursor !== null && query.cursor.revision !== revision) ||
          offset > rows.length
        )
          return yield* Effect.fail(
            new TaskInterruptionProjectionError({
              code: "stale_cursor",
              message:
                "Interruption history or access changed; refresh the first page.",
            }),
          )
        return yield* Schema.decodeUnknownEffect(TaskInterruptionPageSchema)({
          schemaVersion: TASK_INTERRUPTIONS_SCHEMA_VERSION,
          rootId: input.rootId,
          revision,
          completeHistoryVisible,
          items: rows
            .slice(offset, offset + query.limit)
            .map((row) => row.item),
          nextCursor:
            offset + query.limit < rows.length
              ? { offset: offset + query.limit, revision }
              : null,
        })
      }),
      database,
    )
  })
}
