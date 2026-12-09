import {
  RESOURCE_ACCOUNTING_SCHEMA_VERSION,
  type ResourceMeterAttributionRollup,
  ResourceMeterDebit,
  ResourceMeterDebitAttribution as ResourceMeterDebitAttributionSchema,
  type ResourceMeterDebitAttribution,
  type ResourceMeterDebit as ResourceMeterDebitType,
} from "@outer/services/resource-accounting"
import { decodeUnknownEffectWithVersionGuard } from "@outer/utils/schema-version"
import { Effect, Schema } from "effect"
import {
  outerResourceDebits,
  type OuterResourceDebitRow,
} from "#outer/database/resource-debit-schema"

/** Marks every current-schema debit row as carrying root Task/Task attribution. */
const RESOURCE_DEBIT_ATTRIBUTION_SCHEMA_VERSION =
  "resource-attribution.v1" as const

export { outerResourceDebits, type OuterResourceDebitRow }

const decodeResourceMeterDebit = decodeUnknownEffectWithVersionGuard({
  schemaName: "PersistedResourceMeterDebit",
  supportedVersion: RESOURCE_ACCOUNTING_SCHEMA_VERSION,
  schema: ResourceMeterDebit,
})

function nullableNumber(value: number | undefined): number | null {
  return value ?? null
}

function optionalNumber(value: number | null): number | undefined {
  return value ?? undefined
}

function optionalJson(
  value:
    | ResourceMeterDebitType["evidence"]
    | ResourceMeterDebitType["metadata"],
): string | null {
  return value === undefined ? null : JSON.stringify(value)
}

function parseOptionalJson(input: {
  readonly field: string
  readonly value: string | null
}) {
  if (input.value === null) return Effect.succeed(undefined)
  const value = input.value
  return Effect.try({
    try: () => JSON.parse(value),
    catch: (error) =>
      new Error(
        `Unable to parse outer_resource_debits.${input.field}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      ),
  })
}

export function resourceMeterDebitToRow(
  debit: ResourceMeterDebitType,
  input?: {
    readonly createdAt?: string
  },
): OuterResourceDebitRow {
  return {
    debitId: debit.debitId,
    subjectKind: debit.subject.kind,
    personId: debit.subject.personId,
    spaceId: debit.subject.spaceId ?? null,
    threadId: debit.subject.threadId ?? null,
    runId: debit.subject.runId ?? null,
    rootId: debit.subject.rootId ?? null,
    taskId: debit.subject.taskId ?? null,
    attemptId: debit.subject.attemptId ?? null,
    // Stamped on every write from this row onward, including writes that carry
    // no Task at all: it records that the writer was asked the question, which
    // is what separates a genuinely unattributed debit from a historical one.
    attributionSchemaVersion: RESOURCE_DEBIT_ATTRIBUTION_SCHEMA_VERSION,
    orchestrationRunId: debit.subject.orchestrationRunId ?? null,
    computerId: debit.subject.computerId ?? null,
    tokens: nullableNumber(debit.amount.tokens),
    inputTokens: nullableNumber(debit.amount.inputTokens),
    outputTokens: nullableNumber(debit.amount.outputTokens),
    reasoningTokens: nullableNumber(debit.amount.reasoningTokens),
    freshTokens: nullableNumber(debit.amount.freshTokens),
    reusedTokens: nullableNumber(debit.amount.reusedTokens),
    cacheWriteTokens: nullableNumber(debit.amount.cacheWriteTokens),
    engineTokens: nullableNumber(debit.amount.engineTokens),
    wallClockMs: nullableNumber(debit.amount.wallClockMs),
    childRuns: nullableNumber(debit.amount.childRuns),
    iterations: nullableNumber(debit.amount.iterations),
    occurredAt: debit.occurredAt,
    source: debit.source,
    evidenceJson: optionalJson(debit.evidence),
    subjectMetadataJson: optionalJson(debit.subject.metadata),
    metadataJson: optionalJson(debit.metadata),
    createdAt: input?.createdAt ?? debit.occurredAt,
  }
}

export function resourceMeterDebitFromRow(row: OuterResourceDebitRow) {
  return Effect.gen(function* () {
    const evidence = yield* parseOptionalJson({
      field: "evidence_json",
      value: row.evidenceJson,
    })
    const subjectMetadata = yield* parseOptionalJson({
      field: "subject_metadata_json",
      value: row.subjectMetadataJson,
    })
    const metadata = yield* parseOptionalJson({
      field: "metadata_json",
      value: row.metadataJson,
    })

    return yield* decodeResourceMeterDebit({
      schemaVersion: RESOURCE_ACCOUNTING_SCHEMA_VERSION,
      debitId: row.debitId,
      subject: {
        kind: row.subjectKind,
        personId: row.personId,
        spaceId: row.spaceId ?? undefined,
        threadId: row.threadId ?? undefined,
        runId: row.runId ?? undefined,
        rootId: row.rootId ?? undefined,
        taskId: row.taskId ?? undefined,
        attemptId: row.attemptId ?? undefined,
        orchestrationRunId: row.orchestrationRunId ?? undefined,
        computerId: row.computerId ?? undefined,
        metadata: subjectMetadata,
      },
      amount: {
        tokens: optionalNumber(row.tokens),
        inputTokens: optionalNumber(row.inputTokens),
        outputTokens: optionalNumber(row.outputTokens),
        reasoningTokens: optionalNumber(row.reasoningTokens),
        freshTokens: optionalNumber(row.freshTokens),
        reusedTokens: optionalNumber(row.reusedTokens),
        cacheWriteTokens: optionalNumber(row.cacheWriteTokens),
        engineTokens: optionalNumber(row.engineTokens),
        wallClockMs: optionalNumber(row.wallClockMs),
        childRuns: optionalNumber(row.childRuns),
        iterations: optionalNumber(row.iterations),
      },
      occurredAt: row.occurredAt,
      source: row.source,
      evidence,
      metadata,
    })
  })
}

/** Projects one current-schema row's explicit root Task/Task attribution. */
function resourceMeterDebitAttributionFromRow(
  row: OuterResourceDebitRow,
): ResourceMeterDebitAttribution {
  const rootId = row.rootId ?? undefined
  const taskId = row.taskId ?? undefined
  const attemptId = row.attemptId ?? undefined
  const state = taskId === undefined ? "no_task" : "task"
  const optionalIds = new Map<string, string>()
  if (rootId) optionalIds.set("rootId", rootId)
  if (taskId) optionalIds.set("taskId", taskId)
  if (attemptId) optionalIds.set("attemptId", attemptId)
  return Schema.decodeUnknownSync(ResourceMeterDebitAttributionSchema)({
    debitId: row.debitId,
    state,
    ...Object.fromEntries(optionalIds),
  })
}

/** Counts a window's debits by attribution state and itemises each one. */
export function resourceMeterAttributionRollup(
  rows: ReadonlyArray<OuterResourceDebitRow>,
): ResourceMeterAttributionRollup {
  const debits = rows.map(resourceMeterDebitAttributionFromRow)
  return {
    taskDebits: debits.filter((debit) => debit.state === "task").length,
    noTaskDebits: debits.filter((debit) => debit.state === "no_task").length,
    debits,
  }
}
