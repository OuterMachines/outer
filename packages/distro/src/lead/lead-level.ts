import { Effect, Option } from "effect"
import { LeadConnections } from "#outer/lead/lead-connections"
import { TaskHolders } from "#outer/lead/task-holders"
import { SpaceRepository } from "#outer/spaces/space-repository"

export const leadLevelFor = (spaceId: string) =>
  Effect.gen(function* () {
    const connections = yield* Effect.serviceOption(LeadConnections)
    const spaces = yield* Effect.serviceOption(SpaceRepository)
    if (Option.isNone(connections) || Option.isNone(spaces)) return true
    const view = yield* connections.value.view(
      yield* spaces.value.loadSpaceOwner(spaceId),
    )
    return (
      view.caughtUp && (view.state === "leading" || view.state === "following")
    )
  }).pipe(Effect.orElseSucceed(() => false))

export const rootGraphSettledHere = (rootId: string) =>
  Effect.gen(function* () {
    const holders = yield* Effect.serviceOption(TaskHolders)
    const connections = yield* Effect.serviceOption(LeadConnections)
    if (Option.isNone(holders) || Option.isNone(connections))
      return "not_held" as const
    const claim = (yield* holders.value.heldClaims).find(
      (held) => held.taskId === rootId,
    )
    if (claim === undefined) return "not_held" as const
    const view = yield* connections.value.view(claim.owner)
    return view.cursor.revision >= claim.revision
      ? ("settled" as const)
      : ("behind" as const)
  })

export const leadComputerFor = (spaceId: string) =>
  Effect.gen(function* () {
    const connections = yield* Effect.serviceOption(LeadConnections)
    const spaces = yield* Effect.serviceOption(SpaceRepository)
    if (Option.isNone(connections) || Option.isNone(spaces)) return undefined
    const view = yield* connections.value.view(
      yield* spaces.value.loadSpaceOwner(spaceId),
    )
    return view.lead ?? undefined
  }).pipe(Effect.orElseSucceed(() => undefined))
