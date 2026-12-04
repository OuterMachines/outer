import {
  type GatewayClientIdentityGeneration,
  GatewayClientIdentitySource,
  GatewayClientIdentitySourceError,
} from "@outer/gate/contracts/client-identity"
import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Queue,
  Ref,
  Schema,
  Scope,
  Stream,
} from "effect"

import type {
  OuterHostAuthenticationEvent,
  OuterHostReadinessGeneration,
  OuterHostReadinessOutcome,
} from "#host"

import { OuterClientAccountAdmissionInputSchema } from "#internal/client-gate"

type GateIdentityDiagnosticOperation =
  | "authentication"
  | "runtime-readiness"
  | "server-readiness"

export interface GateIdentityDiagnosticVerificationEntry {
  readonly operation: GateIdentityDiagnosticOperation
  readonly latestBeforeClose: {
    readonly sequence: number
    readonly redacted: true
  } | null
  readonly replacementCount: number
  readonly clearedAfterClose: boolean
}

export type GateIdentityDiagnosticVerificationSnapshot = readonly [
  GateIdentityDiagnosticVerificationEntry,
  GateIdentityDiagnosticVerificationEntry,
  GateIdentityDiagnosticVerificationEntry,
]

interface GateIdentityDiagnosticVerificationReceipt {
  readonly current: Effect.Effect<GateIdentityDiagnosticVerificationSnapshot>
  readonly final: Effect.Effect<GateIdentityDiagnosticVerificationSnapshot>
  readonly awaitCleared: Effect.Effect<GateIdentityDiagnosticVerificationSnapshot>
}

interface GateIdentityDiagnosticRecord {
  readonly cause: Cause.Cause<unknown>
  readonly sequence: number
  readonly replacementCount: number
}

const diagnosticOperations: readonly GateIdentityDiagnosticOperation[] = [
  "server-readiness",
  "runtime-readiness",
  "authentication",
]

class GateIdentityDiagnosticVerificationDefect extends Error {
  readonly _tag = "GateIdentityDiagnosticVerificationDefect"
}

const ready = Object.freeze({ version: 1 as const, _tag: "ready" as const })
const failed = Object.freeze({
  version: 1 as const,
  _tag: "failed" as const,
  redacted: true as const,
})

const decodeAccountAdmissionInput = Schema.decodeUnknownSync(
  OuterClientAccountAdmissionInputSchema,
  { onExcessProperty: "error" },
)

export class GateIdentityRuntimeCommitReceipt {
  readonly #deferred: Deferred.Deferred<void>
  #deliveryState: "open" | "claimed" | "invalidated" = "open"

  private constructor(deferred: Deferred.Deferred<void>) {
    this.#deferred = deferred
    Object.freeze(this)
  }

  static make: Effect.Effect<GateIdentityRuntimeCommitReceipt> =
    Deferred.make<void>().pipe(
      Effect.map((deferred) => new GateIdentityRuntimeCommitReceipt(deferred)),
    )

  readonly awaitCommitted = Effect.suspend(() => Deferred.await(this.#deferred))

  readonly commit = Effect.suspend(() =>
    Deferred.succeed(this.#deferred, undefined).pipe(Effect.asVoid),
  )

  readonly claimDelivery = Effect.sync(() => {
    if (this.#deliveryState !== "open") return false
    this.#deliveryState = "claimed"
    return true
  })

  readonly invalidateDelivery = Effect.sync(() => {
    if (this.#deliveryState !== "open") return false
    this.#deliveryState = "invalidated"
    return true
  })
}

class GateIdentitySourceTerminalDefect extends Error {
  readonly _tag = "GateIdentitySourceTerminalDefect"

  constructor(readonly source: GatewayClientIdentitySourceError) {
    super("The Gateway client identity source terminated.")
  }
}

const readinessReceipts = new WeakMap<
  OuterHostReadinessGeneration,
  GateIdentityRuntimeCommitReceipt
>()
const authenticationReceipts = new WeakMap<
  OuterHostAuthenticationEvent,
  GateIdentityRuntimeCommitReceipt
>()
const authenticationTerminalCauses = new WeakMap<
  OuterHostAuthenticationEvent,
  Cause.Cause<never>
>()

const makeReadinessGeneration = (
  server: Effect.Effect<OuterHostReadinessOutcome>,
  runtime: Effect.Effect<OuterHostReadinessOutcome>,
  receipt: GateIdentityRuntimeCommitReceipt,
): OuterHostReadinessGeneration => {
  const generation: OuterHostReadinessGeneration = Object.freeze({
    input: Object.freeze({
      version: 1 as const,
      cachedContext: "absent" as const,
    }),
    server,
    runtime,
  })
  readinessReceipts.set(generation, receipt)
  return generation
}

const makeAuthenticationEvent = (
  generation: GatewayClientIdentityGeneration,
  receipt: GateIdentityRuntimeCommitReceipt,
): OuterHostAuthenticationEvent => {
  const event: OuterHostAuthenticationEvent =
    generation.authentication.kind === "unauthenticated"
      ? Object.freeze({
          version: 1 as const,
          _tag: "authentication-required" as const,
        })
      : Object.freeze({
          version: 1 as const,
          _tag: "account-admitted" as const,
          input: Object.freeze(
            decodeAccountAdmissionInput({
              version: 1,
              profileIdentityBytes: new Uint8Array(
                new TextEncoder().encode(generation.gatewayContextIdentityId),
              ),
              accountIdentityBytes: new Uint8Array(
                new TextEncoder().encode(generation.authentication.userId),
              ),
            }),
          ),
        })
  authenticationReceipts.set(event, receipt)
  return event
}

const makeAuthenticationFailure = (
  source: GatewayClientIdentitySourceError,
): OuterHostAuthenticationEvent => {
  const event: OuterHostAuthenticationEvent = Object.freeze({
    version: 1 as const,
    _tag: "authentication-failed" as const,
    redacted: true as const,
  })
  authenticationTerminalCauses.set(
    event,
    Cause.die(new GateIdentitySourceTerminalDefect(source)),
  )
  return event
}

export function gateIdentityRuntimeTransitionReceipt(
  generation: OuterHostReadinessGeneration,
): GateIdentityRuntimeCommitReceipt | undefined {
  return readinessReceipts.get(generation)
}

export function gateIdentityAuthenticationTerminalCause(
  event: OuterHostAuthenticationEvent,
): Cause.Cause<never> | undefined {
  return authenticationTerminalCauses.get(event)
}

export function gateIdentityAuthenticationRuntimeTransitionReceipt(
  event: OuterHostAuthenticationEvent,
): GateIdentityRuntimeCommitReceipt | undefined {
  return authenticationReceipts.get(event)
}

interface GateIdentityHostServices {
  readonly readiness: {
    readonly generations: Stream.Stream<OuterHostReadinessGeneration>
  }
  readonly authentication: {
    readonly events: Stream.Stream<OuterHostAuthenticationEvent>
  }
}

function interruptedStaleOperation(error: GatewayClientIdentitySourceError) {
  return (
    error.failure.kind === "connected-gateway-unavailable" ||
    error.failure.kind === "authentication-state-unavailable"
  )
}

const makeGateIdentityHostServicesCore = (verificationEnabled: boolean) =>
  Effect.gen(function* () {
    const source = yield* GatewayClientIdentitySource
    const readiness = yield* Queue.unbounded<OuterHostReadinessGeneration>()
    const authentication =
      yield* Queue.unbounded<OuterHostAuthenticationEvent>()
    const consumers = yield* Ref.make(0)
    const consumersReady = yield* Deferred.make<void>()
    const workerScope = yield* Scope.make("sequential")
    const diagnostics = new Map<
      GateIdentityDiagnosticOperation,
      GateIdentityDiagnosticRecord
    >()
    const verificationCustody = verificationEnabled
      ? {
          final:
            yield* Deferred.make<GateIdentityDiagnosticVerificationSnapshot>(),
          cleared:
            yield* Deferred.make<GateIdentityDiagnosticVerificationSnapshot>(),
        }
      : undefined
    let diagnosticSequence = 0
    let accepting = true
    let pendingAuthentication:
      | {
          readonly fiber: Fiber.Fiber<void>
          readonly receipt: GateIdentityRuntimeCommitReceipt
        }
      | undefined

    const retain = (
      operation: GateIdentityDiagnosticOperation,
      error: GatewayClientIdentitySourceError,
    ) =>
      Effect.sync(() => {
        const nextSequence = diagnosticSequence + 1
        if (!Number.isSafeInteger(nextSequence)) {
          throw new GateIdentityDiagnosticVerificationDefect(
            "The Gate identity diagnostic sequence was exhausted.",
          )
        }
        diagnosticSequence = nextSequence
        const previous = diagnostics.get(operation)
        diagnostics.set(operation, {
          cause: error.cause,
          sequence: nextSequence,
          replacementCount:
            previous === undefined ? 0 : previous.replacementCount + 1,
        })
      })

    const snapshotDiagnostics = (
      clearedAfterClose: boolean,
    ): GateIdentityDiagnosticVerificationSnapshot => {
      const entries = diagnosticOperations.map((operation) => {
        const record = diagnostics.get(operation)
        const latestBeforeClose =
          record === undefined
            ? null
            : Object.freeze({ sequence: record.sequence, redacted: true })
        return Object.freeze({
          operation,
          latestBeforeClose,
          replacementCount: record?.replacementCount ?? 0,
          clearedAfterClose,
        })
      })
      const [serverReadiness, runtimeReadiness, authentication] = entries
      if (
        serverReadiness === undefined ||
        runtimeReadiness === undefined ||
        authentication === undefined
      ) {
        throw new GateIdentityDiagnosticVerificationDefect(
          "The Gate identity diagnostic roster is incomplete.",
        )
      }
      return Object.freeze([serverReadiness, runtimeReadiness, authentication])
    }

    const verification: GateIdentityDiagnosticVerificationReceipt | undefined =
      verificationCustody === undefined
        ? undefined
        : Object.freeze({
            current: Effect.sync(() => {
              if (!accepting) {
                throw new GateIdentityDiagnosticVerificationDefect(
                  "The Gate identity diagnostic owner is closed.",
                )
              }
              return snapshotDiagnostics(false)
            }),
            final: Deferred.await(verificationCustody.final),
            awaitCleared: Deferred.await(verificationCustody.cleared),
          })

    const readinessOutcome = (
      operation: Exclude<GateIdentityDiagnosticOperation, "authentication">,
      effect: Effect.Effect<void, GatewayClientIdentitySourceError>,
    ): Effect.Effect<OuterHostReadinessOutcome> =>
      effect.pipe(
        Effect.matchEffect({
          onFailure: (error) =>
            interruptedStaleOperation(error)
              ? retain(operation, error).pipe(Effect.andThen(Effect.interrupt))
              : retain(operation, error).pipe(Effect.as(failed)),
          onSuccess: () => Effect.succeed(ready),
        }),
      )

    const cancelPendingAuthentication = Effect.suspend(() => {
      const pending = pendingAuthentication
      pendingAuthentication = undefined
      if (pending === undefined) return Effect.void
      return pending.receipt.invalidateDelivery.pipe(
        Effect.andThen(Fiber.interrupt(pending.fiber)),
      )
    })

    const acceptGeneration = (generation: GatewayClientIdentityGeneration) =>
      Effect.gen(function* () {
        if (!accepting) return
        yield* cancelPendingAuthentication
        const runtimeTransitionReceipt =
          yield* GateIdentityRuntimeCommitReceipt.make
        const authenticationEvent = makeAuthenticationEvent(
          generation,
          runtimeTransitionReceipt,
        )
        const hostGeneration = makeReadinessGeneration(
          readinessOutcome(
            "server-readiness",
            source.serverReadiness(generation),
          ),
          generation.authentication.kind === "authenticated"
            ? readinessOutcome(
                "runtime-readiness",
                source.userRuntimeReadiness({
                  generation,
                  userId: generation.authentication.userId,
                }),
              )
            : Effect.succeed(ready),
          runtimeTransitionReceipt,
        )
        yield* Queue.offer(readiness, hostGeneration)
        const fiber = yield* runtimeTransitionReceipt.awaitCommitted.pipe(
          Effect.andThen(Queue.offer(authentication, authenticationEvent)),
          Effect.asVoid,
          Effect.forkIn(workerScope),
        )
        pendingAuthentication = { fiber, receipt: runtimeTransitionReceipt }
      })

    const publishTerminal = (error: GatewayClientIdentitySourceError) =>
      Effect.gen(function* () {
        if (!accepting) return
        yield* cancelPendingAuthentication
        yield* retain("authentication", error)
        yield* Queue.offer(authentication, makeAuthenticationFailure(error))
      })

    const unexpectedCompletion = new GatewayClientIdentitySourceError({
      failure: { kind: "source-completed", redacted: true },
      cause: Cause.die(
        new Error("The Gateway client identity observation completed."),
      ),
    })
    const sourceWorker = yield* Deferred.await(consumersReady).pipe(
      Effect.andThen(
        Effect.scoped(
          source.observe.pipe(
            Effect.flatMap((generations) =>
              Stream.runForEach(generations, acceptGeneration),
            ),
          ),
        ),
      ),
      Effect.matchEffect({
        onFailure: publishTerminal,
        onSuccess: () => publishTerminal(unexpectedCompletion),
      }),
      Effect.forkIn(workerScope),
    )

    const registerConsumer = (consumer: 1 | 2) =>
      Ref.modify(consumers, (current) => {
        if ((current & consumer) !== 0) return [false, current] as const
        return [true, current | consumer] as const
      }).pipe(
        Effect.flatMap((registered) =>
          registered
            ? Ref.get(consumers).pipe(
                Effect.flatMap((current) =>
                  current === 3
                    ? Deferred.succeed(consumersReady, undefined).pipe(
                        Effect.asVoid,
                      )
                    : Effect.void,
                ),
              )
            : Effect.die(
                new Error("A Gate identity Host consumer was installed twice."),
              ),
        ),
      )

    yield* Effect.addFinalizer(() =>
      Effect.uninterruptible(
        Effect.gen(function* () {
          accepting = false
          yield* cancelPendingAuthentication
          yield* Fiber.interrupt(sourceWorker)
          const worker = yield* Fiber.await(sourceWorker)
          const closed = yield* Effect.exit(
            Scope.close(workerScope, Exit.interrupt()),
          )
          yield* Queue.shutdown(readiness)
          yield* Queue.shutdown(authentication)
          const finalSnapshot =
            verificationCustody === undefined
              ? undefined
              : snapshotDiagnostics(false)
          if (
            finalSnapshot !== undefined &&
            verificationCustody !== undefined
          ) {
            yield* Deferred.succeed(verificationCustody.final, finalSnapshot)
          }
          diagnostics.clear()
          if (
            finalSnapshot !== undefined &&
            verificationCustody !== undefined
          ) {
            const clearedSnapshot: GateIdentityDiagnosticVerificationSnapshot =
              Object.freeze([
                Object.freeze({
                  ...finalSnapshot[0],
                  clearedAfterClose: true,
                }),
                Object.freeze({
                  ...finalSnapshot[1],
                  clearedAfterClose: true,
                }),
                Object.freeze({
                  ...finalSnapshot[2],
                  clearedAfterClose: true,
                }),
              ])
            yield* Deferred.succeed(
              verificationCustody.cleared,
              clearedSnapshot,
            )
          }
          const workerCause = Exit.isFailure(worker) ? worker.cause : undefined
          const closedCause = Exit.isFailure(closed) ? closed.cause : undefined
          if (
            workerCause !== undefined &&
            !Cause.hasInterruptsOnly(workerCause) &&
            closedCause !== undefined
          ) {
            yield* Effect.failCause(Cause.combine(workerCause, closedCause))
          } else if (
            workerCause !== undefined &&
            !Cause.hasInterruptsOnly(workerCause)
          ) {
            yield* Effect.failCause(workerCause)
          } else if (closedCause !== undefined) {
            yield* Effect.failCause(closedCause)
          }
        }),
      ),
    )

    return {
      services: {
        readiness: {
          generations: Stream.unwrap(
            registerConsumer(1).pipe(Effect.as(Stream.fromQueue(readiness))),
          ),
        },
        authentication: {
          events: Stream.unwrap(
            registerConsumer(2).pipe(
              Effect.as(Stream.fromQueue(authentication)),
            ),
          ),
        },
      },
      verification,
    }
  })

export const makeGateIdentityHostServicesWithVerification: Effect.Effect<
  {
    readonly services: GateIdentityHostServices
    readonly verification: GateIdentityDiagnosticVerificationReceipt
  },
  never,
  GatewayClientIdentitySource | Scope.Scope
> = makeGateIdentityHostServicesCore(true).pipe(
  Effect.flatMap((result) =>
    result.verification === undefined
      ? Effect.die(
          new GateIdentityDiagnosticVerificationDefect(
            "The Gate identity verification receipt was not constructed.",
          ),
        )
      : Effect.succeed({
          services: result.services,
          verification: result.verification,
        }),
  ),
)

export const makeGateIdentityHostServices: Effect.Effect<
  GateIdentityHostServices,
  never,
  GatewayClientIdentitySource | Scope.Scope
> = makeGateIdentityHostServicesCore(false).pipe(
  Effect.map(({ services }) => services),
)
