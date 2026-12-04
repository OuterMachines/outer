import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Schema,
  Semaphore,
  SubscriptionRef,
} from "effect"

import type { Projection, ProjectionSnapshot } from "@outer/constellation"

export const OuterClientShellModeSchema = Schema.Literals([
  "desktop",
  "web-attached",
  "web-detached",
])
export type OuterClientShellMode = Schema.Schema.Type<
  typeof OuterClientShellModeSchema
>

export const OuterClientCachedContextSchema = Schema.Literals([
  "absent",
  "available",
])
export type OuterClientCachedContext = Schema.Schema.Type<
  typeof OuterClientCachedContextSchema
>

export const OuterClientServerReadinessInputSchema = Schema.Struct({
  version: Schema.Literal(1),
  cachedContext: OuterClientCachedContextSchema,
})
export type OuterClientServerReadinessInput = Schema.Schema.Type<
  typeof OuterClientServerReadinessInputSchema
>

export const OuterClientGateFailureSchema = Schema.TaggedStruct(
  "OuterClientGateFailure",
  {
    stage: Schema.Literals([
      "server-readiness",
      "runtime-readiness",
      "authentication",
      "partition-transition",
    ]),
    redacted: Schema.Literal(true),
  },
)
export type OuterClientGateFailure = Schema.Schema.Type<
  typeof OuterClientGateFailureSchema
>

export type OuterClientStartFailure =
  | {
      readonly kind: "gate"
      readonly stage: OuterClientGateFailure["stage"]
    }
  | { readonly kind: "appearance" }

const ServerReadinessStateSchema = Schema.Struct({
  version: Schema.Literal(1),
  phase: Schema.Literal("server-readiness"),
  shellMode: OuterClientShellModeSchema,
  cachedContext: OuterClientCachedContextSchema,
})
const RuntimeReadinessStateSchema = Schema.Struct({
  version: Schema.Literal(1),
  phase: Schema.Literal("runtime-readiness"),
  shellMode: OuterClientShellModeSchema,
})
const AuthenticationCheckStateSchema = Schema.Struct({
  version: Schema.Literal(1),
  phase: Schema.Literal("authentication-check"),
  shellMode: OuterClientShellModeSchema,
})
const AuthenticationRequiredStateSchema = Schema.Struct({
  version: Schema.Literal(1),
  phase: Schema.Literal("authentication-required"),
  shellMode: OuterClientShellModeSchema,
})
const PartitionReplacingStateSchema = Schema.Struct({
  version: Schema.Literal(1),
  phase: Schema.Literal("partition-replacing"),
  shellMode: OuterClientShellModeSchema,
})
const ReadyStateSchema = Schema.Struct({
  version: Schema.Literal(1),
  phase: Schema.Literal("ready"),
  shellMode: OuterClientShellModeSchema,
})
const FailedStateSchema = Schema.Struct({
  version: Schema.Literal(1),
  phase: Schema.Literal("failed"),
  shellMode: OuterClientShellModeSchema,
  failure: OuterClientGateFailureSchema,
})

export const OuterClientGateStateSchema = Schema.Union([
  ServerReadinessStateSchema,
  RuntimeReadinessStateSchema,
  AuthenticationCheckStateSchema,
  AuthenticationRequiredStateSchema,
  PartitionReplacingStateSchema,
  ReadyStateSchema,
  FailedStateSchema,
])
export type OuterClientGateState = Schema.Schema.Type<
  typeof OuterClientGateStateSchema
>

const ProfileIdentityBytesSchema = Schema.Uint8Array.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(120),
).pipe(Schema.brand("OuterClientProfileIdentityBytes"))
const AccountIdentityBytesSchema = Schema.Uint8Array.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(120),
).pipe(Schema.brand("OuterClientAccountIdentityBytes"))

export const OuterClientAccountAdmissionInputSchema = Schema.Struct({
  version: Schema.Literal(1),
  profileIdentityBytes: ProfileIdentityBytesSchema,
  accountIdentityBytes: AccountIdentityBytesSchema,
})
export type OuterClientAccountAdmissionInput = Schema.Schema.Type<
  typeof OuterClientAccountAdmissionInputSchema
>

const decodeGateState = Schema.decodeUnknownSync(OuterClientGateStateSchema, {
  onExcessProperty: "error",
})
export const decodeOuterClientServerReadinessInput = Schema.decodeUnknownSync(
  OuterClientServerReadinessInputSchema,
  { onExcessProperty: "error" },
)
export const decodeOuterClientAccountAdmissionInput = Schema.decodeUnknownSync(
  OuterClientAccountAdmissionInputSchema,
  { onExcessProperty: "error" },
)

const frozenSnapshot = (
  version: number,
  value: OuterClientGateState,
): ProjectionSnapshot<typeof OuterClientGateStateSchema> =>
  Object.freeze({ version, value: Object.freeze(value) })

class OuterClientGateProjectionVersionExhausted extends Error {
  readonly _tag = "OuterClientGateProjectionVersionExhausted"
}

export interface ClientGateBinding {
  readonly projection: Projection<typeof OuterClientGateStateSchema>
  readonly publish: (state: OuterClientGateState) => Effect.Effect<void>
  readonly retire: Effect.Effect<void>
}

export const makeClientGate = (input: {
  readonly shellMode: OuterClientShellMode
  readonly initialServer: OuterClientServerReadinessInput
}): Effect.Effect<ClientGateBinding> =>
  Effect.gen(function* () {
    const initial = decodeGateState({
      version: 1,
      phase: "server-readiness",
      shellMode: input.shellMode,
      cachedContext: input.initialServer.cachedContext,
    })
    const snapshots = yield* SubscriptionRef.make(frozenSnapshot(0, initial))
    const permit = yield* Semaphore.make(1)
    const retirement = yield* Deferred.make<Exit.Exit<void>>()
    const listeners = new Map<symbol, () => void>()
    let version = 0
    let retired = false
    let retiring = false
    let listenerDepth = 0

    const projection: Projection<typeof OuterClientGateStateSchema> =
      Object.freeze({
        id: "outer.client.gate",
        schema: OuterClientGateStateSchema,
        getSnapshot: () => SubscriptionRef.getUnsafe(snapshots),
        subscribe: (listener: () => void) => {
          if (retired) return () => {}
          const registration = Symbol("OuterClientGateSubscription")
          let active = true
          listeners.set(registration, listener)
          return () => {
            if (!active) return
            active = false
            listeners.delete(registration)
          }
        },
      })

    const publish = (state: OuterClientGateState): Effect.Effect<void> =>
      Effect.suspend(() => {
        if (listenerDepth > 0) {
          return Effect.die(
            new Error("The client gate cannot publish from a listener."),
          )
        }
        return permit.withPermit(
          Effect.gen(function* () {
            if (retired) {
              return yield* Effect.die(
                new Error("The client gate projection is retired."),
              )
            }
            const value = decodeGateState(state)
            if (version === Number.MAX_SAFE_INTEGER) {
              return yield* Effect.die(
                new OuterClientGateProjectionVersionExhausted(),
              )
            }
            const nextVersion = version + 1
            const next = frozenSnapshot(nextVersion, value)
            return yield* Effect.uninterruptible(
              Effect.gen(function* () {
                yield* SubscriptionRef.set(snapshots, next)
                version = nextVersion
                let listenerCause: Cause.Cause<never> | undefined
                for (const [registration, listener] of Array.from(
                  listeners.entries(),
                )) {
                  if (!listeners.has(registration)) continue
                  const exit = yield* Effect.exit(
                    Effect.sync(() => {
                      listenerDepth += 1
                      try {
                        listener()
                      } finally {
                        listenerDepth -= 1
                      }
                    }),
                  )
                  if (Exit.isFailure(exit)) {
                    listenerCause =
                      listenerCause === undefined
                        ? exit.cause
                        : Cause.combine(listenerCause, exit.cause)
                  }
                }
                if (listenerCause !== undefined) {
                  return yield* Effect.failCause(listenerCause)
                }
                return yield* Effect.void
              }),
            )
          }),
        )
      })

    const retire = permit.withPermit(
      Effect.gen(function* () {
        if (retired || retiring) {
          const completion = yield* Deferred.await(retirement)
          return yield* Exit.isSuccess(completion)
            ? Effect.void
            : Effect.failCause(completion.cause)
        }
        retiring = true
        listeners.clear()
        retired = true
        retiring = false
        yield* Deferred.succeed(retirement, Exit.void)
        return yield* Effect.void
      }),
    )

    return Object.freeze({ projection, publish, retire })
  })
