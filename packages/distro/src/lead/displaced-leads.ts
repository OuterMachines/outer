import {
  LEAD_HANDOFF_KEY,
  LeadConnectionStatementSchema,
  LeadHandoffSchema,
  leadConnectionKey,
  leadOwnerId,
  type LeadCursor,
  type LeadOwner,
  type LeadTerm,
} from "@outer/gate/contracts/lead"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, asc, desc, eq, gt, lt } from "drizzle-orm"
import { Effect, Option, Schema } from "effect"
import { outerLeadFeed, outerLeadTerms } from "#outer/lead/lead-schema"
import type { LeadReplica } from "#outer/lead/lead-replica"

export type DisplacedTerms = {
  key: string | null
  newest: ReadonlyMap<string, number>
}

export const displacedTermsUnread = (): DisplacedTerms => ({
  key: null,
  newest: new Map(),
})

const writtenValue = <A, I>(value: Schema.Codec<A, I>) =>
  Schema.decodeUnknownOption(
    Schema.fromJsonString(
      Schema.Struct({
        item: Schema.Struct({
          kind: Schema.Literal("write"),
          write: Schema.Struct({ body: Schema.Struct({ value }) }),
        }),
      }),
    ),
  )

const decodeHandoff = writtenValue(LeadHandoffSchema)

const decodeStatement = writtenValue(LeadConnectionStatementSchema)

const STATEMENTS_READ_AT_ONCE = 8

const handoffKey = (revision: number, term: number, lead: string, to: string) =>
  `${revision}\u0000${term}\u0000${lead}\u0000${to}`

const newestDisplacements = (
  database: SqliteGatewayDatabaseService,
  ownerId: string,
) =>
  Effect.gen(function* () {
    const terms = yield* database.db
      .select({
        term: outerLeadTerms.term,
        lead: outerLeadTerms.lead,
        from: outerLeadTerms.fromRevision,
      })
      .from(outerLeadTerms)
      .where(eq(outerLeadTerms.owner, ownerId))
      .orderBy(asc(outerLeadTerms.term))
      .all()
    const handoffs = yield* database.db
      .select({
        revision: outerLeadFeed.revision,
        entryJson: outerLeadFeed.entryJson,
      })
      .from(outerLeadFeed)
      .where(
        and(
          eq(outerLeadFeed.owner, ownerId),
          eq(outerLeadFeed.objectKey, LEAD_HANDOFF_KEY),
          eq(outerLeadFeed.kind, "write"),
        ),
      )
      .all()
    const planned = new Set<string>()
    for (const row of handoffs) {
      const handoff = decodeHandoff(row.entryJson)
      if (Option.isSome(handoff)) {
        const { term, to } = handoff.value.item.write.body.value
        planned.add(handoffKey(row.revision, term.term, term.lead, to))
      }
    }
    const newest = new Map<string, number>()
    terms.forEach((after, at) => {
      const before = terms[at - 1]
      if (
        before !== undefined &&
        before.lead !== after.lead &&
        !planned.has(
          handoffKey(after.from, before.term, before.lead, after.lead),
        )
      )
        newest.set(before.lead, after.from)
    })
    return newest
  })

const connectedSince = (
  database: SqliteGatewayDatabaseService,
  ownerId: string,
  computer: string,
  after: number,
) =>
  Effect.gen(function* () {
    let before = Number.MAX_SAFE_INTEGER
    for (;;) {
      const rows = yield* database.db
        .select({
          revision: outerLeadFeed.revision,
          entryJson: outerLeadFeed.entryJson,
        })
        .from(outerLeadFeed)
        .where(
          and(
            eq(outerLeadFeed.owner, ownerId),
            eq(outerLeadFeed.objectKey, leadConnectionKey(computer)),
            eq(outerLeadFeed.kind, "write"),
            gt(outerLeadFeed.revision, after),
            lt(outerLeadFeed.revision, before),
          ),
        )
        .orderBy(desc(outerLeadFeed.revision))
        .limit(STATEMENTS_READ_AT_ONCE)
        .all()
      if (
        rows.some((row) => {
          const statement = decodeStatement(row.entryJson)
          return (
            Option.isSome(statement) &&
            statement.value.item.write.body.value.state === "connected"
          )
        })
      )
        return true
      const last = rows.at(-1)
      if (last === undefined || rows.length < STATEMENTS_READ_AT_ONCE)
        return false
      before = last.revision
    }
  })

export const displacedLeads = (input: {
  readonly database: SqliteGatewayDatabaseService
  readonly owner: LeadOwner
  readonly self: string
  readonly computers: ReadonlyArray<string>
  readonly read: DisplacedTerms
}) =>
  Effect.gen(function* () {
    const ownerId = leadOwnerId(input.owner)
    const top = yield* input.database.db
      .select({
        term: outerLeadTerms.term,
        lead: outerLeadTerms.lead,
        fromChain: outerLeadTerms.fromChain,
      })
      .from(outerLeadTerms)
      .where(eq(outerLeadTerms.owner, ownerId))
      .orderBy(desc(outerLeadTerms.term))
      .limit(1)
      .get()
    if (top === undefined) return []
    const key = `${top.term}\u0000${top.lead}\u0000${top.fromChain ?? ""}`
    if (input.read.key !== key) {
      input.read.newest = yield* newestDisplacements(input.database, ownerId)
      input.read.key = key
    }
    const remembered: Array<string> = []
    for (const computer of input.computers) {
      const from = input.read.newest.get(computer)
      if (
        computer !== input.self &&
        from !== undefined &&
        !(yield* connectedSince(input.database, ownerId, computer, from))
      )
        remembered.push(computer)
    }
    return remembered
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(
        "This computer could not read from its feed which leads it took the lead from without a hand-off; it looks only for the computers ranked above it this round.",
        { code: "displaced_leads_unread", cause },
      ).pipe(Effect.as<ReadonlyArray<string>>([])),
    ),
  )

type DisplacesHeard =
  | { readonly taken: true; readonly term: number; readonly at: number }
  | {
      readonly taken: false
      readonly code:
        | "displaces_without_term"
        | "displaces_from_follower"
        | "displaces_joined"
        | "displaces_names_no_term_here"
        | "displaces_parted_elsewhere"
      readonly why: string
    }

export const displacesHeard = (input: {
  readonly replica: LeadReplica["Service"]
  readonly owner: LeadOwner
  readonly caller: string
  readonly heard: LeadCursor
  readonly terms: ReadonlyArray<LeadTerm>
}) =>
  Effect.gen(function* () {
    const top = input.heard.term
    if (top === null)
      return {
        taken: false,
        code: "displaces_without_term",
        why: `${input.caller} named no term of its own`,
      } satisfies DisplacesHeard
    if (top.lead !== input.caller)
      return {
        taken: false,
        code: "displaces_from_follower",
        why: `${input.caller} holds a term ${top.lead} leads, not one of its own`,
      } satisfies DisplacesHeard
    const named = [
      top,
      ...input.terms.filter((term) => term.term < top.term),
    ].toSorted((left, right) => right.term - left.term)
    const mine = yield* input.replica.terms(input.owner)
    for (const [at, theirs] of named.entries()) {
      const held = mine.find((term) => term.term === theirs.term)
      if (
        held === undefined ||
        held.lead !== theirs.lead ||
        held.from !== theirs.from ||
        held.fromChain !== theirs.fromChain
      )
        continue
      const next = named[at - 1]
      if (next === undefined)
        return {
          taken: false,
          code: "displaces_joined",
          why: `this computer holds ${input.caller}'s own term ${top.term}`,
        } satisfies DisplacesHeard
      const here = yield* input.replica
        .cursorAt(input.owner, next.from)
        .pipe(Effect.option)
      return Option.isSome(here) &&
        next.fromChain !== null &&
        here.value.revision === next.from &&
        here.value.chain === next.fromChain
        ? ({
            taken: true,
            term: theirs.term,
            at: next.from,
          } satisfies DisplacesHeard)
        : ({
            taken: false,
            code: "displaces_parted_elsewhere",
            why: `${input.caller}'s history left term ${theirs.term} at revision ${next.from}, where this computer's copy differs`,
          } satisfies DisplacesHeard)
    }
    return {
      taken: false,
      code: "displaces_names_no_term_here",
      why: `${input.caller} names no term this computer holds alike`,
    } satisfies DisplacesHeard
  })
