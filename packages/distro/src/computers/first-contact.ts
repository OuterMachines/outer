import { createHash } from "node:crypto"
import { connect as netConnect } from "node:net"
import { connect, type TLSSocket } from "node:tls"
import { COMPUTER_TLS_SERVER_NAME } from "@outer/gate/contracts/computer-addresses"
import { parseDevicePairingLink } from "@outer/gate/contracts/device-pairing"
import { Effect, Option } from "effect"
import { pem } from "#outer/crypto/x509"
import type { PeerRoute, PeerTls } from "#outer/fleet/peer-dial"

const HANDSHAKE_WITHIN_MS = 5_000
const HTTPS_DEFAULT_PORT = 443
const CERTIFICATE_PIN = /^[a-f0-9]{64}$/u

export type FirstContactTarget = {
  readonly url: string
  readonly tls: PeerTls | undefined
}

type FirstContactCandidate =
  | { readonly kind: "plain"; readonly url: string }
  | { readonly kind: "pinned"; readonly url: string; readonly pin: string }

export function firstContactCandidates(
  address: string,
  typed: (address: string) => string,
): ReadonlyArray<FirstContactCandidate> {
  const linked = parseDevicePairingLink(address.trim())
  if (linked === undefined) {
    const url = typed(address)
    const pin = URL.canParse(url) ? new URL(url).searchParams.get("pin") : null
    return url.startsWith("https:") && pin !== null && CERTIFICATE_PIN.test(pin)
      ? [{ kind: "pinned", url: new URL(url).origin, pin }]
      : [{ kind: "plain", url }]
  }
  const origins =
    linked.gateways.length === 0 ? [linked.origin] : linked.gateways
  const pin = linked.pin
  if (pin === null) return origins.map((url) => ({ kind: "plain", url }))
  return origins
    .filter((url) => url.startsWith("https:"))
    .map((url) => ({ kind: "pinned", url, pin }))
}

type Served =
  | { readonly kind: "unconnected" }
  | { readonly kind: "unfinished" }
  | { readonly kind: "served"; readonly der: Buffer }

const TUNNEL_HEAD_LIMIT = 16 * 1024
const TUNNEL_OPENED = /^HTTP\/1\.[01] 200 /u
const PROXY_DEFAULT_PORT = 80

const servedCertificate = (origin: string, route: PeerRoute) =>
  Effect.callback<Served>((resume) => {
    const url = new URL(origin)
    const port = Number(url.port === "" ? HTTPS_DEFAULT_PORT : url.port)
    const proxy = route.proxy
    const proxyUrl = proxy === undefined ? null : new URL(proxy.url)
    const raw =
      proxyUrl === null
        ? netConnect(port, url.hostname.replace(/^\[|\]$/gu, ""))
        : netConnect(
            Number(proxyUrl.port === "" ? PROXY_DEFAULT_PORT : proxyUrl.port),
            proxyUrl.hostname.replace(/^\[|\]$/gu, ""),
          )
    let secure: TLSSocket | null = null
    const settle = (served: Served) => {
      clearTimeout(timer)
      secure?.destroy()
      raw.destroy()
      resume(Effect.succeed(served))
    }
    const timer = setTimeout(
      () => settle({ kind: secure === null ? "unconnected" : "unfinished" }),
      HANDSHAKE_WITHIN_MS,
    )
    const upgrade = () => {
      const upgraded = connect({
        socket: raw,
        servername: COMPUTER_TLS_SERVER_NAME,
        rejectUnauthorized: false,
      })
      secure = upgraded
      upgraded.once("secureConnect", () => {
        const der = upgraded.getPeerCertificate().raw
        if (!Buffer.isBuffer(der) || der.length === 0)
          settle({ kind: "unfinished" })
        else settle({ kind: "served", der })
      })
      upgraded.once("error", () => settle({ kind: "unfinished" }))
    }
    raw.once("error", () =>
      settle({ kind: secure === null ? "unconnected" : "unfinished" }),
    )
    raw.once("connect", () => {
      if (proxy === undefined) {
        upgrade()
        return
      }
      const chunks: Array<Buffer> = []
      const head = (chunk: Buffer) => {
        chunks.push(chunk)
        const received = Buffer.concat(chunks)
        const end = received.indexOf("\r\n\r\n")
        if (end < 0) {
          if (received.length > TUNNEL_HEAD_LIMIT)
            settle({ kind: "unconnected" })
          return
        }
        raw.off("data", head)
        if (!TUNNEL_OPENED.test(received.subarray(0, end).toString("latin1"))) {
          settle({ kind: "unconnected" })
          return
        }
        const rest = received.subarray(end + 4)
        if (rest.length > 0) raw.unshift(rest)
        upgrade()
      }
      raw.on("data", head)
      const authority = `${url.hostname}:${port}`
      const headers = Object.entries(proxy.headers)
        .map(([name, value]) => `${name}: ${value}\r\n`)
        .join("")
      raw.write(
        `CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n${headers}\r\n`,
      )
    })
    return Effect.sync(() => {
      clearTimeout(timer)
      secure?.destroy()
      raw.destroy()
    })
  })

const servedThrough = (
  origin: string,
  routes: ReadonlyArray<PeerRoute>,
): Effect.Effect<Option.Option<Buffer>> =>
  Effect.gen(function* () {
    for (const route of routes) {
      const served = yield* servedCertificate(origin, route)
      if (served.kind === "served") return Option.some(served.der)
      if (served.kind === "unfinished") return Option.none()
    }
    return Option.none()
  })

type FirstContactResolution =
  | { readonly kind: "target"; readonly target: FirstContactTarget }
  | { readonly kind: "unreachable"; readonly reason: string }

export const resolveFirstContact = (
  candidate: FirstContactCandidate,
  routes: ReadonlyArray<PeerRoute>,
): Effect.Effect<FirstContactResolution> =>
  candidate.kind === "plain"
    ? Effect.succeed({
        kind: "target",
        target: { url: candidate.url, tls: undefined },
      })
    : Effect.map(servedThrough(candidate.url, routes), (served) =>
        Option.match(served, {
          onNone: () => ({
            kind: "unreachable" as const,
            reason: "did not finish an encrypted connection",
          }),
          onSome: (der) =>
            createHash("sha256").update(der).digest("hex") === candidate.pin
              ? {
                  kind: "target" as const,
                  target: {
                    url: candidate.url,
                    tls: {
                      ca: pem("CERTIFICATE", der),
                      serverName: COMPUTER_TLS_SERVER_NAME,
                    },
                  },
                }
              : {
                  kind: "target" as const,
                  target: { url: candidate.url, tls: undefined },
                },
        }),
      )
