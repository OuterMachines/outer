import { withoutHarnessEchoes } from "#outer/conversation/harness-echoes"
import {
  EVIDENCE_SCHEMA_VERSION,
  TOOL_CALL_TARGET_SUMMARY_MAX_LENGTH,
  type ToolCallRecord,
  ToolCallRecordSchema,
} from "@outer/gate/contracts/evidence"
import type {
  ModelJsonObject,
  ModelJsonValue,
} from "@outer/gate/contracts/model"
import { Effect, Option, Schema } from "effect"
import {
  type ConversationItem,
  ConversationReader,
} from "#outer/conversation/conversation-reader"
import type { JournalHistoryReader } from "#outer/journal/read"

export const TOOL_TARGET_SUMMARY_KEYS: ReadonlyArray<string> = [
  "path",
  "file_path",
  "filePath",
  "target",
  "url",
  "uri",
  "query",
  "pattern",
  "command",
  "name",
  "id",
]

function toolTargetText(value: ModelJsonValue | undefined): string | null {
  if (Schema.is(Schema.String)(value))
    return value.trim() === "" ? null : value.trim()
  if (Schema.is(Schema.Number)(value) || Schema.is(Schema.Boolean)(value))
    return String(value)
  return null
}

export function boundedToolTargetSummary(
  input: ModelJsonObject,
  summaryKeys: ReadonlyArray<string> = TOOL_TARGET_SUMMARY_KEYS,
): string {
  const named = summaryKeys.flatMap((key) => {
    const text = toolTargetText(input[key])
    return text === null ? [] : [`${key}=${text}`]
  })
  const keys = Object.keys(input).sort()
  const summary =
    named.length > 0
      ? named.join(" · ")
      : keys.length > 0
        ? `arguments: ${keys.join(", ")}`
        : "no arguments"
  return summary.length <= TOOL_CALL_TARGET_SUMMARY_MAX_LENGTH
    ? summary
    : `${summary.slice(0, TOOL_CALL_TARGET_SUMMARY_MAX_LENGTH - 1)}…`
}

const decodeToolCallRecord = Schema.decodeUnknownOption(ToolCallRecordSchema)

type ToolCallItem = Extract<ConversationItem, { readonly kind: "tool_call" }>

function toolCallRecordOf(item: ToolCallItem): Option.Option<ToolCallRecord> {
  const value = item.value
  return decodeToolCallRecord({
    schemaVersion: EVIDENCE_SCHEMA_VERSION,
    toolCallId: value.toolCallId,
    taskId: value.taskId,
    attemptId: value.attemptId,
    turnIndex: value.turnIndex,
    receiptId: `journal:${item.entry.entryId}`,
    name: value.name,
    address: value.address,
    declarationSource: value.declarationSource,
    consequenceClass: value.consequenceClass,
    declaredEffects: value.declaredEffects,
    targetSummary:
      item.inputs === null
        ? "arguments purged"
        : boundedToolTargetSummary(item.inputs),
    status: value.status,
    startedAt: value.startedAt,
    durationMs: value.durationMs,
    durationSource: "broker_observed",
    result: value.result,
    summary: `Tool ${value.name} ${
      value.status === "completed" ? "completed" : "failed"
    } in ${value.durationMs} ms.`,
    issuer: "task-model-broker",
    issuedAt: item.entry.authoredAt,
    verificationStatus: value.result.recorded ? "verified" : "unverified",
  }).pipe(
    Option.map((record) => Schema.encodeSync(ToolCallRecordSchema)(record)),
  )
}

export function taskToolCallRecords(input: {
  readonly taskId: string
  readonly attemptId?: string | undefined
  readonly reader?: JournalHistoryReader | undefined
}) {
  return Effect.gen(function* () {
    const conversation = yield* ConversationReader
    const items = yield* conversation.taskConversation({
      taskId: input.taskId,
      reader: input.reader,
    })
    const records: ToolCallRecord[] = []
    let omittedRecordCount = 0
    for (const item of withoutHarnessEchoes(items)) {
      if (item.kind !== "tool_call") continue
      if (
        input.attemptId !== undefined &&
        item.value.attemptId !== input.attemptId
      )
        continue
      const record = toolCallRecordOf(item)
      if (Option.isNone(record)) {
        omittedRecordCount += 1
        continue
      }
      records.push(record.value)
    }
    return { omittedRecordCount, records }
  })
}
