import {
  compareSpaceThreadMessages,
  spaceThreadTargetKey,
  type SpaceThreadMessage,
  type SpaceThreadMessageTarget,
  spaceThreadTargetExists,
} from "#internal/space-thread-contract"

export const projectSpaceThread = (
  messages: ReadonlyArray<SpaceThreadMessage>,
  messageId: string,
  target?: SpaceThreadMessageTarget,
) => {
  const indexed = new Map(messages.map((message) => [message.id, message]))
  const visited = new Set<string>()
  let rootId = messageId
  let rootTarget = target
  while (true) {
    if (visited.has(rootId)) return { messages: [], complete: false }
    visited.add(rootId)
    if (rootTarget !== undefined && rootTarget.kind !== "text") break
    const reply = indexed.get(rootId)?.reply
    const parent = reply?.messageId
    if (parent === undefined) break
    rootTarget = reply?.target
    rootId = parent
  }
  const included = new Set([rootId])
  let changed = true
  while (changed) {
    changed = false
    for (const message of indexed.values()) {
      if (
        !included.has(message.id) &&
        message.reply &&
        included.has(message.reply.messageId) &&
        (message.reply.messageId === rootId
          ? spaceThreadTargetKey(rootId, message.reply.target) ===
            spaceThreadTargetKey(rootId, rootTarget)
          : message.reply.target === undefined ||
            message.reply.target.kind === "text")
      ) {
        included.add(message.id)
        changed = true
      }
    }
  }
  const projected = [...indexed.values()]
    .filter((message) => included.has(message.id))
    .sort(compareSpaceThreadMessages)
  const root = indexed.get(rootId)
  if (!root || !spaceThreadTargetExists(root, rootTarget))
    return { complete: false, messages: projected }
  return {
    complete: true,
    target: { messageId: rootId, selection: rootTarget },
    messages: projected,
  }
}

export const projectSpaceThreadReplyCounts = (
  messages: ReadonlyArray<SpaceThreadMessage>,
  targets = false,
  published?: Readonly<Record<string, number>>,
) => {
  const indexed = new Map(messages.map((message) => [message.id, message]))
  const counts = new Map<string, number>()
  for (const message of indexed.values()) {
    if (!message.reply) continue
    let current: SpaceThreadMessage | undefined = message
    let selection: SpaceThreadMessageTarget | undefined
    const visited = new Set<string>()
    while (
      current?.reply &&
      (selection === undefined || selection.kind === "text") &&
      !visited.has(current.id)
    ) {
      visited.add(current.id)
      selection = current.reply.target
      current = indexed.get(current.reply.messageId)
    }
    if (
      !current ||
      (current.reply && (selection === undefined || selection.kind === "text"))
    )
      continue
    const key = targets
      ? spaceThreadTargetKey(current.id, selection)
      : current.id
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  for (const [key, count] of Object.entries(published ?? {}))
    counts.set(key, Math.max(counts.get(key) ?? 0, count))
  return counts
}
