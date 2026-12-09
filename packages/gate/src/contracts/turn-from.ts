import { Schema } from "effect"
import { ContextIdentityIdSchema } from "@outer/gate/contracts/context-identity"

const Text = Schema.Trim.check(Schema.isMinLength(1))

export const TurnFromPersonSchema = Schema.Struct({
  kind: Schema.Literal("person"),
  personId: ContextIdentityIdSchema,
  name: Schema.optional(Text).annotate({
    description:
      "The person's display name, stamped by the computer that recorded the turn where more than one person speaks in the conversation.",
  }),
}).annotate({ identifier: "TurnFromPerson" })

export const TurnFromTaskRelationSchema = Schema.Literals([
  "child",
  "parent",
  "other",
]).annotate({
  identifier: "TurnFromTaskRelation",
  description:
    "What the sending Task is to the Task that received the turn, worked out from the receiving Task's graph when the turn was recorded.",
})
export type TurnFromTaskRelation = Schema.Schema.Type<
  typeof TurnFromTaskRelationSchema
>

export const TurnFromTaskSchema = Schema.Struct({
  kind: Schema.Literal("task"),
  taskId: Text,
  relation: TurnFromTaskRelationSchema,
  spaceId: Text,
  title: Schema.optional(Text),
}).annotate({ identifier: "TurnFromTask" })

export const TurnFromChannelSenderSchema = Schema.Struct({
  id: Text,
  name: Schema.optional(Text),
  personId: Schema.optional(ContextIdentityIdSchema).annotate({
    description:
      "The person whose linked identity on the channel sent the message, when the sender is linked to one.",
  }),
}).annotate({ identifier: "TurnFromChannelSender" })

export const TurnFromChannelSchema = Schema.Struct({
  kind: Schema.Literal("channel"),
  channel: Text,
  thread: Text,
  sender: Schema.optional(TurnFromChannelSenderSchema),
  chat: Schema.optional(Text),
  messageId: Schema.optional(Text),
}).annotate({ identifier: "TurnFromChannel" })

export const TurnFromTriggerSchema = Schema.Struct({
  kind: Schema.Literal("trigger"),
  triggerId: Text,
}).annotate({ identifier: "TurnFromTrigger" })

export const TurnFromOuterSchema = Schema.Struct({
  kind: Schema.Literal("outer"),
  reason: Text,
}).annotate({ identifier: "TurnFromOuter" })

export const TurnFromSchema = Schema.Union([
  TurnFromPersonSchema,
  TurnFromTaskSchema,
  TurnFromChannelSchema,
  TurnFromTriggerSchema,
  TurnFromOuterSchema,
]).annotate({
  identifier: "TurnFrom",
  description:
    "Who a turn is from: a person, a Task, a channel, a trigger or Outer itself. The computer that records the turn stamps it from the turn's signed author and the authority of the command that carried it, never from what the sender wrote, so it reads the same whichever computer the sender was on.",
})
export type TurnFrom = Schema.Schema.Type<typeof TurnFromSchema>

export const TurnSenderSchema = Schema.Union([
  TurnFromPersonSchema,
  Schema.Struct({
    kind: Schema.Literal("task"),
    taskId: Text,
    spaceId: Schema.optional(Text),
  }),
  TurnFromChannelSchema,
  TurnFromTriggerSchema,
  TurnFromOuterSchema,
]).annotate({
  identifier: "TurnSender",
  description:
    "Who sends a turn, as the computer that admits it knows from the command's authority. A Task sender becomes a full TurnFrom once the receiving computer reads the Task's place in the receiving Task's graph.",
})
export type TurnSender = Schema.Schema.Type<typeof TurnSenderSchema>

function taskLabel(from: Extract<TurnFrom, { readonly kind: "task" }>) {
  const named =
    from.title === undefined ? "Task" : `Task ${JSON.stringify(from.title)}`
  const place =
    from.relation === "child"
      ? `your child, id ${from.taskId}`
      : from.relation === "parent"
        ? `your parent, id ${from.taskId}`
        : `id ${from.taskId}, Space ${from.spaceId}`
  return `${named} (${place})`
}

function channelLines(from: Extract<TurnFrom, { readonly kind: "channel" }>) {
  const sender = from.sender
  return [
    `Channel: ${from.channel}${from.chat === undefined ? "" : `, ${from.chat} chat`}`,
    ...(sender === undefined
      ? []
      : [
          `From: ${sender.name === undefined ? sender.id : `${sender.name} (id ${sender.id})`}`,
        ]),
    `Thread: ${from.thread}`,
    ...(from.messageId === undefined
      ? []
      : [`Channel message id: ${from.messageId}`]),
  ]
}

export function turnFromLines(from: TurnFrom): ReadonlyArray<string> {
  if (from.kind === "person")
    return from.name === undefined
      ? []
      : [`From: ${JSON.stringify(from.name)} (id ${from.personId})`]
  if (from.kind === "task") return [`From: ${taskLabel(from)}`]
  if (from.kind === "channel") return channelLines(from)
  return []
}

export function turnFromPersonId(from: TurnFrom) {
  return from.kind === "person"
    ? from.personId
    : from.kind === "channel"
      ? from.sender?.personId
      : undefined
}
