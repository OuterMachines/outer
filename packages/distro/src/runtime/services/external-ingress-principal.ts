import { GatewayRequestAuth } from "@outer/gate"
import { Effect, Option } from "effect"
import { OuterAppsRepository } from "../../apps/repository.js"

type RuntimeIngressPrincipal =
  | {
      readonly kind: "authenticated_app"
      readonly tenantId: string | null
      readonly connectionId: string
      readonly appId: string
    }
  | {
      readonly kind: "internal_tenantless"
      readonly tenantId: null
    }

/**
 * Resolves external app authority from the persisted authenticated connection.
 * Non-app runtime commands are internal tenantless roots and are explicit here.
 */
export function resolveRuntimeIngressPrincipal(input: {
  readonly personId: string
}) {
  return Effect.gen(function* () {
    const requestAuth = yield* Effect.serviceOption(GatewayRequestAuth)
    if (
      Option.isNone(requestAuth) ||
      requestAuth.value.auth?.authPrincipal !== "app_token"
    ) {
      return {
        kind: "internal_tenantless" as const,
        tenantId: null,
      }
    }

    const auth = requestAuth.value.auth
    const connectionId = auth.appConnectionId?.trim()
    if (!connectionId || auth.personId !== input.personId) {
      return yield* Effect.fail(
        new Error(
          "App ingress requires an exact authenticated app connection principal.",
        ),
      )
    }
    const apps = yield* OuterAppsRepository
    const connection = yield* apps.getConnectionForGateway(connectionId)
    if (
      !connection ||
      connection.status !== "active" ||
      connection.personId !== input.personId
    ) {
      return yield* Effect.fail(
        new Error(
          "Authenticated app ingress connection is missing, inactive, or foreign.",
        ),
      )
    }
    return {
      kind: "authenticated_app" as const,
      tenantId: connection.tenantId,
      connectionId: connection.id,
      appId: connection.appId,
    }
  })
}

export function runtimeIngressConnection(input: {
  readonly principal: RuntimeIngressPrincipal
  readonly requestedConnectionId?: string | null
  readonly requestedAppId?: string | null
  readonly internalConnectionId: string
}) {
  return Effect.gen(function* () {
    const requestedConnectionId = input.requestedConnectionId?.trim() || null
    const requestedAppId = input.requestedAppId?.trim() || null
    if (input.principal.kind === "internal_tenantless") {
      return {
        tenantId: input.principal.tenantId,
        connectionId: requestedConnectionId ?? input.internalConnectionId,
        appId: requestedAppId,
      }
    }
    if (
      (requestedConnectionId &&
        requestedConnectionId !== input.principal.connectionId) ||
      (requestedAppId && requestedAppId !== input.principal.appId)
    ) {
      return yield* Effect.fail(
        new Error(
          "App ingress cannot override its authenticated connection or app identity.",
        ),
      )
    }
    return {
      tenantId: input.principal.tenantId,
      connectionId: input.principal.connectionId,
      appId: input.principal.appId,
    }
  })
}
