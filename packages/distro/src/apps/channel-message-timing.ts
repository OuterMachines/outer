import { Clock, Effect } from "effect"

const KEPT = 500

type Seen = { readonly messageId: string; readonly sentAt: number }

type ChannelMessageTiming = {
  sinceSentMs?: number
  answersMessageId?: string
}

const sentAtByMessage = new Map<string, number>()
const latestByThread = new Map<string, Seen>()

function keepBounded<K, V>(map: Map<K, V>) {
  while (map.size > KEPT) {
    const oldest = map.keys().next()
    if (oldest.done === true) return
    map.delete(oldest.value)
  }
}

export const noteChannelMessage = (input: {
  readonly messageId: string
  readonly thread: string | undefined
  readonly sentAt: number
}) =>
  Effect.sync(() => {
    if (!Number.isFinite(input.sentAt)) return
    sentAtByMessage.delete(input.messageId)
    sentAtByMessage.set(input.messageId, input.sentAt)
    keepBounded(sentAtByMessage)
    if (input.thread === undefined) return
    latestByThread.delete(input.thread)
    latestByThread.set(input.thread, {
      messageId: input.messageId,
      sentAt: input.sentAt,
    })
    keepBounded(latestByThread)
  })

export const sinceChannelMessageSent = (input: {
  readonly messageId?: string | undefined
  readonly thread?: string | undefined
}) =>
  Effect.map(Clock.currentTimeMillis, (now) => {
    const byMessage =
      input.messageId === undefined
        ? undefined
        : sentAtByMessage.get(input.messageId)
    const byThread =
      input.thread === undefined ? undefined : latestByThread.get(input.thread)
    const sentAt = byMessage ?? byThread?.sentAt
    const timing: ChannelMessageTiming = {}
    if (sentAt !== undefined) timing.sinceSentMs = now - sentAt
    if (byMessage === undefined && byThread !== undefined)
      timing.answersMessageId = byThread.messageId
    return timing
  })
