import {
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  PubSub,
  Schema,
  Scope,
  Semaphore,
  Stream,
} from "effect"

import {
  OuterHostAuthentication,
  type OuterHostAuthenticationEvent,
  OuterHostReadiness,
  type OuterHostReadinessGeneration,
  installOuterClientHostDriver,
} from "#host"
import {
  type OuterClientAccountAdmissionInput,
  OuterClientAccountAdmissionInputSchema,
  type OuterClientServerReadinessInput,
  decodeOuterClientAccountAdmissionInput,
  decodeOuterClientServerReadinessInput,
} from "#internal/client-gate"
import type { OuterClientRuntimeController } from "#internal/client-runtime"

type FixtureAccount = "initial" | "replacement"
type EncodedAccountInput = Schema.Codec.Encoded<
  typeof OuterClientAccountAdmissionInputSchema
>

interface OuterClientEmptyShellHostFixture {
  readonly initialServer: OuterClientServerReadinessInput
  readonly install: (
    controller: OuterClientRuntimeController<never, never>,
  ) => Effect.Effect<never>
}

interface EmptyShellHostFixtureOwner {
  readonly fixture: OuterClientEmptyShellHostFixture
  readonly accountInput: (
    account: FixtureAccount,
  ) => OuterClientAccountAdmissionInput
  readonly awaitInitialAccount: Effect.Effect<void>
  readonly publishSameAccount: Effect.Effect<void>
  readonly publishReplacementAccount: Effect.Effect<void>
  readonly completeReadinessSource: Effect.Effect<void>
  readonly awaitSourcesReleased: Effect.Effect<void>
}

class EmptyShellHostFixtureDefect extends Error {
  readonly _tag = "EmptyShellHostFixtureDefect"
}

const boundedCheckpoint = <A>(
  name: string,
  effect: Effect.Effect<A>,
): Effect.Effect<A> =>
  effect.pipe(
    Effect.timeoutOrElse({
      duration: "5 seconds",
      orElse: () =>
        Effect.die(
          new EmptyShellHostFixtureDefect(
            `The empty-shell host fixture checkpoint ${name} did not settle.`,
          ),
        ),
    }),
  )

const replayDriverExit = (exit: Exit.Exit<never>): Effect.Effect<never> =>
  Exit.isFailure(exit)
    ? Effect.failCause(exit.cause)
    : Effect.die(
        new EmptyShellHostFixtureDefect(
          "The empty-shell host driver completed without interruption.",
        ),
      )

const makeEmptyShellHostFixtureOwner = (): Effect.Effect<
  EmptyShellHostFixtureOwner,
  never,
  Scope.Scope
> =>
  Effect.gen(function* () {
    const profileFixtureBytes = [19, 71, 163] as const
    const initialAccountFixtureBytes = [37, 89, 211, 5] as const
    const replacementAccountFixtureBytes = [37, 89, 211, 6] as const
    const initialServer = Object.freeze(
      decodeOuterClientServerReadinessInput({
        version: 1,
        cachedContext: "absent",
      }),
    )
    const readiness = yield* Effect.acquireRelease(
      PubSub.unbounded<OuterHostReadinessGeneration>({ replay: 1 }),
      PubSub.shutdown,
    )
    const authentication = yield* Effect.acquireRelease(
      PubSub.unbounded<OuterHostAuthenticationEvent>({ replay: 4 }),
      PubSub.shutdown,
    )
    const readinessStarted = yield* Deferred.make<void>()
    const authenticationStarted = yield* Deferred.make<void>()
    const readinessReleased = yield* Deferred.make<void>()
    const authenticationReleased = yield* Deferred.make<void>()
    const readinessCompleted = yield* Deferred.make<void>()
    const admissionReceipts = yield* Effect.all([
      Deferred.make<void>(),
      Deferred.make<void>(),
      Deferred.make<void>(),
      Deferred.make<void>(),
    ] as const)
    const installationPermit = yield* Semaphore.make(1)
    const publicationPermit = yield* Semaphore.make(1)
    let installed = false
    let admissions = 0
    let sameAccountPublications = 0

    const accountInput = (
      account: FixtureAccount,
    ): OuterClientAccountAdmissionInput =>
      decodeOuterClientAccountAdmissionInput({
        version: 1,
        profileIdentityBytes: new Uint8Array(profileFixtureBytes),
        accountIdentityBytes: new Uint8Array(
          account === "initial"
            ? initialAccountFixtureBytes
            : replacementAccountFixtureBytes,
        ),
      })

    const authenticationEvent = (
      account: FixtureAccount,
    ): OuterHostAuthenticationEvent => ({
      version: 1,
      _tag: "account-admitted",
      input: accountInput(account),
    })

    const readinessStream = Stream.unwrap(
      Deferred.succeed(readinessStarted, undefined).pipe(
        Effect.as(Stream.fromPubSub(readiness)),
      ),
    ).pipe(Stream.ensuring(Deferred.succeed(readinessReleased, undefined)))
    const authenticationStream = Stream.unwrap(
      Deferred.succeed(authenticationStarted, undefined).pipe(
        Effect.as(Stream.fromPubSub(authentication)),
      ),
    ).pipe(Stream.ensuring(Deferred.succeed(authenticationReleased, undefined)))
    const hostLayer = Layer.mergeAll(
      Layer.succeed(OuterHostReadiness, { generations: readinessStream }),
      Layer.succeed(OuterHostAuthentication, {
        events: authenticationStream,
      }),
    )

    const observeController = (
      controller: OuterClientRuntimeController<never, never>,
    ): OuterClientRuntimeController<never, never> =>
      Object.freeze({
        beginServerReadiness: controller.beginServerReadiness,
        completeServerReadiness: controller.completeServerReadiness,
        failServerReadiness: controller.failServerReadiness,
        completeRuntimeReadiness: controller.completeRuntimeReadiness.pipe(
          Effect.tap(() => Deferred.succeed(readinessCompleted, undefined)),
        ),
        failRuntimeReadiness: controller.failRuntimeReadiness,
        failAuthentication: controller.failAuthentication,
        requireAuthentication: controller.requireAuthentication,
        admitAccount: (input: EncodedAccountInput) =>
          controller.admitAccount(input).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                const receipt = admissionReceipts[admissions]
                admissions += 1
                return receipt
              }).pipe(
                Effect.flatMap((receipt) =>
                  receipt === undefined
                    ? Effect.die(
                        new EmptyShellHostFixtureDefect(
                          "The empty-shell host fixture observed an undeclared account publication.",
                        ),
                      )
                    : Deferred.succeed(receipt, undefined),
                ),
              ),
            ),
          ),
      })

    const install = (
      controller: OuterClientRuntimeController<never, never>,
    ): Effect.Effect<never> =>
      Effect.scoped(
        Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            yield* installationPermit.withPermit(
              Effect.sync(() => {
                if (installed) {
                  throw new EmptyShellHostFixtureDefect(
                    "The empty-shell host fixture may be installed only once.",
                  )
                }
                installed = true
              }),
            )
            const driver = yield* Effect.forkScoped(
              installOuterClientHostDriver(observeController(controller)).pipe(
                Effect.provide(hostLayer),
              ),
            )
            const awaitCheckpoint = <A>(
              name: string,
              effect: Effect.Effect<A>,
            ): Effect.Effect<A> =>
              restore(
                Effect.raceFirst(
                  boundedCheckpoint(name, effect),
                  Fiber.await(driver).pipe(Effect.flatMap(replayDriverExit)),
                ),
              )
            yield* awaitCheckpoint(
              "readiness-subscription",
              Deferred.await(readinessStarted),
            )
            yield* awaitCheckpoint(
              "authentication-subscription",
              Deferred.await(authenticationStarted),
            )
            const generation: OuterHostReadinessGeneration = {
              input: initialServer,
              server: Effect.succeed({ version: 1, _tag: "ready" }),
              runtime: Effect.succeed({ version: 1, _tag: "ready" }),
            }
            yield* PubSub.publish(readiness, generation)
            yield* awaitCheckpoint(
              "readiness-completion",
              Deferred.await(readinessCompleted),
            )
            yield* PubSub.publish(
              authentication,
              authenticationEvent("initial"),
            )
            yield* awaitCheckpoint(
              "initial-account-admission",
              Deferred.await(admissionReceipts[0]),
            )
            return yield* restore(Fiber.await(driver)).pipe(
              Effect.flatMap(replayDriverExit),
            )
          }),
        ),
      )

    const publishSameAccount = publicationPermit.withPermit(
      Effect.suspend(() => {
        const receiptIndex = sameAccountPublications + 1
        if (receiptIndex > 2) {
          return Effect.die(
            new EmptyShellHostFixtureDefect(
              "The empty-shell host fixture admits exactly two same-account replay publications.",
            ),
          )
        }
        sameAccountPublications += 1
        const receipt = admissionReceipts[receiptIndex]
        if (receipt === undefined) {
          return Effect.die(
            new EmptyShellHostFixtureDefect(
              "The empty-shell host fixture has no receipt for the same-account publication.",
            ),
          )
        }
        return PubSub.publish(
          authentication,
          authenticationEvent("initial"),
        ).pipe(
          Effect.andThen(
            boundedCheckpoint(
              `same-account-admission-${String(receiptIndex)}`,
              Deferred.await(receipt),
            ),
          ),
        )
      }),
    )

    const publishReplacementAccount = publicationPermit.withPermit(
      PubSub.publish(authentication, authenticationEvent("replacement")).pipe(
        Effect.andThen(
          boundedCheckpoint(
            "replacement-account-admission",
            Deferred.await(admissionReceipts[3]),
          ),
        ),
      ),
    )

    const fixture = Object.freeze({
      initialServer,
      install,
    }) satisfies OuterClientEmptyShellHostFixture

    return Object.freeze({
      fixture,
      accountInput,
      awaitInitialAccount: boundedCheckpoint(
        "initial-account-admission",
        Deferred.await(admissionReceipts[0]),
      ),
      publishSameAccount,
      publishReplacementAccount,
      completeReadinessSource: PubSub.shutdown(readiness),
      awaitSourcesReleased: Effect.all(
        [
          Deferred.await(readinessReleased),
          Deferred.await(authenticationReleased),
        ],
        { discard: true },
      ),
    })
  })

export const makeOuterClientEmptyShellHostFixture = (): Effect.Effect<
  OuterClientEmptyShellHostFixture,
  never,
  Scope.Scope
> => makeEmptyShellHostFixtureOwner().pipe(Effect.map((owner) => owner.fixture))
