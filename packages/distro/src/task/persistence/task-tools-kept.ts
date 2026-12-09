import type { TaskRecord } from "@outer/gate/contracts/task"
import { canonicalJson } from "@outer/utils/canonical-json"

export const TOOLS_KEPT_MESSAGE = "A Task keeps the tools it was admitted with."

export function keepsAdmittedTools(input: {
  readonly stored: Pick<TaskRecord, "tools">
  readonly next: Pick<TaskRecord, "tools">
}) {
  return (
    canonicalJson(input.stored.tools ?? null) ===
    canonicalJson(input.next.tools ?? null)
  )
}
