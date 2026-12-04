import { CollectiveContextRefSchema } from "@outer/gate/contracts/collective-context"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Effect, Layer, Schema } from "effect"
import { readCollectiveHomes } from "#outer/collectives/collective-homes"
import { CollectiveIdentityLifecycle } from "#outer/collectives/collective-identity-lifecycle"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import {
  CollectiveSeatAuthority,
  CollectiveSeatAuthorityError,
  type CollectiveSeatOwnerAuthority,
} from "#outer/collectives/collective-seat-authority-contract"

export { CollectiveSeatAuthority } from "#outer/collectives/collective-seat-authority-contract"

export const collectiveSeatAuthorityLayer = Layer.effect(
  CollectiveSeatAuthority,
  Effect.gen(function* () {
    const identities = yield* CollectiveIdentityLifecycle
    const spaces = yield* OuterSpacesRepository
    const database = yield* SqliteGatewayDatabase
    return CollectiveSeatAuthority.of({
      mayHold: (input) =>
        readCollectiveHomes({
          database,
          collectiveContextId: input.owner.collectiveContextId,
          at: input.at,
        }).pipe(
          Effect.map(
            (held) => held === null || held.homes.includes(input.computerId),
          ),
          Effect.mapError(
            (cause) =>
              new CollectiveSeatAuthorityError({
                message: "The collective's Gateways could not be read.",
                cause,
              }),
          ),
        ),
      resolve: (input) =>
        Effect.gen(function* () {
          const owner = yield* Schema.decodeUnknownEffect(
            CollectiveContextRefSchema,
          )(input.owner, { onExcessProperty: "error" })
          const state = yield* identities.load(owner)
          const space =
            input.spaceId === undefined
              ? null
              : yield* spaces.getUserSpaceById(owner, input.spaceId)
          const at = Date.parse(input.at)
          if (
            !Number.isFinite(at) ||
            new Date(at).toISOString() !== input.at ||
            (input.spaceId !== undefined &&
              (!space ||
                space.ownerPrincipal.kind !== "collective" ||
                space.ownerPrincipal.collectiveContextId !==
                  owner.collectiveContextId)) ||
            state.collective.status !== "active"
          )
            return yield* new CollectiveSeatAuthorityError({
              message:
                "A collective's seats are written for one of its own Spaces while the collective is active.",
            })
          return {
            owner,
            identity: state.identity,
          } satisfies CollectiveSeatOwnerAuthority
        }).pipe(
          Effect.mapError((cause) =>
            cause instanceof CollectiveSeatAuthorityError
              ? cause
              : new CollectiveSeatAuthorityError({
                  message: "The collective's people could not be verified.",
                  cause,
                }),
          ),
        ),
    })
  }),
)
