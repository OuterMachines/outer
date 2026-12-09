import { Effect, Option } from "effect"
import { standingSpaceIdOf } from "#outer/spaces/designations"

export function appReachedSpaceId(input: {
  readonly personId: string
  readonly spaceIds: Iterable<string>
  readonly spaceSlug: string
}) {
  return standingSpaceIdOf(input.personId, input.spaceSlug).pipe(
    Effect.map((named) => {
      if (Option.isNone(named)) return named
      for (const approved of input.spaceIds)
        if (approved === named.value) return named
      return Option.none<string>()
    }),
  )
}

export function appReachesSpace(input: {
  readonly personId: string
  readonly spaceIds: Iterable<string>
  readonly spaceSlug: string
}) {
  return appReachedSpaceId(input).pipe(Effect.map(Option.isSome))
}

export function appRouteReachesSpace(input: {
  readonly auth: {
    readonly personId: string
    readonly appSpaceIds?: ReadonlyArray<string> | null | undefined
    readonly appSpacesToMake?: ReadonlyArray<string> | null | undefined
  }
  readonly spaceSlug: string
  readonly making: boolean
}) {
  const auth = input.auth
  if (auth.appSpaceIds == null) return Effect.succeed(true)
  if (input.making && (auth.appSpacesToMake ?? []).includes(input.spaceSlug))
    return Effect.succeed(true)
  return appReachesSpace({
    personId: auth.personId,
    spaceIds: auth.appSpaceIds,
    spaceSlug: input.spaceSlug,
  })
}
