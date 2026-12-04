import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Predicate,
  Scope,
  Semaphore,
} from "effect"

import type { ConstellationApplication } from "#contracts/application"

interface PhysicalAdapterRegistration {
  readonly close: Effect.Effect<void>
  readonly completion: Deferred.Deferred<Exit.Exit<void>>
  claimed: boolean
}

interface ApplicationPhysicalDefectRecipientCensus {
  readonly phase: "open" | "closed"
  readonly adapterCount: number
  readonly pendingCauses: number
}

interface ApplicationPhysicalDefectRecipientOwner {
  readonly offer: (cause: Cause.Cause<never>) => Effect.Effect<void>
  readonly register: (
    close: Effect.Effect<void>,
  ) => Effect.Effect<Effect.Effect<void>, never, Scope.Scope>
  readonly inspect: Effect.Effect<ApplicationPhysicalDefectRecipientCensus>
  readonly close: Effect.Effect<void>
}

const owners = new WeakMap<object, ApplicationPhysicalDefectRecipientOwner>()

const combine = (
  causes: ReadonlyArray<Cause.Cause<never>>,
): Cause.Cause<never> | undefined => {
  const [first, ...rest] = causes
  return first === undefined
    ? undefined
    : rest.reduce((current, cause) => Cause.combine(current, cause), first)
}

const replay = (exit: Exit.Exit<void>): Effect.Effect<void> =>
  Exit.isSuccess(exit) ? Effect.void : Effect.failCause(exit.cause)

export const makeApplicationPhysicalDefectRecipient =
  (): Effect.Effect<ApplicationPhysicalDefectRecipientOwner> =>
    Effect.gen(function* () {
      const permit = yield* Semaphore.make(1)
      const adapters = new Set<PhysicalAdapterRegistration>()
      const causes: Array<Cause.Cause<never>> = []
      const closeCompletion = yield* Deferred.make<Exit.Exit<void>>()
      let phase: "open" | "closing" | "closed" = "open"

      const closeRegistration = (
        registration: PhysicalAdapterRegistration,
      ): Effect.Effect<void> =>
        Effect.uninterruptible(
          Effect.gen(function* () {
            const claimed = yield* permit.withPermit(
              Effect.sync(() => {
                if (registration.claimed) return false
                registration.claimed = true
                return true
              }),
            )
            if (!claimed) {
              return yield* Deferred.await(registration.completion).pipe(
                Effect.flatMap(replay),
              )
            }
            const cleanupExit = yield* Effect.exit(registration.close)
            if (Exit.isFailure(cleanupExit)) {
              if (!Cause.hasInterruptsOnly(cleanupExit.cause)) {
                yield* permit.withPermit(
                  Effect.sync(() => {
                    causes.push(cleanupExit.cause)
                  }),
                )
              }
            }
            yield* permit.withPermit(
              Effect.sync(() => {
                adapters.delete(registration)
              }),
            )
            yield* Deferred.succeed(registration.completion, cleanupExit)
            return yield* replay(cleanupExit)
          }),
        )

      const owner: ApplicationPhysicalDefectRecipientOwner = {
        offer: (cause) =>
          permit.withPermit(
            Effect.suspend(() =>
              phase === "closed"
                ? Effect.failCause(cause)
                : Effect.sync(() => {
                    causes.push(cause)
                  }),
            ),
          ),
        register: (close) =>
          Effect.acquireRelease(
            Effect.gen(function* () {
              const completion = yield* Deferred.make<Exit.Exit<void>>()
              return yield* permit.withPermit(
                Effect.sync(() => {
                  if (phase !== "open") {
                    throw new TypeError(
                      "Physical adapter registration requires an open application owner.",
                    )
                  }
                  const registration: PhysicalAdapterRegistration = {
                    close,
                    completion,
                    claimed: false,
                  }
                  adapters.add(registration)
                  return registration
                }),
              )
            }),
            closeRegistration,
          ).pipe(Effect.map((registration) => closeRegistration(registration))),
        inspect: permit.withPermit(
          Effect.sync(() => ({
            phase: phase === "closed" ? "closed" : "open",
            adapterCount: adapters.size,
            pendingCauses: causes.length,
          })),
        ),
        close: Effect.uninterruptible(
          Effect.gen(function* () {
            const registrations = yield* permit.withPermit(
              Effect.sync(() => {
                if (phase !== "open") return undefined
                phase = "closing"
                return [...adapters]
              }),
            )
            if (registrations === undefined) {
              const completion = yield* Deferred.await(closeCompletion)
              if (Exit.isFailure(completion))
                yield* Effect.failCause(completion.cause)
              return
            }
            yield* Effect.forEach(registrations, (registration) =>
              Effect.exit(closeRegistration(registration)),
            )
            const completion = yield* permit.withPermit(
              Effect.sync(() => {
                const combined = combine(causes)
                causes.length = 0
                adapters.clear()
                phase = "closed"
                return combined === undefined
                  ? Exit.void
                  : Exit.failCause(combined)
              }),
            )
            yield* Deferred.succeed(closeCompletion, completion)
            if (Exit.isFailure(completion))
              yield* Effect.failCause(completion.cause)
          }),
        ),
      }
      return owner
    })

export const issueApplicationPhysicalDefectRecipient = (
  application: ConstellationApplication,
  owner: ApplicationPhysicalDefectRecipientOwner,
): void => {
  owners.set(application, owner)
}

export const applicationPhysicalDefectRecipientFor = (
  application: ConstellationApplication,
): Effect.Effect<ApplicationPhysicalDefectRecipientOwner> =>
  Effect.sync(() => {
    const candidate = Predicate.isObject(application)
      ? owners.get(application)
      : undefined
    if (candidate === undefined) {
      throw new TypeError(
        "React DOM physical adapters require a genuine open Constellation application.",
      )
    }
    return candidate
  })

export const retireApplicationPhysicalDefectRecipient = (
  application: ConstellationApplication,
  owner: ApplicationPhysicalDefectRecipientOwner,
): void => {
  if (owners.get(application) === owner) owners.delete(application)
}
