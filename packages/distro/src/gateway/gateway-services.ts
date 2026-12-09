import type { GatewayRuntimeFoundation } from "@outer/gate/runtime"
import type { Layer } from "effect"
import type { outerAppServices } from "#outer/apps/service"
import type * as BunCrypto from "#outer/crypto/platform/bun-crypto"
import type { outerDatabase } from "#outer/database/index"
import type { outerSpaceFolderServices } from "#outer/folders/module"
import type { RateLimiterService } from "#outer/gateway/http/rate-limiter"
import type { WebGatewayPhysicalSessionService } from "#outer/gateway/http/web-gateway-physical-session-service"
import type { ProvidedBy } from "#outer/gateway/service-stack"
import type { outerManagedPolicy } from "#outer/managed-policy/machine-policy-module"
import type { outerPluginServices } from "#outer/plugins/module"
import type {
  outerGatewayFleetCryptoLayer,
  outerRuntimeServices,
} from "#outer/runtime/service"
import type { outerSpaceServices } from "#outer/spaces/service"
import type { SpaceProjectionHandedOver } from "#outer/spaces/services/space-projection-lazy-service"
import type { ConfigDraftSubmitHandedOver } from "#outer/task/composition/config-draft-submit-layer"
import type { outerTelemetryServices } from "#outer/telemetry/service"
import type { outerUsersAuthService } from "#outer/users/service"
import type { OuterProviderOAuthSessionManager } from "#outer/users/services/provider-oauth-session-manager"
import type { outerWorkspaceServices } from "#outer/workspace/service"

export type GatewayHostServices = Layer.Success<
  typeof BunCrypto.layer | typeof outerGatewayFleetCryptoLayer
>

export type GatewayServices =
  | ConfigDraftSubmitHandedOver
  | GatewayHostServices
  | GatewayRuntimeFoundation
  | OuterProviderOAuthSessionManager
  | RateLimiterService
  | SpaceProjectionHandedOver
  | WebGatewayPhysicalSessionService
  | ProvidedBy<
      ReturnType<
        | typeof outerAppServices
        | typeof outerDatabase
        | typeof outerManagedPolicy
        | typeof outerPluginServices
        | typeof outerRuntimeServices
        | typeof outerSpaceFolderServices
        | typeof outerSpaceServices
        | typeof outerTelemetryServices
        | typeof outerUsersAuthService
        | typeof outerWorkspaceServices
      >
    >
