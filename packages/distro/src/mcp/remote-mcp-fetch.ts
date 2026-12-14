import { requestAddresses } from "#outer/egress/address-fallback"
import https from "node:https"
import { isIP } from "node:net"
import {
  type ExecutionDestinationDecision,
  ExecutionDestinationPolicySchema,
  EXECUTION_EGRESS_SCHEMA_VERSION,
} from "@outer/gate/contracts/execution-egress"
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js"
import { Context, Effect, Layer, Option, Schema } from "effect"
import {
  CellEgressPublicDialer,
  type CellEgressPublicDestination,
  type CellEgressPublicRoute,
  ExecutionDestinationPolicyService,
  directPublicRoute,
} from "#outer/egress/destination-policy"

const REMOTE_MCP_CELL = "gateway-remote-mcp"
const REMOTE_MCP_CONNECT_TIMEOUT_MS = 30_000

export class RemoteMcpFetch extends Context.Service<
  RemoteMcpFetch,
  { readonly fetch: FetchLike }
>()("@outer/distro/RemoteMcpFetch") {}

function refused(message: string) {
  return new TypeError(`The remote MCP server was not reached: ${message}`)
}

function requestHeaders(
  init: RequestInit | undefined,
  url: URL,
  body: Uint8Array | undefined,
) {
  const headers = new Headers(init?.headers)
  headers.set("host", url.host)
  headers.set("accept-encoding", "identity")
  if (body !== undefined) headers.set("content-length", String(body.byteLength))
  return Object.fromEntries(headers.entries())
}

async function requestBody(init: RequestInit | undefined) {
  if (init?.body === undefined || init.body === null) return undefined
  return new Uint8Array(await new Response(init.body).arrayBuffer())
}

function makeRemoteMcpFetch(input: {
  readonly authorize: (
    url: URL,
    method: string,
  ) => Promise<ExecutionDestinationDecision>
  readonly accepted: (
    decision: ExecutionDestinationDecision,
    connectedAddress: string | null,
  ) => Promise<boolean>
  readonly route: (
    destination: CellEgressPublicDestination,
  ) => CellEgressPublicRoute
}): FetchLike {
  return async (target, init) => {
    const url = new URL(target)
    if (url.protocol !== "https:")
      throw refused(`${url.protocol} is not HTTPS.`)
    const method = (init?.method ?? "GET").toUpperCase()
    const decision = await input.authorize(url, method)
    if (
      decision.decision !== "allow" ||
      !decision.destination.resolvedAddresses.length
    )
      throw refused(decision.reason)
    const port = Number(url.port || 443)
    const signal = init?.signal
    signal?.throwIfAborted()
    const body = await requestBody(init)
    const plan = {
      decision,
      signal,
      timeoutMilliseconds: REMOTE_MCP_CONNECT_TIMEOUT_MS,
    }
    return requestAddresses<Response>(plan, (attempt, resolve, reject) => {
      signal?.throwIfAborted()
      const route = input.route({
        address: attempt.address,
        port,
        resolvedFrom: decision.destination.hostname,
      })
      if (route.refused !== undefined) throw refused(route.refused)
      const request = https.request({
        protocol: url.protocol,
        hostname: route.host,
        port: route.port,
        path: `${url.pathname}${url.search}`,
        method,
        headers: requestHeaders(init, url, body),
        agent: false,
        servername: isIP(url.hostname) ? "" : url.hostname,
      })
      const cleanupAbort = () => signal?.removeEventListener("abort", abort)
      const abort = () => request.destroy(signal?.reason ?? refused("aborted"))
      signal?.addEventListener("abort", abort, { once: true })
      const deadline = setTimeout(
        () => request.destroy(refused("the connection timed out.")),
        attempt.timeoutMilliseconds,
      )
      request.once("close", () => {
        clearTimeout(deadline)
        cleanupAbort()
      })
      attempt.watch(request, (cause) => {
        cleanupAbort()
        reject(cause)
      })
      request.once("socket", (socket) => {
        const send = () => {
          if (request.destroyed) return
          void input
            .accepted(
              decision,
              route.observedPeer(socket.remoteAddress ?? null),
            )
            .then(
              (accepted) => {
                if (request.destroyed) return
                if (!accepted) {
                  request.destroy(
                    refused("the connected peer is not the one resolved."),
                  )
                  return
                }
                clearTimeout(deadline)
                request.end(body)
              },
              (cause) => request.destroy(cause),
            )
        }
        socket.once("secureConnect", send)
      })
      request.once("response", (response) => {
        const headers = new Headers()
        for (const [name, value] of Object.entries(response.headers))
          if (value !== undefined)
            headers.set(name, Array.isArray(value) ? value.join(", ") : value)
        const status = response.statusCode ?? 502
        const empty = status === 204 || status === 304 || method === "HEAD"
        if (empty) {
          cleanupAbort()
          response.resume()
        }
        resolve(
          new Response(
            empty
              ? null
              : new ReadableStream<Uint8Array>({
                  start: (controller) => {
                    let ended = false
                    response.on("data", (chunk: Buffer) => {
                      controller.enqueue(new Uint8Array(chunk))
                      if ((controller.desiredSize ?? 0) <= 0) response.pause()
                    })
                    response.once("end", () => {
                      ended = true
                      cleanupAbort()
                      controller.close()
                    })
                    response.once("error", (cause) => {
                      ended = true
                      cleanupAbort()
                      controller.error(cause)
                    })
                    response.once("close", () => {
                      cleanupAbort()
                      if (!ended) {
                        ended = true
                        controller.error(
                          refused("the remote MCP response closed early."),
                        )
                      }
                    })
                  },
                  pull: () => {
                    response.resume()
                  },
                  cancel: () => {
                    cleanupAbort()
                    response.destroy()
                  },
                }),
            { status, statusText: response.statusMessage ?? "", headers },
          ),
        )
      })
    })
  }
}

export const remoteMcpFetchLayer = Layer.effect(
  RemoteMcpFetch,
  Effect.gen(function* () {
    const destinations = yield* ExecutionDestinationPolicyService
    const dialer = yield* Effect.serviceOption(CellEgressPublicDialer)
    let sequence = 0
    return RemoteMcpFetch.of({
      fetch: makeRemoteMcpFetch({
        authorize: (url, method) => {
          sequence += 1
          return Effect.runPromise(
            destinations.authorize({
              egressAttemptId: `remote-mcp:${sequence}`,
              attemptId: REMOTE_MCP_CELL,
              cellId: REMOTE_MCP_CELL,
              url: url.toString(),
              method,
              policy: Schema.decodeUnknownSync(
                ExecutionDestinationPolicySchema,
              )({
                schemaVersion: EXECUTION_EGRESS_SCHEMA_VERSION,
                policyId: "destination-policy:gateway-remote-mcp",
                version: 1,
                publicDestinations: "allow",
                allowedSchemes: ["https"],
                allowedPorts: [Number(url.port || 443)],
                controlPlaneHostnames: [],
                mixedAddressSets: "deny",
                redirectLimit: 0,
              }),
              internalGrant: null,
            }),
          )
        },
        accepted: (decision, connectedAddress) =>
          Effect.runPromise(
            destinations
              .validatePeer({
                decision,
                attemptId: REMOTE_MCP_CELL,
                cellId: REMOTE_MCP_CELL,
                connectedAddress,
              })
              .pipe(
                Effect.map((validation) => validation.outcome === "accepted"),
              ),
          ),
        route: Option.isSome(dialer) ? dialer.value.route : directPublicRoute,
      }),
    })
  }),
)
