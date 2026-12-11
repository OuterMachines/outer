import { appReachesSpace } from "#outer/apps/app-space-reach"
import { GatewayRequestAuth } from "@outer/gate"
import { Effect, Option } from "effect"

const APP_RUNTIME_SCOPE_MAP = {
  "sessions.read": ["commands.list", "workspace.describe"],
  "sessions.update": ["workspace.grants.revoke"],
  "turns.submit": ["turns.submit", "commands.execute"],
  "turns.abort": [],
  "uploads.write": ["uploads.*"],
  "interactions.read": ["interactions.list", "interactions.read"],
  "interactions.reply": ["interactions.reply"],
  "channels.interactions.reply": ["interactions.reply"],
  "events.submit": ["apps.ingress.enqueue"],
  "channels.register": ["channels.register", "channels.unregister"],
  "channels.inbound.submit": ["channels.inbound.submit"],
}

function actionAllowedForAppScopes(
  appScopes: ReadonlyArray<string>,
  action: string,
): boolean {
  if (action === "runtime.status.get") return true
  const allowed = new Set(appScopes)
  for (const [scope, runtimeScopes] of Object.entries(APP_RUNTIME_SCOPE_MAP)) {
    if (!appScopes.includes(scope)) continue
    for (const runtimeScope of runtimeScopes) {
      allowed.add(runtimeScope)
    }
  }
  return allowed.has(action)
}

export function assertRuntimeCommandAppAccess(input: {
  readonly action: string
  readonly spaceSlug?: string | null
  readonly spaceId?: string | null
}) {
  return Effect.gen(function* () {
    const requestAuth = yield* Effect.serviceOption(GatewayRequestAuth)
    if (
      Option.isNone(requestAuth) ||
      requestAuth.value.auth?.authPrincipal !== "app_token"
    ) {
      return yield* Effect.void
    }

    const auth = requestAuth.value.auth
    if (!actionAllowedForAppScopes(auth.appScopes ?? [], input.action)) {
      return yield* Effect.fail(
        new Error(
          `App connection is not approved for ${input.action}; missing runtime scope`,
        ),
      )
    }

    if (!auth.fleetSession && auth.appSpaceIds == null)
      return yield* Effect.void
    const allowedSpaceIds = auth.appSpaceIds ?? []
    const spaceId = input.spaceId?.trim()
    if (spaceId) {
      if (allowedSpaceIds.includes(spaceId)) return yield* Effect.void
      if (
        yield* appReachesSpace({
          personId: auth.personId,
          spaceIds: allowedSpaceIds,
          spaceSlug: spaceId,
        })
      )
        return yield* Effect.void
      return yield* Effect.fail(
        new Error(`App connection is not approved for space "${spaceId}"`),
      )
    }
    const spaceSlug = input.spaceSlug?.trim()
    if (!spaceSlug) return yield* Effect.void
    if (
      yield* appReachesSpace({
        personId: auth.personId,
        spaceIds: allowedSpaceIds,
        spaceSlug,
      })
    )
      return yield* Effect.void
    return yield* Effect.fail(
      new Error(`App connection is not approved for space "${spaceSlug}"`),
    )
  })
}
