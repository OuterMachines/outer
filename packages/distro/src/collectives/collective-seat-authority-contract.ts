import type { CollectiveContextRef } from "@outer/gate/contracts/collective-context"
import type { FleetCollectiveAuthorityIdentity } from "@outer/gate/contracts/fleet-owner-public-authority"
import { Context, Data, Effect } from "effect"

export type CollectiveSeatOwnerAuthority = {
  readonly owner: CollectiveContextRef
  readonly identity: FleetCollectiveAuthorityIdentity
}
export class CollectiveSeatAuthorityError extends Data.TaggedError(
  "CollectiveSeatAuthorityError",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}
type CollectiveSeatAuthorityApi = {
  readonly resolve: (input: {
    readonly owner: CollectiveContextRef
    readonly spaceId?: string
    readonly at: string
  }) => Effect.Effect<
    CollectiveSeatOwnerAuthority,
    CollectiveSeatAuthorityError
  >
  readonly mayHold: (input: {
    readonly owner: CollectiveContextRef
    readonly computerId: string
    readonly at: string
  }) => Effect.Effect<boolean, CollectiveSeatAuthorityError>
}
export class CollectiveSeatAuthority extends Context.Service<
  CollectiveSeatAuthority,
  CollectiveSeatAuthorityApi
>()("@outer/distro/CollectiveSeatAuthority") {}
