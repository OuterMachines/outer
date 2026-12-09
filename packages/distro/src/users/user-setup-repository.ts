import {
  pendingUserSetupState,
  USER_SETUP_STATE_SCHEMA_VERSION,
  type UserSetupState,
  UserSetupStateSchema,
  type UserSetupStateUpdateCommand,
} from "@outer/gate/contracts/user-setup"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { eq } from "drizzle-orm"
import { Effect, Context as EffectContext, Layer, Schema } from "effect"
import { outerUserSetupState } from "#outer/database/user-setup-schema"

const decodeUserSetupState = Schema.decodeUnknownSync(UserSetupStateSchema)

type UserSetupRepositoryApi = {
  readonly get: (personId: string) => Effect.Effect<UserSetupState>
}

export class UserSetupRepository extends EffectContext.Service<
  UserSetupRepository,
  UserSetupRepositoryApi
>()("@outer/distro/UserSetupRepository") {}

export function nextUserSetupState(
  command: UserSetupStateUpdateCommand,
  at: string,
): UserSetupState {
  switch (command.kind) {
    case "complete":
      return decodeUserSetupState({
        schemaVersion: USER_SETUP_STATE_SCHEMA_VERSION,
        status: "completed",
        flowVersion: command.flowVersion,
        completedAt: at,
        skippedAt: null,
      })
    case "skip":
      return decodeUserSetupState({
        schemaVersion: USER_SETUP_STATE_SCHEMA_VERSION,
        status: "skipped",
        flowVersion: command.flowVersion,
        completedAt: null,
        skippedAt: at,
      })
    case "reset":
      return pendingUserSetupState
  }
  return command satisfies never
}

export const userSetupRepositoryLayer = Layer.effect(
  UserSetupRepository,
  Effect.gen(function* () {
    const sqlite = yield* SqliteGatewayDatabase
    const db = sqlite.db

    const get: UserSetupRepositoryApi["get"] = (personId) =>
      Effect.gen(function* () {
        const row = yield* db
          .select()
          .from(outerUserSetupState)
          .where(eq(outerUserSetupState.personId, personId))
          .get()
        if (!row) return pendingUserSetupState
        return decodeUserSetupState({
          schemaVersion: USER_SETUP_STATE_SCHEMA_VERSION,
          status: row.status,
          flowVersion: row.flowVersion,
          completedAt: row.completedAt,
          skippedAt: row.skippedAt,
        })
      }).pipe(Effect.orDie)

    return UserSetupRepository.of({ get })
  }),
)
