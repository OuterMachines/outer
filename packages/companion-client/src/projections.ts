import { SpaceSharedRoomSummarySchema } from "@outer/gate/contracts/shared-spaces"
import { TaskViewSchema, taskLabel } from "@outer/gate/contracts/task"
import {
  TaskSnapshotSchema,
  taskSnapshotStatus,
  taskSnapshotTitle,
  taskSnapshotUpdatedAt,
} from "@outer/gate/contracts/task-commands"
import type { CompanionTaskViewedInput } from "#protocol"
import type {
  OuterEvidenceInspection,
  OuterEvidencePage,
  OuterSpace,
  OuterTaskCommandResult,
  OuterTaskResult,
} from "@outer/sdk/apps"
import { Option, Predicate, Schema } from "effect"
import { companionClientError } from "#errors"
import type { CompanionInteractionListResult } from "#protocol"
import type { CompanionPlainValue, CompanionUnknownRecord } from "#schemas"
import { CompanionUnknownRecordSchema } from "#schemas"

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const NonNegativeIntegerSchema = Schema.Number.check(
  Schema.isFinite(),
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)

export const CompanionRootStatusSchema = Schema.Literals([
  "open",
  "running",
  "waiting",
  "blocked",
  "completed",
  "failed",
  "canceled",
])

export const CompanionTaskActivityBucketSchema = Schema.Literals([
  "needs_attention",
  "blocked_or_failed",
  "running",
  "recent",
])
export type CompanionTaskActivityBucket = Schema.Schema.Type<
  typeof CompanionTaskActivityBucketSchema
>

export const CompanionEvidenceAvailabilitySchema = Schema.Literals([
  "available",
  "pruned",
  "unavailable",
])
export type CompanionEvidenceAvailability = Schema.Schema.Type<
  typeof CompanionEvidenceAvailabilitySchema
>

export const CompanionSpaceProjectionSchema = Schema.Struct({
  id: NonEmptyStringSchema,
  slug: NonEmptyStringSchema,
  displayName: NonEmptyStringSchema,
  description: Schema.NullOr(Schema.String),
  avatar: Schema.optional(Schema.NullOr(Schema.String)),
  color: Schema.optional(Schema.NullOr(Schema.String)),
  sharedRoom: Schema.optional(SpaceSharedRoomSummarySchema),
})
export type CompanionSpaceProjection = Schema.Schema.Type<
  typeof CompanionSpaceProjectionSchema
>

export const CompanionSpaceScopePresentationSchema = Schema.Struct({
  kind: Schema.Literals(["all_spaces", "space"]),
  title: NonEmptyStringSchema,
  selectedSpaceSlug: Schema.optional(NonEmptyStringSchema),
  showSpaceBadges: Schema.Boolean,
  showSpaceSelector: Schema.Boolean,
})
export type CompanionSpaceScopePresentation = Schema.Schema.Type<
  typeof CompanionSpaceScopePresentationSchema
>

export const CompanionTaskSummarySchema = Schema.Struct({
  taskId: NonEmptyStringSchema,
  status: NonEmptyStringSchema,
  title: NonEmptyStringSchema,
  updatedAt: NonEmptyStringSchema,
  attemptCount: NonNegativeIntegerSchema,
  evidenceCount: NonNegativeIntegerSchema,
})
export type CompanionTaskSummary = Schema.Schema.Type<
  typeof CompanionTaskSummarySchema
>

export const CompanionRootSummarySchema = Schema.Struct({
  rootId: NonEmptyStringSchema,
  title: NonEmptyStringSchema,
  status: CompanionRootStatusSchema,
  bucket: CompanionTaskActivityBucketSchema,
  unread: Schema.Boolean,
  lastActivityAt: NonEmptyStringSchema,
  spaceSlug: Schema.optional(NonEmptyStringSchema),
  preview: NonEmptyStringSchema,
  evidenceCount: NonNegativeIntegerSchema,
  pendingInteractionCount: NonNegativeIntegerSchema,
})
export type CompanionRootSummary = Schema.Schema.Type<
  typeof CompanionRootSummarySchema
>

export const CompanionTaskSectionSchema = Schema.Struct({
  bucket: CompanionTaskActivityBucketSchema,
  title: NonEmptyStringSchema,
  taskTrees: Schema.Array(CompanionRootSummarySchema),
})
export type CompanionTaskSection = Schema.Schema.Type<
  typeof CompanionTaskSectionSchema
>

export const CompanionTaskGroupingSchema = Schema.Struct({
  taskTrees: Schema.Array(CompanionRootSummarySchema),
  sections: Schema.Array(CompanionTaskSectionSchema),
})
export type CompanionTaskGrouping = Schema.Schema.Type<
  typeof CompanionTaskGroupingSchema
>

export const CompanionTaskActivityProjectionSchema = Schema.Struct({
  taskTrees: Schema.Array(CompanionRootSummarySchema),
  sections: Schema.Array(CompanionTaskSectionSchema),
  nextCursors: Schema.Array(NonEmptyStringSchema),
  malformedRootCount: NonNegativeIntegerSchema,
})
export type CompanionTaskActivityProjection = Schema.Schema.Type<
  typeof CompanionTaskActivityProjectionSchema
>

export const CompanionEvidenceProjectionSchema = Schema.Struct({
  evidenceId: NonEmptyStringSchema,
  rootId: NonEmptyStringSchema,
  taskId: NonEmptyStringSchema,
  kind: NonEmptyStringSchema,
  summary: NonEmptyStringSchema,
  sourceLabel: NonEmptyStringSchema,
  createdAt: Schema.optional(NonEmptyStringSchema),
  availability: CompanionEvidenceAvailabilitySchema,
})
export type CompanionEvidenceProjection = Schema.Schema.Type<
  typeof CompanionEvidenceProjectionSchema
>

export const CompanionActivityItemKindSchema = Schema.Literals([
  "user_intent",
  "response",
  "progress",
  "task_state",
  "interaction",
  "evidence",
  "terminal",
  "generic",
])
export type CompanionActivityItemKind = Schema.Schema.Type<
  typeof CompanionActivityItemKindSchema
>

export const CompanionActivityItemSchema = Schema.Struct({
  id: NonEmptyStringSchema,
  kind: CompanionActivityItemKindSchema,
  title: NonEmptyStringSchema,
  summary: NonEmptyStringSchema,
  recordedAt: Schema.optional(NonEmptyStringSchema),
  sequence: Schema.optional(NonNegativeIntegerSchema),
  taskId: Schema.optional(NonEmptyStringSchema),
  evidence: Schema.optional(CompanionEvidenceProjectionSchema),
})
export type CompanionActivityItem = Schema.Schema.Type<
  typeof CompanionActivityItemSchema
>

const MinimalSpaceSchema = Schema.Struct({
  id: NonEmptyStringSchema,
  slug: NonEmptyStringSchema,
  displayName: NonEmptyStringSchema,
  description: Schema.NullOr(Schema.String),
  spaceAvatar: Schema.optional(Schema.NullOr(Schema.String)),
  spaceColor: Schema.optional(Schema.NullOr(Schema.String)),
  sharedRoom: Schema.optional(SpaceSharedRoomSummarySchema),
})

const MinimalEvidenceSchema = Schema.Struct({
  address: Schema.Struct({
    rootId: NonEmptyStringSchema,
    taskId: NonEmptyStringSchema,
    evidenceId: NonEmptyStringSchema,
  }),
  kind: NonEmptyStringSchema,
  summary: NonEmptyStringSchema,
  source: Schema.Struct({ label: NonEmptyStringSchema }),
  createdAt: NonEmptyStringSchema,
  availability: CompanionEvidenceAvailabilitySchema,
})

const decodeSpace = Schema.decodeUnknownSync(MinimalSpaceSchema)
const decodeTask = Schema.decodeUnknownSync(TaskViewSchema)
const decodeRoot = Schema.decodeUnknownSync(TaskSnapshotSchema, {
  onExcessProperty: "error",
})
const decodeEvidence = Schema.decodeUnknownSync(MinimalEvidenceSchema)
const decodeSpaceProjection = Schema.decodeUnknownSync(
  CompanionSpaceProjectionSchema,
)
const decodeScopePresentation = Schema.decodeUnknownSync(
  CompanionSpaceScopePresentationSchema,
)
const decodeTaskSummary = Schema.decodeUnknownSync(CompanionTaskSummarySchema)
const decodeRootProjection = Schema.decodeUnknownSync(
  CompanionTaskActivityProjectionSchema,
)
const decodeTaskGrouping = Schema.decodeUnknownSync(CompanionTaskGroupingSchema)
const decodeEvidenceProjection = Schema.decodeUnknownSync(
  CompanionEvidenceProjectionSchema,
)
const decodeActivityItems = Schema.decodeUnknownSync(
  Schema.Array(CompanionActivityItemSchema),
)

function decodeOrNull<Result>(
  decode: (input: CompanionPlainValue) => Result,
  input: CompanionPlainValue,
) {
  try {
    return decode(input)
  } catch {
    return null
  }
}

function compareText(left: string, right: string) {
  return left < right ? -1 : left > right ? 1 : 0
}

function stableSerialize(value: CompanionPlainValue): string {
  const seen = new WeakSet<object>()
  const encode = (current: CompanionPlainValue, depth: number): string => {
    if (depth > 8) return '"[DepthLimit]"'
    if (current === null) return "null"
    if (Predicate.isString(current)) {
      return JSON.stringify(current.slice(0, 1_024))
    }
    if (Predicate.isNumber(current) || Predicate.isBoolean(current)) {
      return String(current)
    }
    if (Array.isArray(current)) {
      if (seen.has(current)) return '"[Circular]"'
      seen.add(current)
      return `[${current
        .slice(0, 64)
        .map((item) => encode(item, depth + 1))
        .join(",")}]`
    }
    if (Predicate.isObject(current)) {
      if (seen.has(current)) return '"[Circular]"'
      seen.add(current)
      const record = Schema.decodeUnknownSync(CompanionUnknownRecordSchema)(
        current,
      )
      return `{${Object.keys(record)
        .sort(compareText)
        .slice(0, 64)
        .map(
          (key) =>
            `${JSON.stringify(key.slice(0, 256))}:${encode(record[key], depth + 1)}`,
        )
        .join(",")}}`
    }
    return JSON.stringify(typeof current)
  }
  return encode(value, 0)
}

function stableFingerprint(value: CompanionPlainValue) {
  const serialized = stableSerialize(value)
  let hash = 2_166_136_261
  for (let index = 0; index < serialized.length; index += 1) {
    hash ^= serialized.charCodeAt(index)
    hash = Math.imul(hash, 16_777_619)
  }
  return (hash >>> 0).toString(16).padStart(8, "0")
}

function taskBucket(
  status: CompanionRootSummary["status"],
  hasPendingInteraction: boolean,
): CompanionTaskActivityBucket {
  if (status === "waiting" || hasPendingInteraction) return "needs_attention"
  if (status === "blocked" || status === "failed" || status === "canceled") {
    return "blocked_or_failed"
  }
  if (status === "running") return "running"
  return "recent"
}

const SECTION_ORDER = [
  "needs_attention",
  "blocked_or_failed",
  "running",
  "recent",
] as const satisfies ReadonlyArray<CompanionTaskActivityBucket>

const SECTION_TITLES = {
  needs_attention: "Needs attention",
  blocked_or_failed: "Blocked or failed",
  running: "Running",
  recent: "Recent",
} as const satisfies Record<CompanionTaskActivityBucket, string>

export function groupCompanionTaskSummaries(
  input: ReadonlyArray<CompanionRootSummary>,
): CompanionTaskGrouping {
  const taskTrees = [...input].sort(
    (left, right) =>
      SECTION_ORDER.indexOf(left.bucket) -
        SECTION_ORDER.indexOf(right.bucket) ||
      Number(right.unread) - Number(left.unread) ||
      compareText(right.lastActivityAt, left.lastActivityAt) ||
      compareText(left.rootId, right.rootId),
  )
  const sections = SECTION_ORDER.flatMap((bucket) => {
    const bucketRoots = taskTrees.filter(
      (taskTree) => taskTree.bucket === bucket,
    )
    return bucketRoots.length > 0
      ? [{ bucket, title: SECTION_TITLES[bucket], taskTrees: bucketRoots }]
      : []
  })
  return decodeTaskGrouping({ taskTrees, sections })
}

export function normalizeApprovedSpaces(
  spaces: ReadonlyArray<OuterSpace>,
): ReadonlyArray<CompanionSpaceProjection> {
  const bySlug = new Map<string, CompanionSpaceProjection>()
  for (const input of spaces) {
    const space = decodeOrNull(decodeSpace, input)
    if (!space) continue
    const projectionInput = {
      id: space.id,
      slug: space.slug,
      displayName: space.displayName,
      description: space.description,
      ...(space.sharedRoom && { sharedRoom: space.sharedRoom }),
    }
    if (space.spaceAvatar !== undefined) {
      Object.assign(projectionInput, { avatar: space.spaceAvatar })
    }
    if (space.spaceColor !== undefined) {
      Object.assign(projectionInput, { color: space.spaceColor })
    }
    bySlug.set(space.slug, decodeSpaceProjection(projectionInput))
  }
  return [...bySlug.values()].sort(
    (left, right) =>
      compareText(left.displayName, right.displayName) ||
      compareText(left.slug, right.slug),
  )
}

export function companionSpaceScopePresentation(
  spaces: ReadonlyArray<CompanionSpaceProjection>,
  selectedSpaceSlug?: string,
): CompanionSpaceScopePresentation {
  const selected = selectedSpaceSlug
    ? spaces.find((space) => space.slug === selectedSpaceSlug)
    : undefined
  if (selectedSpaceSlug && !selected) {
    throw companionClientError("space_not_approved")
  }
  const hasMultipleSpaces = spaces.length > 1
  return decodeScopePresentation(
    selected
      ? {
          kind: "space",
          title: selected.displayName,
          selectedSpaceSlug: selected.slug,
          showSpaceBadges: false,
          showSpaceSelector: hasMultipleSpaces,
        }
      : {
          kind: "all_spaces",
          title: "All Spaces",
          showSpaceBadges: hasMultipleSpaces,
          showSpaceSelector: hasMultipleSpaces,
        },
  )
}

export function normalizeCurrentTask(
  result: OuterTaskResult | undefined,
): CompanionTaskSummary | undefined {
  if (!result) return undefined
  const task = decodeOrNull(decodeTask, result.task)
  if (!task) return undefined
  return decodeTaskSummary({
    taskId: task.taskId,
    status: task.status,
    title: taskLabel(task),
    updatedAt: task.updatedAt,
    attemptCount: task.attempts.length,
    evidenceCount: task.evidenceRefs.length,
  })
}

export function normalizeTaskActivityPages(input: {
  readonly pages: ReadonlyArray<{
    readonly taskTrees: ReadonlyArray<unknown>
    readonly nextCursor: string | null
  }>
  readonly attentionRootIds?: ReadonlyArray<string>
}): CompanionTaskActivityProjection {
  const attention = new Set(input.attentionRootIds ?? [])
  const taskInputs = input.pages.flatMap((page) => page.taskTrees)
  const nextCursors = new Set(
    input.pages.flatMap((page) => (page.nextCursor ? [page.nextCursor] : [])),
  )

  let malformedRootCount = 0
  const rootById = new Map<string, ReturnType<typeof decodeRoot>>()
  for (const candidate of taskInputs) {
    const taskTree = decodeOrNull(decodeRoot, candidate)
    if (!taskTree) {
      malformedRootCount += 1
      continue
    }
    const existing = rootById.get(taskTree.root.rootId)
    if (
      !existing ||
      compareText(
        taskSnapshotUpdatedAt(taskTree),
        taskSnapshotUpdatedAt(existing),
      ) > 0
    ) {
      rootById.set(taskTree.root.rootId, taskTree)
    }
  }

  const taskTrees: CompanionRootSummary[] = []
  for (const taskTree of rootById.values()) {
    const pendingInteractionCount = Math.max(
      attention.has(taskTree.root.rootId) ? 1 : 0,
      taskTree.blockers.filter(
        (blocker) => blocker.kind === "approval" || blocker.kind === "question",
      ).length,
    )
    const status = taskSnapshotStatus(taskTree)
    const summary: CompanionRootSummary = {
      rootId: taskTree.root.rootId,
      title: taskSnapshotTitle(taskTree),
      status,
      bucket: taskBucket(status, pendingInteractionCount > 0),
      unread: taskTree.viewer?.unread ?? false,
      lastActivityAt: taskSnapshotUpdatedAt(taskTree),
      preview: taskTree.goal?.goal.statement ?? taskSnapshotTitle(taskTree),
      evidenceCount: taskTree.evidenceSummary.count,
      pendingInteractionCount,
    }
    taskTrees.push(summary)
  }

  const grouped = groupCompanionTaskSummaries(taskTrees)

  return decodeRootProjection({
    taskTrees: grouped.taskTrees,
    sections: grouped.sections,
    nextCursors: [...nextCursors].sort(compareText),
    malformedRootCount,
  })
}

export function normalizeEvidencePage(
  page: OuterEvidencePage,
): ReadonlyArray<CompanionEvidenceProjection> {
  return page.evidence
    .flatMap((candidate) => {
      const evidence = decodeOrNull(decodeEvidence, candidate)
      return evidence
        ? [
            decodeEvidenceProjection({
              evidenceId: evidence.address.evidenceId,
              rootId: evidence.address.rootId,
              taskId: evidence.address.taskId,
              kind: evidence.kind,
              summary: evidence.summary,
              sourceLabel: evidence.source.label,
              createdAt: evidence.createdAt,
              availability: evidence.availability,
            }),
          ]
        : []
    })
    .sort(
      (left, right) =>
        compareText(left.createdAt ?? "", right.createdAt ?? "") ||
        compareText(left.evidenceId, right.evidenceId),
    )
}

export function normalizeEvidenceInspection(
  inspection: OuterEvidenceInspection,
): CompanionEvidenceProjection | undefined {
  if (inspection.evidence) {
    return normalizeEvidencePage({
      taskId: inspection.address.taskId,
      evidence: [inspection.evidence],
      nextCursor: null,
      total: 1,
    })[0]
  }
  if (inspection.availability === "available") return undefined
  return decodeEvidenceProjection({
    evidenceId: inspection.address.evidenceId,
    rootId: inspection.address.rootId,
    taskId: inspection.address.taskId,
    kind: "refusal",
    summary: `Evidence is ${inspection.availability}.`,
    sourceLabel: "Outer Evidence",
    availability: inspection.availability,
  })
}

function rawRecord(value: CompanionPlainValue): CompanionUnknownRecord | null {
  return Option.getOrNull(
    Schema.decodeUnknownOption(CompanionUnknownRecordSchema)(value),
  )
}

function stringField(
  record: CompanionUnknownRecord | null,
  ...keys: ReadonlyArray<string>
) {
  for (const key of keys) {
    const value = record?.[key]
    if (Predicate.isString(value) && value.trim()) {
      return value.trim().slice(0, 256)
    }
  }
  return undefined
}

function numberField(record: CompanionUnknownRecord | null, key: string) {
  const value = record?.[key]
  return Predicate.isNumber(value) && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined
}

function normalizeUnknownActivity(
  value: CompanionPlainValue,
): CompanionActivityItem {
  const record = rawRecord(value)
  const rawId = stringField(record, "id", "itemId", "frameId", "eventId")
  const id =
    rawId === undefined
      ? `generic:${stableFingerprint(value)}`
      : rawId.startsWith("generic:")
        ? rawId
        : `generic:${rawId}`
  const activity: CompanionActivityItem = {
    id,
    kind: "generic",
    title: "Additional activity",
    summary: "Additional activity is available.",
  }
  const recordedAt = stringField(
    record,
    "recordedAt",
    "createdAt",
    "updatedAt",
    "emittedAt",
  )
  if (recordedAt) Object.assign(activity, { recordedAt })
  const sequence = numberField(record, "sequence")
  if (sequence !== undefined) Object.assign(activity, { sequence })
  return activity
}

function normalizeInteractionActivities(
  result: CompanionInteractionListResult | undefined,
  relation: {
    readonly rootId: string
    readonly spaceSlug?: string
  },
): ReadonlyArray<CompanionActivityItem> {
  if (!result) return []
  return result.interactions
    .filter(
      (interaction) =>
        interaction.rootId === relation.rootId &&
        (relation.spaceSlug === undefined ||
          interaction.spaceSlug === relation.spaceSlug),
    )
    .map((interaction) => {
      const fallbackTitle =
        interaction.kind === "permission" ? "Permission needed" : "Input needed"
      const title = interaction.presentation.title?.trim() || fallbackTitle
      const summary = interaction.presentation.message.trim() || fallbackTitle
      return {
        id: `interaction:${interaction.id}`,
        kind: "interaction" as const,
        title,
        summary,
        recordedAt: interaction.createdAt,
      }
    })
}

export function normalizeTaskActivity(input: {
  readonly taskTree: OuterTaskCommandResult
  readonly spaceSlug?: string
  readonly evidencePages?: ReadonlyArray<OuterEvidencePage>
  readonly interactions?: CompanionInteractionListResult
  readonly additionalItems?: ReadonlyArray<unknown>
}): ReadonlyArray<CompanionActivityItem> {
  const items: CompanionActivityItem[] = []
  const task = input.taskTree.task

  if (task) {
    for (const turn of task.content.turns) {
      items.push({
        id: `turn:${turn.turnId}`,
        kind: "user_intent",
        title: "User intent",
        summary: turn.submission.summary ?? task.goalContent.statement,
        recordedAt: turn.appendedAt,
        sequence: turn.sequence,
        taskId: task.taskId,
      })
    }
    for (const output of task.content.outputs) {
      items.push({
        id: `output:${output.outputId}`,
        kind:
          output.status === "failed"
            ? "terminal"
            : output.kind === "diagnostic"
              ? "progress"
              : "response",
        title: output.title ?? "Published output",
        summary: output.summary,
        recordedAt: output.recordedAt,
        taskId: task.taskId,
      })
    }
    items.push({
      id: `task:${task.taskId}:${task.status}`,
      kind: ["settled", "failed", "canceled"].includes(task.status)
        ? "terminal"
        : "task_state",
      title: taskLabel(task),
      summary: `Task is ${task.status}.`,
      recordedAt: task.updatedAt,
      taskId: task.taskId,
    })
  }

  for (const page of input.evidencePages ?? []) {
    for (const evidence of normalizeEvidencePage(page)) {
      items.push({
        id: `evidence:${evidence.evidenceId}`,
        kind: "evidence",
        title: evidence.kind,
        summary: evidence.summary,
        recordedAt: evidence.createdAt,
        taskId: evidence.taskId,
        evidence,
      })
    }
  }
  if (input.interactions) {
    const taskTree = rawRecord(input.taskTree.taskTree)
    const spaceSlug =
      input.spaceSlug ??
      stringField(rawRecord(taskTree?.identity), "spaceSlug") ??
      stringField(rawRecord(taskTree?.origin), "space")
    items.push(
      ...normalizeInteractionActivities(input.interactions, {
        rootId: input.taskTree.rootId,
        ...(spaceSlug === undefined ? {} : { spaceSlug }),
      }),
    )
  }

  const deduped = new Map<string, CompanionActivityItem>()
  for (const item of items) deduped.set(item.id, item)
  for (const extra of (input.additionalItems ?? []).map(
    normalizeUnknownActivity,
  )) {
    if (!deduped.has(extra.id)) deduped.set(extra.id, extra)
  }
  return decodeActivityItems(
    [...deduped.values()].sort(
      (left, right) =>
        (left.sequence ?? Number.MAX_SAFE_INTEGER) -
          (right.sequence ?? Number.MAX_SAFE_INTEGER) ||
        compareText(left.recordedAt ?? "", right.recordedAt ?? "") ||
        compareText(left.id, right.id),
    ),
  )
}

export function makeCompanionTaskViewedInput(
  visibleAt: string,
): CompanionTaskViewedInput {
  if (
    !decodeOrNull(Schema.decodeUnknownSync(NonEmptyStringSchema), visibleAt)
  ) {
    throw companionClientError("invalid_input")
  }
  return { viewedAt: visibleAt }
}
