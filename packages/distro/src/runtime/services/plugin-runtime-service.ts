import { Cause, Context, Effect, Layer } from "effect"
import {
  placePluginManagedApps,
  reloadPluginUserRuntime,
  restartChangedPluginManagedApps,
  startingPluginManagedApps,
  startPluginUserRuntime,
  registerPluginUserPlaces,
  retirePluginBuilds,
  stopPluginUserRuntime,
} from "#outer/runtime/services/plugin-runtime/user-service-runtime"

import { LoadedPlugins } from "#outer/plugins/loaded-plugins-service"
import { OuterUsersRepository } from "#outer/users/repository"

const preparePluginPlaceRecovery = Effect.gen(function* () {
  yield* (yield* LoadedPlugins).retryUnavailable
  return yield* Effect.forEach(
    yield* (yield* OuterUsersRepository).listActivePersons(),
    (personId) =>
      registerPluginUserPlaces({ personId }).pipe(Effect.as(personId)),
    { concurrency: 1 },
  )
})

const retireReplacedPluginBuilds = (input: {
  readonly pluginKeys: ReadonlyArray<string>
  readonly places: boolean
}) =>
  Effect.gen(function* () {
    if (input.places)
      for (const personId of yield* (yield* OuterUsersRepository).listActivePersons())
        yield* registerPluginUserPlaces({ personId }).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning(
                  "A person's places could not be recorded after a plugin build was replaced; the next pass records them.",
                  { personId },
                  cause,
                ),
          ),
        )
    yield* retirePluginBuilds({ pluginKeys: input.pluginKeys })
  })

export class PluginRuntimeRecoveryService extends Context.Service<
  PluginRuntimeRecoveryService,
  {
    readonly prepareStartup: typeof preparePluginPlaceRecovery
  }
>()("@outer/distro/PluginRuntimeRecoveryService") {}

export class PluginRuntimeLifecycleService extends Context.Service<
  PluginRuntimeLifecycleService,
  {
    readonly startUserRuntime: typeof startPluginUserRuntime
    readonly stopUserRuntime: typeof stopPluginUserRuntime
    readonly reloadPlugins: typeof reloadPluginUserRuntime
    readonly restartChangedManagedApps: typeof restartChangedPluginManagedApps
    readonly startingManagedApps: typeof startingPluginManagedApps
    readonly placeManagedApps: typeof placePluginManagedApps
    readonly retireReplacedBuilds: typeof retireReplacedPluginBuilds
  }
>()("@outer/distro/PluginRuntimeLifecycleService") {}

export const outerPluginRuntimeManagerLayer = Layer.succeedContext(
  Context.make(PluginRuntimeLifecycleService, {
    startUserRuntime: startPluginUserRuntime,
    stopUserRuntime: stopPluginUserRuntime,
    reloadPlugins: reloadPluginUserRuntime,
    restartChangedManagedApps: restartChangedPluginManagedApps,
    startingManagedApps: startingPluginManagedApps,
    placeManagedApps: placePluginManagedApps,
    retireReplacedBuilds: retireReplacedPluginBuilds,
  }).pipe(
    Context.add(PluginRuntimeRecoveryService, {
      prepareStartup: preparePluginPlaceRecovery,
    }),
  ),
)
