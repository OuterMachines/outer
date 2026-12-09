import { appReachesSpace } from "#outer/apps/app-space-reach"
import type { GatewayAuthContext } from "@outer/gate"
import { Effect } from "effect"
import type { GatewayAppConnectionRecord } from "./types.js"

export function appConnectionFrame(connection: GatewayAppConnectionRecord) {
  return {
    id: connection.id,
    personId: connection.personId,
    tenantId: connection.tenantId,
    appId: connection.appId,
    name: connection.name,
    appVersion: connection.appVersion,
    deviceName: connection.deviceName,
    scopes: connection.scopes,
    spaceSlugs: connection.reach?.spaceSlugs ?? [],
  }
}

export function appSocketAuth(connection: GatewayAppConnectionRecord) {
  return {
    auth: {
      personId: connection.personId,
      tokenId: connection.id,
      authPrincipal: "app_token" as const,
      tokenPrefix: "app",
      appConnectionId: connection.id,
      appConnectionName: connection.name,
      appScopes: connection.scopes,
      appSpaceIds: connection.reach?.spaceIds ?? null,
      appSpaceSlugs: connection.reach?.spaceSlugs ?? null,
      appSpacesToMake: connection.spacesToMake,
      appPairedDevice: connection.pairedDevice,
      fleetSession: connection.fleetSession,
    },
  } satisfies { readonly auth: GatewayAuthContext }
}

function hasScope(connection: GatewayAppConnectionRecord, scope: string) {
  return connection.scopes.includes(scope)
}

export function requireAppScope(
  connection: GatewayAppConnectionRecord,
  scopes: ReadonlyArray<string>,
  frameType: string,
) {
  if (scopes.some((scope) => hasScope(connection, scope))) return Effect.void
  return Effect.fail(
    new Error(
      `App connection is not approved for ${frameType}; missing one of: ${scopes.join(", ")}`,
    ),
  )
}

export function appSpaceSlug(
  connection: GatewayAppConnectionRecord,
  value: string | undefined,
  operation: string,
) {
  const spaceSlug = value?.trim() || null
  if (!spaceSlug || (!connection.fleetSession && connection.reach === null))
    return Effect.succeed(spaceSlug)
  return appReachesSpace({
    personId: connection.personId,
    spaceIds: connection.reach?.spaceIds ?? [],
    spaceSlug,
  }).pipe(
    Effect.flatMap((reached) =>
      reached
        ? Effect.succeed<string | null>(spaceSlug)
        : Effect.fail(
            new Error(
              `App connection ${connection.id} is not approved for ${operation} in space ${spaceSlug}`,
            ),
          ),
    ),
  )
}
