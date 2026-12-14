import {
  DeclaredJobRequirementsSchema,
  type DeclaredJobRequest,
} from "@outer/gate/contracts/space-resources"
import { Schema } from "effect"

const isExecutionId = Schema.is(
  DeclaredJobRequirementsSchema.fields.operationId,
)

export function jobBindingId(operationId: string, executionId?: string) {
  const id = "job:" + operationId
  return executionId ? id + ":" + executionId : id
}

export function jobProgramExecutionId(request: DeclaredJobRequest) {
  const { bindingId, operationRef } = request.attempt
  const prefix = jobBindingId(operationRef.operationId) + ":"
  if (!bindingId.startsWith(prefix)) return undefined
  const id = bindingId.slice(prefix.length)
  return isExecutionId(id) ? id : undefined
}
