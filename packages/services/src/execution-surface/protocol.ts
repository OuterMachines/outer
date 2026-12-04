import { Schema } from "effect"

import { Protocol } from "../protocol/index.js"
import { ExecutionSurfaceRuntimeCapabilities } from "./runtime.js"

const UnknownRecord = Schema.Record(Schema.String, Schema.Unknown)

/** Mirrors `ExecutionSurfacePrepareInput` (`./types.js`). */
export const ExecutionSurfacePrepareInputSchema = Schema.Struct({
  spaceSlug: Schema.String,
  runId: Schema.optional(Schema.String),
  threadId: Schema.optional(Schema.String),
  sessionId: Schema.optional(Schema.Never),
  chatJid: Schema.optional(Schema.String),
})

/** Mirrors `ExecutionSurfacePrepareResult` (`./types.js`). */
export const ExecutionSurfacePrepareResultSchema = Schema.Struct({
  label: Schema.String,
  runnerConfig: Schema.optional(Schema.NullOr(UnknownRecord)),
  capabilities: Schema.optional(
    Schema.NullOr(ExecutionSurfaceRuntimeCapabilities),
  ),
})

/**
 * The execution-surface capability protocol
 * (`RuntimeExecutionSurfaceService`).
 */
export const ExecutionSurfaceProtocol = Protocol.make({
  id: "outer.execution-surface",
  version: "1.0.0",
  summary:
    "Prepares the execution surface a run targets: runner configuration and surface capabilities.",
  operations: {
    prepareRun: {
      summary: "Resolve runner configuration and capabilities for a run.",
      request: ExecutionSurfacePrepareInputSchema,
      response: ExecutionSurfacePrepareResultSchema,
    },
  },
  // Kernel-adjacent (T604): the surface configures how runs execute.
  authority: [{ kind: "provider_right", protocol: "outer.execution-surface" }],
})

export {
  RuntimeExecutionSurfaceService,
  type RuntimeExecutionSurfaceServiceApi,
} from "./service.js"
