import type { EvidenceRecord } from "@outer/gate/contracts/evidence"
import {
  type TaskEvidenceRef,
  TaskEvidenceRefSchema,
} from "@outer/gate/contracts/task"
import { Schema } from "effect"

const decodeTaskEvidenceRef = Schema.decodeUnknownSync(TaskEvidenceRefSchema)

export function taskEvidenceRefFromRecord(
  record: EvidenceRecord,
): TaskEvidenceRef {
  return decodeTaskEvidenceRef({
    evidenceId: record.evidenceId,
    taskId: record.taskId,
    kind: record.kind,
    ...(record.objectRef?.contentAddress
      ? { contentAddress: record.objectRef.contentAddress }
      : {}),
  })
}
