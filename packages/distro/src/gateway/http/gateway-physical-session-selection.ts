import { personRef } from "@outer/gate/contracts/context-identity"
import {
  type GatewayPhysicalSessionSelectedGateway,
  GatewayPhysicalSessionSelectedGatewaySchema,
} from "@outer/gate/contracts/client-identity"
import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import type { GatewayPointerDocument } from "@outer/gate/host"
import {
  gatewayHostRegistrationFromPointer,
  readGatewayPointer,
  SubstrateLeaseService,
} from "@outer/gate/substrate"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { Data, Effect, Layer, Schema } from "effect"
import { ContextIdentityPersistenceRepository } from "#outer/database/context-identity-repository"
import { UsersAuthService } from "@outer/gate/contracts/users-auth"

type GatewayPhysicalSessionSelectionFailureCode =
  | "authoritative_location_ambiguous"
  | "gateway_pointer_unavailable"

export class GatewayPhysicalSessionSelectionError extends Data.TaggedError(
  "GatewayPhysicalSessionSelectionError",
)<{
  readonly code: GatewayPhysicalSessionSelectionFailureCode
  readonly message: string
}> {}

interface GatewayPhysicalSessionSelectionDependencies<R = never> {
  readonly currentPersonId: () => Effect.Effect<string, GatewayUnknownValue, R>
  readonly listLocationBindings: (
    identity: ContextIdentityRef,
  ) => Effect.Effect<
    ReadonlyArray<{
      readonly bindingId: string
      readonly generation: number
      readonly status: string
      readonly location: { readonly kind: string }
    }>,
    GatewayUnknownValue,
    R
  >
  readonly readPointer: () => Effect.Effect<
    GatewayPointerDocument | null,
    GatewayUnknownValue,
    R
  >
  readonly expectedEpoch: number
}

const decodeSelectedGateway = Schema.decodeUnknownEffect(
  GatewayPhysicalSessionSelectedGatewaySchema,
  { onExcessProperty: "error" },
)

function resolveGatewayPhysicalSessionSelectionWith<R>(
  dependencies: GatewayPhysicalSessionSelectionDependencies<R>,
): Effect.Effect<
  GatewayPhysicalSessionSelectedGateway,
  GatewayUnknownValue,
  R
> {
  return Effect.gen(function* () {
    const personId = yield* dependencies.currentPersonId()
    const owner = personRef(personId)
    const authoritative = (yield* dependencies.listLocationBindings(
      owner,
    )).filter(
      (binding) =>
        binding.status === "authoritative" && binding.location.kind === "local",
    )
    if (authoritative.length !== 1 || authoritative[0] === undefined) {
      return yield* Effect.fail(
        new GatewayPhysicalSessionSelectionError({
          code: "authoritative_location_ambiguous",
          message:
            "The Gateway context does not have one exact authoritative local location.",
        }),
      )
    }
    const location = authoritative[0]
    const pointer = yield* dependencies.readPointer()
    if (
      pointer === null ||
      pointer.readiness !== "ready" ||
      pointer.epoch !== dependencies.expectedEpoch
    ) {
      return yield* Effect.fail(
        new GatewayPhysicalSessionSelectionError({
          code: "gateway_pointer_unavailable",
          message: "The exact selected Gateway registration is not ready.",
        }),
      )
    }
    return yield* decodeSelectedGateway({
      registration: gatewayHostRegistrationFromPointer(pointer),
      gatewayContext: owner,
      authoritativeLocationBindingId: location.bindingId,
      authoritativeLocationGeneration: location.generation,
    })
  })
}

export const resolveGatewayPhysicalSessionSelection = Effect.gen(function* () {
  const users = yield* UsersAuthService
  const identities = yield* ContextIdentityPersistenceRepository
  const lease = yield* SubstrateLeaseService
  return yield* resolveGatewayPhysicalSessionSelectionWith({
    currentPersonId: users.currentPersonId,
    listLocationBindings: identities.listLocationBindings,
    expectedEpoch: lease.hold.epoch,
    readPointer: () =>
      readGatewayPointer({
        substrateRoot: lease.hold.substrateRoot,
      }).pipe(
        Effect.provide(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)),
        Effect.map((pointer) => pointer ?? null),
      ),
  })
})
