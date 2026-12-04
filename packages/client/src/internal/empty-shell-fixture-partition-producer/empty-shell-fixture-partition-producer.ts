import type {
  ConstellationPartitionBinding,
  ConstellationPartitionProducer,
  PartitionIdentity,
} from "@outer/constellation"
import { Deferred, Effect, Layer, Scope, Semaphore } from "effect"

interface EmptyShellFixturePartitionProducerSnapshot {
  readonly activeBindings: number
  readonly issuedBindings: number
  readonly open: boolean
  readonly retiredBindings: number
}

interface EmptyShellFixturePartitionProducer extends ConstellationPartitionProducer<
  never,
  never,
  never
> {
  readonly snapshot: Effect.Effect<EmptyShellFixturePartitionProducerSnapshot>
}

class EmptyShellFixturePartitionProducerDefect extends Error {
  readonly _tag = "EmptyShellFixturePartitionProducerDefect"
}

/**
 * Package-private fixture ownership. The public testing facade deliberately
 * erases the inspection Effect and exposes only the permanent producer type.
 */
export const makeEmptyShellFixturePartitionProducer = (): Effect.Effect<
  EmptyShellFixturePartitionProducer,
  never,
  Scope.Scope
> =>
  Effect.gen(function* () {
    const ownerPermit = yield* Semaphore.make(1)
    const drained = yield* Deferred.make<void>()
    const activeBindings = new Set<number>()
    let issuedBindings = 0
    let retiredBindings = 0
    let open = true

    const snapshot = ownerPermit.withPermit(
      Effect.sync(() =>
        Object.freeze({
          activeBindings: activeBindings.size,
          issuedBindings,
          open,
          retiredBindings,
        }),
      ),
    )

    const producer = Object.assign(
      (_identity: PartitionIdentity) =>
        ownerPermit.withPermit(
          Effect.gen(function* () {
            if (!open) {
              return yield* Effect.die(
                new EmptyShellFixturePartitionProducerDefect(
                  "The empty-shell fixture partition producer is closed.",
                ),
              )
            }

            const bindingId = issuedBindings + 1
            issuedBindings = bindingId
            const bindingPermit = yield* Semaphore.make(1)
            let retired = false

            const retire = bindingPermit.withPermit(
              Effect.gen(function* () {
                if (retired) return
                retired = true
                yield* ownerPermit.withPermit(
                  Effect.gen(function* () {
                    if (activeBindings.delete(bindingId)) {
                      retiredBindings += 1
                    }
                    if (!open && activeBindings.size === 0) {
                      yield* Deferred.succeed(drained, undefined)
                    }
                  }),
                )
              }),
            )
            activeBindings.add(bindingId)

            return Object.freeze({
              layer: Layer.empty,
              retire,
            }) satisfies ConstellationPartitionBinding<never, never>
          }),
        ),
      { snapshot },
    ) satisfies EmptyShellFixturePartitionProducer

    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        yield* ownerPermit.withPermit(
          Effect.gen(function* () {
            open = false
            if (activeBindings.size === 0) {
              yield* Deferred.succeed(drained, undefined)
            }
          }),
        )
        yield* Deferred.await(drained)
      }),
    )

    return producer
  })
