import { makeComposerServicesLayer } from "#outer/composer/service"
import {
  SpaceProjectionQueryService,
  type SpaceProjectionQueryServiceApi,
} from "#outer/spaces/runtime-graph/services"
import {
  SpaceCommandService,
  SpaceProjectionService,
  type SpaceCommandServiceApi,
  type SpaceProjectionServiceApi,
} from "@outer/gate/contracts/spaces"
import { capturedServices } from "#outer/effect/captured-services"
import type { SpaceServiceCatalog } from "#outer/plugins/space-service-catalog"
import { afterGatewayStarted } from "#outer/runtime/gateway-started"
import type {
  DictationService,
  TranscriptionService,
} from "@outer/gate/contracts/dictation-transcription"
import type { McpService } from "@outer/gate/contracts/mcp"
import { Context, Data, Deferred, Effect, Layer, Semaphore } from "effect"

type SpaceProjectionImplementationLayer =
  typeof import("#outer/spaces/services/space-projection-service").outerSpaceProjectionServiceLayer
type SpaceProjectionImplementationServices =
  Layer.Services<SpaceProjectionImplementationLayer>
type ServicesOfTheWholeGateway =
  | SpaceProjectionImplementationServices
  | DictationService
  | McpService
  | SpaceServiceCatalog
  | TranscriptionService

class SpaceProjectionServices extends Context.Service<
  SpaceProjectionServices,
  Deferred.Deferred<Context.Context<ServicesOfTheWholeGateway>>
>()("@outer/distro/SpaceProjectionServices") {}

const spaceProjectionServicesLayer = Layer.effect(
  SpaceProjectionServices,
  Deferred.make<Context.Context<ServicesOfTheWholeGateway>>(),
)

export class SpaceProjectionHandedOver extends Context.Service<
  SpaceProjectionHandedOver,
  true
>()("@outer/distro/SpaceProjectionHandedOver") {}

class SpaceProjectionNotHandedOver extends Data.TaggedError(
  "SpaceProjectionNotHandedOver",
)<{ readonly message: string }> {}

export const spaceProjectionFromGatewayLayer = Layer.effect(
  SpaceProjectionHandedOver,
  Effect.gen(function* () {
    yield* Deferred.succeed(
      yield* SpaceProjectionServices,
      yield* capturedServices<ServicesOfTheWholeGateway>(),
    )
    return true as const
  }),
).pipe(Layer.provide(spaceProjectionServicesLayer))

const handedOver = <Services>(services: Deferred.Deferred<Services>) =>
  Effect.raceFirst(
    Deferred.await(services),
    afterGatewayStarted(
      Effect.gen(function* () {
        if (yield* Deferred.isDone(services)) {
          return yield* Deferred.await(services)
        }
        return yield* new SpaceProjectionNotHandedOver({
          message:
            "The Space projection was never handed the Gateway's services: the Gateway started without its service:space-projection-services.",
        })
      }),
    ),
  )

function makeLazySpaceProjectionServiceLayer(
  load: Effect.Effect<SpaceProjectionImplementationLayer>,
) {
  return Layer.effectContext(
    Effect.gen(function* () {
      const gatewayServices = yield* SpaceProjectionServices
      const serviceScope = yield* Effect.scope
      const acquisitionPermit = yield* Semaphore.make(1)
      let service:
        | {
            readonly commands: SpaceCommandServiceApi
            readonly facade: SpaceProjectionServiceApi
            readonly queries: SpaceProjectionQueryServiceApi
          }
        | undefined

      const acquire = Semaphore.withPermit(
        acquisitionPermit,
        Effect.gen(function* () {
          if (service) return service
          const services = yield* handedOver(gatewayServices)
          const implementationLayer = yield* load
          const context = yield* Layer.buildWithScope(
            implementationLayer.pipe(
              Layer.provide(Layer.succeedContext(services)),
            ),
            serviceScope,
          ).pipe(Effect.updateContext((_: Context.Context<never>) => services))
          service = {
            facade: Context.get(context, SpaceProjectionService),
            commands: Context.get(context, SpaceCommandService),
            queries: Context.get(context, SpaceProjectionQueryService),
          }
          return service
        }),
      )

      const queries = SpaceProjectionQueryService.of({
        get: (context, spaceSlug) =>
          acquire.pipe(
            Effect.flatMap((value) => value.queries.get(context, spaceSlug)),
          ),
        list: (context) =>
          acquire.pipe(Effect.flatMap((value) => value.queries.list(context))),
        promptContextProjection: (context, spaceSlug) =>
          acquire.pipe(
            Effect.flatMap((value) =>
              value.queries.promptContextProjection(context, spaceSlug),
            ),
          ),
        capabilities: (context, spaceSlug) =>
          acquire.pipe(
            Effect.flatMap((value) =>
              value.queries.capabilities(context, spaceSlug),
            ),
          ),
        composition: (context, spaceSlug) =>
          acquire.pipe(
            Effect.flatMap((value) =>
              value.queries.composition(context, spaceSlug),
            ),
          ),
        providerRuntimeBindings: (context, input) =>
          acquire.pipe(
            Effect.flatMap((value) =>
              value.queries.providerRuntimeBindings(context, input),
            ),
          ),
        serviceFacetDemand: (context, input) =>
          acquire.pipe(
            Effect.flatMap((value) =>
              value.queries.serviceFacetDemand(context, input),
            ),
          ),
      })
      const facade = SpaceProjectionService.of({
        ...queries,
        list: queries.list,
        get: queries.get,
        serviceFacetDemand: (context, input) =>
          acquire.pipe(
            Effect.flatMap((value) =>
              value.facade.serviceFacetDemand(context, input),
            ),
          ),
        modelCatalog: (context, input) =>
          acquire.pipe(
            Effect.flatMap((value) =>
              value.facade.modelCatalog(context, input),
            ),
          ),
        promptContextProjection: (context, spaceSlug) =>
          acquire.pipe(
            Effect.flatMap((value) =>
              value.facade.promptContextProjection(context, spaceSlug),
            ),
          ),
        listMcpTaskServers: (context, spaceSlug) =>
          acquire.pipe(
            Effect.flatMap((value) =>
              value.facade.listMcpTaskServers(context, spaceSlug),
            ),
          ),
        listMcpTaskCapabilities: (context, spaceSlug) =>
          acquire.pipe(
            Effect.flatMap((value) =>
              value.facade.listMcpTaskCapabilities(context, spaceSlug),
            ),
          ),
      })
      const commands = SpaceCommandService.of({
        create: (context, input) =>
          acquire.pipe(
            Effect.flatMap((value) => value.commands.create(context, input)),
          ),
        update: (context, spaceSlug, input) =>
          acquire.pipe(
            Effect.flatMap((value) =>
              value.commands.update(context, spaceSlug, input),
            ),
          ),
        applyModuleMutations: (context, spaceSlug, input) =>
          acquire.pipe(
            Effect.flatMap((value) =>
              value.commands.applyModuleMutations(context, spaceSlug, input),
            ),
          ),
        setContributionBinding: (context, input) =>
          acquire.pipe(
            Effect.flatMap((value) =>
              value.commands.setContributionBinding(context, input),
            ),
          ),
        setSkillBinding: (context, input) =>
          acquire.pipe(
            Effect.flatMap((value) =>
              value.commands.setSkillBinding(context, input),
            ),
          ),
        updateMcpTaskServer: (context, spaceSlug, serverId, input) =>
          acquire.pipe(
            Effect.flatMap((value) =>
              value.commands.updateMcpTaskServer(
                context,
                spaceSlug,
                serverId,
                input,
              ),
            ),
          ),
      })
      return Context.make(SpaceProjectionService, facade).pipe(
        Context.add(SpaceCommandService, commands),
        Context.add(SpaceProjectionQueryService, queries),
      )
    }),
  )
}

export const lazyOuterSpaceProjectionServiceLayer =
  makeLazySpaceProjectionServiceLayer(
    Effect.promise(
      () => import("#outer/spaces/services/space-projection-service"),
    ).pipe(Effect.map((module) => module.outerSpaceProjectionServiceLayer)),
  ).pipe(Layer.provide(spaceProjectionServicesLayer))

export const lazyOuterComposerServicesLayer = makeComposerServicesLayer({
  load: (context, input) =>
    Effect.promise(
      () => import("#outer/spaces/services/space-projection-runtime"),
    ).pipe(
      Effect.flatMap((module) => module.loadComposerSources(context, input)),
    ),
})
