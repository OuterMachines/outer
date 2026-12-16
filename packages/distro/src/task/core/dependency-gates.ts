import { isCommandChildOf } from "#outer/task/core/command-child"
import { storedTaskOfRow } from "#outer/execution-core/task-rows"
import { crashHeld } from "#outer/execution-core/crash-hold"
import { GatewayRecordSchema } from "@outer/gate/contracts/common"
import { taskAttemptsOfHeld } from "#outer/task/persistence/task-attempts"
import {
  cachedTaskRows,
  noteTaskRowsRead,
} from "#outer/task/persistence/task-row-cache"
import {
  type HeldTaskRow,
  keptTaskRow,
  type TaskRowMark,
  taskRowReaderOf,
  taskRowSeenAt,
  taskRowValueFamily,
} from "#outer/task/persistence/task-row-generations"
import { tableReadFamily } from "#outer/database/table-read-cache"
import {
  type TaskDependency,
  type TaskRecord,
  type TaskResultValue,
  type TaskSettlement,
} from "@outer/gate/contracts/task"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import type {
  AskingDependency,
  ExternalDependencyResult,
  TaskDependencyRefusal,
  TaskDependencyResult,
} from "@outer/invocation-kernel/scheduler/internal/task-dependencies"
import {
  computerHoldingElsewhere,
  QUESTION_HOLDER_UNKNOWN,
  questionsAskedIn,
} from "#outer/task/core/asked-questions"
import { and, asc, eq, inArray } from "drizzle-orm"
import { Effect, Option, Schema, type Types } from "effect"
import { outerTaskReturns } from "#outer/database/task-return-schema"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { executionInputs } from "#outer/execution-core/schema"
import { dependenciesOf } from "#outer/execution-core/dependencies"
import type { ReleasedResult, StartGate } from "#outer/execution-core/ports"
import { type JournalContent, readJournalContent } from "#outer/journal/content"
import {
  readJournalEntries,
  readJournalEntry,
} from "#outer/journal/record-reads"
import { journalSpaceScope } from "#outer/journal/entry"
import {
  TaskRevisionPublishedSchema,
  taskRevisedKind,
} from "#outer/task/persistence/task-stream"
import {
  decodeAdmittedTaskReturn,
  type AdmittedTaskReturn,
} from "#outer/task/core/return-kinds"
import { answerApproves } from "#outer/task/authority/request-approval"
import { parentTaskIdOf } from "#outer/task/core/task-parent"
import { startsAgain } from "#outer/task/core/starts-again"
import { stampTurnFrom } from "#outer/conversation/turn-from"
import { currentTaskOutput } from "#outer/task/outputs/task-outputs"
import { programResultText } from "#outer/task/persistence/program-result"
import { requestAnswerAwaitsDomain } from "#outer/task/persistence/request-task-projection"
import {
  accountEditNotAskedText,
  landedOnText,
  landingNotesOf,
  mergeClashedText,
  mergeSetAsideText,
} from "#outer/task/projections/messages"
import { compareCanonicalText } from "@outer/utils/canonical-json"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { makeWeighedCache } from "#outer/util/weighed-cache"
import { afterSqliteTransactionCommit } from "#outer/database/sqlite-transaction"

export const OWNER_FOLDER_PIN_REQUEST_PREFIX = "owner-folder-pin:"

export type UpstreamTask = {
  readonly taskId: string
  readonly settlement: TaskSettlement | null
  readonly resultRef: string | null
  readonly requestId?: string
  readonly askedBy?: string
  readonly hostRaised?: true
  readonly hostWait?: true
  readonly resultValues?: ReadonlyArray<TaskResultValue>
  readonly externalResult?: ExternalDependencyResult
  readonly refusal?: TaskDependencyRefusal
  readonly resultBody?: string
  readonly crashed?: true
  readonly done?: true
  readonly standing?: true
  readonly recurring?: true
  readonly asking?: AskingDependency
  readonly wakesOwn?: true
  readonly commandChild?: true
}

export type GatedResult = Omit<TaskDependencyResult, "from">

export type GateState = {
  readonly dependency: TaskDependency
  readonly hostWait: boolean
  readonly wakesOwn: boolean
  readonly commandChild: boolean
  readonly recurring: boolean
  readonly result: GatedResult | null
  readonly consumed: boolean
}

function latestAttemptOf(task: Pick<TaskRecord, "attempts">) {
  return task.attempts.reduce<TaskRecord["attempts"][number] | undefined>(
    (latest, attempt) =>
      latest === undefined ||
      compareCanonicalText(
        latest.metrics.time.startedAt ?? latest.attemptId,
        attempt.metrics.time.startedAt ?? attempt.attemptId,
      ) <= 0
        ? attempt
        : latest,
    undefined,
  )
}

function resultAttemptOf(
  task: Pick<TaskRecord, "attempts" | "currentRevision" | "settlement">,
) {
  const revisionAttemptId =
    task.settlement === null ? task.currentRevision?.attemptId : undefined
  return revisionAttemptId === undefined
    ? latestAttemptOf(task)
    : task.attempts.find(
        (candidate) => candidate.attemptId === revisionAttemptId,
      )
}

export function resultValuesOf(
  task: Pick<TaskRecord, "attempts" | "settlement" | "currentRevision">,
): ReadonlyArray<TaskResultValue> {
  const settlement = task.settlement ?? task.currentRevision?.settlement
  return settlement?.terminalOutcome?.kind === "succeeded"
    ? (resultAttemptOf(task)?.settlement?.values ?? [])
    : []
}

function closedResultRef(task: TaskRecord) {
  const latest = latestAttemptOf(task)
  return latest !== undefined &&
    latest.settlement?.lifecycle === "terminal" &&
    latest.condition !== "crashed" &&
    latest.condition !== "interrupted"
    ? latest.attemptId
    : task.taskId
}

function crashedFor(
  task: TaskRecord,
  readerTaskId: string,
  crashHeld: boolean,
): { readonly settlement: TaskSettlement; readonly ref: string } | null {
  if (parentTaskIdOf(task) !== readerTaskId) return null
  const latest = latestAttemptOf(task)
  const ended = latest?.settlement
  if (
    latest?.condition !== "crashed" ||
    startsAgain(latest) ||
    ended === null ||
    ended === undefined ||
    (task.standing === true && !crashHeld)
  )
    return null
  return {
    ref: latest.attemptId,
    settlement: {
      lifecycle: "terminal",
      terminalOutcome: {
        kind: "failed",
        summary:
          ended.terminalOutcome?.summary ?? "The Task's Attempt crashed.",
        recordedAt: ended.recordedAt,
        evidenceRefs: ended.evidenceRefs,
      },
      continuation: null,
      failureClass: "infrastructure_failure",
      resourceUsage: ended.resourceUsage,
      evidenceRefs: ended.evidenceRefs,
      sequence: ended.sequence,
      recordedAt: ended.recordedAt,
    },
  }
}

export function upstreamOf(
  task: TaskRecord,
  readerTaskId: string,
  crashHeld = false,
): UpstreamTask {
  const released = (): Pick<
    UpstreamTask,
    "settlement" | "resultRef" | "crashed" | "done" | "standing"
  > => {
    if (requestAnswerAwaitsDomain(task))
      return { settlement: null, resultRef: null }
    if (task.settlement?.lifecycle === "terminal")
      return { settlement: task.settlement, resultRef: closedResultRef(task) }
    const crashed = crashedFor(task, readerTaskId, crashHeld)
    if (crashed !== null)
      return {
        settlement: crashed.settlement,
        resultRef: crashed.ref,
        crashed: true,
      }
    if (
      task.currentRevision !== undefined &&
      (task.standing === true || parentTaskIdOf(task) === readerTaskId)
    )
      return {
        settlement: task.currentRevision.settlement,
        resultRef: task.currentRevision.attemptId,
        ...(task.standing === true
          ? { standing: true as const }
          : { done: true as const }),
      }
    return { settlement: null, resultRef: null }
  }
  const facts: Types.Mutable<UpstreamTask> = {
    taskId: task.taskId,
    ...released(),
  }
  if (task.standing === true && task.triggers !== undefined)
    facts.recurring = true
  if (isCommandChildOf(task, readerTaskId)) {
    facts.wakesOwn = true
    facts.commandChild = true
  }
  if (task.external?.kind === "request") {
    facts.requestId = task.external.requestId
    if (task.external.askingTaskId !== undefined)
      facts.askedBy = task.external.askingTaskId
    if (task.external.askingAttemptId === null)
      if (task.external.requestId.startsWith(OWNER_FOLDER_PIN_REQUEST_PREFIX))
        facts.hostWait = true
      else facts.hostRaised = true
    else if (task.external.askingTaskId === readerTaskId) facts.wakesOwn = true
  }
  return facts
}

type LoadedRecord = { readonly spaceId: string; readonly task: TaskRecord }

const RECORDS_KEPT = 4_096
const RECORD_TEXT_KEPT = 32 * 1024 * 1024

const keptRecords = taskRowValueFamily<{
  readonly record: LoadedRecord
  readonly text: number
}>({
  entries: RECORDS_KEPT,
  bytes: RECORD_TEXT_KEPT,
  weigh: (kept) => kept.text,
})

function heldRowText(held: HeldTaskRow) {
  let text =
    typeof held.attempts === "string"
      ? held.attempts.length
      : held.attempts.reduce(
          (length, attempt) => length + (attempt.viewJson?.length ?? 0),
          0,
        )
  for (const value of Object.values(held.row))
    if (typeof value === "string") text += value.length
  return text
}

export function loadRecords(
  database: SqliteGatewayDatabaseService,
  taskIds: ReadonlyArray<string>,
) {
  return Effect.gen(function* () {
    if (taskIds.length === 0) return []
    const reader = yield* taskRowReaderOf(database)
    const wanted = [...new Set(taskIds)]
    const found = new Map<string, LoadedRecord>()
    const unheld = new Map<string, TaskRowMark>()
    for (const taskId of wanted) {
      const kept = keptRecords.kept(database, taskId, reader)
      if (kept.value === undefined) unheld.set(taskId, kept.mark)
      else found.set(taskId, kept.value.record)
    }
    if (found.size > 0) yield* noteTaskRowsRead
    if (unheld.size > 0) {
      const held = yield* cachedTaskRows(database, [...unheld.keys()])
      for (const [taskId, mark] of unheld) {
        const read = held.get(taskId)
        if (read === undefined) continue
        const record: LoadedRecord = {
          spaceId: read.row.spaceId,
          task: {
            ...(yield* storedTaskOfRow(database, read.row)),
            ...(yield* taskAttemptsOfHeld(database, taskId, read.attempts)),
          },
        }
        keptRecords.keep(
          database,
          taskId,
          mark,
          { record, text: heldRowText(read) },
          reader,
        )
        found.set(taskId, record)
      }
    }
    return wanted.flatMap((taskId) => {
      const record = found.get(taskId)
      return record === undefined ? [] : [record]
    })
  })
}

function resultTextOf(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly task: TaskRecord
}) {
  return Effect.gen(function* () {
    const listed = yield* currentTaskOutput({
      database: input.database,
      task: input.task,
    })
    const output = listed?.output
    const attempt = resultAttemptOf(input.task)
    return {
      text:
        output?.body ??
        output?.summary ??
        programResultText({ taskId: input.task.taskId, attempt }),
      writtenAt:
        output?.recordedAt ??
        attempt?.settlement?.recordedAt ??
        (input.task.settlement ?? input.task.currentRevision?.settlement)
          ?.recordedAt,
    }
  })
}

function releasedTaskVersion(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly task: TaskRecord
  readonly resultRef: string
  readonly settlementRef?: string
}) {
  return Effect.gen(function* () {
    if (upstreamOf(input.task, "").resultRef === input.resultRef)
      return input.task
    const crashed = input.task.attempts.find(
      (attempt) =>
        attempt.attemptId === input.resultRef &&
        attempt.condition === "crashed",
    )
    if (crashed !== undefined) {
      const crashStarted = crashed.metrics.time.startedAt ?? crashed.attemptId
      return {
        ...input.task,
        attempts: input.task.attempts.filter(
          (attempt) =>
            compareCanonicalText(
              attempt.metrics.time.startedAt ?? attempt.attemptId,
              crashStarted,
            ) <= 0,
        ),
      }
    }
    if (
      !input.task.attempts.some(
        (attempt) => attempt.attemptId === input.resultRef,
      )
    )
      return null
    const entries =
      input.settlementRef === undefined
        ? yield* readJournalEntries({
            database: input.database,
            scope: journalSpaceScope(input.task.identity.spaceId),
            groups: ["conversation"],
            subject: input.task.taskId,
            recordSchemaVersions: taskRevisedKind.recordSchemaVersions,
          })
        : [
            yield* readJournalEntry({
              database: input.database,
              entryId: input.settlementRef,
            }),
          ]
    for (const entry of entries) {
      if (
        entry === null ||
        entry.kind !== taskRevisedKind.kind ||
        entry.subject !== input.task.taskId
      )
        continue
      const metadata = Schema.decodeUnknownOption(
        Schema.Struct({ attemptId: Schema.String }),
      )(entry.value)
      if (
        Option.isNone(metadata) ||
        metadata.value.attemptId !== input.resultRef
      )
        continue
      const content = yield* readJournalContent({
        database: input.database,
        digests: entry.content,
      })
      const { revision } = yield* Schema.decodeUnknownEffect(
        TaskRevisionPublishedSchema,
      )(content.get(entry.content[0] ?? ""))
      return {
        ...input.task,
        settlement: null,
        currentRevision: {
          ...revision,
          settlement: { ...revision.settlement, entryRef: entry.entryId },
        },
        currentOutputId: revision.outputId,
      }
    }
    return null
  })
}

function consumedResultRefs(
  database: SqliteGatewayDatabaseService,
  taskId: string,
) {
  return database.db
    .select({ ref: executionInputs.ref })
    .from(executionInputs)
    .where(
      and(
        eq(executionInputs.taskId, taskId),
        eq(executionInputs.kind, "result"),
      ),
    )
    .all()
    .pipe(
      Effect.map(
        (rows): ReadonlySet<string> => new Set(rows.map((row) => row.ref)),
      ),
    )
}

const keptDependencyRows =
  tableReadFamily<Effect.Success<ReturnType<typeof dependenciesOf>>>(1024)
const keptConsumedRefs = tableReadFamily<ReadonlySet<string>>(1024)
const keptReturnRows =
  tableReadFamily<ReadonlyArray<typeof outerTaskReturns.$inferSelect>>(1024)

export function directGateReads(database: SqliteGatewayDatabaseService) {
  return {
    dependencies: (taskId: string) =>
      keptDependencyRows(database).read(
        taskId,
        "",
        dependenciesOf([taskId]).pipe(
          Effect.provideService(SqliteGatewayDatabase, database),
        ),
      ),
    consumed: (taskId: string) =>
      keptConsumedRefs(database).read(
        taskId,
        "",
        consumedResultRefs(database, taskId),
      ),
    records: (taskIds: ReadonlyArray<string>) => loadRecords(database, taskIds),
    returns: (input: {
      readonly readerTaskId: string
      readonly sources: ReadonlyArray<string>
    }) =>
      keptReturnRows(database).read(
        JSON.stringify(input.sources),
        "",
        database.db
          .select()
          .from(outerTaskReturns)
          .where(inArray(outerTaskReturns.sourceTaskId, [...input.sources]))
          .orderBy(asc(outerTaskReturns.admittedAt))
          .all(),
      ),
    content: (digests: ReadonlyArray<string>) =>
      readJournalContent({ database, digests }).pipe(
        Effect.map((content): JournalContent => content),
      ),
  }
}

type TaskGateReads = ReturnType<typeof directGateReads>

export function treeGateReads(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly tasks: ReadonlyArray<{
    readonly spaceId: string
    readonly task: TaskRecord
  }>
}) {
  return Effect.gen(function* () {
    const direct = directGateReads(input.database)
    const held = new Map(
      input.tasks.map((loaded) => [loaded.task.taskId, loaded] as const),
    )
    const dependents = input.tasks
      .filter((loaded) => loaded.task.dependsOn.length > 0)
      .map((loaded) => loaded.task.taskId)
    const dependencyRows =
      dependents.length === 0
        ? []
        : yield* dependenciesOf(dependents).pipe(
            Effect.provideService(SqliteGatewayDatabase, input.database),
          )
    const consumedRows =
      dependents.length === 0
        ? []
        : yield* input.database.db
            .select({
              taskId: executionInputs.taskId,
              ref: executionInputs.ref,
            })
            .from(executionInputs)
            .where(
              and(
                inArray(executionInputs.taskId, dependents),
                eq(executionInputs.kind, "result"),
              ),
            )
            .all()
    const sources = new Set(dependencyRows.map((row) => row.sourceTaskId))
    const returnRows =
      sources.size === 0
        ? []
        : yield* input.database.db
            .select()
            .from(outerTaskReturns)
            .where(inArray(outerTaskReturns.sourceTaskId, [...sources]))
            .orderBy(asc(outerTaskReturns.admittedAt))
            .all()
    const dependencies = new Map<
      string,
      Array<(typeof dependencyRows)[number]>
    >()
    for (const row of dependencyRows)
      dependencies.set(row.dependentTaskId, [
        ...(dependencies.get(row.dependentTaskId) ?? []),
        row,
      ])
    const consumed = new Map<string, Set<string>>()
    for (const row of consumedRows)
      consumed.set(
        row.taskId,
        (consumed.get(row.taskId) ?? new Set()).add(row.ref),
      )
    const preloaded = new Set(dependents)
    const reads: TaskGateReads = {
      dependencies: (taskId) =>
        held.has(taskId)
          ? Effect.succeed(
              preloaded.has(taskId) ? (dependencies.get(taskId) ?? []) : [],
            )
          : direct.dependencies(taskId),
      consumed: (taskId) =>
        held.has(taskId)
          ? Effect.succeed<ReadonlySet<string>>(
              consumed.get(taskId) ?? new Set<string>(),
            )
          : direct.consumed(taskId),
      records: (taskIds) =>
        Effect.gen(function* () {
          const unheld = [...new Set(taskIds)].filter(
            (taskId) => !held.has(taskId),
          )
          const read = yield* direct.records(unheld)
          const found = new Map([
            ...held,
            ...read.map((loaded) => [loaded.task.taskId, loaded] as const),
          ])
          return [...new Set(taskIds)].flatMap((taskId) => {
            const loaded = found.get(taskId)
            return loaded === undefined ? [] : [loaded]
          })
        }),
      returns: (query) =>
        query.sources.every((taskId) => sources.has(taskId))
          ? Effect.succeed(
              returnRows.filter((row) =>
                query.sources.includes(row.sourceTaskId),
              ),
            )
          : direct.returns(query),
      content: direct.content,
    }
    return reads
  })
}

export function loadUpstreamTask(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskIds: ReadonlyArray<string>
  readonly readerTaskId: string
  readonly content: boolean
  readonly contentRefs?: ReadonlySet<string> | undefined
  readonly resultRef?: string
  readonly settlementRef?: string
  readonly reads?: TaskGateReads | undefined
}) {
  return Effect.gen(function* () {
    const reads = input.reads ?? directGateReads(input.database)
    const loaded = yield* reads.records(input.taskIds)
    const wantsContent = (facts: UpstreamTask) =>
      input.content &&
      (input.contentRefs === undefined ||
        (facts.resultRef !== null && input.contentRefs.has(facts.resultRef)))
    const upstream = new Map<string, UpstreamTask>()
    const readerSpaceId = input.content
      ? (yield* input.database.db
          .select({ spaceId: taskRows.spaceId })
          .from(taskRows)
          .where(eq(taskRows.taskId, input.readerTaskId))
          .get())?.spaceId
      : undefined
    const otherSpaces = new Map(
      readerSpaceId === undefined
        ? []
        : (yield* input.database.db
            .select({
              spaceId: outerUserSpaces.id,
              name: outerUserSpaces.displayName,
            })
            .from(outerUserSpaces)
            .where(
              inArray(outerUserSpaces.id, [
                ...new Set(
                  loaded
                    .map((held) => held.spaceId)
                    .filter((spaceId) => spaceId !== readerSpaceId),
                ),
              ]),
            )
            .all()).map((row) => [row.spaceId, row.name]),
    )
    for (const { task: current, spaceId } of loaded) {
      const task =
        input.resultRef === undefined
          ? current
          : yield* releasedTaskVersion({
              ...input,
              task: current,
              resultRef: input.resultRef,
            })
      if (task === null) continue
      const facts: Types.Mutable<UpstreamTask> = upstreamOf(
        task,
        input.readerTaskId,
        task.standing === true &&
          parentTaskIdOf(task) === input.readerTaskId &&
          latestAttemptOf(task)?.condition === "crashed" &&
          (yield* crashHeld(
            input.database,
            task.taskId,
            latestAttemptOf(task)?.attemptId,
          )),
      )
      upstream.set(task.taskId, facts)
      const settlement = facts.settlement
      if (settlement?.lifecycle !== "terminal") continue
      const externalResult = settlement.externalResult
      if (externalResult !== undefined) {
        const mayRead =
          task.external?.kind !== "request" ||
          task.external.askingTaskId === input.readerTaskId
        const body =
          externalResult.bodyRef === null || !mayRead
            ? undefined
            : (yield* reads.content([externalResult.bodyRef])).get(
                externalResult.bodyRef,
              )
        facts.externalResult = {
          kind: externalResult.kind,
          outcome: externalResult.outcome,
          response:
            body === undefined
              ? null
              : yield* Schema.decodeUnknownEffect(GatewayRecordSchema)(body),
          ...(externalResult.kind === "request" &&
          externalResult.applied !== undefined
            ? { applied: externalResult.applied }
            : {}),
        }
        continue
      }
      if (!wantsContent(facts)) continue
      const told = yield* resultTextOf({ database: input.database, task })
      const otherSpace = otherSpaces.get(spaceId)
      const notes = [
        ...landingNotesOf(task).flatMap((note) =>
          note.kind === "account_edit_not_asked"
            ? [accountEditNotAskedText(note)]
            : note.kind === "merge_clashed"
              ? [mergeClashedText(note.paths)]
              : note.kind === "merge_set_aside"
                ? [mergeSetAsideText(note)]
                : note.kind === "landed_on"
                  ? [landedOnText(note)]
                  : [],
        ),
        ...(yield* rulesChangeNotes({
          task,
          reads,
          writtenAt: told.writtenAt,
        })),
        ...(otherSpace === undefined
          ? []
          : [
              `It ran in another Space, ${otherSpace}: the changes it merged are in that Space's folder, not in this Task's.`,
            ]),
      ]
      const body =
        notes.length === 0
          ? told.text
          : [told.text ?? settlement.terminalOutcome?.summary ?? "", ...notes]
              .filter((part) => part.trim() !== "")
              .join("\n\n")
      if (body !== undefined) facts.resultBody = body
      const values = resultValuesOf(task)
      if (values.length > 0) facts.resultValues = values
    }
    yield* returnedUpstream({ ...input, reads, loaded, upstream })
    for (const facts of upstream.values()) {
      const settlement = facts.settlement
      if (
        settlement?.lifecycle !== "terminal" ||
        facts.resultRef === null ||
        facts.externalResult !== undefined ||
        facts.crashed === true ||
        !wantsContent(facts)
      )
        continue
      const asked = yield* questionsAskedIn({
        database: input.database,
        taskId: facts.taskId,
        attemptId: facts.resultRef,
        openAt: settlement.recordedAt,
      })
      const spaceId = asked[0]?.spaceId
      if (spaceId === undefined) continue
      const questions = yield* Effect.forEach(
        asked,
        ({ spaceId: _spaceId, ...question }) =>
          question.answered
            ? Effect.succeed(question)
            : computerHoldingElsewhere({
                taskId: question.requestTaskId,
                spaceId,
              }).pipe(
                Effect.map((computer) =>
                  computer === "unknown"
                    ? { ...question, heldElsewhere: QUESTION_HOLDER_UNKNOWN }
                    : question,
                ),
              ),
      )
      const source = loaded.find(
        (held) => held.task.taskId === facts.taskId,
      )?.task
      upstream.set(facts.taskId, {
        ...facts,
        asking: {
          questions,
          cancelable: true,
          settleable:
            source !== undefined &&
            parentTaskIdOf(source) === input.readerTaskId,
        },
      })
    }
    return upstream
  })
}

export function rulesChangeNotes(input: {
  readonly task: Pick<TaskRecord, "dependsOn">
  readonly reads: TaskGateReads
  readonly writtenAt: string | undefined
}) {
  return Effect.gen(function* () {
    const requests = (yield* input.reads.records(
      input.task.dependsOn.map((dependency) => dependency.taskId),
    )).flatMap(({ task }) => {
      const result = task.settlement?.externalResult
      return task.external?.kind === "request" &&
        task.external.requestId.startsWith("space-rules:") &&
        result?.kind === "request" &&
        result.outcome === "answered" &&
        result.bodyRef !== null &&
        answeredAfter(task.settlement?.recordedAt, input.writtenAt)
        ? [{ result, bodyRef: result.bodyRef }]
        : []
    })
    const bodies = yield* input.reads.content(
      requests.map((request) => request.bodyRef),
    )
    return requests.map(({ result, bodyRef }) =>
      answerApproves(bodies.get(bodyRef)) && result.applied?.refusal == null
        ? "After this was written, the rules change this Task asked for was approved and applied."
        : "After this was written, the rules change this Task asked for was denied or not applied, so it is not in effect.",
    )
  })
}

function answeredAfter(
  answeredAt: string | undefined,
  writtenAt: string | undefined,
) {
  return (
    answeredAt === undefined ||
    writtenAt === undefined ||
    compareCanonicalText(answeredAt, writtenAt) > 0
  )
}

function returnedUpstream(input: {
  readonly reads: TaskGateReads
  readonly taskIds: ReadonlyArray<string>
  readonly readerTaskId: string
  readonly loaded: ReadonlyArray<{
    readonly spaceId: string
    readonly task: TaskRecord
  }>
  readonly upstream: Map<string, UpstreamTask>
  readonly resultRef?: string
}) {
  return Effect.gen(function* () {
    if (input.taskIds.length === 0) return
    const [reader] = yield* input.reads.records([input.readerTaskId])
    const sameSpace = new Set(
      input.loaded.flatMap((source) =>
        source.spaceId === reader?.spaceId ? [source.task.taskId] : [],
      ),
    )
    const foreign = input.taskIds.filter((taskId) => !sameSpace.has(taskId))
    if (foreign.length === 0) return
    const returned = yield* input.reads.returns({
      readerTaskId: input.readerTaskId,
      sources: foreign,
    })
    const named = new Set([
      input.readerTaskId,
      ...(reader?.task.returnTo === undefined
        ? []
        : [reader.task.returnTo.taskId]),
    ])
    const others = [
      ...new Set([
        ...returned.map((row) => row.taskId),
        ...input.loaded.flatMap(({ task }) =>
          task.returnTo === undefined ? [] : [task.returnTo.taskId],
        ),
      ]),
    ].filter((taskId) => !named.has(taskId))
    const siblings = new Set(
      reader === undefined || others.length === 0
        ? []
        : (yield* input.reads.records(others)).flatMap(({ task }) =>
            task.rootRef.taskId === reader.task.rootRef.taskId
              ? [task.taskId]
              : [],
          ),
    )
    const receives = (taskId: string) =>
      named.has(taskId) || siblings.has(taskId)
    for (const { spaceId, task } of input.loaded)
      if (
        spaceId !== reader?.spaceId &&
        task.returnTo !== undefined &&
        receives(task.returnTo.taskId)
      )
        input.upstream.set(task.taskId, {
          taskId: task.taskId,
          settlement: null,
          resultRef: null,
        })
    const newest = new Map<string, AdmittedTaskReturn>()
    for (const row of returned) {
      if (!receives(row.taskId)) continue
      const returned = yield* decodeAdmittedTaskReturn(row.valueJson)
      if (
        input.resultRef !== undefined &&
        returned.sourceResultRef !== input.resultRef
      )
        continue
      const previous = newest.get(returned.sourceTaskId)
      if (
        previous === undefined ||
        returned.settlement.sequence > previous.settlement.sequence
      )
        newest.set(returned.sourceTaskId, returned)
    }
    for (const returned of newest.values()) {
      if ("withheld" in returned) {
        input.upstream.set(returned.sourceTaskId, {
          taskId: returned.sourceTaskId,
          settlement: returned.settlement,
          resultRef: returned.sourceResultRef,
        })
        continue
      }
      const facts: Types.Mutable<UpstreamTask> = {
        taskId: returned.sourceTaskId,
        settlement: returned.settlement,
        resultRef: returned.sourceResultRef,
        resultBody: returned.body,
      }
      if (returned.values !== undefined) facts.resultValues = returned.values
      if (returned.refusal !== undefined) facts.refusal = returned.refusal
      input.upstream.set(returned.sourceTaskId, facts)
    }
  })
}

function externalResultSummary(result: ExternalDependencyResult) {
  const summary = `${result.kind} ${result.outcome}: ${JSON.stringify(result.response)}`
  const refusal = result.applied?.refusal
  return refusal === undefined || refusal === null
    ? summary
    : `${summary}; the domain refused what the answer permits (${refusal.code}): ${refusal.message}`
}

function deadlineRef(sourceTaskId: string) {
  return `${sourceTaskId}#deadline`
}

function settledResult(input: {
  readonly dependency: TaskDependency
  readonly facts: UpstreamTask | undefined
}): GatedResult | null {
  const facts = input.facts
  const settlement = facts?.settlement
  const outcome = settlement?.terminalOutcome?.kind
  if (
    facts === undefined ||
    settlement === null ||
    settlement === undefined ||
    settlement.lifecycle !== "terminal" ||
    outcome === undefined ||
    facts.resultRef === null
  )
    return null
  const result: Types.Mutable<GatedResult> = {
    taskId: input.dependency.taskId,
    outcome,
    summary:
      facts.externalResult === undefined
        ? (settlement.terminalOutcome?.summary ?? outcome)
        : externalResultSummary(facts.externalResult),
    settlementRef: settlement.entryRef ?? facts.resultRef,
    releaseRef: facts.resultRef,
    evidenceRefs: settlement.evidenceRefs,
  }
  if (facts.externalResult !== undefined)
    result.externalResult = facts.externalResult
  if (facts.refusal !== undefined) result.refusal = facts.refusal
  if (facts.crashed === true) result.crashed = true
  if (facts.done === true) result.done = true
  if (facts.asking !== undefined) result.asking = facts.asking
  if (facts.standing === true) result.standing = true
  if (facts.resultBody !== undefined && facts.externalResult === undefined)
    result.resultBody = facts.resultBody
  return result
}

function gateResult(input: {
  readonly dependency: TaskDependency
  readonly facts: UpstreamTask | undefined
  readonly at: string
}): GatedResult | null {
  const settled = settledResult(input)
  const deadline = input.dependency.deadline
  if (
    deadline === undefined ||
    input.at < deadline ||
    (settled !== null &&
      (input.facts?.settlement?.recordedAt ?? input.at) <= deadline)
  )
    return settled
  const ref = deadlineRef(input.dependency.taskId)
  return {
    taskId: input.dependency.taskId,
    outcome: "failed",
    summary: `Task ${input.dependency.taskId} did not settle before its deadline ${deadline}.`,
    settlementRef: ref,
    releaseRef: ref,
    evidenceRefs: [],
  }
}

const CLOSED_GATE_TASKS_KEPT = 4096
const CLOSED_GATE_BYTES = 32 * 1024 * 1024
const closedGateSources = makeWeighedCache<string, Map<string, string>>({
  entries: CLOSED_GATE_TASKS_KEPT,
  bytes: CLOSED_GATE_BYTES,
  weigh: (sources) => 64 + sources.size * 320,
})

function closedGateKey(
  database: SqliteGatewayDatabaseService,
  dependentTaskId: string,
) {
  return `${database.path}\u0000${dependentTaskId}`
}

function settledForGood(facts: UpstreamTask | undefined) {
  return (
    facts !== undefined &&
    facts.settlement?.lifecycle === "terminal" &&
    facts.requestId === undefined &&
    facts.hostRaised !== true &&
    facts.hostWait !== true &&
    facts.crashed !== true &&
    facts.done !== true &&
    facts.standing !== true &&
    facts.recurring !== true &&
    facts.externalResult === undefined
  )
}

function rememberClosedGates(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly dependentTaskId: string
  readonly closing: ReadonlyArray<{
    readonly sourceTaskId: string
    readonly releaseRef: string
  }>
}) {
  if (input.closing.length === 0) return Effect.void
  return afterSqliteTransactionCommit(
    Effect.sync(() => {
      const key = closedGateKey(input.database, input.dependentTaskId)
      const sources = closedGateSources.get(key) ?? new Map<string, string>()
      for (const closed of input.closing)
        sources.set(closed.sourceTaskId, closed.releaseRef)
      closedGateSources.set(key, sources)
    }),
    input.database,
    `task-gates-closed:${input.dependentTaskId}`,
  )
}

const OPEN_GATE_DEPENDENTS_KEPT = 4096
const OPEN_GATE_BYTES = 32 * 1024 * 1024

type HeldUpstream = {
  readonly mark: TaskRowMark
  readonly facts: UpstreamTask
}

const openGateUpstream = makeWeighedCache<string, Map<string, HeldUpstream>>({
  entries: OPEN_GATE_DEPENDENTS_KEPT,
  bytes: OPEN_GATE_BYTES,
  weigh: (held) => 64 + held.size * 256,
})

function upstreamByMark(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly readerTaskId: string
  readonly taskIds: ReadonlyArray<string>
  readonly reads: TaskGateReads
}) {
  return Effect.gen(function* () {
    const reader = yield* taskRowReaderOf(input.database)
    if (reader.kind === "write") {
      return yield* loadUpstreamTask({
        database: input.database,
        taskIds: input.taskIds,
        readerTaskId: input.readerTaskId,
        content: false,
        reads: input.reads,
      })
    }
    const key = closedGateKey(input.database, input.readerTaskId)
    const held = openGateUpstream.get(key) ?? new Map<string, HeldUpstream>()
    const upstream = new Map<string, UpstreamTask>()
    const marks = new Map<string, TaskRowMark>()
    const stale: Array<string> = []
    for (const taskId of input.taskIds) {
      const mark = keptTaskRow(input.database, taskId, reader).mark
      const known = held.get(taskId)
      const visible =
        reader.kind === "none" ||
        taskRowSeenAt(input.database, taskId, reader.openedAt)
      if (
        visible &&
        known !== undefined &&
        known.mark.epoch === mark.epoch &&
        known.mark.generation === mark.generation
      ) {
        upstream.set(taskId, known.facts)
        continue
      }
      marks.set(taskId, mark)
      stale.push(taskId)
    }
    if (stale.length === 0) return upstream
    const loaded = yield* loadUpstreamTask({
      database: input.database,
      taskIds: stale,
      readerTaskId: input.readerTaskId,
      content: false,
      reads: input.reads,
    })
    const [owner] = yield* input.reads.records([input.readerTaskId])
    const local = new Set(
      (yield* input.reads.records(stale)).flatMap((record) =>
        record.spaceId === owner?.spaceId ? [record.task.taskId] : [],
      ),
    )
    const next = new Map(held)
    for (const taskId of stale) {
      const facts = loaded.get(taskId)
      const mark = marks.get(taskId)
      if (facts !== undefined) upstream.set(taskId, facts)
      const cacheable =
        reader.kind === "none" ||
        taskRowSeenAt(input.database, taskId, reader.openedAt)
      if (
        facts === undefined ||
        mark === undefined ||
        !local.has(taskId) ||
        !cacheable
      )
        next.delete(taskId)
      else next.set(taskId, { mark, facts })
    }
    openGateUpstream.set(key, next)
    return upstream
  })
}

export function startGatesOf(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly task: Pick<TaskRecord, "taskId" | "lineage"> &
    Partial<Pick<TaskRecord, "dependsOn">>
  readonly at: string
  readonly content?: boolean
  readonly contentRefs?: ReadonlySet<string> | undefined
  readonly reads?: TaskGateReads | undefined
  readonly open?: boolean
}) {
  return Effect.gen(function* () {
    if (input.task.dependsOn?.length === 0)
      return {
        gates: new Array<GateState>(),
        upstream: new Map<string, UpstreamTask>(),
        closed: 0,
      }
    const reads = input.reads ?? directGateReads(input.database)
    const rows = yield* reads.dependencies(input.task.taskId)
    const closed = closedGateSources.get(
      closedGateKey(input.database, input.task.taskId),
    )
    const wanted = input.contentRefs
    const read =
      input.open === true && closed !== undefined
        ? rows.filter((row) => {
            const releaseRef = closed.get(row.sourceTaskId)
            return (
              releaseRef === undefined ||
              (wanted !== undefined && wanted.has(releaseRef))
            )
          })
        : rows
    const upstream =
      input.open === true &&
      input.content !== true &&
      input.contentRefs === undefined &&
      input.reads === undefined
        ? yield* upstreamByMark({
            database: input.database,
            readerTaskId: input.task.taskId,
            taskIds: read.map((row) => row.sourceTaskId),
            reads,
          })
        : yield* loadUpstreamTask({
            database: input.database,
            taskIds: read.map((row) => row.sourceTaskId),
            readerTaskId: input.task.taskId,
            content: input.content === true,
            contentRefs: input.contentRefs,
            reads,
          })
    const consumed = yield* reads.consumed(input.task.taskId)
    const closing: Array<{
      readonly sourceTaskId: string
      readonly releaseRef: string
    }> = []
    const gates = read.flatMap((row): ReadonlyArray<GateState> => {
      const deadlineConsumed = consumed.has(deadlineRef(row.sourceTaskId))
      const dependency: TaskDependency = {
        taskId: row.sourceTaskId,
        ...(row.deadline === null ? {} : { deadline: row.deadline }),
      }
      const facts = upstream.get(row.sourceTaskId)
      const result = gateResult({
        dependency,
        facts: deadlineConsumed ? undefined : facts,
        at: deadlineConsumed ? (row.deadline ?? input.at) : input.at,
      })
      const gate: GateState = {
        dependency,
        hostWait: facts?.hostWait === true,
        wakesOwn: facts?.wakesOwn === true,
        commandChild: facts?.commandChild === true,
        recurring: facts?.recurring === true,
        result,
        consumed: result !== null && consumed.has(result.releaseRef),
      }
      if (
        result !== null &&
        gate.consumed &&
        !gate.hostWait &&
        facts?.hostRaised !== true &&
        (deadlineConsumed || settledForGood(facts)) &&
        closed?.has(row.sourceTaskId) !== true
      )
        closing.push({
          sourceTaskId: row.sourceTaskId,
          releaseRef: result.releaseRef,
        })
      return [gate]
    })
    yield* rememberClosedGates({
      database: input.database,
      dependentTaskId: input.task.taskId,
      closing,
    })
    return { gates, upstream, closed: rows.length - read.length }
  })
}

export function releasedGates(gates: ReadonlyArray<GateState>) {
  return gates.filter((gate) => !gate.hostWait)
}

export function pendingResults(gates: ReadonlyArray<GateState>) {
  return releasedGates(gates).flatMap((gate) =>
    gate.result !== null && !gate.consumed ? [gate.result] : [],
  )
}

export function gatesWaiting(gates: ReadonlyArray<GateState>) {
  return releasedGates(gates).some(
    (gate) => gate.result === null && !gate.commandChild,
  )
}

export function ownWakePending(gates: ReadonlyArray<GateState>) {
  return releasedGates(gates).some(
    (gate) => gate.wakesOwn && gate.result !== null && !gate.consumed,
  )
}

export function awaitedSources(gates: ReadonlyArray<GateState>) {
  return pendingResults(gates).length === 0
    ? []
    : releasedGates(gates).flatMap((gate) =>
        gate.result === null && !gate.commandChild
          ? [gate.dependency.taskId]
          : [],
      )
}

export function coreGates(
  gates: ReadonlyArray<GateState>,
  returnsQueued: ReadonlySet<string>,
): ReadonlyArray<StartGate> {
  const held = gates.flatMap(
    (gate): ReadonlyArray<StartGate> =>
      gate.hostWait && gate.result === null
        ? [
            {
              sourceTaskId: gate.dependency.taskId,
              result: null,
              consumed: false,
              returnQueued: false,
              wakesOwn: false,
              commandChild: false,
            },
          ]
        : [],
  )
  return [
    ...held,
    ...releasedGates(gates).map((gate) => ({
      sourceTaskId: gate.dependency.taskId,
      result:
        gate.result === null
          ? null
          : ({
              sourceTaskId: gate.dependency.taskId,
              ref: gate.result.releaseRef,
              outcome: gate.result.outcome,
            } satisfies ReleasedResult),
      consumed: gate.consumed,
      wakesOwn: gate.wakesOwn,
      commandChild: gate.commandChild,
      returnQueued:
        gate.result === null && returnsQueued.has(gate.dependency.taskId),
    })),
  ]
}

function resultFrom(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly reader: Pick<
    TaskRecord,
    "taskId" | "lineage" | "returnTo" | "identity"
  >
  readonly result: GatedResult
}) {
  return stampTurnFrom({
    database: input.database,
    receiving: {
      taskId: input.reader.taskId,
      spaceId: input.reader.identity.spaceId,
      parentTaskId: parentTaskIdOf(input.reader),
      returnToTaskId: input.reader.returnTo?.taskId,
    },
    sender: { kind: "task", taskId: input.result.taskId },
  }).pipe(
    Effect.map((from): TaskDependencyResult => ({ ...input.result, from })),
  )
}

export function releasedResultsOf(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly task: Pick<
    TaskRecord,
    "taskId" | "lineage" | "returnTo" | "identity"
  > &
    Partial<Pick<TaskRecord, "attempts">>
  readonly at: string
  readonly refs: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    const wanted = new Set(input.refs)
    const open = yield* startGatesOf({
      ...input,
      content: true,
      contentRefs: wanted,
      open: true,
    })
    const allOpen = [...wanted].every((ref) =>
      open.gates.some((gate) => gate.result?.releaseRef === ref),
    )
    const { gates, upstream } = allOpen
      ? open
      : yield* startGatesOf({
          ...input,
          content: true,
          contentRefs: wanted,
        })
    const released: Array<{
      readonly result: GatedResult
      readonly source: UpstreamTask | undefined
    }> = []
    for (const ref of wanted) {
      const current = gates.find(
        (gate) => gate.result?.releaseRef === ref,
      )?.result
      if (current !== undefined && current !== null) {
        released.push({ result: current, source: upstream.get(current.taskId) })
        continue
      }
      const consumed = input.task.attempts
        ?.flatMap((attempt) => attempt.dependencyResults ?? [])
        .find((result) => result.releaseRef === ref)
      const pinned = yield* loadUpstreamTask({
        database: input.database,
        taskIds: gates.map((gate) => gate.dependency.taskId),
        readerTaskId: input.task.taskId,
        content: true,
        contentRefs: wanted,
        resultRef: ref,
        ...(consumed === undefined
          ? {}
          : { settlementRef: consumed.settlementRef }),
      })
      for (const gate of gates) {
        const source = pinned.get(gate.dependency.taskId)
        const result = gateResult({
          dependency: gate.dependency,
          facts: source,
          at: input.at,
        })
        if (result?.releaseRef === ref) released.push({ result, source })
      }
    }
    return yield* Effect.forEach(released, ({ result, source }) =>
      resultFrom({
        database: input.database,
        reader: input.task,
        result,
      }).pipe(Effect.map((stamped) => ({ result: stamped, source }))),
    )
  })
}
