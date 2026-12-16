import { compareCanonicalText } from "@outer/utils/canonical-json"
import type { TaskRecord } from "@outer/gate/contracts/task"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import {
  and,
  eq,
  desc,
  exists,
  asc,
  isNull,
  notExists,
  notInArray,
  or,
  inArray,
  sql,
  type SQLWrapper,
} from "drizzle-orm"
import { alias } from "drizzle-orm/sqlite-core"
import { Clock, Effect } from "effect"
import { outerTaskReturns } from "#outer/database/task-return-schema"
import { crashedTwiceInARowOf } from "#outer/execution-core/crash-hold"
import { outerTaskErasures } from "#outer/database/task-erasure-schema"
import {
  executionAttempts,
  executionDependencies,
  executionInputs,
} from "#outer/execution-core/schema"
import {
  taskRows,
  type TaskRowStatus,
} from "#outer/execution-core/task-row-schema"
import {
  journalPersistence,
  type JournalPersistenceError,
} from "#outer/journal/entry"
import { isDoneTask, latestOwnAttempt } from "#outer/task/core/progress"
import { startsAgain } from "#outer/task/core/starts-again"
import { OWNER_FOLDER_PIN_REQUEST_PREFIX } from "#outer/task/core/dependency-gates"

export function statusOfTaskInCommit(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly task: Pick<
    TaskRecord,
    | "taskId"
    | "identity"
    | "rootRef"
    | "lineage"
    | "returnTo"
    | "attempts"
    | "settlement"
    | "goalRef"
    | "currentRevision"
    | "standing"
    | "dependsOn"
    | "updatedAt"
  >
}): Effect.Effect<TaskRowStatus, JournalPersistenceError> {
  return Effect.gen(function* () {
    const { database, task } = input
    const terminal = task.settlement?.terminalOutcome?.kind
    if (task.settlement?.lifecycle === "terminal" && terminal !== undefined)
      return terminal
    if (
      task.attempts.some(
        (attempt) =>
          attempt.status === "planned" ||
          attempt.status === "queued" ||
          attempt.status === "running",
      )
    )
      return "running"
    const latest = latestOwnAttempt(task)
    if (startsAgain(latest)) return "running"
    if (latest?.condition === "crashed") return "crashed"
    if (latest?.condition === "interrupted") return "stopped"
    const outcome = latest?.settlement?.terminalOutcome?.kind
    if (
      latest === undefined ||
      latest.goalRef.revisionId !== task.goalRef.revisionId ||
      (outcome !== "succeeded" && outcome !== "failed")
    )
      return "waiting"
    const declared = task.dependsOn
    const erased =
      declared.length === 0
        ? new Set<string>()
        : new Set(
            (yield* database.db
              .select({ taskId: outerTaskErasures.taskId })
              .from(outerTaskErasures)
              .where(
                inArray(
                  outerTaskErasures.taskId,
                  declared.map((dependency) => dependency.taskId),
                ),
              )
              .all()
              .pipe(
                Effect.mapError(
                  journalPersistence(
                    "The Task's erased dependencies could not be read.",
                  ),
                ),
              )).map((row) => row.taskId),
          )
    const dependencies = declared.filter(
      (dependency) => !erased.has(dependency.taskId),
    )
    let hasPendingResult = false
    if (dependencies.length > 0) {
      const later = alias(executionAttempts, "status_later_attempt")
      const recipient = alias(taskRows, "status_return_recipient")
      const latestReturn = alias(outerTaskReturns, "status_latest_return")
      const greatestReturn = alias(outerTaskReturns, "status_greatest_return")
      const candidate = alias(outerTaskReturns, "status_return_candidate")
      const sourceIds = [
        ...new Set(dependencies.map((dependency) => dependency.taskId)),
      ]
      const sourceId = sql<string>`${sql.identifier("status_return_source_ids")}.${sql.identifier("value")}`
      const sourcesIn = (ids: ReadonlyArray<string>) =>
        sql`json_each(${JSON.stringify(ids)}) AS ${sql.identifier("status_return_source_ids")}`
      const recipients = database.db
        .select({ taskId: recipient.taskId })
        .from(recipient)
        .where(
          or(
            eq(recipient.rootId, task.rootRef.taskId),
            eq(recipient.taskId, task.returnTo?.taskId ?? task.taskId),
          ),
        )
      const consumed = (ref: SQLWrapper) =>
        sql<number>`${exists(
          database.db
            .select({ ref: executionInputs.ref })
            .from(executionInputs)
            .where(
              and(
                eq(executionInputs.taskId, task.taskId),
                eq(executionInputs.kind, "result"),
                eq(executionInputs.ref, ref),
              ),
            ),
        )}`
      const visibleResultRef = sql<
        string | null
      >`CASE WHEN json_extract(${taskRows.settlementJson}, '$.lifecycle') IS NOT 'terminal' AND coalesce(${taskRows.standing}, 0) = 0 AND coalesce(${taskRows.parentId}, '') <> ${task.taskId} THEN NULL ELSE ${taskRows.resultRef} END`
      const crashCounts = sql<number>`CASE WHEN ${taskRows.status} = 'crashed' AND ${taskRows.parentId} = ${task.taskId} AND (coalesce(${taskRows.standing}, 0) = 0 OR ${crashedTwiceInARowOf(database, taskRows.taskId)}) THEN 1 ELSE 0 END`
      const sourceRef = sql<
        string | null
      >`CASE WHEN ${crashCounts} = 1 THEN ${executionAttempts.attemptId} ELSE ${visibleResultRef} END`
      const returnedRef = sql<
        string | null
      >`CASE WHEN json_extract(${candidate.valueJson}, '$.settlement.lifecycle') = 'terminal' AND json_type(${candidate.valueJson}, '$.settlement.terminalOutcome.kind') = 'text' THEN json_extract(${candidate.valueJson}, '$.sourceResultRef') END`
      const returnTo = sql<
        string | null
      >`json_extract(${taskRows.definitionJson}, '$.returnTo.taskId')`
      const sourceFacts = database.db
        .select({
          taskId: taskRows.taskId,
          spaceId: taskRows.spaceId,
          returned: sql<number>`0`,
          sourceEntryId: sql<string | null>`NULL`,
          resultSequence: sql<number | null>`0`,
          admittedAt: sql<string | null>`NULL`,
          entryId: sql<string | null>`NULL`,
          resultRef: visibleResultRef,
          crashCounts,
          recordedAt: taskRows.resultRecordedAt,
          awaitingApplication: taskRows.awaitingApplication,
          parentId: taskRows.parentId,
          status: taskRows.status,
          attemptId: executionAttempts.attemptId,
          endedAt: executionAttempts.endedAt,
          hostWait: sql<number>`coalesce(json_extract(${taskRows.definitionJson}, '$.external.kind') = 'request' AND json_type(${taskRows.definitionJson}, '$.external.askingAttemptId') = 'null' AND substr(json_extract(${taskRows.definitionJson}, '$.external.requestId'), 1, ${OWNER_FOLDER_PIN_REQUEST_PREFIX.length}) = ${OWNER_FOLDER_PIN_REQUEST_PREFIX}, 0)`,
          commandChild: sql<number>`coalesce(json_extract(${taskRows.definitionJson}, '$.executor.kind') = 'program' AND json_extract(${taskRows.definitionJson}, '$.executor.language') = 'shell' AND json_extract(${taskRows.definitionJson}, '$.place.parentWorkspace') = ${task.taskId}, 0)`,
          consumedResult: consumed(sourceRef),
          consumedDeadline: consumed(sql`${taskRows.taskId} || '#deadline'`),
        })
        .from(sourcesIn(sourceIds))
        .innerJoin(taskRows, eq(taskRows.taskId, sourceId))
        .leftJoin(
          executionAttempts,
          eq(
            executionAttempts.attemptId,
            database.db
              .select({ id: later.attemptId })
              .from(later)
              .where(eq(later.taskId, taskRows.taskId))
              .orderBy(desc(later.number))
              .limit(1),
          ),
        )
        .where(
          or(
            eq(taskRows.spaceId, task.identity.spaceId),
            isNull(returnTo),
            notInArray(returnTo, recipients),
          ),
        )
      const local = yield* sourceFacts
        .all()
        .pipe(
          Effect.mapError(
            journalPersistence(
              "The Task's indexed source facts could not be read.",
            ),
          ),
        )
      const sameSpace = new Set(
        local.flatMap((fact) =>
          fact.spaceId === task.identity.spaceId ? [fact.taskId] : [],
        ),
      )
      const foreign = sourceIds.filter((taskId) => !sameSpace.has(taskId))
      const returnedFacts = (ids: ReadonlyArray<string>) =>
        database.db
          .select({
            taskId: sql<string>`${sourceId}`,
            returned: sql<number>`1`,
            sourceEntryId: candidate.sourceEntryId,
            resultSequence: candidate.sequence,
            admittedAt: candidate.admittedAt,
            entryId: candidate.entryId,
            resultRef: returnedRef,
            crashCounts: sql<number>`0`,
            recordedAt: sql<string>`json_extract(${candidate.valueJson}, '$.settlement.recordedAt')`,
            awaitingApplication: sql<boolean>`0`,
            parentId: sql<string | null>`NULL`,
            status: sql<TaskRowStatus>`json_extract(${candidate.valueJson}, '$.settlement.terminalOutcome.kind')`,
            attemptId: sql<string | null>`NULL`,
            endedAt: sql<string | null>`NULL`,
            hostWait: sql<number>`0`,
            commandChild: sql<number>`0`,
            consumedResult: consumed(returnedRef),
            consumedDeadline: consumed(sql`${sourceId} || '#deadline'`),
          })
          .from(sourcesIn(ids))
          .innerJoin(
            recipient,
            or(
              eq(recipient.rootId, task.rootRef.taskId),
              eq(recipient.taskId, task.returnTo?.taskId ?? task.taskId),
            ),
          )
          .leftJoin(
            candidate,
            and(
              eq(candidate.taskId, recipient.taskId),
              eq(candidate.sourceTaskId, sourceId),
              eq(
                candidate.sourceEntryId,
                database.db
                  .select({ sourceEntryId: latestReturn.sourceEntryId })
                  .from(latestReturn)
                  .where(
                    and(
                      eq(latestReturn.sourceTaskId, sourceId),
                      eq(latestReturn.taskId, recipient.taskId),
                      eq(
                        latestReturn.sequence,
                        database.db
                          .select({ sequence: greatestReturn.sequence })
                          .from(greatestReturn)
                          .where(
                            and(
                              eq(greatestReturn.sourceTaskId, sourceId),
                              eq(greatestReturn.taskId, recipient.taskId),
                            ),
                          )
                          .orderBy(desc(greatestReturn.sequence))
                          .limit(1),
                      ),
                    ),
                  )
                  .orderBy(
                    asc(latestReturn.admittedAt),
                    asc(latestReturn.entryId),
                  )
                  .limit(1),
              ),
            ),
          )
      const facts = [
        ...local,
        ...(foreign.length === 0
          ? []
          : yield* returnedFacts(foreign)
              .all()
              .pipe(
                Effect.mapError(
                  journalPersistence(
                    "The Task's returned source facts could not be read.",
                  ),
                ),
              )),
      ]
      const projected = new Set(
        task.attempts.flatMap((attempt) =>
          (attempt.dependencyResults ?? []).map((result) => result.releaseRef),
        ),
      )
      const at = new Date(yield* Clock.currentTimeMillis).toISOString()
      for (const dependency of dependencies) {
        const candidates = facts.filter(
          (fact) =>
            fact.taskId === dependency.taskId &&
            (fact.returned === 0 || fact.sourceEntryId !== null),
        )
        const returned = candidates
          .filter((fact) => fact.returned === 1)
          .toSorted(
            (left, right) =>
              (right.resultSequence ?? -1) - (left.resultSequence ?? -1) ||
              compareCanonicalText(
                left.admittedAt ?? "",
                right.admittedAt ?? "",
              ) ||
              compareCanonicalText(left.entryId ?? "", right.entryId ?? ""),
          )
        const source =
          returned[0] ?? candidates.find((fact) => fact.returned === 0)
        if (source?.hostWait === 1) continue
        const crash = source?.crashCounts === 1
        const released =
          source?.awaitingApplication === false
            ? crash
              ? source.attemptId
              : source.resultRef
            : null
        const recordedAt = crash
          ? source?.endedAt
          : source?.resultRef !== null
            ? source?.recordedAt
            : null
        const expired =
          dependency.deadline !== undefined &&
          at >= dependency.deadline &&
          (released === null ||
            recordedAt === null ||
            recordedAt === undefined ||
            recordedAt > dependency.deadline)
        const deadlineRef = `${dependency.taskId}#deadline`
        const deadlineConsumed =
          source?.consumedDeadline === 1 || projected.has(deadlineRef)
        const ref = deadlineConsumed || expired ? deadlineRef : released
        if (ref === null || ref === undefined) {
          if (source?.commandChild === 1) continue
          return "waiting"
        }
        if (
          !projected.has(ref) &&
          !(ref === deadlineRef
            ? deadlineConsumed
            : source?.consumedResult === 1)
        )
          hasPendingResult = true
      }
    }
    if (!hasPendingResult && isDoneTask(task)) return "done"
    if (task.standing !== true && !hasPendingResult) {
      const open = yield* database.db
        .select({
          recurring:
            sql<boolean>`${taskRows.standing} = 1 AND json_type(${taskRows.definitionJson}, '$.triggers') IS NOT NULL`.mapWith(
              Boolean,
            ),
        })
        .from(taskRows)
        .where(
          and(
            eq(taskRows.parentId, task.taskId),
            eq(taskRows.detached, false),
            notInArray(taskRows.status, [
              "succeeded",
              "failed",
              "canceled",
              "crashed",
              "done",
            ]),
            sql`json_type(${taskRows.definitionJson}, '$.external') IS NULL`,
            sql`coalesce(json_extract(${taskRows.definitionJson}, '$.place.parentWorkspace'), '') <> ${task.taskId}`,
            notExists(
              database.db
                .select({ taskId: executionDependencies.dependentTaskId })
                .from(executionDependencies)
                .where(
                  and(
                    eq(executionDependencies.dependentTaskId, taskRows.taskId),
                    eq(executionDependencies.sourceTaskId, task.taskId),
                  ),
                ),
            ),
          ),
        )
        .all()
        .pipe(
          Effect.mapError(
            journalPersistence(
              "The Task's indexed open child could not be read.",
            ),
          ),
        )
      if (open.some((child) => !child.recurring)) return "finishing"
      if (open.length > 0) return "watching"
    }
    return "waiting"
  })
}
