import { Schema } from "effect"

import {
  SpaceThreadMessageSchema,
  compareSpaceThreadMessages,
  type SpaceThreadMessage,
} from "#internal/space-thread-contract"

const sameMessage = Schema.toEquivalence(SpaceThreadMessageSchema)

export const spaceThreadAskedCopyKey = (message: SpaceThreadMessage) =>
  `${message.taskId ?? ""}\u0000${message.body}`

export const spaceThreadAskedCopy = (
  messages: ReadonlyArray<SpaceThreadMessage>,
) => {
  const asked = new Set(
    messages
      .filter((message) => message.ask !== undefined)
      .map(spaceThreadAskedCopyKey),
  )
  return (message: SpaceThreadMessage) =>
    message.ask === undefined &&
    message.sender.isSelf !== true &&
    asked.has(spaceThreadAskedCopyKey(message))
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
        message.ask.answer !== undefined ||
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
