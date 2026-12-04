import { makeRevisionStamps } from "#outer/shared/revision-stamps"
import { isAccountSpaceId } from "@outer/gate/contracts/space-rules"

export type SpaceProjectionChangeScope =
  | { readonly spaceId: string }
  | "account"

type SpaceProjectionRevision = {
  readonly space: number
  readonly account: number
}

const SPACE_REVISIONS_KEPT = 1024
const spaceRevisions = makeRevisionStamps(SPACE_REVISIONS_KEPT)
let accountRevision = 0
let anyRevision = 0

function nextRevision(value: number): number {
  return value >= Number.MAX_SAFE_INTEGER ? 1 : value + 1
}

export function spaceProjectionRevision(
  spaceId: string,
): SpaceProjectionRevision {
  return { space: spaceRevisions.of(spaceId), account: accountRevision }
}

export function accountProjectionRevision(): number {
  return accountRevision
}

export function anySpaceProjectionRevision(): number {
  return anyRevision
}

export function reviseSpaceProjection(scope: SpaceProjectionChangeScope) {
  anyRevision = nextRevision(anyRevision)
  if (scope === "account" || isAccountSpaceId(scope.spaceId))
    accountRevision = nextRevision(accountRevision)
  else spaceRevisions.bump(scope.spaceId)
}
