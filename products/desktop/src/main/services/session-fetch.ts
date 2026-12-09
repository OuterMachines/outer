import {
  type AuthInfo,
  session as electronSession,
  net,
  type Session,
} from "electron"
import type { ProxyLogin } from "@main/services/network-option-routes"

let outerSession: () => Session | null = () => null
let routedThroughProxy: (url: string) => Promise<boolean> = async () => false
let proxyLogin: (authInfo: AuthInfo) => ProxyLogin | undefined = () => undefined

export const useOuterSession = (provide: () => Session) => {
  outerSession = provide
}

export const useProxyRoutes = (input: {
  readonly routed: (url: string) => Promise<boolean>
  readonly login: (authInfo: AuthInfo) => ProxyLogin | undefined
}) => {
  routedThroughProxy = input.routed
  proxyLogin = input.login
}

const EMPTY_STATUSES = new Set([101, 204, 205, 304])

const abortReason = (signal: AbortSignal) =>
  signal.reason ?? new DOMException("The operation was aborted.", "AbortError")

const fetchAnsweringProxy = (
  session: Session,
  input: RequestInfo | URL,
  init: RequestInit | undefined,
) =>
  new Promise<Response>((resolve, reject) => {
    const request = new Request(input, init)
    if (request.signal.aborted) {
      reject(abortReason(request.signal))
      return
    }
    const origin = request.headers.get("origin") ?? undefined
    const loader = net.request({
      session,
      method: request.method,
      url: request.url,
      ...(origin === undefined ? {} : { origin }),
      credentials:
        request.credentials === "same-origin" && origin === undefined
          ? "include"
          : request.credentials,
      cache: request.cache,
      redirect: request.redirect,
    })
    for (const [name, value] of request.headers) loader.setHeader(name, value)
    loader.on("login", (authInfo, callback) => {
      const answer = proxyLogin(authInfo)
      if (answer === undefined) callback()
      else callback(answer.username, answer.password)
    })
    loader.on("response", (response) => {
      const headers = new Headers()
      for (const [name, value] of Object.entries(response.headers))
        headers.set(name, Array.isArray(value) ? value.join(", ") : value)
      const empty =
        EMPTY_STATUSES.has(response.statusCode) || request.method === "HEAD"
      const body = empty
        ? null
        : new ReadableStream<Uint8Array>({
            start(controller) {
              response.on("data", (chunk) =>
                controller.enqueue(new Uint8Array(chunk)),
              )
              response.on("end", () => controller.close())
              response.on("error", (error) => controller.error(error))
            },
          })
      resolve(
        new Response(body, {
          headers,
          status: response.statusCode,
          statusText: response.statusMessage,
        }),
      )
    })
    loader.on("error", reject)
    request.signal.addEventListener(
      "abort",
      () => {
        reject(abortReason(request.signal))
        loader.abort()
      },
      { once: true },
    )
    request.arrayBuffer().then((body) => {
      if (body.byteLength > 0) loader.write(Buffer.from(body))
      loader.end()
    }, reject)
  })

export const outerFetch: typeof fetch = Object.assign(
  async (input: RequestInfo | URL, init?: RequestInit) => {
    const target = input instanceof URL ? input.href : input
    const session = outerSession()
    if (
      await routedThroughProxy(typeof target === "string" ? target : target.url)
    )
      return fetchAnsweringProxy(
        session ?? electronSession.defaultSession,
        target,
        init,
      )
    return session === null
      ? net.fetch(target, init)
      : session.fetch(target, init)
  },
  { preconnect: fetch.preconnect },
)
