import { createHash } from "node:crypto"
import type { IncomingMessage } from "node:http"
import type { Duplex } from "node:stream"

const WEBSOCKET_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
const OPCODE_CONTINUATION = 0x0
const OPCODE_TEXT = 0x1
const OPCODE_BINARY = 0x2
const OPCODE_CLOSE = 0x8
const OPCODE_PING = 0x9
const OPCODE_PONG = 0xa
const MAX_MESSAGE_BYTES = 1_048_576
const CLOSE_NORMAL = 1000
const CLOSE_PROTOCOL_ERROR = 1002
const CLOSE_TOO_BIG = 1009

export type WebSocketPeer = {
  readonly sendText: (text: string) => boolean
  readonly close: (code: number, reason: string) => void
  readonly isOpen: () => boolean
  readonly stall: () => void
  readonly isStalled: () => boolean
}

type Frame = {
  readonly final: boolean
  readonly opcode: number
  readonly payload: Buffer
}

function frameHeader(opcode: number, length: number) {
  if (length < 126) return Buffer.from([0x80 | opcode, length])
  if (length < 65_536) {
    const header = Buffer.alloc(4)
    header.writeUInt8(0x80 | opcode, 0)
    header.writeUInt8(126, 1)
    header.writeUInt16BE(length, 2)
    return header
  }
  const header = Buffer.alloc(10)
  header.writeUInt8(0x80 | opcode, 0)
  header.writeUInt8(127, 1)
  header.writeBigUInt64BE(BigInt(length), 2)
  return header
}

function encodeFrame(opcode: number, payload: Buffer) {
  return Buffer.concat([frameHeader(opcode, payload.byteLength), payload])
}

export function textFrame(text: string) {
  return encodeFrame(OPCODE_TEXT, Buffer.from(text, "utf8"))
}

function closeFrame(code: number, reason: string) {
  const payload = Buffer.alloc(2 + Buffer.byteLength(reason, "utf8"))
  payload.writeUInt16BE(code, 0)
  payload.write(reason, 2, "utf8")
  return encodeFrame(OPCODE_CLOSE, payload)
}

export function websocketAccept(key: string) {
  return createHash("sha1").update(`${key}${WEBSOCKET_GUID}`).digest("base64")
}

function declaredLength(buffered: Buffer, short: number) {
  if (short === 126)
    return buffered.byteLength < 4 ? undefined : buffered.readUInt16BE(2)
  if (short === 127)
    return buffered.byteLength < 10
      ? undefined
      : Number(buffered.readBigUInt64BE(2))
  return short
}

function makeFrameReader(
  onFrame: (frame: Frame) => void,
  onFault: (code: number) => void,
) {
  let buffered = Buffer.alloc(0)
  return (chunk: Buffer) => {
    buffered = Buffer.concat([buffered, chunk])
    for (;;) {
      if (buffered.byteLength < 2) return
      const first = buffered.readUInt8(0)
      const second = buffered.readUInt8(1)
      const short = second & 0x7f
      const length = declaredLength(buffered, short)
      if (length === undefined) return
      if ((second & 0x80) === 0) return onFault(CLOSE_PROTOCOL_ERROR)
      if (length > MAX_MESSAGE_BYTES) return onFault(CLOSE_TOO_BIG)
      const maskOffset = short === 126 ? 4 : short === 127 ? 10 : 2
      const payloadOffset = maskOffset + 4
      if (buffered.byteLength < payloadOffset + length) return
      const mask = buffered.subarray(maskOffset, payloadOffset)
      const payload = Buffer.from(
        buffered.subarray(payloadOffset, payloadOffset + length),
      )
      for (let index = 0; index < payload.byteLength; index += 1)
        payload.writeUInt8(
          payload.readUInt8(index) ^ mask.readUInt8(index % 4),
          index,
        )
      buffered = buffered.subarray(payloadOffset + length)
      onFrame({ final: (first & 0x80) !== 0, opcode: first & 0x0f, payload })
    }
  }
}

function closeCodeOf(payload: Buffer) {
  return payload.byteLength >= 2 ? payload.readUInt16BE(0) : CLOSE_NORMAL
}

export function upgradeToWebSocket(input: {
  readonly request: IncomingMessage
  readonly socket: Duplex
  readonly head: Buffer
  readonly onText: (peer: WebSocketPeer, text: string) => void
  readonly onClosed: (peer: WebSocketPeer) => void
}): WebSocketPeer | undefined {
  const { socket } = input
  const key = input.request.headers["sec-websocket-key"]
  if (
    key === undefined ||
    input.request.headers.upgrade?.toLowerCase() !== "websocket"
  ) {
    socket.end("HTTP/1.1 400 Bad Request\r\nconnection: close\r\n\r\n")
    return undefined
  }
  let open = true
  let stalled = false
  let fragments: Array<Buffer> = []
  let fragmentedOpcode: number | undefined
  const finish = () => {
    if (!open) return
    open = false
    input.onClosed(peer)
  }
  const close = (code: number, reason: string) => {
    if (!open) return
    socket.write(closeFrame(code, reason))
    socket.end()
    finish()
  }
  const peer: WebSocketPeer = {
    sendText: (text) => {
      if (!open || stalled) return false
      socket.write(textFrame(text))
      return true
    },
    close,
    isOpen: () => open,
    stall: () => {
      stalled = true
    },
    isStalled: () => stalled,
  }
  const deliver = (opcode: number, payload: Buffer) => {
    if (opcode === OPCODE_TEXT) input.onText(peer, payload.toString("utf8"))
  }
  const onFrame = (frame: Frame) => {
    if (!open || stalled) return
    if (frame.opcode === OPCODE_CLOSE)
      return close(closeCodeOf(frame.payload), "")
    if (frame.opcode === OPCODE_PING) {
      socket.write(encodeFrame(OPCODE_PONG, frame.payload))
      return
    }
    if (frame.opcode === OPCODE_PONG) return
    if (frame.opcode === OPCODE_TEXT || frame.opcode === OPCODE_BINARY) {
      if (fragmentedOpcode !== undefined) return close(CLOSE_PROTOCOL_ERROR, "")
      if (frame.final) return deliver(frame.opcode, frame.payload)
      fragmentedOpcode = frame.opcode
      fragments = [frame.payload]
      return
    }
    if (frame.opcode !== OPCODE_CONTINUATION || fragmentedOpcode === undefined)
      return close(CLOSE_PROTOCOL_ERROR, "")
    fragments.push(frame.payload)
    const assembled = Buffer.concat(fragments)
    if (assembled.byteLength > MAX_MESSAGE_BYTES)
      return close(CLOSE_TOO_BIG, "")
    if (!frame.final) return
    const opcode = fragmentedOpcode
    fragmentedOpcode = undefined
    fragments = []
    deliver(opcode, assembled)
  }
  const read = makeFrameReader(onFrame, (code) => close(code, ""))
  socket.on("error", () => {
    finish()
    socket.destroy()
  })
  socket.on("close", finish)
  socket.write(
    `HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\nsec-websocket-accept: ${websocketAccept(key)}\r\n\r\n`,
  )
  socket.on("data", (chunk: Buffer) => {
    if (open) read(chunk)
  })
  if (input.head.byteLength > 0) read(input.head)
  return peer
}
