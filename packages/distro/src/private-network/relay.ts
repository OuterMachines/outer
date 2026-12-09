import http, { type IncomingMessage, type ServerResponse } from "node:http"
import tls from "node:tls"
import net from "node:net"
import { type Duplex, Readable } from "node:stream"
import { privateNetworkCanonicalHost } from "@outer/gate/contracts/private-network"
import { Effect, Exit, Option } from "effect"
import type { ReceiptDraft, Target } from "#outer/egress/cell-egress-broker"
import {
  egressCallMeter,
  egressResponse,
  type EgressResponseEnding,
  egressTunnel,
  type EgressTunnelEnding,
} from "@outermachines/visor/swap/egress-stream"
import type { PrivateNetworkSession } from "#outer/private-network/service"

const dropped = new Set([
  "connection",
  "keep-alive",
  "proxy-authorization",
  "proxy-authenticate",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
])

const headersFor = (headers: IncomingMessage["headers"]) => {
  const names = new Set([
    ...dropped,
    ...(headers.connection ?? "")
      .toLowerCase()
      .split(",")
      .map((name) => name.trim()),
  ])
  return Object.fromEntries(
    Object.entries(headers).filter(
      ([name, value]) => value !== undefined && !names.has(name.toLowerCase()),
    ),
  )
}

const destinationOf = (target: Target) =>
  `${target.hostname.includes(":") ? `[${target.hostname}]` : target.hostname}:${target.port}`

const refusalBody = (reason: string, message: string) =>
  Buffer.from(JSON.stringify({ refusal: reason, data: { message } }), "utf8")

const tunnelRefusal = {
  closed: null,
  limit: "launch_bytes_exceeded",
  reflection: "upstream_credential_reflection_refused",
  client_failed: "private_client_closed",
  upstream_failed: "private_transport_failed",
} satisfies Record<EgressTunnelEnding, string | null>

const responseRefusal = {
  complete: null,
  limit: "launch_bytes_exceeded",
  reflection: "upstream_credential_reflection_refused",
  upstream_failed: "private_transport_failed",
} satisfies Record<EgressResponseEnding, string | null>

const routeRefusalStatus = (code: string) =>
  code === "transport"
    ? { status: 502, text: "Bad Gateway" }
    : { status: 403, text: "Private Destination Refused" }

export const privateNetworkRelay = (input: {
  readonly session: PrivateNetworkSession
  readonly reserve: () => boolean
  readonly release: () => void
  readonly account: (bytes: number) => boolean
  readonly record: (receipt: ReceiptDraft) => void
  readonly controlPlaneHostnames: ReadonlyArray<string>
}) => {
  const controlPlaneHosts = new Set(
    input.controlPlaneHostnames.map(privateNetworkCanonicalHost),
  )
  const route = async (target: Target) => {
    let reserved = false
    const selected = await Effect.runPromise(
      input.session
        .route(target.hostname, target.port, () => {
          if (
            controlPlaneHosts.has(privateNetworkCanonicalHost(target.hostname))
          )
            return false
          reserved = input.reserve()
          return reserved
        })
        .pipe(
          Effect.onExit((exit) =>
            Effect.sync(() => {
              if (reserved && Exit.isFailure(exit)) input.release()
            }),
          ),
          Effect.result,
        ),
    )
    return selected
  }

  return {
    connect: (
      socket: Duplex,
      head: Buffer,
      target: Target,
      startedAt: number,
    ) =>
      Effect.tryPromise({
        try: async () => {
          const selected = await route(target)
          if (selected._tag === "Success" && Option.isNone(selected.success))
            return false
          const base = {
            destination: { ...target, scheme: "tcp" as const },
            startedAt,
            method: "CONNECT",
          }
          const reject = (code: string, message: string) => {
            const reason = `private_${code}`
            const answered = routeRefusalStatus(code)
            const body = refusalBody(
              reason,
              `The private network refused ${destinationOf(target)}: ${message}`,
            )
            socket.end(
              Buffer.concat([
                Buffer.from(
                  `HTTP/1.1 ${answered.status} ${answered.text}\r\nX-Outer-Broker-Refusal: ${reason}\r\nContent-Type: application/json\r\nContent-Length: ${body.byteLength}\r\nConnection: close\r\n\r\n`,
                  "utf8",
                ),
                body,
              ]),
            )
            input.record({
              ...base,
              outcome: "destination_refused",
              refusalReason: reason,
            })
            return true
          }
          if (selected._tag === "Failure")
            return reject(selected.failure.code, selected.failure.message)
          if (Option.isNone(selected.success)) return false
          const upstream = selected.success.value
          if (socket.destroyed) {
            input.release()
            upstream.destroy()
            return reject(
              "connection_limit",
              "The connection closed before the tunnel opened.",
            )
          }
          const meter = egressCallMeter({ account: input.account })
          socket.write("HTTP/1.1 200 Connection Established\r\n\r\n")
          egressTunnel({
            client: socket,
            upstream,
            opening: head,
            meter,
            finish: (ending) => {
              const reason = tunnelRefusal[ending]
              input.release()
              input.record({
                ...base,
                requestBytes: meter.requestBytes(),
                responseBytes: meter.responseBytes(),
                outcome:
                  reason === null ? "tunnel_observed" : "transport_failed",
                refusalReason: reason,
              })
            },
          })
          return true
        },
        catch: () => new Error("Private tunnel failed."),
      }),
    forward: (
      request: IncomingMessage,
      response: ServerResponse,
      target: Target,
      url: URL,
      startedAt: number,
      redactedPath: string,
      credential?: {
        readonly headers: Readonly<Record<string, string>>
        readonly secrets: ReadonlyArray<string>
      },
      body?: Buffer,
    ) =>
      Effect.tryPromise({
        try: async () => {
          const selected = await route(target)
          if (selected._tag === "Success" && Option.isNone(selected.success))
            return false
          const base = {
            destination: target,
            method: request.method ?? "GET",
            startedAt,
            redactedPath,
          }
          const answer = (status: number, reason: string, message: string) => {
            const body = refusalBody(
              reason,
              `The private network refused ${destinationOf(target)}: ${message}`,
            )
            response.writeHead(status, {
              "x-outer-broker-refusal": reason,
              "content-type": "application/json",
              "content-length": String(body.byteLength),
              connection: "close",
            })
            response.end(body)
          }
          if (selected._tag === "Failure") {
            const reason = `private_${selected.failure.code}`
            request.resume()
            answer(
              routeRefusalStatus(selected.failure.code).status,
              reason,
              selected.failure.message,
            )
            input.record({
              ...base,
              outcome: "destination_refused",
              refusalReason: reason,
            })
            return true
          }
          if (Option.isNone(selected.success)) return false
          const raw = selected.success.value
          if (response.destroyed) {
            input.release()
            raw.destroy()
            request.resume()
            answer(
              429,
              "private_connection_limit",
              "The connection closed before the request was sent.",
            )
            input.record({
              ...base,
              outcome: "limit_exceeded",
              refusalReason: "private_connection_limit",
            })
            return true
          }
          const hostname = privateNetworkCanonicalHost(target.hostname)
          const stream =
            target.scheme === "https"
              ? tls.connect({
                  socket: raw,
                  host: hostname,
                  servername: net.isIP(hostname) === 0 ? hostname : "",
                })
              : raw
          const agent = new http.Agent({ keepAlive: false })
          agent.createConnection = () => stream
          const upstream = http.request({
            hostname: target.hostname,
            port: target.port,
            path: `${url.pathname}${url.search}`,
            method: request.method,
            headers: {
              ...headersFor(request.headers),
              host: url.host,
              ...credential?.headers,
            },
            agent,
          })
          const meter = egressCallMeter({ account: input.account })
          let finished = false
          const finish = (reason: string | null, httpStatus?: number) => {
            if (finished) return
            finished = true
            input.release()
            input.record({
              ...base,
              requestBytes: meter.requestBytes(),
              responseBytes: meter.responseBytes(),
              httpStatus: httpStatus ?? null,
              outcome: reason === null ? "http_observed" : "transport_failed",
              refusalReason: reason,
            })
            upstream.destroy()
            raw.destroy()
            agent.destroy()
            if (reason !== null) {
              if (!response.headersSent)
                answer(
                  502,
                  reason,
                  reason === "private_transport_timeout"
                    ? "The service did not answer in 30 seconds."
                    : reason === "launch_bytes_exceeded"
                      ? "The launch's byte limit was reached."
                      : reason === "upstream_credential_reflection_refused"
                        ? "The service answered with the credential it was sent."
                        : "The connection to the service failed.",
                )
              else response.destroy()
            }
          }
          stream.on("error", () => finish("private_transport_failed"))
          upstream.on("error", () => finish("private_transport_failed"))
          upstream.setTimeout(30_000, () => finish("private_transport_timeout"))
          response.once("close", () =>
            finish(finished ? null : "private_client_closed"),
          )
          request.once("error", () => finish("private_client_closed"))
          const source = body === undefined ? request : Readable.from([body])
          source.on("data", (bytes: Buffer) => {
            if (!meter.sent(bytes)) finish("launch_bytes_exceeded")
          })
          upstream.once("response", (received) => {
            const status = received.statusCode ?? 502
            egressResponse({
              upstream: received,
              response,
              status,
              headers: headersFor(received.headers),
              meter,
              ...(credential === undefined
                ? {}
                : { credential: { secrets: credential.secrets } }),
              finish: (ending) =>
                finish(
                  responseRefusal[ending],
                  ending === "complete" ? status : undefined,
                ),
            })
          })
          source.pipe(upstream)
          return true
        },
        catch: () => new Error("Private HTTP relay failed."),
      }),
  }
}
