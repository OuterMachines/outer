import type { TaskEvidenceRef } from "@outer/gate/contracts/task"
import type { TurnFrom } from "@outer/gate/contracts/turn-from"
import type { GatewayRecord } from "@outer/gate/contracts/common"
import type {
  ExternalTaskResult,
  RequestApplied,
} from "@outer/gate/contracts/task-external"

export type ExternalDependencyResult = Omit<ExternalTaskResult, "bodyRef"> & {
  readonly response: GatewayRecord | null
  readonly applied?: RequestApplied
}

export type TaskDependencyOutcome = "succeeded" | "failed" | "canceled"

export type TaskDependencyRefusal = {
  readonly code: string
  readonly message: string
}

export type AskedOfDependency = {
  readonly requestTaskId: string
  readonly title?: string
  readonly prompt: string
  readonly fields: ReadonlyArray<string>
  readonly answerable: boolean
  readonly answered: boolean
  readonly heldElsewhere?: string
}

export type AskingDependency = {
  readonly questions: ReadonlyArray<AskedOfDependency>
  readonly cancelable: boolean
  readonly settleable: boolean
}

export type TaskDependencyResult = {
  readonly taskId: string
  readonly from: TurnFrom
  readonly outcome: TaskDependencyOutcome
  readonly summary: string
  readonly settlementRef: string
  readonly releaseRef: string
  readonly evidenceRefs: ReadonlyArray<TaskEvidenceRef>
  readonly externalResult?: ExternalDependencyResult
  readonly refusal?: TaskDependencyRefusal
  readonly resultBody?: string
  readonly sent?: {
    readonly waiter?: "thread" | "chat"
    readonly here: boolean
    readonly thread: boolean
    readonly last: boolean
    readonly files?: ReadonlyArray<{
      readonly taskId: string
      readonly name: string
      readonly mediaType: string
      readonly sha256: string
    }>
  }
  readonly crashed?: true
  readonly done?: true
  readonly asking?: AskingDependency
  readonly standing?: true
  readonly mergeWaits?: { readonly computer: string | null }
  readonly changesIn?: { readonly computer: string }
}
