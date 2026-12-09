import type {
  CallableSourceRef,
  SpaceCallableReconciliationResult,
} from "@outer/gate/contracts/callable-admission"
import { Context, type Effect } from "effect"

export type SpaceCallableActivationInput = {
  readonly personId: string
  readonly spaceId: string
  readonly reason: string
}

export type SpaceCallableActivationReport = {
  readonly prepared: SpaceCallableReconciliationResult
  readonly dynamic: ReadonlyArray<{
    readonly source: CallableSourceRef
    readonly result: SpaceCallableReconciliationResult
  }>
}

export type SpaceCallableActivationServiceApi = {
  readonly recoverPrepared: () => Effect.Effect<
    ReadonlyArray<{
      readonly personId: string
      readonly result: SpaceCallableReconciliationResult
    }>,
    Error
  >
  readonly activate: (
    input: SpaceCallableActivationInput,
  ) => Effect.Effect<SpaceCallableActivationReport, Error>
}

export class SpaceCallableActivationService extends Context.Service<
  SpaceCallableActivationService,
  SpaceCallableActivationServiceApi
>()("@outer/distro/SpaceCallableActivationService") {}
