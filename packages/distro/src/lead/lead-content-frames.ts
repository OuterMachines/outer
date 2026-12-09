import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import {
  LEAD_CONTENT_FRAME,
  type LeadContentAnswer,
  type LeadContentRequest,
  LeadContentRequestIdSchema,
} from "@outer/gate/contracts/lead-content-channel"
import {
  decodePeerMessage,
  encodePeerMessage,
} from "@outer/gate/contracts/peer-wire"
import { Effect, Option, Schema } from "effect"

type LeadContentFrame =
  | { readonly kind: "control"; readonly value: GatewayUnknownValue }
  | { readonly kind: "data"; readonly id: number; readonly bytes: Uint8Array }
  | { readonly kind: "end"; readonly id: number }
  | { readonly kind: "more"; readonly id: number; readonly bytes: number }

const encoder = new TextEncoder()
const decoder = new TextDecoder()

const decodeJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Unknown),
)

const controlFrame = (value: GatewayUnknownValue) => {
  const text = encoder.encode(JSON.stringify(value))
  const frame = new Uint8Array(text.byteLength + 1)
  frame[0] = LEAD_CONTENT_FRAME.control
  frame.set(text, 1)
  return frame
}

export const leadContentDataFrame = (id: number, bytes: Uint8Array) => {
  const frame = new Uint8Array(bytes.byteLength + 5)
  frame[0] = LEAD_CONTENT_FRAME.data
  new DataView(frame.buffer).setUint32(1, id, true)
  frame.set(bytes, 5)
  return frame
}

export const leadContentEndFrame = (id: number) => {
  const frame = new Uint8Array(5)
  frame[0] = LEAD_CONTENT_FRAME.end
  new DataView(frame.buffer).setUint32(1, id, true)
  return frame
}

export const leadContentMoreFrame = (id: number, bytes: number) => {
  const frame = new Uint8Array(9)
  frame[0] = LEAD_CONTENT_FRAME.more
  const view = new DataView(frame.buffer)
  view.setUint32(1, id, true)
  view.setUint32(5, bytes, true)
  return frame
}

const viewOf = (frame: Uint8Array) =>
  new DataView(frame.buffer, frame.byteOffset, frame.byteLength)

const idOf = (frame: Uint8Array) => viewOf(frame).getUint32(1, true)

export const readLeadContentFrame = (
  frame: Uint8Array,
): Option.Option<LeadContentFrame> => {
  if (frame.byteLength < 1) return Option.none()
  if (frame[0] === LEAD_CONTENT_FRAME.control)
    return Option.map(
      decodeJson(decoder.decode(frame.subarray(1))),
      (value) => ({
        kind: "control" as const,
        value,
      }),
    )
  if (frame.byteLength < 5) return Option.none()
  if (frame[0] === LEAD_CONTENT_FRAME.data)
    return Option.some({
      kind: "data" as const,
      id: idOf(frame),
      bytes: frame.subarray(5),
    })
  if (frame[0] === LEAD_CONTENT_FRAME.end)
    return Option.some({ kind: "end" as const, id: idOf(frame) })
  if (frame[0] === LEAD_CONTENT_FRAME.more && frame.byteLength === 9)
    return Option.some({
      kind: "more" as const,
      id: idOf(frame),
      bytes: viewOf(frame).getUint32(5, true),
    })
  return Option.none()
}

export const leadContentRequestFrame = (
  request: LeadContentRequest,
  agreed: number,
) =>
  Effect.map(
    encodePeerMessage("content-channel.request")(request, agreed),
    controlFrame,
  )

export const leadContentAnswerFrame = (
  answer: LeadContentAnswer,
  agreed: number,
) =>
  Effect.map(
    encodePeerMessage("content-channel.answer")(answer, agreed),
    controlFrame,
  )

export const decodeLeadContentRequest = decodePeerMessage(
  "content-channel.request",
)

export const decodeLeadContentAnswer = decodePeerMessage(
  "content-channel.answer",
)

const decodeId = Schema.decodeUnknownOption(
  Schema.Struct({ id: LeadContentRequestIdSchema }),
)

export const leadContentIdOf = (value: GatewayUnknownValue) =>
  Option.map(decodeId(value), (named) => named.id)
