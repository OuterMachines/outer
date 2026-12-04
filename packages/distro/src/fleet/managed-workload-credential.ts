import { personRef } from "@outer/gate/contracts/context-identity"
import { encodeManagedWorkloadCredentialToken } from "@outer/gate/contracts/fleet-session-exchange"
import { Context, Effect, Layer } from "effect"
import type { SignedManagedWorkloadCredential } from "@outer/gate/contracts/fleet-authority"
import { OuterAppsRepository } from "#outer/apps/repository"
import { currentOrReconciledLocalFleetRoster } from "#outer/fleet/local-fleet-roster"
import {
  FleetSessionRuntimeState,
  FleetSessionVerificationService,
} from "#outer/fleet/session-verification-service"
import { SpaceProjectionQueryService } from "#outer/spaces/runtime-graph/services"

function resolveManagedAppApprovedSpaces(input: {
  readonly visibleSpaces: ReadonlyArray<{
    readonly id: string
    readonly slug: string
  }>
  readonly rosterSpaces: ReadonlyArray<{ readonly spaceId: string }>
  readonly reach: {
    readonly spaceIds: ReadonlyArray<string>
    readonly spaceSlugs: ReadonlyArray<string>
  } | null
}) {
  const reach = input.reach
  const approvedSpaces = input.visibleSpaces
    .filter(
      (space) =>
        input.rosterSpaces.some(({ spaceId }) => spaceId === space.id) &&
        (reach === null || reach.spaceIds.includes(space.id)),
    )
    .map((space) => ({ kind: "space" as const, spaceId: space.id }))
  return reach !== null &&
    (approvedSpaces.length !== new Set(reach.spaceIds).size ||
      approvedSpaces.length !== reach.spaceSlugs.length)
    ? Effect.fail(
        new Error(
          "Managed app credential Space authority could not be resolved exactly",
        ),
      )
    : Effect.succeed(approvedSpaces)
}

function issueManagedAppCredential(input: {
  readonly personId: string
  readonly appConnectionId: string
  readonly now: string
}) {
  return Effect.gen(function* () {
    const apps = yield* OuterAppsRepository
    const runtimes = yield* FleetSessionRuntimeState
    const sessions = yield* FleetSessionVerificationService
    const spaces = yield* SpaceProjectionQueryService
    const context = personRef(input.personId)
    const connection = yield* apps.getConnectionForGateway(
      input.appConnectionId,
    )
    const runtime = yield* runtimes.current(input.personId)
    const roster = yield* currentOrReconciledLocalFleetRoster({
      context,
      now: input.now,
    })
    if (
      !connection ||
      connection.personId !== input.personId ||
      connection.credentialAuthorityGeneration === undefined ||
      !runtime?.runtimeInstanceId ||
      runtime.restartCount === undefined ||
      !roster
    )
      return yield* Effect.fail(
        new Error(
          "Managed app credential requires its current connection, runtime identity and retained fleet authority",
        ),
      )
    const visible = yield* spaces.list({
      actingPrincipal: context,
    })
    const approvedSpaces = yield* resolveManagedAppApprovedSpaces({
      visibleSpaces: visible.spaces,
      rosterSpaces: roster.roster.payload.spaces,
      reach: connection.reach,
    })
    const issued = yield* sessions.issueManagedWorkloadCredential({
      lawFrontierDigest:
        roster.roster.payload.membershipFrontier.lawFrontierDigest,
      appConnectionId: connection.id,
      connectionGeneration: connection.credentialAuthorityGeneration,
      runtimeInstanceId: runtime.runtimeInstanceId,
      runtimeGeneration: runtime.restartCount + 1,
      approvedSpaces,
      revocationRevision: roster.roster.payload.revocationRevision,
      now: input.now,
    })
    return {
      ...issued,
      token: yield* encodeManagedWorkloadCredentialToken(issued.credential),
    }
  })
}

export class ManagedAppCredentialAuthority extends Context.Service<
  ManagedAppCredentialAuthority,
  {
    readonly issue: (input: {
      readonly personId: string
      readonly appConnectionId: string
      readonly now: string
    }) => Effect.Effect<
      {
        readonly credential: SignedManagedWorkloadCredential
        readonly token: string
        readonly secretRef: string
      },
      Error
    >
    readonly dispose: (
      credential: SignedManagedWorkloadCredential,
    ) => Effect.Effect<void>
  }
>()("@outer/distro/ManagedAppCredentialAuthority") {}

export const managedAppCredentialAuthorityLayer = Layer.effect(
  ManagedAppCredentialAuthority,
  Effect.gen(function* () {
    const context =
      yield* Effect.context<
        Effect.Services<ReturnType<typeof issueManagedAppCredential>>
      >()
    const sessions = yield* FleetSessionVerificationService
    return ManagedAppCredentialAuthority.of({
      issue: (input) =>
        issueManagedAppCredential(input).pipe(
          Effect.provide(context),
          Effect.mapError(
            (cause) =>
              new Error("Managed app credential authority refused issuance", {
                cause,
              }),
          ),
        ),
      dispose: (credential) =>
        sessions
          .disposeManagedWorkloadCredential({
            credential,
            now: new Date().toISOString(),
          })
          .pipe(Effect.ignore),
    })
  }),
)
