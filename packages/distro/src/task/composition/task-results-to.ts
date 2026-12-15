import {
  TASK_RESULTS_TO_CONVERSATION,
  type TaskResultsTo,
} from "@outer/gate/contracts/task-graph"
import { Data, Effect, Option } from "effect"

export class TaskResultsToRefused extends Data.TaggedError(
  "TaskResultsToRefused",
)<{
  readonly message: string
}> {}

export function resultsToNotFound(named: string) {
  return `results_to_refused: Task ${named} was not found, so it cannot be woken by this Task's results. Nothing was asked or created.`
}

export function resultsToAnotherPersons(named: string) {
  return `results_to_refused: Task ${named} is another person's own, so this Task cannot have it woken by its results. Nothing was asked or created.`
}

type ResultsHolder = {
  readonly taskId: string
  readonly rootRef: { readonly taskId: string }
  readonly replyOnly?: boolean | undefined
  readonly standing?: boolean
  readonly identity: { readonly personId: string; readonly spaceId: string }
  readonly declaration?:
    | {
        readonly plugin?: string
        readonly key: string
        readonly member?: string
        readonly default?: true
        readonly withoutGoal?: true
      }
    | undefined
}

type ResultsToNewRoot = { readonly spaceId: string }

type ResultsToTargetSpace = {
  readonly spaceId: string
  readonly conversationTaskId: string | undefined
}

function isSpaceConversation(task: ResultsHolder) {
  return (
    task.taskId === task.rootRef.taskId &&
    task.declaration?.default === true &&
    task.declaration.withoutGoal === true
  )
}

function newRootRefusal(input: {
  readonly creator: ResultsHolder
  readonly target: ResultsHolder
  readonly named: string
  readonly newRoot: ResultsToNewRoot
}) {
  const { creator, target, named, newRoot } = input
  const wakes =
    "a new root's results wake only the conversation or one of the person's own root Tasks in the Space it is made in"
  if (target.identity.personId !== creator.identity.personId)
    return resultsToAnotherPersons(named)
  if (
    target.identity.spaceId !== creator.identity.spaceId ||
    newRoot.spaceId !== creator.identity.spaceId
  )
    return `results_to_refused: Task ${named} is in another Space than the new root, and ${wakes}. Nothing was asked or created.`
  if (target.taskId !== target.rootRef.taskId)
    return `results_to_refused: Task ${named} is a child Task, and ${wakes}; name its root Task ${target.rootRef.taskId} instead. Nothing was asked or created.`
  if (target.declaration !== undefined)
    return `results_to_refused: Task ${named} is the Space's own ${target.declaration.plugin ?? target.declaration.key} Task, not one the person made, and ${wakes}. Nothing was asked or created.`
  return undefined
}

export function resolveTaskResultsTo<E>(input: {
  readonly resultsTo: TaskResultsTo
  readonly creator: ResultsHolder
  readonly newRoot?: ResultsToNewRoot
  readonly targetSpace?: ResultsToTargetSpace
  readonly taskOf: (
    taskId: string,
  ) => Effect.Effect<Option.Option<ResultsHolder>, E>
}) {
  return Effect.gen(function* () {
    const conversation = input.resultsTo === TASK_RESULTS_TO_CONVERSATION
    const targetsOtherSpaceConversation =
      conversation &&
      input.targetSpace !== undefined &&
      input.targetSpace.spaceId !== input.creator.identity.spaceId
    const targetConversationId = targetsOtherSpaceConversation
      ? input.targetSpace.conversationTaskId
      : undefined
    if (targetsOtherSpaceConversation && targetConversationId === undefined)
      return yield* new TaskResultsToRefused({
        message: `results_to_refused: Space ${input.targetSpace.spaceId} has no conversation of yours for "conversation" to name, so nothing can be woken by this Task's results; name a Task you may message, or leave resultsTo off. Nothing was asked or created.`,
      })
    const named =
      targetConversationId !== undefined
        ? targetConversationId
        : conversation
          ? input.creator.rootRef.taskId
          : input.resultsTo
    const target =
      named === input.creator.taskId
        ? Option.some(input.creator)
        : yield* input.taskOf(named)
    if (Option.isNone(target))
      return yield* new TaskResultsToRefused({
        message: resultsToNotFound(named),
      })
    const privateTo = target.value.declaration?.member
    if (
      privateTo !== undefined &&
      privateTo !== input.creator.identity.personId
    )
      return yield* new TaskResultsToRefused({
        message: resultsToAnotherPersons(named),
      })
    if (conversation && target.value.standing !== true)
      return yield* new TaskResultsToRefused({
        message:
          'results_to_refused: there is no Space conversation above this Task to wake with "conversation"; name a Task you may message, or leave resultsTo off. Nothing was asked or created.',
      })
    if (named === input.creator.taskId) return target.value
    if (targetsOtherSpaceConversation) {
      if (input.creator.replyOnly === true)
        return yield* new TaskResultsToRefused({
          message: `results_to_refused: this Task may only reply in its own thread, so it cannot have Task ${named} woken by its results. Nothing was asked or created.`,
        })
      if (target.value.identity.personId !== input.creator.identity.personId)
        return yield* new TaskResultsToRefused({
          message: resultsToAnotherPersons(named),
        })
      if (
        target.value.identity.spaceId !== input.targetSpace.spaceId ||
        !isSpaceConversation(target.value)
      )
        return yield* new TaskResultsToRefused({
          message: `results_to_refused: Space ${input.targetSpace.spaceId} has no conversation of yours for "conversation" to name, so nothing can be woken by this Task's results; name a Task you may message, or leave resultsTo off. Nothing was asked or created.`,
        })
      return target.value
    }
    if (input.newRoot !== undefined && isSpaceConversation(input.creator)) {
      const refused = newRootRefusal({
        creator: input.creator,
        target: target.value,
        named,
        newRoot: input.newRoot,
      })
      if (refused !== undefined)
        return yield* new TaskResultsToRefused({ message: refused })
      return target.value
    }
    if (input.creator.replyOnly === true)
      return yield* new TaskResultsToRefused({
        message: `results_to_refused: this Task may only reply in its own thread, so it cannot have Task ${named} woken by its results. Nothing was asked or created.`,
      })
    if (target.value.identity.personId !== input.creator.identity.personId)
      return yield* new TaskResultsToRefused({
        message: resultsToAnotherPersons(named),
      })
    if (target.value.identity.spaceId !== input.creator.identity.spaceId)
      return yield* new TaskResultsToRefused({
        message: `results_to_refused: Task ${named} is in another Space, so this Task cannot have it woken by its results. Nothing was asked or created.`,
      })
    if (
      target.value.declaration !== undefined &&
      !isSpaceConversation(target.value)
    )
      return yield* new TaskResultsToRefused({
        message: `results_to_refused: Task ${named} is the Space's own ${target.value.declaration.plugin ?? target.value.declaration.key} Task, not one this Task may wake with its results. Nothing was asked or created.`,
      })
    return target.value
  })
}
