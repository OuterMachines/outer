import { EXECUTION_SELECTION_SCHEMA_VERSION } from "@outer/gate/contracts/execution-selection"
import { EMPTY_TASK_FOLDER_BINDING_SET } from "@outer/gate/contracts/space-folders"
import {
  TASK_SCHEMA_VERSION,
  TaskSettlementSchema,
  decodeTaskRecord,
  type TerminalOutcomeKind,
  type TaskDependency,
} from "@outer/gate/contracts/task"
import { Effect, Schema } from "effect"
import { journalRefusal } from "#outer/journal/entry"

const WITHHELD_RESULT_SUMMARY =
  "This Task's result is withheld from this computer because its person cannot read every Space the Task read."

export function withheldSettlement(input: {
  readonly outcome: TerminalOutcomeKind
  readonly sequence: number
  readonly recordedAt: string
  readonly entryRef: string
}) {
  return Schema.decodeUnknownEffect(TaskSettlementSchema)({
    lifecycle: "terminal",
    terminalOutcome: {
      kind: input.outcome,
      summary: WITHHELD_RESULT_SUMMARY,
      recordedAt: input.recordedAt,
      evidenceRefs: [],
    },
    continuation: null,
    resourceUsage: { measurements: [], debitRefs: [], evidenceRefs: [] },
    evidenceRefs: [],
    sequence: input.sequence,
    recordedAt: input.recordedAt,
    entryRef: input.entryRef,
  }).pipe(
    Effect.mapError((cause) =>
      journalRefusal(
        "invalid_entry",
        "A withheld settlement does not name an exact outcome.",
        cause,
      ),
    ),
  )
}

export function withheldTask(input: {
  readonly taskId: string
  readonly rootId: string
  readonly personId: string
  readonly spaceId: string
  readonly admittedAt: string
  readonly entryRef: string
  readonly dependsOn: ReadonlyArray<TaskDependency>
  readonly standing: boolean
}) {
  return Effect.try({
    try: () =>
      decodeTaskRecord({
        schemaVersion: TASK_SCHEMA_VERSION,
        executionSelection: {
          schemaVersion: EXECUTION_SELECTION_SCHEMA_VERSION,
          rootRevision: input.entryRef,
          source: "default",
        },
        rootRef: { kind: "task", taskId: input.rootId },
        taskId: input.taskId,
        identity: { personId: input.personId, spaceId: input.spaceId },
        origin: { kind: "system", occurredAt: input.admittedAt },
        goalRef: {
          rootId: input.rootId,
          taskId: input.taskId,
          revisionId: input.entryRef,
        },
        ...(input.standing ? { standing: true } : {}),
        dependsOn: input.dependsOn,
        createdAt: input.admittedAt,
        updatedAt: input.admittedAt,
        initiatingEvidenceRefs: [],
        currentOutputId: null,
        attempts: [],
        settlement: null,
        authority: { grants: [], blockedReasons: [] },
        resources: { budgets: [], locks: [] },
        folderBindings: EMPTY_TASK_FOLDER_BINDING_SET,
      }),
    catch: (cause) =>
      journalRefusal(
        "invalid_entry",
        "A withheld admission does not name an exact Task.",
        cause,
      ),
  })
}
