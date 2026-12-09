import { TASK_STREAM_CLOSING_KIND } from "#outer/journal/record-reads"
import {
  TASK_ADMITTED,
  TASK_GOAL_REVISED,
} from "#outer/task/persistence/task-admission-author"

export const TASK_ATTEMPTED = "task.attempted"
export const TASK_DEPENDED = "task.depended"
export const TASK_DEPENDENCY_DROPPED = "task.dependency-dropped"
export const TASK_SETTLED = TASK_STREAM_CLOSING_KIND
export const TASK_REQUESTED = "task.requested"
export const TASK_REQUEST_APPLIED = "task.request.applied"
export const TASK_REVISED = "task.revised"
export const TASK_TRIGGERED = "task.triggered"
export const TASK_WEBHOOK_CONFIGURED = "task.webhook.configured"
export const TASK_WEBHOOK_ROTATED = "task.webhook.credentials-rotated"
export const TASK_WEBHOOK_CONNECTION_REVEALED =
  "task.webhook.connection-revealed"
export const TASK_UPDATED = "task.updated"

export const taskRowKinds: ReadonlySet<string> = new Set([
  TASK_ADMITTED,
  TASK_GOAL_REVISED,
  TASK_ATTEMPTED,
  TASK_DEPENDED,
  TASK_DEPENDENCY_DROPPED,
  TASK_SETTLED,
  TASK_REQUESTED,
  TASK_REQUEST_APPLIED,
  TASK_REVISED,
  TASK_TRIGGERED,
  TASK_WEBHOOK_CONFIGURED,
  TASK_WEBHOOK_ROTATED,
  TASK_WEBHOOK_CONNECTION_REVEALED,
  TASK_UPDATED,
])
