import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq } from "drizzle-orm"
import { Effect, Option, Schema } from "effect"
import { outerAppPairRequests } from "#outer/database/identity-auth-schema"
import type { GatewayAuthContext } from "@outer/gate"
import type { GatewayApiOperationId } from "@outer/gate/contracts/gateway-api-operations"

export const PAIRED_DEVICE_OPERATIONS = {
  "apps.computers.continuity": "computers.continuity",
  "apps.computers.offline.set": "computers.offline.set",
  "apps.dictation.get": "users.me.dictation.get",
  "apps.images.get": "users.me.images.get",
  "apps.spaces.sharing.get": "users.me.spaces.sharing.get",
  "apps.spaces.invites.create": "users.me.spaces.invites.create",
  "apps.spaces.invites.revoke": "users.me.spaces.invites.revoke",
  "apps.spaces.members.update": "users.me.spaces.members.update",
  "apps.sharedSpaces.list": "users.me.sharedSpaces.list",
  "apps.sharedSpaces.join": "users.me.sharedSpaces.join",
  "apps.sharedSpaces.leave": "users.me.sharedSpaces.leave",
  "apps.sharedSpaces.accounts.list": "users.me.sharedSpaces.accounts.list",
  "apps.folders.files.list": "spaceFolders.files.list",
  "apps.folders.files.content": "spaceFolders.files.content",
  "apps.folders.files.mutate": "spaceFolders.files.mutate",
  "apps.folders.mirrors.list": "spaceFolders.mirrors.list",
  "apps.folders.mirrors.inspect": "spaceFolders.mirrors.inspect",
  "apps.folders.mirrors.bind": "spaceFolders.mirrors.bind",
  "apps.folders.mirrors.unbind": "spaceFolders.mirrors.unbind",
  "apps.folders.mirrors.update": "spaceFolders.mirrors.update",
  "apps.folders.mirrors.sync": "spaceFolders.mirrors.sync",
  "apps.folders.setAuthority": "spaceFolders.setAuthority",
  "apps.folderUploads.step": "folderUploads.step",
  "apps.computerSetup.get": "users.me.computerSetup.get",
  "apps.computerSetup.change": "users.me.computerSetup.change",
  "apps.computerStorage.get": "users.me.computerStorage.get",
  "apps.networkOptions.get": "users.me.networkOptions.get",
  "apps.networkOptions.change": "users.me.networkOptions.change",
  "apps.appProductPlugins.downloads": "productPlugins.downloads",
  "apps.appProductPlugins.updates": "productPlugins.updates",
  "apps.appProductPlugins.rollback": "productPlugins.rollback",
  "apps.appProductPlugins.updateHistory": "productPlugins.updateHistory",
  "apps.appProductPlugins.marketplaces.change":
    "productPlugins.marketplaces.change",
  "apps.appProductPlugins.marketplaces.refresh":
    "productPlugins.marketplaces.refresh",
  "apps.appProductPlugins.editCopy": "productPlugins.editCopy",
  "apps.appProductPlugins.folders.list": "productPlugins.folders.list",
  "apps.appProductPlugins.folders.change": "productPlugins.folders.change",
} as const satisfies Partial<
  Record<GatewayApiOperationId, GatewayApiOperationId>
>

const RequestedAppScopes = Schema.fromJsonString(Schema.Array(Schema.String))

export function deviceRequestedScopes(
  auth: GatewayAuthContext,
  scopes: ReadonlyArray<string>,
) {
  return Effect.gen(function* () {
    if (!auth.appConnectionId || !isPersonalDevice(auth)) return false
    const database = yield* SqliteGatewayDatabase
    const pairing = yield* database.db
      .select({ scopes: outerAppPairRequests.requestedScopesJson })
      .from(outerAppPairRequests)
      .where(
        and(
          eq(outerAppPairRequests.connectionId, auth.appConnectionId),
          eq(outerAppPairRequests.personId, auth.personId),
          eq(outerAppPairRequests.status, "approved"),
        ),
      )
      .limit(1)
      .get()
    const requested =
      pairing && Schema.decodeUnknownOption(RequestedAppScopes)(pairing.scopes)

    return (
      requested !== undefined &&
      Option.isSome(requested) &&
      scopes.every((scope) => requested.value.includes(scope))
    )
  })
}

export function isPersonalDevice(auth: GatewayAuthContext | null) {
  return (
    auth?.authPrincipal === "app_token" &&
    auth.appPairedDevice &&
    auth.appEverySpace &&
    !auth.apiGrant
  )
}
