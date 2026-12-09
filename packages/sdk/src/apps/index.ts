export {
  type TaskInterruption,
  type TaskInterruptionPage,
  type TaskInterruptionQuery,
} from "@outer/gate/contracts/task-interruptions"
export {
  makeTaskAuthorizationReply,
  TaskAuthorizationReplyError,
  type TaskAuthorization,
  type TaskAuthorizationPage,
  type TaskAuthorizationQuery,
} from "@outer/gate/contracts/task-authorizations"
export { OuterApp } from "#outer.js"
export {
  makeOuterTaskCommand,
  OuterTaskCommandBuildError,
  type OuterTaskCommandAction,
} from "#task-command.js"
export {
  OuterAppSocket,
  OuterAppSocketCallTimedOut,
  OuterAppSocketFrameRefused,
} from "#socket.js"
export { OuterGatewayResultMismatch } from "#gate/result-mismatch"
export { OuterContractUpdateRequired } from "#gate/contract-revision"
export {
  type OuterGatewayError,
  OuterGatewayInternalError,
  OuterGatewayRefused,
  OuterRequestUndecodable,
} from "#gate/gateway-errors"
export type * from "#types.js"
export { AppIntakeInputSchema as OuterIntakeInputSchema } from "@outer/gate/contracts/apps"
export * from "./channel-route.js"
export * from "./fleet-authority.js"
export * from "./fleet-entry-policy.js"
export * from "./fleet-pairing.js"
export * from "#fleet-session.js"
export * from "./fleet-roster.js"
export * from "./fleet-projection.js"
export * from "#fleet-endpoint.js"
export * from "./interaction.js"
export {
  GatewayPointer,
  type GatewayPointerCredentialSource,
  GatewayPointerRemoteError,
  type GatewayPointerRemoteErrorCode,
  type GatewayPointerRemoteOptions,
} from "./pointer.js"
