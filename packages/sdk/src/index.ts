export * from "./apps/index.js"
export type {
  OuterAuthTokenResolver,
  OuterClientConfig,
  OuterPromptContextInput,
  OuterPromptContextResource,
  OuterPromptContextSnapshot,
  OuterRuntimeTerminalEvent,
  OuterRuntimeTerminalFailureReason,
  OuterRuntimeTerminalInterruptedReason,
  OuterRuntimeTerminalResult,
  OuterSpaceCommandSubmitInput,
  OuterSpacePromptResource,
  OuterSpacePromptSubmitInput,
  OuterSpaceResource,
  OuterSpacesSurface,
  OuterTaskTranscript,
  TaskPromptInput,
  TaskPromptPartInput,
} from "./gate/client.js"
export {
  OuterClient,
  OuterPromptContextSnapshotSchema,
  OuterSpaceCommandSubmitInputSchema,
  OuterSpacePromptSubmitInputSchema,
  classifyRuntimeTerminalEvent,
} from "./gate/client.js"
