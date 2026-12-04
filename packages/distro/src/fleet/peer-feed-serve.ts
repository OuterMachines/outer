import { asReadOnlySqliteWork } from "#outer/database/sqlite-transaction"
import {
  FleetFactEnvelopeSchema,
  fleetOwnerFactScope,
  fleetOwnerRefId,
  fleetWireJsonBytes,
  type FleetOwnerRef,
} from "@outer/gate/contracts/fleet-fact"
import {
  FLEET_FACT_SYNC_FEED_MAX_HEADS,
  FLEET_FACT_SYNC_FEED_ORIGIN,
  FLEET_FACT_SYNC_PROTOCOL_VERSION,
  FLEET_FEED_SOCKET_PAGE_MAX_BYTES,
  FleetFactSyncFeedRequestSchema,
  FleetFactSyncFeedResponseSchema,
  type FleetFactSyncFeedEntry,
  type FleetFactSyncFeedRequest,
  type FleetFactSyncFeedResponse,
  type FleetFactSyncFeedSpace,
  type FleetFeedOffer,
} from "@outer/gate/contracts/fleet-fact-sync"
import type { ComputerIdentityRef } from "@outer/gate/contracts/computer-identity"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import {
  FLEET_CERTIFIED_COMPUTER_AUTHOR_IDENTITY_SCHEMA_VERSION,
  FLEET_CERTIFIED_COMPUTER_AUTHOR_TRANSITION_SCHEMA_VERSION,
  FLEET_COLLECTIVE_COMPUTER_AUTHOR_TRANSITION_SCHEMA_VERSION,
} from "@outer/gate/contracts/fleet-roster"
import { FLEET_COMPUTER_AUTHOR_LAW_BINDING_SCHEMA_VERSION } from "@outer/gate/contracts/fleet-computer-author-law-binding"
import type { GatewayAuthContext } from "@outer/gate/contracts/users-auth"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, desc, eq, gt, inArray, isNull, lte, ne, sql } from "drizzle-orm"
import { Clock, Data, Duration, Effect, PubSub, Schema } from "effect"
import {
  outerFleetFactCausalEdges,
  outerFleetFacts,
} from "#outer/database/fleet-fact-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import type { FleetFactRepositoryApi } from "#outer/fleet/fact-repository"
import {
  feedOffersOf,
  feedOffersOfRecords,
  type PlannedOffer,
} from "#outer/fleet/feed-offer"
import {
  type FleetPeerAuthorityApi,
  FleetPeerAuthorityError,
} from "#outer/fleet/peer-authority"
import type { peerJournalContent } from "#outer/fleet/peer-disclosure"
import { openFleetChanges } from "#outer/fleet/fleet-changes"
import {
  SPACE_DELETED_SENTENCE,
  spaceDeletedForReaders,
} from "#outer/spaces/space-gone"
import { journalScopeAuthorityMark } from "#outer/journal/journal-read-cache"
import {
  type FactScopeAdmitted,
  factScopesAdmittedHubOf,
} from "#outer/journal/records-admitted"

const FEED_SCAN_ROWS = 1024
const FEED_BURST_SETTLE_MILLIS = 25
const FEED_BUSY_SETTLE_MILLIS = 50
const FEED_BUSY_PAGES = 16
const FEED_BUSY_MILLIS = 4_000
const FEED_AUTHORIZATION_KEPT_MILLIS = 60_000
const TRUST_FAMILY = "fleet_trust"
const FOLDER_FAMILY = "folder"
const TASK_HOLD_FAMILIES: ReadonlySet<string> = new Set(["task", "seat"])
const TASK_RECORD_REF = "task:"
const FEED_PLAN_MOST_ROWS = 65_536
const FEED_PLAN_TASKS_READ = 500
const FEED_PLAN_FIRST_ROOTS = 32

type ReadableVersions = (input: {
  readonly current: Effect.Success<
    ReturnType<FleetPeerAuthorityApi["authorizeRules"]>
  >
  readonly owner: OwnerPrincipalRef
  readonly reader: ComputerIdentityRef
  readonly family: FleetFactSyncFeedSpace["rules"][number]["family"]
}) => ReadonlyArray<string>

type Readable = {
  readonly context: string
  readonly families: ReadonlySet<string> | null
  readonly trust: boolean
}

type FeedCursor = { readonly position: number; readonly run: string }

type FeedPlan = {
  positions: ReadonlyArray<number>
  readonly offers: ReadonlyArray<PlannedOffer>
  held: ReadonlySet<number>
  readonly ascending: ReadonlyArray<number>
  readonly runs: ReadonlyMap<number, string>
  readonly origin: FeedCursor
  readonly through: FeedCursor
  readonly allowed: string
  at: number
  floor: FeedCursor
  floorIndex: number
  sent: Set<number>
}

type SentPage = {
  readonly start: number
  readonly end: number
  readonly cursor: FeedCursor
}

export type FeedPlanHeld = {
  pageBytes: number
  current: {
    readonly plan: FeedPlan
    readonly exchangeId: string
    readonly firstPage: number
    readonly startAfter: FeedCursor
    readonly until: string
    readonly pages: Array<SentPage>
    sentThrough: number
  } | null
}

const advanceFloor = (plan: FeedPlan) => {
  while (plan.sent.has(plan.ascending[plan.floorIndex] ?? -1))
    plan.floorIndex += 1
  const position = plan.ascending[plan.floorIndex - 1]
  const run = position === undefined ? undefined : plan.runs.get(position)
  plan.floor =
    position === undefined || run === undefined
      ? plan.origin
      : { position, run }
}

const sendPlanned = (plan: FeedPlan, through: number) => {
  for (const position of plan.positions.slice(plan.at, through))
    plan.sent.add(position)
  plan.at = through
  advanceFloor(plan)
}

const FEED_PAGE_FIRST_BYTES = 1024 * 1024
const FEED_PAGE_LEAST_BYTES = 128 * 1024
const FEED_PAGE_PACED_BYTES = 64 * 1024
const FEED_PAGE_ARRIVES_WITHIN_MILLIS = 1_000

export const feedPlanHeld = (): FeedPlanHeld => ({
  pageBytes: FEED_PAGE_FIRST_BYTES,
  current: null,
})

const pacedPageBytes = (input: {
  readonly was: number
  readonly bytes: number
  readonly millis: number
}) => {
  if (input.bytes < FEED_PAGE_PACED_BYTES) return input.was
  const fits =
    (input.bytes / Math.max(1, input.millis)) * FEED_PAGE_ARRIVES_WITHIN_MILLIS
  return Math.round(
    Math.min(
      FLEET_FEED_SOCKET_PAGE_MAX_BYTES,
      input.was * 2,
      Math.max(FEED_PAGE_LEAST_BYTES, fits),
    ),
  )
}

const rewindPlan = (plan: FeedPlan, at: number) => {
  plan.sent = new Set([...plan.held, ...plan.positions.slice(0, at)])
  plan.at = at
  plan.floorIndex = 0
  advanceFloor(plan)
}

const leaveOutHeld = (plan: FeedPlan, held: ReadonlySet<number>) => {
  if (held.size === 0) return
  plan.positions = plan.positions.filter((position) => !held.has(position))
  plan.held = new Set([...plan.held, ...held])
  for (const position of held) plan.sent.add(position)
  advanceFloor(plan)
}

type PlannedRow = {
  readonly position: number
  readonly factId: string
  readonly contextIdentityId: string
  readonly authorPrincipalId: string
  readonly authorComputerId: string
  readonly streamSequence: number
  readonly scopeKind: string
  readonly scopeIdentityId: string
  readonly recordFamily: string
  readonly recordSchemaVersion: string
  readonly recordRef: string
  readonly streamId: string
}

const allowedKey = (allowed: ReadonlyMap<string, Readable>) =>
  JSON.stringify(
    [...allowed.entries()]
      .map(([key, readable]) => [
        key,
        readable.context,
        readable.trust,
        readable.families === null ? null : [...readable.families].sort(),
      ])
      .sort((left, right) => String(left[0]).localeCompare(String(right[0]))),
  )

const streamOfRow = (row: PlannedRow) =>
  [row.scopeKind, row.scopeIdentityId, row.streamId].join("\u0000")

type PlanGroup = {
  readonly key: string
  readonly taskId: string | null
  readonly held: boolean
}

const groupOfRow = (row: PlannedRow, stream: string): PlanGroup => {
  if (row.scopeKind !== "space")
    return { key: "owner", taskId: null, held: false }
  if (row.recordFamily === FOLDER_FAMILY)
    return { key: "heads", taskId: null, held: false }
  if (!row.recordRef.startsWith(TASK_RECORD_REF))
    return { key: `stream\u0000${stream}`, taskId: null, held: false }
  const held = TASK_HOLD_FAMILIES.has(row.recordFamily)
  return {
    key: `${held ? "held" : "task"}\u0000${row.recordRef}`,
    taskId: row.recordRef,
    held,
  }
}

const rankOf = (group: PlanGroup, roots: ReadonlyMap<string, boolean>) => {
  if (group.key === "owner") return 0
  if (group.key === "heads") return 1
  const declared = group.taskId === null ? undefined : roots.get(group.taskId)
  if (declared === undefined) return 6
  return (group.held ? 2 : 4) + (declared ? 0 : 1)
}

const orderedPlan = (input: {
  readonly rows: ReadonlyArray<PlannedRow>
  readonly roots: ReadonlyMap<string, boolean>
  readonly parents: ReadonlyMap<number, ReadonlyArray<number>>
}) => {
  const streams = new Map<string, Array<number>>()
  const placed = new Map<number, { stream: string; index: number }>()
  const groupOfStream = new Map<string, PlanGroup>()
  const groups = new Map<
    string,
    {
      rank: number
      taskId: string | null
      first: number
      newest: number
      needs: number
      positions: Array<number>
    }
  >()
  for (const row of input.rows) {
    const stream = streamOfRow(row)
    const inStream = streams.get(stream) ?? []
    placed.set(row.position, { stream, index: inStream.length })
    inStream.push(row.position)
    streams.set(stream, inStream)
    const group = groupOfStream.get(stream) ?? groupOfRow(row, stream)
    groupOfStream.set(stream, group)
    const held = groups.get(group.key)
    if (held === undefined)
      groups.set(group.key, {
        rank: rankOf(group, input.roots),
        taskId: group.taskId,
        first: row.position,
        newest: row.position,
        needs: 0,
        positions: [row.position],
      })
    else {
      held.newest = row.position
      held.positions.push(row.position)
    }
  }
  const needsOf = (positions: ReadonlyArray<number>) => {
    const needed = new Map<string, number>()
    const scanned = new Map<string, number>()
    const open: Array<string> = []
    const need = (position: number) => {
      const at = placed.get(position)
      if (at === undefined || (needed.get(at.stream) ?? -1) >= at.index) return
      needed.set(at.stream, at.index)
      open.push(at.stream)
    }
    for (const position of positions) need(position)
    let count = 0
    for (let stream = open.pop(); stream !== undefined; stream = open.pop()) {
      const through = needed.get(stream) ?? -1
      const inStream = streams.get(stream) ?? []
      for (let index = scanned.get(stream) ?? 0; index <= through; index += 1) {
        for (const parent of input.parents.get(inStream[index] ?? -1) ?? [])
          need(parent)
        count += 1
      }
      scanned.set(stream, Math.max(scanned.get(stream) ?? 0, through + 1))
    }
    return count
  }
  const rootFirst = new Map<string, number>()
  for (const group of groups.values())
    if ((group.rank === 3 || group.rank === 5) && group.taskId !== null)
      rootFirst.set(
        group.taskId,
        Math.max(rootFirst.get(group.taskId) ?? 0, group.newest),
      )
  const firstRoots = new Set(
    [...rootFirst]
      .toSorted((left, right) => right[1] - left[1])
      .slice(0, FEED_PLAN_FIRST_ROOTS)
      .map(([taskId]) => taskId),
  )
  const chosen = [...groups.values()].filter(
    (group) =>
      group.rank <= 2 ||
      group.rank === 4 ||
      (group.rank <= 5 &&
        group.taskId !== null &&
        firstRoots.has(group.taskId)),
  )
  for (const group of chosen)
    if (group.rank >= 2 && group.rank <= 5)
      group.needs = needsOf(group.positions)
  const ordered: Array<number> = []
  const sent = new Map<string, number>()
  const sendThrough = (stream: string, through: number): void => {
    const positions = streams.get(stream) ?? []
    for (let next = sent.get(stream) ?? 0; next <= through; next += 1) {
      const position = positions[next]
      if (position === undefined) return
      sent.set(stream, next + 1)
      for (const parent of input.parents.get(position) ?? []) {
        const at = placed.get(parent)
        if (at !== undefined && (sent.get(at.stream) ?? 0) <= at.index)
          sendThrough(at.stream, at.index)
      }
      ordered.push(position)
    }
  }
  for (const group of chosen.toSorted(
    (left, right) =>
      left.rank - right.rank ||
      left.needs - right.needs ||
      (left.rank >= 2 && left.rank <= 5
        ? right.newest - left.newest
        : left.first - right.first),
  ))
    for (const position of group.positions) {
      const at = placed.get(position)
      if (at !== undefined) sendThrough(at.stream, at.index)
    }
  for (const row of input.rows) {
    const at = placed.get(row.position)
    if (at !== undefined) sendThrough(at.stream, at.index)
  }
  return ordered
}

type Entitled = {
  readonly key: string
  readonly readable: Readable | null
  readonly trust: {
    readonly key: string
    readonly readable: Readable
  } | null
  readonly space: FleetFactSyncFeedSpace["space"] | null
  readonly refused: string
  readonly currentPolicyRevision?: number
  readonly deleted?: true
  readonly until?: number
}

type FeedSpaceRefusal = {
  space: FleetFactSyncFeedSpace["space"]
  message: string
  currentPolicyRevision?: number
  deleted?: true
}

const familyKey = (recordFamily: string, recordSchemaVersion: string) =>
  `${recordFamily}\u0000${recordSchemaVersion}`

const AUTHOR_TRUST_FAMILIES: ReadonlySet<string> = new Set(
  [
    FLEET_CERTIFIED_COMPUTER_AUTHOR_IDENTITY_SCHEMA_VERSION,
    FLEET_CERTIFIED_COMPUTER_AUTHOR_TRANSITION_SCHEMA_VERSION,
    FLEET_COLLECTIVE_COMPUTER_AUTHOR_TRANSITION_SCHEMA_VERSION,
    FLEET_COMPUTER_AUTHOR_LAW_BINDING_SCHEMA_VERSION,
  ].map((version) => familyKey(TRUST_FAMILY, version)),
)

const scopeKeyOf = (scopeKind: string, scopeIdentityId: string) =>
  `${scopeKind}\u0000${scopeIdentityId}`

const ownerScopeKey = (owner: FleetOwnerRef) =>
  scopeKeyOf(fleetOwnerFactScope(owner).kind, fleetOwnerRefId(owner))

const readsRow = (
  allowed: ReadonlyMap<string, Readable>,
  row: {
    readonly contextIdentityId: string
    readonly scopeKind: string
    readonly scopeIdentityId: string
    readonly recordFamily: string
    readonly recordSchemaVersion: string
  },
) => {
  const readable = allowed.get(scopeKeyOf(row.scopeKind, row.scopeIdentityId))
  if (readable === undefined || readable.context !== row.contextIdentityId)
    return false
  if (readable.families === null) return true
  if (readable.trust && row.recordFamily === TRUST_FAMILY) return true
  return readable.families.has(
    familyKey(row.recordFamily, row.recordSchemaVersion),
  )
}

const mergeReadable = (
  allowed: Map<string, Readable>,
  key: string,
  add: Readable,
) => {
  const known = allowed.get(key)
  allowed.set(
    key,
    known === undefined
      ? add
      : {
          context: known.context,
          families:
            known.families === null || add.families === null
              ? null
              : new Set([...known.families, ...add.families]),
          trust: known.trust || add.trust,
        },
  )
}

const decodeStored = Schema.decodeUnknownEffect(
  Schema.fromJsonString(FleetFactEnvelopeSchema),
)

export class FleetFeedRefused extends Data.TaggedError("FleetFeedRefused")<{
  readonly message: string
}> {}

export function makeFleetFeedServe(deps: {
  readonly database: SqliteGatewayDatabaseService
  readonly authority: FleetPeerAuthorityApi
  readonly facts: FleetFactRepositoryApi
  readonly standing: (input: {
    readonly pairId: string
    readonly spaceId: string | null
  }) => Effect.Effect<string>
  readonly readableVersions: ReadableVersions
  readonly bounded: <A, E>(
    effect: Effect.Effect<A, E>,
  ) => Effect.Effect<A, E | Error>
  readonly recipientContent: (
    recipient: ComputerIdentityRef,
  ) => Effect.Effect<
    Effect.Success<ReturnType<typeof peerJournalContent>>,
    Effect.Error<ReturnType<typeof peerJournalContent>>
  >
}) {
  const { database, authority, facts } = deps
  const entitledKept = new Map<
    string,
    {
      readonly standing: string
      readonly until: number
      readonly entitled: Entitled
    }
  >()
  const kept = (input: {
    readonly auth: GatewayAuthContext
    readonly key: ReadonlyArray<unknown>
    readonly spaceId: string | null
    readonly owner: FleetOwnerRef
    readonly entitle: Effect.Effect<Entitled>
  }) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const cacheKey = JSON.stringify([
        input.auth.computerPairId,
        input.auth.computerId,
        input.auth.personId,
        ...input.key,
      ])
      const standing = [
        yield* deps.standing({
          pairId: input.auth.computerPairId ?? "",
          spaceId: input.spaceId,
        }),
        journalScopeAuthorityMark(
          database,
          "context",
          fleetOwnerRefId(input.owner),
        ),
        journalScopeAuthorityMark(
          database,
          "context",
          input.auth.personId ?? "",
        ),
      ].join("\u0000")
      const held = entitledKept.get(cacheKey)
      if (held !== undefined && held.standing === standing && held.until > now)
        return held.entitled
      const entitled = yield* input.entitle
      if (entitled.readable !== null)
        entitledKept.set(cacheKey, {
          standing,
          until: now + FEED_AUTHORIZATION_KEPT_MILLIS,
          entitled,
        })
      else entitledKept.delete(cacheKey)
      return entitled
    })
  const entitledOwner = (
    auth: GatewayAuthContext,
    request: FleetFactSyncFeedRequest,
    owner: FleetOwnerRef,
  ) =>
    authority
      .authorizeOwner({
        auth,
        request: {
          sourceComputer: request.sourceComputer,
          targetComputer: request.targetComputer,
          owner,
        },
      })
      .pipe(
        Effect.map(
          (): Entitled => ({
            key: ownerScopeKey(owner),
            readable: {
              context: fleetOwnerRefId(owner),
              families: null,
              trust: true,
            },
            trust: null,
            space: null,
            refused: "",
          }),
        ),
        Effect.catch((cause) =>
          Effect.succeed<Entitled>({
            key: ownerScopeKey(owner),
            readable: null,
            trust: null,
            space: null,
            refused: cause.message,
          }),
        ),
      )
  const deletedHere = (
    auth: GatewayAuthContext,
    asked: FleetFactSyncFeedSpace,
  ) =>
    spaceDeletedForReaders({
      database,
      spaceId: asked.space.spaceId,
      readers: auth.personId === undefined ? [] : [auth.personId],
    }).pipe(
      Effect.orElseSucceed(() => false),
      Effect.map((deleted): Entitled | null =>
        deleted
          ? {
              key: scopeKeyOf("space", asked.space.spaceId),
              readable: null,
              trust: null,
              space: asked.space,
              refused: SPACE_DELETED_SENTENCE,
              deleted: true,
            }
          : null,
      ),
    )
  const entitledSpace = (
    auth: GatewayAuthContext,
    request: FleetFactSyncFeedRequest,
    asked: FleetFactSyncFeedSpace,
  ) =>
    Effect.flatMap(deletedHere(auth, asked), (deleted) =>
      deleted === null
        ? authorizedSpace(auth, request, asked)
        : Effect.succeed(deleted),
    )
  const authorizedSpace = (
    auth: GatewayAuthContext,
    request: FleetFactSyncFeedRequest,
    asked: FleetFactSyncFeedSpace,
  ) =>
    authority
      .authorizeRules({
        auth,
        request: {
          protocolVersion: request.protocolVersion,
          exchangeId: request.exchangeId,
          sourceComputer: request.sourceComputer,
          targetComputer: request.targetComputer,
          owner: asked.owner,
          space: asked.space,
          expectedPolicyRevision: asked.expectedPolicyRevision,
        },
        rules: asked.rules,
      })
      .pipe(
        Effect.map((current): Entitled => {
          const families = new Set<string>()
          let trust = false
          for (const [index, selection] of asked.rules.entries())
            if (current.rules[index]?.rule)
              for (const version of deps.readableVersions({
                current,
                owner: asked.owner,
                reader: request.sourceComputer,
                family: selection.family,
              })) {
                families.add(familyKey(selection.family.recordFamily, version))
                if (selection.family.recordFamily === TRUST_FAMILY) trust = true
              }
          const key = scopeKeyOf("space", asked.space.spaceId)
          const refusal =
            current.peerAuthor === null
              ? "This computer holds an older certificate history for the asking computer."
              : families.size === 0
                ? "No family of this Space is read by both computers under its current rules."
                : null
          if (refusal !== null)
            return {
              key,
              readable: null,
              trust: null,
              space: asked.space,
              refused: refusal,
            }
          const context = fleetOwnerRefId(asked.owner)
          const entitled: Entitled = {
            key,
            readable: { context, families, trust: false },
            trust: trust
              ? {
                  key: ownerScopeKey(asked.owner),
                  readable:
                    asked.owner.kind === "context_identity" &&
                    asked.owner.contextIdentityId !== auth.personId
                      ? {
                          context,
                          families: AUTHOR_TRUST_FAMILIES,
                          trust: false,
                        }
                      : { context, families: new Set(), trust: true },
                }
              : null,
            space: asked.space,
            refused: "",
          }
          const until = Date.parse(current.validUntil)
          return Number.isFinite(until) ? { ...entitled, until } : entitled
        }),
        Effect.catch((cause) =>
          Effect.succeed<Entitled>({
            key: scopeKeyOf("space", asked.space.spaceId),
            readable: null,
            trust: null,
            space: asked.space,
            refused:
              cause instanceof Error
                ? cause.message
                : "This Space's records could not be authorized.",
            ...(cause instanceof FleetPeerAuthorityError &&
            cause.currentPolicyRevision !== undefined
              ? { currentPolicyRevision: cause.currentPolicyRevision }
              : {}),
          }),
        ),
      )
  const entitledAll = (
    auth: GatewayAuthContext,
    request: FleetFactSyncFeedRequest,
  ) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      for (const [key, held] of entitledKept)
        if (held.until <= now) entitledKept.delete(key)
      const owners = yield* Effect.forEach(request.owners, (owner) =>
        kept({
          auth,
          key: ["owner", request.targetComputer.computerId, owner],
          spaceId: null,
          owner,
          entitle: entitledOwner(auth, request, owner),
        }),
      )
      const spaces = yield* Effect.forEach(request.spaces, (asked) =>
        kept({
          auth,
          key: ["space", request.targetComputer.computerId, asked],
          spaceId: asked.space.spaceId,
          owner: asked.owner,
          entitle: entitledSpace(auth, request, asked),
        }),
      )
      const allowed = new Map<string, Readable>()
      const refused: Array<FeedSpaceRefusal> = []
      const refusedOwners: Array<{
        readonly owner: FleetOwnerRef
        readonly message: string
      }> = []
      const withheld = new Set<string>()
      let until = Number.POSITIVE_INFINITY
      const trustHeld = new Set((request.ownersHeld ?? []).map(ownerScopeKey))
      for (const [index, each] of owners.entries()) {
        const owner = request.owners[index]
        if (each.readable !== null || owner === undefined) continue
        refusedOwners.push({ owner, message: each.refused })
        withheld.add(each.key)
      }
      for (const each of [...owners, ...spaces]) {
        if (each.readable === null) {
          if (each.space !== null) {
            const refusal: FeedSpaceRefusal = {
              space: each.space,
              message: each.refused,
            }
            if (each.currentPolicyRevision !== undefined)
              refusal.currentPolicyRevision = each.currentPolicyRevision
            if (each.deleted !== undefined) refusal.deleted = each.deleted
            refused.push(refusal)
            withheld.add(each.key)
          }
          continue
        }
        mergeReadable(allowed, each.key, each.readable)
        if (each.until !== undefined) until = Math.min(until, each.until)
        if (each.trust !== null && !trustHeld.has(each.trust.key))
          mergeReadable(allowed, each.trust.key, each.trust.readable)
      }
      return { allowed, refused, refusedOwners, withheld, until }
    })
  const runAt = (position: number) =>
    position === 0
      ? Effect.succeed<string | null>(FLEET_FACT_SYNC_FEED_ORIGIN)
      : database.db
          .select({ factId: outerFleetFacts.factId })
          .from(outerFleetFacts)
          .where(eq(sql<number>`${outerFleetFacts}.rowid`, position))
          .get()
          .pipe(Effect.map((row) => row?.factId ?? null))
  const factsMark = database.db
    .select({
      position: sql<number>`${outerFleetFacts}.rowid`,
      run: outerFleetFacts.factId,
    })
    .from(outerFleetFacts)
    .orderBy(desc(sql`${outerFleetFacts}.rowid`))
    .limit(1)
    .get()
    .pipe(
      Effect.map(
        (row): FeedCursor =>
          row ?? { position: 0, run: FLEET_FACT_SYNC_FEED_ORIGIN },
      ),
    )
  const rowColumns = {
    position: sql<number>`${outerFleetFacts}.rowid`,
    factId: outerFleetFacts.factId,
    contextIdentityId: outerFleetFacts.contextIdentityId,
    scopeKind: outerFleetFacts.scopeKind,
    scopeIdentityId: outerFleetFacts.scopeIdentityId,
    recordFamily: outerFleetFacts.recordFamily,
    recordSchemaVersion: outerFleetFacts.recordSchemaVersion,
    authorComputerId: outerFleetFacts.authorComputerId,
    streamId: outerFleetFacts.streamId,
    streamSequence: outerFleetFacts.streamSequence,
    envelopeJson: outerFleetFacts.envelopeJson,
  }
  const windowOf = (input: {
    readonly asker: string
    readonly allowed: ReadonlyMap<string, Readable>
    readonly after: number
    readonly through: number
  }) =>
    and(
      gt(sql<number>`${outerFleetFacts}.rowid`, input.after),
      lte(sql<number>`${outerFleetFacts}.rowid`, input.through),
      inArray(sql`+${outerFleetFacts.contextIdentityId}`, [
        ...new Set([...input.allowed.values()].map((each) => each.context)),
      ]),
      inArray(sql`+${outerFleetFacts.scopeIdentityId}`, [
        ...new Set(
          [...input.allowed.keys()].map((key) => key.split("\u0000")[1] ?? ""),
        ),
      ]),
      ne(outerFleetFacts.authorComputerId, input.asker),
    )
  const rowsAfter = (input: {
    readonly asker: string
    readonly allowed: ReadonlyMap<string, Readable>
    readonly after: number
    readonly through: number
  }) =>
    database.db
      .select(rowColumns)
      .from(outerFleetFacts)
      .where(windowOf(input))
      .orderBy(sql`${outerFleetFacts}.rowid`)
      .limit(FEED_SCAN_ROWS)
  const scan = (input: {
    readonly asker: string
    readonly allowed: ReadonlyMap<string, Readable>
    readonly after: FeedCursor
    readonly through: FeedCursor
    readonly maximumFacts: number
  }) =>
    Effect.gen(function* () {
      const kept: Array<{
        readonly position: number
        readonly envelopeJson: string
      }> = []
      let scanned = input.after
      let reachedEnd = input.through.position <= input.after.position
      while (!reachedEnd && kept.length < input.maximumFacts) {
        const rows = yield* rowsAfter({
          asker: input.asker,
          allowed: input.allowed,
          after: scanned.position,
          through: input.through.position,
        })
        for (const row of rows) {
          if (kept.length >= input.maximumFacts) break
          scanned = { position: row.position, run: row.factId }
          if (readsRow(input.allowed, row)) kept.push(row)
        }
        if (rows.length < FEED_SCAN_ROWS && kept.length < input.maximumFacts)
          reachedEnd = true
      }
      return {
        kept,
        cursor:
          reachedEnd && input.through.position > input.after.position
            ? input.through
            : scanned,
        reachedEnd,
      }
    })
  const exportRows = (
    request: FleetFactSyncFeedRequest,
    rows: ReadonlyArray<{
      readonly position: number
      readonly envelopeJson: string
    }>,
  ) =>
    Effect.gen(function* () {
      const envelopes = yield* Effect.forEach(rows, (row) =>
        decodeStored(row.envelopeJson),
      )
      const exported = new Map(
        (yield* facts.exportAdmittedFacts(envelopes)).map((fact) => [
          fact.envelope.factId,
          fact,
        ]),
      )
      const contentOf = yield* deps.recipientContent(request.sourceComputer)
      const entries: Array<FleetFactSyncFeedEntry> = []
      let bytes = 2
      for (const [index, envelope] of envelopes.entries()) {
        const position = rows[index]?.position
        const fact = exported.get(envelope.factId)
        if (position === undefined || fact === undefined) continue
        const content = yield* contentOf(envelope)
        const entry =
          content.length === 0
            ? { position, ...fact }
            : { position, ...fact, content }
        const entryBytes =
          fleetWireJsonBytes(entry) + (entries.length === 0 ? 0 : 1)
        if (bytes + entryBytes > FLEET_FEED_SOCKET_PAGE_MAX_BYTES / 2) break
        entries.push(entry)
        bytes += entryBytes
      }
      return entries
    })
  const offeredRowsAt = (positions: ReadonlyArray<number>) =>
    database.db
      .select({
        position: sql<number>`${outerFleetFacts}.rowid`,
        factId: outerFleetFacts.factId,
        contextIdentityId: outerFleetFacts.contextIdentityId,
        authorPrincipalId: outerFleetFacts.authorPrincipalId,
        authorComputerId: outerFleetFacts.authorComputerId,
        streamId: outerFleetFacts.streamId,
        streamSequence: outerFleetFacts.streamSequence,
      })
      .from(outerFleetFacts)
      .where(inArray(sql<number>`${outerFleetFacts}.rowid`, [...positions]))
  const plannedRowsAfter = (input: {
    readonly asker: string
    readonly allowed: ReadonlyMap<string, Readable>
    readonly after: number
    readonly through: number
  }) =>
    database.db
      .select({
        position: sql<number>`${outerFleetFacts}.rowid`,
        factId: outerFleetFacts.factId,
        contextIdentityId: outerFleetFacts.contextIdentityId,
        authorPrincipalId: outerFleetFacts.authorPrincipalId,
        authorComputerId: outerFleetFacts.authorComputerId,
        streamSequence: outerFleetFacts.streamSequence,
        scopeKind: outerFleetFacts.scopeKind,
        scopeIdentityId: outerFleetFacts.scopeIdentityId,
        recordFamily: outerFleetFacts.recordFamily,
        recordSchemaVersion: outerFleetFacts.recordSchemaVersion,
        recordRef: outerFleetFacts.recordRef,
        streamId: outerFleetFacts.streamId,
      })
      .from(outerFleetFacts)
      .where(windowOf(input))
      .orderBy(sql`${outerFleetFacts}.rowid`)
      .limit(FEED_SCAN_ROWS)
  const rootTasksAmong = (taskIds: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const roots = new Map<string, boolean>()
      for (
        let start = 0;
        start < taskIds.length;
        start += FEED_PLAN_TASKS_READ
      ) {
        const rows = yield* deps.bounded(
          database.db
            .select({
              taskId: taskRows.taskId,
              declaredKey: taskRows.declaredKey,
            })
            .from(taskRows)
            .where(
              and(
                inArray(
                  taskRows.taskId,
                  taskIds.slice(start, start + FEED_PLAN_TASKS_READ),
                ),
                isNull(taskRows.parentId),
              ),
            ),
        )
        for (const row of rows) roots.set(row.taskId, row.declaredKey !== null)
      }
      return roots
    })
  const plannedBatch = (input: {
    readonly asker: string
    readonly allowed: ReadonlyMap<string, Readable>
    readonly after: number
    readonly through: number
  }) =>
    deps.bounded(
      Effect.gen(function* () {
        const batch = yield* plannedRowsAfter(input)
        const last = batch.at(-1)
        const edges =
          last === undefined
            ? []
            : yield* database.db
                .select({
                  factId: outerFleetFactCausalEdges.factId,
                  parentFactId: outerFleetFactCausalEdges.parentFactId,
                })
                .from(outerFleetFactCausalEdges)
                .innerJoin(
                  outerFleetFacts,
                  eq(outerFleetFacts.factId, outerFleetFactCausalEdges.factId),
                )
                .where(
                  and(
                    gt(sql<number>`${outerFleetFacts}.rowid`, input.after),
                    lte(sql<number>`${outerFleetFacts}.rowid`, last.position),
                  ),
                )
        return { batch, edges }
      }),
    )
  const planCatchUp = (input: {
    readonly asker: string
    readonly allowed: ReadonlyMap<string, Readable>
    readonly after: FeedCursor
    readonly through: FeedCursor
    readonly pageFacts: number
  }) =>
    Effect.gen(function* () {
      const rows: Array<PlannedRow> = []
      const edges: Array<{
        readonly factId: string
        readonly parentFactId: string
      }> = []
      let scanned = input.after
      let through = input.through
      for (;;) {
        const read = yield* plannedBatch({
          asker: input.asker,
          allowed: input.allowed,
          after: scanned.position,
          through: input.through.position,
        })
        edges.push(...read.edges)
        for (const row of read.batch) {
          scanned = { position: row.position, run: row.factId }
          if (readsRow(input.allowed, row)) rows.push(row)
        }
        if (read.batch.length < FEED_SCAN_ROWS) break
        if (rows.length >= FEED_PLAN_MOST_ROWS) {
          through = scanned
          break
        }
      }
      if (rows.length <= input.pageFacts) return null
      const taskIds = new Set<string>()
      for (const row of rows)
        if (
          row.scopeKind === "space" &&
          row.recordRef.startsWith(TASK_RECORD_REF)
        )
          taskIds.add(row.recordRef)
      const roots = yield* rootTasksAmong([...taskIds])
      const positionOf = new Map(rows.map((row) => [row.factId, row.position]))
      const parents = new Map<number, Array<number>>()
      for (const edge of edges) {
        const child = positionOf.get(edge.factId)
        const parent = positionOf.get(edge.parentFactId)
        if (child === undefined || parent === undefined) continue
        parents.set(child, [...(parents.get(child) ?? []), parent])
      }
      return {
        positions: orderedPlan({ rows, roots, parents }),
        offers: feedOffersOf(rows),
        held: new Set<number>(),
        ascending: rows.map((row) => row.position),
        runs: new Map(rows.map((row) => [row.position, row.factId] as const)),
        origin: input.after,
        through,
        allowed: allowedKey(input.allowed),
        at: 0,
        floor: input.after,
        floorIndex: 0,
        sent: new Set<number>(),
      } satisfies FeedPlan
    })
  const plannedPage = (input: {
    readonly request: FleetFactSyncFeedRequest
    readonly allowed: ReadonlyMap<string, Readable>
    readonly plan: FeedPlan
    readonly maxBytes: number
  }) =>
    Effect.gen(function* () {
      const taken = input.plan.positions.slice(
        input.plan.at,
        input.plan.at + input.request.maximumFacts,
      )
      const found = new Map(
        (yield* database.db
          .select(rowColumns)
          .from(outerFleetFacts)
          .where(inArray(sql<number>`${outerFleetFacts}.rowid`, taken))).map(
          (row) => [row.position, row] as const,
        ),
      )
      const rows = taken.flatMap((position) => {
        const row = found.get(position)
        return row === undefined || !readsRow(input.allowed, row) ? [] : [row]
      })
      const envelopes = yield* Effect.forEach(rows, (row) =>
        decodeStored(row.envelopeJson),
      )
      const exported = new Map(
        (yield* facts.exportAdmittedFacts(envelopes)).map((fact) => [
          fact.envelope.factId,
          fact,
        ]),
      )
      const contentOf = yield* deps.recipientContent(
        input.request.sourceComputer,
      )
      const entries: Array<FleetFactSyncFeedEntry> = []
      let bytes = 2
      let through = input.plan.at
      for (const position of taken) {
        const row = found.get(position)
        const fact = row === undefined ? undefined : exported.get(row.factId)
        if (row !== undefined && fact !== undefined) {
          const content = yield* contentOf(fact.envelope)
          const entry =
            content.length === 0
              ? { position, ...fact }
              : { position, ...fact, content }
          const entryBytes =
            fleetWireJsonBytes(entry) + (entries.length === 0 ? 0 : 1)
          if (entries.length > 0 && bytes + entryBytes > input.maxBytes) break
          entries.push(entry)
          bytes += entryBytes
        }
        through += 1
      }
      return { entries, at: through, bytes }
    })
  const namedFor = (input: {
    readonly request: FleetFactSyncFeedRequest
    readonly allowed: ReadonlyMap<string, Readable>
    readonly through: number
  }) =>
    Effect.gen(function* () {
      const kept = new Map<
        number,
        { readonly position: number; readonly envelopeJson: string }
      >()
      for (const want of input.request.wanted ?? []) {
        if (!input.allowed.has(scopeKeyOf("space", want.space.spaceId)))
          continue
        const rows = yield* database.db
          .select(rowColumns)
          .from(outerFleetFacts)
          .where(
            and(
              eq(outerFleetFacts.scopeKind, "space"),
              eq(outerFleetFacts.scopeIdentityId, want.space.spaceId),
              inArray(outerFleetFacts.recordRef, [...want.recordRefs]),
              lte(sql<number>`${outerFleetFacts}.rowid`, input.through),
              ne(
                outerFleetFacts.authorComputerId,
                input.request.sourceComputer.computerId,
              ),
            ),
          )
          .orderBy(sql`${outerFleetFacts}.rowid`)
          .limit(input.request.maximumFacts)
        for (const row of rows)
          if (
            kept.size < input.request.maximumFacts &&
            readsRow(input.allowed, row)
          )
            kept.set(row.position, row)
      }
      if (kept.size === 0) return Array<FleetFactSyncFeedEntry>()
      return yield* exportRows(
        input.request,
        [...kept.values()].toSorted(
          (left, right) => left.position - right.position,
        ),
      )
    })
  const page = (input: {
    readonly request: FleetFactSyncFeedRequest
    readonly allowed: ReadonlyMap<string, Readable>
    readonly after: FeedCursor
    readonly through: FeedCursor
    readonly maxBytes: number
  }) =>
    Effect.gen(function* () {
      const scanned = yield* scan({
        asker: input.request.sourceComputer.computerId,
        allowed: input.allowed,
        after: input.after,
        through: input.through,
        maximumFacts: input.request.maximumFacts,
      })
      if (scanned.kept.length === 0)
        return {
          entries: Array<FleetFactSyncFeedEntry>(),
          cursor: scanned.cursor,
          complete: scanned.reachedEnd,
          bytes: 0,
        }
      const envelopes = yield* Effect.forEach(scanned.kept, (row) =>
        decodeStored(row.envelopeJson),
      )
      const exported = new Map(
        (yield* facts.exportAdmittedFacts(envelopes)).map((fact) => [
          fact.envelope.factId,
          fact,
        ]),
      )
      const contentOf = yield* deps.recipientContent(
        input.request.sourceComputer,
      )
      const entries: Array<FleetFactSyncFeedEntry> = []
      let bytes = 2
      for (const [index, envelope] of envelopes.entries()) {
        const position = scanned.kept[index]?.position
        const fact = exported.get(envelope.factId)
        if (position === undefined || fact === undefined) break
        const content = yield* contentOf(envelope)
        const entry =
          content.length === 0
            ? { position, ...fact }
            : { position, ...fact, content }
        const entryBytes =
          fleetWireJsonBytes(entry) + (entries.length === 0 ? 0 : 1)
        if (entries.length > 0 && bytes + entryBytes > input.maxBytes) break
        entries.push(entry)
        bytes += entryBytes
      }
      if (entries.length === scanned.kept.length)
        return {
          entries,
          cursor: scanned.cursor,
          complete: scanned.reachedEnd,
          bytes,
        }
      const last = entries.at(-1)
      return {
        entries,
        cursor:
          last === undefined
            ? input.after
            : { position: last.position, run: last.envelope.factId },
        complete: false,
        bytes,
      }
    })
  const headsOf = (input: {
    readonly asker: string
    readonly allowed: ReadonlyMap<string, Readable>
    readonly after: number
    readonly through: number
  }) =>
    Effect.gen(function* () {
      const newest = new Map<string, { sequence: number; factId: string }>()
      let scanned = input.after
      for (;;) {
        const rows = yield* rowsAfter({ ...input, after: scanned })
        for (const row of rows) {
          scanned = row.position
          if (!readsRow(input.allowed, row)) continue
          const key = [
            row.scopeKind,
            row.scopeIdentityId,
            row.authorComputerId,
            row.streamId,
          ].join("\u0000")
          if ((newest.get(key)?.sequence ?? 0) < row.streamSequence)
            newest.set(key, {
              sequence: row.streamSequence,
              factId: row.factId,
            })
        }
        if (rows.length < FEED_SCAN_ROWS) break
      }
      const factIds = [...newest.values()].map(({ factId }) => factId)
      return {
        after: input.after,
        factIds: factIds.slice(0, FLEET_FACT_SYNC_FEED_MAX_HEADS),
        cut: factIds.length > FLEET_FACT_SYNC_FEED_MAX_HEADS,
      }
    })
  const changedIn = (
    changes: PubSub.Subscription<FactScopeAdmitted>,
    allowed: ReadonlyMap<string, Readable>,
    withheld: ReadonlySet<string>,
  ) =>
    Effect.gen(function* () {
      for (;;) {
        const change = yield* PubSub.take(changes)
        const key = scopeKeyOf(change.scopeKind, change.scopeIdentityId)
        if (allowed.has(key) || withheld.has(key)) return
      }
    })
  return (input: {
    readonly auth: Effect.Effect<GatewayAuthContext>
    readonly request: FleetFactSyncFeedRequest
    readonly send: (
      answer: FleetFactSyncFeedResponse,
    ) => Effect.Effect<void, FleetFeedRefused>
    readonly acked: (
      pages: number,
    ) => Effect.Effect<ReadonlyArray<number> | undefined>
    readonly plans?: FeedPlanHeld
    readonly ackedPages?: (exchangeId: string) => Effect.Effect<number>
  }) =>
    Effect.gen(function* () {
      const plans: FeedPlanHeld = input.plans ?? feedPlanHeld()
      const paced = (bytes: number, millis: number) => {
        plans.pageBytes = pacedPageBytes({
          was: plans.pageBytes,
          bytes,
          millis,
        })
      }
      const request = yield* Schema.decodeUnknownEffect(
        FleetFactSyncFeedRequestSchema,
        { onExcessProperty: "error" },
      )(input.request).pipe(
        Effect.mapError(
          () =>
            new FleetFeedRefused({ message: "The feed request is malformed." }),
        ),
      )
      const auth = yield* input.auth
      if (auth.computerId !== request.sourceComputer.computerId)
        return yield* new FleetFeedRefused({
          message:
            "A feed request must name the authenticated asking computer.",
        })
      const entitled = yield* entitledAll(auth, request)
      const { allowed, refused, refusedOwners, withheld } = entitled
      let entitledUntil = entitled.until
      let toldCursor: FeedCursor = request.after ?? {
        position: 0,
        run: FLEET_FACT_SYNC_FEED_ORIGIN,
      }
      const send = (body: {
        readonly entries: ReadonlyArray<FleetFactSyncFeedEntry>
        readonly cursor: FeedCursor
        readonly complete: boolean
        readonly restarted?: true
        readonly ahead?: true
        readonly offer?: FleetFeedOffer
        readonly named?: ReadonlyArray<FleetFactSyncFeedEntry>
        readonly heads?: {
          readonly after: number
          readonly factIds: ReadonlyArray<string>
          readonly cut: boolean
        }
      }) =>
        Effect.suspend(() => {
          if (body.ahead !== true && body.offer === undefined)
            toldCursor = body.cursor
          const response = {
            protocolVersion: FLEET_FACT_SYNC_PROTOCOL_VERSION,
            exchangeId: request.exchangeId,
            sourceComputer: request.targetComputer,
            targetComputer: request.sourceComputer,
            owner: request.owner,
            entries: body.entries,
            cursor: body.cursor,
            complete: body.complete,
            refused,
            refusedOwners,
          }
          const told =
            body.restarted === true
              ? { ...response, restarted: true as const }
              : body.ahead === true
                ? { ...response, ahead: true as const }
                : body.offer !== undefined
                  ? { ...response, offer: body.offer }
                  : response
          const restarted =
            body.named !== undefined && body.named.length > 0
              ? { ...told, named: body.named }
              : told
          return Schema.decodeUnknownEffect(FleetFactSyncFeedResponseSchema)(
            body.heads === undefined
              ? restarted
              : { ...restarted, heads: body.heads },
          ).pipe(
            Effect.mapError(
              () =>
                new FleetFeedRefused({
                  message: "This computer could not shape its feed answer.",
                }),
            ),
            Effect.flatMap(input.send),
          )
        })
      const origin: FeedCursor = {
        position: 0,
        run: FLEET_FACT_SYNC_FEED_ORIGIN,
      }
      const startAt: FeedCursor = request.after ?? origin
      const known = yield* deps.bounded(
        Effect.gen(function* () {
          if ((yield* runAt(startAt.position)) !== startAt.run) return false
          if (request.until === undefined) return true
          return (yield* runAt(request.until.position)) === request.until.run
        }),
      )
      if (!known)
        return yield* send({
          entries: [],
          cursor: origin,
          complete: false,
          restarted: true,
        })
      const hub = yield* factScopesAdmittedHubOf(database)
      return yield* Effect.scoped(
        Effect.gen(function* () {
          const changes = yield* PubSub.subscribe(hub)
          const standing = yield* PubSub.subscribe(
            yield* openFleetChanges(database),
          )
          let after = startAt
          let pages = 0
          let plan: FeedPlan | null = null
          let planAt: number | null = startAt.position
          let planEnd: FeedCursor | null = null
          const untilKey = JSON.stringify(request.until ?? null)
          const kept = plans.current
          plans.current = null
          if (
            kept !== null &&
            kept.until === untilKey &&
            kept.plan.allowed === allowedKey(allowed)
          ) {
            const acked =
              (input.ackedPages === undefined
                ? 0
                : yield* input.ackedPages(kept.exchangeId)) - kept.firstPage
            const holds =
              acked < 0
                ? null
                : acked === 0
                  ? kept.startAfter
                  : (kept.pages[acked - 1]?.cursor ?? null)
            const resumeAt = kept.pages[acked]?.start ?? kept.sentThrough
            if (
              holds !== null &&
              holds.position === startAt.position &&
              holds.run === startAt.run &&
              resumeAt < kept.plan.positions.length
            ) {
              plan = kept.plan
              rewindPlan(plan, resumeAt)
              planAt = null
              plans.current = {
                plan,
                exchangeId: request.exchangeId,
                firstPage: 0,
                startAfter: startAt,
                until: untilKey,
                pages: [],
                sentThrough: resumeAt,
              }
              yield* Effect.logInfo(
                "A feed takes up a computer's earlier records where that computer left them.",
                {
                  peerComputerId: request.sourceComputer.computerId,
                  records: plan.positions.length - resumeAt,
                  of: plan.positions.length,
                },
              )
            }
          }
          const pagesSentAt: Array<number> = []
          const settleMillis = Effect.map(Clock.currentTimeMillis, (now) => {
            const oldest = pagesSentAt[0]
            return pagesSentAt.length === FEED_BUSY_PAGES &&
              oldest !== undefined &&
              now - oldest <= FEED_BUSY_MILLIS
              ? FEED_BUSY_SETTLE_MILLIS
              : FEED_BURST_SETTLE_MILLIS
          })
          let told = false
          let headsTold = request.headsAfter === undefined
          let named =
            request.wanted === undefined
              ? Array<FleetFactSyncFeedEntry>()
              : yield* deps.bounded(
                  factsMark.pipe(
                    Effect.flatMap((mark) =>
                      namedFor({ request, allowed, through: mark.position }),
                    ),
                  ),
                )
          const notePage = (read: {
            readonly cursor: FeedCursor
            readonly planned?: { readonly start: number; readonly end: number }
          }) => {
            const current = plans.current
            if (current === null || current.exchangeId !== request.exchangeId)
              return
            const start = read.planned?.start ?? current.sentThrough
            const end = read.planned?.end ?? current.sentThrough
            current.pages.push({ start, end, cursor: read.cursor })
            current.sentThrough = end
          }
          const withNamed = <
            A extends {
              readonly entries: ReadonlyArray<FleetFactSyncFeedEntry>
            },
          >(
            read: A,
          ) => {
            if (named.length === 0) return read
            const carried = new Set(read.entries.map((entry) => entry.position))
            const left = named.filter((entry) => !carried.has(entry.position))
            named = []
            return left.length === 0 ? read : { ...read, named: left }
          }
          const alsoFollowed = new Set(
            (request.authorsFollowed ?? []).map(
              (computer) => computer.computerId,
            ),
          )
          const offeredFirst = (entry: FleetFactSyncFeedEntry) => {
            const author = entry.envelope.payload.author
            return (
              "computer" in author &&
              author.computer.computerId !==
                request.targetComputer.computerId &&
              alsoFollowed.has(author.computer.computerId)
            )
          }
          const leavingOutHeld = <
            A extends {
              readonly entries: ReadonlyArray<FleetFactSyncFeedEntry>
              readonly named?: ReadonlyArray<FleetFactSyncFeedEntry>
              readonly planned?: unknown
            },
          >(
            read: A,
          ) =>
            Effect.gen(function* () {
              if (read.planned !== undefined) return read
              const toldAt = toldCursor
              const namedOffered = (entry: FleetFactSyncFeedEntry) =>
                entry.position <= toldAt.position || offeredFirst(entry)
              const asked = [
                ...read.entries.filter(offeredFirst),
                ...(read.named ?? []).filter(namedOffered),
              ]
              if (asked.length === 0) return read
              const offers = feedOffersOfRecords(
                yield* deps.bounded(
                  offeredRowsAt(asked.map((entry) => entry.position)),
                ),
              )
              if (offers.length === 0) return read
              const direct = read.entries.filter(
                (entry) => !offeredFirst(entry),
              )
              const directNamed = (read.named ?? []).filter(
                (entry) => !namedOffered(entry),
              )
              if (direct.length > 0 || directNamed.length > 0) {
                yield* send({
                  entries: direct,
                  cursor: toldAt,
                  complete: false,
                  ahead: true,
                  named: directNamed,
                })
                notePage({ cursor: toldAt })
                pages += 1
              }
              const held = new Set<number>()
              for (const each of offers) {
                yield* send({
                  entries: [],
                  cursor: toldAt,
                  complete: false,
                  offer: each.offer,
                })
                notePage({ cursor: toldAt })
                pages += 1
                for (const index of (yield* input.acked(pages)) ?? [])
                  for (const position of each.positions[index] ?? [])
                    held.add(position)
              }
              yield* Effect.logDebug(
                "A feed leaves out the records a computer already holds that it would have passed on from another computer.",
                {
                  peerComputerId: request.sourceComputer.computerId,
                  held: held.size,
                  of: asked.length,
                },
              )
              const sending = (entry: FleetFactSyncFeedEntry) =>
                !held.has(entry.position)
              return {
                ...read,
                entries: read.entries.filter(
                  (entry) => offeredFirst(entry) && sending(entry),
                ),
                named: (read.named ?? []).filter(
                  (entry) => namedOffered(entry) && sending(entry),
                ),
              }
            })
          for (;;) {
            const read: {
              readonly entries: ReadonlyArray<FleetFactSyncFeedEntry>
              readonly cursor: FeedCursor
              readonly complete: boolean
              readonly ahead?: true
              readonly planned?: {
                readonly start: number
                readonly end: number
              }
              readonly bytes?: number
            } =
              allowed.size === 0
                ? {
                    entries: Array<FleetFactSyncFeedEntry>(),
                    cursor: after,
                    complete: true,
                  }
                : yield* Effect.gen(function* () {
                    const through =
                      request.until ?? (yield* deps.bounded(factsMark))
                    if (plan !== null && plan.allowed !== allowedKey(allowed)) {
                      plan = null
                      plans.current = null
                      planAt = after.position
                    }
                    if (plan === null && planAt === after.position) {
                      planAt = null
                      plan = yield* planCatchUp({
                        asker: request.sourceComputer.computerId,
                        allowed,
                        after,
                        through,
                        pageFacts: request.maximumFacts,
                      })
                      if (plan !== null && plan.offers.length > 0) {
                        const offering = plan
                        const held = new Set<number>()
                        for (const each of offering.offers) {
                          yield* send({
                            entries: [],
                            cursor: after,
                            complete: false,
                            offer: each.offer,
                          })
                          pages += 1
                          for (const index of (yield* input.acked(pages)) ?? [])
                            for (const position of each.positions[index] ?? [])
                              held.add(position)
                        }
                        leaveOutHeld(offering, held)
                        yield* Effect.logInfo(
                          "A feed leaves out the earlier records a computer already holds.",
                          {
                            peerComputerId: request.sourceComputer.computerId,
                            held: held.size,
                            of: held.size + offering.positions.length,
                            offers: offering.offers.length,
                          },
                        )
                        if (offering.positions.length === 0) {
                          planEnd = offering.through
                          if (offering.through.position < through.position)
                            planAt = offering.through.position
                          plan = null
                        }
                      }
                      if (plan !== null) {
                        plans.current = {
                          plan,
                          exchangeId: request.exchangeId,
                          firstPage: pages,
                          startAfter: after,
                          until: untilKey,
                          pages: [],
                          sentThrough: 0,
                        }
                        yield* Effect.logInfo(
                          "A feed brings a computer's earlier records with the Space heads and the Tasks it last worked on first.",
                          {
                            peerComputerId: request.sourceComputer.computerId,
                            records: plan.positions.length,
                            after: after.position,
                            through: plan.through.position,
                          },
                        )
                      }
                    }
                    if (planEnd !== null) {
                      const end = planEnd
                      planEnd = null
                      return {
                        entries: Array<FleetFactSyncFeedEntry>(),
                        cursor: end,
                        complete: false,
                        bytes: 0,
                      }
                    }
                    if (plan === null)
                      return yield* deps.bounded(
                        page({
                          request,
                          allowed,
                          after,
                          through,
                          maxBytes: plans.pageBytes,
                        }),
                      )
                    const current = plan
                    const planned = yield* deps.bounded(
                      plannedPage({
                        request,
                        allowed,
                        plan: current,
                        maxBytes: plans.pageBytes,
                      }),
                    )
                    const start = current.at
                    const told = current.floor
                    sendPlanned(current, planned.at)
                    if (current.at >= current.positions.length) {
                      planEnd = current.through
                      if (current.through.position < through.position)
                        planAt = current.through.position
                      plan = null
                    }
                    return {
                      entries: planned.entries,
                      cursor: told,
                      complete: false,
                      ahead: true as const,
                      planned: { start, end: planned.at },
                      bytes: planned.bytes,
                    }
                  })
            const headsAfter = request.headsAfter
            if (!headsTold && headsAfter !== undefined && read.complete) {
              headsTold = true
              yield* send({
                ...(yield* leavingOutHeld(withNamed(read))),
                heads: yield* deps.bounded(
                  headsOf({
                    asker: request.sourceComputer.computerId,
                    allowed,
                    after: Math.min(headsAfter, read.cursor.position),
                    through: read.cursor.position,
                  }),
                ),
              })
              notePage(read)
              told = true
              pages += 1
              yield* input.acked(pages)
              after = read.cursor
              continue
            }
            if (
              read.entries.length > 0 ||
              !read.complete ||
              !told ||
              request.until !== undefined
            ) {
              const sentAt = yield* Clock.currentTimeMillis
              if (read.entries.length > 0) {
                pagesSentAt.push(sentAt)
                if (pagesSentAt.length > FEED_BUSY_PAGES) pagesSentAt.shift()
              }
              yield* send(yield* leavingOutHeld(withNamed(read)))
              notePage(read)
              told = true
              pages += 1
              yield* input.acked(pages)
              paced(read.bytes ?? 0, (yield* Clock.currentTimeMillis) - sentAt)
              after = read.cursor
              if (request.until !== undefined && read.complete) return
              continue
            }
            after = read.cursor
            const lapses = entitledUntil - (yield* Clock.currentTimeMillis)
            yield* Effect.raceFirst(
              changedIn(changes, allowed, withheld),
              PubSub.take(standing).pipe(
                Effect.repeat({
                  until: (change) =>
                    change === "paired" || change === "certified",
                }),
              ),
            ).pipe(
              Number.isFinite(lapses)
                ? Effect.timeoutOption(Math.max(0, lapses) + 1)
                : Effect.asSome,
            )
            yield* Effect.sleep(Duration.millis(yield* settleMillis))
            const still = yield* entitledAll(yield* input.auth, request)
            entitledUntil = still.until
            const grew = [...still.allowed.keys()].some(
              (key) => !allowed.has(key),
            )
            const lost = [...allowed.keys()].filter(
              (key) => !still.allowed.has(key),
            )
            for (const key of lost) allowed.delete(key)
            if (grew || lost.length > 0) {
              refused.splice(0, refused.length, ...still.refused)
              refusedOwners.splice(
                0,
                refusedOwners.length,
                ...still.refusedOwners,
              )
              for (const key of still.withheld) withheld.add(key)
              told = false
            }
          }
        }),
      )
    }).pipe(asReadOnlySqliteWork)
}
