import type { GatewayRuntimePlan, GatewaySpace } from "@outer/gate"
import {
  type AttemptExecutionEnvelope,
  AttemptExecutionEnvelopeSchema,
} from "@outer/gate/contracts/invocation-address"
import {
  type EffectiveSkillManifest,
  EffectiveSkillManifestSchema,
} from "@outer/gate/contracts/prepared-skill"
import { WorkspaceClaimSchema } from "@outer/gate/contracts/workspace"
import {
  type RuntimeInventoryRevision,
  RuntimeInventoryRevisionSchema,
} from "@outer/services/processor"
import {
  type PublishedCallable,
  PublishedCallableSchema,
} from "@outer/services/tool"
import type {
  SandboxRunInput,
  SandboxWorkspaceClaim,
} from "@outer/services/sandbox"
import { Schema } from "effect"
import { type GatewayPluginRuntimeSource } from "#outer/plugins/runtime-source-schema"
import type { RunTraceContext } from "#outer/task/invocation/runtime/run-trace-contract"
import type { SandboxProcessorExecution } from "#outer/task/invocation/runtime/sandbox-processor-execution"

export const OuterSpaceProcessorRunInputSchema = Schema.Struct({
  personId: Schema.String,
  runtimeInventoryRevision: Schema.optional(RuntimeInventoryRevisionSchema),
  space: Schema.Unknown,
  queued: Schema.Unknown,
  prompt: Schema.String,
  payload: Schema.Unknown,
  source: Schema.String,
  fallbackReason: Schema.String,
  executionSurfaceId: Schema.optional(Schema.String),
  processorExecution: Schema.optional(Schema.Unknown),
  processorSessionId: Schema.optional(Schema.String),
  parentSessionId: Schema.optional(Schema.Never),
  subprocessorSessionId: Schema.optional(Schema.Never),
  maxTurns: Schema.optional(
    Schema.NullOr(
      Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1)),
    ),
  ),
  /**
   * Absence means "declared nothing", which the run path still gives
   * the Space primary, writable. Explicit `null` means "takes no workspace
   * grant" — the digestion path's natural state — and is not a strategy value:
   * there is no `none` mode and there must not be one.
   */
  workspaceIsolation: Schema.optional(WorkspaceClaimSchema),
  toolMode: Schema.optional(
    Schema.Literals(["default", "none", "callables_only"]),
  ),
  sessionPrompt: Schema.optional(Schema.Never),
  threadPrompt: Schema.optional(Schema.Unknown),
  activeProcessorToolConfiguration: Schema.optional(Schema.Unknown),
  runtimePlan: Schema.optional(Schema.Unknown),
  pluginRuntimeSources: Schema.optional(Schema.Unknown),
  runnerInput: Schema.optional(Schema.Unknown),
  runnerEvidenceRefs: Schema.optional(Schema.Array(Schema.String)),
  committedPublishedCallables: Schema.optional(
    Schema.Array(PublishedCallableSchema),
  ),
  attemptExecution: Schema.optional(AttemptExecutionEnvelopeSchema),
  effectiveSkillManifest: EffectiveSkillManifestSchema,
})
export type OuterSpaceProcessorRunInput = Omit<
  Schema.Schema.Type<typeof OuterSpaceProcessorRunInputSchema>,
  | "space"
  | "queued"
  | "processorExecution"
  | "executionSurfaceId"
  | "workspaceIsolation"
  | "toolMode"
  | "sessionPrompt"
  | "threadPrompt"
  | "activeProcessorToolConfiguration"
  | "runtimePlan"
  | "pluginRuntimeSources"
  | "runnerInput"
> & {
  readonly runtimeInventoryRevision?: RuntimeInventoryRevision
  readonly space: GatewaySpace
  readonly queued: RunTraceContext
  readonly processorExecution?: SandboxProcessorExecution
  readonly executionSurfaceId?: string
  readonly workspaceIsolation?: SandboxWorkspaceClaim
  readonly toolMode?: "default" | "none" | "callables_only"
  readonly threadPrompt?: SandboxRunInput["threadPrompt"]
  readonly activeProcessorToolConfiguration?: SandboxRunInput["activeProcessorToolConfiguration"]
  readonly runtimePlan?: GatewayRuntimePlan
  readonly pluginRuntimeSources?: ReadonlyArray<GatewayPluginRuntimeSource>
  readonly runnerInput?: SandboxRunInput
  readonly runnerEvidenceRefs?: ReadonlyArray<string>
  /**
   * The callable grant committed at Attempt admission. `undefined` is reserved
   * for run paths without an immutable Attempt snapshot; `[]` is an explicit
   * committed grant of no model-callable tools and must not trigger discovery.
   */
  readonly committedPublishedCallables?: ReadonlyArray<PublishedCallable>
  readonly attemptExecution?: AttemptExecutionEnvelope
  readonly effectiveSkillManifest: EffectiveSkillManifest
}

export type OuterMaterializedSpaceProcessorRunInput =
  OuterSpaceProcessorRunInput & {
    readonly runtimeInventoryRevision: RuntimeInventoryRevision
  }
