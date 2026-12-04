import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq } from "drizzle-orm"
import { Clock, Effect } from "effect"
import { outerLocalAuthContextBindings } from "#outer/database/context-identity-schema"
import { Journal } from "#outer/journal/journal"
import { spaceDeletedKind } from "#outer/spaces/space-deleted-stream"

export function recordSpaceDeleted(input: {
  readonly spaceId: string
  readonly owner: ContextIdentityRef
}) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const bound = yield* db
      .select({ person: outerLocalAuthContextBindings.contextIdentityId })
      .from(outerLocalAuthContextBindings)
      .where(
        and(
          eq(
            outerLocalAuthContextBindings.contextIdentityId,
            input.owner.contextIdentityId,
          ),
          eq(outerLocalAuthContextBindings.status, "active"),
        ),
      )
      .get()
    if (bound === undefined) return
    const encoded = yield* spaceDeletedKind.encode({
      spaceId: input.spaceId,
      deletedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
    })
    yield* (yield* Journal)
      .commit({
        owner: input.owner,
        kind: spaceDeletedKind.kind,
        subject: input.spaceId,
        idempotencyKey: `space-deleted:${input.spaceId}`,
        input: encoded,
        author: { kind: "runtime", personId: bound.person },
        decide: Effect.succeed([
          {
            kind: spaceDeletedKind,
            value: encoded,
            changes: [],
            causes: [],
            content: [],
          },
        ]),
      })
      .pipe(Effect.catchTag("JournalCommandConflict", () => Effect.void))
  })
}
