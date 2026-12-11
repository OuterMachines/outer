import { createHash } from "node:crypto"
import { connect } from "node:tls"
import {
  COMPUTER_ADDRESSES_SIGNED_PATH,
  COMPUTER_TLS_SERVER_NAME,
} from "@outer/gate/contracts/computer-addresses"
import { Data, Effect, Option, Schema } from "effect"

const READ_WITHIN_MS = 5_000
const READ_AT_MOST_BYTES = 256 * 1024

export type UnverifiedAddressList =
  | { readonly kind: "held"; readonly presentedSha256: string }
  | {
      readonly kind: "read"
      readonly status: number
      readonly body: string
      readonly presentedSha256: string
    }

class AddressListUnread extends Data.TaggedError("AddressListUnread")<{
  readonly origin: string
  readonly message: string
}> {}

const ResponseHeadSchema = Schema.Struct({
  status: Schema.Int,
  chunked: Schema.Boolean,
  length: Schema.NullOr(Schema.Int),
})

const responseHead = (head: string) => {
  const [statusLine = "", ...headers] = head.split("\r\n")
  const length = headers
    .map((line) => /^content-length:\s*(\d+)\s*$/iu.exec(line)?.[1])
    .find((value) => value !== undefined)
  return Schema.decodeUnknownOption(ResponseHeadSchema)({
    status: Number(statusLine.split(" ")[1]),
    chunked: headers.some((line) =>
      /^transfer-encoding:\s*chunked\s*$/iu.test(line),
    ),
    length: length === undefined ? null : Number(length),
  })
}

const unchunked = (body: Buffer) => {
  const parts: Array<Buffer> = []
  let offset = 0
  while (offset < body.length) {
    const end = body.indexOf("\r\n", offset)
    if (end < 0) return Option.none<Buffer>()
    const sizeText = (
      body.subarray(offset, end).toString("latin1").split(";")[0] ?? ""
    ).trim()
    if (!/^[0-9a-fA-F]{1,8}$/u.test(sizeText)) return Option.none<Buffer>()
    const size = Number.parseInt(sizeText, 16)
    if (!Number.isSafeInteger(size) || size < 0 || size > READ_AT_MOST_BYTES) {
      return Option.none<Buffer>()
    }
    if (size === 0) return Option.some(Buffer.concat(parts))
    const dataStart = end + 2
    const dataEnd = dataStart + size
    if (
      dataEnd + 2 > body.length ||
      body[dataEnd] !== 0x0d ||
      body[dataEnd + 1] !== 0x0a
    ) {
      return Option.none<Buffer>()
    }
    parts.push(body.subarray(dataStart, dataEnd))
    offset = dataEnd + 2
  }
  return Option.none<Buffer>()
}

type Answer = { readonly status: number; readonly body: Buffer }

type Parsed =
  | { readonly kind: "answer"; readonly answer: Answer }
  | { readonly kind: "incomplete" }
  | { readonly kind: "malformed" }

const INCOMPLETE: Parsed = { kind: "incomplete" }
const MALFORMED: Parsed = { kind: "malformed" }

const parsedResponse = (response: Buffer, ended: boolean): Parsed => {
  const unfinished = ended ? MALFORMED : INCOMPLETE
  const split = response.indexOf("\r\n\r\n")
  if (split < 0) return unfinished
  const head = responseHead(response.subarray(0, split).toString("latin1"))
  if (Option.isNone(head)) return MALFORMED
  const { status, chunked, length } = head.value
  const raw = response.subarray(split + 4)
  if (chunked) {
    const body = unchunked(raw)
    return Option.isSome(body)
      ? { kind: "answer", answer: { status, body: body.value } }
      : unfinished
  }
  if (length !== null)
    return raw.length >= length
      ? { kind: "answer", answer: { status, body: raw.subarray(0, length) } }
      : unfinished
  return ended ? { kind: "answer", answer: { status, body: raw } } : INCOMPLETE
}

export const readUnverifiedAddressList = (
  origin: string,
  heldSha256: ReadonlySet<string>,
) =>
  Effect.callback<UnverifiedAddressList, AddressListUnread>((resume) => {
    const url = new URL(origin)
    const chunks: Array<Buffer> = []
    let received = 0
    let presentedSha256: string | null = null
    let settled = false
    const socket = connect({
      host: url.hostname.replace(/^\[|\]$/gu, ""),
      port: Number(url.port === "" ? 443 : url.port),
      servername: COMPUTER_TLS_SERVER_NAME,
      rejectUnauthorized: false,
    })
    const deadline = setTimeout(() => {
      fail(`${url.host} did not answer within ${READ_WITHIN_MS} ms`)
    }, READ_WITHIN_MS)
    function settle(
      outcome: Effect.Effect<UnverifiedAddressList, AddressListUnread>,
    ) {
      if (settled) return
      settled = true
      clearTimeout(deadline)
      socket.destroy()
      resume(outcome)
    }
    function fail(message: string) {
      settle(Effect.fail(new AddressListUnread({ origin, message })))
    }
    function answer(ended: boolean) {
      if (presentedSha256 === null) {
        if (ended) fail(`${url.host} closed the connection`)
        return
      }
      const parsed = parsedResponse(Buffer.concat(chunks), ended)
      if (parsed.kind === "incomplete") return
      if (parsed.kind === "malformed") {
        fail(`${url.host} did not answer in HTTP`)
        return
      }
      settle(
        Effect.succeed({
          kind: "read",
          status: parsed.answer.status,
          body: parsed.answer.body.toString("utf8"),
          presentedSha256,
        }),
      )
    }
    socket.once("secureConnect", () => {
      const peerRaw = socket.getPeerCertificate()?.raw
      if (!Buffer.isBuffer(peerRaw) || peerRaw.length === 0) {
        fail(`${url.host} did not present a TLS certificate`)
        return
      }
      const presented = createHash("sha256").update(peerRaw).digest("hex")
      if (heldSha256.has(presented)) {
        settle(Effect.succeed({ kind: "held", presentedSha256: presented }))
        return
      }
      presentedSha256 = presented
      socket.write(
        `GET ${COMPUTER_ADDRESSES_SIGNED_PATH} HTTP/1.1\r\nHost: ${url.host}\r\nAccept: application/json\r\nAccept-Encoding: identity\r\nConnection: close\r\n\r\n`,
      )
    })
    socket.on("data", (chunk: Buffer) => {
      received += chunk.length
      if (received > READ_AT_MOST_BYTES) {
        fail(`${url.host} answered with more than an address list`)
        return
      }
      chunks.push(chunk)
      answer(false)
    })
    socket.once("error", (error: Error) => fail(error.message))
    socket.once("end", () => answer(true))
    socket.once("close", () => answer(true))
    return Effect.sync(() => {
      settled = true
      clearTimeout(deadline)
      socket.destroy()
    })
  })
