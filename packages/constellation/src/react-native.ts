import { Cause, Effect, FiberSet, Option, Schema, type Scope } from "effect"
import { createElement, useSyncExternalStore, type ReactNode } from "react"
import type {
  ConstellationHost,
  SurfaceRouteAdmission,
} from "#contracts/application"
import type {
  SurfaceDefinition,
  SurfaceDetachedResidence,
} from "#contracts/surface"
import { SurfaceRendererKeySchema } from "#contracts/surface"
import type {
  AdmittedSurfaceInstance,
  SurfaceBindingInput,
  SurfaceRendererRegistration,
} from "#contracts/surface-admission"
import { inspectApplicationHostBindingPort } from "#internal/application-host-access"
import {
  makeReactResourceBinding,
  ReactResourceBindingProvider,
} from "#internal/react-resource-binding"
import {
  makeReactDomActionBinding,
  ReactDomActionBindingProvider,
} from "#internal/react-action-binding"
export { useAction } from "#internal/react-action-binding"
export { useResource } from "#internal/react-resource-binding"

import { makeSurfaceRendererRegistration } from "#internal/surface-catalog"

const ReactNativeSurfaceBindingTypeId: unique symbol = Symbol(
  "outer/NativeSurfaceBinding",
)

export interface ReactNativeSurfaceBinding {
  readonly [ReactNativeSurfaceBindingTypeId]: typeof ReactNativeSurfaceBindingTypeId
  readonly getSnapshot: () => boolean
  readonly subscribe: (listener: () => void) => () => void
  readonly render: () => ReactNode
}

const executables = new WeakMap<
  SurfaceRendererRegistration,
  (binding: SurfaceBindingInput) => ReactNode
>()

const register = <Definition extends SurfaceDefinition>(options: {
  readonly definition: Definition
  readonly key: { readonly renderer: "react-native"; readonly id: string }
  readonly detachedResidence: SurfaceDetachedResidence
  readonly executable: (binding: SurfaceBindingInput<Definition>) => ReactNode
}): SurfaceRendererRegistration<Definition> => {
  const key = Schema.decodeUnknownSync(SurfaceRendererKeySchema)(options.key, {
    onExcessProperty: "error",
  })
  if (key.renderer !== "react-native")
    throw new TypeError(
      "Native registration requires a react-native renderer key.",
    )
  const registration = makeSurfaceRendererRegistration({ ...options, key })
  executables.set(registration, (binding) =>
    createElement(options.executable, {
      input: Schema.decodeUnknownSync(options.definition.input)(binding.input, {
        onExcessProperty: "error",
      }),
    }),
  )
  return registration
}

export const admitNativeSurface = <PartitionError, Requirements>(options: {
  readonly host: ConstellationHost<PartitionError, Requirements>
  readonly route: SurfaceRouteAdmission
  readonly previous?: AdmittedSurfaceInstance
}) =>
  Effect.gen(function* () {
    const port = Option.getOrUndefined(
      inspectApplicationHostBindingPort(options.host),
    )
    if (port === undefined)
      return yield* Effect.die(
        "Native admission requires a genuine Constellation host.",
      )
    return yield* port.admit<ReactNativeSurfaceBinding, never, never>(
      options.route,
      options.previous,
      (
        provisional,
      ): Effect.Effect<ReactNativeSurfaceBinding, never, Scope.Scope> =>
        Effect.gen(function* () {
          const registration = provisional.inspection.registration
          const executable = executables.get(registration)
          if (
            registration.key.renderer !== "react-native" ||
            executable === undefined
          ) {
            return yield* Effect.die(
              "Native admission requires a registered native executable.",
            )
          }
          const fork = yield* FiberSet.makeRuntime<never, void, never>()
          const resources = yield* makeReactResourceBinding(
            provisional.resourceAccess,
            fork,
          )
          yield* Effect.addFinalizer(() => resources.close)
          const actions = yield* makeReactDomActionBinding({
            access: provisional.actionAccess,
            instance: provisional.instance,
            fork,
            resourceBinding: resources,
            flush: (publish) => publish(),
            containDefect: (cause) => {
              console.error(
                "A control could not bind its Action, so it stays unavailable while the rest of its Surface keeps running.",
                Cause.pretty(cause),
              )
            },
          })
          yield* Effect.addFinalizer(() => actions.close)
          let resident = true
          const listeners = new Set<() => void>()
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              resident = false
              for (const listener of listeners) listener()
              listeners.clear()
            }),
          )
          const OwnedNativeSurface = () =>
            createElement(
              ReactResourceBindingProvider,
              { binding: resources },
              createElement(
                ReactDomActionBindingProvider,
                { binding: actions },
                executable(provisional.inspection.bindingInput),
              ),
            )
          return Object.freeze<ReactNativeSurfaceBinding>({
            [ReactNativeSurfaceBindingTypeId]: ReactNativeSurfaceBindingTypeId,
            getSnapshot: () => resident,
            subscribe: (listener: () => void) => {
              if (resident) listeners.add(listener)
              return () => {
                listeners.delete(listener)
              }
            },
            render: () => (resident ? createElement(OwnedNativeSurface) : null),
          })
        }),
    )
  })

export const ReactNativeSurfaceHost = ({
  binding,
}: {
  readonly binding: ReactNativeSurfaceBinding
}): ReactNode => {
  const resident = useSyncExternalStore(
    binding.subscribe,
    binding.getSnapshot,
    binding.getSnapshot,
  )
  return resident ? binding.render() : null
}

export const SurfaceRenderer = { register }
