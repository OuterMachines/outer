import {
  ADMIT_SUBMISSION_COMMAND_STATE_SCHEMA_VERSION,
  ADMIT_SUBMISSION_OUTBOX_SCHEMA_VERSION,
  ADMIT_SUBMISSION_SCHEMA_VERSION,
} from "@outer/gate/contracts/admit-submission"
import {
  CONTEXT_IDENTITY_SCHEMA_VERSION,
  IDENTITY_LOCATION_BINDING_SCHEMA_VERSION,
  LOCAL_AUTH_CONTEXT_BINDING_SCHEMA_VERSION,
} from "@outer/gate/contracts/context-identity"
import { EVIDENCE_SCHEMA_VERSION } from "@outer/gate/contracts/evidence"
import { ATTEMPT_SCHEMA_VERSION } from "@outer/gate/contracts/invocation"
import { ATTEMPT_EXECUTION_ENVELOPE_SCHEMA_VERSION } from "@outer/gate/contracts/invocation-address"
import { ATTEMPT_RESOURCE_GRANT_SCHEMA_VERSION } from "@outer/gate/contracts/invocation-resource-grant"
import { TASK_TENANCY_OWNER_SCHEMA_VERSION } from "@outer/gate/contracts/task-tenancy-owner"
import { TASK_TREE_SCHEMA_VERSION } from "@outer/gate/contracts/task-tree"
import { TASK_SCHEMA_VERSION } from "@outer/gate/contracts/task"
import { Schema } from "effect"

/**
 * Exact Gate inputs for OpenAPI and SDK generation.
 * consumes these exported values and must not infer `current`, `latest`,
 * ranges, or negotiated alternatives. Release assembly additionally binds the
 * Invocation Runtime protocol and resource-accounting versions owned by their
 * lower-level packages; this public set intentionally does not create upward
 * Gate dependencies on either package.
 */
export const TASK_PUBLIC_CONTRACT_SET = {
  ADMIT_SUBMISSION_COMMAND_STATE_SCHEMA_VERSION,
  ADMIT_SUBMISSION_OUTBOX_SCHEMA_VERSION,
  ADMIT_SUBMISSION_SCHEMA_VERSION,
  CONTEXT_IDENTITY_SCHEMA_VERSION,
  EVIDENCE_SCHEMA_VERSION,
  ATTEMPT_EXECUTION_ENVELOPE_SCHEMA_VERSION,
  ATTEMPT_RESOURCE_GRANT_SCHEMA_VERSION,
  ATTEMPT_SCHEMA_VERSION,
  IDENTITY_LOCATION_BINDING_SCHEMA_VERSION,
  LOCAL_AUTH_CONTEXT_BINDING_SCHEMA_VERSION,
  TASK_TENANCY_OWNER_SCHEMA_VERSION,
  TASK_TREE_SCHEMA_VERSION,
  TASK_SCHEMA_VERSION,
} as const

export const TaskPublicContractSetSchema = Schema.Struct({
  ADMIT_SUBMISSION_COMMAND_STATE_SCHEMA_VERSION: Schema.Literal(
    ADMIT_SUBMISSION_COMMAND_STATE_SCHEMA_VERSION,
  ),
  ADMIT_SUBMISSION_OUTBOX_SCHEMA_VERSION: Schema.Literal(
    ADMIT_SUBMISSION_OUTBOX_SCHEMA_VERSION,
  ),
  ADMIT_SUBMISSION_SCHEMA_VERSION: Schema.Literal(
    ADMIT_SUBMISSION_SCHEMA_VERSION,
  ),
  CONTEXT_IDENTITY_SCHEMA_VERSION: Schema.Literal(
    CONTEXT_IDENTITY_SCHEMA_VERSION,
  ),
  EVIDENCE_SCHEMA_VERSION: Schema.Literal(EVIDENCE_SCHEMA_VERSION),
  ATTEMPT_EXECUTION_ENVELOPE_SCHEMA_VERSION: Schema.Literal(
    ATTEMPT_EXECUTION_ENVELOPE_SCHEMA_VERSION,
  ),
  ATTEMPT_RESOURCE_GRANT_SCHEMA_VERSION: Schema.Literal(
    ATTEMPT_RESOURCE_GRANT_SCHEMA_VERSION,
  ),
  ATTEMPT_SCHEMA_VERSION: Schema.Literal(ATTEMPT_SCHEMA_VERSION),
  IDENTITY_LOCATION_BINDING_SCHEMA_VERSION: Schema.Literal(
    IDENTITY_LOCATION_BINDING_SCHEMA_VERSION,
  ),
  LOCAL_AUTH_CONTEXT_BINDING_SCHEMA_VERSION: Schema.Literal(
    LOCAL_AUTH_CONTEXT_BINDING_SCHEMA_VERSION,
  ),
  TASK_TENANCY_OWNER_SCHEMA_VERSION: Schema.Literal(
    TASK_TENANCY_OWNER_SCHEMA_VERSION,
  ),
  TASK_TREE_SCHEMA_VERSION: Schema.Literal(TASK_TREE_SCHEMA_VERSION),
  TASK_SCHEMA_VERSION: Schema.Literal(TASK_SCHEMA_VERSION),
})
