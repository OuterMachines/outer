import {
  GatewayClientIdentityFailureSchema,
  GatewayClientIdentityGenerationSchema,
} from "@outer/gate/contracts/client-identity"
import { UsersAuthStableUserIdSchema } from "@outer/gate/contracts/users-auth"
import { Schema } from "effect"

export const DesktopClientGatewayIdentityInstalledSchema = Schema.Struct({
  version: Schema.Literal(1),
  installed: Schema.Literal(true),
})

export const DesktopClientGatewayIdentityUninstalledSchema = Schema.Struct({
  version: Schema.Literal(1),
  uninstalled: Schema.Literal(true),
  terminalAcknowledged: Schema.Literal(true),
})

export const DesktopClientGatewayIdentitySignalSchema = Schema.Union([
  Schema.Struct({
    version: Schema.Literal(1),
    kind: Schema.Literal("generation"),
    generation: GatewayClientIdentityGenerationSchema,
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    kind: Schema.Literal("failure"),
    failure: GatewayClientIdentityFailureSchema,
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    kind: Schema.Literal("completed"),
  }),
])

export const DesktopClientGatewayIdentityServerReadinessInputSchema =
  Schema.Struct({
    version: Schema.Literal(1),
    generation: GatewayClientIdentityGenerationSchema,
  })

export const DesktopClientGatewayIdentityUserRuntimeReadinessInputSchema =
  Schema.Struct({
    version: Schema.Literal(1),
    generation: GatewayClientIdentityGenerationSchema,
    userId: UsersAuthStableUserIdSchema,
  })

export const DesktopClientGatewayIdentityReadySchema = Schema.Struct({
  version: Schema.Literal(1),
  ready: Schema.Literal(true),
})

export const DesktopClientGatewayIdentityIpc = Object.freeze({
  generationSnapshot: "outer:client-gateway-identity:generation-snapshot",
  generationInstall: "outer:client-gateway-identity:generation-install",
  generationUninstall: "outer:client-gateway-identity:generation-uninstall",
  serverReadiness: "outer:client-gateway-identity:server-readiness",
  exactUserRuntimeReadiness:
    "outer:client-gateway-identity:exact-user-runtime-readiness",
})
