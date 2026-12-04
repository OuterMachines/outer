import type { ConstellationPartitionProducer } from "@outer/constellation"
import type { GatewayClientIdentitySource } from "@outer/gate/contracts/client-identity"
import { Context, Effect, Layer, Schema, Scope, Stream } from "effect"

import type {
  OuterClientAccountAdmissionInput,
  OuterClientRuntimeController,
  OuterClientServerReadinessInput,
} from "#index"

import {
  OuterClientAccountAdmissionInputSchema,
  OuterClientServerReadinessInputSchema,
} from "#internal/client-gate"
import {
  installHostDriver,
  type StrictHostAuthenticationEvent,
  type StrictHostReadinessGeneration,
} from "#internal/host-driver"
import {
  gateIdentityAuthenticationRuntimeTransitionReceipt,
  gateIdentityAuthenticationTerminalCause,
  gateIdentityRuntimeTransitionReceipt,
  makeGateIdentityHostServices,
} from "#internal/gate-identity-host-layer"

const ReadyOutcomeSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("ready"),
})

const FailedOutcomeSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("failed"),
  redacted: Schema.Literal(true),
})

export const OuterHostReadinessOutcomeSchema = Schema.Union([
  ReadyOutcomeSchema,
  FailedOutcomeSchema,
])
export type OuterHostReadinessOutcome = Schema.Schema.Type<
  typeof OuterHostReadinessOutcomeSchema
>

const AuthenticationRequiredEventSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("authentication-required"),
})

const AuthenticationFailedEventSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("authentication-failed"),
  redacted: Schema.Literal(true),
})

const AccountAdmittedEventSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("account-admitted"),
  input: OuterClientAccountAdmissionInputSchema,
})

export const OuterHostAuthenticationEventSchema = Schema.Union([
  AuthenticationRequiredEventSchema,
  AuthenticationFailedEventSchema,
  AccountAdmittedEventSchema,
])
export type OuterHostAuthenticationEvent = Schema.Schema.Type<
  typeof OuterHostAuthenticationEventSchema
>

export const OuterHostConnectivityHintSchema = Schema.Struct({
  version: Schema.Literal(1),
  connected: Schema.Boolean,
})
export type OuterHostConnectivityHint = Schema.Schema.Type<
  typeof OuterHostConnectivityHintSchema
>

export const OuterHostApplicationActivitySchema = Schema.Struct({
  version: Schema.Literal(1),
  active: Schema.Boolean,
})
export type OuterHostApplicationActivityValue = Schema.Schema.Type<
  typeof OuterHostApplicationActivitySchema
>

export const OuterHostFocusSchema = Schema.Struct({
  version: Schema.Literal(1),
  focused: Schema.Boolean,
})
export type OuterHostFocusValue = Schema.Schema.Type<
  typeof OuterHostFocusSchema
>

export const OuterHostAppearanceEnvironmentV1Schema = Schema.Struct({
  version: Schema.Literal(1),
  systemAppearance: Schema.Literals(["light", "dark", "unavailable"]),
  finePointer: Schema.Literals(["fine", "not-fine", "unavailable"]),
  reducedMotionSystem: Schema.Literals([
    "reduced",
    "not-reduced",
    "unavailable",
  ]),
  reducedMotionHostEnforced: Schema.Boolean,
  reducedTransparencySystem: Schema.Literals([
    "reduced",
    "not-reduced",
    "unavailable",
  ]),
  reducedTransparencyHostEnforced: Schema.Boolean,
  fontSmoothing: Schema.Literals(["grayscale-controllable", "unavailable"]),
})
export type OuterHostAppearanceEnvironmentV1 = Schema.Schema.Type<
  typeof OuterHostAppearanceEnvironmentV1Schema
>

export interface OuterHostReadinessGeneration {
  readonly input: OuterClientServerReadinessInput
  readonly server: Effect.Effect<OuterHostReadinessOutcome>
  readonly runtime: Effect.Effect<OuterHostReadinessOutcome>
}

export class OuterHostReadiness extends Context.Service<
  OuterHostReadiness,
  { readonly generations: Stream.Stream<OuterHostReadinessGeneration> }
>()("@outer/client/host/OuterHostReadiness") {}

export class OuterHostAuthentication extends Context.Service<
  OuterHostAuthentication,
  { readonly events: Stream.Stream<OuterHostAuthenticationEvent> }
>()("@outer/client/host/OuterHostAuthentication") {}

export interface OuterHostConnectivityService {
  readonly changes: Stream.Stream<OuterHostConnectivityHint>
  readonly retry: Effect.Effect<void>
}

export class OuterHostConnectivity extends Context.Service<
  OuterHostConnectivity,
  OuterHostConnectivityService
>()("@outer/client/host/OuterHostConnectivity") {}

export class OuterHostApplicationActivity extends Context.Service<
  OuterHostApplicationActivity,
  { readonly changes: Stream.Stream<OuterHostApplicationActivityValue> }
>()("@outer/client/host/OuterHostApplicationActivity") {}

export class OuterHostFocus extends Context.Service<
  OuterHostFocus,
  { readonly changes: Stream.Stream<OuterHostFocusValue> }
>()("@outer/client/host/OuterHostFocus") {}

export class OuterHostAppearanceEnvironment extends Context.Service<
  OuterHostAppearanceEnvironment,
  { readonly generations: Stream.Stream<OuterHostAppearanceEnvironmentV1> }
>()("@outer/client/host/OuterHostAppearanceEnvironment") {}

const decodeReadinessOutcome = Schema.decodeUnknownSync(
  OuterHostReadinessOutcomeSchema,
  { onExcessProperty: "error" },
)
const decodeAuthenticationEvent = Schema.decodeUnknownSync(
  OuterHostAuthenticationEventSchema,
  { onExcessProperty: "error" },
)
const decodeServerReadinessInput = Schema.decodeUnknownSync(
  OuterClientServerReadinessInputSchema,
  { onExcessProperty: "error" },
)

class OuterHostReadinessGenerationDefect extends Error {
  readonly _tag = "OuterHostReadinessGenerationDefect"
}

const decodeReadinessGeneration = (
  generation: OuterHostReadinessGeneration,
): StrictHostReadinessGeneration => {
  const keys = Reflect.ownKeys(generation)
  if (
    keys.length !== 3 ||
    !keys.includes("input") ||
    !keys.includes("server") ||
    !keys.includes("runtime") ||
    !Effect.isEffect(generation.server) ||
    !Effect.isEffect(generation.runtime)
  ) {
    throw new OuterHostReadinessGenerationDefect(
      "A host readiness generation must contain exactly input, server, and runtime.",
    )
  }
  const receipt = gateIdentityRuntimeTransitionReceipt(generation)
  return Object.freeze({
    input: decodeServerReadinessInput(generation.input),
    server: generation.server.pipe(Effect.map(decodeReadinessOutcome)),
    runtime: generation.runtime.pipe(Effect.map(decodeReadinessOutcome)),
    runtimeTransitionReceipt:
      receipt === undefined
        ? undefined
        : Object.freeze({ identity: receipt, commit: receipt.commit }),
  })
}

const decodeStrictAuthenticationEvent = (
  event: OuterHostAuthenticationEvent,
): StrictHostAuthenticationEvent => {
  const receipt = gateIdentityAuthenticationRuntimeTransitionReceipt(event)
  return Object.freeze({
    event: decodeAuthenticationEvent(event),
    runtimeTransitionReceipt:
      receipt === undefined
        ? undefined
        : Object.freeze({
            identity: receipt,
            claimDelivery: receipt.claimDelivery,
          }),
    terminalCause: gateIdentityAuthenticationTerminalCause(event),
  })
}

export const makeOuterClientGateIdentityHostLayer: Layer.Layer<
  OuterHostReadiness | OuterHostAuthentication,
  never,
  GatewayClientIdentitySource
> = Layer.effectContext(
  makeGateIdentityHostServices.pipe(
    Effect.map(({ authentication, readiness }) =>
      Context.make(OuterHostReadiness, readiness).pipe(
        Context.add(OuterHostAuthentication, authentication),
      ),
    ),
  ),
)

export type OuterClientPartitionProducer = ConstellationPartitionProducer<
  never,
  never,
  never
>

export const installOuterClientHostDriver = <PartitionError, Requirements>(
  controller: OuterClientRuntimeController<PartitionError, Requirements>,
): Effect.Effect<
  never,
  PartitionError,
  OuterHostReadiness | OuterHostAuthentication | Requirements | Scope.Scope
> =>
  Effect.gen(function* () {
    const readiness = yield* OuterHostReadiness
    const authentication = yield* OuterHostAuthentication
    return yield* installHostDriver(controller, {
      readiness: readiness.generations.pipe(
        Stream.mapEffect((generation) =>
          Effect.sync(() => decodeReadinessGeneration(generation)),
        ),
      ),
      authentication: authentication.events.pipe(
        Stream.mapEffect((event) =>
          Effect.sync(() => decodeStrictAuthenticationEvent(event)),
        ),
      ),
    })
  })

export type {
  OuterClientAccountAdmissionInput,
  OuterClientServerReadinessInput,
}
