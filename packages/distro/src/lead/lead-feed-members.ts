import { FleetEd25519Verifier } from "@outer/gate/contracts/fleet-fact"
import type { ContextMemberRecord } from "@outer/gate/contracts/context-identity"
import { contextMemberView } from "@outer/gate/contracts/context-members"
import {
  LeadFeedEntrySchema,
  leadOwnerId,
  type LeadFeedEntry,
  type LeadOwner,
} from "@outer/gate/contracts/lead"
import {
  LEAD_MEMBER_KINDS,
  LeadMembersCarriedClearSchema,
} from "@outer/gate/contracts/lead-clear"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, asc, eq, inArray, sql } from "drizzle-orm"
import { Context, Data, Effect, Layer, Option, Schema } from "effect"
import { afterSqliteTransactionRollback } from "#outer/database/sqlite-transaction"
import { leadOwnerOfId } from "#outer/lead/lead-owner-of-id"
import { LeadIdentitiesHere } from "#outer/lead/lead-ports"
import { outerLeadFeed } from "#outer/lead/lead-schema"

export class LeadFeedMembersError extends Data.TaggedError(
  "LeadFeedMembersError",
)<{ readonly message: string; readonly cause?: unknown }> {}

export type FeedMemberKey = {
  readonly keyId: string
  readonly publicKeyMultibase: string
}

export type FeedMembers = {
  readonly records: ReadonlyArray<ContextMemberRecord>
  readonly live: ReadonlyMap<string, FeedMemberKey>
}

const decodeCarriedMembers = Schema.decodeUnknownOption(
  LeadMembersCarriedClearSchema,
)

const decodeEntry = Schema.decodeUnknownEffect(
  Schema.fromJsonString(LeadFeedEntrySchema),
)

export const membersCarriedBy = (body: {
  readonly kind: string
  readonly value: unknown
}): ReadonlyArray<ContextMemberRecord> =>
  LEAD_MEMBER_KINDS.has(body.kind)
    ? Option.match(decodeCarriedMembers(body.value), {
        onNone: () => [],
        onSome: (carried) => carried.value.members,
      })
    : []

export const carriedMembersOf = (
  entry: LeadFeedEntry,
): ReadonlyArray<ContextMemberRecord> =>
  entry.item.kind === "record" ? membersCarriedBy(entry.item.record.body) : []

const nobody: FeedMembers = { records: [], live: new Map() }

export const memberKeyAt = (
  members: FeedMembers,
  computer: string,
  keyId: string,
) => {
  const key = members.live.get(computer)
  return key !== undefined && key.keyId === keyId
    ? Option.some(key)
    : Option.none<FeedMemberKey>()
}

type LeadFeedMembersApi = {
  readonly now: (
    owner: LeadOwner,
  ) => Effect.Effect<FeedMembers, LeadFeedMembersError>
  readonly atRevision: (
    owner: LeadOwner,
    revision: number,
  ) => Effect.Effect<FeedMembers, LeadFeedMembersError>
  readonly after: (
    owner: LeadOwner,
    held: FeedMembers,
    carried: ReadonlyArray<ContextMemberRecord>,
  ) => Effect.Effect<FeedMembers, LeadFeedMembersError>
  readonly took: (
    owner: string,
    entry: LeadFeedEntry,
  ) => Effect.Effect<void, LeadFeedMembersError>
  readonly rebuilt: (
    owner: string,
    before: ReadonlyArray<ContextMemberRecord>,
  ) => Effect.Effect<void, LeadFeedMembersError>
  readonly removedSince: (
    owner: LeadOwner,
    computer: string,
  ) => Effect.Effect<
    Option.Option<{ readonly at: number; readonly revision: number }>,
    LeadFeedMembersError
  >
}

export class LeadFeedMembers extends Context.Service<
  LeadFeedMembers,
  LeadFeedMembersApi
>()("@outer/distro/LeadFeedMembers") {}

export const leadFeedMembersLayer = Layer.effect(
  LeadFeedMembers,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const verifier = yield* FleetEd25519Verifier
    const identities = yield* LeadIdentitiesHere
    const db = database.db
    const held = new Map<string, FeedMembers>()
    const timeline = new Map<
      string,
      ReadonlyArray<{
        readonly revision: number
        readonly carried: ReadonlyArray<ContextMemberRecord>
      }>
    >()
    const forget = (owner: string) => {
      held.delete(owner)
      timeline.delete(owner)
    }
    const unreadable = (message: string) => (cause: unknown) =>
      new LeadFeedMembersError({ message, cause })
    const settle = (
      owner: LeadOwner,
      records: ReadonlyArray<ContextMemberRecord>,
    ) =>
      Effect.gen(function* () {
        if (owner.kind !== "context_identity") return Option.none<FeedMembers>()
        const genesis = yield* identities
          .firstMember(owner.contextIdentityId)
          .pipe(
            Effect.mapError(
              unreadable("This computer could not read the person's members."),
            ),
          )
        if (Option.isNone(genesis)) return Option.none<FeedMembers>()
        const view = yield* contextMemberView({
          contextIdentityId: owner.contextIdentityId,
          members: [genesis.value, ...records],
        }).pipe(
          Effect.provideService(FleetEd25519Verifier, verifier),
          Effect.mapError(
            unreadable(
              "The person's members in this feed do not begin with the person's first computer.",
            ),
          ),
        )
        const live = new Map<string, FeedMemberKey>()
        for (const standing of view.standings)
          if (standing.until === null && standing.member.kind === "computer")
            live.set(standing.member.computerId, {
              keyId: standing.key.keyId,
              publicKeyMultibase: standing.key.publicKeyMultibase,
            })
        return Option.some<FeedMembers>({ records, live })
      })
    const memberRows = (id: string) =>
      db
        .select({
          at: outerLeadFeed.at,
          revision: outerLeadFeed.revision,
          entryJson: outerLeadFeed.entryJson,
        })
        .from(outerLeadFeed)
        .where(
          and(
            eq(outerLeadFeed.owner, id),
            eq(outerLeadFeed.kind, "record"),
            inArray(
              sql<string>`json_extract(${outerLeadFeed.entryJson}, '$.item.record.body.kind')`,
              [...LEAD_MEMBER_KINDS],
            ),
          ),
        )
        .orderBy(asc(outerLeadFeed.revision))
        .all()
        .pipe(
          Effect.mapError(
            unreadable(
              "This computer could not read the member records in its copy of the feed.",
            ),
          ),
        )
    const removedSince = (owner: LeadOwner, computer: string) =>
      Effect.gen(function* () {
        const keys = new Set<string>()
        const excluded = new Map<
          string,
          { readonly at: number; readonly revision: number }
        >()
        for (const row of yield* memberRows(leadOwnerId(owner))) {
          const entry = yield* decodeEntry(row.entryJson).pipe(
            Effect.mapError(
              unreadable("A feed entry this computer holds does not read."),
            ),
          )
          for (const record of carriedMembersOf(entry)) {
            if (
              record.kind === "voucher" &&
              record.member.kind === "computer" &&
              record.member.computerId === computer
            )
              keys.add(record.key.keyId)
            if (
              record.kind === "exclusion" &&
              keys.has(record.keyId) &&
              !excluded.has(record.keyId)
            )
              excluded.set(record.keyId, {
                at: Date.parse(row.at),
                revision: row.revision,
              })
          }
        }
        const latest = [...excluded.values()].reduce<
          { readonly at: number; readonly revision: number } | undefined
        >(
          (newest, one) =>
            newest === undefined || one.revision > newest.revision
              ? one
              : newest,
          undefined,
        )
        return Option.fromUndefinedOr(latest)
      })
    const historyOf = (owner: LeadOwner) =>
      Effect.gen(function* () {
        const id = leadOwnerId(owner)
        const cached = timeline.get(id)
        if (cached !== undefined) return cached
        if (owner.kind !== "context_identity") return []
        const rows = yield* memberRows(id)
        const items: Array<{
          readonly revision: number
          readonly carried: ReadonlyArray<ContextMemberRecord>
        }> = []
        for (const row of rows) {
          const entry = yield* decodeEntry(row.entryJson).pipe(
            Effect.mapError(
              unreadable("A feed entry this computer holds does not read."),
            ),
          )
          const carried = carriedMembersOf(entry)
          if (carried.length > 0)
            items.push({ revision: row.revision, carried })
        }
        timeline.set(id, items)
        return items
      })
    const atRevision = (owner: LeadOwner, revision: number) =>
      Effect.gen(function* () {
        if (owner.kind !== "context_identity") return nobody
        const items = yield* historyOf(owner)
        const records: Array<ContextMemberRecord> = []
        for (const item of items) {
          if (item.revision > revision) break
          records.push(...item.carried)
        }
        const settled = yield* settle(owner, records)
        return Option.getOrElse(settled, () => nobody)
      })
    const now = (owner: LeadOwner) =>
      Effect.gen(function* () {
        const id = leadOwnerId(owner)
        const known = held.get(id)
        if (known !== undefined) return known
        if (owner.kind !== "context_identity") return nobody
        const items = yield* historyOf(owner)
        const records = items.flatMap((item) => item.carried)
        const settled = yield* settle(owner, records)
        if (Option.isNone(settled)) return nobody
        held.set(id, settled.value)
        return settled.value
      })
    const after = (
      owner: LeadOwner,
      members: FeedMembers,
      carried: ReadonlyArray<ContextMemberRecord>,
    ) =>
      carried.length === 0
        ? Effect.succeed(members)
        : settle(owner, [...members.records, ...carried]).pipe(
            Effect.map((settled) => Option.getOrElse(settled, () => members)),
          )
    const ordered = (
      owner: string,
      members: (
        leadOwner: LeadOwner,
      ) => Effect.Effect<FeedMembers, LeadFeedMembersError>,
      before: ReadonlyArray<ContextMemberRecord> = [],
    ) =>
      Effect.gen(function* () {
        yield* afterSqliteTransactionRollback(
          Effect.sync(() => forget(owner)),
          database,
          `lead-feed-members:${owner}`,
        )
        const leadOwner = leadOwnerOfId(owner)
        if (
          Option.isNone(leadOwner) ||
          leadOwner.value.kind !== "context_identity"
        ) {
          forget(owner)
          return
        }
        const settled = yield* members(leadOwner.value)
        held.set(owner, settled)
        const still = new Set(settled.records.map((record) => record.signature))
        yield* identities
          .order({
            contextIdentityId: leadOwner.value.contextIdentityId,
            numbered: settled.records,
            dropped: before.filter((record) => !still.has(record.signature)),
          })
          .pipe(
            Effect.mapError(
              unreadable(
                "This computer could not put the person's members in the order of its copy of the feed.",
              ),
            ),
          )
      })
    const took = (owner: string, entry: LeadFeedEntry) => {
      const carried = carriedMembersOf(entry)
      return carried.length === 0
        ? Effect.void
        : ordered(owner, (leadOwner) => {
            timeline.delete(owner)
            const known = held.get(owner)
            return known === undefined
              ? now(leadOwner)
              : after(leadOwner, known, carried)
          })
    }
    const rebuilt = (
      owner: string,
      before: ReadonlyArray<ContextMemberRecord>,
    ) =>
      ordered(
        owner,
        (leadOwner) =>
          Effect.sync(() => forget(owner)).pipe(Effect.andThen(now(leadOwner))),
        before,
      )
    return LeadFeedMembers.of({
      now,
      atRevision,
      after,
      took,
      rebuilt,
      removedSince,
    })
  }),
)
