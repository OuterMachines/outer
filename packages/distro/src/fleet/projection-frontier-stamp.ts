import {
  FLEET_PROJECTION_FRONTIER_STAMP_SCHEMA_VERSION,
  FleetOwnerRefSchema,
  FleetProjectionFrontierStampSchema,
  type FleetProjectionFrontierStamp as FleetProjectionFrontierStampRecord,
} from "@outer/gate/contracts/fleet-fact"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import { Clock, Context, Effect, Layer, Schema } from "effect"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"

/**
 * Stamps a local projection read with the exact admitted fact frontier the
 * contacted computer holds for the owner. Reads stay local: the stamp never
 * contacts a peer, never widens the page, and never turns an absent frontier
 * into a guess. When no certified author or admitted frontier binds the owner
 * at this computer the stamp says so, typed, and the read remains entry-local.
 */
const makeFleetProjectionFrontierStamp = Effect.gen(function* () {
  const facts = yield* FleetFactRepository
  const local = yield* LocalComputerIdentity

  const unavailable = (
    sourceComputer: { readonly computerId: string },
    reason: Extract<
      FleetProjectionFrontierStampRecord,
      { kind: "unavailable" }
    >["reason"],
    observedAt: string,
  ) =>
    Schema.decodeUnknownEffect(FleetProjectionFrontierStampSchema)({
      schemaVersion: FLEET_PROJECTION_FRONTIER_STAMP_SCHEMA_VERSION,
      kind: "unavailable",
      assurance: "entry_local_projection",
      sourceComputer,
      reason,
      observedAt,
    }).pipe(Effect.orDie)

  const stamp = (input: { readonly owner: OwnerPrincipalRef }) =>
    Effect.gen(function* () {
      const sourceComputer = { computerId: (yield* local.current()).computerId }
      const observedAt = new Date(yield* Clock.currentTimeMillis).toISOString()
      const owner = yield* Schema.decodeUnknownEffect(FleetOwnerRefSchema)(
        input.owner,
      ).pipe(Effect.option)
      if (owner._tag === "None")
        return yield* unavailable(
          sourceComputer,
          "owner_not_fleet_scoped",
          observedAt,
        )
      const certified = yield* facts
        .resolveCurrentCertifiedComputerAuthor({
          context: owner.value,
          computer: sourceComputer,
        })
        .pipe(Effect.option)
      if (certified._tag === "None")
        return yield* unavailable(
          sourceComputer,
          "certified_author_missing",
          observedAt,
        )
      const view = yield* facts
        .resolveFrontier({ frontierId: certified.value.frontierId })
        .pipe(Effect.option)
      if (view._tag === "None")
        return yield* unavailable(
          sourceComputer,
          "frontier_unavailable",
          observedAt,
        )
      const frontier = view.value.frontier
      return yield* Schema.decodeUnknownEffect(
        FleetProjectionFrontierStampSchema,
      )({
        schemaVersion: FLEET_PROJECTION_FRONTIER_STAMP_SCHEMA_VERSION,
        kind: "admitted",
        assurance: "local_admitted_projection",
        sourceComputer,
        frontierId: frontier.frontierId,
        lawFrontierDigest: frontier.lawFrontierDigest,
        entitlementFrontierDigest: frontier.entitlementFrontierDigest,
        admittedSetDigest: frontier.admittedSetDigest,
        gaps: view.value.gaps,
        frontierObservedAt: frontier.observedAt,
        observedAt,
      }).pipe(Effect.orDie)
    })

  return { stamp }
})

export class FleetProjectionFrontierStamp extends Context.Service<
  FleetProjectionFrontierStamp,
  Effect.Success<typeof makeFleetProjectionFrontierStamp>
>()("@outer/distro/FleetProjectionFrontierStamp") {}

export const fleetProjectionFrontierStampLayer = Layer.effect(
  FleetProjectionFrontierStamp,
  makeFleetProjectionFrontierStamp,
)
