import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import {
  VOLUME_PROVIDER,
  VolumeCatalogSchema,
  type VolumeCatalog,
} from "@outer/gate/contracts/volume"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, gt, gte, lt } from "drizzle-orm"
import { Effect, Option, Schema } from "effect"
import { LeadClients } from "#outer/lead/lead-client"
import { outerLeadObjects as heads } from "#outer/lead/lead-schema"

export type VolumeHeadHint = {
  readonly actor: ContextIdentityRef
  readonly catalog: VolumeCatalog
  readonly here: string
  readonly version: string
}

const decode = Schema.decodeUnknownOption(
  Schema.fromJsonString(VolumeCatalogSchema),
  { onExcessProperty: "error" },
)

export function scanVolumeHeads<E, R>(
  visit: (page: readonly VolumeHeadHint[]) => Effect.Effect<void, E, R>,
) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const here = yield* (yield* LeadClients).computer
    let owner: string | undefined
    let after: string | undefined
    const size = 32
    for (;;) {
      if (owner === undefined || !after) {
        const next = yield* db
          .select({ owner: heads.owner })
          .from(heads)
          .where(owner === undefined ? undefined : gt(heads.owner, owner))
          .orderBy(heads.owner)
          .limit(1)
          .get()
        if (!next) return yield* visit([])
        owner = next.owner
      }
      const rows = yield* db
        .select({
          owner: heads.owner,
          key: heads.key,
          value: heads.valueJson,
          version: heads.version,
        })
        .from(heads)
        .where(
          and(
            eq(heads.owner, owner),
            after ? gt(heads.key, after) : gte(heads.key, "volume/"),
            lt(heads.key, "volume0"),
          ),
        )
        .orderBy(heads.owner, heads.key)
        .limit(size)
        .all()
      const page: VolumeHeadHint[] = []
      for (const row of rows) {
        const found = decode(row.value)
        if (Option.isNone(found)) continue
        const catalog = found.value
        const actor = catalog.resource.owner
        if (
          actor.kind === "context_identity" &&
          actor.contextIdentityId === row.owner &&
          catalog.resource.providerId === VOLUME_PROVIDER &&
          row.key === "volume/" + catalog.resource.id
        )
          page.push({ actor, catalog, here, version: row.version })
      }
      if (page.length) yield* visit(page)
      after = rows.length === size ? rows.at(-1)?.key : undefined
      yield* Effect.yieldNow
    }
  })
}
