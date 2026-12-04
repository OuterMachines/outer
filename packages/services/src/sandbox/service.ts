import * as EffectContext from "effect/Context"

import type { SandboxExecutionHandle } from "./protocol.js"

export interface PlaceProviderOpsSupervisorStartInput {
  heartbeatStaleMs: number
  supervisorInstanceId: string
}

export interface PlaceProviderOpsSupervisorStopInput {
  supervisorInstanceId: string
}

export interface SandboxExecutionControlServiceApi {
  readonly requestStop: (input: {
    handle: SandboxExecutionHandle
    graceMs?: number
  }) => Promise<void>
}

export interface PlaceProviderOpsServiceApi {
  readonly onSupervisorStart: (
    input: PlaceProviderOpsSupervisorStartInput,
  ) => Promise<void> | void
  readonly onSupervisorStop: (
    input: PlaceProviderOpsSupervisorStopInput,
  ) => Promise<void> | void
}

export class SandboxExecutionControlService extends EffectContext.Service<
  SandboxExecutionControlService,
  SandboxExecutionControlServiceApi
>()("@outer/SandboxExecutionControlService") {}

export class PlaceProviderOpsService extends EffectContext.Service<
  PlaceProviderOpsService,
  PlaceProviderOpsServiceApi
>()("@outer/PlaceProviderOpsService") {}
