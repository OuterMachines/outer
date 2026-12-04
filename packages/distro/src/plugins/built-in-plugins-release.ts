import {
  SqliteGatewayDatabase,
  sqliteGatewaySchema,
} from "@outer/gate-adapters/sqlite"
import { eq } from "drizzle-orm"
import { Clock, Effect, Option, Schema } from "effect"
import { ProductDistributionService } from "#outer/distribution/product-distribution"
import { currentRuntimeExecutableIdentity } from "#outer/runtime-executable/identity"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

const UPDATED_FOR_ID = "plugins.built-ins.updated-for"

const UpdatedForSchema = Schema.fromJsonString(
  Schema.Struct({ release: Schema.String }),
)
const decodeUpdatedFor = Schema.decodeUnknownOption(UpdatedForSchema)

export const runningRelease = Effect.gen(function* () {
  const distribution = yield* ProductDistributionService
  const crypto = yield* Crypto.Crypto
  const shipped = distribution.plugins
    .filter((plugin) => plugin.marketplace === undefined)
    .map(
      (plugin) =>
        `${plugin.pluginJson.id}@${plugin.integrity.artifactFingerprint}`,
    )
    .toSorted()
  const bytes = new TextEncoder().encode(
    JSON.stringify({
      executable: currentRuntimeExecutableIdentity(),
      shipped,
    }),
  )
  return Hex.encode(yield* crypto.digest("SHA-256", bytes))
}).pipe(Effect.orDie)

export const releaseUpdatedFor = Effect.gen(function* () {
  const { db } = yield* SqliteGatewayDatabase
  const row = yield* db
    .select({ data: sqliteGatewaySchema.gatewayStateSnapshots.data })
    .from(sqliteGatewaySchema.gatewayStateSnapshots)
    .where(eq(sqliteGatewaySchema.gatewayStateSnapshots.id, UPDATED_FOR_ID))
    .get()
  return Option.map(
    Option.flatMap(Option.fromNullishOr(row), (held) =>
      decodeUpdatedFor(held.data),
    ),
    (held) => held.release,
  )
})

export const recordUpdatedFor = (release: string) =>
  Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const savedAt = new Date(yield* Clock.currentTimeMillis).toISOString()
    const values = {
      version: 1,
      savedAt,
      data: JSON.stringify({ release }),
    }
    yield* db
      .insert(sqliteGatewaySchema.gatewayStateSnapshots)
      .values({ id: UPDATED_FOR_ID, ...values })
      .onConflictDoUpdate({
        target: sqliteGatewaySchema.gatewayStateSnapshots.id,
        set: values,
      })
      .run()
  })
