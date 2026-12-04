import { Protocol } from "../protocol/index.js"
import {
  RuntimeWorkspaceStrategyProviderService,
  WORKSPACE_STRATEGY_PROTOCOL_ID,
  WorkspaceStrategyCleanupRequestSchema,
  WorkspaceStrategyCleanupResponseSchema,
  WorkspaceStrategyMaterializeRequestSchema,
  WorkspaceStrategyMaterializeResponseSchema,
  WorkspaceStrategyProviderCapabilitiesRequestSchema,
  WorkspaceStrategyProviderCapabilitiesSchema,
} from "./strategy-provider.js"

export const WorkspaceStrategyProviderProtocol = Protocol.make({
  id: WORKSPACE_STRATEGY_PROTOCOL_ID,
  version: "1.0.0",
  summary:
    "Advertises and materializes isolated workspace strategies under Outer-owned admission, promotion, and cleanup authority.",
  operations: {
    capabilities: {
      summary:
        "Describe provider strategies and their semantics, quotas, cleanup policy, and required conformance.",
      request: WorkspaceStrategyProviderCapabilitiesRequestSchema,
      response: WorkspaceStrategyProviderCapabilitiesSchema,
    },
    materialize: {
      summary: "Materialize one exact strategy within Outer-selected quota.",
      request: WorkspaceStrategyMaterializeRequestSchema,
      response: WorkspaceStrategyMaterializeResponseSchema,
    },
    cleanup: {
      summary:
        "Reclaim one materialization only under an explicit Outer cleanup authorization.",
      request: WorkspaceStrategyCleanupRequestSchema,
      response: WorkspaceStrategyCleanupResponseSchema,
    },
  },
  runtimeService: RuntimeWorkspaceStrategyProviderService,
  authority: [
    {
      kind: "fs",
      access: "read_write",
      path: { kind: "parameter", parameter: "workspaceStrategyRoot" },
    },
    { kind: "provider_right", protocol: WORKSPACE_STRATEGY_PROTOCOL_ID },
  ],
})
