export { OuterClientApplicationRoot } from "#application-root"
export {
  mountOuterClientApplication,
  type OuterClientMountHandle,
} from "#mount"
export {
  type OuterClientAccountAdmissionInput,
  OuterClientAccountAdmissionInputSchema,
  type OuterClientCachedContext,
  OuterClientCachedContextSchema,
  type OuterClientGateFailure,
  OuterClientGateFailureSchema,
  type OuterClientGateState,
  OuterClientGateStateSchema,
  type OuterClientServerReadinessInput,
  OuterClientServerReadinessInputSchema,
  type OuterClientShellMode,
  OuterClientShellModeSchema,
  type OuterClientStartFailure,
} from "#internal/client-gate"
export type { OuterClientRuntimeController } from "#internal/client-runtime"
export { ClientRouteCatalogShell } from "#route-catalog-shell"
