import { knownComputerName } from "#outer/journal/person-answers"
import { journalDisclosureRestriction } from "@outer/gate/contracts/journal"
import type {
  TaskJob,
  TaskTranscriptItem,
} from "@outer/gate/contracts/task-transcript"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, eq, inArray, isNotNull } from "drizzle-orm"
import { Clock, Effect, Option, Schema, type Types } from "effect"
import { outerDeclaredJobs as jobs } from "#outer/database/joined-place-schema"
import {
  JobReceiptContent,
  JobStartContent,
  JOB_RECEIPT,
  JOB_STARTED,
  JOB_STOP_REQUESTED,
  JobStopValue,
  JobReceiptValue,
  JobStartValue,
} from "#outer/execution-host/declared-job-kinds"
import { jobProgramExecutionId } from "#outer/execution-host/declared-job-binding"
import { jobLookup } from "#outer/execution-host/declared-job-store"
import { journalSpaceScope, type JournalEntry } from "#outer/journal/entry"
import type { JournalHistoryItem, JournalReaderApi } from "#outer/journal/read"

type Read = Extract<JournalHistoryItem, { status: "read" }>
export type JobItem = {
  readonly kind: "job"
  readonly entry: JournalEntry
  readonly value: Omit<
    Extract<TaskTranscriptItem, { kind: "tool_call" }>,
    "entryRef"
  >
}
export type JobPage = {
  readonly items: ReadonlyArray<JobItem>
  readonly heads: Readonly<Record<string, string>>
}

export type JobPageRequest = {
  readonly personId: string
  readonly tasks: ReadonlyArray<string>
  readonly spaceId: string
  readonly after?: Readonly<Record<string, string>> | undefined
}

function mine(item: Read, personId: string) {
  const { entry } = item
  return (
    entry.author.kind === "runtime" &&
    entry.author.for.kind === "context_identity" &&
    entry.author.for.contextIdentityId === personId &&
    journalDisclosureRestriction(entry.disclosure).length === 0
  )
}

function body<T, I>(item: Read, schema: Schema.Codec<T, I>) {
  const ref = item.entry.content[0]
  return ref === undefined
    ? undefined
    : Option.getOrUndefined(
        Schema.decodeUnknownOption(schema)(item.content.get(ref)),
      )
}

function jobItem(
  start: Read,
  latest: Read,
  personId: string,
  now: number,
  stop: typeof JobStopValue.Type | undefined,
): JobItem | undefined {
  const { entry } = start
  if (
    entry.kind !== JOB_STARTED ||
    entry.scope.kind !== "space" ||
    !mine(start, personId)
  )
    return undefined
  const identity = Option.getOrUndefined(
    Schema.decodeUnknownOption(JobStartValue)(entry.value),
  )
  const launch = body(start, JobStartContent)
  const request = launch?.request
  if (
    !identity ||
    !request ||
    request.principal.kind !== "context_identity" ||
    request.principal.contextIdentityId !== personId
  )
    return undefined
  const { taskId, attemptId } = request.attempt.operationRef
  const lookup = jobLookup(request)
  if (
    taskId !== entry.subject ||
    taskId !== latest.entry.subject ||
    request.spaceId !== entry.scope.space.spaceId ||
    attemptId !== identity.attemptId ||
    identity.receiptId !== lookup.receiptId ||
    identity.requestDigest !== lookup.requestDigest
  )
    return undefined
  const saved =
    latest.entry.kind === JOB_RECEIPT
      ? body(latest, JobReceiptContent)
      : undefined
  if (latest.entry.kind === JOB_RECEIPT && !saved) return undefined
  const receipt = saved?.receipt
  if (
    receipt &&
    (receipt.requestDigest !== lookup.requestDigest ||
      receipt.receiptId !== lookup.receiptId ||
      receipt.spaceId !== request.spaceId)
  )
    return undefined
  const outcome = receipt?.outcome
  const observed = outcome?.state ?? "starting"
  const stopping =
    stop?.startEntry === entry.entryId &&
    stop.attemptId === attemptId &&
    stop.requestDigest === identity.requestDigest &&
    stop.receiptId === identity.receiptId
  const state =
    stopping &&
    (observed === "starting" ||
      observed === "admitted" ||
      observed === "running")
      ? "cancel_pending"
      : observed
  const active =
    state === "starting" || state === "admitted" || state === "running"
  const pending = active || state === "cancel_pending"
  const job: Types.Mutable<TaskJob> = {
    receiptId: identity.receiptId,
    revision: receipt?.revision ?? 0,
    state,
    ...request.executor,
    command:
      request.job.workload.kind === "tool"
        ? request.job.workload.tool
        : request.job.workload.argv
            .map((word) =>
              /^[a-zA-Z0-9_./:@%+,=-]+$/u.test(word)
                ? word
                : "'" + word.replaceAll("'", "'\"'\"'") + "'",
            )
            .join(" "),
    startedAt: entry.authoredAt,
  }
  const executionId =
    launch?.programExecutionId ?? jobProgramExecutionId(request)
  if (executionId) job.programExecutionId = executionId
  if (active) job.canCancel = true
  if (!pending && receipt) job.endedAt = receipt.observedAt
  if (request.job.require.accelerator && saved?.physical)
    job.gpu = request.job.require.accelerator.device
  if (outcome?.state === "failed") job.error = outcome.error.message
  if (outcome?.state === "needs_review") job.error = outcome.reason
  if (
    saved?.result &&
    "stdout" in saved.result &&
    (state === "completed" || state === "failed")
  )
    Object.assign(job, saved.result)
  const summary = "Compute job " + state.replaceAll("_", " ")
  return {
    kind: "job",
    entry,
    value: {
      kind: "tool_call",
      taskId,
      attemptId,
      authoredAt: entry.authoredAt,
      summary,
      name:
        request.job.workload.kind === "tool"
          ? request.job.workload.tool
          : "run",
      toolCallId: "job:" + identity.receiptId,
      durationMs: Math.max(
        0,
        (job.endedAt ? Date.parse(job.endedAt) : now) -
          Date.parse(job.startedAt),
      ),
      status:
        state === "failed" || state === "needs_review" ? "error" : "completed",
      disposition: pending
        ? "waiting"
        : state === "completed"
          ? "succeeded"
          : state === "canceled"
            ? "canceled"
            : state === "needs_review"
              ? "blocked"
              : "failed",
      inputs: null,
      outputs: { summary, result: null, job },
    },
  }
}

export function transcriptJobs(
  database: SqliteGatewayDatabaseService,
  journal: JournalReaderApi,
  input: JobPageRequest,
) {
  return Effect.gen(function* () {
    const reader = { kind: "person" as const, personId: input.personId }
    const held = yield* database.db
      .selectDistinct({ subject: jobs.taskId })
      .from(jobs)
      .where(
        and(
          eq(jobs.side, "holder"),
          eq(jobs.spaceId, input.spaceId),
          eq(jobs.actorId, input.personId),
          eq(jobs.principalKind, "context_identity"),
          eq(jobs.principalId, input.personId),
          isNotNull(jobs.startEntry),
          inArray(jobs.taskId, [...input.tasks]),
        ),
      )
      .all()
    const heads = new Map(Object.entries(input.after ?? {}))
    const names = new Map<string, string | undefined>()
    const items: JobItem[] = []
    const now = yield* Clock.currentTimeMillis
    for (const { subject } of held) {
      const stream = {
        reader,
        scope: journalSpaceScope(input.spaceId),
        group: "conversation" as const,
        subject,
      }
      const afterEntryId = input.after?.[subject]
      const history = yield* journal.history({
        ...stream,
        kinds: [JOB_STARTED, JOB_RECEIPT, JOB_STOP_REQUESTED],
        afterEntryId,
      })
      const stops = new Map<string, typeof JobStopValue.Type>()
      const starts = new Map<string, Read>()
      const latest = new Map<string, { item: Read; revision: number }>()
      const apply = (event: JournalHistoryItem, changed: boolean) => {
        if (event.status !== "read" || !mine(event, input.personId)) return
        const { entry } = event
        if (changed) heads.set(subject, entry.entryId)
        if (entry.kind === JOB_STARTED) {
          starts.set(entry.entryId, event)
          if (!latest.has(entry.entryId))
            latest.set(entry.entryId, { item: event, revision: 0 })
        } else if (entry.kind === JOB_RECEIPT) {
          const update = Option.getOrUndefined(
            Schema.decodeUnknownOption(JobReceiptValue)(entry.value),
          )
          if (
            update &&
            (changed || latest.has(update.startEntry)) &&
            update.revision > (latest.get(update.startEntry)?.revision ?? 0)
          ) {
            latest.set(update.startEntry, {
              item: event,
              revision: update.revision,
            })
          }
        } else if (entry.kind === JOB_STOP_REQUESTED) {
          const stop = Option.getOrUndefined(
            Schema.decodeUnknownOption(JobStopValue)(entry.value),
          )
          if (!stop || (!changed && !latest.has(stop.startEntry))) return
          stops.set(stop.startEntry, stop)
          if (!latest.has(stop.startEntry))
            latest.set(stop.startEntry, { item: event, revision: 0 })
        }
      }
      for (const event of history) apply(event, true)
      if (afterEntryId !== undefined && latest.size) {
        const needReceipt = Array.from(stops.keys()).some(
          (id) => latest.get(id)?.revision === 0,
        )
        const earlier = yield* journal.history({
          ...stream,
          kinds: needReceipt
            ? [JOB_RECEIPT, JOB_STOP_REQUESTED]
            : [JOB_STOP_REQUESTED],
        })
        for (const event of earlier) apply(event, false)
      }
      for (const [entryId, { item }] of latest) {
        const start =
          starts.get(entryId) ?? (yield* journal.entry({ reader, entryId }))
        if (!start) continue
        const projected = jobItem(
          start,
          item,
          input.personId,
          now,
          stops.get(entryId),
        )
        const job = projected?.value.outputs?.job
        if (!projected || !job) continue
        if (!names.has(job.computerId)) {
          const name = yield* knownComputerName(job.computerId).pipe(
            Effect.orElseSucceed(() => Option.none()),
          )
          names.set(job.computerId, Option.getOrUndefined(name))
        }
        const computerName = names.get(job.computerId)
        if (computerName) Object.assign(job, { computerName })
        items.push(projected)
      }
    }
    return { items, heads: Object.fromEntries(heads) } satisfies JobPage
  })
}
