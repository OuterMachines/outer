import { Schema } from "effect"
import { Protocol } from "#services/protocol/index"
import {
  PreparedWorkspaceRunSchema,
  WorkspaceProviderPrepareInputSchema,
  WorkspaceProviderReleaseReasonSchema,
  WorkspaceProviderService,
} from "#services/sandbox/workspace-provider"

export const WorkspaceProviderReleaseInputSchema = Schema.Struct({
  prepared: PreparedWorkspaceRunSchema,
  reason: WorkspaceProviderReleaseReasonSchema,
})

export const WorkspaceProviderProtocol = Protocol.make({
  id: "outer.workspace-provider",
  version: "4.0.0",
  summary:
    "Prepares and releases filesystem workspace leases without launching execution.",
  operations: {
    prepare: {
      summary: "Prepare one workspace lease for an admitted Invocation.",
      request: WorkspaceProviderPrepareInputSchema,
      response: PreparedWorkspaceRunSchema,
    },
    release: {
      summary: "Release one prepared workspace lease.",
      request: WorkspaceProviderReleaseInputSchema,
      response: Schema.Void,
    },
  },
  authority: [
    { kind: "provider_right", protocol: "outer.workspace-provider" },
    {
      kind: "fs",
      access: "read_write",
      path: { kind: "parameter", parameter: "workspaceMounts" },
    },
  ],
  runtimeService: WorkspaceProviderService,
})
