import {
  conversationEffectTool,
  speakingEffectsOfRoot,
  speakingEffectsOutside,
  statedSpeakingEffects,
  type TaskEffects,
  type TaskReach,
  widenedOutwardEffects,
} from "@outer/gate/contracts/task-effects"
import { Effect, Option } from "effect"

export type SpeakingHolder = {
  readonly taskId: string
  readonly rootRef: { readonly taskId: string }
  readonly outwardEffects?: TaskEffects | undefined
  readonly reach?: TaskReach | undefined
  readonly lineage?:
    | ReadonlyArray<{
        readonly relation: string
        readonly taskRef: { readonly kind: string; readonly taskId?: string }
      }>
    | undefined
}

type SpeakingHolderOf<E> = (
  taskId: string,
) => Effect.Effect<Option.Option<SpeakingHolder>, E>

export const taskSpeakingEffects = <E>(input: {
  readonly task: SpeakingHolder
  readonly taskOf: SpeakingHolderOf<E>
}) =>
  Effect.gen(function* () {
    const visited = new Set<string>()
    let current = input.task
    while (!visited.has(current.taskId)) {
      visited.add(current.taskId)
      const stated = statedSpeakingEffects(current.outwardEffects)
      if (stated !== undefined)
        return speakingEffectsOfRoot(stated, current.rootRef.taskId)
      const parentId = (
        current.lineage?.find((edge) => edge.relation === "started_from") ??
        current.lineage?.find((edge) => edge.relation === "parent")
      )?.taskRef.taskId
      if (parentId === undefined) return undefined
      const parent = yield* input.taskOf(parentId)
      if (Option.isNone(parent)) return []
      current = parent.value
    }
    return []
  })

export const widenedTaskEffects = <E>(input: {
  readonly effects: TaskEffects | undefined
  readonly creator: SpeakingHolder
  readonly taskOf: SpeakingHolderOf<E>
}) =>
  Effect.gen(function* () {
    const outward = widenedOutwardEffects({
      effects: input.effects,
      creator: input.creator,
    })
    const requested = (input.effects ?? []).filter((effect) =>
      conversationEffectTool(effect.tool),
    )
    if (requested.length === 0) return outward
    return [
      ...outward,
      ...speakingEffectsOutside({
        effects: speakingEffectsOfRoot(requested, input.creator.rootRef.taskId),
        within: yield* taskSpeakingEffects({
          task: input.creator,
          taskOf: input.taskOf,
        }),
      }),
    ]
  })
