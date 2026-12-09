import type { SpaceThreadPerson } from "@outer/gate/contracts/space-thread"
import { accountSpaceIdOf } from "@outer/gate/contracts/space-rules"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Effect, Option } from "effect"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { spaceAvatarForScreen } from "#outer/spaces/space-avatar"
import { spaceStanders } from "#outer/spaces/space-standing"
import { personDisplayName } from "#outer/users/person-label"

export function groupConversationPeople(spaceId: string) {
  return Effect.gen(function* () {
    const rulesStore = yield* SpaceRulesStore
    const standers = yield* spaceStanders(yield* SqliteGatewayDatabase, spaceId)
    return yield* Effect.forEach(standers, (person) =>
      Effect.gen(function* () {
        const avatar = yield* rulesStore.current(accountSpaceIdOf(person)).pipe(
          Effect.flatMap((view) => spaceAvatarForScreen(view.file.avatar)),
          Effect.map((shown) => shown ?? null),
          Effect.orElseSucceed(() => null),
        )
        const name = yield* personDisplayName(person.contextIdentityId)
        return {
          person,
          name: Option.getOrNull(
            Option.filter(name, (shown) => shown.trim() !== ""),
          ),
          avatar,
        } satisfies SpaceThreadPerson
      }),
    )
  })
}
