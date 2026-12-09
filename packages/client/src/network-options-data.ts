import {
  Action,
  Resource,
  type ResourceObserverPublisher,
} from "@outer/constellation"
import {
  NetworkOptionChangeSchema,
  NetworkOptionsChangedEventSchema,
  type NetworkOptionsView,
  NetworkOptionsViewSchema,
} from "@outer/gate/contracts/network-option"
import {
  RUNTIME_EVENT_COMPUTER_SETUP_CHANGED,
  RUNTIME_EVENT_NETWORK_OPTIONS_CHANGED,
} from "@outer/gate/contracts/runtime-rpc"
import {
  Clock,
  Context,
  Effect,
  Layer,
  Queue,
  Schema,
  type Scope,
} from "effect"

import type { ClientGatewayFetch } from "#internal/gateway-request"
import { personComputersChanged } from "#internal/records-changed"

export const OuterClientNetworkOptionsUnavailable = Schema.TaggedStruct(
  "OuterClientNetworkOptionsUnavailable",
  {
    version: Schema.Literal(1),
    message: Schema.String,
  },
)
export type OuterClientNetworkOptionsUnavailable =
  typeof OuterClientNetworkOptionsUnavailable.Type

const NOT_CONNECTED =
  "Network options are unavailable while this Outer is not connected."

export const networkOptionsUnavailable = (
  message: string = NOT_CONNECTED,
): OuterClientNetworkOptionsUnavailable => ({
  _tag: "OuterClientNetworkOptionsUnavailable",
  version: 1,
  message,
})

export const NetworkOptionsResultSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("view"),
    view: NetworkOptionsViewSchema,
  }),
  Schema.Struct({ kind: Schema.Literal("refused"), message: Schema.String }),
])
export type NetworkOptionsResult = typeof NetworkOptionsResultSchema.Type

export type NetworkOptionChange = typeof NetworkOptionChangeSchema.Type

export type NetworkOptionsCommand =
  | { readonly kind: "read"; readonly computerId: string }
  | {
      readonly kind: "change"
      readonly computerId: string
      readonly optionId: string
      readonly change: NetworkOptionChange
    }

export interface OuterClientNetworkOptionsService {
  readonly observe: (input: {
    readonly computerId: string
    readonly publish: ResourceObserverPublisher<NetworkOptionsResult>
  }) => Effect.Effect<void, OuterClientNetworkOptionsUnavailable, Scope.Scope>
  readonly change: (input: {
    readonly computerId: string
    readonly optionId: string
    readonly change: NetworkOptionChange
  }) => Effect.Effect<void, { readonly message: string }>
  readonly read: (
    computerId: string,
  ) => Effect.Effect<NetworkOptionsView, { readonly message: string }>
  readonly follow: (input: {
    readonly computerId: string
    readonly settled: (view: NetworkOptionsView, sinceMillis: number) => boolean
  }) => Effect.Effect<NetworkOptionsView, { readonly message: string }>
}

export class OuterClientNetworkOptions extends Context.Service<
  OuterClientNetworkOptions,
  OuterClientNetworkOptionsService
>()("@outer/client/internal/OuterClientNetworkOptions") {}

export const NetworkOptionsResource = Resource.define({
  id: "outer.network-options",
  input: Schema.Struct({
    version: Schema.Literal(1),
    computerId: Schema.String,
  }),
  value: NetworkOptionsResultSchema,
  failure: OuterClientNetworkOptionsUnavailable,
  requires: [OuterClientNetworkOptions] as const,
  key: {
    codec: Schema.String,
    select: (input) => input.computerId,
  },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: { readonly version: 1; readonly computerId: string }
    readonly key: string
    readonly publish: ResourceObserverPublisher<NetworkOptionsResult>
  }): Effect.Effect<
    void,
    OuterClientNetworkOptionsUnavailable,
    OuterClientNetworkOptions | Scope.Scope
  > =>
    Effect.gen(function* () {
      yield* (yield* OuterClientNetworkOptions).observe({
        computerId: input.input.computerId,
        publish: input.publish,
      })
    }),
})

const ChangeFailureSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("network-options-failure"),
  message: Schema.String,
})

export const NetworkOptionChangeAction = Action.define({
  id: "network-options.change",
  input: Schema.Struct({
    version: Schema.Literal(1),
    computerId: Schema.String,
    optionId: Schema.String,
    change: NetworkOptionChangeSchema,
  }),
  success: Schema.Struct({ version: Schema.Literal(1) }),
  failure: ChangeFailureSchema,
  requires: [OuterClientNetworkOptions],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true as const }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: (failure: typeof ChangeFailureSchema.Type) => ({
      label: failure.message,
    }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      yield* (yield* OuterClientNetworkOptions)
        .change({
          computerId: input.computerId,
          optionId: input.optionId,
          change: input.change,
        })
        .pipe(
          Effect.mapError((cause) => ({
            version: 1 as const,
            _tag: "network-options-failure" as const,
            message: cause.message,
          })),
        )
      return { version: 1 as const }
    }),
})

export interface NetworkOptionsLiveSource {
  readonly subscribe: (
    listener: (event: {
      readonly type: string
      readonly properties?: unknown
    }) => void,
  ) => () => void
  readonly subscribeResumed: (listener: () => void) => () => void
}

const READ_AGAIN_EVERY = "5 seconds"
const READ_SOON = "1 second"
const CHANGES_SETTLE = "100 millis"

const changedComputer = (event: {
  readonly type: string
  readonly properties?: unknown
}) =>
  event.type === RUNTIME_EVENT_NETWORK_OPTIONS_CHANGED
    ? Schema.decodeUnknownOption(NetworkOptionsChangedEventSchema)(
        event.properties,
      )
    : undefined

const settling = (result: NetworkOptionsResult) =>
  result.kind === "view" &&
  result.view.options.some((option) => option.state === "starting")

type Follower = {
  readonly computerId: string
  readonly wake: Queue.Queue<void>
}

type Watcher = Follower & {
  readonly publish: ResourceObserverPublisher<NetworkOptionsResult>
  shown: NetworkOptionsResult
}

const showNext = (watcher: Watcher, next: NetworkOptionsResult) =>
  JSON.stringify(next) === JSON.stringify(watcher.shown)
    ? Effect.void
    : Effect.suspend(() => {
        watcher.shown = next
        return watcher.publish.live(next)
      })

export const makeNetworkOptionsLayer = (
  invoke: (command: NetworkOptionsCommand) => Promise<NetworkOptionsResult>,
  live?: NetworkOptionsLiveSource,
) =>
  Layer.effect(
    OuterClientNetworkOptions,
    Effect.gen(function* () {
      const watchers = new Set<Watcher>()
      const followers = new Set<Follower>()
      const wake = (computerId: string | undefined) => {
        for (const follower of [...watchers, ...followers])
          if (computerId === undefined || follower.computerId === computerId)
            Queue.offerUnsafe(follower.wake, undefined)
      }
      if (live !== undefined) {
        const releaseEvents = live.subscribe((event) => {
          if (
            personComputersChanged(event) ||
            event.type === RUNTIME_EVENT_COMPUTER_SETUP_CHANGED
          ) {
            wake(undefined)
            return
          }
          const changed = changedComputer(event)
          if (changed === undefined) return
          wake(changed._tag === "Some" ? changed.value.computerId : undefined)
        })
        const releaseResumed = live.subscribeResumed(() => wake(undefined))
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            releaseEvents()
            releaseResumed()
          }),
        )
      }
      const call = (command: NetworkOptionsCommand) =>
        Effect.tryPromise(() => invoke(command)).pipe(
          Effect.timeout("1 minute"),
          Effect.mapError(() => networkOptionsUnavailable()),
        )
      const read = (computerId: string) =>
        call({ kind: "read", computerId }).pipe(
          Effect.mapError((cause) => ({ message: cause.message })),
          Effect.flatMap((result) =>
            result.kind === "refused"
              ? Effect.fail({ message: result.message })
              : Effect.succeed(result.view),
          ),
        )
      return {
        observe: ({ computerId, publish }) =>
          Effect.gen(function* () {
            const first = yield* call({ kind: "read", computerId })
            const watcher: Watcher = {
              computerId,
              wake: yield* Queue.dropping<void>(1),
              publish,
              shown: first,
            }
            yield* publish.initial(first)
            yield* publish.drain
            yield* Effect.acquireRelease(
              Effect.sync(() => watchers.add(watcher)),
              () => Effect.sync(() => watchers.delete(watcher)),
            )
            for (;;) {
              const wakes = Queue.take(watcher.wake)
              if (live !== undefined) yield* wakes
              else
                yield* wakes.pipe(
                  Effect.timeoutOption(
                    settling(watcher.shown) ? READ_SOON : READ_AGAIN_EVERY,
                  ),
                )
              yield* Effect.sleep(CHANGES_SETTLE)
              yield* Queue.clear(watcher.wake)
              const next = yield* call({ kind: "read", computerId }).pipe(
                Effect.option,
              )
              if (next._tag === "Some") yield* showNext(watcher, next.value)
            }
          }),
        change: (input) =>
          call({ kind: "change", ...input }).pipe(
            Effect.mapError((cause) => ({ message: cause.message })),
            Effect.flatMap((result) =>
              result.kind === "refused"
                ? Effect.fail({ message: result.message })
                : Effect.forEach(
                    [...watchers].filter(
                      (watcher) => watcher.computerId === input.computerId,
                    ),
                    (watcher) => showNext(watcher, result),
                    { discard: true },
                  ),
            ),
          ),
        read,
        follow: ({ computerId, settled }) =>
          Effect.gen(function* () {
            const follower: Follower = {
              computerId,
              wake: yield* Queue.dropping<void>(1),
            }
            yield* Effect.acquireRelease(
              Effect.sync(() => followers.add(follower)),
              () => Effect.sync(() => followers.delete(follower)),
            )
            const startedAt = yield* Clock.currentTimeMillis
            for (;;) {
              const shown = yield* call({ kind: "read", computerId }).pipe(
                Effect.option,
              )
              if (shown._tag === "Some" && shown.value.kind === "refused")
                return yield* Effect.fail({ message: shown.value.message })
              const since = (yield* Clock.currentTimeMillis) - startedAt
              if (
                shown._tag === "Some" &&
                shown.value.kind === "view" &&
                settled(shown.value.view, since)
              )
                return shown.value.view
              yield* Queue.take(follower.wake).pipe(
                Effect.timeoutOption(
                  shown._tag === "Some" && !settling(shown.value)
                    ? READ_AGAIN_EVERY
                    : READ_SOON,
                ),
              )
              yield* Effect.sleep(CHANGES_SETTLE)
              yield* Queue.clear(follower.wake)
            }
          }).pipe(Effect.scoped),
      } satisfies OuterClientNetworkOptionsService
    }),
  )

const pathOf = (computerId: string) =>
  `/gateway/v1/internal/users/me/network-options/${encodeURIComponent(computerId)}`

const ViewResponseSchema = Schema.Struct({
  ok: Schema.Literal(true),
  data: NetworkOptionsViewSchema,
})
const RefusalSchema = Schema.Struct({
  data: Schema.Struct({ message: Schema.String }),
})

const UNREAD = "Network options could not be read. Try again."

export const makeNetworkOptionsGatewayCommand =
  (input: { readonly request: ClientGatewayFetch }) =>
  (command: NetworkOptionsCommand): Effect.Effect<NetworkOptionsResult> =>
    Effect.gen(function* () {
      const response = yield* Effect.tryPromise((signal) =>
        input.request(
          command.kind === "read"
            ? { method: "GET", path: pathOf(command.computerId), signal }
            : {
                method: "POST",
                path: `${pathOf(command.computerId)}/${encodeURIComponent(command.optionId)}`,
                body: command.change,
                signal,
              },
        ),
      )
      if (response.status < 200 || response.status >= 300) {
        const refusal = Schema.decodeUnknownOption(RefusalSchema)(response.body)
        return {
          kind: "refused" as const,
          message:
            response.status === 400 && refusal._tag === "Some"
              ? refusal.value.data.message
              : UNREAD,
        }
      }
      const decoded = yield* Schema.decodeUnknownEffect(ViewResponseSchema)(
        response.body,
      )
      return { kind: "view" as const, view: decoded.data }
    }).pipe(
      Effect.timeout("1 minute"),
      Effect.catch(() =>
        Effect.succeed({ kind: "refused" as const, message: UNREAD }),
      ),
    )
