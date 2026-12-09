import { SpaceRetentionService } from "@outer/gate"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Cause, Duration, Effect, Schema } from "effect"
import * as EffectLogger from "#outer/effect/logger"
import { indexContentMentions } from "#outer/retention/named-content"
import {
  contentMentionHolders,
  outerContentCollections,
} from "#outer/database/content-mention-schema"
import { collectErasedMessageFiles } from "#outer/retention/erased-message-files"
import { getTableName } from "drizzle-orm"
import { NO_DUE_TIME, watchTableWrites } from "#outer/database/table-writes"
import * as Crypto from "@outer/utils/crypto"

const log = EffectLogger.create({ service: "space.retention.scheduler" })

const SpaceRetentionScheduleOptionsSchema = Schema.Struct({
  intervalMs: Schema.optional(
    Schema.Number.check(
      Schema.isFinite(),
      Schema.isInt(),
      Schema.isGreaterThanOrEqualTo(60_000),
    ),
  ),
  maximumJitterMs: Schema.optional(
    Schema.Number.check(
      Schema.isFinite(),
      Schema.isInt(),
      Schema.isGreaterThanOrEqualTo(0),
    ),
  ),
})
type SpaceRetentionScheduleOptions = Schema.Schema.Type<
  typeof SpaceRetentionScheduleOptionsSchema
>

const decodeOptions = Schema.decodeUnknownSync(
  SpaceRetentionScheduleOptionsSchema,
)

const CONTENT_MENTION_INDEXING_QUIET = Duration.minutes(5)

const indexContentMentionsAfterWrites = Effect.scoped(
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const writes = yield* watchTableWrites(
      database,
      contentMentionHolders.map((holder) => holder.tableName),
    )
    const drain = indexContentMentions(database).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : log.warn(
              "Content mentions could not be indexed; the next write tries again",
              { cause: Cause.pretty(cause) },
            ),
      ),
    )
    yield* drain
    return yield* writes
      .wait(NO_DUE_TIME)
      .pipe(
        Effect.andThen(Effect.sleep(CONTENT_MENTION_INDEXING_QUIET)),
        Effect.andThen(drain),
        Effect.forever,
      )
  }),
)

const collectErasedMessageFilesAfterWrites = Effect.scoped(
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const writes = yield* watchTableWrites(database, [
      getTableName(outerContentCollections),
    ])
    const collect = collectErasedMessageFiles(database).pipe(
      Effect.flatMap((collected) =>
        collected.removed + collected.kept === 0
          ? Effect.void
          : log.info("Message files nothing names any more were collected", {
              ...collected,
            }),
      ),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : log.warn(
              "Message files nothing names any more could not be collected; the next write tries again",
              { cause: Cause.pretty(cause) },
            ),
      ),
    )
    yield* collect
    return yield* writes
      .wait(NO_DUE_TIME)
      .pipe(Effect.andThen(collect), Effect.forever)
  }),
)

function scheduleLoop(
  intervalMs: number,
): Effect.Effect<void, never, SpaceRetentionService> {
  return Effect.gen(function* () {
    const retention = yield* SpaceRetentionService
    yield* retention.sweep().pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : log.warn("Scheduled Space retention sweep failed", {
              cause: Cause.pretty(cause),
            }),
      ),
    )
    yield* Effect.sleep(Duration.millis(intervalMs))
    yield* scheduleLoop(intervalMs)
  })
}

/** Resume first, then run one jittered daily scoped loop. */
export function startSpaceRetentionSchedule(
  rawOptions: SpaceRetentionScheduleOptions = {},
) {
  return Effect.gen(function* () {
    const options = decodeOptions(rawOptions, { onExcessProperty: "error" })
    const intervalMs = options.intervalMs ?? 24 * 60 * 60 * 1_000
    const maximumJitterMs = options.maximumJitterMs ?? 2 * 60 * 60 * 1_000
    const retention = yield* SpaceRetentionService
    yield* indexContentMentionsAfterWrites.pipe(
      Effect.forkScoped({ startImmediately: true }),
    )
    yield* collectErasedMessageFilesAfterWrites.pipe(
      Effect.forkScoped({ startImmediately: true }),
    )
    yield* retention.resumeIncomplete()
    const crypto = yield* Crypto.Crypto
    const random = yield* crypto.randomBytes(4)
    const randomValue =
      ((random[0] ?? 0) << 24) |
      ((random[1] ?? 0) << 16) |
      ((random[2] ?? 0) << 8) |
      (random[3] ?? 0)
    const jitterMs =
      maximumJitterMs === 0 ? 0 : Math.abs(randomValue) % (maximumJitterMs + 1)
    yield* Effect.gen(function* () {
      if (jitterMs > 0) yield* Effect.sleep(Duration.millis(jitterMs))
      yield* scheduleLoop(intervalMs)
    }).pipe(Effect.forkScoped({ startImmediately: true }), Effect.asVoid)
    yield* log.info("Scheduled per-Space retention loop started", {
      intervalMs,
      jitterMs,
    })
  })
}
