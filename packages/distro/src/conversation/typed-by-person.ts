import type { GatewayAuthContext } from "@outer/gate/contracts/users-auth"
import type { TaskOrigin, TaskTurn } from "@outer/gate/contracts/task"

export const TYPED_BY_PERSON_KEY = "typedByPerson"

function sentFromPersonDevice(auth: GatewayAuthContext) {
  if (auth.authPrincipal === "user_access_token") return true
  if (auth.authPrincipal === "room_token") return true
  if (auth.authPrincipal !== "app_token") return false
  return auth.fleetSession === undefined
    ? auth.appPairedDevice === true
    : auth.fleetSession.principalKind === "fleet_device"
}

export function sentByPerson(auth: GatewayAuthContext | null | undefined) {
  return (
    auth !== undefined &&
    auth !== null &&
    auth.apiGrant === undefined &&
    auth.apiInvocation === undefined &&
    sentFromPersonDevice(auth)
  )
}

function personOriginKind(kind: TaskOrigin["kind"]) {
  return kind === "user" || kind === "external"
}

export function writtenByPerson(turn: {
  readonly sentBy: "person" | "runtime"
  readonly origin: Pick<TaskOrigin, "kind">
}) {
  return turn.sentBy === "person" && personOriginKind(turn.origin.kind)
}

export function typedByPerson(origin: Pick<TaskOrigin, "kind" | "metadata">) {
  return (
    personOriginKind(origin.kind) &&
    origin.metadata?.[TYPED_BY_PERSON_KEY] === true
  )
}

export function withoutTypedByPerson(metadata: TaskOrigin["metadata"]) {
  if (metadata === undefined) return undefined
  const { [TYPED_BY_PERSON_KEY]: _stamp, ...rest } = metadata
  return rest
}

export function turnWithoutTypedByPerson(turn: TaskTurn): TaskTurn {
  const metadata = withoutTypedByPerson(turn.origin.metadata)
  const { metadata: _stamped, ...origin } = turn.origin
  return {
    ...turn,
    origin:
      metadata === undefined || Object.keys(metadata).length === 0
        ? origin
        : { ...origin, metadata },
  }
}
