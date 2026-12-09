import { taskSteeringReceiptIdentityPreimage } from "@outer/invocation-kernel/scheduler/programs/wake-commands"
import { Effect } from "effect"
import { durableIdentityDigest } from "#outer/crypto/hash"

export function taskSteeringTurnId(input: {
  readonly taskId: string
  readonly commandKey: string
}) {
  const identity = taskSteeringReceiptIdentityPreimage(input)
  return durableIdentityDigest(identity.namespace, identity.parts).pipe(
    Effect.map((digest) => `turn:steer:sha256:${digest}`),
  )
}
