import { decodeUnknownSyncWithVersionGuard } from "@outer/gate/contracts/schema-version"
import type { SpaceOperationContext } from "@outer/gate/contracts/spaces"
import { EvidenceIdSchema, TaskIdSchema } from "@outer/gate/contracts/task"
import { Context as EffectContext, Schema } from "effect"
import type { GatewayServiceEffect } from "./common.js"

export const SPACE_ACTIVITY_SCHEMA_VERSION = "space-activity.v1" as const

/**
 * A page is bounded so one read cannot walk a Space's whole ledger, and the
 * default is the page the Activity facet draws.
 */
export const SPACE_ACTIVITY_MAX_PAGE_SIZE = 200
export const SPACE_ACTIVITY_DEFAULT_PAGE_SIZE = 50

const SpaceActivityNonEmptyStringSchema = Schema.Trim.check(
  Schema.isMinLength(1),
)
const SpaceActivityIsoTimestampSchema = SpaceActivityNonEmptyStringSchema.check(
  Schema.makeFilter((value) => {
    const epochMs = Date.parse(value)
    return Number.isFinite(epochMs) && new Date(epochMs).toISOString() === value
      ? undefined
      : "Space activity timestamps must be canonical UTC ISO instants."
  }),
)
const SpaceActivitySpaceSlugSchema = SpaceActivityNonEmptyStringSchema
const SpaceActivityTaskIdWireSchema = Schema.toEncoded(TaskIdSchema)
const SpaceActivityEvidenceIdWireSchema = Schema.toEncoded(EvidenceIdSchema)
const SpaceActivityCountSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)

/**
 * The Activity facet's filter chips. A group is the unit a reader filters by;
 * an event kind is the unit a row states. Both are closed vocabularies, so a
 * producer cannot smuggle a free string into either.
 */
export const SpaceActivityKindGroupSchema = Schema.Literals([
  "task",
  "tools",
  "authority",
  "space",
])
export type SpaceActivityKindGroup = Schema.Schema.Type<
  typeof SpaceActivityKindGroupSchema
>
export const SPACE_ACTIVITY_KIND_GROUPS = [
  "task",
  "tools",
  "authority",
  "space",
] as const satisfies ReadonlyArray<SpaceActivityKindGroup>

/**
 * The typed event vocabulary. Every kind here is derivable from a record the
 * Evidence ledger already stores — a kind nothing can emit would be a promise
 * the stream cannot keep, so the coverage statement carries the gaps instead.
 */
export const SpaceActivityEventKindSchema = Schema.Literals([
  // work
  "task.intent_materialized",
  "task.message_sent",
  "task.started",
  "task.completed",
  "task.settled",
  "task.waiting",
  "task.cancelled",
  "task.artifact_produced",
  "task.file_mutated",
  // tools
  "tool.called",
])
export type SpaceActivityEventKind = Schema.Schema.Type<
  typeof SpaceActivityEventKindSchema
>

/**
 * Group membership is data, not a naming convention: a reader must not have to
 * parse `task.` off the front of a string to know which chip a row belongs to.
 */
export const SPACE_ACTIVITY_EVENT_KIND_GROUP: Readonly<
  Record<SpaceActivityEventKind, SpaceActivityKindGroup>
  // oxlint-disable-next-line outer-anti-slop/no-known-value-widening -- This explicit type is the stable Gate ABI contract; preserving that owner-facing annotation is intentional.
> = {
  "task.intent_materialized": "task",
  "task.message_sent": "task",
  "task.started": "task",
  "task.completed": "task",
  "task.settled": "task",
  "task.waiting": "task",
  "task.cancelled": "task",
  "task.artifact_produced": "task",
  "task.file_mutated": "task",
  "tool.called": "tools",
}

export function spaceActivityKindGroup(
  kind: SpaceActivityEventKind,
): SpaceActivityKindGroup {
  return SPACE_ACTIVITY_EVENT_KIND_GROUP[kind]
}

export function spaceActivityKindsForGroup(
  group: SpaceActivityKindGroup,
): ReadonlyArray<SpaceActivityEventKind> {
  return SpaceActivityEventKindSchema.literals.filter(
    (kind) => SPACE_ACTIVITY_EVENT_KIND_GROUP[kind] === group,
  )
}

/**
 * The citation carried by every row. It mirrors the Evidence record kinds
 * exactly, so a row can cite any record the ledger actually holds.
 */
export const SpaceActivityCitationKindSchema = Schema.Literals([
  "fact",
  "artifact",
  "diagnostic",
  "projection",
])
export type SpaceActivityCitationKind = Schema.Schema.Type<
  typeof SpaceActivityCitationKindSchema
>

export const SpaceActivityCitationSchema = Schema.Struct({
  evidenceId: SpaceActivityEvidenceIdWireSchema,
  taskId: SpaceActivityTaskIdWireSchema,
  kind: SpaceActivityCitationKindSchema,
})
export type SpaceActivityCitation = Schema.Codec.Encoded<
  typeof SpaceActivityCitationSchema
>

/**
 * Colour discipline for the facet: a row that is simply history takes none.
 * The tone is computed with the row rather than left to the surface, so two
 * surfaces cannot disagree about which rows are not history.
 */
export const SpaceActivityToneSchema = Schema.Literals([
  "history",
  "warning",
  "failure",
])
export type SpaceActivityTone = Schema.Schema.Type<
  typeof SpaceActivityToneSchema
>

/**
 * A row the reader may not see states that it exists and why it is withheld.
 * A gap in an audit trail that looks like an absence is worse than one that
 * admits itself, so `withheld` rows keep their place in the order and their
 * citation, and surrender only their object text.
 */
export const SpaceActivityDisclosureSchema = Schema.Literals([
  "disclosed",
  "withheld",
])
export type SpaceActivityDisclosure = Schema.Schema.Type<
  typeof SpaceActivityDisclosureSchema
>

export const SpaceActivityWithheldReasonSchema = Schema.Literals([
  "authority",
  "undecodable",
])
export type SpaceActivityWithheldReason = Schema.Schema.Type<
  typeof SpaceActivityWithheldReasonSchema
>

export const SpaceActivityRowSchema = Schema.Struct({
  citation: SpaceActivityCitationSchema,
  kind: SpaceActivityEventKindSchema,
  group: SpaceActivityKindGroupSchema,
  occurredAt: SpaceActivityIsoTimestampSchema,
  taskId: SpaceActivityTaskIdWireSchema,
  disclosure: SpaceActivityDisclosureSchema,
  object: Schema.NullOr(SpaceActivityNonEmptyStringSchema),
  withheldReason: Schema.optional(SpaceActivityWithheldReasonSchema),
  tone: SpaceActivityToneSchema,
}).check(
  Schema.makeFilter((row) => {
    if (row.group !== SPACE_ACTIVITY_EVENT_KIND_GROUP[row.kind]) {
      return {
        path: ["group"],
        issue:
          "An activity row must state the group its event kind belongs to.",
      }
    }
    if (row.citation.taskId !== row.taskId) {
      return {
        path: ["citation", "taskId"],
        issue: "An activity row must cite Evidence inside the Task it names.",
      }
    }
    if (row.disclosure === "withheld") {
      if (row.object !== null) {
        return {
          path: ["object"],
          issue: "A withheld activity row must not carry its object text.",
        }
      }
      if (row.withheldReason === undefined) {
        return {
          path: ["withheldReason"],
          issue: "A withheld activity row must state why it is withheld.",
        }
      }
      return undefined
    }
    if (row.object === null) {
      return {
        path: ["object"],
        issue: "A disclosed activity row must carry its object text.",
      }
    }
    if (row.withheldReason !== undefined) {
      return {
        path: ["withheldReason"],
        issue: "A disclosed activity row must not state a withheld reason.",
      }
    }
    return undefined
  }),
)
export type SpaceActivityRow = Schema.Codec.Encoded<
  typeof SpaceActivityRowSchema
>

/**
 * The keyset a later page resumes from. Ordering is `(occurredAt, evidenceId)`
 * descending, and `evidenceId` is unique, so the pair is a total order: an
 * append concurrent with paging lands above the cursor and can neither shift a
 * later page nor make a row appear twice.
 */
export const SpaceActivityCursorSchema = Schema.Struct({
  occurredAt: SpaceActivityIsoTimestampSchema,
  evidenceId: SpaceActivityEvidenceIdWireSchema,
})
export type SpaceActivityCursor = Schema.Codec.Encoded<
  typeof SpaceActivityCursorSchema
>

export const SpaceActivityWindowSchema = Schema.Struct({
  since: Schema.NullOr(SpaceActivityIsoTimestampSchema),
  until: Schema.NullOr(SpaceActivityIsoTimestampSchema),
}).check(
  Schema.makeFilter((window) =>
    window.since !== null &&
    window.until !== null &&
    window.since > window.until
      ? {
          path: ["since"],
          issue: "An activity window must not start after it ends.",
        }
      : undefined,
  ),
)
export type SpaceActivityWindow = Schema.Codec.Encoded<
  typeof SpaceActivityWindowSchema
>

/**
 * `groups` empty means every group, stated as emptiness rather than as a list
 * that would silently go stale when a group is added.
 */
export const SpaceActivityQuerySchema = Schema.Struct({
  spaceSlug: SpaceActivitySpaceSlugSchema,
  groups: Schema.Array(SpaceActivityKindGroupSchema),
  window: SpaceActivityWindowSchema,
  limit: Schema.Number.check(
    Schema.isInt(),
    Schema.isGreaterThan(0),
    Schema.isLessThanOrEqualTo(SPACE_ACTIVITY_MAX_PAGE_SIZE),
  ),
  cursor: Schema.NullOr(SpaceActivityCursorSchema),
}).check(
  Schema.makeFilter((query) => {
    const seen = new Set<string>()
    for (const group of query.groups) {
      if (seen.has(group)) {
        return {
          path: ["groups"],
          issue: "An activity query must name each kind group once.",
        }
      }
      seen.add(group)
    }
    return undefined
  }),
)
export type SpaceActivityQuery = Schema.Codec.Encoded<
  typeof SpaceActivityQuerySchema
>

/**
 * What the stream can and cannot source, per group, stated on every read. A
 * chip that is empty because nothing happened and a chip that is empty because
 * nothing is recorded are different facts, and a facet that cannot tell them
 * apart teaches the reader the wrong thing.
 */
export const SpaceActivityGroupCoverageSchema = Schema.Struct({
  group: SpaceActivityKindGroupSchema,
  sourced: Schema.Boolean,
  statement: SpaceActivityNonEmptyStringSchema,
  unsourced: Schema.Array(SpaceActivityNonEmptyStringSchema),
})
export type SpaceActivityGroupCoverage = Schema.Codec.Encoded<
  typeof SpaceActivityGroupCoverageSchema
>

export const SpaceActivityReadSchema = Schema.Struct({
  schemaVersion: Schema.Literal(SPACE_ACTIVITY_SCHEMA_VERSION),
  spaceSlug: SpaceActivitySpaceSlugSchema,
  groups: Schema.Array(SpaceActivityKindGroupSchema),
  window: SpaceActivityWindowSchema,
  rows: Schema.Array(SpaceActivityRowSchema).check(
    Schema.isMaxLength(SPACE_ACTIVITY_MAX_PAGE_SIZE),
  ),
  nextCursor: Schema.NullOr(SpaceActivityCursorSchema),
  withheldCount: SpaceActivityCountSchema,
  coverage: Schema.Array(SpaceActivityGroupCoverageSchema),
}).check(
  Schema.makeFilter((read) => {
    const requested = new Set(read.groups)
    let previous: SpaceActivityRow | undefined
    let withheld = 0
    const seen = new Set<string>()
    for (const [index, row] of read.rows.entries()) {
      if (requested.size > 0 && !requested.has(row.group)) {
        return {
          path: ["rows", index, "group"],
          issue:
            "An activity read must only carry rows from the groups it was filtered to.",
        }
      }
      if (read.window.since !== null && row.occurredAt < read.window.since) {
        return {
          path: ["rows", index, "occurredAt"],
          issue: "An activity read must only carry rows inside its window.",
        }
      }
      if (read.window.until !== null && row.occurredAt > read.window.until) {
        return {
          path: ["rows", index, "occurredAt"],
          issue: "An activity read must only carry rows inside its window.",
        }
      }
      if (seen.has(row.citation.evidenceId)) {
        return {
          path: ["rows", index, "citation", "evidenceId"],
          issue: "An activity read must carry each cited record once.",
        }
      }
      seen.add(row.citation.evidenceId)
      if (previous && compareSpaceActivityOrder(previous, row) < 0) {
        return {
          path: ["rows", index, "occurredAt"],
          issue:
            "An activity read must order rows newest first by time and then by evidence id.",
        }
      }
      previous = row
      if (row.disclosure === "withheld") withheld += 1
    }
    if (withheld !== read.withheldCount) {
      return {
        path: ["withheldCount"],
        issue:
          "An activity read must count exactly the withheld rows it carries.",
      }
    }
    const last = read.rows.at(-1)
    if (read.nextCursor !== null) {
      if (!last) {
        return {
          path: ["nextCursor"],
          issue: "An empty activity page cannot offer a cursor to resume from.",
        }
      }
      if (
        read.nextCursor.occurredAt !== last.occurredAt ||
        read.nextCursor.evidenceId !== last.citation.evidenceId
      ) {
        return {
          path: ["nextCursor"],
          issue: "An activity cursor must name the last row of its own page.",
        }
      }
    }
    const covered = new Set(read.coverage.map((entry) => entry.group))
    for (const group of SPACE_ACTIVITY_KIND_GROUPS) {
      if (!covered.has(group)) {
        return {
          path: ["coverage"],
          issue:
            "An activity read must state coverage for every kind group, sourced or not.",
        }
      }
    }
    for (const [index, entry] of read.coverage.entries()) {
      // A sourced group may still name gaps; an unsourced one must, or it is
      // an empty chip with no explanation attached to it.
      if (entry.sourced || entry.unsourced.length > 0) continue
      return {
        path: ["coverage", index, "unsourced"],
        issue: "An unsourced group must name what it cannot source.",
      }
    }
    return undefined
  }),
)
export type SpaceActivityRead = Schema.Codec.Encoded<
  typeof SpaceActivityReadSchema
>

/**
 * The one ordering the stream has. Newest first by time, then by evidence id
 * so equal timestamps still resolve to one stable sequence.
 */
export function compareSpaceActivityOrder(
  left: {
    readonly occurredAt: string
    readonly citation: { readonly evidenceId: string }
  },
  right: {
    readonly occurredAt: string
    readonly citation: { readonly evidenceId: string }
  },
): number {
  if (left.occurredAt !== right.occurredAt) {
    return left.occurredAt > right.occurredAt ? 1 : -1
  }
  if (left.citation.evidenceId === right.citation.evidenceId) return 0
  return left.citation.evidenceId > right.citation.evidenceId ? 1 : -1
}

export const decodeSpaceActivityRead = decodeUnknownSyncWithVersionGuard({
  schemaName: "SpaceActivityRead",
  supportedVersion: SPACE_ACTIVITY_SCHEMA_VERSION,
  schema: SpaceActivityReadSchema,
})

export const decodeSpaceActivityQuery = Schema.decodeUnknownSync(
  SpaceActivityQuerySchema,
)

export type SpaceActivityServiceApi = {
  readonly stream: (
    context: SpaceOperationContext,
    query: SpaceActivityQuery,
  ) => GatewayServiceEffect<SpaceActivityRead>
}

export class SpaceActivityService extends EffectContext.Service<
  SpaceActivityService,
  SpaceActivityServiceApi
>()("@outer/gate/SpaceActivityService") {}
