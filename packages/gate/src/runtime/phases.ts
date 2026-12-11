import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import { Cause, Effect } from "effect"
import { Analytics, Observability } from "../services.js"
import type { GatewayInstance, GatewayRuntimePlan } from "../types.js"
import { gatewayAnalyticsProperties, moduleLifecycleContext } from "./layers.js"

export function initializeDatabaseModules(
  gateway: GatewayInstance,
  plan: GatewayRuntimePlan,
): Effect.Effect<void, GatewayUnknownValue, any> {
  return Effect.gen(function* () {
    const analytics = yield* Analytics
    const observability = yield* Observability
    for (const database of plan.databaseModules) {
      yield* observability.span(
        "gateway.database.initialize",
        Effect.gen(function* () {
          for (const seed of database.seeds ?? []) {
            yield* observability.span("gateway.database.seed", seed.run, {
              attributes: {
                "gateway.module.id": database.id,
                "gateway.database.driver": database.driver,
                "gateway.database.seed.id": seed.id,
              },
            })
          }

          yield* analytics.capture("database.initialized", {
            ...gatewayAnalyticsProperties(gateway),
            databaseId: database.id,
            driver: database.driver,
          })
        }),
        {
          attributes: {
            "gateway.module.id": database.id,
            "gateway.database.driver": database.driver,
          },
        },
      )
    }
  })
}

export function projectGatewayModules(
  gateway: GatewayInstance,
  plan: GatewayRuntimePlan,
): Effect.Effect<void, GatewayUnknownValue, any> {
  return Effect.gen(function* () {
    const analytics = yield* Analytics
    const observability = yield* Observability

    for (const module of plan.modules) {
      const project = module.lifecycle?.project
      if (!project) {
        continue
      }

      yield* observability.span(
        "gateway.module.project",
        Effect.gen(function* () {
          yield* project(moduleLifecycleContext(gateway, module))
          yield* analytics.capture("module.projected", {
            ...gatewayAnalyticsProperties(gateway),
            moduleId: module.id,
          })
        }),
        {
          attributes: {
            "gateway.module.id": module.id,
          },
        },
      )
    }
  })
}

export function registerRouteModules(
  gateway: GatewayInstance,
  plan: GatewayRuntimePlan,
): Effect.Effect<void, GatewayUnknownValue, any> {
  return Effect.gen(function* () {
    const analytics = yield* Analytics
    const observability = yield* Observability

    for (const route of plan.routeModules) {
      const register = route.register
      if (!register) {
        continue
      }

      yield* observability.span(
        "gateway.route.register",
        Effect.gen(function* () {
          yield* register(moduleLifecycleContext(gateway, route))
          yield* analytics.capture("route.registered", {
            ...gatewayAnalyticsProperties(gateway),
            routeId: route.id,
            scope: route.scope,
            mountPath: route.mountPath,
          })
        }),
        {
          attributes: {
            "gateway.module.id": route.id,
            "gateway.route.scope": route.scope,
            "gateway.route.mount_path": route.mountPath,
          },
        },
      )
    }
  })
}

export function startGatewayModules(
  gateway: GatewayInstance,
  plan: GatewayRuntimePlan,
): Effect.Effect<void, GatewayUnknownValue, any> {
  return Effect.gen(function* () {
    for (const module of plan.modules) {
      if (module.lifecycle?.start) {
        yield* module.lifecycle.start(moduleLifecycleContext(gateway, module))
      }
    }
  })
}

export function prepareGatewayModulesToStop(
  gateway: GatewayInstance,
  plan: GatewayRuntimePlan,
) {
  return Effect.forEach(
    [...plan.modules].reverse(),
    (module) => {
      const prepare = module.lifecycle?.prepareStop
      return prepare === undefined
        ? Effect.void
        : prepare(moduleLifecycleContext(gateway, module)).pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.interrupt
                : Effect.logWarning(
                    "A Gateway module could not finish preparing to stop.",
                    { moduleId: module.id, cause },
                  ),
            ),
          )
    },
    { discard: true },
  )
}

export function stopGatewayModules(
  gateway: GatewayInstance,
  plan: GatewayRuntimePlan,
): Effect.Effect<void, GatewayUnknownValue, any> {
  return Effect.gen(function* () {
    for (const module of [...plan.modules].reverse()) {
      if (module.lifecycle?.stop) {
        yield* module.lifecycle.stop(moduleLifecycleContext(gateway, module))
      }
    }
  })
}
