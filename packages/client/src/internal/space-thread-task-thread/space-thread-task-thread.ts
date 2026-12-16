import {
  spaceThreadAutoApproveTask,
  type OuterSpaceThreadSurfaceInput,
  type SpaceThreadDelegation,
  type SpaceThreadMessage,
  type SpaceThreadRoot,
} from "#internal/space-thread-contract"

const TASK_QUESTION_SENT_WITHIN_MS = 10_000

export const projectSpaceThreadTaskThread = (input: {
  readonly space: OuterSpaceThreadSurfaceInput["space"]
  readonly spaceName: string
  readonly spaceSpeaker: SpaceThreadMessage["sender"]
  readonly root: SpaceThreadRoot
  readonly asks: ReadonlyArray<SpaceThreadMessage>
}): ReadonlyArray<SpaceThreadMessage> => {
  const { root } = input
  const title = root.title ?? `Task ${root.shortId}`
  const taskSender = { id: root.id, name: title }
  const askedBodies = new Set(
    input.asks.flatMap((asked) => {
      const texts: Array<string> = []
      const body = asked.body.trim()
      if (body !== "") texts.push(body)
      const note = asked.ask?.config?.draft.note?.trim()
      if (note !== undefined && note !== "") texts.push(note)
      return texts
    }),
  )
  const askedCopies = (root.messages ?? []).filter((message) =>
    askedBodies.has(message.body.trim()),
  )
  const sentWith = (asked: SpaceThreadMessage) => {
    const messages = root.messages ?? []
    if (asked.requestTaskId !== undefined) {
      const exact = messages.find(
        (message) => message.requestTaskId === asked.requestTaskId,
      )
      if (exact !== undefined) return exact.sentAt
    }
    if (asked.ask?.request !== undefined) return asked.sentAt
    const askedMs = Date.parse(asked.sentAt)
    return (
      messages
        .filter((message) => {
          if (message.carriesRequest === false) return false
          if (
            message.requestTaskId !== undefined &&
            asked.requestTaskId !== undefined &&
            message.requestTaskId !== asked.requestTaskId
          )
            return false
          const messageMs = Date.parse(message.sentAt)
          return (
            Number.isFinite(askedMs) &&
            Number.isFinite(messageMs) &&
            messageMs >= askedMs &&
            messageMs - askedMs <= TASK_QUESTION_SENT_WITHIN_MS
          )
        })
        .map((message) => message.sentAt)
        .sort()[0] ?? asked.sentAt
    )
  }
  const copiedAttachments = (asked: SpaceThreadMessage) =>
    askedCopies.find(
      (message) =>
        (message.body.trim() === asked.body.trim() ||
          message.body.trim() === asked.ask?.config?.draft.note?.trim()) &&
        (message.attachments ?? []).length > 0,
    )?.attachments
  return [
    ...(root.turns ?? [])
      .filter((turn) => turn.fromPerson || !askedBodies.has(turn.body.trim()))
      .map((turn) => ({
        id: turn.id,
        sender: turn.fromPerson
          ? { id: "self", name: "You", isSelf: true }
          : input.spaceSpeaker,
        sentAt: turn.sentAt,
        body: turn.body,
        attachments: turn.attachments ?? [],
        clientMessageId: turn.clientMessageId,
        seen: turn.seen,
        seenAt: turn.seenAt,
        pending: turn.pending,
        notSent: turn.notSent,
        reply: turn.reply,
        reactions: turn.reactions,
        imageReactions: turn.imageReactions,
        ...(turn.forwardedNote === undefined
          ? {}
          : { forwardedNote: turn.forwardedNote }),
      })),
    ...(root.messages ?? [])
      .filter((message) => !askedBodies.has(message.body.trim()))
      .map((message) => ({
        ...message,
        sender: taskSender,
        attachments: message.attachments ?? [],
      })),
    ...(root.activity ?? []).map((entry) => ({
      id: entry.id,
      sender: taskSender,
      sentAt: entry.recordedAt,
      body:
        entry.detail === undefined
          ? entry.title
          : `**${entry.title}**\n\n${entry.detail}`,
      attachments: [],
      ...(entry.status === "failed" ? { tone: "error" as const } : {}),
    })),
    ...(root.tasks ?? []).flatMap((task) => {
      const sentAt = task.startedAt ?? root.startedAt
      return sentAt === undefined
        ? []
        : [
            {
              id: `${task.id}:started`,
              sender: taskSender,
              sentAt,
              body: "",
              attachments: [],
              delegations: [
                {
                  id: `${task.id}:started`,
                  command: "create_task" as const,
                  spaceName: input.spaceName,
                  target: {
                    taskId: task.id,
                    space: input.space,
                    rootId: root.id,
                    shortId: task.shortId,
                    ...(task.title === undefined ? {} : { title: task.title }),
                  },
                  status: task.status ?? "running",
                  ...(task.command === undefined
                    ? {}
                    : { commandState: task.command }),
                },
              ],
            },
          ]
    }),
    ...(root.usageLimits ?? []).map((limit) => ({
      ...limit,
      taskId: root.id,
      sender: taskSender,
      attachments: [],
    })),
    ...input.asks.map((asked) => ({
      ...asked,
      sender: taskSender,
      sentAt: sentWith(asked),
      attachments: copiedAttachments(asked) ?? asked.attachments,
    })),
  ]
    .sort((left, right) => left.sentAt.localeCompare(right.sentAt))
    .reduce<Array<SpaceThreadMessage>>(foldStartedRows, [])
}

const foldedRowKinds: ReadonlyArray<
  (delegation: SpaceThreadDelegation) => boolean
> = [
  (delegation) => delegation.commandState !== undefined,
  spaceThreadAutoApproveTask,
]

const onlyStarts = (
  message: SpaceThreadMessage,
  kind: (delegation: SpaceThreadDelegation) => boolean,
) =>
  message.body === "" &&
  (message.delegations?.length ?? 0) > 0 &&
  (message.delegations ?? []).every(kind)

const foldStartedRows = (
  folded: Array<SpaceThreadMessage>,
  message: SpaceThreadMessage,
) => {
  const previous = folded.at(-1)
  if (
    previous === undefined ||
    !foldedRowKinds.some(
      (kind) => onlyStarts(previous, kind) && onlyStarts(message, kind),
    )
  ) {
    folded.push(message)
    return folded
  }
  folded[folded.length - 1] = {
    ...previous,
    delegations: [
      ...(previous.delegations ?? []),
      ...(message.delegations ?? []),
    ],
  }
  return folded
}
