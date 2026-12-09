import { Effect } from "effect"
import {
  type EgressCallMeter,
  egressCallMeter,
  type EgressCallMeterInput,
} from "@outermachines/visor/swap/egress-stream"
import type { SpendExecutionCredentialGrantInput } from "#outer/credentials/host-credential-authority"
import type {
  HostCredentialAuthorityApi,
  HostCredentialAuthorityError,
} from "#outer/credentials/host-credential-authority"
import type { GatewayProviderAuthCredential } from "#outer/gateway/http/types"

export type EgressCallBody = {
  readonly bytes: number
  readonly frames: number
}

export type BodiedEgressCallMeter = EgressCallMeter & {
  readonly request: () => EgressCallBody
  readonly response: () => EgressCallBody
}

export function bodiedEgressCallMeter(
  input: EgressCallMeterInput,
): BodiedEgressCallMeter {
  const meter = egressCallMeter(input)
  return {
    ...meter,
    request: () => ({
      bytes: meter.requestBytes(),
      frames: meter.requestFrames(),
    }),
    response: () => ({
      bytes: meter.responseBytes(),
      frames: meter.responseFrames(),
    }),
  }
}

export function revealScopedCredential<A, E>(input: {
  readonly authority: HostCredentialAuthorityApi
  readonly grants: ReadonlyArray<SpendExecutionCredentialGrantInput>
  readonly held?: boolean
  readonly use: (
    credential: GatewayProviderAuthCredential,
  ) => Effect.Effect<A, E>
}): Effect.Effect<A, HostCredentialAuthorityError | E> {
  const reveal =
    input.held === true
      ? input.authority.withHeldGrants
      : input.authority.withSpentGrants
  return reveal({
    grants: input.grants,
    use: ([credential]) =>
      credential === undefined
        ? Effect.die(new Error("A scoped credential reveal needs a grant."))
        : input.use(credential),
  })
}
