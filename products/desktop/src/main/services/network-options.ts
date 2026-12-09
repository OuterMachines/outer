import {
  type NetworkOptionChange,
  type NetworkOptionView,
  NetworkOptionsViewSchema,
} from "@outer/gate/contracts/network-option"
import { Data, Effect, Option, Ref, Schema, Semaphore } from "effect"
import type { DesktopNetworkOptions } from "@/shared/ipc/desktop-settings-ipc"

const NETWORK_OPTIONS_ROUTE = "/gateway/v1/internal/users/me/network-options"
const NOT_RUNNING = "Outer is not running on this computer."
const NOT_SIGNED_IN =
  "Sign in to Outer on this computer to see its network options."
const NO_ANSWER =
  "Outer on this computer did not answer about its network options."
const UNSETTLED_READ_EVERY = "2 seconds"

type ThisComputersGateway = {
  readonly url: string
  readonly computerId: string
}

interface DesktopNetworkOptionsService {
  readonly current: () => DesktopNetworkOptions
  readonly read: Effect.Effect<DesktopNetworkOptions>
  readonly change: (
    optionId: string,
    change: NetworkOptionChange,
  ) => Effect.Effect<DesktopNetworkOptions>
  readonly subscribe: (listener: () => void) => () => void
}

class NetworkOptionsUnavailable extends Data.TaggedError(
  "NetworkOptionsUnavailable",
)<{ readonly message: string }> {}

const unavailable = (message: string) =>
  new NetworkOptionsUnavailable({ message })

const AnswerSchema = Schema.Struct({
  ok: Schema.Literal(true),
  data: NetworkOptionsViewSchema,
})

const RefusalSchema = Schema.Union([
  Schema.Struct({ data: Schema.Struct({ message: Schema.String }) }),
  Schema.Struct({ message: Schema.String }),
])

const refusalMessage = (payload: unknown) =>
  Schema.decodeUnknownOption(RefusalSchema)(payload).pipe(
    Option.map((refusal) =>
      "data" in refusal ? refusal.data.message : refusal.message,
    ),
    Option.getOrElse(() => NO_ANSWER),
  )

const readView = (
  options: ReadonlyArray<NetworkOptionView>,
): DesktopNetworkOptions => ({ kind: "read", options })

const unavailableView = (message: string): DesktopNetworkOptions => ({
  kind: "unavailable",
  message,
})

type Answer =
  | { readonly kind: "answered"; readonly payload: unknown }
  | { readonly kind: "unauthorized" }

const unsettled = (view: DesktopNetworkOptions) =>
  view.kind === "read" &&
  view.options.some(
    (option) =>
      option.on &&
      (option.state === "starting" || option.state === "needs_you"),
  )

const viewRoute = (computerId: string) =>
  `${NETWORK_OPTIONS_ROUTE}/${encodeURIComponent(computerId)}`

const changeRoute = (optionId: string) => (computerId: string) =>
  `${viewRoute(computerId)}/${encodeURIComponent(optionId)}`

export const makeDesktopNetworkOptions = (dependencies: {
  readonly gateway: Effect.Effect<ThisComputersGateway | null>
  readonly ownerToken: (url: string) => Effect.Effect<string | null>
  readonly fetch: typeof fetch
  readonly logWarn: (message: string, data: { readonly reason: string }) => void
}) =>
  Effect.gen(function* () {
    const permit = yield* Semaphore.make(1)
    const bearerCache = yield* Ref.make<{
      readonly url: string
      readonly token: string
    } | null>(null)
    const listeners = new Set<() => void>()
    let snapshot: DesktopNetworkOptions = { kind: "unread" }
    let following = false

    const publish = (next: DesktopNetworkOptions, always: boolean) =>
      Effect.sync(() => {
        if (!always && JSON.stringify(next) === JSON.stringify(snapshot)) return
        snapshot = next
        for (const listener of listeners) listener()
      })

    const bearer = (url: string, renew: boolean) =>
      Effect.gen(function* () {
        const cached = yield* Ref.get(bearerCache)
        if (!renew && cached !== null && cached.url === url) return cached.token
        const token = yield* dependencies.ownerToken(url)
        if (token === null) return yield* unavailable(NOT_SIGNED_IN)
        yield* Ref.set(bearerCache, { url, token })
        return token
      })

    const send = (input: {
      readonly url: string
      readonly path: string
      readonly token: string
      readonly change: NetworkOptionChange | undefined
    }) =>
      Effect.tryPromise({
        try: async (signal): Promise<Answer> => {
          const response = await dependencies.fetch(
            new URL(input.path, input.url),
            {
              method: input.change === undefined ? "GET" : "POST",
              headers: {
                authorization: `Bearer ${input.token}`,
                ...(input.change === undefined
                  ? {}
                  : { "content-type": "application/json" }),
              },
              body:
                input.change === undefined
                  ? undefined
                  : JSON.stringify(input.change),
              redirect: "error",
              signal,
            },
          )
          if (response.status === 401) return { kind: "unauthorized" }
          const payload: unknown = await response.json().catch(() => null)
          if (!response.ok) throw unavailable(refusalMessage(payload))
          return { kind: "answered", payload }
        },
        catch: (cause) =>
          cause instanceof NetworkOptionsUnavailable
            ? cause
            : unavailable(NO_ANSWER),
      }).pipe(
        Effect.timeout("5 seconds"),
        Effect.mapError((failure) =>
          failure instanceof NetworkOptionsUnavailable
            ? failure
            : unavailable(NO_ANSWER),
        ),
      )

    const ask = (
      route: (computerId: string) => string,
      change: NetworkOptionChange | undefined,
    ) =>
      Effect.gen(function* () {
        const gateway = yield* dependencies.gateway
        if (gateway === null) return yield* unavailable(NOT_RUNNING)
        const request = {
          url: gateway.url,
          path: route(gateway.computerId),
          change,
        }
        const first = yield* send({
          ...request,
          token: yield* bearer(gateway.url, false),
        })
        const answer =
          first.kind === "unauthorized"
            ? yield* send({
                ...request,
                token: yield* bearer(gateway.url, true),
              })
            : first
        if (answer.kind === "unauthorized")
          return yield* unavailable(NOT_SIGNED_IN)
        const decoded = yield* Schema.decodeUnknownEffect(AnswerSchema)(
          answer.payload,
        ).pipe(Effect.mapError(() => unavailable(NO_ANSWER)))
        return readView(decoded.data.options)
      })

    const settle = (
      effect: Effect.Effect<DesktopNetworkOptions, NetworkOptionsUnavailable>,
      always: boolean,
    ): Effect.Effect<DesktopNetworkOptions> =>
      permit
        .withPermits(1)(
          effect.pipe(
            Effect.catchTag("NetworkOptionsUnavailable", (failure) =>
              Effect.succeed(unavailableView(failure.message)),
            ),
            Effect.tap((next) => publish(next, always)),
          ),
        )
        .pipe(
          Effect.tap((next) =>
            unsettled(next) && !following
              ? Effect.sync(() => {
                  following = true
                }).pipe(Effect.andThen(Effect.forkDetach(followUntilSettled)))
              : Effect.void,
          ),
        )

    const read = settle(ask(viewRoute, undefined), false)

    const followUntilSettled: Effect.Effect<void> = Effect.gen(function* () {
      while (listeners.size > 0 && unsettled(snapshot)) {
        yield* Effect.sleep(UNSETTLED_READ_EVERY)
        yield* read
      }
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          following = false
        }),
      ),
    )

    return {
      current: () => snapshot,
      read,
      change: (optionId, change) =>
        settle(
          ask(changeRoute(optionId), change).pipe(
            Effect.catchTag("NetworkOptionsUnavailable", (failure) =>
              Effect.sync(() =>
                dependencies.logWarn(
                  "A network option could not be changed from the menu bar",
                  { reason: failure.message },
                ),
              ).pipe(Effect.andThen(ask(viewRoute, undefined))),
            ),
          ),
          true,
        ),
      subscribe: (listener) => {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      },
    } satisfies DesktopNetworkOptionsService
  })
