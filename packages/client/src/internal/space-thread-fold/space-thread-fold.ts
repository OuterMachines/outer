import { Schema } from "effect"

import {
  SpaceThreadMessageSchema,
  compareSpaceThreadMessages,
  spaceThreadAskOpen,
  type SpaceThreadMessage,
} from "#internal/space-thread-contract"

const sameMessageDeep = Schema.toEquivalence(SpaceThreadMessageSchema)
const sameMessage = (left: SpaceThreadMessage, right: SpaceThreadMessage) =>
  left === right || sameMessageDeep(left, right)

const ASK_COPY_WINDOW_MS = 60_000
const FORWARD_MARK_SUFFIX = /\n\nForwarded from (?:\[cite:[^\]]+\]|"[^"]+")$/u

const askCardTexts = (message: SpaceThreadMessage): ReadonlyArray<string> => {
  if (message.ask === undefined) return []
  const texts = new Set<string>()
  const body = message.body.trim()
  if (body !== "") texts.add(body)
  const note = message.ask.config?.draft.note?.trim()
  if (note !== undefined && note !== "") texts.add(note)
  const placeQuestion = message.ask.place?.question.trim()
  if (placeQuestion !== undefined && placeQuestion !== "")
    texts.add(placeQuestion)
  return [...texts]
}

const askedCopyText = (message: SpaceThreadMessage): string => {
  const trimmed = message.body.trim()
  return message.carriesRequest === true
    ? trimmed.replace(FORWARD_MARK_SUFFIX, "").trim()
    : trimmed
}

export const spaceThreadAskedCopyKey = (message: SpaceThreadMessage) =>
  `${message.taskId ?? ""}\u0000${message.body}`

const findMatchingAskForCopy = (
  asks: ReadonlyArray<SpaceThreadMessage>,
): ((message: SpaceThreadMessage) => SpaceThreadMessage | undefined) => {
  const byText = new Map<string, Array<SpaceThreadMessage>>()
  for (const ask of asks) {
    for (const text of askCardTexts(ask)) {
      const group = byText.get(text) ?? []
      group.push(ask)
      byText.set(text, group)
    }
  }
  return (message: SpaceThreadMessage) => {
    if (message.ask !== undefined || message.sender.isSelf === true)
      return undefined
    const text = askedCopyText(message)
    if (text === "") return undefined
    const candidates = byText.get(text)
    if (candidates === undefined || candidates.length === 0) return undefined
    const messageTime = Date.parse(message.sentAt)
    let best: SpaceThreadMessage | undefined
    let bestScore = Number.POSITIVE_INFINITY
    for (const candidate of candidates) {
      const sameTask =
        message.taskId !== undefined &&
        candidate.taskId !== undefined &&
        message.taskId === candidate.taskId
      const delta = Math.abs(messageTime - Date.parse(candidate.sentAt))
      const withinWindow =
        message.sender.id === candidate.sender.id &&
        Number.isFinite(delta) &&
        delta <= ASK_COPY_WINDOW_MS
      if (!sameTask && message.carriesRequest !== true && !withinWindow)
        continue
      const score =
        (sameTask ? 0 : 1_000_000) + (Number.isFinite(delta) ? delta : 500_000)
      if (score < bestScore) {
        best = candidate
        bestScore = score
      }
    }
    return best
  }
}

export const spaceThreadAskedCopy = (
  messages: ReadonlyArray<SpaceThreadMessage>,
) => {
  const match = findMatchingAskForCopy(
    messages.filter((message) => message.ask !== undefined),
  )
  return (message: SpaceThreadMessage) => match(message) !== undefined
}

export const withoutSpaceThreadAskedCopies = (
  messages: ReadonlyArray<SpaceThreadMessage>,
  asks: ReadonlyArray<SpaceThreadMessage>,
): ReadonlyArray<SpaceThreadMessage> => {
  if (asks.length === 0) return messages
  const match = findMatchingAskForCopy(asks)
  const copyAttachments = new Map<
    string,
    ReadonlyArray<SpaceThreadMessage["attachments"][number]>
  >()
  const kept: Array<SpaceThreadMessage> = []
  for (const message of messages) {
    const matched = match(message)
    if (matched === undefined) {
      kept.push(message)
      continue
    }
    if (message.attachments.length > 0 && !copyAttachments.has(matched.id)) {
      copyAttachments.set(matched.id, message.attachments)
    }
  }
  return [
    ...kept,
    ...asks.map((ask) => {
      const attachments = copyAttachments.get(ask.id)
      return attachments === undefined || ask.attachments.length > 0
        ? ask
        : { ...ask, attachments }
    }),
  ]
}

export const dedupeSpaceThreadAskedCopies = (
  messages: ReadonlyArray<SpaceThreadMessage>,
): ReadonlyArray<SpaceThreadMessage> => {
  const asks = messages.filter((message) => message.ask !== undefined)
  if (asks.length === 0) return messages
  const match = findMatchingAskForCopy(asks)
  const copyAttachments = new Map<
    string,
    ReadonlyArray<SpaceThreadMessage["attachments"][number]>
  >()
  const dropped = new Set<SpaceThreadMessage>()
  for (const message of messages) {
    const matched = match(message)
    if (matched === undefined) continue
    dropped.add(message)
    if (message.attachments.length > 0 && !copyAttachments.has(matched.id)) {
      copyAttachments.set(matched.id, message.attachments)
    }
  }
  if (dropped.size === 0) return messages
  return messages.flatMap((message) => {
    if (dropped.has(message)) return []
    const attachments = copyAttachments.get(message.id)
    return [
      attachments === undefined || message.attachments.length > 0
        ? message
        : { ...message, attachments },
    ]
  })
}

export const projectSpaceThreadOptimisticSends = (
  messages: ReadonlyArray<SpaceThreadMessage>,
  optimistic: ReadonlyArray<SpaceThreadMessage>,
): ReadonlyArray<SpaceThreadMessage> => {
  const accepted = new Set(
    messages
      .filter((message) => message.sender.isSelf === true)
      .flatMap((message) =>
        message.clientMessageId ? [message.clientMessageId] : [],
      ),
  )
  return [
    ...messages,
    ...optimistic.filter((message) => !accepted.has(message.id)),
  ].sort(compareSpaceThreadMessages)
}

export const projectSpaceThreadSendFailures = (
  messages: ReadonlyArray<SpaceThreadMessage>,
  failures: ReadonlyArray<{
    readonly message: SpaceThreadMessage
    readonly label: string
  }>,
): ReadonlyArray<{
  readonly message: SpaceThreadMessage
  readonly error?: string
}> => {
  const matches = (
    message: SpaceThreadMessage,
    failure: (typeof failures)[number],
  ) =>
    message.sender.isSelf === true &&
    ((message.clientMessageId !== undefined &&
      message.clientMessageId === failure.message.clientMessageId) ||
      (failure.message.taskId !== undefined &&
        message.taskId === failure.message.taskId &&
        message.body === failure.message.body))
  const unresolved = failures.filter(
    (failure) =>
      !messages.some(
        (message) =>
          matches(message, failure) &&
          !message.pending &&
          message.notSent === undefined,
      ),
  )
  const rows = messages.map((message) => ({
    message,
    error:
      message.notSent?.reason ??
      unresolved.find((failure) => matches(message, failure))?.label,
  }))
  for (const failure of unresolved) {
    if (!messages.some((message) => matches(message, failure))) {
      rows.push({ message: failure.message, error: failure.label })
    }
  }
  return rows.sort((left, right) =>
    compareSpaceThreadMessages(left.message, right.message),
  )
}

/** Trim what is held to this many once it grows past `SPACE_THREAD_HELD_MAX`. */
export const SPACE_THREAD_HELD_KEEP = 300
export const SPACE_THREAD_HELD_MAX = 600

/**
 * Folds one bounded publication into the messages already held. A publication
 * carries only the newest stretch of the record, so ids not yet held are
 * appended in order, or take the publication's order when it holds every
 * message already held, and a held message that changed, such as a turn the
 * server has since accepted, is replaced in place. Every publication carries
 * every open ask, so a held open ask it leaves out was answered elsewhere and
 * is dropped, and so is a held plain copy of an ask's text that a publication
 * read before the ask carried. Nothing else held is dropped unless `trim` is
 * set, which a reader at the bottom allows.
 */
export const foldSpaceThreadTail = (
  held: ReadonlyArray<SpaceThreadMessage>,
  published: ReadonlyArray<SpaceThreadMessage>,
  options: { readonly trim: boolean },
): ReadonlyArray<SpaceThreadMessage> => {
  const publishedIds = new Set(published.map((message) => message.id))
  const publishedKeys = new Set(
    published.map((message) => message.clientMessageId ?? message.id),
  )
  const oldestPublished = published.reduce<SpaceThreadMessage | undefined>(
    (oldest, message) =>
      oldest === undefined || compareSpaceThreadMessages(message, oldest) < 0
        ? message
        : oldest,
    undefined,
  )
  const askedCopy = spaceThreadAskedCopy(published)
  const current = held.filter(
    (message) =>
      !askedCopy(message) &&
      (message.ask === undefined ||
        !spaceThreadAskOpen(message) ||
        message.ask.expired !== undefined ||
        publishedIds.has(message.id)) &&
      (oldestPublished === undefined ||
        publishedKeys.has(message.clientMessageId ?? message.id) ||
        compareSpaceThreadMessages(message, oldestPublished) < 0),
  )
  const base = current.length === held.length ? held : current
  let next: ReadonlyArray<SpaceThreadMessage> = base
  if (base.length === 0) {
    next = published
  } else {
    const at = new Map(
      base.map((message, index) => [
        message.clientMessageId ?? message.id,
        index,
      ]),
    )
    let replaced: Array<SpaceThreadMessage> | undefined
    const appended: Array<SpaceThreadMessage> = []
    for (const message of published) {
      const index = at.get(message.clientMessageId ?? message.id)
      if (index === undefined) {
        appended.push(message)
      } else if (!sameMessage(base[index]!, message)) {
        replaced ??= [...base]
        replaced[index] = message
      }
    }
    if (replaced !== undefined || appended.length > 0) {
      const kept = replaced ?? base
      next =
        appended.length > 0 &&
        base.every((message) =>
          publishedKeys.has(message.clientMessageId ?? message.id),
        )
          ? published.map((message) => {
              const index = at.get(message.clientMessageId ?? message.id)
              return index === undefined ? message : kept[index]!
            })
          : [...kept, ...appended]
    }
  }
  return options.trim && next.length > SPACE_THREAD_HELD_MAX
    ? next.slice(-SPACE_THREAD_HELD_KEEP)
    : next
}
