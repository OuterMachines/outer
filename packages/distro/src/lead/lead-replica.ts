import { FleetEd25519Verifier } from "@outer/gate/contracts/fleet-fact"
import {
  LEAD_RECORD_SIGNATURE_DOMAIN,
  LEAD_WRITE_SIGNATURE_DOMAIN,
  LeadFeedEntrySchema,
  leadCanonical,
  leadChainAt,
  leadDigest,
  leadOwnerId,
  leadSignedText,
  type LeadCursor,
  type LeadFeedEntry,
  type LeadOwner,
  type LeadRecordBody,
  type LeadSignature,
  type LeadWrite,
  type LeadTerm,
  type LeadWriteBody,
} from "@outer/gate/contracts/lead"
import { LEAD_MAX_HELLO_TERMS } from "@outer/gate/contracts/lead-verbs"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  like,
  lt,
  lte,
  sql,
} from "drizzle-orm"
import {
  Clock,
  Context,
  Data,
  Effect,
  Layer,
  Option,
  PubSub,
  Result,
  Schema,
  type Scope,
} from "effect"
import {
  afterSqliteTransactionCommit,
  withSqliteTransaction,
} from "#outer/database/sqlite-transaction"
import { followFolderHeadObject } from "#outer/folders/folder-head-objects"
import { leadFeedMoved, leadFeedRewritten } from "#outer/lead/lead-feed-moved"
import { announceHistoryStale } from "#outer/history/history-stale"
import { recordsMovedInPlace } from "#outer/journal/record-rows"
import { forgetKeptTreeFrontiers } from "#outer/journal/tree-frontier"
import { forgetLastMessages } from "#outer/spaces/services/space-last-message"
import { ComputerKeyService } from "#outer/computers/computer-key"
import {
  carriedMembersOf,
  LeadFeedMembers,
  memberKeyAt,
  type FeedMembers,
} from "#outer/lead/lead-feed-members"
import {
  outerLeadWriteOutbox,
  outerRecords,
  RECORD_PENDING_POSITION,
  SET_ASIDE_HELD_NO_REVISION,
} from "#outer/lead/records-schema"
import {
  taskCheckpointChecks,
  taskCheckpointStates,
} from "#outer/lead/task-checkpoint-schema"
import { insertQueuedWrite } from "#outer/lead/write-outbox"
import {
  outerLeadBackfill,
  outerLeadTaskHeads,
  outerLeadFeed,
  outerLeadObjects,
  outerLeadTerms,
} from "#outer/lead/lead-schema"

export class LeadReplicaError extends Data.TaggedError("LeadReplicaError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

export class LeadReplicaAuthorUnknown extends Data.TaggedError(
  "LeadReplicaAuthorUnknown",
)<{
  readonly message: string
  readonly author: string
  readonly revision: number
}> {}

const FOLDER_HEAD_OBJECT_KEY = /^folder\/([^/]+)\/head$/u
const MERGED_AGAIN_KEY = /^(?:folder\/[^/]+\/head|space\/[^/]+\/rules)$/u

const decodeEntry = Schema.decodeUnknownEffect(
  Schema.fromJsonString(LeadFeedEntrySchema),
)

const zero: LeadCursor = { revision: 0, term: null, chain: null }

const UNTAKEN_DELETED_AT_ONCE = 500

type Columns = {
  readonly previousTaskRevision?: number
  readonly itemId: string | null
  readonly author: string | null
  readonly sequence: number | null
  readonly objectKey: string | null
  readonly space: string | null
  readonly task: string | null
}

const columnsOf = (entry: LeadFeedEntry): Columns => {
  const { item } = entry
  if (item.kind === "write")
    return {
      itemId: item.write.id,
      author: item.write.body.author,
      sequence: null,
      objectKey: item.write.body.key,
      space: null,
      task: null,
    }
  if (item.kind === "term")
    return {
      itemId: null,
      author: item.term.lead,
      sequence: null,
      objectKey: null,
      space: null,
      task: null,
    }
  return {
    previousTaskRevision: entry.previousTaskRevision,
    itemId: item.record.id,
    author: item.record.body.author,
    sequence: item.record.body.log.sequence,
    objectKey: null,
    space: item.record.body.space,
    task: item.record.body.task,
  }
}

type Signed = {
  readonly id: string
  readonly body: LeadRecordBody | LeadWriteBody
  readonly signature: LeadSignature
  readonly domain: string
}

const signedOf = (entry: LeadFeedEntry): Option.Option<Signed> => {
  const { item } = entry
  if (item.kind === "term") return Option.none()
  if (item.kind === "write")
    return Option.some({
      ...item.write,
      domain: LEAD_WRITE_SIGNATURE_DOMAIN,
    })
  return Option.some({
    ...item.record,
    domain: LEAD_RECORD_SIGNATURE_DOMAIN,
  })
}

type LeadBackfillState = {
  readonly hasTaskHeads: boolean
  readonly cutRevision: number
  readonly beforeRevision: number
  readonly state: "running" | "complete"
}

type LeadReplicaApi = {
  readonly held: (
    owner: LeadOwner,
  ) => Effect.Effect<LeadCursor, LeadReplicaError>
  readonly apply: (
    owner: LeadOwner,
    entries: ReadonlyArray<LeadFeedEntry>,
    snapshot?: LeadCursor,
  ) => Effect.Effect<LeadCursor, LeadReplicaError | LeadReplicaAuthorUnknown>
  readonly applyBackfill: (
    owner: LeadOwner,
    entries: ReadonlyArray<LeadFeedEntry>,
    cutRevision: number,
  ) => Effect.Effect<
    ReadonlyArray<LeadFeedEntry>,
    LeadReplicaError | LeadReplicaAuthorUnknown
  >
  readonly backfillOf: (
    owner: LeadOwner,
  ) => Effect.Effect<Option.Option<LeadBackfillState>, LeadReplicaError>
  readonly startBackfill: (
    owner: LeadOwner,
    cutRevision: number,
  ) => Effect.Effect<void, LeadReplicaError>
  readonly advanceBackfill: (
    owner: LeadOwner,
    cutRevision: number,
    beforeRevision: number,
    done: boolean,
  ) => Effect.Effect<void, LeadReplicaError>
  readonly rollBack: (
    owner: LeadOwner,
    to: LeadCursor,
    taken?: ReadonlySet<string>,
    settled?: ReadonlySet<string>,
  ) => Effect.Effect<LeadCursor, LeadReplicaError>
  readonly cursorAt: (
    owner: LeadOwner,
    revision: number,
  ) => Effect.Effect<LeadCursor, LeadReplicaError>
  readonly followHeads: (
    owner: LeadOwner,
  ) => Effect.Effect<void, LeadReplicaError>
  readonly rolledBack: Effect.Effect<
    PubSub.Subscription<string>,
    never,
    Scope.Scope
  >
  readonly terms: (
    owner: LeadOwner,
  ) => Effect.Effect<ReadonlyArray<LeadTerm>, LeadReplicaError>
  readonly repend: (
    owner: LeadOwner,
    above: number,
  ) => Effect.Effect<void, LeadReplicaError>
}

export class LeadReplica extends Context.Service<LeadReplica, LeadReplicaApi>()(
  "@outer/distro/LeadReplica",
) {}

export const leadReplicaLayer = Layer.effect(
  LeadReplica,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const keys = yield* ComputerKeyService
    const feedMembers = yield* LeadFeedMembers
    const verifier = yield* FleetEd25519Verifier
    const moved = yield* leadFeedMoved(database)
    const rollbacks = yield* PubSub.unbounded<string>()
    const db = database.db
    const failed = (message: string) => (cause: unknown) =>
      new LeadReplicaError({ message, cause })
    const stored = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.mapError(
          failed(
            "This computer's copy of the feed could not be read or written.",
          ),
        ),
      )
    const entryOf = (json: string) =>
      decodeEntry(json).pipe(
        Effect.mapError(
          failed("A feed entry this computer holds does not read."),
        ),
      )
    const cursorOf = (owner: string, revision: number | undefined) =>
      Effect.gen(function* () {
        const top = yield* stored(
          db
            .select({
              revision: outerLeadFeed.revision,
              term: outerLeadFeed.term,
              chain: outerLeadFeed.chain,
            })
            .from(outerLeadFeed)
            .where(
              revision === undefined
                ? eq(outerLeadFeed.owner, owner)
                : and(
                    eq(outerLeadFeed.owner, owner),
                    lte(outerLeadFeed.revision, revision),
                  ),
            )
            .orderBy(desc(outerLeadFeed.revision))
            .limit(1)
            .get(),
        )
        if (top === undefined) return zero
        const term = yield* stored(
          db
            .select()
            .from(outerLeadTerms)
            .where(
              and(
                eq(outerLeadTerms.owner, owner),
                eq(outerLeadTerms.term, top.term),
              ),
            )
            .get(),
        )
        if (term === undefined)
          return yield* new LeadReplicaError({
            message: `This computer's copy of the feed holds revision ${top.revision} without its term.`,
          })
        return {
          revision: top.revision,
          term: {
            term: term.term,
            lead: term.lead,
            from: term.fromRevision,
            fromChain: term.fromChain,
          },
          chain: top.chain,
        } satisfies LeadCursor
      })
    const heldOf = (owner: string) => cursorOf(owner, undefined)
    const ownKey = keys.current().pipe(Effect.option)
    const keyFor = (
      own: Option.Option<Effect.Success<ReturnType<typeof keys.current>>>,
      members: FeedMembers,
      signed: Signed,
    ) =>
      Option.isSome(own) &&
      own.value.computer.computerId === signed.body.author &&
      own.value.computerKey.keyId === signed.signature.keyId
        ? Option.some(own.value.computerKey.publicKeyMultibase)
        : Option.map(
            memberKeyAt(members, signed.body.author, signed.signature.keyId),
            (key) => key.publicKeyMultibase,
          )
    const verified = (
      key: Option.Option<string>,
      revision: number,
      signed: Signed,
    ) =>
      Effect.gen(function* () {
        const canonical = leadCanonical(signed.body)
        if (
          Result.isFailure(canonical) ||
          leadDigest(canonical.success) !== signed.id
        )
          return false
        if (Option.isNone(key))
          return yield* new LeadReplicaAuthorUnknown({
            author: signed.body.author,
            revision,
            message: `The lead sent revision ${revision} signed by ${signed.body.author} with key ${signed.signature.keyId}, which is not one of the person's computers' keys at that revision of this computer's copy of the feed.`,
          })
        return yield* verifier
          .verifyEd25519({
            payload: new TextEncoder().encode(
              leadSignedText(signed.domain, signed.id),
            ),
            publicKeyMultibase: key.value,
            signature: signed.signature.signature,
          })
          .pipe(Effect.orElseSucceed(() => false))
      })
    const insertEntry = (owner: string, entry: LeadFeedEntry) =>
      Effect.gen(function* () {
        const entryJson = JSON.stringify(entry)
        yield* stored(
          db
            .insert(outerLeadFeed)
            .values({
              owner,
              revision: entry.revision,
              term: entry.term.term,
              termLead: entry.term.lead,
              chain: entry.chain,
              kind: entry.item.kind,
              ...columnsOf(entry),
              at: entry.at,
              bytes: Buffer.byteLength(entryJson, "utf8"),
              entryJson,
            })
            .run(),
        )
        const { item } = entry
        if (item.kind === "term")
          yield* stored(
            db
              .insert(outerLeadTerms)
              .values({
                owner,
                term: item.term.term,
                lead: item.term.lead,
                fromRevision: item.term.from,
                fromChain: item.term.fromChain,
              })
              .onConflictDoNothing()
              .run(),
          )
        if (item.kind === "write") {
          const valueJson = JSON.stringify(item.write.body.value)
          yield* stored(
            db
              .insert(outerLeadObjects)
              .values({
                owner,
                key: item.write.body.key,
                valueJson,
                version: item.write.id,
                revision: entry.revision,
              })
              .onConflictDoUpdate({
                target: [outerLeadObjects.owner, outerLeadObjects.key],
                set: {
                  valueJson,
                  version: item.write.id,
                  revision: entry.revision,
                },
              })
              .run(),
          )
          const headFolder = FOLDER_HEAD_OBJECT_KEY.exec(
            item.write.body.key,
          )?.[1]
          if (headFolder !== undefined)
            yield* followFolderHeadObject(database, {
              owner,
              folderId: headFolder,
              neverBack: true,
            }).pipe(
              Effect.catch((cause) =>
                Effect.logWarning(
                  "This computer could not move its Folder's head to the head its lead took; it moves with the next change.",
                  { owner, key: item.write.body.key, cause: cause.message },
                ),
              ),
            )
        }
      })
    const announce = (owner: string) =>
      afterSqliteTransactionCommit(
        leadFeedRewritten(database, owner).pipe(
          Effect.andThen(PubSub.publish(moved, owner)),
          Effect.asVoid,
        ),
        database,
        `lead-feed-moved:${owner}`,
      )
    const apply = (
      owner: LeadOwner,
      entries: ReadonlyArray<LeadFeedEntry>,
      snapshot?: LeadCursor,
    ) =>
      Effect.gen(function* () {
        const id = leadOwnerId(owner)
        const own = yield* ownKey
        let members = yield* stored(feedMembers.now(owner))
        for (const entry of entries) {
          const signed = signedOf(entry)
          const before = members
          members = yield* stored(
            feedMembers.after(owner, members, carriedMembersOf(entry)),
          )
          if (Option.isNone(signed)) continue
          const key = Option.orElse(keyFor(own, before, signed.value), () =>
            keyFor(own, members, signed.value),
          )
          if (!(yield* verified(key, entry.revision, signed.value)))
            return yield* new LeadReplicaError({
              message: `The lead sent revision ${entry.revision} with an item whose signature does not verify for its author ${signed.value.body.author}.`,
            })
        }
        const applied = yield* withSqliteTransaction(
          Effect.gen(function* () {
            const held = yield* heldOf(id)
            let revision = held.revision
            let chain = held.chain
            let term = held.term
            for (const entry of entries) {
              const { item } = entry
              const gapped =
                snapshot !== undefined && entry.revision <= snapshot.revision
              if (
                item.kind === "term" &&
                (item.term.lead !== entry.term.lead ||
                  item.term.term !== entry.term.term ||
                  (!gapped &&
                    (item.term.from !== entry.revision - 1 ||
                      item.term.fromChain !== chain ||
                      (term !== null && item.term.term <= term.term))))
              )
                return yield* new LeadReplicaError({
                  message: `The lead sent a term at revision ${entry.revision} that is not the next term started where the feed stood, by the computer that leads it.`,
                })
              if (
                term !== null &&
                item.kind !== "term" &&
                (entry.term.term !== term.term ||
                  entry.term.lead !== term.lead) &&
                !gapped
              )
                return yield* new LeadReplicaError({
                  message: `The lead sent revision ${entry.revision} under term ${entry.term.term} of ${entry.term.lead}, which no term entry this computer holds started.`,
                })
              if (item.kind === "term") term = item.term
              const cut =
                snapshot !== undefined && entry.revision <= snapshot.revision
                  ? snapshot
                  : undefined
              if (
                cut === undefined
                  ? entry.revision !== revision + 1
                  : entry.revision <= revision
              )
                return yield* new LeadReplicaError({
                  message: `The lead sent revision ${entry.revision} where this computer holds the feed to ${revision}.`,
                })
              if (
                cut !== undefined &&
                entry.revision === cut.revision &&
                (entry.chain !== cut.chain ||
                  entry.term.term !== cut.term?.term ||
                  entry.term.lead !== cut.term.lead)
              )
                return yield* new LeadReplicaError({
                  message: `The lead sent revision ${entry.revision}, where its snapshot was cut, with another chain digest or term than the snapshot's.`,
                })
              if (
                cut === undefined &&
                leadChainAt({
                  previous: chain,
                  revision: entry.revision,
                  term: entry.term,
                  at: entry.at,
                  item: entry.item,
                }) !== entry.chain
              )
                return yield* new LeadReplicaError({
                  message: `The lead sent revision ${entry.revision} with a chain digest that does not follow the one this computer holds.`,
                })
              yield* insertEntry(id, entry)
              yield* stored(feedMembers.took(id, entry))
              revision = entry.revision
              chain = entry.chain
            }
            if (entries.length > 0) yield* announce(id)
            return yield* heldOf(id)
          }),
          database,
        )
        return applied
      })
    const applyBackfill = (
      owner: LeadOwner,
      entries: ReadonlyArray<LeadFeedEntry>,
      cutRevision: number,
    ) =>
      Effect.gen(function* () {
        if (entries.length === 0) return []
        const id = leadOwnerId(owner)
        const already = yield* stored(
          db
            .select({ revision: outerLeadFeed.revision })
            .from(outerLeadFeed)
            .where(
              and(
                eq(outerLeadFeed.owner, id),
                inArray(
                  outerLeadFeed.revision,
                  entries.map((entry) => entry.revision),
                ),
              ),
            )
            .all(),
        )
        const preHeld = new Set(already.map((row) => row.revision))
        const pending = entries.filter((entry) => !preHeld.has(entry.revision))
        if (pending.length === 0) return []
        const own = yield* ownKey
        for (const entry of pending) {
          if (entry.revision <= 0 || entry.revision > cutRevision)
            return yield* new LeadReplicaError({
              message: `Backfill sent revision ${entry.revision} outside 1..${cutRevision}.`,
            })
          const signed = signedOf(entry)
          if (Option.isNone(signed)) continue
          const membersAt = yield* stored(
            feedMembers.atRevision(owner, entry.revision),
          )
          const key = keyFor(own, membersAt, signed.value)
          if (!(yield* verified(key, entry.revision, signed.value)))
            return yield* new LeadReplicaError({
              message: `Backfill sent revision ${entry.revision} with an item whose signature does not verify for its author ${signed.value.body.author}.`,
            })
        }
        return yield* withSqliteTransaction(
          Effect.gen(function* () {
            const active = yield* stored(
              db
                .select({
                  cutRevision: outerLeadBackfill.cutRevision,
                  state: outerLeadBackfill.state,
                })
                .from(outerLeadBackfill)
                .where(eq(outerLeadBackfill.owner, id))
                .get(),
            )
            if (
              active === undefined ||
              active.cutRevision !== cutRevision ||
              active.state !== "running"
            )
              return []
            const existing = yield* stored(
              db
                .select({ revision: outerLeadFeed.revision })
                .from(outerLeadFeed)
                .where(
                  and(
                    eq(outerLeadFeed.owner, id),
                    inArray(
                      outerLeadFeed.revision,
                      pending.map((entry) => entry.revision),
                    ),
                  ),
                )
                .all(),
            )
            const heldRevs = new Set(existing.map((row) => row.revision))
            const inserted: Array<LeadFeedEntry> = []
            for (const entry of pending) {
              if (heldRevs.has(entry.revision)) continue
              const entryJson = JSON.stringify(entry)
              yield* stored(
                db
                  .insert(outerLeadFeed)
                  .values({
                    owner: id,
                    revision: entry.revision,
                    term: entry.term.term,
                    termLead: entry.term.lead,
                    chain: entry.chain,
                    kind: entry.item.kind,
                    ...columnsOf(entry),
                    at: entry.at,
                    bytes: Buffer.byteLength(entryJson, "utf8"),
                    entryJson,
                  })
                  .onConflictDoNothing()
                  .run(),
              )
              if (entry.item.kind === "term")
                yield* stored(
                  db
                    .insert(outerLeadTerms)
                    .values({
                      owner: id,
                      term: entry.item.term.term,
                      lead: entry.item.term.lead,
                      fromRevision: entry.item.term.from,
                      fromChain: entry.item.term.fromChain,
                    })
                    .onConflictDoNothing()
                    .run(),
                )
              heldRevs.add(entry.revision)
              inserted.push(entry)
            }
            return inserted
          }),
          database,
        )
      })
    const backfillOf = (owner: LeadOwner) =>
      stored(
        db
          .select({
            hasTaskHeads: outerLeadBackfill.hasTaskHeads,
            cutRevision: outerLeadBackfill.cutRevision,
            beforeRevision: outerLeadBackfill.beforeRevision,
            state: outerLeadBackfill.state,
          })
          .from(outerLeadBackfill)
          .where(eq(outerLeadBackfill.owner, leadOwnerId(owner)))
          .get(),
      ).pipe(Effect.map(Option.fromUndefinedOr))
    const startBackfill = (owner: LeadOwner, cutRevision: number) =>
      withSqliteTransaction(
        Effect.gen(function* () {
          const id = leadOwnerId(owner)
          const updatedAt = new Date(
            yield* Clock.currentTimeMillis,
          ).toISOString()
          const beforeRevision = cutRevision + 1
          yield* stored(
            db
              .insert(outerLeadBackfill)
              .values({
                owner: id,
                hasTaskHeads: true,
                cutRevision,
                beforeRevision,
                state: "running",
                updatedAt,
              })
              .onConflictDoUpdate({
                target: outerLeadBackfill.owner,
                set: {
                  cutRevision,
                  hasTaskHeads: true,
                  beforeRevision,
                  state: "running",
                  updatedAt,
                },
              })
              .run(),
          )
        }),
        database,
      )
    const advanceBackfill = (
      owner: LeadOwner,
      cutRevision: number,
      beforeRevision: number,
      done: boolean,
    ) =>
      withSqliteTransaction(
        Effect.gen(function* () {
          const id = leadOwnerId(owner)
          const updatedAt = new Date(
            yield* Clock.currentTimeMillis,
          ).toISOString()
          yield* stored(
            db
              .update(outerLeadBackfill)
              .set({
                beforeRevision,
                state: done ? "complete" : "running",
                updatedAt,
              })
              .where(
                and(
                  eq(outerLeadBackfill.owner, id),
                  eq(outerLeadBackfill.cutRevision, cutRevision),
                ),
              )
              .run(),
          )
        }),
        database,
      )
    const followKeys = (
      owner: string,
      keys: ReadonlyArray<string>,
      forwardOnly: boolean,
    ) =>
      Effect.forEach(
        keys,
        (key) => {
          const folderId = FOLDER_HEAD_OBJECT_KEY.exec(key)?.[1]
          return folderId === undefined
            ? Effect.void
            : followFolderHeadObject(database, {
                owner,
                folderId,
                forwardOnly,
              }).pipe(
                Effect.catch((cause) =>
                  Effect.logWarning(
                    "This computer could not move its Folder's head to the head in its copy of the feed; it moves with the next change.",
                    { owner, key, cause: cause.message },
                  ),
                ),
              )
        },
        { discard: true },
      )
    const writeEntryOf = (owner: string, writeId: string) =>
      stored(
        db
          .select({
            revision: outerLeadFeed.revision,
            entryJson: outerLeadFeed.entryJson,
          })
          .from(outerLeadFeed)
          .where(
            and(
              eq(outerLeadFeed.owner, owner),
              eq(outerLeadFeed.itemId, writeId),
              eq(outerLeadFeed.kind, "write"),
            ),
          )
          .get(),
      )
    const objectsAsOf = (owner: string, keep: number) =>
      Effect.gen(function* () {
        const earliest = yield* stored(
          db
            .select({
              objectKey: outerLeadFeed.objectKey,
              revision: sql<number>`min(${outerLeadFeed.revision})`,
            })
            .from(outerLeadFeed)
            .where(
              and(
                eq(outerLeadFeed.owner, owner),
                eq(outerLeadFeed.kind, "write"),
                gt(outerLeadFeed.revision, keep),
                isNotNull(outerLeadFeed.objectKey),
              ),
            )
            .groupBy(outerLeadFeed.objectKey)
            .all(),
        )
        const undone: Array<{
          readonly key: string
          readonly object: Option.Option<{
            readonly valueJson: string
            readonly version: string
            readonly revision: number
          }>
        }> = []
        for (const row of earliest) {
          if (row.objectKey === null) continue
          const first = yield* stored(
            db
              .select({ entryJson: outerLeadFeed.entryJson })
              .from(outerLeadFeed)
              .where(
                and(
                  eq(outerLeadFeed.owner, owner),
                  eq(outerLeadFeed.revision, row.revision),
                ),
              )
              .get(),
          )
          if (first === undefined) return Option.none<typeof undone>()
          const entry = yield* entryOf(first.entryJson)
          if (entry.item.kind !== "write") return Option.none<typeof undone>()
          const expected = entry.item.write.body.expected
          if (expected === null) {
            undone.push({ key: row.objectKey, object: Option.none() })
            continue
          }
          const before = yield* writeEntryOf(owner, expected)
          if (before === undefined || before.revision > keep)
            return Option.none<typeof undone>()
          const was = yield* entryOf(before.entryJson)
          if (was.item.kind !== "write") return Option.none<typeof undone>()
          undone.push({
            key: row.objectKey,
            object: Option.some({
              valueJson: JSON.stringify(was.item.write.body.value),
              version: expected,
              revision: before.revision,
            }),
          })
        }
        return Option.some(undone)
      })
    const queueOwnWritesAbove = (owner: string, held: number) =>
      Effect.gen(function* () {
        const own = yield* keys.current().pipe(Effect.option)
        if (Option.isNone(own)) return
        const rows = yield* stored(
          db
            .select({
              revision: outerLeadFeed.revision,
              author: outerLeadFeed.author,
              objectKey: outerLeadFeed.objectKey,
              entryJson: outerLeadFeed.entryJson,
            })
            .from(outerLeadFeed)
            .where(
              and(
                eq(outerLeadFeed.owner, owner),
                eq(outerLeadFeed.kind, "write"),
                gt(outerLeadFeed.revision, held),
              ),
            )
            .orderBy(asc(outerLeadFeed.revision))
            .all(),
        )
        const newest = new Map<string, (typeof rows)[number]>()
        for (const row of rows)
          if (row.objectKey !== null && MERGED_AGAIN_KEY.test(row.objectKey))
            newest.set(row.objectKey, row)
        const writes: Array<readonly [string, LeadWrite]> = []
        for (const [key, row] of [...newest].toSorted(
          ([, first], [, second]) => first.revision - second.revision,
        )) {
          if (row.author !== own.value.computer.computerId) continue
          const { item } = yield* entryOf(row.entryJson)
          if (item.kind === "write") writes.push([key, item.write])
        }
        const queuedAt = new Date(yield* Clock.currentTimeMillis).toISOString()
        const queued: Array<string> = []
        for (const [key, write] of writes) {
          const waiting = yield* stored(
            db
              .select({ writeId: outerLeadWriteOutbox.writeId })
              .from(outerLeadWriteOutbox)
              .where(
                and(
                  eq(outerLeadWriteOutbox.owner, owner),
                  eq(outerLeadWriteOutbox.objectKey, key),
                ),
              )
              .limit(1)
              .get(),
          )
          if (waiting !== undefined) continue
          yield* stored(insertQueuedWrite(database, { owner, write, queuedAt }))
          queued.push(key)
        }
        if (queued.length > 0)
          yield* Effect.logInfo(
            "This computer's copy of the feed rolled back past heads and rules it wrote; it sends them to its lead again, which takes them or has them merged again.",
            { owner, keys: queued },
          )
      })
    const putObjectsBack = (
      owner: string,
      undone: ReadonlyArray<{
        readonly key: string
        readonly object: Option.Option<{
          readonly valueJson: string
          readonly version: string
          readonly revision: number
        }>
      }>,
    ) =>
      Effect.forEach(
        undone,
        ({ key, object }) =>
          Option.match(object, {
            onNone: () =>
              stored(
                db
                  .delete(outerLeadObjects)
                  .where(
                    and(
                      eq(outerLeadObjects.owner, owner),
                      eq(outerLeadObjects.key, key),
                    ),
                  )
                  .run(),
              ),
            onSome: (held) =>
              stored(
                db
                  .insert(outerLeadObjects)
                  .values({ owner, key, ...held })
                  .onConflictDoUpdate({
                    target: [outerLeadObjects.owner, outerLeadObjects.key],
                    set: held,
                  })
                  .run(),
              ),
          }),
        { discard: true },
      )
    const pendAbove = (
      owner: string,
      keep: number,
      taken: ReadonlySet<string> = new Set(),
      settled: ReadonlySet<string> = new Set(),
    ) =>
      Effect.gen(function* () {
        const self = yield* keys.current().pipe(
          Effect.map((current) => current.computer.computerId),
          Effect.option,
        )
        const moving = yield* stored(
          db
            .select({
              recordId: outerRecords.recordId,
              scopeKind: outerRecords.scopeKind,
              scopeIdentityId: outerRecords.scopeIdentityId,
              recordRef: outerRecords.recordRef,
              recordFamily: outerRecords.recordFamily,
              recordSchemaVersion: outerRecords.recordSchemaVersion,
              state: outerRecords.state,
              author: outerRecords.authorComputerId,
              stream: outerRecords.stream,
            })
            .from(outerRecords)
            .where(
              and(
                eq(outerRecords.owner, owner),
                gt(outerRecords.position, keep),
                lt(outerRecords.position, RECORD_PENDING_POSITION),
              ),
            )
            .all(),
        )
        if (moving.length === 0) return false
        const untaken = moving
          .filter(
            (row) =>
              row.state === "set_aside" &&
              taken.has(row.recordId) &&
              (Option.isNone(self) || row.author !== self.value),
          )
          .map((row) => row.recordId)
        const untakenSet = new Set(untaken)
        const settledOwn = new Set(
          moving
            .filter(
              (row) =>
                Option.isSome(self) &&
                row.author === self.value &&
                settled.has(row.recordId),
            )
            .map((row) => row.recordId),
        )
        const toPend = moving.filter(
          (row) =>
            !untakenSet.has(row.recordId) && !settledOwn.has(row.recordId),
        )
        const toPendSetAside = toPend
          .filter((row) => row.state === "set_aside")
          .map((row) => row.recordId)
        const toPendConfirmed = toPend
          .filter((row) => row.state !== "set_aside")
          .map((row) => row.recordId)
        for (let at = 0; at < moving.length; at += UNTAKEN_DELETED_AT_ONCE)
          yield* stored(
            db
              .delete(taskCheckpointStates)
              .where(
                inArray(
                  taskCheckpointStates.recordId,
                  moving
                    .slice(at, at + UNTAKEN_DELETED_AT_ONCE)
                    .map((row) => row.recordId),
                ),
              )
              .run(),
          )
        for (let at = 0; at < untaken.length; at += UNTAKEN_DELETED_AT_ONCE)
          yield* stored(
            db
              .delete(outerRecords)
              .where(
                inArray(
                  outerRecords.recordId,
                  untaken.slice(at, at + UNTAKEN_DELETED_AT_ONCE),
                ),
              )
              .run(),
          )
        for (
          let at = 0;
          at < toPendSetAside.length;
          at += UNTAKEN_DELETED_AT_ONCE
        )
          yield* stored(
            db
              .update(outerRecords)
              .set({
                revision: SET_ASIDE_HELD_NO_REVISION,
                position: sql`${RECORD_PENDING_POSITION} + ${outerRecords.logSequence}`,
              })
              .where(
                inArray(
                  outerRecords.recordId,
                  toPendSetAside.slice(at, at + UNTAKEN_DELETED_AT_ONCE),
                ),
              )
              .run(),
          )
        for (
          let at = 0;
          at < toPendConfirmed.length;
          at += UNTAKEN_DELETED_AT_ONCE
        )
          yield* stored(
            db
              .update(outerRecords)
              .set({
                state: "pending",
                revision: null,
                position: sql`${RECORD_PENDING_POSITION} + ${outerRecords.logSequence}`,
                setAsideReason: null,
              })
              .where(
                inArray(
                  outerRecords.recordId,
                  toPendConfirmed.slice(at, at + UNTAKEN_DELETED_AT_ONCE),
                ),
              )
              .run(),
          )
        if (toPend.length > 0)
          yield* stored(recordsMovedInPlace(database, toPend))
        yield* announceHistoryStale(database, {
          taskIds: [
            ...new Set(
              moving.flatMap((row) =>
                row.stream === "task" ? [row.recordRef] : [],
              ),
            ),
          ],
          content: "all",
        })
        yield* forgetKeptTreeFrontiers(database)
        yield* forgetLastMessages(database)
        yield* Effect.logInfo(
          "Records this computer held confirmed above a revision its lead does not hold alike wait again.",
          {
            code: "records_pending_again",
            owner,
            above: keep,
            records: toPend.length,
            settledReplayed: settledOwn.size,
            retaken: untaken.length,
            keptSetAside: toPendSetAside.length,
          },
        )
        return true
      })
    const rollBack = (
      owner: LeadOwner,
      to: LeadCursor,
      taken?: ReadonlySet<string>,
      settled?: ReadonlySet<string>,
    ) =>
      withSqliteTransaction(
        Effect.gen(function* () {
          const id = leadOwnerId(owner)
          const held = yield* heldOf(id)
          if (held.revision <= to.revision) return held
          const at =
            to.revision === 0
              ? undefined
              : yield* stored(
                  db
                    .select({ chain: outerLeadFeed.chain })
                    .from(outerLeadFeed)
                    .where(
                      and(
                        eq(outerLeadFeed.owner, id),
                        eq(outerLeadFeed.revision, to.revision),
                      ),
                    )
                    .get(),
                )
          const installed = yield* backfillOf(owner)
          const crossesSparseCut =
            Option.isSome(installed) &&
            installed.value.cutRevision > to.revision
          const undone =
            !crossesSparseCut && at !== undefined && at.chain === to.chain
              ? yield* objectsAsOf(id, to.revision)
              : Option.none()
          const keep = Option.isSome(undone) ? to.revision : 0
          yield* queueOwnWritesAbove(id, keep)
          const numberedBefore = (yield* stored(feedMembers.now(owner))).records
          yield* stored(
            db
              .delete(outerLeadFeed)
              .where(
                and(
                  eq(outerLeadFeed.owner, id),
                  gt(outerLeadFeed.revision, keep),
                ),
              )
              .run(),
          )
          yield* stored(
            db
              .delete(outerLeadTerms)
              .where(
                and(
                  eq(outerLeadTerms.owner, id),
                  gte(outerLeadTerms.fromRevision, keep),
                ),
              )
              .run(),
          )
          yield* stored(
            db
              .delete(outerLeadBackfill)
              .where(
                and(
                  eq(outerLeadBackfill.owner, id),
                  gt(outerLeadBackfill.cutRevision, keep),
                ),
              )
              .run(),
          )
          yield* stored(
            db
              .delete(outerLeadTaskHeads)
              .where(
                and(
                  eq(outerLeadTaskHeads.owner, id),
                  gt(outerLeadTaskHeads.cutRevision, keep),
                ),
              )
              .run(),
          )
          yield* stored(
            db
              .delete(taskCheckpointChecks)
              .where(
                and(
                  eq(taskCheckpointChecks.owner, id),
                  gt(taskCheckpointChecks.revision, keep),
                ),
              )
              .run(),
          )
          yield* stored(feedMembers.rebuilt(id, numberedBefore))
          if (Option.isSome(undone)) {
            yield* putObjectsBack(id, undone.value)
            yield* followKeys(
              id,
              undone.value.map(({ key }) => key),
              false,
            )
          } else
            yield* stored(
              db
                .delete(outerLeadObjects)
                .where(eq(outerLeadObjects.owner, id))
                .run(),
            )
          yield* pendAbove(id, keep, taken, settled)
          yield* announce(id)
          yield* afterSqliteTransactionCommit(
            PubSub.publish(rollbacks, id).pipe(Effect.asVoid),
            database,
            `lead-replica-rolled-back:${id}`,
          )
          return yield* heldOf(id)
        }),
        database,
      )
    return LeadReplica.of({
      held: (owner) => heldOf(leadOwnerId(owner)),
      cursorAt: (owner, revision) =>
        revision === 0
          ? Effect.succeed(zero)
          : cursorOf(leadOwnerId(owner), revision),
      apply,
      applyBackfill,
      backfillOf,
      startBackfill,
      advanceBackfill,
      rollBack,
      followHeads: (owner) =>
        withSqliteTransaction(
          Effect.gen(function* () {
            const id = leadOwnerId(owner)
            const rows = yield* stored(
              db
                .select({ key: outerLeadObjects.key })
                .from(outerLeadObjects)
                .where(
                  and(
                    eq(outerLeadObjects.owner, id),
                    like(outerLeadObjects.key, "folder/%/head"),
                  ),
                )
                .all(),
            )
            yield* followKeys(
              id,
              rows.map((row) => row.key),
              false,
            )
          }),
          database,
        ),
      rolledBack: PubSub.subscribe(rollbacks),
      repend: (owner, above) =>
        withSqliteTransaction(
          Effect.gen(function* () {
            const id = leadOwnerId(owner)
            if (!(yield* pendAbove(id, above))) return
            yield* afterSqliteTransactionCommit(
              PubSub.publish(rollbacks, id).pipe(Effect.asVoid),
              database,
              `lead-replica-rolled-back:${id}`,
            )
          }),
          database,
        ),
      terms: (owner) =>
        stored(
          db
            .select()
            .from(outerLeadTerms)
            .where(eq(outerLeadTerms.owner, leadOwnerId(owner)))
            .orderBy(desc(outerLeadTerms.term))
            .limit(LEAD_MAX_HELLO_TERMS + 1)
            .all(),
        ).pipe(
          Effect.map((rows) =>
            rows.map(
              (row): LeadTerm => ({
                term: row.term,
                lead: row.lead,
                from: row.fromRevision,
                fromChain: row.fromChain,
              }),
            ),
          ),
        ),
    })
  }),
)
