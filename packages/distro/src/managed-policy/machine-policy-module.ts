import {
  loadMachinePolicy,
  OUTER_DEV_MANAGED_POLICY_PATH,
  readMachinePolicySources,
  type MachinePolicy,
} from "@outer/gate/managed-policy-file"
import { Context, Effect, Layer } from "effect"
import {
  composedGatewayModule,
  gatewayServiceStack,
} from "#outer/gateway/service-stack"
import { isCompiledRuntimeExecutable } from "#outer/runtime-executable/identity"
import * as BunServices from "@outer/utils/bun-services"

export class MachineManagedPolicy extends Context.Service<
  MachineManagedPolicy,
  { readonly policy: MachinePolicy | null }
>()("@outer/distro/MachineManagedPolicy") {}

export const machineManagedPolicyLayer = Layer.effect(
  MachineManagedPolicy,
  Effect.gen(function* () {
    const sources = yield* readMachinePolicySources({
      platform: process.platform,
      devOverridePath: isCompiledRuntimeExecutable()
        ? undefined
        : process.env[OUTER_DEV_MANAGED_POLICY_PATH],
    })
    return MachineManagedPolicy.of({
      policy: yield* loadMachinePolicy({ sources }),
    })
  }).pipe(
    Effect.tapError((cause) => Effect.logError(cause.message)),
    Effect.provide(BunServices.layer),
  ),
)

export function outerManagedPolicy() {
  return composedGatewayModule(
    { id: "managed-policy", displayName: "Managed Policy" },
    gatewayServiceStack().with({
      id: "service:managed-policy",
      layer: machineManagedPolicyLayer,
    }),
  )
}
