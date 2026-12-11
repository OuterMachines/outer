import { personRef } from "@outer/gate/contracts/context-identity"
import {
  RUNTIME_PACK_PRODUCT_STATUS_SCHEMA_VERSION,
  RuntimePackActionInputSchema,
} from "@outer/gate"
import type {
  RuntimePackEnvironment,
  RuntimePackRequirement,
} from "@outer/services/runtime-executable"
import { Effect, Option, Schema } from "effect"
import { listActiveGatewayPluginRuntimeSourcesForUser } from "#outer/plugins/plugin-sources"
import { RuntimePackRequirementRegistry } from "#outer/runtime-packs/requirements"
import {
  RuntimePackOperationAuthority,
  type RuntimePackOperationAuthorityApi,
  runtimePackHostEnvironment,
} from "#outer/runtime-packs/operation-authority"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  badRequest,
  forbidden,
  notFound,
  ok,
  readJsonBody,
  unauthorized,
} from "#outer/gateway/http/responses"
import { requireActiveAdmin } from "#outer/gateway/http/routes/authorization"
import type {
  GatewayOperationHandlers,
  GatewayRouteContext,
  GatewayRouteResult,
} from "#outer/gateway/http/routes/context"

type RuntimePackProductDescriptor = {
  readonly capability:
    | { readonly kind: "product"; readonly bindingId: string }
    | { readonly kind: "plugin"; readonly pluginId: string }
  readonly capabilityLabel: string
  readonly requirement: RuntimePackRequirement
}

function labelFromId(value: string) {
  return value
    .split(/[._-]+/u)
    .filter(Boolean)
    .map((part) => `${part[0]?.toUpperCase() ?? ""}${part.slice(1)}`)
    .join(" ")
}

function descriptorKey(descriptor: RuntimePackProductDescriptor) {
  const capability =
    descriptor.capability.kind === "product"
      ? `product:${descriptor.capability.bindingId}`
      : `plugin:${descriptor.capability.pluginId}`
  return [
    capability,
    descriptor.requirement.packId,
    descriptor.requirement.entrypoint,
    descriptor.requirement.versionRange,
  ].join("\0")
}

function runtimePackProductDescriptors(input: {
  readonly productRequirements: Readonly<Record<string, RuntimePackRequirement>>
  readonly pluginSources: ReadonlyArray<{
    readonly pluginId: string
    readonly runtimePacks?: ReadonlyArray<RuntimePackRequirement>
  }>
}) {
  const descriptors: RuntimePackProductDescriptor[] = []
  for (const [bindingId, requirement] of Object.entries(
    input.productRequirements,
  ).sort(([left], [right]) => left.localeCompare(right))) {
    descriptors.push({
      capability: { kind: "product", bindingId },
      capabilityLabel: labelFromId(bindingId),
      requirement,
    })
  }
  for (const source of [...input.pluginSources].sort((left, right) =>
    left.pluginId.localeCompare(right.pluginId),
  )) {
    for (const requirement of [...(source.runtimePacks ?? [])].sort(
      (left, right) =>
        left.packId.localeCompare(right.packId) ||
        left.entrypoint.localeCompare(right.entrypoint),
    )) {
      descriptors.push({
        capability: { kind: "plugin", pluginId: source.pluginId },
        capabilityLabel: labelFromId(source.pluginId),
        requirement,
      })
    }
  }
  const unique = new Map<string, RuntimePackProductDescriptor>()
  for (const descriptor of descriptors) {
    unique.set(descriptorKey(descriptor), descriptor)
  }
  return [...unique.values()]
}

function authorizedOwnerId(context: GatewayRouteContext) {
  const auth = context.auth
  const readByTask =
    auth?.apiGrant !== undefined && context.request.method === "GET"
  return auth &&
    (readByTask ||
      (auth.authPrincipal !== "app_token" &&
        auth.authPrincipal !== "computer_token"))
    ? auth.personId
    : null
}

function descriptorsForOwner(personId: string) {
  return Effect.gen(function* () {
    const productRequirements = yield* RuntimePackRequirementRegistry
    const pluginSources =
      yield* listActiveGatewayPluginRuntimeSourcesForUser(personId)
    return runtimePackProductDescriptors({
      productRequirements,
      pluginSources,
    })
  })
}

function sameCapability(
  left: RuntimePackProductDescriptor["capability"],
  right: RuntimePackProductDescriptor["capability"],
) {
  return left.kind === right.kind
    ? left.kind === "product" && right.kind === "product"
      ? left.bindingId === right.bindingId
      : left.kind === "plugin" && right.kind === "plugin"
        ? left.pluginId === right.pluginId
        : false
    : false
}

type RuntimePackOwnerState = {
  readonly personId: string
  readonly authority: RuntimePackOperationAuthorityApi
  readonly selectedComputerId: string
  readonly environment: RuntimePackEnvironment
  readonly descriptors: ReadonlyArray<RuntimePackProductDescriptor>
}

function runtimePackRoute<R>(
  context: GatewayRouteContext,
  run: (state: RuntimePackOwnerState) => GatewayRouteResult<R>,
) {
  return Effect.gen(function* () {
    const personId = authorizedOwnerId(context)
    if (!personId) {
      return unauthorized(
        context.request,
        context.options,
        "Runtime-pack product status requires an authenticated owner.",
      )
    }
    const authority = yield* RuntimePackOperationAuthority
    const localComputer = yield* LocalComputerIdentity
    const selectedComputerId = (yield* localComputer.current()).computerId
    const environment = yield* runtimePackHostEnvironment
    const descriptors = yield* descriptorsForOwner(personId)
    return yield* run({
      personId,
      authority,
      selectedComputerId,
      environment,
      descriptors,
    })
  })
}

export const runtimePacksOperations = {
  "gateway.internal.runtimePacks.list": (input) =>
    runtimePackRoute(
      input,
      ({ authority, selectedComputerId, environment, descriptors }) =>
        Effect.gen(function* () {
          const statuses = yield* Effect.forEach(
            descriptors,
            (descriptor) =>
              authority.project({
                ...descriptor,
                selectedComputerId,
                environment,
                action: "inspect",
              }),
            { concurrency: 8 },
          )
          return ok(input.request, input.options, {
            schemaVersion: RUNTIME_PACK_PRODUCT_STATUS_SCHEMA_VERSION,
            statuses,
          })
        }),
    ),
  "gateway.internal.runtimePacks.action": (input) =>
    runtimePackRoute(
      input,
      ({ personId, authority, selectedComputerId, environment, descriptors }) =>
        Effect.gen(function* () {
          const decoded = yield* readJsonBody(input.request).pipe(
            Effect.flatMap((body) =>
              Schema.decodeUnknownEffect(RuntimePackActionInputSchema, {
                onExcessProperty: "error",
              })(body ?? {}),
            ),
            Effect.option,
          )
          if (Option.isNone(decoded)) {
            return badRequest(
              input.request,
              input.options,
              "The runtime-pack convergence action is invalid.",
            )
          }
          const action = decoded.value.action
          const matches = descriptors.filter(
            (descriptor) =>
              sameCapability(descriptor.capability, decoded.value.capability) &&
              descriptor.requirement.packId === decoded.value.packId &&
              descriptor.requirement.entrypoint === decoded.value.entrypoint,
          )
          if (matches.length !== 1) {
            return notFound(
              input.request,
              input.options,
              "The requested owner capability does not declare that runtime pack.",
            )
          }
          if (action === "acquire" || action === "release") {
            const adminDenied = yield* requireActiveAdmin(
              input,
              `runtimePacks.${action}`,
            )
            if (adminDenied) return adminDenied
            const descriptor = matches[0]!
            if (action === "release") {
              if (!authority.release) {
                return forbidden(
                  input.request,
                  input.options,
                  "Runtime-pack supply release is unavailable on this computer.",
                )
              }
              yield* authority.release({
                selectedComputerId,
                packId: descriptor.requirement.packId,
              })
            } else {
              if (!authority.acquire) {
                return forbidden(
                  input.request,
                  input.options,
                  "Runtime-pack acquisition is unavailable on this computer.",
                )
              }
              const acquired = yield* authority
                .acquire({
                  selectedComputerId,
                  requirement: descriptor.requirement,
                  environment,
                  trigger: "user-selection",
                  selection: {
                    capability: descriptor.capability,
                    capabilityLabel: descriptor.capabilityLabel,
                    reason: "user-action",
                  },
                })
                .pipe(
                  Effect.map(() => true),
                  Effect.catchIf(
                    (error) => error.code === "policy_refused",
                    () => Effect.succeed(false),
                  ),
                )
              if (!acquired) {
                return forbidden(
                  input.request,
                  input.options,
                  "Runtime-pack policy has no managed supply to acquire for that target.",
                )
              }
            }
            return ok(
              input.request,
              input.options,
              yield* authority.project({
                ...descriptor,
                selectedComputerId,
                environment,
                action: "inspect",
              }),
            )
          }
          const principal = personRef(personId)
          const projection = {
            ...matches[0]!,
            principal,
            selectedComputerId,
            environment,
            action,
          }
          return ok(
            input.request,
            input.options,
            yield* authority.project(projection),
          )
        }),
    ),
} satisfies GatewayOperationHandlers
