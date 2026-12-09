import {
  compareSpaceActivityOrder,
  decodeSpaceActivityRead,
  SPACE_ACTIVITY_SCHEMA_VERSION,
  type SpaceActivityCitationKind,
  type SpaceActivityEventKind,
  type SpaceActivityGroupCoverage,
  type SpaceActivityRow,
  SpaceActivityService,
  type SpaceActivityServiceApi,
  type SpaceActivityTone,
  spaceActivityKindGroup,
} from "@outer/gate"
import { Data, Effect, Layer, Option, Schema } from "effect"
import {
  conversationToolCallKind,
  messageSentKind,
} from "#outer/conversation/conversation-kinds"
import {
  conversationItemOf,
  journalEntryEvidenceRef,
} from "#outer/conversation/conversation-reader"
import {
  JOURNAL_ENTRY_REF_PREFIX,
  journalSpaceScope,
} from "#outer/journal/entry"
import { JournalReader } from "#outer/journal/read"
import { taskArtifactListings } from "#outer/task/artifacts/task-artifacts"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { TaskQueryService } from "#outer/task/queries/service"
import {
  stoppedAttemptOf,
  TaskAttemptedSchema,
  taskAdmittedKind,
  taskAttemptedKind,
  TaskSettledSchema,
  taskSettledKind,
} from "#outer/task/persistence/task-stream"

export class SpaceActivityError extends Data.TaggedError("SpaceActivityError")<{
  readonly code: "space_activity_space_not_found"
  readonly message: string
}> {}

const CONVERSATION_ACTIVITY = [
  {
    kind: conversationToolCallKind,
    group: "tools",
    eventKind: "tool.called",
  },
  {
    kind: messageSentKind,
    group: "task",
    eventKind: "task.message_sent",
  },
  {
    kind: taskAdmittedKind,
    group: "task",
    eventKind: "task.intent_materialized",
  },
  {
    kind: taskAttemptedKind,
    group: "task",
    eventKind: "task.started",
  },
  {
    kind: taskSettledKind,
    group: "task",
    eventKind: "task.settled",
  },
] as const

function taskLifecycleActivity(entry: {
  readonly kind: string
  readonly value: unknown
}): {
  readonly kind: SpaceActivityEventKind
  readonly tone: SpaceActivityTone
} | null {
  if (entry.kind === taskAdmittedKind.kind)
    return { kind: "task.intent_materialized", tone: "history" }
  if (entry.kind === taskAttemptedKind.kind) {
    const attempted = Schema.decodeUnknownOption(TaskAttemptedSchema)(
      entry.value,
    )
    if (Option.isNone(attempted)) return null
    switch (attempted.value.ended) {
      case null:
        return { kind: "task.started", tone: "history" }
      case "waiting":
        return { kind: "task.waiting", tone: "history" }
      case "failed":
        return { kind: "task.completed", tone: "failure" }
      case "canceled":
      case "stopped":
        return { kind: "task.cancelled", tone: "warning" }
      default:
        return { kind: "task.completed", tone: "history" }
    }
  }
  if (entry.kind === taskSettledKind.kind) {
    const settled = Schema.decodeUnknownOption(TaskSettledSchema)(entry.value)
    if (Option.isNone(settled)) return null
    return {
      kind: "task.settled",
      tone:
        settled.value.outcome === "failed"
          ? "failure"
          : settled.value.outcome === "canceled"
            ? "warning"
            : "history",
    }
  }
  return null
}

type ActivityCandidate = {
  readonly evidenceId: string
  readonly taskId: string
  readonly citationKind: SpaceActivityCitationKind
  readonly kind: SpaceActivityEventKind
  readonly occurredAt: string
  readonly object: string | null
  readonly tone: SpaceActivityTone
  readonly withheldByAuthority: boolean
}

function coverageStatements(): ReadonlyArray<SpaceActivityGroupCoverage> {
  return [
    {
      group: "task",
      sourced: true,
      statement:
        "Task admissions, Attempts and settlements from the Journal, and the artifacts those Attempts list, for every Task in this Space.",
      unsourced: [],
    },
    {
      group: "tools",
      sourced: true,
      statement:
        "Every tool call the Journal recorded against this Space's Tasks.",
      unsourced: [],
    },
    {
      group: "authority",
      sourced: false,
      statement: "Authority decisions are not listed here.",
      unsourced: [
        "Permission decisions: a decision is the answer on its request Task, read from that Task's settlement.",
        "Grant issuance, use, revocation and expiry are not listed here: a grant is checked live against the Space law and member standing it was decided under.",
      ],
    },
    {
      group: "space",
      sourced: false,
      statement:
        "Only workspace promotions reach the ledger; the rest of this Space's own history is not recorded as Evidence.",
      unsourced: [
        "Rules changes: each is a version of the Space folder's .outer/space.json, read from the folder's history rather than cited here.",
        "MCP server transitions: an MCP server keeps only its current status and runtimeState, so a start, exit, or failure leaves no durable record.",
      ],
    },
  ]
}

export const spaceActivityServiceLayer = Layer.effect(
  SpaceActivityService,
  Effect.gen(function* () {
    const spaces = yield* OuterSpacesRepository
    const taskQueries = yield* TaskQueryService
    const journal = yield* JournalReader

    const stream: SpaceActivityServiceApi["stream"] = (context, query) =>
      Effect.gen(function* () {
        const space = yield* spaces.getUserSpace(
          context.actingPrincipal,
          query.spaceSlug,
        )
        if (!space) {
          return yield* Effect.fail(
            new SpaceActivityError({
              code: "space_activity_space_not_found",
              message: `Space "${query.spaceSlug}" does not resolve to the acting principal.`,
            }),
          )
        }
        const allowedTaskRecords = yield* taskQueries.listTaskForIdentity({
          identity: {
            personId: context.actingPrincipal.contextIdentityId,
            spaceId: space.id,
          },
        })
        const allowedTaskIds = allowedTaskRecords.map((task) => task.taskId)

        const groups = new Set(query.groups)

        const conversationActivity = CONVERSATION_ACTIVITY.filter(
          (activity) => groups.size === 0 || groups.has(activity.group),
        )
        const allowedTasks = new Set(allowedTaskIds)
        const listed =
          conversationActivity.length === 0 || allowedTasks.size === 0
            ? []
            : yield* journal
                .listing({
                  reader: {
                    kind: "person",
                    personId: context.actingPrincipal.contextIdentityId,
                  },
                  scope: journalSpaceScope(space.id),
                  group: "conversation",
                  recordSchemaVersions: conversationActivity.flatMap(
                    (activity) => activity.kind.recordSchemaVersions,
                  ),
                  subjects: [...allowedTasks],
                  since: query.window.since ?? null,
                  until: query.window.until ?? null,
                  before: query.cursor
                    ? {
                        authoredAt: query.cursor.occurredAt,
                        entryId: query.cursor.evidenceId.startsWith(
                          JOURNAL_ENTRY_REF_PREFIX,
                        )
                          ? query.cursor.evidenceId.slice(
                              JOURNAL_ENTRY_REF_PREFIX.length,
                            )
                          : query.cursor.evidenceId,
                      }
                    : null,
                  limit: query.limit,
                })
                .pipe(
                  Effect.catchTag("JournalReadRefused", () =>
                    Effect.succeed([]),
                  ),
                )

        const repeatsItsAttemptsStop = (entry: {
          readonly kind: string
          readonly value: unknown
          readonly subject: string
          readonly entryId: string
          readonly authoredAt: string
        }) =>
          Effect.gen(function* () {
            const stopped = stoppedAttemptOf(entry)
            if (stopped === null) return false
            const [before] = yield* journal
              .listing({
                reader: {
                  kind: "person",
                  personId: context.actingPrincipal.contextIdentityId,
                },
                scope: journalSpaceScope(space.id),
                group: "conversation",
                recordSchemaVersions: taskAttemptedKind.recordSchemaVersions,
                subjects: [entry.subject],
                since: null,
                until: null,
                before: {
                  authoredAt: entry.authoredAt,
                  entryId: entry.entryId,
                },
                limit: 1,
              })
              .pipe(
                Effect.catchTag("JournalReadRefused", () => Effect.succeed([])),
              )
            return (
              before?.status === "read" &&
              stoppedAttemptOf(before.entry) === stopped
            )
          })
        const candidates: Array<ActivityCandidate> = []
        for (const listedItem of listed) {
          const activity = conversationActivity.find(
            (candidate) =>
              candidate.kind.kind ===
              (listedItem.status === "read"
                ? listedItem.entry.kind
                : listedItem.kind),
          )
          if (activity === undefined) continue
          if (listedItem.status === "withheld") {
            if (!allowedTasks.has(listedItem.subject)) continue
            const ref = journalEntryEvidenceRef({
              taskId: listedItem.subject,
              entryId: listedItem.entryId,
            })
            candidates.push({
              evidenceId: ref.evidenceId,
              taskId: ref.taskId,
              citationKind: "fact",
              kind: activity.eventKind,
              occurredAt: listedItem.authoredAt,
              object: null,
              tone: "history",
              withheldByAuthority: true,
            })
            continue
          }
          const lifecycle = taskLifecycleActivity(listedItem.entry)
          if (lifecycle !== null) {
            if (!allowedTasks.has(listedItem.entry.subject)) continue
            if (yield* repeatsItsAttemptsStop(listedItem.entry)) continue
            const ref = journalEntryEvidenceRef({
              taskId: listedItem.entry.subject,
              entryId: listedItem.entry.entryId,
            })
            candidates.push({
              evidenceId: ref.evidenceId,
              taskId: ref.taskId,
              citationKind: "fact",
              kind: lifecycle.kind,
              occurredAt: listedItem.entry.authoredAt,
              object: listedItem.summary,
              tone: lifecycle.tone,
              withheldByAuthority: false,
            })
            continue
          }
          const item = (yield* conversationItemOf(listedItem))[0]
          if (
            item === undefined ||
            (item.kind !== "tool_call" && item.kind !== "message") ||
            !allowedTasks.has(item.value.taskId)
          )
            continue
          const ref = journalEntryEvidenceRef({
            taskId: item.value.taskId,
            entryId: item.entry.entryId,
          })
          candidates.push({
            evidenceId: ref.evidenceId,
            taskId: ref.taskId,
            citationKind: "fact",
            kind: activity.eventKind,
            occurredAt: item.entry.authoredAt,
            object: item.summary,
            tone:
              item.kind === "tool_call" && item.value.status === "error"
                ? "failure"
                : "history",
            withheldByAuthority: false,
          })
        }
        if (groups.size === 0 || groups.has("task"))
          for (const task of allowedTaskRecords)
            for (const artifact of taskArtifactListings(task)) {
              const at = artifact.listedAt
              const beforeCursor =
                query.cursor === null ||
                query.cursor === undefined ||
                at < query.cursor.occurredAt ||
                (at === query.cursor.occurredAt &&
                  artifact.contentAddress < query.cursor.evidenceId)
              if (
                !beforeCursor ||
                (query.window.since !== undefined &&
                  query.window.since !== null &&
                  at < query.window.since) ||
                (query.window.until !== undefined &&
                  query.window.until !== null &&
                  at > query.window.until)
              )
                continue
              candidates.push({
                evidenceId: artifact.contentAddress,
                taskId: artifact.taskId,
                citationKind: "artifact",
                kind: "task.artifact_produced",
                occurredAt: at,
                object: artifact.summary,
                tone: "history",
                withheldByAuthority: false,
              })
            }
        // Two ordered branches merged into the one order the contract states,
        // then truncated: each branch already served at most `limit` rows under
        // the same cursor, so the merged page cannot skip a row it should hold.
        const page = candidates
          .map((candidate) => ({
            candidate,
            key: {
              occurredAt: candidate.occurredAt,
              citation: { evidenceId: candidate.evidenceId },
            },
          }))
          .sort((left, right) => compareSpaceActivityOrder(right.key, left.key))
          .slice(0, query.limit)
          .map((entry) => entry.candidate)

        const rows: Array<SpaceActivityRow> = page.map((candidate) => {
          const withheldReason = candidate.withheldByAuthority
            ? ("authority" as const)
            : candidate.object === null
              ? ("undecodable" as const)
              : undefined
          const citation = {
            evidenceId: candidate.evidenceId,
            taskId: candidate.taskId,
            kind: candidate.citationKind,
          }
          if (withheldReason) {
            return {
              citation,
              kind: candidate.kind,
              group: spaceActivityKindGroup(candidate.kind),
              occurredAt: candidate.occurredAt,
              taskId: candidate.taskId,
              disclosure: "withheld" as const,
              object: null,
              withheldReason,
              tone: "history" as const,
            }
          }
          return {
            citation,
            kind: candidate.kind,
            group: spaceActivityKindGroup(candidate.kind),
            occurredAt: candidate.occurredAt,
            taskId: candidate.taskId,
            disclosure: "disclosed" as const,
            object: candidate.object,
            tone: candidate.tone,
          }
        })

        const last = rows.at(-1)
        return decodeSpaceActivityRead({
          schemaVersion: SPACE_ACTIVITY_SCHEMA_VERSION,
          spaceSlug: query.spaceSlug,
          groups: query.groups,
          window: query.window,
          rows,
          nextCursor:
            last && rows.length === query.limit
              ? {
                  occurredAt: last.occurredAt,
                  evidenceId: last.citation.evidenceId,
                }
              : null,
          withheldCount: rows.filter((row) => row.disclosure === "withheld")
            .length,
          coverage: coverageStatements(),
        })
      })

    return SpaceActivityService.of({ stream })
  }),
)
