import { appReachesSpace } from "#outer/apps/app-space-reach"
import { fleetSessionAppConnection } from "#outer/gateway/http/fleet-session-auth"
import { FleetSessionVerificationService } from "#outer/fleet/session-verification-service"
import { recordMember } from "#outer/fleet/member-records"
import { PersonMembers } from "#outer/fleet/person-members"
import { signRosterForChangedMembers } from "#outer/fleet/local-fleet-roster"
import {
  AppConnectionService,
  type AppConnectionServiceApi,
  type AppManagedConnectionInput,
  GatewayEventBus,
  GatewayRequestAuth,
  UsersAuthService,
} from "@outer/gate"
import { Context, Data, Effect, Layer, Option, Schema } from "effect"
import {
  nullableStringField,
  objectField,
  stringArrayField,
  stringField,
} from "#outer/gateway/http/fields"
import {
  appConnectionResponse,
  appPairRequestResponse,
} from "#outer/gateway/http/projections"
import type {
  GatewayAppConnectionRecord,
  GatewayAppConnectionWrite,
  GatewayAppEventTypeRecord,
  GatewayAppPairRequestWrite,
} from "#outer/gateway/http/types"
import { standingSpaceIdOf } from "#outer/spaces/designations"
import {
  capturedServices,
  type ServiceOperations,
} from "#outer/effect/captured-services"
import { createRuntimeEvent } from "#outer/runtime/events"
import {
  approveFleetDevicePairing,
  DevicePairingRefused,
  refuseRevokedDeviceKey,
} from "#outer/fleet/device-pairing-service"
import { submitAuthenticatedAppIngress } from "#outer/runtime/services/app-ingress-command"
import { prewarmSpacePluginCells } from "#outer/runtime/services/user-runtime-workflows"
import { nowIso } from "#outer/shared/time"
import { OuterUsersRepository } from "#outer/users/repository"
import { FleetRosterServiceError } from "#outer/fleet/roster-service"
import {
  namePairedDevice,
  redeemedWhile,
  redeemPairingCode,
} from "#outer/pairing/device-pairings"
import {
  OuterAppsRepository,
  type OuterAppsRepositoryApi,
} from "#outer/apps/repository"
import * as Crypto from "@outer/utils/crypto"

/** Minimum app pairing request lifetime accepted from public create input. */
const APP_PAIRING_MIN_TTL_MS = 1_000
/** Maximum app pairing request lifetime accepted from public create input. */
const APP_PAIRING_MAX_TTL_MS = 300_000
/** Default app pairing request lifetime; it must never exceed the explicit max. */
const DEFAULT_APP_PAIRING_TTL_MS = APP_PAIRING_MAX_TTL_MS
export class AppConnectionRefused extends Data.TaggedError(
  "AppConnectionRefused",
)<{
  readonly code:
    | "space_not_approved"
    | "event_type_invalid"
    | "space_required"
    | "admin_required"
    | "person_inactive"
    | "tenant_required"
    | "connection_required"
    | "scope_not_approved"
    | "not_a_tool_provider"
  readonly message: string
}> {}

const AppPairingTtlInputSchema = Schema.Struct({
  ttlMs: Schema.optionalKey(Schema.Number.check(Schema.isFinite())),
})

function ttlMsFromInput(input: unknown) {
  return Schema.decodeUnknownEffect(AppPairingTtlInputSchema)(input).pipe(
    Effect.map(({ ttlMs }) =>
      ttlMs === undefined
        ? DEFAULT_APP_PAIRING_TTL_MS
        : Math.min(
            APP_PAIRING_MAX_TTL_MS,
            Math.max(APP_PAIRING_MIN_TTL_MS, ttlMs),
          ),
    ),
    Effect.catch(() => Effect.succeed(DEFAULT_APP_PAIRING_TTL_MS)),
  )
}

function activeConnection(
  connections: ReadonlyArray<GatewayAppConnectionRecord>,
  personId?: string,
) {
  return (
    connections.find(
      (connection) =>
        connection.status === "active" &&
        (!personId || connection.personId === personId),
    ) ?? null
  )
}

function sameStringArray(
  left: ReadonlyArray<string>,
  right: ReadonlyArray<string>,
) {
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  )
}

function requestAppConnection(apps: OuterAppsRepositoryApi) {
  return Effect.gen(function* () {
    const requestAuth = yield* Effect.serviceOption(GatewayRequestAuth)
    if (
      Option.isNone(requestAuth) ||
      requestAuth.value.auth?.authPrincipal !== "app_token" ||
      !requestAuth.value.auth.appConnectionId
    ) {
      return null
    }
    if (requestAuth.value.auth.fleetSession)
      return fleetSessionAppConnection(requestAuth.value.auth)
    const connection = yield* apps.getConnection({
      personId: requestAuth.value.auth.personId,
      connectionId: requestAuth.value.auth.appConnectionId,
    })
    return connection?.status === "active" ? connection : null
  })
}

function activeConnectionForRequest(
  apps: OuterAppsRepositoryApi,
  personId?: string,
) {
  return Effect.gen(function* () {
    return (
      (yield* requestAppConnection(apps)) ??
      activeConnection(
        personId ? yield* apps.listConnections({ personId }) : [],
        personId,
      )
    )
  })
}

function revokeFleetAuthorityForConnection(input: {
  readonly apps: OuterAppsRepositoryApi
  readonly connectionId: string
  readonly revokedAt: string
}) {
  return Effect.gen(function* () {
    const sessions = yield* FleetSessionVerificationService
    yield* sessions.disposeConnection({
      appConnectionId: input.connectionId,
      now: input.revokedAt,
    })
    const pairing = yield* input.apps.revokeFleetDevicePairing({
      connectionId: input.connectionId,
      revokedAt: input.revokedAt,
    })
    if (!pairing) return
    if (pairing.contextIdentityId !== null) {
      const owner = {
        kind: "context_identity",
        contextIdentityId: pairing.contextIdentityId,
      } as const
      const members = yield* PersonMembers
      yield* Effect.gen(function* () {
        const name =
          (yield* members.view(owner)).standings.find(
            (standing) => standing.key.keyId === pairing.devicePublicKey.keyId,
          )?.name ?? pairing.devicePublicKey.deviceId
        for (const record of yield* members.remove(
          owner,
          pairing.devicePublicKey.keyId,
        ))
          yield* recordMember({ owner, record, name })
        yield* signRosterForChangedMembers(owner)
      }).pipe(
        Effect.catchTag("PersonMembersError", (cause) =>
          Effect.logWarning(
            `The revoked app's device key stays on the person's member list until a member removes it: ${cause.message}`,
          ),
        ),
      )
    }
    yield* Effect.forEach(
      yield* input.apps.requestedFleetDevicePairingIds(
        pairing.devicePublicKey.publicKeyMultibase,
      ),
      (pairingId) =>
        Effect.gen(function* () {
          const request = yield* input.apps.getPairRequestForExchange(pairingId)
          if (request?.status !== "pending") return
          yield* input.apps.upsertPairRequest({
            ...request,
            status: "denied",
            resolvedAt: input.revokedAt,
            updatedAt: input.revokedAt,
          })
          yield* input.apps.disposeFleetDevicePairing({
            pairingId,
            disposedAt: input.revokedAt,
          })
        }),
    )
  })
}

function stillJoiningAccount(cause: unknown) {
  return (
    cause instanceof FleetRosterServiceError &&
    cause.code === "membership_incomplete"
  )
}

function notReadyToConnectDevices() {
  return new DevicePairingRefused({
    code: "roster_unavailable",
    message:
      "This computer is still joining your account, so it cannot connect devices yet. Try again in a moment.",
  })
}

function spaceSlugForConnection(input: {
  readonly connection: GatewayAppConnectionRecord | null
  readonly requestedSpaceSlug: string | null
}) {
  const connection = input.connection
  const requested = input.requestedSpaceSlug
  if (
    !connection ||
    !requested ||
    (!connection.fleetSession && connection.reach === null)
  )
    return Effect.succeed(requested)
  return appReachesSpace({
    personId: connection.personId,
    spaceIds: connection.reach?.spaceIds ?? [],
    spaceSlug: requested,
  }).pipe(
    Effect.flatMap((reached) =>
      reached
        ? Effect.succeed<string | null>(requested)
        : Effect.fail(
            new AppConnectionRefused({
              code: "space_not_approved",
              message: `App connection ${connection.id} is not approved for space "${requested}"`,
            }),
          ),
    ),
  )
}

function normalizeAppEventType(rawType: string | null) {
  return Effect.gen(function* () {
    const type = rawType?.trim().toLowerCase() ?? ""
    if (!type || !/^[a-z0-9][a-z0-9._:-]{1,127}$/.test(type)) {
      return yield* new AppConnectionRefused({
        code: "event_type_invalid",
        message:
          "Event type must be a stable namespaced identifier, like messages.received",
      })
    }
    return type
  })
}

function nullableShortText(value: string | null): string | null {
  const normalized = value?.replace(/\s+/g, " ").trim() ?? ""
  return normalized ? normalized.slice(0, 240) : null
}

type ApprovedSpaces = {
  readonly spaceIds: ReadonlyArray<string>
  readonly spacesToMake: ReadonlyArray<string>
}

function approvedSpacesNamed(personId: string, names: ReadonlyArray<string>) {
  return Effect.gen(function* () {
    const named = yield* Effect.forEach(
      [...new Set(names.map((name) => name.trim()).filter(Boolean))].sort(),
      (name) =>
        standingSpaceIdOf(personId, name).pipe(
          Effect.map((spaceId) => ({ name, spaceId })),
        ),
    )
    return {
      spaceIds: named.flatMap(({ spaceId }) =>
        Option.isSome(spaceId) ? [spaceId.value] : [],
      ),
      spacesToMake: named.flatMap(({ name, spaceId }) =>
        Option.isNone(spaceId) ? [name] : [],
      ),
    } satisfies ApprovedSpaces
  })
}

function createManagedConnection(input: AppManagedConnectionInput) {
  return Effect.gen(function* () {
    const apps = yield* OuterAppsRepository
    const auth = yield* UsersAuthService
    const users = yield* OuterUsersRepository
    const crypto = yield* Crypto.Crypto
    const now = yield* Effect.sync(nowIso)
    const currentPersonId = yield* auth.currentPersonId()
    const requestedPersonId = stringField(
      input,
      "personId",
      currentPersonId,
    ).trim()
    if (requestedPersonId !== currentPersonId) {
      const currentUser = yield* users.loginOfPerson(currentPersonId)
      if (currentUser?.role !== "admin") {
        return yield* new AppConnectionRefused({
          code: "admin_required",
          message:
            "Only admins can create managed app connections for other users",
        })
      }
      const targetUser = yield* users.loginOfPerson(requestedPersonId)
      if (targetUser?.status !== "active") {
        return yield* new AppConnectionRefused({
          code: "person_inactive",
          message: "Managed app connection target user is not active",
        })
      }
    }
    const personId = requestedPersonId
    const tenantId = input.tenantId
    const appId = stringField(input, "appId", "managed-app")
    const name = stringField(input, "name", "Managed App")
    const appVersion = nullableStringField(input, "appVersion")
    const deviceName = nullableStringField(input, "deviceName")
    const scopes = stringArrayField(input, "scopes")
    const spaces = yield* approvedSpacesNamed(
      personId,
      stringArrayField(input, "spaceSlugs"),
    )
    const matchingConnections = (yield* apps.listConnections({ personId }))
      .filter(
        (connection) =>
          connection.status === "active" &&
          !connection.pairedDevice &&
          connection.appId === appId &&
          connection.tenantId === tenantId,
      )
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    const existing = matchingConnections[0]
    if (existing) {
      const token = `app_${(yield* crypto.randomUUIDv4.pipe(Effect.orDie)).replaceAll("-", "")}`
      const staleConnections = matchingConnections.slice(1)
      yield* Effect.forEach(staleConnections, (connection) =>
        apps.deleteConnection({
          personId,
          connectionId: connection.id,
        }),
      )
      const shouldUpdate =
        existing.name !== name ||
        existing.appVersion !== appVersion ||
        existing.deviceName !== deviceName ||
        !sameStringArray(existing.scopes, scopes) ||
        !sameStringArray(existing.spaceIds, spaces.spaceIds) ||
        !sameStringArray(existing.spacesToMake, spaces.spacesToMake)
      const saved = shouldUpdate
        ? yield* apps.upsertConnection({
            ...existing,
            name,
            appVersion,
            deviceName,
            tenantId,
            scopes,
            spaceIds: spaces.spaceIds,
            spacesToMake: spaces.spacesToMake,
            token,
            updatedAt: now,
          })
        : yield* apps.upsertConnection({
            ...existing,
            token,
            updatedAt: now,
          })
      return {
        connection: appConnectionResponse(saved),
        token,
      }
    }
    const token = `app_${(yield* crypto.randomUUIDv4.pipe(Effect.orDie)).replaceAll("-", "")}`
    const connection: GatewayAppConnectionWrite = {
      id: `app-connection:${yield* crypto.randomUUIDv4.pipe(Effect.orDie)}`,
      personId,
      tenantId,
      appId,
      name,
      appVersion,
      deviceName,
      scopes,
      spaceIds: spaces.spaceIds,
      spacesToMake: spaces.spacesToMake,
      status: "active",
      createdAt: now,
      updatedAt: now,
      revokedAt: null,
      lastUsedAt: null,
      token,
      pairedDevice: false,
    }
    const saved = yield* apps.upsertConnection(connection)
    return {
      connection: appConnectionResponse(saved),
      token,
    }
  })
}

export class AppManagedConnectionService extends Context.Service<
  AppManagedConnectionService,
  { readonly createManagedConnection: typeof createManagedConnection }
>()("@outer/distro/AppManagedConnectionService") {}

const appConnectionOperations = {
  listConnections: () =>
    Effect.gen(function* () {
      const apps = yield* OuterAppsRepository
      const auth = yield* UsersAuthService
      const personId = yield* auth.currentPersonId()
      return {
        connections: (yield* apps.listConnections({ personId })).map(
          appConnectionResponse,
        ),
      }
    }),
  currentConnection: () =>
    Effect.gen(function* () {
      const apps = yield* OuterAppsRepository
      const auth = yield* UsersAuthService
      const connection = yield* activeConnectionForRequest(
        apps,
        yield* auth.currentPersonId(),
      )
      return {
        connection: connection ? appConnectionResponse(connection) : null,
      }
    }),
  revokeConnection: (connectionId) =>
    Effect.gen(function* () {
      const apps = yield* OuterAppsRepository
      const auth = yield* UsersAuthService
      const personId = yield* auth.currentPersonId()
      const current = yield* apps.getConnection({ personId, connectionId })
      if (!current) return { connection: null }
      const now = nowIso()
      const updated: GatewayAppConnectionRecord = {
        ...current,
        status: "revoked",
        revokedAt: now,
        updatedAt: now,
      }
      const saved = yield* apps.upsertConnection(updated)
      yield* revokeFleetAuthorityForConnection({
        apps,
        connectionId: saved.id,
        revokedAt: now,
      })
      return { connection: appConnectionResponse(saved) }
    }),
  revokeConnectionsOfPerson: (personId) =>
    Effect.gen(function* () {
      const apps = yield* OuterAppsRepository
      const now = nowIso()
      yield* Effect.forEach(
        (yield* apps.listConnections({ personId })).filter(
          ({ status }) => status === "active",
        ),
        (connection) =>
          Effect.gen(function* () {
            const saved = yield* apps.upsertConnection({
              ...connection,
              status: "revoked",
              revokedAt: now,
              updatedAt: now,
            })
            yield* revokeFleetAuthorityForConnection({
              apps,
              connectionId: saved.id,
              revokedAt: now,
            })
          }),
        { discard: true },
      )
    }),
  revokeCurrentConnection: () =>
    Effect.gen(function* () {
      const apps = yield* OuterAppsRepository
      const auth = yield* UsersAuthService
      const personId = yield* auth.currentPersonId()
      const now = nowIso()
      const requestAuth = yield* Effect.serviceOption(GatewayRequestAuth)
      if (
        Option.isSome(requestAuth) &&
        requestAuth.value.auth?.fleetSession &&
        requestAuth.value.auth.appConnectionId
      ) {
        const sessions = yield* FleetSessionVerificationService
        const connectionId = requestAuth.value.auth.appConnectionId
        const existing = yield* apps.getConnection({ personId, connectionId })
        if (existing) {
          yield* apps.upsertConnection({
            ...existing,
            status: "revoked",
            revokedAt: now,
            updatedAt: now,
          })
        }
        yield* revokeFleetAuthorityForConnection({
          apps,
          connectionId,
          revokedAt: now,
        })
        yield* sessions.disposeConnection({
          appConnectionId: connectionId,
          now,
        })
        return { revoked: true, connectionId }
      }
      const requestConnection = yield* requestAppConnection(apps)
      if (requestConnection) {
        yield* apps.upsertConnection({
          ...requestConnection,
          status: "revoked",
          revokedAt: now,
          updatedAt: now,
        })
        yield* revokeFleetAuthorityForConnection({
          apps,
          connectionId: requestConnection.id,
          revokedAt: now,
        })
        return { revoked: true, connectionId: requestConnection.id }
      }
      for (const connection of yield* apps.listConnections({ personId })) {
        if (connection.status === "active") {
          yield* apps.upsertConnection({
            ...connection,
            status: "revoked",
            revokedAt: now,
            updatedAt: now,
          })
          yield* revokeFleetAuthorityForConnection({
            apps,
            connectionId: connection.id,
            revokedAt: now,
          })
        }
      }
      return { revoked: true }
    }),
  createPairing: (input) =>
    Effect.gen(function* () {
      const apps = yield* OuterAppsRepository
      yield* refuseRevokedDeviceKey({
        apps,
        devicePublicKey: input.devicePublicKey,
      })
      const app = objectField(input, "app") ?? {}
      const createdAt = nowIso()
      const id = `pair:${crypto.randomUUID()}`
      const appName = stringField(
        input,
        "appName",
        stringField(app, "name", "Outer App"),
      )
      const deviceName = nullableStringField(input, "deviceName")
      const redeemed = yield* redeemPairingCode({
        kind: "client",
        code: input.code,
        added: { kind: "client", id, name: deviceName ?? appName },
      })
      return yield* redeemedWhile(
        redeemed,
        Effect.gen(function* () {
          const request: GatewayAppPairRequestWrite = {
            id,
            personId: redeemed.personId,
            tenantId: null,
            appId: stringField(input, "appId", stringField(app, "id", "app")),
            appName,
            appVersion:
              nullableStringField(input, "appVersion") ??
              nullableStringField(app, "version"),
            deviceName,
            requestedScopes:
              stringArrayField(input, "requestedScopes").length > 0
                ? stringArrayField(input, "requestedScopes")
                : stringArrayField(input, "scopes"),
            requestedSpaceSlugs: [],
            approvedScopes: [],
            approvedSpaceIds: [],
            approvedSpacesToMake: [],
            status: "pending",
            connectionId: null,
            createdAt,
            updatedAt: createdAt,
            expiresAt: new Date(
              Date.now() + (yield* ttlMsFromInput(input)),
            ).toISOString(),
            resolvedAt: null,
          }
          yield* apps.createFleetDevicePairing({
            request,
            devicePublicKey: input.devicePublicKey,
          })
          const stored = yield* apps.getPairRequestForExchange(id)
          if (!stored)
            return yield* Effect.die(
              new Error("The app pairing request was not stored."),
            )
          const approved = yield* approveFleetDevicePairing({
            apps,
            request: stored,
            personId: redeemed.personId,
            now: nowIso(),
          })
          yield* namePairedDevice({
            pairingId: redeemed.pairingId,
            added: {
              kind: "client",
              id: approved.connection.id,
              name: deviceName ?? appName,
            },
          })
          const response = appPairRequestResponse(approved.request, {
            devicePublicKey: approved.pairing.devicePublicKey,
            trustPresentation: approved.delivery.trust,
          })
          return { request: response, delivery: approved.delivery }
        }).pipe(
          Effect.catchIf(stillJoiningAccount, () =>
            Effect.fail(notReadyToConnectDevices()),
          ),
          Effect.catchDefect((defect) =>
            stillJoiningAccount(defect)
              ? Effect.fail(notReadyToConnectDevices())
              : Effect.die(defect),
          ),
        ),
      )
    }),
  createManagedConnection: createManagedConnection,
  registerEventType: (input) =>
    Effect.gen(function* () {
      const apps = yield* OuterAppsRepository
      const auth = yield* UsersAuthService
      const definition = objectField(input, "eventType") ?? {}
      const type = yield* normalizeAppEventType(
        stringField(input, "eventTypeId") || stringField(definition, "type"),
      )
      const personId = yield* auth.currentPersonId()
      const connection = yield* activeConnectionForRequest(apps, personId)
      const existing = (yield* apps.listEventTypes({ personId })).find(
        (candidate) => candidate.id === type,
      )
      const now = nowIso()
      const eventType: GatewayAppEventTypeRecord = {
        id: type,
        personId,
        connectionId: connection?.id ?? null,
        appId: connection?.appId ?? null,
        type,
        displayName:
          nullableShortText(nullableStringField(definition, "displayName")) ??
          nullableShortText(nullableStringField(definition, "name")),
        description: nullableShortText(
          nullableStringField(definition, "description"),
        ),
        schema: objectField(definition, "schema"),
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      }
      return { eventType: yield* apps.upsertEventType(eventType) }
    }),
  ingestEvent: (input) =>
    Effect.gen(function* () {
      const apps = yield* OuterAppsRepository
      const auth = yield* UsersAuthService
      const bus = yield* GatewayEventBus
      const personId = yield* auth.currentPersonId()
      const requestConnection = yield* requestAppConnection(apps)
      if (!requestConnection) {
        return yield* new AppConnectionRefused({
          code: "connection_required",
          message:
            "App event ingress requires an authenticated active app connection with canonical tenant identity.",
        })
      }
      const id = `event:${crypto.randomUUID()}`
      const now = nowIso()
      const event = {
        id,
        personId,
        tenantId: requestConnection.tenantId,
        type: stringField(input, "type", "app.event"),
        payload:
          objectField(input, "payload") ?? objectField(input, "content") ?? {},
        externalEventId: nullableStringField(input, "externalEventId"),
        metadata: objectField(input, "metadata") ?? {},
        // App-token ingress is owned by the authenticated persisted
        // connection. Event input cannot substitute another connection or
        // app identity, even when it belongs to the same user.
        connectionId: requestConnection.id,
        appId: requestConnection.appId,
        createdAt: now,
      }
      const spaceSlug = yield* spaceSlugForConnection({
        connection: requestConnection,
        requestedSpaceSlug: nullableStringField(input, "spaceSlug"),
      })
      const ingress = {
        connectionId: event.connectionId,
        appId: event.appId,
      }
      const savedIngress = yield* submitAuthenticatedAppIngress({
        connectionRef: ingress.connectionId ?? "connection:runtime",
        appId: ingress.appId,
        eventType: event.type,
        content: event.payload,
        externalEventId: event.externalEventId ?? id,
        occurredAt: event.createdAt,
        workerRef: "gateway.app.ingress",
      })
      yield* bus.publish(
        createRuntimeEvent({
          personId,
          tenantId: requestConnection.tenantId,
          type: "runtime.app_event.received",
          source: "gateway_app_ingress",
          connectionId: event.connectionId ?? undefined,
          properties: {
            ...(spaceSlug ? { spaceSlug } : {}),
            eventId: id,
            ingressEventId: savedIngress.result.arrivalId,
            type: event.type,
            status: savedIngress.result.deliveryDeferred
              ? "delivery_deferred"
              : "committed",
            deduplicated: savedIngress.result.admission === "duplicate",
          },
        }),
      )
      const connectionSpaceSlugs =
        requestConnection?.reach &&
        requestConnection.reach.spaceSlugs.length > 0
          ? requestConnection.reach.spaceSlugs
          : spaceSlug
            ? [spaceSlug]
            : []
      if (connectionSpaceSlugs.length > 0) {
        yield* prewarmSpacePluginCells({
          personId,
          spaceSlugs: connectionSpaceSlugs,
        }).pipe(Effect.forkDetach({ startImmediately: true }), Effect.asVoid)
      }
      return {
        event,
        eventId: id,
        ingressEventId: savedIngress.result.arrivalId,
        accepted: true,
        ...(savedIngress.result.admission === "duplicate"
          ? { deduplicated: true }
          : {}),
      }
    }),
  listEventTypes: () =>
    Effect.gen(function* () {
      const apps = yield* OuterAppsRepository
      const auth = yield* UsersAuthService
      const personId = yield* auth.currentPersonId()
      const requestConnection = yield* requestAppConnection(apps)
      const eventTypes = yield* apps.listEventTypes({ personId })
      return {
        eventTypes: requestConnection
          ? eventTypes.filter(
              (eventType) => eventType.connectionId === requestConnection.id,
            )
          : eventTypes,
      }
    }),
  currentUser: () =>
    Effect.gen(function* () {
      const auth = yield* UsersAuthService
      return yield* auth.getCurrentUser()
    }),
} satisfies ServiceOperations<AppConnectionServiceApi>

type AppConnectionOperationServices = Effect.Services<
  ReturnType<
    (typeof appConnectionOperations)[keyof typeof appConnectionOperations]
  >
>

export const appManagedConnectionServiceLayer = Layer.succeed(
  AppManagedConnectionService,
  AppManagedConnectionService.of({ createManagedConnection }),
)

export const outerAppConnectionServiceLayer = Layer.effect(
  AppConnectionService,
  Effect.gen(function* () {
    const services = yield* capturedServices<AppConnectionOperationServices>()
    return AppConnectionService.of({
      listConnections: () =>
        appConnectionOperations
          .listConnections()
          .pipe(Effect.provide(services)),
      currentConnection: () =>
        appConnectionOperations
          .currentConnection()
          .pipe(Effect.provide(services)),
      revokeConnection: (connectionId) =>
        appConnectionOperations
          .revokeConnection(connectionId)
          .pipe(Effect.provide(services)),
      revokeConnectionsOfPerson: (personId) =>
        appConnectionOperations
          .revokeConnectionsOfPerson(personId)
          .pipe(Effect.provide(services)),
      revokeCurrentConnection: () =>
        appConnectionOperations
          .revokeCurrentConnection()
          .pipe(Effect.provide(services)),
      createPairing: (input) =>
        appConnectionOperations
          .createPairing(input)
          .pipe(Effect.provide(services)),
      registerEventType: (input) =>
        appConnectionOperations
          .registerEventType(input)
          .pipe(Effect.provide(services)),
      ingestEvent: (input) =>
        appConnectionOperations
          .ingestEvent(input)
          .pipe(Effect.provide(services)),
      listEventTypes: () =>
        appConnectionOperations.listEventTypes().pipe(Effect.provide(services)),
      currentUser: () =>
        appConnectionOperations.currentUser().pipe(Effect.provide(services)),
      createManagedConnection: (input) =>
        appConnectionOperations
          .createManagedConnection(input)
          .pipe(Effect.provide(services)),
    })
  }),
)
