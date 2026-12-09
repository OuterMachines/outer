import { outerCollectiveContexts } from "#outer/database/collective-context-schema"
import { outerSharedSpaceRoomMembers } from "#outer/database/shared-space-schema"
import { desc, eq } from "drizzle-orm"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { accountSpaceIdOf } from "@outer/gate/contracts/space-rules"
import { Effect, Option, Schema } from "effect"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { spaceOwnerOf } from "#outer/spaces/space-standing"
import { OuterUsersRepository } from "#outer/users/repository"

export function personDisplayName(personId: string) {
  return Effect.gen(function* () {
    const named = yield* (yield* SpaceRulesStore)
      .current(accountSpaceIdOf({ contextIdentityId: personId }))
      .pipe(
        Effect.map((view) => view.file.person?.name ?? null),
        Effect.orElseSucceed(() => null),
      )
    if (named !== null) return Option.some(named)
    const users = yield* Effect.serviceOption(OuterUsersRepository)
    if (Option.isSome(users)) {
      const login = yield* users.value.loginOfPerson(personId)
      if (login?.id !== undefined) return Option.some(login.id)
    }
    const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
    if (Option.isSome(database)) {
      const member = yield* database.value.db
        .select({ displayName: outerSharedSpaceRoomMembers.displayName })
        .from(outerSharedSpaceRoomMembers)
        .where(eq(outerSharedSpaceRoomMembers.personId, personId))
        .orderBy(desc(outerSharedSpaceRoomMembers.updatedAt))
        .get()
        .pipe(Effect.orElseSucceed(() => undefined))
      if (member?.displayName && member.displayName.trim() !== "") {
        return Option.some(member.displayName.trim())
      }
    }
    return Option.none<string>()
  })
}

function personLabel(personId: string) {
  return personDisplayName(personId).pipe(
    Effect.map(Option.getOrElse(() => "the Space's owner")),
  )
}

const decodeCollectiveDisplay = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      display: Schema.Struct({ displayName: Schema.String }),
    }),
  ),
)

export function spaceOwnerLabel(spaceId: string) {
  return Effect.gen(function* () {
    const owner = yield* spaceOwnerOf(
      yield* SqliteGatewayDatabase,
      spaceId,
    ).pipe(Effect.orDie)
    if (owner === undefined)
      return { personId: null, name: "the Space's owner" }
    if (owner.kind !== "context_identity") {
      const held = yield* (yield* SqliteGatewayDatabase).db
        .select({ contextJson: outerCollectiveContexts.contextJson })
        .from(outerCollectiveContexts)
        .where(eq(outerCollectiveContexts.collectiveContextId, owner.id))
        .get()
        .pipe(Effect.orDie)
      const display =
        held === undefined
          ? undefined
          : Option.getOrUndefined(decodeCollectiveDisplay(held.contextJson))
      return {
        personId: null,
        name: display?.display.displayName ?? "the Space's owner",
      }
    }
    return { personId: owner.id, name: yield* personLabel(owner.id) }
  })
}
