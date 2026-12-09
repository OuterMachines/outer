import {
  decodeRuntimeEvidenceBackedEvent,
  type EvidenceRecord,
  RUNTIME_EVIDENCE_BACKED_EVENT_SCHEMA_VERSION,
  type RuntimeEventEnvelope,
  type RuntimeEvidenceBackedEventEnvelope,
  type RuntimeEvidenceBackedEventProperties,
  type TaskEvidenceRef,
} from "@outer/gate"
import { RUNTIME_EVENT_TASK_CONVERSATION_ENTRY } from "@outer/gate/contracts/runtime-rpc"
import { createRuntimeEvent } from "../../runtime/events.js"

export type EvidenceBackedRuntimeEventInput = {
  readonly personId: string
  readonly type: typeof RUNTIME_EVENT_TASK_CONVERSATION_ENTRY
  readonly source: string
  readonly eventKind: RuntimeEvidenceBackedEventProperties["eventKind"]
  readonly taskId: string
  readonly attemptId?: string
  readonly evidenceRefs: ReadonlyArray<TaskEvidenceRef>
  readonly receiptIds?: ReadonlyArray<string>
  readonly status?: string
  readonly diagnosticCode?: string
  readonly requestId?: string
  readonly runId?: string
  readonly spaceId?: string
  readonly threadId?: string
  readonly chatJid?: string
  readonly connectionId?: string
}

export function createEvidenceBackedRuntimeEvent(
  input: EvidenceBackedRuntimeEventInput,
): RuntimeEvidenceBackedEventEnvelope {
  const properties = {
    schemaVersion: RUNTIME_EVIDENCE_BACKED_EVENT_SCHEMA_VERSION,
    eventKind: input.eventKind,
    taskId: input.taskId,
    evidenceRefs: [...input.evidenceRefs],
    attemptId: input.attemptId,
    receiptIds: input.receiptIds ? [...input.receiptIds] : undefined,
    status: input.status,
    diagnosticCode: input.diagnosticCode,
  } satisfies RuntimeEvidenceBackedEventProperties
  return decodeRuntimeEvidenceBackedEvent(
    createRuntimeEvent({
      personId: input.personId,
      type: input.type,
      source: input.source,
      requestId: input.requestId,
      runId: input.runId,
      spaceId: input.spaceId,
      threadId: input.threadId,
      chatJid: input.chatJid,
      connectionId: input.connectionId,
      properties,
    }),
  )
}

export function evidenceRecordsForRuntimeEvent(input: {
  readonly event: RuntimeEventEnvelope
  readonly evidence: ReadonlyArray<EvidenceRecord>
}): ReadonlyArray<EvidenceRecord> {
  const event = decodeRuntimeEvidenceBackedEvent(input.event)
  const evidenceById = new Map(
    input.evidence.map((record) => [record.evidenceId, record]),
  )
  return event.properties.evidenceRefs.flatMap((ref) => {
    const record = evidenceById.get(ref.evidenceId)
    return record ? [record] : []
  })
}
