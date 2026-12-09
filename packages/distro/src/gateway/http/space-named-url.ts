import { personRef } from "@outer/gate/contracts/context-identity"
import { Effect, Option } from "effect"
import { OuterSpacesRepository } from "#outer/spaces/repository"

const SPACE_PATH =
  /^(\/gateway\/v1\/internal\/users\/me\/spaces\/)([^/]+)(\/.*)?$/

export function urlNamingSpaceBySlug(input: {
  readonly url: URL
  readonly personId: string | null | undefined
}) {
  return Effect.gen(function* () {
    const match = SPACE_PATH.exec(input.url.pathname)
    const segment = match?.[2]
    const repository = yield* Effect.serviceOption(OuterSpacesRepository)
    if (
      match === null ||
      segment === undefined ||
      !input.personId ||
      Option.isNone(repository)
    )
      return input.url
    const named = decodeURIComponent(segment)
    const space = yield* repository.value
      .getUserSpace(personRef(input.personId), named)
      .pipe(Effect.orElseSucceed(() => null))
    if (space === null || space.slug === named) return input.url
    const url = new URL(input.url)
    url.pathname = `${match[1]}${encodeURIComponent(space.slug)}${match[3] ?? ""}`
    return url
  })
}
