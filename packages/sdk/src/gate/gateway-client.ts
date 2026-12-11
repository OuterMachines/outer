import { Effect, Predicate } from "effect"
import type { SdkBoundaryRecord, SdkBoundaryValue } from "./boundary-values.js"
import { createClient } from "./gen/client/client.gen.js"
import type { Client, Config } from "./gen/client/types.gen.js"
import {
  OuterContractUpdateRequired,
  outerContractFetch,
} from "#gate/contract-revision"
import { gatewayErrorOf } from "#gate/gateway-errors"

export type { Config as OuterGatewayClientConfig }

export class OuterGatewayTransportClient {
  readonly transport: Client

  constructor(input: { readonly client: Client }) {
    this.transport = input.client
  }
}

export type CreateOuterGatewayClientConfig = Config & {
  authToken?: string
  resolveAuthToken?: () => string | undefined | Promise<string | undefined>
}

function withRequestInit(
  input: RequestInfo | URL,
  init?: RequestInit,
): Request {
  if (input instanceof Request) {
    return init ? new Request(input, init) : input
  }

  return new Request(input instanceof URL ? input.toString() : input, init)
}

function createDefaultFetch(): typeof fetch {
  return Object.assign(
    (req: RequestInfo | URL, init?: RequestInit) => {
      const request = withRequestInit(req, init)
      // SAFETY: The generated client reads this optional extension on a Request instance.
      const requestWithTimeout = request as Request & { timeout?: boolean }
      requestWithTimeout.timeout = false
      return fetch(request)
    },
    { preconnect: fetch.preconnect },
  )
}

export function createOuterGatewayFetch(input: {
  fetch?: typeof fetch
  authToken?: string
  resolveAuthToken?: CreateOuterGatewayClientConfig["resolveAuthToken"]
}): typeof fetch {
  const fetchImpl = outerContractFetch(input.fetch ?? createDefaultFetch())
  const staticAuthToken = input.authToken?.trim() || undefined

  return Object.assign(
    async (req: RequestInfo | URL, init?: RequestInit) => {
      const resolvedAuthToken =
        (await input.resolveAuthToken?.())?.trim() || staticAuthToken
      if (!resolvedAuthToken) {
        return await fetchImpl(req, init)
      }

      const request = withRequestInit(req, {
        ...init,
        redirect: init?.redirect ?? "error",
        headers: undefined,
      })
      const headers = new Headers(
        init?.headers ?? (req instanceof Request ? req.headers : undefined),
      )
      headers.set("authorization", `Bearer ${resolvedAuthToken}`)
      return await fetchImpl(
        new Request(request, { headers, redirect: init?.redirect ?? "error" }),
      )
    },
    { preconnect: fetchImpl.preconnect },
  )
}

export function createOuterGatewayClient(
  config?: CreateOuterGatewayClientConfig,
) {
  const { authToken, resolveAuthToken, ...rest } = config ?? {}
  // SAFETY: The surrounding guards or construction establish the asserted SDK boundary shape.
  const clientConfig = { ...rest } as Config
  const client = createClient({
    ...clientConfig,
    fetch: createOuterGatewayFetch({
      fetch: clientConfig.fetch,
      authToken,
      resolveAuthToken,
    }),
  })
  return new OuterGatewayTransportClient({ client })
}

export type OuterGatewayInternalJsonRequestInput = {
  client: OuterGatewayTransportClient
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"
  path: string
  authToken?: string
  body?: SdkBoundaryValue
  headers?: Readonly<Record<string, string>>
  query?: SdkBoundaryRecord
  signal?: AbortSignal
}

/**
 * Returns the configured gateway origin used by this authenticated client.
 * Product surfaces use this for public gateway routes that cannot be resolved
 * relative to an Electron or other non-gateway renderer origin.
 */
export function outerGatewayBaseUrl(
  client: OuterGatewayTransportClient,
): string {
  const baseUrl = client.transport.getConfig().baseUrl?.trim()
  if (!baseUrl) {
    throw new Error("Gateway client base URL is unavailable.")
  }
  const url = new URL(baseUrl)
  url.hash = ""
  url.search = ""
  url.pathname = "/"
  return url.toString()
}

function nonEmptyString(value: SdkBoundaryValue): string | undefined {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function isAbortError(value: SdkBoundaryValue): boolean {
  return Predicate.isObject(value) && value.name === "AbortError"
}

function abortErrorFrom(value: SdkBoundaryValue): Error {
  if (value instanceof Error) return value

  const abortMessage = Predicate.isObject(value)
    ? nonEmptyString(value.message)
    : undefined
  const message = abortMessage ?? "Gateway internal request aborted."
  const error = new Error(message, { cause: value })
  error.name = "AbortError"
  return error
}

function gatewayErrorMessage(value: SdkBoundaryValue): string | undefined {
  const direct = nonEmptyString(value)
  if (direct) return direct

  if (value instanceof Error) {
    return nonEmptyString(value.message)
  }

  if (!Predicate.isObject(value)) return undefined

  if (Predicate.isObject(value.data)) {
    const dataMessage = nonEmptyString(value.data.message)
    if (dataMessage) return dataMessage
  }

  const message = nonEmptyString(value.message)
  if (message) return message

  const error = nonEmptyString(value.error)
  if (error) return error

  const reason = nonEmptyString(value.reason)
  if (reason) return reason

  return undefined
}

function throwGatewayInternalRequestError(value: SdkBoundaryValue): never {
  if (isAbortError(value)) {
    throw abortErrorFrom(value)
  }
  if (value instanceof OuterContractUpdateRequired) throw value
  const typed = gatewayErrorOf(value)
  if (typed !== null) throw typed

  const detail = gatewayErrorMessage(value)
  if (detail) {
    throw new Error(detail, { cause: value })
  }

  throw new Error("Gateway internal request failed.", { cause: value })
}

export async function requestOuterGatewayInternalJson(
  input: OuterGatewayInternalJsonRequestInput,
): Promise<SdkBoundaryValue> {
  return await Effect.runPromise(
    Effect.tryPromise({
      try: async () => {
        const authToken = input.authToken?.trim()
        const response = await input.client.transport.request({
          method: input.method,
          url: input.path,
          query: input.query,
          body: input.body,
          parseAs: "json",
          responseStyle: "fields",
          throwOnError: false,
          signal: input.signal,
          headers: {
            ...input.headers,
            ...(authToken
              ? { authorization: `Bearer ${authToken}` }
              : undefined),
            ...(input.body === undefined
              ? undefined
              : { "Content-Type": "application/json" }),
          },
        })

        if ("error" in response && response.error !== undefined) {
          throwGatewayInternalRequestError(response.error)
        }

        return "data" in response ? response.data : undefined
      },
      catch: (cause) =>
        isAbortError(cause)
          ? abortErrorFrom(cause)
          : cause instanceof Error
            ? cause
            : new Error("Gateway internal request failed.", { cause }),
    }),
  )
}
