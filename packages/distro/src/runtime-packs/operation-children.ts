import { Context, Data, Effect, Layer } from "effect"
import {
  RuntimePackPluginCellBrokerError,
  type RuntimePackPluginCellBrokerApi,
} from "#outer/runtime-packs/plugin-cell-broker"

export class RuntimePackOperationChildrenError extends Data.TaggedError(
  "RuntimePackOperationChildrenError",
)<{ readonly message: string; readonly cause?: unknown }> {}

type RuntimePackChildBinding = {
  readonly selectedComputerId: string
  readonly resolutionSetFingerprint: string
}

type RuntimePackChildRegistration = {
  readonly validateLaunch: Effect.Effect<
    void,
    RuntimePackOperationChildrenError
  >
  readonly unregister: Effect.Effect<void>
}

type RuntimePackChildOperation = RuntimePackChildBinding & {
  readonly stop: Effect.Effect<void, Error>
}

export class RuntimePackOperationChildren extends Context.Service<
  RuntimePackOperationChildren,
  {
    readonly register: (
      input: RuntimePackChildOperation,
    ) => Effect.Effect<
      RuntimePackChildRegistration,
      RuntimePackOperationChildrenError
    >
    readonly retire: (
      input: RuntimePackChildBinding & {
        readonly mode: "drain" | "reap"
        readonly reason: string
      },
    ) => Effect.Effect<void, RuntimePackOperationChildrenError>
  }
>()("@outer/distro/RuntimePackOperationChildren") {}

function bindingKey(input: RuntimePackChildBinding) {
  return JSON.stringify([
    input.selectedComputerId,
    input.resolutionSetFingerprint,
  ])
}

export function registerRuntimePackOperationBroker(
  children: typeof RuntimePackOperationChildren.Service,
  binding: RuntimePackChildBinding,
  broker: RuntimePackPluginCellBrokerApi,
) {
  return Effect.gen(function* () {
    const registration = yield* children.register({
      ...binding,
      stop: broker.closeAll,
    })
    const validateLaunch = registration.validateLaunch.pipe(
      Effect.mapError(
        (cause) =>
          new RuntimePackPluginCellBrokerError({
            code: "grant_refused",
            message: cause.message,
            cause,
          }),
      ),
    )
    const projectEntrypoint = broker.projectEntrypoint
    const registered: RuntimePackPluginCellBrokerApi = {
      ...broker,
      handle: (input) =>
        input.operation === "execute" ||
        input.operation === "openSession" ||
        input.operation === "writeSession" ||
        input.operation === "locate"
          ? validateLaunch.pipe(Effect.andThen(broker.handle(input)))
          : broker.handle(input),
      closeAll: broker.closeAll.pipe(Effect.tap(() => registration.unregister)),
    }
    if (projectEntrypoint)
      Object.assign(registered, {
        projectEntrypoint: (input: Parameters<typeof projectEntrypoint>[0]) =>
          validateLaunch.pipe(Effect.andThen(projectEntrypoint(input))),
      })
    return registered
  })
}

export const runtimePackOperationChildrenLayer = Layer.effect(
  RuntimePackOperationChildren,
  Effect.gen(function* () {
    const children = new Map<symbol, RuntimePackChildOperation>()
    const retired = new Map<string, string>()
    yield* Effect.addFinalizer(() =>
      Effect.forEach(children.values(), (child) => child.stop, {
        concurrency: "unbounded",
        discard: true,
      }).pipe(Effect.orDie),
    )
    return RuntimePackOperationChildren.of({
      register: (input) =>
        Effect.gen(function* () {
          const key = bindingKey(input)
          const token = Symbol(key)
          const validateLaunch = Effect.suspend(() => {
            const reason = retired.get(key)
            return reason === undefined && children.has(token)
              ? Effect.void
              : Effect.fail(
                  new RuntimePackOperationChildrenError({
                    message:
                      reason ?? "Runtime-pack child operation has ended.",
                  }),
                )
          })
          if (retired.has(key)) {
            yield* input.stop.pipe(Effect.orDie)
            return yield* Effect.fail(
              new RuntimePackOperationChildrenError({
                message:
                  retired.get(key) ?? "Runtime-pack resolution was retired.",
              }),
            )
          }
          children.set(token, input)
          return {
            validateLaunch,
            unregister: Effect.sync(() => {
              children.delete(token)
            }),
          }
        }),
      retire: (input) =>
        Effect.gen(function* () {
          const key = bindingKey(input)
          retired.set(key, input.reason)
          if (input.mode === "drain") return
          const affected = [...children.values()].filter(
            (child) => bindingKey(child) === key,
          )
          yield* Effect.forEach(affected, (child) => child.stop, {
            concurrency: "unbounded",
            discard: true,
          }).pipe(
            Effect.mapError(
              (cause) =>
                new RuntimePackOperationChildrenError({
                  message: "Runtime-pack children could not be reaped.",
                  cause,
                }),
            ),
          )
        }),
    })
  }),
)
