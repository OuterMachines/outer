import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { inArray } from "drizzle-orm"
import { Effect, Option } from "effect"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import type { ConversationItem } from "#outer/conversation/conversation-reader"
import {
  NOTHING_HELD_ELSEWHERE,
  toolCallsWithoutOutput,
} from "#outer/conversation/transcript-text"
import { computerNamed } from "#outer/journal/person-answers"
import { outerRecords } from "#outer/lead/records-schema"

const IDS_PER_READ = 500

export function heldElsewhereOf(items: ReadonlyArray<ConversationItem>) {
  return Effect.gen(function* () {
    const entryIds = toolCallsWithoutOutput(items)
    if (entryIds.length === 0) return NOTHING_HELD_ELSEWHERE
    const { db } = yield* SqliteGatewayDatabase
    const local = yield* Effect.serviceOption(LocalComputerIdentity)
    const here = Option.isNone(local)
      ? undefined
      : Option.getOrUndefined(yield* local.value.current().pipe(Effect.option))
          ?.computerId
    const held = new Map<
      string,
      { readonly computerId: string; readonly name: string }
    >()
    const names = new Map<string, string>()
    for (let at = 0; at < entryIds.length; at += IDS_PER_READ) {
      const rows = yield* db
        .select({
          recordId: outerRecords.recordId,
          computerId: outerRecords.authorComputerId,
        })
        .from(outerRecords)
        .where(
          inArray(outerRecords.recordId, entryIds.slice(at, at + IDS_PER_READ)),
        )
        .all()
      for (const row of rows) {
        if (row.computerId === here) continue
        const name =
          names.get(row.computerId) ?? (yield* computerNamed(row.computerId))
        names.set(row.computerId, name)
        held.set(row.recordId, { computerId: row.computerId, name })
      }
    }
    return held.size === 0 ? NOTHING_HELD_ELSEWHERE : held
  }).pipe(Effect.orElseSucceed(() => NOTHING_HELD_ELSEWHERE))
}
