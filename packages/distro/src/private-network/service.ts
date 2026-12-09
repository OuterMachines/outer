import type { Duplex } from "node:stream"
import {
  privateNetworkCanonicalHost,
  privateNetworkHostMatches,
  type PrivateNetworkConfiguration,
} from "@outer/gate/contracts/private-network"
import {
  PrivateNetworkError,
  type PrivateNetworkConnection,
} from "@outer/services/private-network"
import {
  Context,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Redacted,
  Scope,
  Semaphore,
  Stream,
} from "effect"
import { PasswordVault } from "#outer/passwords/vault-service"
import {
  PrivateNetworkSources,
  type PrivateNetworkSource,
} from "#outer/private-network/sources"
import { PrivateNetworkAudit } from "#outer/private-network/audit"

export type PrivateNetworkSession = {
  readonly route: (
    hostname: string,
    port: number,
    reserve?: () => boolean,
  ) => Effect.Effect<Option.Option<Duplex>, PrivateNetworkError>
  readonly close: Effect.Effect<void>
}

export class PrivateNetworks extends Context.Service<
  PrivateNetworks,
  {
    readonly destinations: (
      spaceId: string,
    ) => Effect.Effect<
      PrivateNetworkConfiguration["allowedDestinations"] | null,
      PrivateNetworkError
    >
    readonly attach: (input: {
      readonly taskId: string
      readonly spaceId: string
      readonly placeId: string
    }) => Effect.Effect<PrivateNetworkSession, never, Scope.Scope>
  }
>()("@outer/distro/PrivateNetworks") {}

const disconnected = () =>
  new PrivateNetworkError({
    code: "disconnected",
    message: "The Space's private connection is disconnected.",
  })

export const privateNetworksLayer = Layer.effect(
  PrivateNetworks,
  Effect.gen(function* () {
    const sources = yield* PrivateNetworkSources
    const vault = yield* PasswordVault
    const audit = yield* PrivateNetworkAudit
    return PrivateNetworks.of({
      destinations: (spaceId) =>
        sources
          .current(spaceId)
          .pipe(
            Effect.map(
              (source) => source?.configuration.allowedDestinations ?? null,
            ),
          ),
      attach: (input) =>
        Effect.gen(function* () {
          const lock = yield* Semaphore.make(1)
          const streams = new Set<Duplex>()
          const claimed = new Set<string>()
          let held: {
            readonly source: PrivateNetworkSource
            readonly scope: Scope.Closeable
            readonly connection: PrivateNetworkConnection
            readonly identity: string
          } | null = null
          let enrolling: {
            readonly source: PrivateNetworkSource
            readonly scope: Scope.Closeable
          } | null = null
          let closed = false
          const release = Effect.gen(function* () {
            for (const stream of streams) stream.destroy()
            streams.clear()
            const previous = held
            const pending = enrolling
            held = null
            enrolling = null
            if (pending !== null) yield* Scope.close(pending.scope, Exit.void)
            if (previous !== null) {
              yield* Scope.close(previous.scope, Exit.void)
              yield* audit
                .record(input.taskId, {
                  spaceId: input.spaceId,
                  placeId: input.placeId,
                  pluginId: previous.source.pluginId,
                  identity: previous.identity,
                  state: "disconnected",
                })
                .pipe(
                  Effect.catch(() =>
                    Effect.logWarning(
                      "Private connection cleanup could not be recorded.",
                    ),
                  ),
                )
            }
          })
          const current = Effect.gen(function* () {
            const source = yield* sources
              .current(input.spaceId)
              .pipe(Effect.onError(() => release))
            for (const destination of source?.configuration
              .allowedDestinations ?? [])
              claimed.add(destination.host)
            if (
              (held !== null && held.source.revision !== source?.revision) ||
              (enrolling !== null &&
                enrolling.source.revision !== source?.revision)
            )
              yield* release
            return source
          })
          const close = Effect.gen(function* () {
            closed = true
            yield* release
          })
          yield* Effect.addFinalizer(() => close)
          const attachScope = yield* Effect.scope
          const check = current.pipe(Effect.catch(() => release))
          yield* Effect.gen(function* () {
            const changes = yield* sources.changes(input.spaceId)
            yield* check
            yield* changes.pipe(Stream.runForEach(() => check))
          }).pipe(Effect.scoped, Effect.forkScoped)
          const watchHeld = (active: NonNullable<typeof held>) =>
            active.connection.changes.pipe(
              Stream.takeUntil((status) => status.state !== "connected"),
              Stream.runDrain,
              Effect.ignore,
              Effect.andThen(
                Effect.suspend(() =>
                  held === active ? release : Effect.void,
                ).pipe(Effect.forkIn(attachScope)),
              ),
              Effect.forkIn(active.scope),
            )
          return {
            close,
            route: (hostname, port, reserve) =>
              lock.withPermit(
                Effect.gen(function* () {
                  if (closed) return yield* Effect.fail(disconnected())
                  const source = yield* current
                  const matches = (host: string) =>
                    privateNetworkHostMatches(host, hostname.toLowerCase())
                  const destinations =
                    source?.configuration.allowedDestinations.filter(
                      (destination) => matches(destination.host),
                    ) ?? []
                  if (destinations.length === 0) {
                    if ([...claimed].some(matches))
                      return yield* Effect.fail(disconnected())
                    return Option.none<Duplex>()
                  }
                  if (source === null) return yield* Effect.fail(disconnected())
                  if (
                    !destinations.some((destination) =>
                      destination.ports.includes(port),
                    )
                  )
                    return yield* Effect.fail(
                      new PrivateNetworkError({
                        code: "destination",
                        message:
                          "This port is not allowed by the Space's private connection.",
                      }),
                    )
                  if (reserve !== undefined && !reserve())
                    return yield* Effect.fail(
                      new PrivateNetworkError({
                        code: "destination",
                        message: "The private connection limit was reached.",
                      }),
                    )
                  if (held === null) {
                    const scope = yield* Scope.make()
                    const pending = { source, scope }
                    enrolling = pending
                    const connection = yield* vault
                      .use({
                        taskId: input.taskId,
                        useId: `private-network:${input.placeId}:${source.revision}`,
                        ...source.configuration.credential,
                        purpose: "enroll",
                        use: (entry, credential) =>
                          Effect.gen(function* () {
                            if (
                              entry.site !==
                                source.configuration.credential.site ||
                              entry.kind !== "token"
                            )
                              return yield* Effect.fail(
                                new PrivateNetworkError({
                                  code: "credential",
                                  message:
                                    "Private enrollment requires the selected Space token.",
                                }),
                              )
                            const adapter = yield* source.load
                            return yield* adapter.open({
                              placeId: input.placeId,
                              options: source.options,
                              credential: {
                                reveal: () => Redacted.value(credential),
                              },
                              spawn: source.spawn,
                            })
                          }),
                      })
                      .pipe(
                        Scope.provide(scope),
                        Effect.forkIn(scope),
                        Effect.flatMap(Fiber.join),
                        Effect.mapError(
                          () =>
                            new PrivateNetworkError({
                              code: "credential",
                              message:
                                "Private network enrollment failed. Check its Space token and connector installation.",
                            }),
                        ),
                        Effect.onError(() => release),
                      )
                    const status = yield* connection.status.pipe(
                      Effect.onError(() => release),
                    )
                    if (
                      closed ||
                      enrolling !== pending ||
                      status.state !== "connected"
                    ) {
                      yield* Scope.close(scope, Exit.void)
                      return yield* Effect.fail(disconnected())
                    }
                    enrolling = null
                    held = {
                      source,
                      scope,
                      connection,
                      identity: status.identity,
                    }
                    yield* watchHeld(held)
                    yield* audit
                      .record(input.taskId, {
                        spaceId: input.spaceId,
                        placeId: input.placeId,
                        pluginId: source.pluginId,
                        identity: status.identity,
                        state: "connected",
                      })
                      .pipe(Effect.onError(() => release))
                  }
                  const active = held
                  const connection = active.connection
                  const status = yield* connection.status.pipe(
                    Effect.onError(() => release),
                  )
                  if (status.state !== "connected") {
                    yield* release
                    return yield* Effect.fail(disconnected())
                  }
                  const stream = yield* connection.dial(
                    privateNetworkCanonicalHost(hostname),
                    port,
                  )
                  if (closed || held !== active) {
                    stream.destroy()
                    return yield* Effect.fail(disconnected())
                  }
                  streams.add(stream)
                  stream.once("close", () => streams.delete(stream))
                  return Option.some(stream)
                }),
              ),
          }
        }),
    })
  }),
)
