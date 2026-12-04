import type { RuntimePackGrantOwner } from "@outer/gate"
import type { RuntimePackSupplyTarget } from "@outer/gate/contracts/runtime-pack-supply-target"
import type { RuntimePackChildEnvironmentDeclarationEntry } from "@outer/gate/contracts/runtime-packs"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import type { RuntimePackRequirement } from "@outer/services/runtime-executable"
import { Context, Data, Effect } from "effect"
import type { RuntimePackPluginCellBrokerApi } from "#outer/runtime-packs/plugin-cell-broker"
import type { RuntimePackConvergenceTrigger } from "#outer/runtime-packs/convergence"

export class RuntimePackOperationBrokerError extends Data.TaggedError(
  "RuntimePackOperationBrokerError",
)<{
  readonly code:
    | "offer_unavailable"
    | "session_unavailable"
    | "protocol_refused"
  readonly message: string
  readonly cause?: unknown
}> {}

type RuntimePackOperationBrokerApi = {
  readonly open: (input: {
    readonly ownerPrincipal: OwnerPrincipalRef
    readonly owner: RuntimePackGrantOwner
    readonly supplyTarget?: RuntimePackSupplyTarget
    readonly requirements: ReadonlyArray<RuntimePackRequirement>
    readonly trigger: RuntimePackConvergenceTrigger
    readonly state?: "live" | "recovery"
    readonly childEnvironment?: ReadonlyArray<RuntimePackChildEnvironmentDeclarationEntry>
  }) => Effect.Effect<
    RuntimePackPluginCellBrokerApi,
    RuntimePackOperationBrokerError
  >
}

export class RuntimePackOperationBroker extends Context.Service<
  RuntimePackOperationBroker,
  RuntimePackOperationBrokerApi
>()("@outer/distro/RuntimePackOperationBroker") {}
