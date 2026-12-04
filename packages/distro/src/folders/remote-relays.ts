import { Context, type Effect, type Scope } from "effect"

type RepositoryRemoteRelay = {
  readonly origin: string
  readonly url: string
}

type RepositoryRemoteRelaysApi = {
  readonly open: (
    spaceId: string,
  ) => Effect.Effect<ReadonlyArray<RepositoryRemoteRelay>, Error, Scope.Scope>
}

export class RepositoryRemoteRelays extends Context.Service<
  RepositoryRemoteRelays,
  RepositoryRemoteRelaysApi
>()("@outer/distro/RepositoryRemoteRelays") {}
