import type { ResourceObserverPublisher } from "@outer/constellation"
import { RECORDS_CHANGED_SIGN_INS_SUBJECT } from "@outer/gate/contracts/runtime-rpc"
import { PROVIDER_AUTHORIZATION_SESSION_TTL_MS } from "@outer/gate/contracts/users-auth"
import { Clock, Duration, Effect, Result, type Scope } from "effect"
import {
  type LiveChangeSource,
  personRecordsChanged,
  watchLiveChanges,
} from "#internal/records-changed"

export const DEVICE_CODE_POLL_SPACING = Duration.seconds(1)
export const DEVICE_CODE_POLL_RETRY_CEILING = Duration.seconds(30)

export const publishIdleSignInWatch = <Value>(
  publish: ResourceObserverPublisher<Value>,
  idle: Value,
): Effect.Effect<never> =>
  Effect.gen(function* () {
    yield* publish.initial(idle)
    yield* publish.drain
    return yield* Effect.never
  })

export type SignInChanges = Effect.Effect<
  Effect.Effect<void>,
  never,
  Scope.Scope
>

export const signInChangesOf = (
  live: LiveChangeSource | undefined,
): SignInChanges | undefined =>
  live === undefined
    ? undefined
    : watchLiveChanges(live, (event) =>
        personRecordsChanged(event, RECORDS_CHANGED_SIGN_INS_SUBJECT),
      )

export const signInChanged = (changes: SignInChanges | undefined) =>
  changes ?? Effect.succeed(Effect.sleep(DEVICE_CODE_POLL_SPACING))

const retryDelay = (failures: number) =>
  Duration.min(
    Duration.times(DEVICE_CODE_POLL_SPACING, 2 ** Math.min(failures - 1, 16)),
    DEVICE_CODE_POLL_RETRY_CEILING,
  )

const sessionDeadline = (expiresAt: string | null) =>
  Effect.gen(function* () {
    const recorded = expiresAt === null ? Number.NaN : Date.parse(expiresAt)
    if (Number.isFinite(recorded)) return recorded
    return (
      (yield* Clock.currentTimeMillis) + PROVIDER_AUTHORIZATION_SESSION_TTL_MS
    )
  })

export const watchDeviceCodeSignIn = <Value, E, R>(input: {
  readonly poll: Effect.Effect<Value, E, R>
  readonly waiting: (value: Value) => boolean
  readonly transient: (failure: E) => boolean
  readonly pending: Value
  readonly expiresAt: string | null
  readonly publish: ResourceObserverPublisher<Value>
  readonly changes: SignInChanges | undefined
}): Effect.Effect<never, E, R | Scope.Scope> =>
  Effect.gen(function* () {
    const expiresAt = yield* sessionDeadline(input.expiresAt)
    const changed = yield* signInChanged(input.changes)
    let first = true
    let failures = 0
    while (true) {
      const polled = yield* Effect.result(input.poll)
      if (Result.isFailure(polled)) {
        if (!input.transient(polled.failure))
          return yield* Effect.fail(polled.failure)
        failures += 1
        const delay = retryDelay(failures)
        if (
          (yield* Clock.currentTimeMillis) + Duration.toMillis(delay) >
          expiresAt
        )
          return yield* Effect.fail(polled.failure)
        if (first) {
          first = false
          yield* input.publish.initial(input.pending)
          yield* input.publish.drain
        }
        yield* Effect.sleep(delay)
        continue
      }
      failures = 0
      const value = polled.success
      if (first) {
        first = false
        yield* input.publish.initial(value)
        yield* input.publish.drain
      } else yield* input.publish.live(value)
      if (!input.waiting(value)) return yield* Effect.never
      yield* changed
    }
  })
