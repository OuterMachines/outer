import http from "node:http"
import https from "node:https"
import { isIP } from "node:net"
import zlib from "node:zlib"
import type {
  ExecutionDestinationDecision,
  ExecutionDestinationPolicy,
  ExecutionInternalDestinationGrant,
  ExecutionPeerValidation,
} from "@outer/gate/contracts/execution-egress"
import { Context, Data, Effect, Layer, Option } from "effect"
import {
  CellEgressPublicDialer,
  type CellEgressPublicDestination,
  type CellEgressPublicRoute,
  directPublicRoute,
  ExecutionDestinationPolicyService,
} from "#outer/egress/destination-policy"

export type PolicyHttpRequestLimits = {
  readonly requestBytes: number
  readonly responseBytes: number
  readonly durationMilliseconds: number
}

export type PolicyHttpRequest = {
  readonly egressAttemptId: string
  readonly attemptId: string
  readonly cellId: string
  readonly url: string
  readonly method: string
  readonly headers?: Readonly<Record<string, string>>
  /** Host-authority-only credential headers; never populated from a cell/plugin payload. */
  readonly credentialHeaders?: Readonly<Record<string, string>>
  readonly credentialed?: boolean
  readonly body?: Uint8Array
  readonly policy: ExecutionDestinationPolicy
  readonly internalGrant?: ExecutionInternalDestinationGrant | null
  /** Host-authority-only additional TLS trust for the upstream peer; never cell-supplied. */
  readonly upstreamTrust?: {
    readonly certificateAuthorities: ReadonlyArray<string>
  }
  readonly limits: PolicyHttpRequestLimits
  /** Opt in to bounded gzip/deflate/br decompression of responses. */
  readonly allowCompressedResponse?: boolean
  readonly signal?: AbortSignal
  readonly onDecision?: (
    decision: ExecutionDestinationDecision,
  ) => Promise<void>
  readonly onHop?: (hop: PolicyHttpHop) => Promise<void>
}

export type PolicyHttpHop = {
  readonly decision: ExecutionDestinationDecision
  readonly peerValidation: ExecutionPeerValidation
  readonly status: number
  readonly requestBytes: number
  readonly responseBytes: number
  readonly durationMilliseconds: number
}

export type PolicyHttpResponse = {
  readonly status: number
  readonly headers: Readonly<Record<string, string>>
  readonly body: Uint8Array
  readonly finalUrl: string
  readonly decisions: ReadonlyArray<ExecutionDestinationDecision>
  readonly peerValidations: ReadonlyArray<ExecutionPeerValidation>
  readonly hops: ReadonlyArray<PolicyHttpHop>
  readonly observed: {
    readonly requestBytes: number
    readonly responseBytes: number
    readonly durationMilliseconds: number
  }
}

export class PolicyHttpClientError extends Data.TaggedError(
  "PolicyHttpClientError",
)<{
  readonly code:
    | "cancelled"
    | "authority_failed"
    | "content_encoding_denied"
    | "destination_denied"
    | "invalid_request"
    | "limit_exceeded"
    | "peer_refused"
    | "redirect_denied"
    | "transport_failed"
  readonly message: string
  readonly decisions: ReadonlyArray<ExecutionDestinationDecision>
  readonly peerValidations: ReadonlyArray<ExecutionPeerValidation>
  readonly hops?: ReadonlyArray<PolicyHttpHop>
  readonly cause?: unknown
}> {}

type PolicyHttpClientApi = {
  readonly request: (
    input: PolicyHttpRequest,
  ) => Effect.Effect<PolicyHttpResponse, PolicyHttpClientError>
}

export class PolicyHttpClient extends Context.Service<
  PolicyHttpClient,
  PolicyHttpClientApi
>()("@outer/distro/PolicyHttpClient") {}

function clientError(input: {
  readonly code: PolicyHttpClientError["code"]
  readonly message: string
  readonly decisions: ReadonlyArray<ExecutionDestinationDecision>
  readonly peerValidations: ReadonlyArray<ExecutionPeerValidation>
  readonly hops?: ReadonlyArray<PolicyHttpHop>
  readonly cause?: unknown
}) {
  return new PolicyHttpClientError(input)
}

function requestHeaders(headers: Readonly<Record<string, string>> | undefined) {
  const denied = new Set([
    "authorization",
    "connection",
    "content-length",
    "cookie",
    "host",
    "proxy-authorization",
    "proxy-connection",
    "transfer-encoding",
  ])
  const result = new Map<string, string>([
    ["accept", "*/*"],
    ["accept-encoding", "identity"],
  ])
  for (const [name, value] of Object.entries(headers ?? {})) {
    const normalized = name.trim().toLowerCase()
    if (!normalized || denied.has(normalized) || /[\r\n]/u.test(value)) {
      throw new TypeError(`HTTP request header ${name} is forbidden.`)
    }
    result.set(normalized, value)
  }
  return Object.fromEntries(result)
}

function credentialHeaders(
  headers: Readonly<Record<string, string>> | undefined,
) {
  const denied = new Set([
    "connection",
    "content-length",
    "host",
    "proxy-authorization",
    "proxy-connection",
    "transfer-encoding",
  ])
  const result: Record<string, string> = {}
  for (const [name, value] of Object.entries(headers ?? {})) {
    const normalized = name.trim().toLowerCase()
    if (!normalized || denied.has(normalized) || /[\r\n]/u.test(value)) {
      throw new TypeError(
        `Credential HTTP request header ${name} is forbidden.`,
      )
    }
    result[normalized] = value
  }
  return result
}

function responseHeaders(
  headers: http.IncomingHttpHeaders,
  options?: { readonly decoded?: boolean },
): Readonly<Record<string, string>> {
  return Object.fromEntries(
    Object.entries(headers).flatMap(([name, value]) => {
      const lower = name.toLowerCase()
      if (value === undefined || lower === "set-cookie") return []
      if (options?.decoded === true && lower === "content-encoding") return []
      return [[lower, Array.isArray(value) ? value.join(", ") : value]]
    }),
  )
}

function isSupportedContentEncoding(encoding: string): boolean {
  return (
    encoding === "gzip" ||
    encoding === "x-gzip" ||
    encoding === "deflate" ||
    encoding === "br"
  )
}

function decompressBody(
  encoding: string,
  body: Buffer,
  responseBytes: number,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const callback = (error: Error | null, result: Buffer) => {
      if (error !== null) reject(error)
      else resolve(result)
    }
    const options = { maxOutputLength: responseBytes }
    switch (encoding) {
      case "gzip":
      case "x-gzip":
        zlib.gunzip(body, options, callback)
        return
      case "deflate":
        zlib.inflate(body, options, callback)
        return
      case "br":
        zlib.brotliDecompress(body, options, callback)
        return
      default:
        reject(new Error(`Unsupported content encoding "${encoding}".`))
    }
  })
}

function redirectMethod(status: number, method: string) {
  if (status === 303 && method !== "HEAD") return "GET"
  if ((status === 301 || status === 302) && method === "POST") return "GET"
  return method
}

function isRedirect(status: number) {
  return [301, 302, 303, 307, 308].includes(status)
}

function selectedResolvedAddress(decision: ExecutionDestinationDecision) {
  const selected = decision.destination.resolvedAddresses[0]
  if (!selected) throw new Error("Authorized destination resolved no address.")
  return {
    address: selected.address,
  }
}

function requestOne(input: {
  readonly decision: ExecutionDestinationDecision
  readonly url: string
  readonly method: string
  readonly headers: Readonly<Record<string, string>>
  readonly body?: Uint8Array | undefined
  readonly responseBytes: number
  readonly allowCompressedResponse?: boolean | undefined
  readonly timeoutMilliseconds: number
  readonly signal?: AbortSignal
  readonly upstreamTrust?: PolicyHttpRequest["upstreamTrust"]
  readonly validatePeer: (
    address: string | null,
  ) => Promise<ExecutionPeerValidation>
  readonly route: (
    destination: CellEgressPublicDestination,
  ) => CellEgressPublicRoute
}) {
  return new Promise<{
    readonly status: number
    readonly headers: Readonly<Record<string, string>>
    readonly body: Uint8Array
    readonly peerValidation: ExecutionPeerValidation
  }>((resolve, reject) => {
    if (input.signal?.aborted) {
      reject(
        clientError({
          code: "cancelled",
          message: "Host HTTP request was cancelled.",
          decisions: [input.decision],
          peerValidations: [],
        }),
      )
      return
    }
    const parsed = new URL(input.url)
    const selected = selectedResolvedAddress(input.decision)
    let settled = false
    let peerValidation: ExecutionPeerValidation | null = null
    let peerValidationPromise: Promise<ExecutionPeerValidation> | null = null
    const transport = parsed.protocol === "https:" ? https : http
    const port = parsed.port
      ? Number(parsed.port)
      : parsed.protocol === "https:"
        ? 443
        : 80
    const routed = input.route({
      address: selected.address,
      port,
      resolvedFrom: input.decision.destination.hostname,
    })
    if (routed.refused !== undefined) {
      reject(
        clientError({
          code: "destination_denied",
          message: routed.refused,
          decisions: [input.decision],
          peerValidations: [],
        }),
      )
      return
    }
    const request = transport.request(
      {
        protocol: parsed.protocol,
        hostname: routed.host,
        port: routed.port,
        path: `${parsed.pathname}${parsed.search}`,
        method: input.method,
        headers: { ...input.headers, host: parsed.host },
        agent: false,
        ...(parsed.protocol === "https:"
          ? {
              servername: (() => {
                const bareHost = parsed.hostname.replace(/^\[|\]$/gu, "")
                return isIP(bareHost) ? "" : bareHost
              })(),
              ...(input.upstreamTrust
                ? { ca: [...input.upstreamTrust.certificateAuthorities] }
                : {}),
            }
          : {}),
      },
      (response) => {
        response.pause()
        const chunks: Buffer[] = []
        let wireBytes = 0
        const rawEncoding = response.headers["content-encoding"]
          ?.trim()
          .toLowerCase()
        const needsDecode =
          rawEncoding !== undefined &&
          rawEncoding !== "" &&
          rawEncoding !== "identity"
        if (needsDecode && input.allowCompressedResponse !== true) {
          response.destroy(
            clientError({
              code: "content_encoding_denied",
              message: "Compressed host HTTP responses are not accepted.",
              decisions: [input.decision],
              peerValidations: peerValidation ? [peerValidation] : [],
            }),
          )
          return
        }
        if (needsDecode && !isSupportedContentEncoding(rawEncoding)) {
          response.destroy(
            clientError({
              code: "content_encoding_denied",
              message: `Compressed host HTTP response encoding "${rawEncoding}" is not supported.`,
              decisions: [input.decision],
              peerValidations: peerValidation ? [peerValidation] : [],
            }),
          )
          return
        }
        response.on("data", (chunk: Buffer | Uint8Array | string) => {
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
          wireBytes += buffer.byteLength
          if (wireBytes > input.responseBytes) {
            response.destroy(
              clientError({
                code: "limit_exceeded",
                message: "Host HTTP response exceeded its byte ceiling.",
                decisions: [input.decision],
                peerValidations: peerValidation ? [peerValidation] : [],
              }),
            )
            return
          }
          chunks.push(buffer)
        })
        response.on("end", () => {
          if (settled) return
          void (peerValidationPromise ?? Promise.resolve(peerValidation)).then(
            async (validation) => {
              if (settled) return
              if (!validation || validation.outcome !== "accepted") {
                settled = true
                reject(
                  clientError({
                    code: "peer_refused",
                    message: `Connected HTTP peer did not satisfy destination policy${validation ? `: ${validation.reason}` : "."}`,
                    decisions: [input.decision],
                    peerValidations: validation ? [validation] : [],
                  }),
                )
                return
              }
              const rawBody = Buffer.concat(chunks)
              if (!needsDecode) {
                settled = true
                resolve({
                  status: response.statusCode ?? 0,
                  headers: responseHeaders(response.headers),
                  body: rawBody,
                  peerValidation: validation,
                })
                return
              }
              try {
                const body = await decompressBody(
                  rawEncoding,
                  rawBody,
                  input.responseBytes,
                )
                if (settled) return
                settled = true
                resolve({
                  status: response.statusCode ?? 0,
                  headers: responseHeaders(response.headers, { decoded: true }),
                  body,
                  peerValidation: validation,
                })
              } catch (cause) {
                if (settled) return
                settled = true
                const overLimit =
                  cause instanceof Error &&
                  "code" in cause &&
                  cause.code === "ERR_BUFFER_TOO_LARGE"
                reject(
                  clientError({
                    code: overLimit
                      ? "limit_exceeded"
                      : "content_encoding_denied",
                    message: overLimit
                      ? "Host HTTP response exceeded its byte ceiling."
                      : "Compressed host HTTP response could not be decompressed.",
                    decisions: [input.decision],
                    peerValidations: [validation],
                    cause,
                  }),
                )
              }
            },
            (cause) => {
              if (settled) return
              settled = true
              reject(cause)
            },
          )
        })
        response.on("error", (cause) => {
          if (settled) return
          settled = true
          reject(cause)
        })
        void (peerValidationPromise ?? Promise.resolve(null)).then(
          (validation) => {
            if (!validation || validation.outcome !== "accepted") {
              response.destroy(
                clientError({
                  code: "peer_refused",
                  message:
                    "Connected HTTP peer did not satisfy destination policy.",
                  decisions: [input.decision],
                  peerValidations: validation ? [validation] : [],
                }),
              )
              return
            }
            response.resume()
          },
          (cause) =>
            response.destroy(
              cause instanceof Error
                ? cause
                : new Error("Peer validation failed.", { cause }),
            ),
        )
      },
    )
    const abort = () =>
      request.destroy(
        clientError({
          code: "cancelled",
          message: "Host HTTP request was cancelled.",
          decisions: [input.decision],
          peerValidations: peerValidation ? [peerValidation] : [],
        }),
      )
    input.signal?.addEventListener("abort", abort, { once: true })
    const deadline = setTimeout(() => {
      request.destroy(
        clientError({
          code: "limit_exceeded",
          message: "Host HTTP request exceeded its time ceiling.",
          decisions: [input.decision],
          peerValidations: peerValidation ? [peerValidation] : [],
        }),
      )
    }, input.timeoutMilliseconds)
    request.once("close", () => {
      clearTimeout(deadline)
      input.signal?.removeEventListener("abort", abort)
    })
    request.on("error", (cause) => {
      if (settled) return
      settled = true
      reject(cause)
    })
    request.once("socket", (socket) => {
      const authorizeConnectedPeer = () => {
        if (settled || request.destroyed) return
        peerValidationPromise = input.validatePeer(
          routed.observedPeer(socket.remoteAddress ?? null),
        )
        void peerValidationPromise.then(
          (validation) => {
            peerValidation = validation
            if (settled || request.destroyed) return
            if (validation.outcome !== "accepted") {
              request.destroy(
                clientError({
                  code: "peer_refused",
                  message:
                    "Connected HTTP peer did not satisfy destination policy.",
                  decisions: [input.decision],
                  peerValidations: [validation],
                }),
              )
              return
            }
            if (input.body) request.write(input.body)
            request.end()
          },
          (cause) =>
            request.destroy(
              clientError({
                code: "peer_refused",
                message: "Connected HTTP peer validation failed.",
                decisions: [input.decision],
                peerValidations: [],
                cause,
              }),
            ),
        )
      }
      if (parsed.protocol === "https:")
        socket.once("secureConnect", authorizeConnectedPeer)
      else if (socket.connecting) socket.once("connect", authorizeConnectedPeer)
      else authorizeConnectedPeer()
    })
  })
}

export const defaultPolicyHttpClientLayer = Layer.effect(
  PolicyHttpClient,
  Effect.gen(function* () {
    const destinations = yield* ExecutionDestinationPolicyService
    const dialer = yield* Effect.serviceOption(CellEgressPublicDialer)
    const route = Option.isSome(dialer) ? dialer.value.route : directPublicRoute
    return PolicyHttpClient.of({
      request: (input) =>
        Effect.gen(function* () {
          const startedAt = Date.now()
          if (
            !Number.isSafeInteger(input.limits.requestBytes) ||
            !Number.isSafeInteger(input.limits.responseBytes) ||
            !Number.isSafeInteger(input.limits.durationMilliseconds) ||
            input.limits.requestBytes <= 0 ||
            input.limits.responseBytes <= 0 ||
            input.limits.durationMilliseconds <= 0
          ) {
            return yield* Effect.fail(
              clientError({
                code: "invalid_request",
                message: "Host HTTP limits must be positive safe integers.",
                decisions: [],
                peerValidations: [],
              }),
            )
          }
          const body = input.body
          if ((body?.byteLength ?? 0) > input.limits.requestBytes) {
            return yield* Effect.fail(
              clientError({
                code: "limit_exceeded",
                message: "Host HTTP request exceeded its byte ceiling.",
                decisions: [],
                peerValidations: [],
              }),
            )
          }
          const headers = yield* Effect.try({
            try: () => ({
              ...requestHeaders(input.headers),
              ...credentialHeaders(input.credentialHeaders),
            }),
            catch: (cause) =>
              clientError({
                code: "invalid_request",
                message: "Host HTTP request headers are invalid.",
                decisions: [],
                peerValidations: [],
                cause,
              }),
          })
          if (body) headers["content-length"] = String(body.byteLength)
          const decisions: ExecutionDestinationDecision[] = []
          const peerValidations: ExecutionPeerValidation[] = []
          const hops: PolicyHttpHop[] = []
          let totalRequestBytes = 0
          let totalResponseBytes = 0
          let url = input.url
          let method = input.method.trim().toUpperCase()
          let requestBody = body
          let previousRedirectHopId: string | null = null
          for (let redirectCount = 0; ; redirectCount += 1) {
            if (Date.now() - startedAt >= input.limits.durationMilliseconds) {
              return yield* Effect.fail(
                clientError({
                  code: "limit_exceeded",
                  message: "Host HTTP request exceeded its time ceiling.",
                  decisions,
                  peerValidations,
                }),
              )
            }
            const decision: ExecutionDestinationDecision = yield* destinations
              .authorize({
                egressAttemptId: `${input.egressAttemptId}:redirect:${redirectCount}`,
                attemptId: input.attemptId,
                cellId: input.cellId,
                url,
                method,
                policy: input.policy,
                internalGrant: input.internalGrant,
                previousRedirectHopId,
              })
              .pipe(
                Effect.mapError((cause) =>
                  clientError({
                    code: "destination_denied",
                    message: cause.message,
                    decisions,
                    peerValidations,
                    cause,
                  }),
                ),
                Effect.timeoutOrElse({
                  duration: Math.max(
                    1,
                    input.limits.durationMilliseconds -
                      (Date.now() - startedAt),
                  ),
                  orElse: () =>
                    Effect.fail(
                      clientError({
                        code: "limit_exceeded",
                        message:
                          "Host HTTP destination resolution exceeded its time ceiling.",
                        decisions,
                        peerValidations,
                      }),
                    ),
                }),
              )
            decisions.push(decision)
            if (input.onDecision) {
              yield* Effect.tryPromise({
                try: () => input.onDecision!(decision),
                catch: (cause) =>
                  clientError({
                    code: "authority_failed",
                    message:
                      "Host HTTP preconnect authority could not be committed.",
                    decisions,
                    peerValidations,
                    hops,
                    cause,
                  }),
              })
            }
            if (decision.decision !== "allow") {
              return yield* Effect.fail(
                clientError({
                  code: "destination_denied",
                  message: `Host HTTP destination was denied: ${decision.reason}.`,
                  decisions,
                  peerValidations,
                  hops,
                }),
              )
            }
            const remaining = Math.max(
              1,
              input.limits.durationMilliseconds - (Date.now() - startedAt),
            )
            const nextRequestBytes = requestBody?.byteLength ?? 0
            if (
              totalRequestBytes + nextRequestBytes >
              input.limits.requestBytes
            ) {
              return yield* Effect.fail(
                clientError({
                  code: "limit_exceeded",
                  message:
                    "Host HTTP redirect sequence exceeded its request byte ceiling.",
                  decisions,
                  peerValidations,
                  hops,
                }),
              )
            }
            if (totalResponseBytes >= input.limits.responseBytes) {
              return yield* Effect.fail(
                clientError({
                  code: "limit_exceeded",
                  message:
                    "Host HTTP redirect sequence exhausted its response byte ceiling.",
                  decisions,
                  peerValidations,
                  hops,
                }),
              )
            }
            const hopStartedAt = Date.now()
            const response = yield* Effect.tryPromise({
              try: (signal) =>
                requestOne({
                  decision,
                  url,
                  method,
                  headers,
                  body: requestBody,
                  responseBytes: Math.max(
                    1,
                    input.limits.responseBytes - totalResponseBytes,
                  ),
                  allowCompressedResponse: input.allowCompressedResponse,
                  timeoutMilliseconds: remaining,
                  signal: input.signal
                    ? AbortSignal.any([input.signal, signal])
                    : signal,
                  upstreamTrust: input.upstreamTrust,
                  route,
                  validatePeer: (connectedAddress) =>
                    Effect.runPromise(
                      destinations.validatePeer({
                        decision,
                        attemptId: input.attemptId,
                        cellId: input.cellId,
                        connectedAddress,
                        internalGrant: input.internalGrant,
                      }),
                    ),
                }),
              catch: (cause) =>
                cause instanceof PolicyHttpClientError
                  ? clientError({
                      code: cause.code,
                      message: cause.message,
                      decisions,
                      peerValidations: [
                        ...peerValidations,
                        ...cause.peerValidations,
                      ],
                      hops,
                      cause: cause.cause,
                    })
                  : clientError({
                      code: "transport_failed",
                      message: "Host HTTP transport failed.",
                      decisions,
                      peerValidations,
                      hops,
                      cause,
                    }),
            })
            peerValidations.push(response.peerValidation)
            const hop = {
              decision,
              peerValidation: response.peerValidation,
              status: response.status,
              requestBytes: requestBody?.byteLength ?? 0,
              responseBytes: response.body.byteLength,
              durationMilliseconds: Date.now() - hopStartedAt,
            } satisfies PolicyHttpHop
            hops.push(hop)
            totalRequestBytes += hop.requestBytes
            totalResponseBytes += hop.responseBytes
            if (input.onHop) {
              yield* Effect.tryPromise({
                try: () => input.onHop!(hop),
                catch: (cause) =>
                  clientError({
                    code: "authority_failed",
                    message:
                      "Host HTTP transport evidence could not be committed.",
                    decisions,
                    peerValidations,
                    hops,
                    cause,
                  }),
              })
            }
            if (!isRedirect(response.status)) {
              return {
                ...response,
                finalUrl: url,
                decisions,
                peerValidations,
                hops,
                observed: {
                  requestBytes: totalRequestBytes,
                  responseBytes: totalResponseBytes,
                  durationMilliseconds: Date.now() - startedAt,
                },
              }
            }
            if (input.credentialed) {
              return yield* Effect.fail(
                clientError({
                  code: "redirect_denied",
                  message:
                    "Credentialed host HTTP does not forward material across redirects.",
                  decisions,
                  peerValidations,
                  hops,
                }),
              )
            }
            if (redirectCount >= input.policy.redirectLimit) {
              return yield* Effect.fail(
                clientError({
                  code: "redirect_denied",
                  message: "Host HTTP redirect limit was exceeded.",
                  decisions,
                  peerValidations,
                }),
              )
            }
            const location = response.headers.location
            if (!location) {
              return yield* Effect.fail(
                clientError({
                  code: "redirect_denied",
                  message: "Host HTTP redirect omitted its location.",
                  decisions,
                  peerValidations,
                }),
              )
            }
            const nextMethod = redirectMethod(response.status, method)
            if (nextMethod !== method) {
              requestBody = undefined
              delete headers["content-length"]
            }
            method = nextMethod
            previousRedirectHopId = decision.destination.redirectHopId
            url = yield* Effect.try({
              try: () => new URL(location, url).toString(),
              catch: (cause) =>
                clientError({
                  code: "redirect_denied",
                  message: "Host HTTP redirect location is invalid.",
                  decisions,
                  peerValidations,
                  cause,
                }),
            })
          }
        }),
    })
  }),
)

export const policyHttpClientLayer = Layer.unwrap(
  Effect.serviceOption(PolicyHttpClient).pipe(
    Effect.map(
      Option.match({
        onNone: () => defaultPolicyHttpClientLayer,
        onSome: (client) => Layer.succeed(PolicyHttpClient, client),
      }),
    ),
  ),
)
