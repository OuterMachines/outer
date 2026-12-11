import { Effect, Schema } from "effect"
import { OuterUsersRepository } from "#outer/users/repository"

export class RuntimeTokenInstanceInactive extends Schema.TaggedError<RuntimeTokenInstanceInactive>()(
  "RuntimeTokenInstanceInactive",
  {
    message: Schema.String,
  },
) {}

export function runtimeTokenLeaseIsCurrent(runtimeTokenId: string) {
  return Effect.gen(function* () {
    const users = yield* OuterUsersRepository
    const token = yield* users.getRuntimeAuthToken(runtimeTokenId)
    if (token === null) return false
    return token.leasedByTokenId === null
      ? token.status === "active"
      : yield* users.accessTokenIsActive(token.leasedByTokenId)
  })
}
