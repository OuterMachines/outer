import { FleetFactJsonValueSchema } from "@outer/gate/contracts/fleet-fact"
import type { PhysicalExecutionReceipt } from "@outer/gate/contracts/execution-host"
import type { DeclaredJobReceipt } from "@outer/gate/contracts/space-resources"
import type { JobCommandResult } from "@outer/gate/contracts/space-resources/job-peer"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Effect, Schema } from "effect"
import { ConversationReader } from "#outer/conversation/conversation-reader"
import { jobProgramExecutionId } from "#outer/execution-host/declared-job-binding"
import {
  taskJobStarted,
  taskJobStopRequested,
  taskJobReceipt,
} from "#outer/execution-host/declared-job-kinds"
import {
  jobLookup,
  jobRunning,
  jobFailure,
  originalJob,
  type RecordedJob,
} from "#outer/execution-host/declared-job-store"
import { Journal } from "#outer/journal/journal"
import { commitTaskEntry } from "#outer/task/persistence/task-stream"

const unavailable = () =>
  jobFailure(
    "interrupted",
    "The Task holder could not record the job. Check its receipt before trying again.",
  )
const invalid = () =>
  jobFailure("denied", "The worker receipt does not match this Task’s job.")
const json = Schema.decodeUnknownEffect(FleetFactJsonValueSchema)
type Assignment = Pick<RecordedJob, "request" | "access">
function authorOf(personId: string, record: Assignment) {
  return Effect.gen(function* () {
    const { request } = record
    const { taskId } = request.attempt.operationRef
    const place = yield* (yield* ConversationReader)
      .placeOfTask(taskId)
      .pipe(Effect.mapError(unavailable))
    if (place.spaceId !== request.spaceId) return yield* Effect.fail(invalid())
    return {
      taskId,
      place,
      journal: yield* Journal,
      author: { kind: "runtime" as const, personId },
    }
  })
}

export function startJob(
  personId: string,
  record: Assignment,
  programExecutionId?: string,
) {
  return Effect.gen(function* () {
    const { request, access } = record
    if (
      programExecutionId !== undefined &&
      jobProgramExecutionId(request) !== programExecutionId
    )
      return yield* Effect.fail(invalid())
    const lookup = jobLookup(request)
    const { attemptId, operationId, taskId } = request.attempt.operationRef
    const { receiptId, requestDigest } = lookup
    const info = yield* authorOf(personId, record)
    const result = yield* commitTaskEntry({
      ...info,
      kind: taskJobStarted,
      value: { attemptId, receiptId, requestDigest },
      content: [
        yield* json({ request, access }).pipe(Effect.mapError(invalid)),
      ],
      idempotencyKey: [taskJobStarted.kind, taskId, attemptId, operationId],
    }).pipe(Effect.mapError(unavailable))
    const saved = yield* originalJob("holder", lookup)
    if (
      !saved.startEntry ||
      canonicalJson(access) !== canonicalJson(saved.access)
    )
      return yield* Effect.fail(invalid())
    return { ...saved, fresh: result.status === "committed" }
  })
}

export function requestJobStop(personId: string, record: RecordedJob) {
  return Effect.gen(function* () {
    if (!jobRunning(record) || record.canceled) return record
    const saved = record.startEntry ? record : yield* startJob(personId, record)
    if (!saved.startEntry || saved.actorId !== personId)
      return yield* Effect.fail(invalid())
    const lookup = jobLookup(saved.request)
    const { receiptId, requestDigest } = lookup
    const { attemptId } = saved.request.attempt.operationRef
    yield* commitTaskEntry({
      ...(yield* authorOf(personId, saved)),
      kind: taskJobStopRequested,
      value: {
        attemptId,
        receiptId,
        requestDigest,
        startEntry: saved.startEntry,
      },
      content: [],
      idempotencyKey: [taskJobStopRequested.kind, receiptId],
    }).pipe(Effect.mapError(unavailable))
    const updated = yield* originalJob("holder", lookup)
    if (jobRunning(updated) && !updated.canceled)
      return yield* Effect.fail(unavailable())
    return updated
  })
}

export function keepJobReceipt(
  personId: string,
  record: RecordedJob,
  receipt: DeclaredJobReceipt,
  physical?: PhysicalExecutionReceipt,
  result?: JobCommandResult,
) {
  return Effect.gen(function* () {
    const { receiptId, requestDigest, revision } = receipt
    if (
      record.startEntry &&
      record.receipt &&
      record.receipt.revision >= revision
    ) {
      if (
        record.receipt.revision === revision &&
        canonicalJson(receipt) !== canonicalJson(record.receipt)
      )
        return yield* Effect.fail(invalid())
      return record
    }
    const indexed = record.startEntry
      ? record
      : yield* startJob(personId, record)
    if (!indexed.startEntry) return yield* Effect.fail(invalid())
    const { attemptId } = record.request.attempt.operationRef
    const value = {
      receiptId,
      requestDigest,
      attemptId,
      revision,
      startEntry: indexed.startEntry,
    }
    const body = { receipt, physical: physical ?? null, result: result ?? null }
    const info = yield* authorOf(personId, record)
    yield* commitTaskEntry({
      ...info,
      kind: taskJobReceipt,
      value,
      content: [yield* json(body).pipe(Effect.mapError(invalid))],
      idempotencyKey: [taskJobReceipt.kind, receiptId, String(revision)],
    }).pipe(Effect.mapError(unavailable))
    const saved = yield* originalJob("holder", jobLookup(record.request))
    if (!saved.receipt || saved.receipt.revision < revision)
      return yield* Effect.fail(unavailable())
    return saved
  })
}
