import {
  type SpaceCompositionResult,
  SpaceContributionBindingInputSchema,
  type SpaceModuleMutation,
  SpaceModuleMutationsInputSchema,
  SpaceProjectionService,
} from "@outer/gate"
import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import { SpaceCommandService } from "@outer/gate/contracts/spaces"
import { GatewayUserSpaceContributionUpdateInputSchema } from "@outer/gate/contracts/gateway-api-operation-schemas"
import { Effect, Option, Schema } from "effect"
import { OuterServiceStatusRepository } from "#outer/runtime/service-status-repository"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import {
  notFound,
  ok,
  readJsonBody,
  refusal,
  unauthorized,
} from "#outer/gateway/http/responses"
import { decodeRequest } from "#outer/gateway/http/request-decode"
import { failOnModuleMutationErrors } from "#outer/spaces/services/space-command-service"
import { switchPinnedProvider } from "#outer/plugins/plugin-folders"
import { PERSON_ONLY_SETTING } from "#outer/spaces/person-only-settings"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import {
  type GatewayOperationHandlers,
  type GatewayRouteContext,
  type GatewayRouteInput,
  type GatewayRouteResult,
  routeParameter,
} from "#outer/gateway/http/routes/context"
import { authenticatedSpaceOperationContext } from "#outer/gateway/http/routes/space-operation-context"
import { standingSpaceNamed } from "#outer/gateway/http/routes/workspace/spaces"
import type { SpaceOperationContext } from "@outer/gate"

const TrimmedStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const decodeTrimmedStringOption =
  Schema.decodeUnknownOption(TrimmedStringSchema)

function metadataString(value: GatewayUnknownValue): string | null {
  return Option.getOrNull(decodeTrimmedStringOption(value))
}

type Contribution = SpaceCompositionResult["contributions"][number]
const ContributionRouteIdentitySchema = Schema.Struct({
  id: Schema.String,
  serviceId: Schema.optional(Schema.String),
})
const decodeContributionRouteIdentityOption = Schema.decodeUnknownOption(
  ContributionRouteIdentitySchema,
)

function notPinned(context: GatewayRouteContext, message: string) {
  return refusal(context.request, context.options, {
    status: 409,
    code: "plugin_not_pinned",
    message,
  })
}

function contributionPlaceProviderSelectionMutations(input: {
  readonly service: Contribution | undefined
  readonly enabled: boolean
}): ReadonlyArray<SpaceModuleMutation> {
  const workspaceProviderId = metadataString(input.service?.workspaceProviderId)
  if (!workspaceProviderId) return []
  return [
    {
      type: "runtime.workspaceProvider.set",
      workspaceProviderId: input.enabled ? workspaceProviderId : null,
    },
  ]
}

const ContributionBindingBodySchema =
  GatewayUserSpaceContributionUpdateInputSchema

function contributionMatches(
  contribution: Contribution,
  contributionId: string,
): boolean {
  return Option.exists(
    decodeContributionRouteIdentityOption(contribution),
    (identity) =>
      identity.id === contributionId || identity.serviceId === contributionId,
  )
}

function spaceComposition(
  input: GatewayRouteInput,
  respond: (
    operationContext: SpaceOperationContext,
    spaceSlug: string,
  ) => GatewayRouteResult,
) {
  return Effect.gen(function* () {
    const operationContext = yield* authenticatedSpaceOperationContext(input)
    if (!operationContext) {
      return unauthorized(
        input.request,
        input.options,
        "A stable authenticated Space principal is required.",
      )
    }
    return yield* respond(operationContext, routeParameter(input, "spaceSlug"))
  })
}

function applyModuleMutations(input: GatewayRouteInput) {
  return spaceComposition(input, (operationContext, spaceSlug) =>
    Effect.gen(function* () {
      const spacesCommands = yield* SpaceCommandService
      const body = yield* readJsonBody(input.request)
      const result = yield* spacesCommands.applyModuleMutations(
        operationContext,
        spaceSlug,
        yield* decodeRequest(SpaceModuleMutationsInputSchema)(body),
      )
      const personOnly = result.diagnostics.find(
        (diagnostic) => diagnostic.code === PERSON_ONLY_SETTING,
      )
      if (personOnly !== undefined)
        return refusal(input.request, input.options, {
          status: 403,
          code: PERSON_ONLY_SETTING,
          message: personOnly.message,
        })
      return ok(input.request, input.options, result)
    }),
  )
}

function listContributions(input: GatewayRouteInput) {
  return spaceComposition(input, (operationContext, spaceSlug) =>
    Effect.gen(function* () {
      const spaces = yield* SpaceProjectionService
      const composition = yield* spaces.composition(operationContext, spaceSlug)
      return ok(input.request, input.options, {
        personId: composition.personId,
        spaceSlug,
        contributions: composition.contributions,
      })
    }),
  )
}

function readProviderRuntimeStatuses(input: GatewayRouteInput) {
  return spaceComposition(input, (operationContext, spaceSlug) =>
    Effect.gen(function* () {
      const serviceStatus = yield* OuterServiceStatusRepository
      const personId = operationContext.actingPrincipal.contextIdentityId
      const space = yield* (yield* OuterSpacesRepository).getUserSpace(
        operationContext.actingPrincipal,
        spaceSlug,
      )
      return ok(input.request, input.options, {
        personId,
        spaceSlug,
        statuses:
          space === null
            ? []
            : yield* serviceStatus.listServiceRuntimeStatusesForSpace({
                personId,
                spaceId: space.id,
              }),
      })
    }),
  )
}

function updateContribution(input: GatewayRouteInput) {
  const { request, options } = input
  return spaceComposition(input, (operationContext, spaceSlug) =>
    Effect.gen(function* () {
      const spaces = yield* SpaceProjectionService
      const spacesCommands = yield* SpaceCommandService
      const contributionId = routeParameter(input, "contributionId")
      const body = yield* readJsonBody(request)
      const bindingBody = yield* decodeRequest(ContributionBindingBodySchema)(
        body,
      )
      const binding = yield* decodeRequest(SpaceContributionBindingInputSchema)(
        {
          spaceSlug,
          contributionId,
          ...bindingBody,
        },
      )
      const before = yield* spaces.composition(operationContext, spaceSlug)
      const previousContribution = before.contributions.find((contribution) =>
        contributionMatches(contribution, contributionId),
      )
      const pluginId = metadataString(previousContribution?.pluginId)
      if (previousContribution === undefined || pluginId === null)
        return notFound(
          request,
          options,
          "The Space has no contribution by that name.",
        )
      const space = yield* (yield* OuterSpacesRepository).getUserSpace(
        operationContext.actingPrincipal,
        spaceSlug,
      )
      const pinned =
        space !== null &&
        (yield* (yield* SpaceRulesStore).current(space.id)).file.plugins.some(
          (pin) => pin.id === pluginId,
        )
      if (space === null || !pinned)
        return notPinned(
          input,
          `Pin the plugin first: ${spaceSlug} does not pin ${pluginId}, so its ${previousContribution.id} contribution cannot be turned ${binding.enabled ? "on" : "off"} here.`,
        )
      yield* switchPinnedProvider({
        personId: operationContext.actingPrincipal.contextIdentityId,
        spaceId: space.id,
        pluginId,
        providerId: previousContribution.id,
        on: binding.enabled,
        ...(Object.hasOwn(binding, "settings")
          ? { options: binding.settings ?? null }
          : {}),
      })
      const allMutations = contributionPlaceProviderSelectionMutations({
        service: previousContribution,
        enabled: binding.enabled,
      })
      if (allMutations.length > 0)
        yield* failOnModuleMutationErrors(
          yield* spacesCommands.applyModuleMutations(
            operationContext,
            spaceSlug,
            { mutations: allMutations },
          ),
        )
      const composition = yield* spaces.composition(operationContext, spaceSlug)
      const service = composition.contributions.find((contribution) =>
        contributionMatches(contribution, contributionId),
      )
      return ok(request, options, {
        personId: composition.personId,
        spaceSlug,
        contribution: service,
      })
    }),
  )
}

export const spaceCompositionOperations = {
  "users.me.spaces.moduleMutations.apply":
    standingSpaceNamed(applyModuleMutations),
  "users.me.spaces.contributions.list": standingSpaceNamed(listContributions),
  "users.me.spaces.providers.runtimeStatus": standingSpaceNamed(
    readProviderRuntimeStatuses,
  ),
  "users.me.spaces.contributions.update":
    standingSpaceNamed(updateContribution),
} satisfies GatewayOperationHandlers
