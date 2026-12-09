import type { AccountSettings } from "@outer/gate/contracts/account-settings"
import type {
  AdmittedInteractionAddressing,
  PersonalAttentionRecordFamily,
  PersonalAttentionSurface,
} from "@outer/gate/contracts/person-addressed-interaction"
import type { ContextIdentityOwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq } from "drizzle-orm"
import { Clock, Data, Effect, Option } from "effect"
import { personMainMount } from "#outer/spaces/main-mount"
import { outerFleetDevicePairings } from "#outer/database/fleet-device-pairing-schema"
import { authorizeInteractionAddressee } from "#outer/runtime/person-addressed-interaction-authority"
import type { RuntimeInteractionRecord } from "#outer/runtime/interaction-repository"
import type { GatewayEventBusApi } from "@outer/gate"
import {
  accountSettingsOf,
  accountSpaceNotHereYet,
} from "#outer/users/account-settings"
import { createRuntimeEvent } from "#outer/runtime/events"

export class PersonalAttentionRefusal extends Data.TaggedError(
  "PersonalAttentionRefusal",
)<{
  readonly code:
    | "foreign_viewer"
    | "personal_root_required"
    | "surface_unavailable"
  readonly message: string
}> {}

function requirePersonalRoot(viewer: ContextIdentityOwnerPrincipalRef) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const root = yield* personMainMount(db, viewer.contextIdentityId)
    if (!root) {
      return yield* Effect.fail(
        new PersonalAttentionRefusal({
          code: "personal_root_required",
          message:
            "Personal attention routing requires the viewer's persisted Main space.",
        }),
      )
    }
    return root
  })
}

function authorizePersonalSurface(input: {
  readonly viewer: ContextIdentityOwnerPrincipalRef
  readonly personalSpaceId: string
  readonly surface: PersonalAttentionSurface
}) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const surface = input.surface
    if (surface.kind === "main" && surface.surfaceRef === input.personalSpaceId)
      return surface
    if (surface.kind === "paired_weak_client") {
      const pairing = yield* db
        .select()
        .from(outerFleetDevicePairings)
        .where(
          and(
            eq(outerFleetDevicePairings.pairingId, surface.pairingRef),
            eq(
              outerFleetDevicePairings.contextIdentityId,
              input.viewer.contextIdentityId,
            ),
            eq(outerFleetDevicePairings.deviceId, surface.surfaceRef),
            eq(outerFleetDevicePairings.status, "acknowledged"),
          ),
        )
        .get()
      const now = yield* Clock.currentTimeMillis
      if (
        pairing &&
        pairing.revokedAt === null &&
        pairing.disposedAt === null &&
        pairing.expiresAt !== null &&
        Date.parse(pairing.expiresAt) > now
      )
        return surface
    }
    return yield* Effect.fail(
      new PersonalAttentionRefusal({
        code: "surface_unavailable",
        message:
          "The personal surface is unbound, expired, revoked, or belongs to another viewer.",
      }),
    )
  })
}

export function readPersonalAttentionPreferences(input: {
  readonly viewer: ContextIdentityOwnerPrincipalRef
  readonly recordFamily: PersonalAttentionRecordFamily
}) {
  return Effect.gen(function* () {
    const root = yield* requirePersonalRoot(input.viewer)
    const settings = yield* accountSettingsOf(input.viewer).pipe(
      Effect.map(Option.some),
      Effect.catchIf(accountSpaceNotHereYet, () =>
        Effect.succeed(Option.none<AccountSettings>()),
      ),
    )
    if (Option.isNone(settings)) return null
    const family = settings.value.notifications?.[input.recordFamily]
    if (family === undefined) return null
    return {
      surfaceChain: (family.surfaces ?? [{ kind: "main" as const }]).map(
        (surface): PersonalAttentionSurface =>
          surface.kind === "main"
            ? { kind: "main", surfaceRef: root.spaceId }
            : surface,
      ),
      watch: family.watch ?? false,
      muted: family.muted ?? false,
    }
  })
}

export function resolvePersonalInteractionDelivery(input: {
  readonly payload?: unknown
  readonly viewer: ContextIdentityOwnerPrincipalRef
  readonly addressing: AdmittedInteractionAddressing
  readonly taskId: string
  readonly recordFamily: PersonalAttentionRecordFamily
}) {
  return Effect.gen(function* () {
    yield* authorizeInteractionAddressee(input)
    const root = yield* requirePersonalRoot(input.viewer)
    const preferences = yield* readPersonalAttentionPreferences(input)
    const surfaces = preferences?.surfaceChain ?? [
      { kind: "main" as const, surfaceRef: root.spaceId },
    ]
    const permitted = yield* Effect.forEach(surfaces, (surface) =>
      authorizePersonalSurface({
        viewer: input.viewer,
        personalSpaceId: root.spaceId,
        surface,
      }).pipe(
        Effect.map((allowed) => [allowed]),
        Effect.catchTag("PersonalAttentionRefusal", () =>
          Effect.succeed<ReadonlyArray<PersonalAttentionSurface>>([]),
        ),
      ),
    ).pipe(Effect.map((found) => found.flat()))
    return {
      viewer: input.viewer,
      personalSpaceId: root.spaceId,
      surfaceChain:
        permitted.length > 0
          ? permitted
          : [{ kind: "main" as const, surfaceRef: root.spaceId }],
      watch: preferences?.watch ?? false,
      muted: preferences?.muted ?? false,
    }
  })
}

export function personalInteractionRecordFamily(
  kind: string,
): PersonalAttentionRecordFamily {
  return kind === "permission"
    ? "approval"
    : kind === "question"
      ? "question"
      : "interaction"
}

export function publishPersonalInteractionWake(
  interaction: RuntimeInteractionRecord,
  eventBus: GatewayEventBusApi,
) {
  return Effect.gen(function* () {
    yield* Effect.forEach(
      interaction.addressing.addressees,
      ({ principal }) =>
        Effect.gen(function* () {
          yield* authorizeInteractionAddressee({
            viewer: principal,
            payload: interaction.payload,
            addressing: interaction.addressing,
            taskId: interaction.taskId,
          })
          yield* eventBus.publish(
            createRuntimeEvent({
              eventId: `event:person-interaction:${interaction.id}:${interaction.status}:${principal.contextIdentityId}`,
              occurredAt: interaction.updatedAt,
              type:
                interaction.status === "pending"
                  ? "runtime.interaction.asked"
                  : "runtime.interaction.replied",
              personId: principal.contextIdentityId,
              source: "person_addressed_interaction",
              requestId: interaction.id,
              properties: {
                creatorPersonId: interaction.personId,
                status: interaction.status,
              },
            }),
          )
          return yield* Effect.void
        }).pipe(
          Effect.catchTag("InteractionAddressingRefusal", () => Effect.void),
        ),
      { discard: true },
    )
  })
}
