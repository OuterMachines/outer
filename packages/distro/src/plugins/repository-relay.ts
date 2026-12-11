import http from "node:http"
import type { Duplex } from "node:stream"
import { Effect, Layer, Option, Redacted } from "effect"
import { RemoteMcpFetch } from "#outer/mcp/remote-mcp-fetch"
import {
  type AccountTokenServices,
  spaceRepositoryAccounts,
} from "#outer/plugins/repository-accounts"
import { RepositoryRemoteRelays } from "#outer/folders/remote-relays"
import * as Crypto from "@outer/utils/crypto"
import * as Base64 from "effect/encoding/Base64"
import * as Hex from "effect/encoding/Hex"

const FORWARDED_REQUEST_HEADERS = [
  "accept",
  "content-type",
  "content-encoding",
  "git-protocol",
  "user-agent",
]
const FORWARDED_RESPONSE_HEADERS = [
  "content-type",
  "cache-control",
  "expires",
  "pragma",
  "www-authenticate",
]
const UPLOAD_PACK_PATH = /^\/[^/]+\/[^/]+\/(info\/refs|git-upload-pack)$/u

function uploadPackTarget(input: {
  readonly host: string
  readonly prefix: string
  readonly method: string
  readonly requestUrl: string
}) {
  const url = URL.parse(input.requestUrl, "http://relay.invalid")
  if (url === null || !url.pathname.startsWith(input.prefix)) return null
  const path = url.pathname.slice(input.prefix.length - 1)
  const endpoint = UPLOAD_PACK_PATH.exec(path)?.[1]
  const allowed =
    endpoint === "info/refs"
      ? input.method === "GET" &&
        url.searchParams.get("service") === "git-upload-pack"
      : endpoint === "git-upload-pack" && input.method === "POST"
  return allowed ? `https://${input.host}${path}${url.search}` : null
}

const MAX_RELAY_REQUEST_BODY_BYTES = 16 * 1024 * 1024
const RELAY_FETCH_TIMEOUT_MS = 60_000

function requestBody(request: http.IncomingMessage) {
  return new Promise<Uint8Array<ArrayBuffer>>((resolve, reject) => {
    const chunks: Array<Buffer> = []
    let totalBytes = 0
    let settled = false
    const fail = (error: Error) => {
      if (settled) return
      settled = true
      reject(error)
    }
    request.on("data", (chunk: Buffer) => {
      if (settled) return
      totalBytes += chunk.byteLength
      if (totalBytes > MAX_RELAY_REQUEST_BODY_BYTES) {
        request.destroy()
        fail(new Error("Relay request body exceeded limit"))
        return
      }
      chunks.push(chunk)
    })
    request.once("end", () => {
      if (settled) return
      settled = true
      resolve(new Uint8Array(Buffer.concat(chunks)))
    })
    request.once("aborted", () => fail(new Error("Relay request aborted")))
    request.once("close", () => {
      if (!settled && !request.complete) {
        fail(new Error("Relay request closed prematurely"))
      }
    })
    request.once("error", (err) =>
      fail(err instanceof Error ? err : new Error(String(err))),
    )
  })
}

function relayRequest(input: {
  readonly fetch: RemoteMcpFetch["Service"]["fetch"]
  readonly host: string
  readonly prefix: string
  readonly authorization: string | null
  readonly refusal: string
  readonly request: http.IncomingMessage
  readonly response: http.ServerResponse
}) {
  const method = input.request.method ?? "GET"
  const target = uploadPackTarget({
    host: input.host,
    prefix: input.prefix,
    method,
    requestUrl: input.request.url ?? "/",
  })
  if (target === null) {
    input.response.writeHead(403, { "content-type": "text/plain" })
    input.response.end(
      "Outer relays only a repository's fetch to its git host.\n",
    )
    return
  }
  if (input.authorization === null) {
    input.response.writeHead(403, { "content-type": "text/plain" })
    input.response.end(`${input.refusal}\n`)
    return
  }
  const headers: Record<string, string> = {}
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = input.request.headers[name]
    if (typeof value === "string") headers[name] = value
  }
  headers.authorization = input.authorization
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), RELAY_FETCH_TIMEOUT_MS)
  timeout.unref?.()
  const onClose = () => controller.abort()
  input.response.once("close", onClose)
  void requestBody(input.request)
    .then((body) =>
      input.fetch(target, {
        method,
        headers,
        signal: controller.signal,
        ...(method === "GET" ? {} : { body }),
      }),
    )
    .then(async (answer) => {
      const forwarded: Record<string, string> = {}
      for (const name of FORWARDED_RESPONSE_HEADERS) {
        const value = answer.headers.get(name)
        if (value !== null) forwarded[name] = value
      }
      input.response.writeHead(answer.status, forwarded)
      if (answer.body !== null)
        for await (const chunk of answer.body) input.response.write(chunk)
      input.response.end()
    })
    .catch(() => {
      if (input.response.headersSent) input.response.destroy()
      else {
        input.response.writeHead(502, { "content-type": "text/plain" })
        input.response.end("Outer could not reach the git host.\n")
      }
    })
    .finally(() => {
      clearTimeout(timeout)
      input.response.off("close", onClose)
    })
}

function serveRelay(input: {
  readonly fetch: RemoteMcpFetch["Service"]["fetch"]
  readonly host: string
  readonly prefix: string
  readonly authorization: string | null
  readonly refusal: string
}) {
  return Effect.acquireRelease(
    Effect.callback<
      {
        readonly server: http.Server
        readonly sockets: Set<Duplex>
        readonly port: number
      },
      Error
    >((resume) => {
      const sockets = new Set<Duplex>()
      const server = http.createServer((request, response) =>
        relayRequest({ ...input, request, response }),
      )
      server.on("connection", (socket) => {
        sockets.add(socket)
        socket.once("close", () => sockets.delete(socket))
      })
      server.on("clientError", (_cause, socket) => socket.destroy())
      server.once("error", (cause) => resume(Effect.fail(cause)))
      server.listen(0, "127.0.0.1", () => {
        const address = server.address()
        resume(
          typeof address === "object" && address !== null
            ? Effect.succeed({ server, sockets, port: address.port })
            : Effect.fail(new Error("The relay has no port.")),
        )
      })
    }),
    ({ server, sockets }) =>
      Effect.sync(() => {
        server.close()
        for (const socket of sockets) socket.destroy()
      }),
  )
}

export const repositoryRemoteRelaysLayer = Layer.effect(
  RepositoryRemoteRelays,
  Effect.gen(function* () {
    const fetch = (yield* RemoteMcpFetch).fetch
    const crypto = yield* Crypto.Crypto
    const services = yield* Effect.context<AccountTokenServices>()
    return RepositoryRemoteRelays.of({
      open: (spaceId) =>
        Effect.gen(function* () {
          const accounts = yield* spaceRepositoryAccounts({
            spaceId,
            services,
          }).pipe(
            Effect.provide(services),
            Effect.mapError(
              (cause) =>
                new Error(
                  `This Space's accounts could not be read, so its registration fetches nothing: ${cause.message}`,
                ),
            ),
          )
          return yield* Effect.forEach(accounts, (account) =>
            Effect.gen(function* () {
              const token = yield* account.token
              const prefix = `/${Hex.encode(yield* crypto.randomBytes(16))}/`
              const served = yield* serveRelay({
                fetch,
                host: account.host,
                prefix,
                authorization: Option.isSome(token)
                  ? `Basic ${Base64.encode(`${account.username}:${Redacted.value(token.value)}`)}`
                  : null,
                refusal:
                  account.reason ??
                  `${account.name}'s account for this Space has no token Outer can use.`,
              })
              yield* Effect.logInfo(
                "A Folder registration fetches from its git host through the Gateway's outbound connection.",
                {
                  spaceId,
                  host: account.host,
                  account: Option.isSome(token) ? account.accountId : null,
                },
              )
              return {
                origin: `https://${account.host}/`,
                url: `http://127.0.0.1:${served.port}${prefix}`,
              }
            }),
          )
        }),
    })
  }),
)
