import { randomBytes } from "node:crypto"
import type * as Net from "node:net"
import type {
  NetworkOptionServedPort,
  NetworkOptionServedPortAnswer,
} from "@outer/services/network-option"
import { Clock, Effect, Exit, Option, Scope, Semaphore } from "effect"
import {
  listenServedPort,
  SERVED_PORT_COOKIE_PREFIX,
  type ServedPortAdmission,
  type ServedPortEntrance,
  type ServedPortRequestHead,
} from "#outer/execution-host/served-port-relay"

const SERVED_PORT_TICKET_QUERY = "outer-port-ticket"
const TICKET_LIFETIME_MS = 120_000
const SIGN_IN_LIFETIME_MS = 12 * 3_600_000

export type ServedPortExposed = {
  readonly key: string
  readonly personId: string
  readonly hostPort: number
  readonly web: boolean
  readonly serve: (
    socket: Net.Socket,
    entrance: ServedPortEntrance,
  ) => Effect.Effect<void>
}

type Grant = {
  readonly key: string
  readonly personId: string
  readonly expiresAt: number
}

type OptionServing = {
  readonly host: string | null
  readonly answers: ReadonlyMap<number, NetworkOptionServedPortAnswer>
  readonly encrypted: ReadonlyMap<number, boolean>
  readonly applied: number
}

type LanListener = {
  readonly host: string
  readonly port: number
  readonly scope: Scope.Closeable
}

export type ServedPortReach =
  | { readonly kind: "url"; readonly url: string }
  | { readonly kind: "address"; readonly host: string; readonly port: number }
  | { readonly kind: "none"; readonly reason: string }

export type ServedPortExposureApi = {
  readonly open: (exposed: ServedPortExposed) => Effect.Effect<void>
  readonly close: (key: string) => Effect.Effect<void>
  readonly wanted: Effect.Effect<{
    readonly generation: number
    readonly ports: ReadonlyArray<NetworkOptionServedPort>
  }>
  readonly optionServed: (input: {
    readonly optionId: string
    readonly host: string | null
    readonly generation: number
    readonly ports: ReadonlyArray<NetworkOptionServedPort>
    readonly answers: ReadonlyArray<NetworkOptionServedPortAnswer>
  }) => Effect.Effect<void>
  readonly optionApplied: (optionId: string) => Effect.Effect<number | null>
  readonly optionGone: (optionId: string) => Effect.Effect<void>
  readonly lanHosts: (input: {
    readonly optionId: string
    readonly hosts: ReadonlyArray<string>
  }) => Effect.Effect<void>
  readonly reach: (input: {
    readonly key: string
    readonly personId: string
    readonly optionId: string
    readonly requestHost: string
  }) => Effect.Effect<ServedPortReach>
  readonly plainAddress: (key: string) => Effect.Effect<Option.Option<string>>
  readonly reachElsewhere: (input: {
    readonly key: string
    readonly personId: string
    readonly via: string | null
  }) => Effect.Effect<ServedPortReach>
  readonly tailnetHosts: Effect.Effect<ReadonlyArray<string>>
}

export const servedPortKey = (ref: {
  readonly taskId: string
  readonly placeId: string
  readonly port: number
}) => JSON.stringify([ref.taskId, ref.placeId, ref.port])

const cookieName = (hostPort: number) =>
  `${SERVED_PORT_COOKIE_PREFIX}${String(hostPort)}`

const cookieValue = (head: ServedPortRequestHead, name: string) => {
  for (const [key, value] of head.headers) {
    if (key.toLowerCase() !== "cookie") continue
    for (const part of value.split(";")) {
      const [candidate = "", ...rest] = part.trim().split("=")
      if (candidate.trim() === name) return rest.join("=").trim()
    }
  }
  return undefined
}

const page = (status: number, body: string): ServedPortAdmission => ({
  kind: "answer",
  status,
  headers: [["Content-Type", "text/plain; charset=utf-8"]],
  body,
})

const bareHost = (host: string) =>
  host
    .trim()
    .toLowerCase()
    .replace(/^\[(.*)\]$/u, "$1")

const urlHost = (host: string) => (host.includes(":") ? `[${host}]` : host)

const optionReach = (
  option: OptionServing,
  port: ServedPortExposed,
): ServedPortReach => {
  const answer = option.answers.get(port.hostPort)
  if (answer !== undefined && option.encrypted.get(port.hostPort) !== port.web)
    return {
      kind: "none",
      reason:
        "This computer's tailnet device is still taking the change to this port; try again in a moment.",
    }
  if (option.host === null || answer === undefined || !answer.served)
    return {
      kind: "none",
      reason:
        answer?.reason ??
        "This computer's tailnet device does not serve this port yet; try again in a moment.",
    }
  return port.web
    ? {
        kind: "url",
        url: `https://${urlHost(option.host)}:${String(port.hostPort)}/`,
      }
    : { kind: "address", host: option.host, port: port.hostPort }
}

export const makeServedPortExposure = Effect.gen(function* () {
  const scope = yield* Effect.scope
  const exposed = new Map<string, ServedPortExposed>()
  const tickets = new Map<string, Grant>()
  const signedIn = new Map<string, Grant>()
  const serving = new Map<string, OptionServing>()
  const lanHostsOf = new Map<string, ReadonlySet<string>>()
  const lan = new Map<string, Array<LanListener>>()
  let generation = 0

  const sweep = (now: number) => {
    for (const [secret, grant] of tickets)
      if (grant.expiresAt <= now) tickets.delete(secret)
    for (const [secret, grant] of signedIn)
      if (grant.expiresAt <= now) signedIn.delete(secret)
  }

  const signedInEntrance = (port: ServedPortExposed): ServedPortEntrance => ({
    admit: (head) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        sweep(now)
        const target = URL.canParse(head.target, "http://served.invalid")
          ? new URL(head.target, "http://served.invalid")
          : undefined
        const offered = target?.searchParams.get(SERVED_PORT_TICKET_QUERY)
        if (target !== undefined && offered !== null && offered !== undefined) {
          const ticket = tickets.get(offered)
          tickets.delete(offered)
          if (ticket === undefined || ticket.key !== port.key)
            return page(
              403,
              "This link has expired or was already used. Open the port again from the Outer app.",
            )
          const secret = randomBytes(32).toString("base64url")
          signedIn.set(secret, {
            key: port.key,
            personId: ticket.personId,
            expiresAt: now + SIGN_IN_LIFETIME_MS,
          })
          target.searchParams.delete(SERVED_PORT_TICKET_QUERY)
          return {
            kind: "answer" as const,
            status: 302,
            headers: [
              ["Location", `${target.pathname}${target.search}`],
              [
                "Set-Cookie",
                `${cookieName(port.hostPort)}=${secret}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${String(SIGN_IN_LIFETIME_MS / 1000)}`,
              ],
            ],
            body: "",
          }
        }
        const presented = cookieValue(head, cookieName(port.hostPort))
        const grant =
          presented === undefined ? undefined : signedIn.get(presented)
        if (grant === undefined || grant.key !== port.key)
          return page(
            401,
            "Open this port from the Outer app, where you are signed in: it carries your sign-in here.",
          )
        return { kind: "pass" as const, head }
      }),
  })

  const closeLan = (key: string) =>
    Effect.gen(function* () {
      for (const listener of lan.get(key) ?? [])
        yield* Scope.close(listener.scope, Exit.void)
      lan.delete(key)
    })

  const lanMutex = Semaphore.makeUnsafe(1)

  const reconcileLan = (key: string) =>
    Effect.gen(function* () {
      const port = exposed.get(key)
      const hosts = new Set(
        [...lanHostsOf.values()].flatMap((entry) => [...entry]),
      )
      const held = lan.get(key) ?? []
      const kept: Array<LanListener> = []
      for (const listener of held)
        if (port !== undefined && port.web && hosts.has(listener.host))
          kept.push(listener)
        else yield* Scope.close(listener.scope, Exit.void)
      if (port === undefined || !port.web) {
        lan.delete(key)
        return
      }
      for (const host of hosts) {
        if (exposed.get(key) !== port) break
        if (kept.some((listener) => listener.host === host)) continue
        const listenerScope = yield* Scope.fork(scope)
        const entrance = signedInEntrance(port)
        const listened = yield* listenServedPort({
          hosts: [host],
          port: port.hostPort,
          serve: (socket) => port.serve(socket, entrance),
        }).pipe(
          Effect.catch(() =>
            listenServedPort({
              hosts: [host],
              port: 0,
              serve: (socket) => port.serve(socket, entrance),
            }),
          ),
          Scope.provide(listenerScope),
          Effect.result,
        )
        if (listened._tag === "Failure") {
          yield* Scope.close(listenerScope, Exit.void)
          yield* Effect.logInfo(
            "A Task's web page could not be served on one of this computer's network addresses.",
            {
              host,
              hostPort: port.hostPort,
              message: listened.failure.message,
            },
          )
          continue
        }
        if (exposed.get(key) !== port) {
          yield* Scope.close(listenerScope, Exit.void)
          break
        }
        kept.push({ host, port: listened.success.port, scope: listenerScope })
      }
      if (exposed.get(key) !== port) {
        for (const listener of kept)
          yield* Scope.close(listener.scope, Exit.void)
        lan.delete(key)
        return
      }
      lan.set(key, kept)
    })

  const ticketLink = (input: {
    readonly key: string
    readonly personId: string
    readonly host: string
  }) =>
    Effect.gen(function* () {
      const host = bareHost(input.host)
      const listener = (lan.get(input.key) ?? []).find(
        (candidate) => candidate.host === host,
      )
      if (listener === undefined) return Option.none<string>()
      const now = yield* Clock.currentTimeMillis
      sweep(now)
      const secret = randomBytes(32).toString("base64url")
      tickets.set(secret, {
        key: input.key,
        personId: input.personId,
        expiresAt: now + TICKET_LIFETIME_MS,
      })
      return Option.some(
        `http://${urlHost(host)}:${String(listener.port)}/?${SERVED_PORT_TICKET_QUERY}=${secret}`,
      )
    })

  const api: ServedPortExposureApi = {
    open: (port) =>
      lanMutex.withPermits(1)(
        Effect.gen(function* () {
          exposed.set(port.key, port)
          generation += 1
          yield* reconcileLan(port.key)
        }),
      ),
    close: (key) =>
      lanMutex.withPermits(1)(
        Effect.gen(function* () {
          if (!exposed.delete(key)) return
          generation += 1
          yield* closeLan(key)
          for (const [secret, grant] of signedIn)
            if (grant.key === key) signedIn.delete(secret)
          for (const [secret, grant] of tickets)
            if (grant.key === key) tickets.delete(secret)
        }),
      ),
    wanted: Effect.sync(() => ({
      generation,
      ports: [...exposed.values()].map((port) => ({
        port: port.hostPort,
        tls: port.web,
        target: port.hostPort,
      })),
    })),
    optionServed: (input) =>
      Effect.sync(() => {
        serving.set(input.optionId, {
          host: input.host,
          answers: new Map(
            input.answers.map((answer) => [answer.port, answer]),
          ),
          encrypted: new Map(input.ports.map((port) => [port.port, port.tls])),
          applied: input.generation,
        })
      }),
    optionApplied: (optionId) =>
      Effect.sync(() => serving.get(optionId)?.applied ?? null),
    optionGone: (optionId) =>
      lanMutex.withPermits(1)(
        Effect.gen(function* () {
          serving.delete(optionId)
          if (lanHostsOf.delete(optionId))
            for (const key of exposed.keys()) yield* reconcileLan(key)
        }),
      ),
    lanHosts: (input) =>
      lanMutex.withPermits(1)(
        Effect.gen(function* () {
          const hosts = new Set(input.hosts.map(bareHost))
          const before = lanHostsOf.get(input.optionId)
          if (
            before !== undefined &&
            before.size === hosts.size &&
            [...hosts].every((host) => before.has(host))
          )
            return
          if (hosts.size === 0) lanHostsOf.delete(input.optionId)
          else lanHostsOf.set(input.optionId, hosts)
          for (const key of exposed.keys()) yield* reconcileLan(key)
        }),
      ),
    reach: (input) =>
      Effect.gen(function* () {
        const port = exposed.get(input.key)
        if (port === undefined)
          return {
            kind: "none" as const,
            reason: "This port is not served on this computer.",
          }
        const tailnet = serving.get(input.optionId)
        if (tailnet !== undefined) return optionReach(tailnet, port)
        if (!port.web)
          return {
            kind: "none" as const,
            reason:
              "A port that is not a web page is reached only from your own devices over Tailscale, never on a plain network address.",
          }
        const link = yield* ticketLink({
          key: input.key,
          personId: input.personId,
          host: input.requestHost,
        })
        return Option.isSome(link)
          ? { kind: "url" as const, url: link.value }
          : {
              kind: "none" as const,
              reason:
                "This computer does not serve this page on the address you reached it at.",
            }
      }),
    reachElsewhere: (input) =>
      Effect.gen(function* () {
        const port = exposed.get(input.key)
        if (port === undefined)
          return {
            kind: "none" as const,
            reason: "This port is not served on this computer.",
          }
        let tailnetReason: string | null = null
        for (const option of serving.values()) {
          const reach = optionReach(option, port)
          if (reach.kind !== "none") return reach
          tailnetReason ??= reach.reason
        }
        if (!port.web)
          return {
            kind: "none" as const,
            reason:
              tailnetReason ??
              "A port that is not a web page is reached only from the person's own devices over Tailscale, and Tailscale is not on here.",
          }
        const link =
          input.via === null
            ? Option.none<string>()
            : yield* ticketLink({
                key: input.key,
                personId: input.personId,
                host: input.via,
              })
        if (Option.isSome(link))
          return { kind: "url" as const, url: link.value }
        return {
          kind: "none" as const,
          reason:
            tailnetReason ??
            "This page is served on no address your computer reaches this one at; turn Tailscale on here, or the Network option where your computer reaches this one on your network.",
        }
      }),
    plainAddress: (key) =>
      Effect.sync(() => {
        const port = exposed.get(key)
        if (port === undefined) return Option.none()
        for (const option of serving.values()) {
          const reach = optionReach(option, port)
          if (reach.kind === "url") return Option.some(reach.url)
          if (reach.kind === "address")
            return Option.some(`${urlHost(reach.host)}:${String(reach.port)}`)
        }
        return Option.none()
      }),
    tailnetHosts: Effect.sync(() =>
      [...serving.values()].flatMap((option) =>
        option.host === null ? [] : [option.host],
      ),
    ),
  }
  return api
})
