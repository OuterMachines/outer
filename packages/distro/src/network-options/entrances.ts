import { randomBytes } from "node:crypto"
import { GatewayFrontDoor } from "@outer/gate/http"
import {
  NetworkOptionError,
  type NetworkOptionAddress,
  type NetworkOptionListen,
} from "@outer/services/network-option"
import { Cause, Clock, Effect, Exit, Option, Path, Scope } from "effect"
import type { ComputerCertificate } from "#outer/network-options/certificate"
import { messageFromUnknown } from "#outer/shared/message-from-unknown"

const UNIX_SOCKET_PATH_LIMIT = 103
const RETRY_REFUSED_AFTER_MS = 10_000
const FORWARD_SOCKET_NAME = "front.sock"

type ListenOutcome = {
  readonly served: ReadonlySet<string>
  readonly notes: ReadonlyArray<string>
}

function bareHost(hostname: string) {
  return hostname
    .trim()
    .toLowerCase()
    .replace(/^\[(.*)\]$/u, "$1")
}

function listenKey(listen: NetworkOptionListen) {
  return `${listen.tls ? "https" : "http"}|${bareHost(listen.hostname)}|${listen.port}`
}

function bindLabel(listen: NetworkOptionListen) {
  const host = bareHost(listen.hostname)
  return `${host.includes(":") ? `[${host}]` : host}:${listen.port}`
}

function addressKey(address: NetworkOptionAddress) {
  if (!URL.canParse(address.url)) return undefined
  const url = new URL(address.url)
  const port =
    url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port)
  return `${url.protocol === "https:" ? "https" : "http"}|${bareHost(url.hostname)}|${port}`
}

export function servedAddresses(input: {
  readonly listen: ReadonlyArray<NetworkOptionListen>
  readonly addresses: ReadonlyArray<NetworkOptionAddress>
  readonly served: ReadonlySet<string>
}) {
  const asked = new Set(input.listen.map(listenKey))
  return input.addresses.filter((address) => {
    const key = addressKey(address)
    return key === undefined ? false : !asked.has(key) || input.served.has(key)
  })
}

export const makeListenEntrances = (
  optionId: string,
  certificate: Effect.Effect<ComputerCertificate, NetworkOptionError>,
) =>
  Effect.gen(function* () {
    const door = yield* GatewayFrontDoor
    const open = new Map<string, Scope.Closeable>()
    const refused = new Map<
      string,
      { readonly message: string; readonly at: number }
    >()
    const closeOne = (key: string) =>
      Effect.gen(function* () {
        const held = open.get(key)
        open.delete(key)
        if (held !== undefined) yield* Scope.close(held, Exit.void)
      })
    const closeTogether = (keys: ReadonlyArray<string>) =>
      Effect.forEach(keys, closeOne, {
        concurrency: "unbounded",
        discard: true,
      })
    yield* Effect.addFinalizer(() => closeTogether([...open.keys()]))
    const openOne = (listen: NetworkOptionListen) =>
      Effect.gen(function* () {
        const bind = { hostname: bareHost(listen.hostname), port: listen.port }
        const listener = listen.tls
          ? yield* certificate.pipe(
              Effect.map((held) => ({
                optionId,
                bind,
                scheme: "https" as const,
                tls: { cert: held.certificatePem, key: held.privateKeyPem },
              })),
            )
          : { optionId, bind, scheme: "http" as const }
        const scope = yield* Scope.make()
        yield* door.open(listener).pipe(
          Scope.provide(scope),
          Effect.onError(() => Scope.close(scope, Exit.void)),
        )
        open.set(listenKey(listen), scope)
      })
    const reconcile = (
      listen: ReadonlyArray<NetworkOptionListen>,
    ): Effect.Effect<ListenOutcome> =>
      Effect.gen(function* () {
        const wanted = new Map(listen.map((entry) => [listenKey(entry), entry]))
        yield* closeTogether([...open.keys()].filter((key) => !wanted.has(key)))
        const notes: Array<string> = []
        for (const [key, entry] of wanted) {
          if (open.has(key)) continue
          const held = refused.get(key)
          const now = yield* Clock.currentTimeMillis
          if (held !== undefined && now - held.at < RETRY_REFUSED_AFTER_MS) {
            notes.push(held.message)
            continue
          }
          const outcome = yield* Effect.exit(openOne(entry))
          if (Exit.isSuccess(outcome)) {
            if (refused.delete(key))
              yield* Effect.logInfo(
                `Network option ${optionId} now listens at ${bindLabel(entry)}.`,
              )
            continue
          }
          if (Cause.hasInterruptsOnly(outcome.cause)) {
            return yield* Effect.interrupt
          }
          const failure = Exit.findErrorOption(outcome)
          const message = `Outer could not listen at ${bindLabel(entry)}: ${messageFromUnknown(Option.isSome(failure) ? failure.value : Cause.squash(outcome.cause))}`
          notes.push(message)
          refused.set(key, { message, at: now })
          if (held?.message !== message)
            yield* Effect.logWarning(`Network option ${optionId}: ${message}`)
        }
        for (const key of refused.keys())
          if (!wanted.has(key)) refused.delete(key)
        return { served: new Set(open.keys()), notes }
      })
    return { reconcile }
  })

export const openForwardEntrance = (input: {
  readonly optionId: string
  readonly directory: string
}) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const socket = path.join(input.directory, FORWARD_SOCKET_NAME)
    if (Buffer.byteLength(socket) > UNIX_SOCKET_PATH_LIMIT)
      return yield* new NetworkOptionError({
        code: "configuration",
        message: `The network option's entrance ${socket} is longer than a unix socket path may be.`,
      })
    const token = randomBytes(32).toString("base64url")
    yield* (yield* GatewayFrontDoor)
      .open({
        optionId: input.optionId,
        bind: { unix: socket },
        scheme: "http",
        token,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new NetworkOptionError({
              code: "configuration",
              message: `Outer could not open the network option's entrance: ${messageFromUnknown(cause)}`,
            }),
        ),
      )
    return { socket, token }
  })
