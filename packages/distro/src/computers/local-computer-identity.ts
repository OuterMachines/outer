import {
  loadOrCreateLocalComputerIdentity,
  SubstrateLeaseService,
} from "@outer/gate/substrate"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { checkRuntimeRootNow } from "#outer/gateway/runtime-root-watch"
import {
  Effect,
  Context as EffectContext,
  Layer,
  Option,
  Ref,
  Schema,
} from "effect"

export class LocalComputerIdentityError extends Schema.TaggedError<LocalComputerIdentityError>()(
  "LocalComputerIdentityError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown),
  },
) {}

export const LocalComputerIdentityApiSchema = Schema.Struct({
  serviceId: Schema.Literal("@outer/distro/LocalComputerIdentity"),
})
export type LocalComputerIdentityApiMarker = Schema.Schema.Type<
  typeof LocalComputerIdentityApiSchema
>

export type LocalComputerIdentityApi = LocalComputerIdentityApiMarker & {
  readonly current: () => Effect.Effect<
    { readonly computerId: string },
    LocalComputerIdentityError
  >
  readonly named: () => Effect.Effect<
    { readonly computerId: string; readonly name: string },
    LocalComputerIdentityError
  >
}

export class LocalComputerIdentity extends EffectContext.Service<
  LocalComputerIdentity,
  LocalComputerIdentityApi
>()("@outer/distro/LocalComputerIdentity") {}

export const localComputerIdentityLayer = Layer.effect(
  LocalComputerIdentity,
  Effect.gen(function* () {
    const lease = yield* SubstrateLeaseService
    const record = () =>
      loadOrCreateLocalComputerIdentity({
        substrateRoot: lease.hold.substrateRoot,
        identityRoot: lease.hold.identityRoot,
      }).pipe(Effect.tapError(() => checkRuntimeRootNow))
    const known = yield* Ref.make(
      Option.none<{ readonly computerId: string }>(),
    )
    return LocalComputerIdentity.of({
      serviceId: "@outer/distro/LocalComputerIdentity",
      named: () =>
        record().pipe(
          Effect.map((computer) => ({
            computerId: computer.computerId,
            name: computer.displayName,
          })),
          Effect.mapError(
            (cause) =>
              new LocalComputerIdentityError({
                message: "Unable to read this computer's name.",
                cause,
              }),
          ),
          Effect.provide(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)),
        ),
      current: () =>
        Ref.get(known).pipe(
          Effect.flatMap(
            Option.match({
              onSome: Effect.succeed,
              onNone: () =>
                record().pipe(
                  Effect.map((computer) => ({
                    computerId: computer.computerId,
                  })),
                  Effect.tap((computer) =>
                    Ref.set(known, Option.some(computer)),
                  ),
                  Effect.mapError(
                    (cause) =>
                      new LocalComputerIdentityError({
                        message:
                          "Unable to resolve the local computer identity.",
                        cause,
                      }),
                  ),
                  Effect.provide(
                    Layer.mergeAll(BunFileSystem.layer, BunPath.layer),
                  ),
                ),
            }),
          ),
        ),
    })
  }),
)
