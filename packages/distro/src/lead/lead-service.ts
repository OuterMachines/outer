import { gatewayStoodDown } from "#outer/lead/stand-down"
import { FleetEd25519Verifier } from "@outer/gate/contracts/fleet-fact"
import {
  LEAD_HANDOFF_KEY,
  LEAD_HOLDER_GRACE_MS,
  LeadHandoffSchema,
  LEAD_CONNECTION_KEY_PREFIX,
  leadComputerOfStatusKey,
  leadConnectionKey,
  leadFolderOfHeadKey,
  leadSpaceOfRulesKey,
  leadTaskOfHolderKey,
  type LeadWrite,
  LEAD_MAX_JSON_DEPTH,
  LEAD_MAX_RECORD_BYTES,
  LEAD_MAX_WRITE_BYTES,
  LEAD_RECORD_SIGNATURE_DOMAIN,
  LEAD_WRITE_SIGNATURE_DOMAIN,
  LeadFeedEntrySchema,
  LeadJsonSchema,
  LeadRecordSchema,
  leadCanonical,
  leadChainAt,
  leadDigest,
  leadJsonDepthWithin,
  leadOwnerId,
  leadSignedText,
  leadSpaceRulesKey,
  leadTaskHolderKey,
  sameLeadOwner,
  type LeadCursor,
  type LeadFeedEntry,
  type LeadFeedItem,
  type LeadJson,
  type LeadObject,
  type LeadOwner,
  type LeadRecord,
  type LeadSetAsideReason,
  type LeadTerm,
} from "@outer/gate/contracts/lead"
import {
  LEAD_ADMISSION_KIND,
  LEAD_BIRTH_KINDS,
  LeadAppendShellSchema,
  LeadCarryClearSchema,
  LeadCarryPiecesClearSchema,
  LeadFolderHeadClearSchema,
  LeadHolderClearSchema,
  LeadRecordIdClearSchema,
  LeadSpaceRulesClearSchema,
  LeadStatementClearSchema,
  LeadStatusOffersClearSchema,
  leadTaskOfCarryKey,
} from "@outer/gate/contracts/lead-clear"
import {
  type LeadAppend,
  type LeadBackfill,
  type LeadBackfillAnswer,
  type LeadGet,
  type LeadHello,
  type LeadOpen,
  type LeadPut,
  type LeadRead,
  type LeadWatch,
  type LeadWriteRequest,
  LEAD_MAX_WATCH_ENTRIES,
  LEAD_MAX_WATCH_FRAME_BYTES,
  LEAD_WATCH_DEFAULT_RECENT_TASKS,
  LeadBackfillSchema,
  LeadGetSchema,
  LeadHelloSchema,
  LeadOpenSchema,
  LeadPutSchema,
  LeadReadSchema,
  LeadWatchSchema,
  LeadWriteRequestSchema,
  type LeadAppendAnswer,
  type LeadGetAnswer,
  type LeadHelloAnswer,
  type LeadOpenAnswer,
  type LeadPutAnswer,
  type LeadReadAnswer,
  type LeadRecordOutcome,
  type LeadRecordRefusal,
  type LeadWatchFrame,
  type LeadWriteAnswer,
  type LeadWriteRefusal,
} from "@outer/gate/contracts/lead-verbs"
import { LEAD_PROTOCOLS_SPOKEN } from "@outer/gate/contracts/lead-connection-wire"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  lt,
  lte,
  max,
  or,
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
  Stream,
} from "effect"
import {
  afterSqliteTransactionCommit,
  afterSqliteTransactionRollback,
  SqliteTransactionContext,
  withSqliteReadSnapshot,
  withSqliteTransaction,
} from "#outer/database/sqlite-transaction"
import { LeadChannels } from "#outer/lead/lead-channels"
import { LeadContent } from "#outer/lead/lead-content"
import {
  announceLeadLinked,
  intakeBehind,
} from "#outer/lead/lead-intake-signals"
import {
  forgetLeadStateWhenRewritten,
  leadFeedMoved,
} from "#outer/lead/lead-feed-moved"
import { LeadMembers, type LeadMemberKey } from "#outer/lead/lead-members"
import { taskBirthStamp } from "#outer/lead/task-birth"
import {
  legacyTaskHistoryMissing,
  taskBasisAt,
  taskHead,
} from "#outer/lead/lead-task-head"
import {
  LeadFeedMembers,
  memberKeyAt,
  membersCarriedBy,
} from "#outer/lead/lead-feed-members"
import { leadOwnerOfId } from "#outer/lead/lead-owner-of-id"
import {
  LeadOpenTasksHere,
  LeadSettingsHere,
  LeadWrittenHere,
  type LeadPolicy,
} from "#outer/lead/lead-ports"
import { tipTaskHeads } from "#outer/lead/tip-task-heads"
import {
  inlineContentsForEntries,
  readTipBatch,
  selectTipRevisions,
  serveBackfillQuery,
} from "#outer/lead/lead-backfill-serve"
import {
  leadAdmissionRow,
  leadRecordTask,
  outerLeadBackfill,
  outerLeadFeed,
  outerLeadObjects,
  outerLeadTerms,
} from "#outer/lead/lead-schema"

export class LeadError extends Data.TaggedError("LeadError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

type LeadSession = {
  readonly computer: string
  readonly owner: LeadOwner
  readonly partedAt?: number
}

type LeadApi = {
  readonly hello: (
    session: LeadSession,
    request: LeadHello,
  ) => Effect.Effect<LeadHelloAnswer, LeadError>
  readonly append: (
    session: LeadSession,
    request: LeadAppend,
    source?: "journal_commit" | "tail_replay",
  ) => Effect.Effect<LeadAppendAnswer, LeadError>
  readonly write: (
    session: LeadSession,
    request: LeadWriteRequest,
  ) => Effect.Effect<LeadWriteAnswer, LeadError>
  readonly read: (
    session: LeadSession,
    request: LeadRead,
  ) => Effect.Effect<LeadReadAnswer, LeadError>
  readonly watch: (
    session: LeadSession,
    request: LeadWatch,
  ) => Stream.Stream<LeadWatchFrame, LeadError>
  readonly backfill: (
    session: LeadSession,
    request: LeadBackfill,
  ) => Effect.Effect<LeadBackfillAnswer, LeadError>
  readonly open: (
    session: LeadSession,
    request: LeadOpen,
  ) => Effect.Effect<LeadOpenAnswer, LeadError>
  readonly put: (
    session: LeadSession,
    request: LeadPut,
  ) => Effect.Effect<LeadPutAnswer, LeadError>
  readonly get: (
    session: LeadSession,
    request: LeadGet,
  ) => Effect.Effect<LeadGetAnswer, LeadError>
  readonly handOff: (
    owner: LeadOwner,
    write: LeadWrite,
  ) => Effect.Effect<LeadWriteAnswer, LeadError>
  readonly takeBack: (owner: LeadOwner) => Effect.Effect<void>
  readonly newTerm: (owner: LeadOwner) => Effect.Effect<void>
  readonly tailLacks: (
    session: LeadSession,
    ask: {
      readonly entries: ReadonlyArray<string>
      readonly content: ReadonlyArray<string>
    },
  ) => Effect.Effect<
    {
      readonly entries: ReadonlyArray<string>
      readonly content: ReadonlyArray<string>
    },
    LeadError
  >
  readonly keepContent: (
    session: LeadSession,
    contents: ReadonlyArray<{
      readonly address: string
      readonly bytes: Uint8Array
    }>,
  ) => Effect.Effect<ReadonlyArray<string>, LeadError>
  readonly stepAside: (owner: LeadOwner, to: string) => Effect.Effect<void>
  readonly stepBack: (owner: LeadOwner) => Effect.Effect<void>
}

export class Lead extends Context.Service<Lead, LeadApi>()(
  "@outer/distro/Lead",
) {}

export type LeadHolderAttempts = {
  readonly taskId: string
  readonly holder: string
  readonly owner: string
  readonly claim: Pick<LeadObject, "revision" | "version">
}

export const LeadHolderWorkHere = Context.Reference<{
  readonly live: (taskId: string) => Effect.Effect<boolean>
  readonly liveOnHolder: (input: LeadHolderAttempts) => Effect.Effect<boolean>
}>("@outer/distro/LeadHolderWorkHere", {
  defaultValue: () => ({
    live: () => Effect.succeed(false),
    liveOnHolder: () => Effect.succeed(false),
  }),
})

const decodeEntry = Schema.decodeUnknownEffect(
  Schema.fromJsonString(LeadFeedEntrySchema),
)
const decodeFeedEntry = Schema.decodeUnknownOption(
  Schema.fromJsonString(LeadFeedEntrySchema),
)

const decodeValue = Schema.decodeUnknownEffect(
  Schema.fromJsonString(LeadJsonSchema),
)
const decodeHolder = Schema.decodeUnknownOption(LeadHolderClearSchema)
const WROTE_SINCE_KEPT = 16
const decodeHeadEntry = Schema.decodeUnknownOption(LeadFolderHeadClearSchema)
const decodeCarry = Schema.decodeUnknownOption(LeadCarryClearSchema)
const decodeCarryPieces = Schema.decodeUnknownOption(
  Schema.fromJsonString(LeadCarryPiecesClearSchema),
)
const decodeConnectionStatement = Schema.decodeUnknownOption(
  LeadStatementClearSchema,
)
const decodeHandoffValue = Schema.decodeUnknownOption(LeadHandoffSchema)
const LEAD_OWN_KEY_PREFIX = "lead/"
const TAIL_IDS_AT_ONCE = 256
const movingMessage = (to: string) =>
  `This lead is handing the lead to ${to}; send it there.`
const decodeAccess = Schema.decodeUnknownOption(LeadSpaceRulesClearSchema)
const decodeStatusOffers = Schema.decodeUnknownOption(
  LeadStatusOffersClearSchema,
)

const decodeRecordAsked = Schema.decodeUnknownEffect(LeadRecordSchema)
const decodeRecordId = Schema.decodeUnknownOption(LeadRecordIdClearSchema)
const decodeAppendAsked = Schema.decodeUnknownEffect(LeadAppendShellSchema)
const decodeWriteAsked = Schema.decodeUnknownEffect(LeadWriteRequestSchema)
const decodeReadAsked = Schema.decodeUnknownEffect(LeadReadSchema)
const decodeWatchAsked = Schema.decodeUnknownEffect(LeadWatchSchema)
const decodeBackfillAsked = Schema.decodeUnknownEffect(LeadBackfillSchema)
const decodeHelloAsked = Schema.decodeUnknownEffect(LeadHelloSchema)
const decodeOpenAsked = Schema.decodeUnknownEffect(LeadOpenSchema)
const decodePutAsked = Schema.decodeUnknownEffect(LeadPutSchema)
const decodeGetAsked = Schema.decodeUnknownEffect(LeadGetSchema)

const decoded = <I, A>(
  decode: (input: I) => Effect.Effect<A, Schema.SchemaError>,
  request: I,
  values: ReadonlyArray<LeadJson> = [],
  depth = LEAD_MAX_JSON_DEPTH,
) =>
  values.every((value) => leadJsonDepthWithin(value, depth))
    ? decode(request).pipe(
        Effect.map(Result.succeed),
        Effect.catch((issue) =>
          Effect.succeed(
            Result.fail(`The request does not decode: ${issue.message}`),
          ),
        ),
      )
    : Effect.succeed(
        Result.fail(
          `A value in the request nests deeper than ${LEAD_MAX_JSON_DEPTH} levels.`,
        ),
      )

const RECORD_DEPTH_ABOVE_VALUE = 2

const invalid = (message: string) =>
  ({ outcome: "refused", reason: "invalid", message }) as const

const absentObject = (key: string): LeadObject => ({
  key,
  value: null,
  version: null,
  revision: null,
})

const placedOutcome = (
  id: string,
  entry: LeadFeedEntry,
): Option.Option<LeadRecordOutcome> =>
  entry.item.kind === "record"
    ? Option.some({ id, outcome: "accepted", revision: entry.revision })
    : entry.item.kind === "set_aside"
      ? Option.some({
          id,
          outcome: "set_aside",
          revision: entry.revision,
          reason: entry.item.reason,
          message: entry.item.message,
        })
      : Option.none()

type NotServed = {
  readonly outcome: "refused"
  readonly reason: "not_served"
  readonly message: string
}

type WatchState = {
  readonly cursor: number
  readonly reported: number
}

type OwnerState = {
  position: Position | undefined
  moving: string | undefined
  readonly logs: Map<
    string,
    { readonly sequence: number; readonly record: string | null }
  >
  readonly objects: Map<string, LeadObject>
  readonly births: Map<string, TaskBirth>
}

type TaskBirth = { readonly author: string; readonly claim: string | null }

type Checked =
  | { readonly kind: "refused"; readonly outcome: LeadRecordOutcome }
  | { readonly kind: "placed"; readonly outcome: LeadRecordOutcome }
  | {
      readonly kind: "checked"
      readonly record: LeadRecord
      readonly ownersComputer: boolean
    }

type Position = {
  revision: number
  chain: string | null
  readonly term: LeadTerm
}

const prefixEnd = (prefix: string) => `${prefix}\u{10FFFF}`

const textBytes = (text: string) => Buffer.byteLength(text, "utf8")

export const leadLayer = Layer.effect(
  Lead,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const members = yield* LeadMembers
    const feedMembers = yield* LeadFeedMembers
    const content = yield* LeadContent
    const verifier = yield* FleetEd25519Verifier
    const writtenHere = yield* LeadWrittenHere
    const settingsHere = yield* Effect.serviceOption(LeadSettingsHere)
    const openTasksHere = yield* Effect.serviceOption(LeadOpenTasksHere)
    const policyOf = (owner: LeadOwner) =>
      Option.isNone(settingsHere)
        ? Effect.succeed<LeadPolicy>({
            keepsFiles: true,
            historyRevisions: null,
          })
        : settingsHere.value.policy(owner)
    const oldestServedOf = (policy: LeadPolicy, top: number) =>
      policy.historyRevisions === null || top <= policy.historyRevisions
        ? 0
        : Math.max(1, top - policy.historyRevisions)
    const channels = yield* Effect.serviceOption(LeadChannels)
    const workHere = yield* LeadHolderWorkHere
    const startedAt = yield* Clock.currentTimeMillis
    const moved = yield* leadFeedMoved(database)
    const db = database.db
    const failed = (message: string) => (cause: unknown) =>
      new LeadError({ message, cause })
    const selfId = members.self.pipe(
      Effect.mapError(
        failed(
          "The lead cannot answer: it could not read this computer's key, which names the computer it is and signs what it writes.",
        ),
      ),
    )
    const stored = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.mapError(
          failed("The lead's store could not be read or written."),
        ),
      )
    const nowIso = Clock.currentTimeMillis.pipe(
      Effect.map((millis) => new Date(millis).toISOString()),
    )
    const states = new Map<string, OwnerState>()
    const freshTerms = new Set<string>()
    const termStartedAt = new Map<string, number>()
    const stateOf = (owner: string) => {
      const known = states.get(owner)
      if (known !== undefined) return known
      const made: OwnerState = {
        position: undefined,
        moving: undefined,
        logs: new Map(),
        objects: new Map(),
        births: new Map(),
      }
      states.set(owner, made)
      return made
    }
    const wroteSince = new Map<
      string,
      { upTo: number; claims: Set<string>; unread: boolean }
    >()
    const forgetOwner = (owner: string) => {
      states.delete(owner)
      for (const key of wroteSince.keys())
        if (key.startsWith(`${owner}\n`)) wroteSince.delete(key)
    }
    yield* forgetLeadStateWhenRewritten(database, forgetOwner)
    const forgottenOnRollback = (owner: string) =>
      afterSqliteTransactionRollback(
        Effect.sync(() => {
          forgetOwner(owner)
        }),
        database,
        `lead-state:${owner}`,
      )
    const head = (owner: string) =>
      stored(
        db
          .select({ top: max(outerLeadFeed.revision) })
          .from(outerLeadFeed)
          .where(eq(outerLeadFeed.owner, owner))
          .get(),
      ).pipe(Effect.map((row) => row?.top ?? 0))
    const headRow = (owner: string) =>
      stored(
        db
          .select({
            revision: outerLeadFeed.revision,
            chain: outerLeadFeed.chain,
          })
          .from(outerLeadFeed)
          .where(eq(outerLeadFeed.owner, owner))
          .orderBy(desc(outerLeadFeed.revision))
          .limit(1)
          .get(),
      ).pipe(
        Effect.map((row) => ({
          revision: row?.revision ?? 0,
          chain: row?.chain ?? null,
        })),
      )
    const currentTerm = (owner: string) =>
      stored(
        db
          .select()
          .from(outerLeadTerms)
          .where(eq(outerLeadTerms.owner, owner))
          .orderBy(desc(outerLeadTerms.term))
          .limit(1)
          .get(),
      ).pipe(
        Effect.map((row) =>
          row === undefined
            ? Option.none<LeadTerm>()
            : Option.some({
                term: row.term,
                lead: row.lead,
                from: row.fromRevision,
                fromChain: row.fromChain,
              }),
        ),
      )
    const termNumbered = (owner: string, term: number) =>
      stored(
        db
          .select()
          .from(outerLeadTerms)
          .where(
            and(eq(outerLeadTerms.owner, owner), eq(outerLeadTerms.term, term)),
          )
          .get(),
      ).pipe(
        Effect.map((row) =>
          row === undefined
            ? Option.none<LeadTerm>()
            : Option.some({
                term: row.term,
                lead: row.lead,
                from: row.fromRevision,
                fromChain: row.fromChain,
              }),
        ),
      )
    const entryAt = (json: string) =>
      decodeEntry(json).pipe(
        Effect.mapError(failed("A feed entry the lead holds does not read.")),
      )
    const entryAtRevision = (owner: string, revision: number) =>
      stored(
        db
          .select({ entryJson: outerLeadFeed.entryJson })
          .from(outerLeadFeed)
          .where(
            and(
              eq(outerLeadFeed.owner, owner),
              eq(outerLeadFeed.revision, revision),
            ),
          )
          .get(),
      ).pipe(
        Effect.flatMap((row) =>
          row === undefined
            ? Effect.succeed(Option.none<LeadFeedEntry>())
            : entryAt(row.entryJson).pipe(Effect.map(Option.some)),
        ),
      )
    const placedItem = (owner: string, itemId: string) =>
      stored(
        db
          .select({ entryJson: outerLeadFeed.entryJson })
          .from(outerLeadFeed)
          .where(
            and(
              eq(outerLeadFeed.owner, owner),
              eq(outerLeadFeed.itemId, itemId),
            ),
          )
          .get(),
      ).pipe(
        Effect.flatMap((row) =>
          row === undefined
            ? Effect.succeed(Option.none<LeadFeedEntry>())
            : entryAt(row.entryJson).pipe(Effect.map(Option.some)),
        ),
      )
    const storedLogHead = (owner: string, author: string) =>
      stored(
        db
          .select({
            sequence: outerLeadFeed.sequence,
            record: outerLeadFeed.itemId,
          })
          .from(outerLeadFeed)
          .where(
            and(
              eq(outerLeadFeed.owner, owner),
              eq(outerLeadFeed.author, author),
              isNotNull(outerLeadFeed.sequence),
            ),
          )
          .orderBy(desc(outerLeadFeed.sequence))
          .limit(1)
          .get(),
      ).pipe(
        Effect.map((row) => ({
          sequence: row?.sequence ?? 0,
          record: row?.record ?? null,
        })),
      )
    const insideWriterTransaction = Effect.map(
      SqliteTransactionContext,
      (active) =>
        Option.isSome(active) &&
        active.value.database === db &&
        active.value.readOnly !== true,
    )
    const logHead = (owner: string, author: string) => {
      const known = states.get(owner)?.logs.get(author)
      if (known !== undefined) return Effect.succeed(known)
      return storedLogHead(owner, author).pipe(
        Effect.tap((found) =>
          Effect.gen(function* () {
            if (!(yield* insideWriterTransaction)) return
            yield* forgottenOnRollback(owner)
            stateOf(owner).logs.set(author, found)
          }),
        ),
      )
    }
    const objectsOf = (
      rows: ReadonlyArray<typeof outerLeadObjects.$inferSelect>,
    ) =>
      Effect.forEach(rows, (row) =>
        decodeValue(row.valueJson).pipe(
          Effect.mapError(failed("An object the lead holds does not read.")),
          Effect.map(
            (value): LeadObject => ({
              key: row.key,
              value,
              version: row.version,
              revision: row.revision,
            }),
          ),
        ),
      )
    const storedObject = (owner: string, key: string) =>
      stored(
        db
          .select()
          .from(outerLeadObjects)
          .where(
            and(
              eq(outerLeadObjects.owner, owner),
              eq(outerLeadObjects.key, key),
            ),
          )
          .all(),
      ).pipe(
        Effect.flatMap(objectsOf),
        Effect.map((objects) => objects[0] ?? absentObject(key)),
      )
    const objectNow = (owner: string, key: string) => {
      const known = states.get(owner)?.objects.get(key)
      return known === undefined
        ? storedObject(owner, key).pipe(
            Effect.tap((found) =>
              Effect.gen(function* () {
                if (!(yield* insideWriterTransaction)) return
                yield* forgottenOnRollback(owner)
                stateOf(owner).objects.set(key, found)
              }),
            ),
          )
        : Effect.succeed(known)
    }
    const verified = (
      key: LeadMemberKey,
      signature: { readonly keyId: string; readonly signature: string },
      text: string,
    ) =>
      key.keyId !== signature.keyId
        ? Effect.succeed(false)
        : verifier
            .verifyEd25519({
              payload: new TextEncoder().encode(text),
              publicKeyMultibase: key.publicKeyMultibase,
              signature: signature.signature,
            })
            .pipe(Effect.orElseSucceed(() => false))
    const rejectAfterStandDown = Effect.suspend(() =>
      Option.match(gatewayStoodDown(), {
        onNone: () => Effect.void,
        onSome: ({ sentence }) =>
          Effect.fail(new LeadError({ message: sentence })),
      }),
    )
    const served = (session: LeadSession) =>
      members
        .keyOf({ computer: session.computer, owner: session.owner })
        .pipe(Effect.map(Option.isSome))
    const notServedMessage = (session: LeadSession) =>
      `${session.computer} is not one of the computers of the owner whose feed it called.`
    const serving = <A, R>(
      session: LeadSession,
      effect: Effect.Effect<A, LeadError, R>,
    ) =>
      served(session).pipe(
        Effect.tap(() => rejectAfterStandDown),
        Effect.flatMap(
          (yes): Effect.Effect<A | NotServed, LeadError, R> =>
            yes
              ? effect
              : Effect.succeed({
                  outcome: "refused",
                  reason: "not_served",
                  message: notServedMessage(session),
                }),
        ),
      )
    const appendEntry = (
      owner: string,
      place: Position,
      item: LeadFeedItem,
      columns: {
        readonly itemId: string | null
        readonly author: string | null
        readonly sequence: number | null
        readonly objectKey: string | null
      },
    ) =>
      Effect.gen(function* () {
        yield* rejectAfterStandDown
        yield* forgottenOnRollback(owner)
        const revision = place.revision + 1
        const term = { term: place.term.term, lead: place.term.lead }
        const at = yield* nowIso
        const chain = leadChainAt({
          previous: place.chain,
          revision,
          term,
          at,
          item,
        })
        const entry: LeadFeedEntry = { revision, term, chain, at, item }
        const entryJson = JSON.stringify(entry)
        const space =
          item.kind === "record" || item.kind === "set_aside"
            ? item.record.body.space
            : null
        const task =
          item.kind === "record" || item.kind === "set_aside"
            ? item.record.body.task
            : null
        yield* stored(
          db
            .insert(outerLeadFeed)
            .values({
              owner,
              revision,
              term: place.term.term,
              termLead: place.term.lead,
              chain,
              kind: item.kind,
              itemId: columns.itemId,
              author: columns.author,
              sequence: columns.sequence,
              objectKey: columns.objectKey,
              space,
              task,
              at: entry.at,
              bytes: textBytes(entryJson),
              entryJson,
            })
            .run(),
        )
        place.revision = revision
        place.chain = chain
        yield* forgottenOnRollback(owner)
        yield* stored(feedMembers.took(owner, entry))
        stateOf(owner).position = { ...place }
        yield* afterSqliteTransactionCommit(
          PubSub.publish(moved, owner).pipe(Effect.asVoid),
          database,
          `lead-feed-moved:${owner}`,
        )
        return entry
      })
    const position = (owner: string) =>
      Effect.gen(function* () {
        const known = states.get(owner)?.position
        if (known !== undefined) return { ...known } satisfies Position
        const term = yield* currentTerm(owner)
        const top = yield* headRow(owner)
        const self = yield* selfId
        const handedOff =
          Option.isSome(term) &&
          ((yield* objectNow(owner, LEAD_HANDOFF_KEY)).revision ?? 0) >
            term.value.from
        if (
          Option.isSome(term) &&
          term.value.lead === self &&
          !handedOff &&
          !freshTerms.has(owner)
        ) {
          yield* forgottenOnRollback(owner)
          if (!termStartedAt.has(owner)) termStartedAt.set(owner, startedAt)
          const found: Position = {
            revision: top.revision,
            chain: top.chain,
            term: term.value,
          }
          stateOf(owner).position = { ...found }
          return found
        }
        const hadFreshTerm = freshTerms.has(owner)
        const priorTermStartedAt = termStartedAt.get(owner)
        yield* forgottenOnRollback(owner)
        yield* afterSqliteTransactionRollback(
          Effect.sync(() => {
            if (hadFreshTerm) freshTerms.add(owner)
            if (priorTermStartedAt === undefined) termStartedAt.delete(owner)
            else termStartedAt.set(owner, priorTermStartedAt)
          }),
          database,
          `lead-term-state:${owner}`,
        )
        const started: LeadTerm = {
          term: Option.isSome(term) ? term.value.term + 1 : 1,
          lead: self,
          from: top.revision,
          fromChain: top.chain,
        }
        yield* stored(
          db
            .insert(outerLeadTerms)
            .values({
              owner,
              term: started.term,
              lead: started.lead,
              fromRevision: started.from,
              fromChain: started.fromChain,
            })
            .run(),
        )
        freshTerms.delete(owner)
        termStartedAt.set(owner, yield* Clock.currentTimeMillis)
        const place: Position = {
          revision: top.revision,
          chain: top.chain,
          term: started,
        }
        yield* appendEntry(
          owner,
          place,
          { kind: "term", term: started },
          {
            itemId: null,
            author: started.lead,
            sequence: null,
            objectKey: null,
          },
        )
        return place
      })
    const firstAdmission = (owner: string, task: string) =>
      Effect.gen(function* () {
        const births = stateOf(owner).births
        const known = births.get(task)
        if (known !== undefined) return Option.some(known)
        const rows = yield* stored(
          db
            .select({
              author: outerLeadFeed.author,
              claim: sql<
                string | null
              >`json_extract(${outerLeadFeed.entryJson}, '$.item.record.body.claim')`,
            })
            .from(outerLeadFeed)
            .where(
              and(
                eq(outerLeadFeed.owner, owner),
                leadAdmissionRow(outerLeadFeed),
                eq(leadRecordTask(outerLeadFeed), task),
              ),
            )
            .orderBy(outerLeadFeed.revision)
            .limit(1)
            .all(),
        )
        const first = rows[0]
        if (first === undefined || first.author === null)
          return Option.none<TaskBirth>()
        const birth = { author: first.author, claim: first.claim }
        if (yield* insideWriterTransaction) {
          yield* forgottenOnRollback(owner)
          births.set(task, birth)
        }
        return Option.some(birth)
      })
    const uncontestedPriorClaim = (input: {
      readonly owner: string
      readonly taskId: string
      readonly author: string
      readonly claim: string
      readonly sameFirst: boolean
      readonly holderRevision: number | null
    }) =>
      Effect.gen(function* () {
        if (input.holderRevision === null) return false
        let claimRevision: number | undefined
        if (
          input.sameFirst &&
          input.claim === taskBirthStamp(input.taskId, input.author)
        ) {
          const birthRow = yield* stored(
            db
              .select({ revision: outerLeadFeed.revision })
              .from(outerLeadFeed)
              .where(
                and(
                  eq(outerLeadFeed.owner, input.owner),
                  leadAdmissionRow(outerLeadFeed),
                  eq(leadRecordTask(outerLeadFeed), input.taskId),
                ),
              )
              .orderBy(outerLeadFeed.revision)
              .limit(1)
              .get(),
          )
          claimRevision = birthRow?.revision
        } else {
          const claimRow = yield* stored(
            db
              .select({
                revision: outerLeadFeed.revision,
                entryJson: outerLeadFeed.entryJson,
              })
              .from(outerLeadFeed)
              .where(
                and(
                  eq(outerLeadFeed.owner, input.owner),
                  eq(outerLeadFeed.itemId, input.claim),
                  eq(outerLeadFeed.kind, "write"),
                  eq(outerLeadFeed.objectKey, leadTaskHolderKey(input.taskId)),
                ),
              )
              .limit(1)
              .get(),
          )
          if (claimRow === undefined) return false
          const claimEntry = decodeFeedEntry(claimRow.entryJson)
          if (
            Option.isNone(claimEntry) ||
            claimEntry.value.item.kind !== "write"
          )
            return false
          const claimed = decodeHolder(claimEntry.value.item.write.body.value)
          if (Option.isNone(claimed) || claimed.value.computer !== input.author)
            return false
          claimRevision = claimRow.revision
        }
        if (
          claimRevision === undefined ||
          claimRevision >= input.holderRevision
        )
          return false
        const birthStamp = taskBirthStamp(input.taskId, input.author)
        const contested = yield* stored(
          db
            .select({ revision: outerLeadFeed.revision })
            .from(outerLeadFeed)
            .where(
              and(
                eq(outerLeadFeed.owner, input.owner),
                eq(outerLeadFeed.task, input.taskId),
                eq(outerLeadFeed.kind, "record"),
                gt(outerLeadFeed.revision, claimRevision),
                sql`json_extract(${outerLeadFeed.entryJson}, '$.item.record.body.claim') IS NOT NULL`,
                sql`json_extract(${outerLeadFeed.entryJson}, '$.item.record.body.claim') <> ${input.claim}`,
                sql`NOT (${outerLeadFeed.author} = ${input.author} AND json_extract(${outerLeadFeed.entryJson}, '$.item.record.body.claim') = ${birthStamp})`,
              ),
            )
            .limit(1)
            .get(),
        )
        return contested === undefined
      })
    const setAsideReason = (
      owner: string,
      record: LeadRecord,
      ownersComputer: boolean,
      replayingTail: boolean,
    ) =>
      Effect.gen(function* () {
        const { body } = record
        const birth =
          body.task === null
            ? Option.none<TaskBirth>()
            : yield* firstAdmission(owner, body.task)
        const sameFirst = Option.exists(
          birth,
          (first) => first.author === body.author && first.claim === body.claim,
        )
        const bornOf =
          LEAD_BIRTH_KINDS.has(body.kind) &&
          sameFirst &&
          body.task !== null &&
          body.claim === taskBirthStamp(body.task, body.author)
        if (
          body.kind === LEAD_ADMISSION_KIND &&
          Option.isSome(birth) &&
          !sameFirst
        )
          return Option.some<{
            readonly reason: LeadSetAsideReason
            readonly message: string
          }>({
            reason: "claim_not_current",
            message: `Task ${body.task} was admitted first by ${birth.value.author}, so ${body.author}'s admission of it is set aside.`,
          })
        const founds = body.kind === LEAD_ADMISSION_KIND && Option.isNone(birth)
        if (body.claim !== null && body.task !== null && !bornOf && !founds) {
          const holder = yield* objectNow(owner, leadTaskHolderKey(body.task))
          const held = decodeHolder(holder.value)
          const provisional =
            ownersComputer &&
            body.owner.kind === "context_identity" &&
            sameFirst &&
            body.claim === taskBirthStamp(body.task, body.author) &&
            holder.version === null
          if (
            !provisional &&
            (holder.version !== body.claim ||
              Option.isNone(held) ||
              held.value.computer !== body.author)
          ) {
            const self = yield* selfId.pipe(Effect.option)
            const idleHolder =
              Option.isNone(held) ||
              (Option.isSome(self) &&
                held.value.computer === self.value &&
                !(yield* workHere.live(body.task)))
            const uncontested =
              replayingTail &&
              idleHolder &&
              (yield* uncontestedPriorClaim({
                owner,
                taskId: body.task,
                author: body.author,
                claim: body.claim,
                sameFirst,
                holderRevision: holder.revision,
              }))
            if (!uncontested)
              return Option.some<{
                readonly reason: LeadSetAsideReason
                readonly message: string
              }>({
                reason: "claim_not_current",
                message: `${body.author} wrote this for Task ${body.task} under a claim that is no longer the Task's current one.`,
              })
          }
        }
        if (body.space !== null && !ownersComputer) {
          const rules = yield* objectNow(owner, leadSpaceRulesKey(body.space))
          if (rules.value !== null) {
            const access = decodeAccess(rules.value)
            if (
              Option.isNone(access) ||
              (!sameLeadOwner(access.value.access.owner, body.owner) &&
                !access.value.access.members.some((member) =>
                  sameLeadOwner(member, body.owner),
                ))
            )
              return Option.some<{
                readonly reason: LeadSetAsideReason
                readonly message: string
              }>({
                reason: "not_permitted_in_space",
                message: `${body.author} is not one of the owner's computers and its owner may not write in Space ${body.space}.`,
              })
          }
        }
        return Option.none()
      })
    const precheck = (
      session: LeadSession,
      record: LeadRecord,
    ): Effect.Effect<Checked, LeadError> =>
      Effect.gen(function* () {
        const { id, body } = record
        const refuse = (
          reason: LeadRecordRefusal,
          message: string,
        ): Checked => ({
          kind: "refused",
          outcome: { id, outcome: "refused", reason, message },
        })
        if (!sameLeadOwner(body.owner, session.owner))
          return refuse(
            "invalid",
            "A record goes only into the feed of the owner it names.",
          )
        const canonical = leadCanonical(body)
        if (Result.isFailure(canonical))
          return refuse(
            "invalid",
            `The record's body is not canonical JSON: ${canonical.failure}`,
          )
        if (leadDigest(canonical.success) !== id)
          return refuse(
            "invalid",
            "The record's id is not the sha256 of its canonical body.",
          )
        const owner = leadOwnerId(session.owner)
        if (
          body.log.sequence <= (yield* logHead(owner, body.author)).sequence
        ) {
          const placed = yield* placedItem(owner, id)
          if (Option.isSome(placed)) {
            const outcome = placedOutcome(id, placed.value)
            return Option.isSome(outcome)
              ? { kind: "placed", outcome: outcome.value }
              : refuse(
                  "invalid",
                  "The id names something that is not a record.",
                )
          }
        }
        if (textBytes(canonical.success) > LEAD_MAX_RECORD_BYTES)
          return refuse(
            "invalid",
            "The record is larger than the lead takes; carry its value as content.",
          )
        if ((body.log.sequence === 1) !== (body.log.previous === null))
          return refuse(
            "invalid",
            "Only the first record of a log has no record before it.",
          )
        if (body.claim !== null && body.task === null)
          return refuse(
            "invalid",
            "A record with a claim stamp must name its Task.",
          )
        const key = yield* members.keyOf({
          computer: body.author,
          owner: body.owner,
        })
        if (Option.isNone(key))
          return refuse(
            "unknown_author",
            `${body.author} is not one of the owner's computers.`,
          )
        if (
          !(yield* verified(
            key.value,
            record.signature,
            leadSignedText(LEAD_RECORD_SIGNATURE_DOMAIN, id),
          ))
        )
          return refuse(
            "signature_invalid",
            `The signature does not verify for ${body.author}'s computer key.`,
          )
        return { kind: "checked", record, ownersComputer: true }
      })
    const authorLive = (
      body: { readonly owner: LeadOwner; readonly author: string },
      keyId: string,
      carried: Parameters<typeof feedMembers.after>[2],
    ) =>
      Effect.gen(function* () {
        if (body.owner.kind !== "context_identity") return true
        const before = yield* feedMembers.now(body.owner)
        if (Option.isSome(memberKeyAt(before, body.author, keyId))) return true
        if (carried.length === 0) return false
        const after = yield* feedMembers.after(body.owner, before, carried)
        return Option.isSome(memberKeyAt(after, body.author, keyId))
      }).pipe(
        Effect.mapError(
          failed("The lead could not read the person's members."),
        ),
      )
    const notLiveMessage = (author: string) =>
      `${author} is not one of the owner's computers at this point of the feed.`
    const placeRecord = (
      owner: string,
      place: Position,
      record: LeadRecord,
      ownersComputer: boolean,
      committingHere: string | undefined,
      replayingTail: boolean,
    ): Effect.Effect<LeadRecordOutcome, LeadError> =>
      Effect.gen(function* () {
        const { id, body } = record
        const refuse = (
          reason: LeadRecordRefusal,
          message: string,
          expected?: {
            readonly sequence: number
            readonly previous: string | null
          },
        ): LeadRecordOutcome =>
          expected === undefined
            ? { id, outcome: "refused", reason, message }
            : { id, outcome: "refused", reason, message, expected }
        const log = yield* logHead(owner, body.author)
        if (body.log.sequence <= log.sequence) {
          const placed = yield* placedItem(owner, id)
          if (Option.isSome(placed)) {
            const outcome = placedOutcome(id, placed.value)
            return Option.isSome(outcome)
              ? outcome.value
              : refuse(
                  "invalid",
                  "The id names something that is not a record.",
                )
          }
          return refuse(
            "log_conflict",
            `Position ${body.log.sequence} of ${body.author}'s log holds another record.`,
          )
        }
        if (body.log.sequence !== log.sequence + 1)
          return refuse(
            "out_of_order",
            `The lead holds ${body.author}'s log to ${log.sequence}; its next record is ${log.sequence + 1}.`,
            { sequence: log.sequence + 1, previous: log.record },
          )
        if (body.log.previous !== log.record)
          return refuse(
            "log_conflict",
            `The record does not follow the record the lead holds at position ${log.sequence} of ${body.author}'s log.`,
          )
        const cited = [...new Set(body.cites)]
        if (cited.length > 0) {
          const held = yield* stored(
            db
              .select({ kind: outerLeadFeed.kind })
              .from(outerLeadFeed)
              .where(
                and(
                  eq(outerLeadFeed.owner, owner),
                  inArray(outerLeadFeed.itemId, cited),
                ),
              )
              .all(),
          )
          if (
            held.length !== cited.length ||
            held.some(
              (row) => row.kind !== "record" && row.kind !== "set_aside",
            )
          )
            return refuse(
              "cites_missing",
              "The record cites something that is not a record in this owner's feed yet.",
            )
        }
        const aside = yield* setAsideReason(
          owner,
          record,
          ownersComputer,
          replayingTail,
        )
        const missing =
          Option.isSome(aside) || body.author === committingHere
            ? []
            : yield* content
                .absent(owner, body.content)
                .pipe(
                  Effect.mapError(
                    failed("The lead could not read its content."),
                  ),
                )
        if (missing.length > 0)
          return refuse(
            "content_missing",
            `The lead does not hold content the record names for this owner: ${missing.join(", ")}.`,
          )
        if (
          !(yield* authorLive(
            body,
            record.signature.keyId,
            Option.isSome(aside) ? [] : membersCarriedBy(body),
          ))
        )
          return refuse("unknown_author", notLiveMessage(body.author))
        const entry = yield* appendEntry(
          owner,
          place,
          Option.isSome(aside)
            ? {
                kind: "set_aside",
                record,
                reason: aside.value.reason,
                message: aside.value.message,
              }
            : { kind: "record", record },
          {
            itemId: id,
            author: body.author,
            sequence: body.log.sequence,
            objectKey: null,
          },
        )
        if (
          Option.isNone(aside) &&
          body.kind === LEAD_ADMISSION_KIND &&
          body.task !== null &&
          !stateOf(owner).births.has(body.task)
        )
          stateOf(owner).births.set(body.task, {
            author: body.author,
            claim: body.claim,
          })
        stateOf(owner).logs.set(body.author, {
          sequence: body.log.sequence,
          record: id,
        })
        return Option.isSome(aside)
          ? {
              id,
              outcome: "set_aside",
              revision: entry.revision,
              reason: aside.value.reason,
              message: aside.value.message,
            }
          : { id, outcome: "accepted", revision: entry.revision }
      })
    const recordOf = (
      record: LeadRecord,
    ): Effect.Effect<Result.Result<LeadRecord, Checked>> =>
      Effect.gen(function* () {
        const one = yield* decoded(
          decodeRecordAsked,
          record,
          [record],
          LEAD_MAX_JSON_DEPTH + RECORD_DEPTH_ABOVE_VALUE,
        )
        if (Result.isSuccess(one)) return Result.succeed(one.success)
        return Result.fail<Checked>({
          kind: "refused",
          outcome: {
            id: Option.match(decodeRecordId(record), {
              onNone: () => "",
              onSome: (named) => named.id,
            }),
            outcome: "refused",
            reason: "invalid",
            message: one.failure,
          },
        })
      })
    const append = (
      session: LeadSession,
      request: LeadAppend,
      source?: "journal_commit" | "tail_replay",
    ) =>
      serving(
        session,
        Effect.gen(function* () {
          const asked = yield* decoded(decodeAppendAsked, request)
          if (Result.isFailure(asked)) return invalid(asked.failure)
          const owner = leadOwnerId(session.owner)
          const checked: Array<{
            readonly author: string | null
            readonly check: Checked
          } | null> = []
          for (const record of request.records) {
            if (checked.some((one) => one !== null && one.author === null)) {
              checked.push(null)
              continue
            }
            const one = yield* recordOf(record)
            checked.push(
              Result.isFailure(one)
                ? { author: null, check: one.failure }
                : {
                    author: one.success.body.author,
                    check: yield* precheck(session, one.success),
                  },
            )
          }
          // In-process Journal placement stores content in the same transaction
          // after the lead assigns its revisions. Queued and wire appends must
          // already hold the content of any effective record.
          const committingHere =
            source === "journal_commit" ? yield* selfId : undefined
          const outcomes = yield* withSqliteTransaction(
            Effect.gen(function* () {
              const moving = states.get(owner)?.moving
              if (moving !== undefined)
                yield* Effect.logInfo(
                  "The moving lead refused records and named its successor.",
                  {
                    code: "moving_refused",
                    verb: "append",
                    from: session.computer,
                    records: request.records.length,
                    follows: moving,
                  },
                )
              if (moving !== undefined)
                return request.records.map(
                  (record): LeadRecordOutcome => ({
                    id: record.id,
                    outcome: "refused",
                    reason: "not_lead",
                    message: movingMessage(moving),
                    follows: moving,
                  }),
                )
              const place = yield* position(owner)
              const blocked = new Set<string>()
              const answered: Array<LeadRecordOutcome> = []
              for (const [index, record] of request.records.entries()) {
                const one = checked[index]
                if (
                  one === undefined ||
                  one === null ||
                  (one.author !== null && blocked.has(one.author))
                ) {
                  answered.push({ id: record.id, outcome: "not_tried" })
                  continue
                }
                const { check } = one
                const outcome =
                  check.kind === "checked"
                    ? yield* placeRecord(
                        owner,
                        place,
                        check.record,
                        check.ownersComputer,
                        committingHere,
                        source === "tail_replay",
                      )
                    : check.outcome
                if (outcome.outcome === "refused" && one.author !== null)
                  blocked.add(one.author)
                answered.push(outcome)
              }
              return answered
            }),
            database,
          )
          return { outcome: "appended", outcomes } satisfies LeadAppendAnswer
        }),
      )
    const refuseWrite = (
      reason: Exclude<LeadWriteRefusal, "stale_basis">,
      message: string,
      current?: LeadObject,
    ): LeadWriteAnswer =>
      current === undefined
        ? { outcome: "refused", reason, message }
        : { outcome: "refused", reason, message, current }
    const needsUpdate = (
      prior: Option.Option<{ readonly resourceRules?: boolean }>,
      next: { readonly resourceRules?: boolean },
    ) =>
      next.resourceRules === undefined &&
      Option.isSome(prior) &&
      prior.value.resourceRules === true
    const olderSpaceWriter = () =>
      refuseWrite(
        "not_permitted",
        "Update Outer before changing a Space with scoped Folders or saved workflow requirements.",
      )
    const termSeenHere = new Map<string, number>()
    const ownTime = (owner: string, revision: number | null, at: number) =>
      Effect.gen(function* () {
        const term = yield* currentTerm(owner)
        const self = yield* selfId
        if (
          Option.isSome(term) &&
          term.value.lead === self &&
          revision !== null &&
          revision > term.value.from
        )
          return Math.max(at, termStartedAt.get(owner) ?? startedAt)
        const key = `${owner}\u0000${Option.isSome(term) ? term.value.term : 0}`
        const known = termSeenHere.get(key)
        if (known !== undefined) return known
        const now = yield* Clock.currentTimeMillis
        termSeenHere.set(key, now)
        return now
      })
    const connectionEnded = (owner: string, computer: string) =>
      Effect.gen(function* () {
        const self = yield* selfId
        if (computer === self) return undefined
        const held = yield* objectNow(owner, leadConnectionKey(computer))
        const statement = decodeConnectionStatement(held.value)
        if (Option.isNone(statement)) return { at: startedAt }
        const at = yield* ownTime(
          owner,
          held.revision,
          Date.parse(statement.value.at),
        )
        if (statement.value.state === "ended")
          return statement.value.removal === undefined
            ? { at }
            : { at, removal: statement.value.removal }
        return at < startedAt ? { at: startedAt } : undefined
      })
    const holderWroteSince = (input: {
      readonly owner: string
      readonly holder: string
      readonly taskId: string
      readonly claim: string
      readonly since: number
    }) =>
      Effect.gen(function* () {
        const key = `${input.owner}\n${input.holder}\n${input.since}`
        const seen = wroteSince.get(key) ?? {
          upTo: input.since,
          claims: new Set<string>(),
          unread: false,
        }
        const rows = yield* stored(
          db
            .select({
              revision: outerLeadFeed.revision,
              entryJson: outerLeadFeed.entryJson,
            })
            .from(outerLeadFeed)
            .where(
              and(
                eq(outerLeadFeed.owner, input.owner),
                eq(outerLeadFeed.author, input.holder),
                gt(outerLeadFeed.revision, seen.upTo),
                inArray(outerLeadFeed.kind, ["record", "set_aside"]),
              ),
            )
            .all(),
        )
        for (const row of rows) {
          seen.upTo = Math.max(seen.upTo, row.revision)
          const entry = decodeFeedEntry(row.entryJson)
          if (Option.isNone(entry)) seen.unread = true
          else if (
            entry.value.item.kind === "record" ||
            entry.value.item.kind === "set_aside"
          )
            seen.claims.add(
              `${entry.value.item.record.body.task}\n${entry.value.item.record.body.claim}`,
            )
        }
        wroteSince.delete(key)
        wroteSince.set(key, seen)
        const oldest = wroteSince.keys().next()
        if (wroteSince.size > WROTE_SINCE_KEPT && oldest.done !== true)
          wroteSince.delete(oldest.value)
        return seen.unread || seen.claims.has(`${input.taskId}\n${input.claim}`)
      })
    const holderWorksHere = (input: {
      readonly owner: string
      readonly holder: string
      readonly taskId: string
      readonly claim: LeadObject
    }) =>
      Effect.gen(function* () {
        const self = yield* selfId.pipe(Effect.option)
        if (Option.isSome(self) && self.value === input.holder)
          return yield* workHere.live(input.taskId)
        return yield* workHere.liveOnHolder(input)
      })
    const holderGuard = (
      owner: string,
      body: LeadWrite["body"],
      current: LeadObject,
      partedAt: number | undefined,
    ) =>
      Effect.gen(function* () {
        if (body.key.startsWith(LEAD_CONNECTION_KEY_PREFIX)) {
          const self = yield* selfId
          if (body.author !== self)
            return refuseWrite(
              "not_permitted",
              "Only the lead writes its own statements.",
            )
          if (
            body.value !== null &&
            Option.isNone(decodeConnectionStatement(body.value))
          )
            return refuseWrite(
              "invalid",
              "A connection statement must carry a valid lead connection statement.",
            )
          return undefined
        }
        const taskId = leadTaskOfHolderKey(body.key)
        if (taskId === undefined) return undefined
        if (body.value !== null) {
          const naming = decodeHolder(body.value)
          if (Option.isNone(naming) || naming.value.computer !== body.author)
            return refuseWrite(
              "not_permitted",
              "A Task's holder is empty or names the computer that writes it.",
            )
          if (body.basis === undefined)
            return refuseWrite(
              "invalid",
              "A Task claim must name its applied basis.",
            )
          const revision = yield* stored(taskHead(database, owner, taskId))
          const head =
            revision === null
              ? null
              : yield* stored(taskBasisAt(database, owner, taskId, revision))
          if (head === null)
            return refuseWrite(
              "not_served",
              "The lead is still gathering this Task's history.",
            )
          if (
            head.revision !== body.basis.revision ||
            head.chain !== body.basis.chain
          ) {
            yield* Effect.logInfo(
              "The lead refused a Task claim on an older or different history.",
              {
                code: "stale_basis",
                taskId,
                claimant: body.author,
                basis: body.basis,
                head,
              },
            )
            return {
              outcome: "refused",
              reason: "stale_basis",
              message: "Catch up on this Task before claiming it.",
              head,
              current,
            } satisfies LeadWriteAnswer
          }
        }
        const holding = decodeHolder(current.value)
        if (Option.isNone(holding) || holding.value.computer === body.author)
          return undefined
        const ended = yield* connectionEnded(owner, holding.value.computer)
        if (ended?.removal === "told") return undefined
        const leadOwner = leadOwnerOfId(owner)
        const now = yield* Clock.currentTimeMillis
        if (
          ended?.removal === undefined &&
          Option.isSome(leadOwner) &&
          (yield* members.removed({
            owner: leadOwner.value,
            computer: holding.value.computer,
          }))
        ) {
          const removedAt = yield* feedMembers
            .removedSince(leadOwner.value, holding.value.computer)
            .pipe(
              Effect.mapError(
                failed("The lead could not read when the holder was removed."),
              ),
            )
          return Option.isSome(removedAt) &&
            (yield* ownTime(
              owner,
              removedAt.value.revision,
              removedAt.value.at,
            )) +
              LEAD_HOLDER_GRACE_MS <=
              now
            ? undefined
            : refuseWrite(
                "not_permitted",
                `The Task is held by ${holding.value.computer}, which the person's members removed just now; the lead frees what it held once it has stated that computer's connection ended, or ${LEAD_HOLDER_GRACE_MS / 1000} s after the removal reached the feed under this lead, counted on this lead's own clock.`,
                current,
              )
        }
        if (ended !== undefined && ended.at + LEAD_HOLDER_GRACE_MS <= now)
          return undefined
        if (
          partedAt !== undefined &&
          current.version !== null &&
          !(yield* holderWroteSince({
            owner,
            holder: holding.value.computer,
            taskId,
            claim: current.version,
            since: partedAt,
          })) &&
          !(yield* holderWorksHere({
            owner,
            holder: holding.value.computer,
            taskId,
            claim: current,
          }))
        )
          return undefined
        return ended !== undefined && ended.at + LEAD_HOLDER_GRACE_MS <= now
          ? undefined
          : refuseWrite(
              "not_permitted",
              `The Task is held by ${holding.value.computer}, whose connection to the lead has not been ended for ${LEAD_HOLDER_GRACE_MS / 1000} s, so only that computer changes its claim.`,
              current,
            )
      })
    const carryPiecesOf = (owner: string, address: string) =>
      Effect.gen(function* () {
        const parts: Array<Uint8Array> = []
        let offset = 0
        for (;;) {
          const answer = yield* content.get(owner, { address, offset })
          if (answer.outcome !== "content") return Option.none<Array<string>>()
          parts.push(answer.bytes)
          offset += answer.bytes.byteLength
          if (offset >= answer.size || answer.bytes.byteLength === 0) break
        }
        return Option.map(
          decodeCarryPieces(new TextDecoder().decode(Buffer.concat(parts))),
          (list) => [...list.pieces],
        )
      }).pipe(
        Effect.mapError(failed("The lead could not read a carry's pieces.")),
      )
    const carryGuard = (
      owner: string,
      body: LeadWrite["body"],
      keepsFiles: boolean,
    ) =>
      Effect.gen(function* () {
        const task = leadTaskOfCarryKey(body.key)
        if (task === undefined) return undefined
        const holder = decodeHolder(
          (yield* objectNow(owner, leadTaskHolderKey(task))).value,
        )
        if (Option.isNone(holder) || holder.value.computer !== body.author)
          return refuseWrite(
            "not_permitted",
            "A Task's carry is written only by the computer holding the Task.",
          )
        if (body.value === null) return undefined
        const carry = decodeCarry(body.value)
        if (Option.isNone(carry))
          return refuseWrite("invalid", "The value is not a Task's carry.")
        const named = [carry.value.manifest, carry.value.pieces].flatMap(
          (ref) => (ref === null ? [] : [ref.address]),
        )
        if (named.some((address) => !body.content.includes(address)))
          return refuseWrite(
            "invalid",
            "A Task's carry names its manifest and its list of pieces as content.",
          )
        if (!keepsFiles) return undefined
        if (carry.value.pieces === null) return undefined
        const pieces = yield* carryPiecesOf(owner, carry.value.pieces.address)
        if (Option.isNone(pieces))
          return refuseWrite(
            "content_missing",
            "The lead does not hold the list of pieces the Task's carry names.",
          )
        const missing = yield* content
          .absent(owner, pieces.value)
          .pipe(Effect.mapError(failed("The lead could not read its content.")))
        return missing.length === 0
          ? undefined
          : refuseWrite(
              "content_missing",
              `The lead does not hold ${missing.length} of the pieces the Task's carry names for this owner.`,
            )
      })
    const write = (session: LeadSession, request: LeadWriteRequest) =>
      serving(
        session,
        Effect.gen(function* () {
          const asked = yield* decoded(decodeWriteAsked, request, [
            request.write.body.value,
          ])
          if (Result.isFailure(asked)) return invalid(asked.failure)
          const { id, body, signature } = asked.success.write
          const owner = leadOwnerId(session.owner)
          if (!sameLeadOwner(body.owner, session.owner))
            return refuseWrite(
              "invalid",
              "A write goes only into the feed of the owner it names.",
            )
          const canonical = leadCanonical(body)
          if (Result.isFailure(canonical))
            return refuseWrite(
              "invalid",
              `The write's body is not canonical JSON: ${canonical.failure}`,
            )
          if (leadDigest(canonical.success) !== id)
            return refuseWrite(
              "invalid",
              "The write's id is not the sha256 of its canonical body.",
            )
          if (textBytes(canonical.success) > LEAD_MAX_WRITE_BYTES)
            return refuseWrite(
              "invalid",
              `A write is at most ${LEAD_MAX_WRITE_BYTES} bytes; carry a larger value as content.`,
            )
          const key = yield* members.keyOf({
            computer: body.author,
            owner: body.owner,
          })
          if (Option.isNone(key))
            return refuseWrite(
              "unknown_author",
              `${body.author} is not one of the owner's computers.`,
            )
          if (
            !(yield* verified(
              key.value,
              signature,
              leadSignedText(LEAD_WRITE_SIGNATURE_DOMAIN, id),
            ))
          )
            return refuseWrite(
              "signature_invalid",
              `The signature does not verify for ${body.author}'s computer key.`,
            )
          if (body.key.startsWith(LEAD_OWN_KEY_PREFIX))
            return refuseWrite(
              "not_permitted",
              "Only the lead writes its own hand-off, when it moves.",
            )
          if (
            body.key.startsWith("computer/") &&
            !body.key.startsWith(`computer/${body.author}/`)
          )
            return refuseWrite(
              "not_permitted",
              "A computer's own objects are written by that computer only.",
            )
          return yield* withSqliteTransaction(
            Effect.gen(function* () {
              const moving = states.get(owner)?.moving
              if (moving !== undefined)
                yield* Effect.logInfo(
                  "The moving lead refused a write and named its successor.",
                  {
                    code: "moving_refused",
                    verb: "write",
                    from: session.computer,
                    key: body.key,
                    follows: moving,
                  },
                )
              if (moving !== undefined)
                return {
                  outcome: "refused",
                  reason: "not_lead",
                  message: movingMessage(moving),
                  follows: moving,
                } satisfies LeadWriteAnswer
              const current = yield* objectNow(owner, body.key)
              if (current.version !== body.expected) {
                const placed = yield* placedItem(owner, id)
                if (Option.isSome(placed))
                  return placed.value.item.kind === "write"
                    ? ({
                        outcome: "written",
                        revision: placed.value.revision,
                        version: id,
                      } satisfies LeadWriteAnswer)
                    : refuseWrite(
                        "invalid",
                        "The id names something that is not a write.",
                      )
                return refuseWrite(
                  "version_moved",
                  `${body.key} is no longer at the version the write names.`,
                  current,
                )
              }
              const guarded = yield* holderGuard(
                owner,
                body,
                current,
                session.partedAt,
              )
              if (guarded !== undefined) return guarded
              const policy = yield* policyOf(session.owner)
              const headFolder = leadFolderOfHeadKey(body.key)
              const skipContent =
                !policy.keepsFiles &&
                (headFolder !== undefined ||
                  leadTaskOfCarryKey(body.key) !== undefined)
              if (!skipContent) {
                const missing = yield* content
                  .absent(owner, body.content)
                  .pipe(
                    Effect.mapError(
                      failed("The lead could not read its content."),
                    ),
                  )
                if (missing.length > 0)
                  return refuseWrite(
                    "content_missing",
                    `The lead does not hold content the write names for this owner: ${missing.join(", ")}.`,
                  )
              }
              if (headFolder !== undefined) {
                const announced = decodeHeadEntry(body.value)
                if (Option.isNone(announced))
                  return refuseWrite(
                    "invalid",
                    "A Folder's head names only a folder.registered or folder.head-advanced entry.",
                  )
                if (
                  needsUpdate(decodeHeadEntry(current.value), announced.value)
                )
                  return olderSpaceWriter()
                const record = yield* placedItem(owner, announced.value.entry)
                if (
                  Option.isNone(record) ||
                  record.value.item.kind !== "record"
                )
                  return refuseWrite(
                    "content_missing",
                    `The lead does not hold the record ${announced.value.entry} that announces the version this head names; the head follows it.`,
                  )
              }
              if (leadSpaceOfRulesKey(body.key) !== undefined) {
                const rules = decodeAccess(body.value)
                if (Option.isNone(rules))
                  return refuseWrite(
                    "invalid",
                    "A Space's rules object must name its owner and member access list.",
                  )
                if (needsUpdate(decodeAccess(current.value), rules.value))
                  return olderSpaceWriter()
              }
              if (
                leadComputerOfStatusKey(body.key) !== undefined &&
                body.value !== null &&
                Option.isNone(decodeStatusOffers(body.value))
              )
                return refuseWrite(
                  "invalid",
                  "A computer's status object must name the services it offers.",
                )
              const carried = yield* carryGuard(owner, body, policy.keepsFiles)
              if (carried !== undefined) return carried
              if (!(yield* authorLive(body, signature.keyId, [])))
                return refuseWrite(
                  "unknown_author",
                  notLiveMessage(body.author),
                )
              const place = yield* position(owner)
              const entry = yield* appendEntry(
                owner,
                place,
                { kind: "write", write: asked.success.write },
                {
                  itemId: id,
                  author: body.author,
                  sequence: null,
                  objectKey: body.key,
                },
              )
              const valueJson = JSON.stringify(body.value)
              yield* stored(
                db
                  .insert(outerLeadObjects)
                  .values({
                    owner,
                    key: body.key,
                    valueJson,
                    version: id,
                    revision: entry.revision,
                  })
                  .onConflictDoUpdate({
                    target: [outerLeadObjects.owner, outerLeadObjects.key],
                    set: { valueJson, version: id, revision: entry.revision },
                  })
                  .run(),
              )
              stateOf(owner).objects.set(body.key, {
                key: body.key,
                value: body.value,
                version: id,
                revision: entry.revision,
              })
              yield* writtenHere.written({ owner, key: body.key })
              return {
                outcome: "written",
                revision: entry.revision,
                version: id,
              } satisfies LeadWriteAnswer
            }),
            database,
          )
        }),
      )
    const writtenAsOf = (rows: ReadonlyArray<{ readonly entryJson: string }>) =>
      Effect.forEach(rows, (row) =>
        entryAt(row.entryJson).pipe(
          Effect.map(
            (entry): Option.Option<LeadObject> =>
              entry.item.kind === "write"
                ? Option.some({
                    key: entry.item.write.body.key,
                    value: entry.item.write.body.value,
                    version: entry.item.write.id,
                    revision: entry.revision,
                  })
                : Option.none(),
          ),
        ),
      ).pipe(Effect.map((objects) => objects.flatMap(Option.toArray)))
    const readKeysAsOf = (
      owner: string,
      keys: ReadonlyArray<string>,
      at: number,
    ) =>
      Effect.forEach(keys, (key) =>
        stored(
          db
            .select({ entryJson: outerLeadFeed.entryJson })
            .from(outerLeadFeed)
            .where(
              and(
                eq(outerLeadFeed.owner, owner),
                eq(outerLeadFeed.objectKey, key),
                lte(outerLeadFeed.revision, at),
              ),
            )
            .orderBy(desc(outerLeadFeed.revision))
            .limit(1)
            .all(),
        ).pipe(
          Effect.flatMap(writtenAsOf),
          Effect.map((found) => found[0] ?? absentObject(key)),
        ),
      )
    const read = (session: LeadSession, request: LeadRead) =>
      serving(
        session,
        Effect.gen(function* () {
          const asked = yield* decoded(decodeReadAsked, request)
          if (Result.isFailure(asked)) return invalid(asked.failure)
          const owner = leadOwnerId(session.owner)
          const ask = asked.success
          return yield* withSqliteReadSnapshot(
            Effect.gen(function* () {
              const top = yield* head(owner)
              const at = ask.at ?? top
              if (at > top)
                return {
                  outcome: "refused",
                  reason: "revision_ahead",
                  message: `The owner's feed reaches revision ${top}.`,
                } satisfies LeadReadAnswer
              if ("keys" in ask) {
                const keys = [...new Set(ask.keys)]
                if (at < top)
                  return {
                    outcome: "read",
                    revision: at,
                    objects: yield* readKeysAsOf(owner, keys, at),
                  } satisfies LeadReadAnswer
                const rows = yield* stored(
                  db
                    .select()
                    .from(outerLeadObjects)
                    .where(
                      and(
                        eq(outerLeadObjects.owner, owner),
                        inArray(outerLeadObjects.key, keys),
                      ),
                    )
                    .all(),
                )
                const held = new Map(
                  (yield* objectsOf(rows)).map((object) => [
                    object.key,
                    object,
                  ]),
                )
                return {
                  outcome: "read",
                  revision: at,
                  objects: keys.map(
                    (key) => held.get(key) ?? absentObject(key),
                  ),
                } satisfies LeadReadAnswer
              }
              const prefix = ask.prefix
              if (at === top) {
                const rows = yield* stored(
                  db
                    .select()
                    .from(outerLeadObjects)
                    .where(
                      and(
                        eq(outerLeadObjects.owner, owner),
                        gte(outerLeadObjects.key, prefix),
                        lt(outerLeadObjects.key, prefixEnd(prefix)),
                      ),
                    )
                    .orderBy(asc(outerLeadObjects.key))
                    .all(),
                )
                return {
                  outcome: "read",
                  revision: at,
                  objects: yield* objectsOf(rows),
                } satisfies LeadReadAnswer
              }
              const keys = yield* stored(
                db
                  .selectDistinct({ key: outerLeadFeed.objectKey })
                  .from(outerLeadFeed)
                  .where(
                    and(
                      eq(outerLeadFeed.owner, owner),
                      gte(outerLeadFeed.objectKey, prefix),
                      lt(outerLeadFeed.objectKey, prefixEnd(prefix)),
                      lte(outerLeadFeed.revision, at),
                    ),
                  )
                  .orderBy(asc(outerLeadFeed.objectKey))
                  .all(),
              )
              return {
                outcome: "read",
                revision: at,
                objects: yield* readKeysAsOf(
                  owner,
                  keys.flatMap((row) => (row.key === null ? [] : [row.key])),
                  at,
                ),
              } satisfies LeadReadAnswer
            }),
            database,
          )
        }),
      )
    const entriesAfter = (owner: string, after: number) =>
      Effect.gen(function* () {
        const sizes = yield* stored(
          db
            .select({
              revision: outerLeadFeed.revision,
              bytes: outerLeadFeed.bytes,
            })
            .from(outerLeadFeed)
            .where(
              and(
                eq(outerLeadFeed.owner, owner),
                gt(outerLeadFeed.revision, after),
              ),
            )
            .orderBy(asc(outerLeadFeed.revision))
            .limit(LEAD_MAX_WATCH_ENTRIES)
            .all(),
        )
        let last = after
        let total = 0
        for (const row of sizes) {
          if (last > after && total + row.bytes > LEAD_MAX_WATCH_FRAME_BYTES)
            break
          total += row.bytes
          last = row.revision
        }
        if (last === after) return []
        const rows = yield* stored(
          db
            .select({ entryJson: outerLeadFeed.entryJson })
            .from(outerLeadFeed)
            .where(
              and(
                eq(outerLeadFeed.owner, owner),
                gt(outerLeadFeed.revision, after),
                lte(outerLeadFeed.revision, last),
              ),
            )
            .orderBy(asc(outerLeadFeed.revision))
            .all(),
        )
        return yield* Effect.forEach(rows, (row) => entryAt(row.entryJson))
      })
    const zero: LeadCursor = { revision: 0, term: null, chain: null }
    const cursorAt = (owner: string, revision: number) =>
      Effect.gen(function* () {
        if (revision === 0) return Option.some(zero)
        const entry = yield* entryAtRevision(owner, revision)
        if (Option.isNone(entry)) return Option.none<LeadCursor>()
        const term = yield* termNumbered(owner, entry.value.term.term)
        return Option.isSome(term) && term.value.lead === entry.value.term.lead
          ? Option.some<LeadCursor>({
              revision,
              term: term.value,
              chain: entry.value.chain,
            })
          : Option.none<LeadCursor>()
      })
    const sameChain = (owner: string, cursor: LeadCursor) =>
      cursor.revision === 0
        ? Effect.succeed(true)
        : entryAtRevision(owner, cursor.revision).pipe(
            Effect.map(
              (entry) =>
                Option.isSome(entry) && entry.value.chain === cursor.chain,
            ),
          )
    const snapshotCut = (session: LeadSession, owner: string, after: number) =>
      Effect.gen(function* () {
        const here = yield* selfId
        if (session.computer === here) return Option.none<number>()
        const above = yield* stored(
          db
            .select({ count: count(), top: max(outerLeadFeed.revision) })
            .from(outerLeadFeed)
            .where(
              and(
                eq(outerLeadFeed.owner, owner),
                gt(outerLeadFeed.revision, after),
              ),
            )
            .get(),
        )
        const top = above?.top ?? 0
        if (top === 0 || top <= after) return Option.none<number>()
        if (after === 0) return Option.some(top)
        return (above?.count ?? 0) === top - after
          ? Option.none<number>()
          : Option.some(top)
      })
    const recordsUpTo = (owner: string, after: number, cut: number) =>
      Effect.gen(function* () {
        const rows = yield* stored(
          db
            .select({
              entryJson: outerLeadFeed.entryJson,
              bytes: outerLeadFeed.bytes,
            })
            .from(outerLeadFeed)
            .where(
              and(
                eq(outerLeadFeed.owner, owner),
                gt(outerLeadFeed.revision, after),
                lte(outerLeadFeed.revision, cut),
                or(
                  inArray(outerLeadFeed.kind, ["record", "set_aside", "term"]),
                  eq(outerLeadFeed.revision, cut),
                  eq(
                    outerLeadFeed.revision,
                    sql`(select max(newest_write.revision) from ${outerLeadFeed} as newest_write where newest_write.owner = ${outerLeadFeed.owner} and newest_write.object_key = ${outerLeadFeed.objectKey} and newest_write.revision <= ${cut})`,
                  ),
                ),
              ),
            )
            .orderBy(asc(outerLeadFeed.revision))
            .limit(LEAD_MAX_WATCH_ENTRIES)
            .all(),
        )
        const taken: Array<string> = []
        let total = 0
        for (const row of rows) {
          if (
            taken.length > 0 &&
            total + row.bytes > LEAD_MAX_WATCH_FRAME_BYTES
          )
            break
          total += row.bytes
          taken.push(row.entryJson)
        }
        return yield* Effect.forEach(taken, entryAt)
      })
    const watchRefusal = (owner: string, after: LeadCursor) =>
      Effect.gen(function* () {
        const top = yield* head(owner)
        if (after.revision > top)
          return Option.some<LeadWatchFrame>({
            kind: "refused",
            reason: "revision_ahead",
            message: `The owner's feed reaches revision ${top}, before ${after.revision}.`,
          })
        return (yield* sameChain(owner, after))
          ? Option.none<LeadWatchFrame>()
          : Option.some<LeadWatchFrame>({
              kind: "refused",
              reason: "diverged",
              message: `The owner's feed holds other entries at revision ${after.revision} than the cursor's.`,
            })
      })
    const watch = (session: LeadSession, request: LeadWatch) =>
      Stream.unwrap(
        Effect.gen(function* () {
          if (!(yield* served(session)))
            return Stream.succeed<LeadWatchFrame>({
              kind: "refused",
              reason: "not_served",
              message: notServedMessage(session),
            })
          const asked = yield* decoded(decodeWatchAsked, request)
          if (Result.isFailure(asked))
            return Stream.succeed<LeadWatchFrame>({
              kind: "refused",
              reason: "invalid",
              message: asked.failure,
            })
          const owner = leadOwnerId(session.owner)
          const signals = yield* PubSub.subscribe(moved)
          const policy = yield* policyOf(session.owner)
          const here = yield* selfId
          const top = yield* head(owner)
          const oldest = oldestServedOf(policy, top)
          if (
            session.computer !== here &&
            !(
              asked.success.snapshotFromLead &&
              asked.success.after.revision === 0
            ) &&
            oldest > 0 &&
            asked.success.after.revision < oldest
          ) {
            const oldestCursor = yield* cursorAt(owner, oldest)
            return Stream.succeed<LeadWatchFrame>({
              kind: "refused",
              reason: "revision_compacted",
              message: `This lead serves history from revision ${oldest} onward; catch up to revision ${oldest} from another of your computers first.`,
              ...(Option.isSome(oldestCursor)
                ? { oldest: oldestCursor.value }
                : {}),
            })
          }
          const refusal = yield* watchRefusal(owner, asked.success.after)
          if (Option.isSome(refusal)) return Stream.succeed(refusal.value)
          const cut = yield* snapshotCut(
            session,
            owner,
            asked.success.after.revision,
          )
          const inlineBytes = asked.success.inlineContentBytes ?? 0
          const step = (
            state: WatchState,
          ): Effect.Effect<readonly [LeadWatchFrame, WatchState], LeadError> =>
            Effect.gen(function* () {
              for (;;) {
                const entries = yield* entriesAfter(owner, state.cursor)
                const last = entries.at(-1)
                if (last !== undefined) {
                  const contents = yield* inlineContentsForEntries({
                    content,
                    owner,
                    entries,
                    maxBlobBytes: inlineBytes,
                    maxTotalBytes: 3_000_000,
                  })
                  return [
                    {
                      kind: "entries",
                      entries,
                      ...(contents === undefined ? {} : { contents }),
                    },
                    { cursor: last.revision, reported: state.reported },
                  ] as const
                }
                if (state.reported !== state.cursor)
                  return [
                    { kind: "caught_up", revision: state.cursor },
                    { cursor: state.cursor, reported: state.cursor },
                  ] as const
                yield* PubSub.take(signals)
              }
            })
          const tail = (from: number) =>
            Stream.unfold<WatchState, LeadWatchFrame, LeadError, never>(
              { cursor: from, reported: -1 },
              step,
            )
          if (Option.isNone(cut)) return tail(asked.success.after.revision)
          const cursor = yield* cursorAt(owner, cut.value)
          if (Option.isNone(cursor))
            return Stream.fail(
              new LeadError({
                message: `The lead holds no cursor at revision ${cut.value} to cut a snapshot at.`,
              }),
            )
          const installedBackfill = yield* stored(
            db
              .select({
                state: outerLeadBackfill.state,
                hasTaskHeads: outerLeadBackfill.hasTaskHeads,
              })
              .from(outerLeadBackfill)
              .where(eq(outerLeadBackfill.owner, owner))
              .get(),
          )
          if (
            installedBackfill?.hasTaskHeads === false &&
            (yield* stored(legacyTaskHistoryMissing(database, owner)))
          )
            return Stream.succeed<LeadWatchFrame>({
              kind: "refused",
              reason: "not_served",
              message:
                "This computer is filling an older sparse snapshot and cannot certify Task heads yet.",
            })
          const useTip =
            (asked.success.mode === "tip" &&
              asked.success.after.revision === 0) ||
            installedBackfill?.state === "running"
          if (useTip) {
            const recentTasksPerSpace =
              asked.success.recentTasksPerSpace ??
              LEAD_WATCH_DEFAULT_RECENT_TASKS
            // Pin the cursor, Task dispositions, holder objects, and selected
            // revisions to one database view. Never keep it open while sending.
            const tip = yield* withSqliteReadSnapshot(
              Effect.gen(function* () {
                const revision = yield* head(owner)
                const at = yield* cursorAt(owner, revision)
                if (Option.isNone(at))
                  return yield* new LeadError({
                    message: `The lead holds no cursor at revision ${revision} to cut a snapshot at.`,
                  })
                const frames: LeadWatchFrame[] = []
                const openIds: string[] = []
                let after = ""
                for (;;) {
                  const heads = yield* tipTaskHeads(
                    db,
                    session.owner,
                    revision,
                    after,
                    openTasksHere,
                  )
                  const last = heads.at(-1)
                  if (last === undefined) break
                  frames.push({ kind: "task_heads", heads })
                  for (const task of heads)
                    if (!task.settled || !task.stateKnown)
                      openIds.push(task.task)
                  after = last.task
                }
                const revisions = yield* selectTipRevisions({
                  db,
                  ownerId: owner,
                  cut: revision,
                  recentTasksPerSpace,
                  openTasks: Option.isSome(openTasksHere) ? openIds : undefined,
                })
                return { cursor: at.value, frames, revisions }
              }),
              database,
            ).pipe(
              Effect.mapError(
                failed("The lead could not assemble the tip snapshot."),
              ),
            )
            const endOfHeads: LeadWatchFrame = { kind: "task_heads", heads: [] }
            const tipRecords = Stream.unfold<
              number,
              LeadWatchFrame,
              LeadError,
              never
            >(0, (offset) =>
              offset >= tip.revisions.length
                ? Effect.succeed(undefined)
                : readTipBatch({
                    db,
                    content,
                    ownerId: owner,
                    revisions: tip.revisions,
                    offset,
                    inlineContentBytes: inlineBytes,
                  }).pipe(
                    Effect.mapError(
                      failed("The lead could not read a tip snapshot batch."),
                    ),
                    Effect.map((batch) =>
                      batch === undefined
                        ? undefined
                        : ([
                            {
                              kind: "entries",
                              entries: batch.entries,
                              ...(batch.contents === undefined
                                ? {}
                                : { contents: batch.contents }),
                            },
                            batch.nextOffset,
                          ] as const),
                    ),
                  ),
            )
            const manifest =
              Option.isSome(openTasksHere) && tip.cursor.chain !== null
                ? yield* openTasksHere.value
                    .checkpoint(
                      session.owner,
                      tip.cursor.revision,
                      tip.cursor.chain,
                      here,
                    )
                    .pipe(
                      Effect.mapError(
                        failed(
                          "The lead could not obtain the Task checkpoint.",
                        ),
                      ),
                    )
                : null
            const checkpoint = manifest === null ? null : leadDigest(manifest)
            if (manifest !== null && checkpoint !== null)
              yield* content
                .keepMany(owner, [
                  {
                    address: checkpoint,
                    bytes: new TextEncoder().encode(manifest),
                  },
                ])
                .pipe(
                  Effect.mapError(
                    failed("The lead could not retain the Task checkpoint."),
                  ),
                )
            return Stream.succeed<LeadWatchFrame>({
              kind: "snapshot",
              cursor: tip.cursor,
              mode: "tip",
              checkpoint,
            }).pipe(
              Stream.concat(Stream.fromIterable(tip.frames)),
              Stream.concat(Stream.succeed(endOfHeads)),
              Stream.concat(tipRecords),
              Stream.concat(tail(tip.cursor.revision)),
            )
          }
          const records = Stream.unfold<
            number,
            LeadWatchFrame,
            LeadError,
            never
          >(0, (after) =>
            after >= cut.value
              ? Effect.succeed(undefined)
              : recordsUpTo(owner, after, cut.value).pipe(
                  Effect.flatMap((entries) => {
                    const last = entries.at(-1)
                    if (last === undefined) return Effect.succeed(undefined)
                    return inlineContentsForEntries({
                      content,
                      owner,
                      entries,
                      maxBlobBytes: inlineBytes,
                      maxTotalBytes: 3_000_000,
                    }).pipe(
                      Effect.map(
                        (contents) =>
                          [
                            {
                              kind: "entries",
                              entries,
                              ...(contents === undefined ? {} : { contents }),
                            },
                            last.revision,
                          ] as const,
                      ),
                    )
                  }),
                ),
          )
          return Stream.succeed<LeadWatchFrame>({
            kind: "snapshot",
            cursor: cursor.value,
            mode: "full",
          }).pipe(Stream.concat(records), Stream.concat(tail(cut.value)))
        }),
      )
    const backfill = (
      session: LeadSession,
      request: LeadBackfill,
    ): Effect.Effect<LeadBackfillAnswer, LeadError> =>
      serving(
        session,
        Effect.gen(function* () {
          const asked = yield* decoded(decodeBackfillAsked, request)
          if (Result.isFailure(asked)) return invalid(asked.failure)
          const owner = leadOwnerId(session.owner)
          const top = yield* head(owner)
          if (asked.success.cut > top)
            return {
              outcome: "refused",
              reason: "revision_ahead",
              message: `The owner's feed reaches revision ${top}, before ${asked.success.cut}.`,
            } satisfies LeadBackfillAnswer
          const localBackfill = yield* stored(
            db
              .select({ state: outerLeadBackfill.state })
              .from(outerLeadBackfill)
              .where(eq(outerLeadBackfill.owner, owner))
              .get(),
          )
          if (
            localBackfill?.state === "running" ||
            (localBackfill !== undefined &&
              (yield* stored(legacyTaskHistoryMissing(database, owner))))
          )
            return {
              outcome: "refused",
              reason: "revision_compacted",
              message:
                "This lead is still backfilling its own historical feed; fetch older history from another of your computers.",
            } satisfies LeadBackfillAnswer
          const policy = yield* policyOf(session.owner)
          const oldest = oldestServedOf(policy, top)
          if (
            oldest > 0 &&
            (asked.success.kind !== "page" ||
              asked.success.beforeRevision <= oldest)
          )
            return {
              outcome: "refused",
              reason: "revision_compacted",
              message: `This lead serves history from revision ${oldest} onward; fetch older history from another of your computers.`,
            } satisfies LeadBackfillAnswer
          return yield* serveBackfillQuery({
            db,
            content,
            ownerId: owner,
            request: asked.success,
          }).pipe(
            Effect.mapError(
              failed("The lead could not serve the backfill batch."),
            ),
          )
        }),
      )
    const termEndIn = (owner: string, term: number, top: number) =>
      stored(
        db
          .select({ from: outerLeadTerms.fromRevision })
          .from(outerLeadTerms)
          .where(
            and(eq(outerLeadTerms.owner, owner), gt(outerLeadTerms.term, term)),
          )
          .orderBy(asc(outerLeadTerms.term))
          .limit(1)
          .get(),
      ).pipe(Effect.map((row) => row?.from ?? top))
    const sharedWith = (
      owner: string,
      top: number,
      heard: LeadCursor,
      terms: ReadonlyArray<LeadTerm>,
    ) =>
      Effect.gen(function* () {
        if (heard.revision <= top && (yield* sameChain(owner, heard)))
          return heard
        if (heard.term === null) return zero
        const named = [heard.term, ...terms]
        for (const [at, theirs] of named.entries()) {
          const held = yield* termNumbered(owner, theirs.term)
          if (
            Option.isNone(held) ||
            held.value.lead !== theirs.lead ||
            held.value.from !== theirs.from ||
            held.value.fromChain !== theirs.fromChain
          )
            continue
          const endThere =
            at === 0 ? heard.revision : (named[at - 1]?.from ?? heard.revision)
          const endHere = yield* termEndIn(owner, held.value.term, top)
          return Option.getOrElse(
            yield* cursorAt(owner, Math.min(endThere, endHere)),
            () => zero,
          )
        }
        return zero
      })
    const hello = (session: LeadSession, request: LeadHello) =>
      Effect.gen(function* () {
        if (!(yield* served(session)))
          return {
            outcome: "refused",
            reason: "not_served",
            message: notServedMessage(session),
          } satisfies LeadHelloAnswer
        const asked = yield* decoded(decodeHelloAsked, request)
        if (Result.isFailure(asked)) return invalid(asked.failure)
        const said = asked.success
        if (
          said.computer !== session.computer ||
          !sameLeadOwner(said.owner, session.owner)
        )
          return {
            outcome: "refused",
            reason: "not_served",
            message: notServedMessage(session),
          } satisfies LeadHelloAnswer
        const agreed = Math.min(
          LEAD_PROTOCOLS_SPOKEN.newest,
          said.protocol.newest,
        )
        if (
          agreed < Math.max(LEAD_PROTOCOLS_SPOKEN.oldest, said.protocol.oldest)
        ) {
          const lead = yield* selfId
          const older =
            said.protocol.newest < LEAD_PROTOCOLS_SPOKEN.oldest
              ? said.computer
              : lead
          return {
            outcome: "refused",
            reason: "protocol_unsupported",
            message: `Update Outer on ${older}: ${said.computer} speaks lead protocols ${said.protocol.oldest} to ${said.protocol.newest}, and the lead ${lead} speaks ${LEAD_PROTOCOLS_SPOKEN.oldest} to ${LEAD_PROTOCOLS_SPOKEN.newest}.`,
            protocol: LEAD_PROTOCOLS_SPOKEN,
          } satisfies LeadHelloAnswer
        }
        const owner = leadOwnerId(session.owner)
        const place = yield* withSqliteTransaction(position(owner), database)
        const policy = yield* policyOf(session.owner)
        const oldest = oldestServedOf(policy, place.revision)
        const shared = yield* sharedWith(
          owner,
          place.revision,
          said.heard,
          said.terms ?? [],
        )
        const log = yield* logHead(owner, session.computer)
        return {
          outcome: "welcome",
          protocol: agreed,
          term: place.term,
          revision: place.revision,
          oldest,
          shared,
          log: { sequence: log.sequence, record: log.record },
          keeps: {
            files: policy.keepsFiles,
            ...(policy.historyRevisions === null
              ? {}
              : { history: policy.historyRevisions }),
          },
        } satisfies LeadHelloAnswer
      })
    const open = (session: LeadSession, request: LeadOpen) =>
      serving(
        session,
        Effect.gen(function* () {
          const asked = yield* decoded(decodeOpenAsked, request)
          if (Result.isFailure(asked)) return invalid(asked.failure)
          if (Option.isSome(channels))
            return yield* channels.value.open(session, asked.success)
          return {
            outcome: "refused",
            reason: "not_offered",
            message: `${asked.success.address.computer} offers no channel ${asked.success.address.offer} through this lead.`,
          } satisfies LeadOpenAnswer
        }),
      )
    const put = (session: LeadSession, request: LeadPut) =>
      serving(
        session,
        Effect.gen(function* () {
          const asked = yield* decoded(decodePutAsked, request)
          if (Result.isFailure(asked)) return invalid(asked.failure)
          const policy = yield* policyOf(session.owner)
          if (!policy.keepsFiles && asked.success.for !== undefined)
            return {
              outcome: "refused",
              reason: "not_kept",
              message:
                "This lead does not keep files or carried sessions; computers fetch them from the computer that holds them.",
            } satisfies LeadPutAnswer
          const owner = leadOwnerId(session.owner)
          const answer = yield* content
            .put(owner, asked.success)
            .pipe(
              Effect.mapError(failed("The lead could not keep the content.")),
            )
          if (
            answer.outcome === "held" &&
            answer.complete &&
            (yield* intakeBehind(database, owner)) !== undefined
          )
            yield* announceLeadLinked(database, owner)
          return answer
        }),
      )
    const get = (session: LeadSession, request: LeadGet) =>
      serving(
        session,
        Effect.gen(function* () {
          const asked = yield* decoded(decodeGetAsked, request)
          if (Result.isFailure(asked)) return invalid(asked.failure)
          const policy = yield* policyOf(session.owner)
          const answer = yield* content
            .get(leadOwnerId(session.owner), asked.success)
            .pipe(
              Effect.mapError(failed("The lead could not read the content.")),
            )
          return !policy.keepsFiles && answer.outcome === "missing"
            ? ({
                outcome: "not_kept",
                message:
                  "This lead does not keep files; fetch this content from the computer that holds it.",
              } satisfies LeadGetAnswer)
            : answer
        }),
      )
    const tailLacks: LeadApi["tailLacks"] = (session, ask) =>
      Effect.gen(function* () {
        const owner = leadOwnerId(session.owner)
        const held = new Set<string>()
        for (let at = 0; at < ask.entries.length; at += TAIL_IDS_AT_ONCE) {
          const rows = yield* database.db
            .select({ itemId: outerLeadFeed.itemId })
            .from(outerLeadFeed)
            .where(
              and(
                eq(outerLeadFeed.owner, owner),
                inArray(
                  outerLeadFeed.itemId,
                  ask.entries.slice(at, at + TAIL_IDS_AT_ONCE),
                ),
              ),
            )
            .all()
          for (const row of rows) if (row.itemId !== null) held.add(row.itemId)
        }
        const absent = yield* content
          .absent(owner, ask.content)
          .pipe(Effect.mapError(failed("The lead could not read its content.")))
        return {
          entries: ask.entries.filter((id) => !held.has(id)),
          content: absent,
        }
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof LeadError
            ? cause
            : new LeadError({ message: "The lead could not read its feed." }),
        ),
      )
    const keepContent: LeadApi["keepContent"] = (session, contents) =>
      content
        .keepMany(leadOwnerId(session.owner), contents)
        .pipe(Effect.mapError(failed("The lead could not keep the content.")))
    const handOff = (ownerRef: LeadOwner, handoff: LeadWrite) =>
      Effect.gen(function* () {
        const owner = leadOwnerId(ownerRef)
        const self = yield* selfId
        const to = decodeHandoffValue(handoff.body.value)
        if (
          handoff.body.key !== LEAD_HANDOFF_KEY ||
          handoff.body.author !== self ||
          !sameLeadOwner(handoff.body.owner, ownerRef) ||
          Option.isNone(to)
        )
          return refuseWrite(
            "invalid",
            "A hand-off is the lead's own write of lead/handoff naming the computer it hands the lead to.",
          )
        return yield* withSqliteTransaction(
          Effect.gen(function* () {
            const moving = states.get(owner)?.moving
            if (moving !== undefined)
              return refuseWrite("not_lead", movingMessage(moving))
            const current = yield* objectNow(owner, LEAD_HANDOFF_KEY)
            if (current.version !== handoff.body.expected)
              return refuseWrite(
                "version_moved",
                `${LEAD_HANDOFF_KEY} is no longer at the version the hand-off names.`,
                current,
              )
            const place = yield* position(owner)
            const entry = yield* appendEntry(
              owner,
              place,
              { kind: "write", write: handoff },
              {
                itemId: handoff.id,
                author: self,
                sequence: null,
                objectKey: LEAD_HANDOFF_KEY,
              },
            )
            const valueJson = JSON.stringify(handoff.body.value)
            yield* stored(
              db
                .insert(outerLeadObjects)
                .values({
                  owner,
                  key: LEAD_HANDOFF_KEY,
                  valueJson,
                  version: handoff.id,
                  revision: entry.revision,
                })
                .onConflictDoUpdate({
                  target: [outerLeadObjects.owner, outerLeadObjects.key],
                  set: {
                    valueJson,
                    version: handoff.id,
                    revision: entry.revision,
                  },
                })
                .run(),
            )
            const state = stateOf(owner)
            state.objects.set(LEAD_HANDOFF_KEY, {
              key: LEAD_HANDOFF_KEY,
              value: handoff.body.value,
              version: handoff.id,
              revision: entry.revision,
            })
            state.moving = to.value.to
            return {
              outcome: "written",
              revision: entry.revision,
              version: handoff.id,
            } satisfies LeadWriteAnswer
          }),
          database,
        )
      })
    const takeBack = (ownerRef: LeadOwner) =>
      Effect.sync(() => {
        forgetOwner(leadOwnerId(ownerRef))
      })
    const newTerm = (ownerRef: LeadOwner) =>
      Effect.sync(() => {
        const owner = leadOwnerId(ownerRef)
        freshTerms.add(owner)
        const state = states.get(owner)
        if (state !== undefined) {
          state.position = undefined
          state.moving = undefined
        }
      })
    const stepAside = (ownerRef: LeadOwner, to: string) =>
      withSqliteTransaction(
        Effect.sync(() => {
          stateOf(leadOwnerId(ownerRef)).moving = to
        }),
        database,
      ).pipe(Effect.orDie)
    const stepBack = (ownerRef: LeadOwner) =>
      Effect.sync(() => {
        const state = states.get(leadOwnerId(ownerRef))
        if (state !== undefined) state.moving = undefined
      })
    return Lead.of({
      hello,
      append,
      write,
      read,
      watch,
      backfill,
      open,
      put,
      get,
      handOff,
      takeBack,
      newTerm,
      tailLacks,
      keepContent,
      stepAside,
      stepBack,
    })
  }),
)
