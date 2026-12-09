import { decodeRequest } from "#outer/gateway/http/request-decode"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { personRef } from "@outer/gate/contracts/context-identity"
import { UsersAuthService, type TaskRecord } from "@outer/gate"
import {
  EVIDENCE_SCHEMA_VERSION,
  type EvidenceRecord,
} from "@outer/gate/contracts/evidence"
import { Effect, Option, Schema } from "effect"
import { taskEvidenceOf } from "#outer/task/outputs/task-evidence"
import { TaskQueryService } from "#outer/task/queries/service"
import {
  conversationItemOf,
  conversationItemSourceKind,
  conversationItemTaskId,
  journalEntryIdOf,
} from "#outer/conversation/conversation-reader"
import { type JournalHistoryReader, JournalReader } from "#outer/journal/read"
import { taskArtifactListings } from "#outer/task/artifacts/task-artifacts"
import { badRequest, notFound, ok } from "#outer/gateway/http/responses"
import {
  type GatewayOperationHandlers,
  type GatewayRouteContext,
  type GatewayRouteHandler,
  type GatewayRouteInput,
  type GatewayRouteResult,
  routeParameter,
} from "#outer/gateway/http/routes/context"
import { nativeRootSpaceVisible } from "#outer/gateway/http/routes/native-root-space-visibility"

const EvidenceKindQuerySchema = Schema.Literals([
  "fact",
  "artifact",
  "diagnostic",
  "projection",
])

function currentPersonId(context: GatewayRouteContext) {
  if (context.auth?.personId) return Effect.succeed(context.auth.personId)
  return UsersAuthService.pipe(Effect.flatMap((auth) => auth.currentPersonId()))
}

function trimmedQueryParam(value: string | null): string | undefined {
  const trimmed = value?.trim()
  return trimmed ? trimmed : undefined
}

const decodeEvidenceQuery = decodeRequest(
  Schema.Struct({ kind: Schema.optional(EvidenceKindQuerySchema) }),
)

function decodeEvidenceKind(value: string | undefined) {
  return decodeEvidenceQuery(value ? { kind: value } : {}).pipe(
    Effect.map((query) => query.kind),
  )
}

function matchesSearch(record: EvidenceRecord, query: string | undefined) {
  if (!query) return true
  const normalized = query.toLowerCase()
  return [
    record.evidenceId,
    record.summary,
    record.kind,
    record.source.kind,
    record.source.label,
  ].some((part) => part.toLowerCase().includes(normalized))
}

function requestedTaskMatches(input: {
  readonly requestedTaskId?: string
  readonly recordTaskId: string
}) {
  return !input.requestedTaskId || input.requestedTaskId === input.recordTaskId
}

function authorizeTask(input: {
  readonly context: GatewayRouteContext
  readonly personId: string
  readonly taskId: string
}) {
  return Effect.gen(function* () {
    const taskQueries = yield* TaskQueryService
    const ownerPrincipal = personRef(input.personId)
    const maybeTask = yield* taskQueries.getTaskForOwner({
      taskId: input.taskId,
      ownerPrincipal,
    })
    return Option.isSome(maybeTask) ? maybeTask.value : null
  }).pipe(
    Effect.catchTags({
      TaskTenancyOwnerFailure: () => Effect.succeed(null),
    }),
  )
}

function requireTaskId(context: GatewayRouteContext) {
  const taskId = trimmedQueryParam(context.url.searchParams.get("taskId"))
  if (!taskId) {
    return badRequest(
      context.request,
      context.options,
      "Evidence inspection requires a Task ID.",
    )
  }
  return null
}

function evidenceBundleForTask(input: {
  readonly kind?: EvidenceRecord["kind"]
  readonly query?: string
  readonly task: TaskRecord
}) {
  return Effect.gen(function* () {
    const evidence = yield* taskEvidenceOf(
      yield* SqliteGatewayDatabase,
    ).listEvidenceForTask(input.task.taskId)
    const artifacts = taskArtifactListings(input.task)
    const filteredEvidence = evidence
      .filter((record) => (input.kind ? record.kind === input.kind : true))
      .filter((record) => matchesSearch(record, input.query))
    return { evidence: filteredEvidence, artifacts }
  })
}

export function journalEvidenceItem(input: {
  readonly reader: JournalHistoryReader
  readonly entryId: string
}) {
  return Effect.gen(function* () {
    const read = yield* (yield* JournalReader)
      .entry({ reader: input.reader, entryId: input.entryId })
      .pipe(Effect.catchTag("JournalReadRefused", () => Effect.succeed(null)))
    const [item] = read === null ? [] : yield* conversationItemOf(read)
    return item
  })
}

function evidenceRoute(
  answer: (input: GatewayRouteInput, personId: string) => GatewayRouteResult,
): GatewayRouteHandler {
  return nativeRootSpaceVisible((input) =>
    currentPersonId(input).pipe(
      Effect.flatMap((personId) => answer(input, personId)),
    ),
  )
}

function listEvidence(input: GatewayRouteInput, personId: string) {
  const { options, request, url } = input
  return Effect.gen(function* () {
    const requestedTaskId = trimmedQueryParam(url.searchParams.get("taskId"))
    const missingTask = requireTaskId(input)
    if (missingTask) return missingTask
    const task = yield* authorizeTask({
      context: input,
      personId,
      taskId: requestedTaskId ?? "",
    })
    if (!task) return notFound(request, options)
    const kind = yield* decodeEvidenceKind(
      trimmedQueryParam(url.searchParams.get("kind")),
    )
    const bundle = yield* evidenceBundleForTask({
      task,
      ...(kind ? { kind } : {}),
      query: trimmedQueryParam(url.searchParams.get("q")),
    })
    return ok(request, options, bundle)
  })
}

function readEvidenceRecord(input: GatewayRouteInput, personId: string) {
  const { options, request, url } = input
  const evidenceId = routeParameter(input, "evidenceId")
  return Effect.gen(function* () {
    const requestedTaskId = trimmedQueryParam(url.searchParams.get("taskId"))
    const repository = taskEvidenceOf(yield* SqliteGatewayDatabase)
    if (requestedTaskId !== undefined) {
      const task = yield* authorizeTask({
        context: input,
        personId,
        taskId: requestedTaskId,
      })
      if (!task) return notFound(request, options)
      const held = yield* repository.getEvidence(evidenceId, task.taskId)
      if (Option.isSome(held))
        return ok(request, options, { evidence: held.value })
    }
    const entryId = journalEntryIdOf(evidenceId)
    if (entryId === null) return notFound(request, options)
    const item = yield* journalEvidenceItem({
      reader: { kind: "person", personId },
      entryId,
    })
    if (item === undefined) return notFound(request, options)
    const recordTaskId = conversationItemTaskId(item)
    if (!requestedTaskMatches({ requestedTaskId, recordTaskId })) {
      return notFound(request, options)
    }
    const task = yield* authorizeTask({
      context: input,
      personId,
      taskId: recordTaskId,
    })
    if (!task) return notFound(request, options)
    return ok(request, options, {
      evidence: {
        schemaVersion: EVIDENCE_SCHEMA_VERSION,
        evidenceId,
        taskId: task.taskId,
        kind: "fact",
        source: {
          kind: conversationItemSourceKind(item),
          label: item.entry.kind,
        },
        summary: item.summary,
        visibility: "task",
        createdAt: item.entry.authoredAt,
      } satisfies EvidenceRecord,
    })
  })
}

function readEvidenceArtifacts(
  input: GatewayRouteInput,
  personId: string,
  contentAddress: string,
) {
  const { options, request, url } = input
  return Effect.gen(function* () {
    const requestedTaskId = trimmedQueryParam(url.searchParams.get("taskId"))
    const missingTask = requireTaskId(input)
    if (missingTask) return missingTask
    const task = yield* authorizeTask({
      context: input,
      personId,
      taskId: requestedTaskId ?? "",
    })
    if (!task) return notFound(request, options)
    const artifacts = taskArtifactListings(task)
    if (!contentAddress) return ok(request, options, { artifacts })
    const artifact = artifacts.find(
      (listing) => listing.contentAddress === contentAddress,
    )
    return artifact === undefined
      ? notFound(request, options)
      : ok(request, options, { artifact })
  })
}

export const evidenceOperations = {
  "evidence.list": evidenceRoute(listEvidence),
  "evidence.record": evidenceRoute(readEvidenceRecord),
  "evidence.artifacts": evidenceRoute((input, personId) =>
    readEvidenceArtifacts(input, personId, ""),
  ),
  "evidence.artifact": evidenceRoute((input, personId) =>
    readEvidenceArtifacts(
      input,
      personId,
      routeParameter(input, "contentAddress"),
    ),
  ),
} satisfies GatewayOperationHandlers
