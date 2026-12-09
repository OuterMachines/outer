import { BunFileSystem, BunPath } from "@effect/platform-bun"
import {
  LeadFeedEntrySchema,
  leadChainAt,
  leadOwnerId,
  type LeadCursor,
  type LeadFeedEntry,
  type LeadOwner,
} from "@outer/gate/contracts/lead"
import {
  LeadTaskHeadSchema,
  type LeadTaskHead,
} from "@outer/gate/contracts/lead-verbs"
import { outerLeadTaskHeads } from "#outer/lead/lead-schema"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Effect, Exit, Layer, Schema, Scope } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import { LeadReplica, LeadReplicaError } from "#outer/lead/lead-replica"

const zero: LeadCursor = { revision: 0, term: null, chain: null }
export const sameHistoryCursor = (a: LeadCursor, b: LeadCursor) =>
  a.revision === b.revision &&
  a.chain === b.chain &&
  a.term?.term === b.term?.term &&
  a.term?.lead === b.term?.lead &&
  a.term?.from === b.term?.from &&
  a.term?.fromChain === b.term?.fromChain

const decodeBatch = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(LeadFeedEntrySchema)),
)
const decodeHeads = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(LeadTaskHeadSchema)),
)
const invalid = (message: string) => new LeadReplicaError({ message })
const storageFailure = (cause: unknown) =>
  new LeadReplicaError({
    message: "The incoming feed history could not be stored or read.",
    cause,
  })

export const stageHistory = (
  owner: LeadOwner,
  target: LeadCursor,
  source:
    | { readonly kind: "lead"; readonly tip: boolean }
    | { readonly kind: "peer"; readonly after: LeadCursor },
) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const replica = yield* LeadReplica
    const fs = yield* FileSystem
    const path = yield* Path
    const scope = yield* Scope.fork(yield* Effect.scope)
    const directory = yield* fs
      .makeTempDirectoryScoped({ prefix: "outer-history-" })
      .pipe(Scope.provide(scope), Effect.mapError(storageFailure))
    const file = (index: number) => path.join(directory, String(index))
    const before = yield* replica.held(owner)
    if (source.kind === "peer" && !sameHistoryCursor(before, source.after))
      return yield* invalid("The local feed changed before history arrived.")
    const snapshot = source.kind === "lead" ? target : undefined
    let cursor = source.kind === "lead" ? zero : source.after
    let batches = 0
    let headBatches = 0
    let lastTask = ""
    let headsComplete = false
    const appendHeads = (heads: ReadonlyArray<LeadTaskHead>) =>
      Effect.gen(function* () {
        if (
          source.kind !== "lead" ||
          !source.tip ||
          batches !== 0 ||
          headsComplete
        )
          return yield* invalid(
            "Task heads must precede a tip snapshot's entries.",
          )
        if (heads.length === 0) {
          headsComplete = true
          return yield* Effect.void
        }
        for (const head of heads) {
          if (
            Buffer.compare(Buffer.from(head.task), Buffer.from(lastTask)) <=
              0 ||
            head.head < 1 ||
            head.head > target.revision ||
            head.records > head.head
          )
            return yield* invalid(
              "A tip snapshot's Task heads are out of order or beyond its cut.",
            )
          lastTask = head.task
        }
        yield* fs
          .writeFileString(
            path.join(directory, "heads-" + headBatches),
            JSON.stringify(heads),
          )
          .pipe(Effect.mapError(storageFailure))
        headBatches += 1
        return yield* Effect.void
      })
    const append = (entries: ReadonlyArray<LeadFeedEntry>) =>
      Effect.gen(function* () {
        if (source.kind === "lead" && source.tip && !headsComplete)
          return yield* invalid(
            "The Task manifest ended before it was complete.",
          )
        if (entries.length === 0)
          return yield* invalid(
            "An empty history batch cannot advance the feed.",
          )
        for (const entry of entries) {
          if (
            source.kind === "lead" &&
            source.tip &&
            (entry.item.kind === "record" || entry.item.kind === "set_aside") &&
            entry.item.record.body.task !== null &&
            (entry.previousTaskRevision === undefined ||
              entry.previousTaskRevision >= entry.revision)
          )
            return yield* invalid(
              "A tip Task record lacks a preceding Task revision.",
            )
          if (
            entry.revision <= cursor.revision ||
            entry.revision > target.revision
          )
            return yield* invalid(
              "The incoming history is out of order or beyond the requested revision.",
            )
          if (
            source.kind === "peer" &&
            (entry.revision !== cursor.revision + 1 ||
              entry.chain !== leadChainAt({ ...entry, previous: cursor.chain }))
          )
            return yield* invalid(
              "The peer's history does not continue the held chain.",
            )
          cursor = {
            revision: entry.revision,
            chain: entry.chain,
            term: entry.item.kind === "term" ? entry.item.term : cursor.term,
          }
        }
        yield* fs
          .writeFileString(file(batches), JSON.stringify(entries))
          .pipe(Effect.mapError(storageFailure))
        batches += 1
        return cursor.revision === target.revision
      })
    const install = withSqliteTransaction(
      Effect.gen(function* () {
        if (!sameHistoryCursor(cursor, target))
          return yield* invalid(
            "The received history does not reach the cursor named by the lead.",
          )
        if (!sameHistoryCursor(yield* replica.held(owner), before))
          return yield* invalid(
            "The local feed changed during history transfer.",
          )
        if (source.kind === "lead" && before.revision !== 0)
          yield* replica.rollBack(owner, zero)
        if (source.kind === "lead" && source.tip) {
          yield* replica.startBackfill(owner, target.revision)
          for (let index = 0; index < headBatches; index++) {
            const heads = yield* fs
              .readFileString(path.join(directory, "heads-" + index))
              .pipe(
                Effect.flatMap(decodeHeads),
                Effect.mapError(storageFailure),
              )
            // Stay below SQLite's variable limit even with the maximum-size frame.
            for (let start = 0; start < heads.length; start += 64)
              yield* database.db
                .insert(outerLeadTaskHeads)
                .values(
                  heads.slice(start, start + 64).map((head) => ({
                    ...head,
                    owner: leadOwnerId(owner),
                    cutRevision: target.revision,
                  })),
                )
                .run()
                .pipe(Effect.mapError(storageFailure))
          }
        }
        for (let index = 0; index < batches; index += 1) {
          const entries = yield* fs
            .readFileString(file(index))
            .pipe(Effect.flatMap(decodeBatch), Effect.mapError(storageFailure))
          yield* replica.apply(owner, entries, snapshot)
        }
        if (!sameHistoryCursor(yield* replica.held(owner), target))
          return yield* invalid(
            "The installed history differs from the cursor named by the lead.",
          )
        return yield* Effect.void
      }),
      database,
    ).pipe(Effect.tap(() => Scope.close(scope, Exit.void)))
    return { append, appendHeads, install }
  }).pipe(Effect.provide(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)))
