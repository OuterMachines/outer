import { managedHostedComputerDenial } from "@outer/gate/contracts/managed-policy"
import { ManagedPolicy } from "#outer/managed-policy/managed-policy"
import { decodeRequest } from "#outer/gateway/http/request-decode"
import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import { Effect, Option, Schema } from "effect"
import {
  FleetAddComputerInputSchema,
  FleetDestroyComputerInputSchema,
  FleetNetworkCredentialInputSchema,
  FleetProvisioningService,
} from "#outer/fleet/provisioning-service"
import {
  notFound,
  ok,
  readJsonBody,
  refusal,
  type Refusal,
  type RefusalStatus,
  unauthorized,
  forbidden,
} from "#outer/gateway/http/responses"
import {
  type GatewayOperationHandlers,
  type GatewayRouteContext,
  type GatewayRouteInput,
  routeParameter,
} from "#outer/gateway/http/routes/context"

const decodeAddComputerInput = decodeRequest(FleetAddComputerInputSchema)
const decodeNetworkCredentialInput = decodeRequest(
  FleetNetworkCredentialInputSchema,
)
const decodeDestroyInput = decodeRequest(FleetDestroyComputerInputSchema)

function canManageFleet(context: GatewayRouteContext): boolean {
  return (
    context.auth?.authPrincipal === "user_access_token" ||
    context.auth?.authPrincipal === "admin_env"
  )
}

function body(request: GatewayRouteContext["request"]) {
  return readJsonBody(request).pipe(Effect.map((value) => value ?? {}))
}

const FleetTaggedErrorSchema = Schema.Struct({
  _tag: Schema.String,
  code: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
})
const decodeFleetTaggedError = Schema.decodeUnknownOption(
  FleetTaggedErrorSchema,
)

const FLEET_ERROR_REFUSALS = new Map<
  string,
  { readonly status: RefusalStatus; readonly code: string }
>([
  [
    "FleetProviderUnavailable",
    { status: 404, code: "fleet_provider_unavailable" },
  ],
  [
    "FleetProviderNotRunnable",
    { status: 503, code: "fleet_provider_not_runnable" },
  ],
  [
    "FleetPairingUnavailable",
    { status: 503, code: "fleet_pairing_unavailable" },
  ],
  [
    "InfrastructureHostProviderError",
    { status: 503, code: "infrastructure_host_provider_failed" },
  ],
  ["FleetDestroyRefused", { status: 409, code: "fleet_destroy_refused" }],
  [
    "FleetNetworkUnavailable",
    { status: 409, code: "fleet_network_unavailable" },
  ],
])

function fleetErrorRefusal(error: GatewayUnknownValue): Refusal | undefined {
  const decoded = decodeFleetTaggedError(error)
  if (Option.isNone(decoded)) return undefined
  const message =
    error instanceof Error && error.message
      ? error.message
      : (decoded.value.message ?? decoded.value._tag)
  const answer = FLEET_ERROR_REFUSALS.get(decoded.value._tag)
  return answer === undefined
    ? undefined
    : { ...answer, code: decoded.value.code ?? answer.code, message }
}

const gatewayPolicy = Effect.gen(function* () {
  const managed = yield* Effect.serviceOption(ManagedPolicy)
  return Option.isNone(managed)
    ? null
    : (yield* managed.value.forGateway).policy
})

function fleetRoute<A, E, R>(
  answer: (
    input: GatewayRouteInput,
    personId: string,
    service: FleetProvisioningService["Service"],
  ) => Effect.Effect<A, E, R>,
) {
  return (input: GatewayRouteInput) => {
    const { options, request } = input
    return Effect.gen(function* () {
      if (!canManageFleet(input) || !input.auth) {
        return unauthorized(
          request,
          options,
          "Fleet provisioning requires user auth",
        )
      }
      const personId = input.auth.personId
      return yield* answer(input, personId, yield* FleetProvisioningService)
    }).pipe(
      Effect.catch((error) => {
        const refused = fleetErrorRefusal(error)
        return refused === undefined
          ? Effect.fail(error)
          : Effect.succeed(refusal(request, options, refused))
      }),
    )
  }
}

export const fleetProvisioningOperations = {
  "gateway.internal.fleet.provisioning.providers": fleetRoute(
    (input, personId, service) =>
      Effect.gen(function* () {
        const providers = yield* service.listProviders({ personId })
        const policy = yield* gatewayPolicy
        return ok(input.request, input.options, {
          providers:
            policy === null
              ? providers
              : providers.filter(
                  (provider) =>
                    managedHostedComputerDenial(policy, provider.providerId) ===
                    undefined,
                ),
          networks: yield* service.hostedNetworks(),
        })
      }),
  ),
  "gateway.internal.fleet.provisioning.networkCredential": fleetRoute(
    (input, personId, service) =>
      Effect.gen(function* () {
        const credential = yield* decodeNetworkCredentialInput(
          yield* body(input.request),
        )
        return ok(
          input.request,
          input.options,
          yield* service.storeNetworkCredential({
            personId,
            pluginId: routeParameter(input, "pluginId"),
            credential,
          }),
          201,
        )
      }),
  ),
  "gateway.internal.fleet.provisioning.networkCredentialStatus": fleetRoute(
    (input, personId, service) =>
      Effect.gen(function* () {
        return ok(
          input.request,
          input.options,
          yield* service.networkCredentialStatus({
            personId,
            pluginId: routeParameter(input, "pluginId"),
          }),
        )
      }),
  ),
  "gateway.internal.fleet.provisioning.addComputer": fleetRoute(
    (input, personId, service) =>
      Effect.gen(function* () {
        const computer = yield* decodeAddComputerInput(
          yield* body(input.request),
        )
        const computerPolicy = yield* gatewayPolicy
        const computerDenied =
          computerPolicy === null
            ? undefined
            : managedHostedComputerDenial(computerPolicy, computer.providerId)
        if (computerDenied !== undefined)
          return forbidden(input.request, input.options, computerDenied)
        return ok(
          input.request,
          input.options,
          yield* service.addComputer({ personId, computer }),
          202,
        )
      }),
  ),
  "gateway.internal.fleet.provisioning.computers": fleetRoute(
    (input, personId, service) =>
      Effect.gen(function* () {
        return ok(input.request, input.options, {
          computers: yield* service.listComputers({ personId }),
        })
      }),
  ),
  "gateway.internal.fleet.provisioning.network": fleetRoute(
    (input, personId, service) =>
      Effect.gen(function* () {
        const computerId = yield* decodeRequest(
          FleetDestroyComputerInputSchema.fields.computerId,
        )(routeParameter(input, "computerId"))
        return ok(
          input.request,
          input.options,
          yield* service.computerNetwork({ personId, computerId }),
        )
      }),
  ),
  "gateway.internal.fleet.provisioning.destroyComputer": fleetRoute(
    (input, personId, service) =>
      Effect.gen(function* () {
        const destroy = yield* decodeDestroyInput({
          ...(yield* body(input.request)),
          computerId: routeParameter(input, "computerId"),
        })
        yield* service.destroyComputer({ personId, destroy })
        return ok(input.request, input.options, { destroyed: true })
      }),
  ),
  "gateway.internal.fleet.provisioning.operations": fleetRoute(
    (input, personId, service) =>
      Effect.gen(function* () {
        return ok(input.request, input.options, {
          operations: yield* service.listOperations({ personId }),
        })
      }),
  ),
  "gateway.internal.fleet.provisioning.operation": fleetRoute(
    (input, personId, service) =>
      Effect.gen(function* () {
        const operation = yield* service.getOperation({
          personId,
          operationId: routeParameter(input, "operationId"),
        })
        if (!operation) {
          return notFound(
            input.request,
            input.options,
            "Fleet operation not found.",
          )
        }
        return ok(input.request, input.options, operation)
      }),
  ),
} satisfies GatewayOperationHandlers
