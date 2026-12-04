import { canonicalJson } from "@outer/utils/canonical-json"
import { Schema, SchemaGetter } from "effect"
import { OUTER_TOOL_ADDRESS_PREFIX } from "@outer/gate/contracts/callable-admission"
import { GatewayNonEmptyStringSchema } from "@outer/gate/contracts/common"

export const DELIVERY_TARGET_PREFIX = "$delivery." as const
export const OWN_TASK_TARGET = "$root" as const
export const SPACE_CONVERSATION_TARGET = "$conversation" as const

export const TaskEffectTargetSchema = Schema.Record(
  Schema.String,
  GatewayNonEmptyStringSchema,
).annotate({
  identifier: "TaskEffectTarget",
  description:
    'The arguments an outward tool call must carry, by name. For send_message and react they are the fields of the destination: kind, and taskId for a conversation or channel and thread for an outside channel, such as {"taskId": "$root"}. A value starting with $delivery. names a field of the delivery that started the Task, such as $delivery.thread, $root names the Task\'s own root Task, such as its own conversation, and $conversation names the Space\'s conversation for the person the Task runs as.',
})
export type TaskEffectTarget = Schema.Schema.Type<typeof TaskEffectTargetSchema>

const TOOL_SPELLING_PREFIXES = [
  OUTER_TOOL_ADDRESS_PREFIX,
  "mcp__outer__",
  "outer__",
] as const

export function canonicalEffectTool(tool: string) {
  const prefix = TOOL_SPELLING_PREFIXES.find(
    (candidate) => tool.startsWith(candidate) && tool.length > candidate.length,
  )
  return prefix === undefined ? tool : tool.slice(prefix.length)
}

const TaskEffectToolSchema = GatewayNonEmptyStringSchema.pipe(
  Schema.decodeTo(GatewayNonEmptyStringSchema, {
    decode: SchemaGetter.transform(canonicalEffectTool),
    encode: SchemaGetter.transform((tool: string) => tool),
  }),
)

export const TaskEffectSchema = Schema.Struct({
  tool: TaskEffectToolSchema,
  target: Schema.optional(TaskEffectTargetSchema),
}).annotate({
  identifier: "TaskEffect",
  description:
    "One outward effect a Task may take: a tool by name, and optionally the target its calls must carry.",
})
export type TaskEffect = Schema.Schema.Type<typeof TaskEffectSchema>

export const TASK_EFFECTS_DESCRIPTION =
  "The outward effects this Task may take. A list that names an outward tool gives the Task only the outward tools it names; reading and writing inside its Space is never narrowed. send_message, react and request_location say where else, beyond its own thread, the Task may speak: a list that names one of them gives it only those places, and a list of nothing but those leaves its outward tools as its creator's, such as its browser, while a list of nothing but outward tools leaves where it may speak as its creator's. Speaking in its own thread is never listed and never narrowed. An empty list gives it no outward tools and no place to speak but its own thread. Omitted, the Task keeps its creator's outward tools and places to speak."

export const TaskEffectsSchema = Schema.Array(TaskEffectSchema)
  .check(
    Schema.makeFilter((effects: ReadonlyArray<TaskEffect>) =>
      new Set(effects.map((effect) => canonicalJson(effect))).size ===
      effects.length
        ? undefined
        : "A Task lists each outward effect once.",
    ),
  )
  .annotate({
    identifier: "TaskEffects",
    description: TASK_EFFECTS_DESCRIPTION,
  })
export type TaskEffects = Schema.Schema.Type<typeof TaskEffectsSchema>

export function taskEffectsAllow(input: {
  readonly effects: TaskEffects
  readonly tool: string
}) {
  return input.effects.filter((effect) => effect.tool === input.tool)
}

export function taskEffectsWithin(input: {
  readonly effects: TaskEffects
  readonly within: TaskEffects
}) {
  const allowed = new Set(input.within.map((effect) => canonicalJson(effect)))
  return input.effects.every(
    (effect) =>
      allowed.has(canonicalJson(effect)) ||
      input.within.some(
        (granted) =>
          granted.tool === effect.tool && granted.target === undefined,
      ),
  )
}

export const TaskReachSchema = Schema.Literal("internal").annotate({
  identifier: "TaskReach",
  description:
    "internal: the Task reaches outside Outer only through its outward effects. It gets Outer's own tools, tools marked internal and the outward tools it names, and none of its harness's built-in tools unless it names them; it keeps its harness's Code Mode tool, never Outer's program run or read. Its outward effects then narrow only itself, not the Tasks it creates. Omitted, the Task gets its harness's built-in tools and today's tool filter.",
})
export type TaskReach = Schema.Schema.Type<typeof TaskReachSchema>

export const SEND_MESSAGE_EFFECT = "send_message" as const

const CONVERSATION_EFFECT_TOOLS: ReadonlySet<string> = new Set([
  SEND_MESSAGE_EFFECT,
  "react",
  "request_location",
])

export function conversationEffectTool(tool: string) {
  return CONVERSATION_EFFECT_TOOLS.has(tool)
}

export function outwardToolCap(
  effects: TaskEffects | undefined,
): TaskEffects | undefined {
  return effects === undefined ||
    (effects.length > 0 &&
      effects.every((effect) => conversationEffectTool(effect.tool)))
    ? undefined
    : effects
}

export function creatorCapEffects(task: {
  readonly outwardEffects?: TaskEffects | undefined
  readonly reach?: TaskReach | undefined
}): TaskEffects | undefined {
  return task.reach === "internal"
    ? undefined
    : outwardToolCap(task.outwardEffects)
}

export function handedDownTaskEffects(
  creatorEffects: TaskEffects,
): TaskEffects {
  return creatorEffects.filter((effect) => !conversationEffectTool(effect.tool))
}

export function createdTaskEffects(input: {
  readonly requested: TaskEffects | undefined
  readonly handedDown: TaskEffects | undefined
}): TaskEffects | undefined {
  if (
    input.requested === undefined ||
    input.handedDown === undefined ||
    outwardToolCap(input.requested) !== undefined
  )
    return input.requested ?? input.handedDown
  return input.handedDown.length === 0
    ? input.handedDown
    : [...input.requested, ...input.handedDown]
}

export function statedSpeakingEffects(
  effects: TaskEffects | undefined,
): TaskEffects | undefined {
  if (effects === undefined || effects.length === 0) return effects
  const speaking = effects.filter((effect) =>
    conversationEffectTool(effect.tool),
  )
  return speaking.length === 0 ? undefined : speaking
}

export function speakingEffectsOfRoot(
  effects: TaskEffects,
  rootTaskId: string,
): TaskEffects {
  return effects.map((effect) =>
    effect.target === undefined
      ? effect
      : {
          ...effect,
          target: Object.fromEntries(
            Object.entries(effect.target).map(([field, value]) => [
              field,
              value === OWN_TASK_TARGET ? rootTaskId : value,
            ]),
          ),
        },
  )
}

export function speakingEffectsOutside(input: {
  readonly effects: TaskEffects
  readonly within: TaskEffects | undefined
}): TaskEffects {
  const within = input.within
  if (within === undefined) return []
  return input.effects.filter(
    (effect) =>
      !within.some(
        (granted) =>
          granted.tool === effect.tool &&
          Object.entries(granted.target ?? {}).every(
            ([field, value]) => effect.target?.[field] === value,
          ),
      ),
  )
}

export function widenedOutwardEffects(input: {
  readonly effects: TaskEffects | undefined
  readonly creator: {
    readonly outwardEffects?: TaskEffects | undefined
    readonly reach?: TaskReach | undefined
  }
}): TaskEffects {
  const capped = creatorCapEffects(input.creator)
  if (capped === undefined) return []
  return (input.effects ?? []).filter(
    (effect) =>
      !conversationEffectTool(effect.tool) &&
      !taskEffectsWithin({ effects: [effect], within: capped }),
  )
}
