import type {
  SpaceThreadAttachment,
  SpaceThreadRoot,
  SpaceThreadTranscript,
  SpaceThreadTask,
} from "#internal/space-thread-contract"

export interface SharedChatFileItem {
  readonly id: string
  readonly attachment: SpaceThreadAttachment
  readonly fromSelf: boolean
  readonly sentAt?: string | undefined
  readonly messageTaskId?: string | undefined
  readonly originLabel?: string | undefined
}

export const collectSharedChatFiles = (
  transcript: SpaceThreadTranscript,
  taskTrees: ReadonlyArray<SpaceThreadRoot>,
): ReadonlyArray<SharedChatFileItem> => {
  const seen = new Set<string>()
  const collected: Array<SharedChatFileItem> = []
  const taskTitleById = new Map<string, string>()
  for (const root of taskTrees) {
    if (root.title !== undefined) taskTitleById.set(root.id, root.title)
  }

  const pushAttachment = (input: {
    readonly key: string
    readonly attachment: SpaceThreadAttachment
    readonly fromSelf: boolean
    readonly sentAt: string
    readonly messageTaskId?: string | undefined
    readonly originLabel?: string | undefined
  }) => {
    if (
      input.attachment.location !== undefined ||
      input.attachment.audio !== undefined
    )
      return
    const dedupeKey =
      input.attachment.stored !== undefined
        ? `${input.attachment.stored.sha256}:${input.attachment.name}`
        : `${input.attachment.id}:${input.attachment.name}`
    if (seen.has(dedupeKey)) return
    seen.add(dedupeKey)
    collected.push({
      id: input.key,
      attachment: input.attachment,
      fromSelf: input.fromSelf,
      sentAt: input.sentAt,
      messageTaskId: input.messageTaskId,
      originLabel: input.originLabel,
    })
  }

  for (let index = transcript.messages.length - 1; index >= 0; index -= 1) {
    const message = transcript.messages[index]
    if (message === undefined) continue
    for (const attachment of message.attachments) {
      const originTaskId = attachment.sourceTaskId ?? message.taskId
      const originTaskTitle =
        originTaskId === undefined ? undefined : taskTitleById.get(originTaskId)
      pushAttachment({
        key: `${message.id}:${attachment.id}`,
        attachment,
        fromSelf: message.sender.isSelf === true,
        sentAt: message.sentAt,
        messageTaskId: message.taskId,
        originLabel:
          originTaskTitle !== undefined
            ? `From ${originTaskTitle}`
            : message.sender.isSelf === true
              ? "Sent by you"
              : `From ${message.sender.name}`,
      })
    }
  }

  const walkTaskAttachments = (
    task: SpaceThreadTask,
    rootId: string,
    rootTitle: string,
  ) => {
    for (const message of task.messages ?? []) {
      for (const attachment of message.attachments ?? []) {
        pushAttachment({
          key: `task:${task.id}:${message.id}:${attachment.id}`,
          attachment:
            attachment.sourceTaskId === undefined
              ? { ...attachment, sourceTaskId: rootId }
              : attachment,
          fromSelf: false,
          sentAt: message.sentAt,
          messageTaskId: rootId,
          originLabel: `From ${rootTitle}`,
        })
      }
    }
    for (const turn of task.turns ?? []) {
      for (const attachment of turn.attachments ?? []) {
        pushAttachment({
          key: `task-turn:${task.id}:${turn.id}:${attachment.id}`,
          attachment:
            attachment.sourceTaskId === undefined
              ? { ...attachment, sourceTaskId: rootId }
              : attachment,
          fromSelf: turn.fromPerson,
          sentAt: turn.sentAt,
          messageTaskId: rootId,
          originLabel: turn.fromPerson ? "Sent by you" : `From ${rootTitle}`,
        })
      }
    }
    for (const child of task.tasks ?? []) {
      walkTaskAttachments(child, rootId, rootTitle)
    }
  }

  for (const root of taskTrees) {
    const rootTitle = root.title ?? `Task ${root.shortId}`
    walkTaskAttachments(root, root.id, rootTitle)
  }

  return collected
}
