import {
  sharedAppTranscript,
  submitSharedAppTurn,
} from "#outer/gateway/http/routes/public-apps/shared-room"
import { decodeRequest } from "#outer/gateway/http/request-decode"
import { ConversationReactionInputSchema } from "@outer/gate/contracts/message-send"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { appReachedSpaceId } from "#outer/apps/app-space-reach"
import { readTaskPlace } from "#outer/roots/root-space"
import { personRef } from "@outer/gate/contracts/context-identity"
import {
  APP_EVIDENCE_ARTIFACT_MAX_BYTE_LENGTH,
  APP_EVIDENCE_INSPECTION_SCHEMA_VERSION,
  type AppEvidenceArtifactSummary,
  type AppEvidenceAvailability,
  type AppEvidenceInspectionResult,
  type AppEvidenceSummary,
  AppIntakeInputSchema,
  AppPageQuerySchema,
  AppTaskCommandInputSchema,
  type AppScope,
  AppScopeSchema,
  type ContextIdentityRef,
  type TaskView,
  appIntakeResultHttpStatus,
} from "@outer/gate"
import { Effect, Option, Schema } from "effect"
import {
  pairedAppAnswerAllowed,
  pairedAppTurn,
} from "#outer/apps/paired-app-intake"
import { sentByPerson } from "#outer/conversation/typed-by-person"
import { turnRefusalResponse } from "#outer/gateway/http/routes/turns"
import { submitInteractionReply } from "#outer/task/ingress/interaction-reply"
import {
  dispatchAppTaskCommand,
  dispatchAppTaskVerb,
} from "#outer/gateway/http/routes/public-apps/task-command"
import { isTaskVerbCommand } from "#outer/roots/task-command-relay-contract"
import { TaskSpaceAccess } from "#outer/spaces/task-space-access"
import { HttpServerResponse } from "effect/http"
import { taskEvidenceOf } from "#outer/task/outputs/task-evidence"
import {
  readTaskArtifactContent,
  taskArtifactListings,
} from "#outer/task/artifacts/task-artifacts"
import {
  appTaskView,
  type TaskArtifactListing,
} from "@outer/gate/contracts/task"
import {
  NO_TASK_CONTENT,
  PERSON_TASK_WINDOW,
  type TaskViewWindow,
} from "#outer/task/projections/content"
import {
  conversationItemSourceKind,
  conversationItemTaskId,
  journalEntryIdOf,
} from "#outer/conversation/conversation-reader"
import { TaskService } from "#outer/roots/service"
import { TurnIntake } from "#outer/task/ingress/turn-intake"
import { TaskQueryService } from "#outer/task/queries/service"
import {
  namedTaskRefusalResponse,
  routeNamedTask,
} from "#outer/gateway/http/routes/task-short-id"
import {
  badRequest,
  forbidden,
  headersFor,
  notFound,
  ok,
  readJsonBody,
  unauthorized,
  outgoingTaskView,
  taskReaderOf,
} from "#outer/gateway/http/responses"
import {
  type GatewayOperationHandlers,
  type GatewayRouteContext,
  type GatewayRouteHandler,
  type GatewayRouteInput,
  type GatewayRouteResult,
  routeParameter,
} from "#outer/gateway/http/routes/context"
import {
  answerTaskTranscript,
  exchangeCallMedia,
} from "#outer/gateway/http/routes/task"
import {
  answerConversationReaction,
  readTaskCommandSnapshot,
} from "#outer/gateway/http/routes/roots"
import { journalEvidenceItem } from "#outer/gateway/http/routes/evidence"
import { messageFileNamedByEntry } from "#outer/conversation/message-file-read"
import { messageFileHere } from "#outer/conversation/message-file-fetch"
import { MessageFileStore } from "#outer/conversation/message-file-store"
import { messageFileBaseName } from "#outer/conversation/turn-attachments"
import { pairedUploadAuthorityFromContext } from "#outer/gateway/http/routes/public-apps/uploads"
import { PairedUploadService } from "#outer/apps/paired-upload-service"
import type { AppUploadReferenceId } from "@outer/gate/contracts/apps"
import type { GatewayRecord } from "@outer/gate/contracts/common"
import { resolvePairedUploadReferences } from "#outer/gateway/http/routes/public-apps/upload-references"

function answerWithUploads(input: {
  readonly context: GatewayRouteContext
  readonly response: GatewayRecord
  readonly uploadReferences:
    | Readonly<Record<string, ReadonlyArray<AppUploadReferenceId>>>
    | undefined
}) {
  return Effect.gen(function* () {
    const named = Object.entries(input.uploadReferences ?? {})
    if (named.length === 0)
      return { kind: "answered", response: input.response } as const
    const refused = (message: string) => ({ kind: "refused", message }) as const
    const uploadAuthority = yield* pairedUploadAuthorityFromContext(
      input.context,
    )
    const uploads = yield* Effect.serviceOption(PairedUploadService)
    if (uploadAuthority === null || Option.isNone(uploads))
      return refused("Upload references require an active app bearer token.")
    const given = Schema.decodeUnknownOption(
      Schema.Record(Schema.String, Schema.Unknown),
    )(input.response.values)
    const values = new Map(
      Option.isSome(given) ? Object.entries(given.value) : [],
    )
    for (const [fieldId, references] of named) {
      const validated = yield* uploads.value
        .validateReferences(uploadAuthority, references)
        .pipe(Effect.result)
      if (validated._tag === "Failure")
        return refused(
          `file_not_uploaded: ${validated.failure.message} (${validated.failure.reference})`,
        )
      values.set(
        fieldId,
        validated.success.references.map((upload) => ({
          name: upload.fileName,
          mediaType: upload.mediaType,
          sizeBytes: upload.sizeBytes,
          sha256: upload.contentSha256,
          uploadId: upload.uploadId,
        })),
      )
    }
    return {
      kind: "answered",
      response: { ...input.response, values: Object.fromEntries(values) },
    } as const
  })
}

type AppTaskAuthority = {
  readonly personId: string
  readonly appConnectionId: string
  readonly ownerPrincipal: ContextIdentityRef
  readonly scopes: ReadonlySet<AppScope>
  readonly spaceIds: ReadonlySet<string>
}

type PublicRootAction = "snapshot" | "command" | "reactions"

type PublicEvidenceRoute = {
  readonly taskId: string
  readonly evidenceId: string
  readonly content: boolean
}

type PublicEvidenceScope = PublicEvidenceRoute & { readonly rootId: string }

const PUBLIC_APP_ARTIFACT_MEDIA = new Map<
  string,
  { readonly extension: string; readonly disposition: "inline" }
>([
  ["text/plain", { extension: "txt", disposition: "inline" }],
  ["text/markdown", { extension: "md", disposition: "inline" }],
  ["application/json", { extension: "json", disposition: "inline" }],
  ["application/pdf", { extension: "pdf", disposition: "inline" }],
  ["image/png", { extension: "png", disposition: "inline" }],
  ["image/jpeg", { extension: "jpg", disposition: "inline" }],
  ["image/gif", { extension: "gif", disposition: "inline" }],
  ["image/webp", { extension: "webp", disposition: "inline" }],
] as const)

function validRouteId(value: string) {
  return (
    value.length > 0 &&
    !Array.from(value).some((character) => {
      const code = character.charCodeAt(0)
      return (
        code < 32 || code === 127 || character === "/" || character === "\\"
      )
    })
  )
}

function safeArtifactFileName(artifact: TaskArtifactListing) {
  const requested = artifact.fileName
  const extension =
    PUBLIC_APP_ARTIFACT_MEDIA.get(artifact.mediaType)?.extension ?? "bin"
  const base = (requested ?? `evidence-artifact.${extension}`)
    .normalize("NFKC")
    .split("")
    .map((character) => {
      const code = character.charCodeAt(0)
      return code < 32 || code === 127 || `\\/"';`.includes(character)
        ? "_"
        : character
    })
    .join("")
    .replace(/\.\.+/g, "_")
    .replace(/^\.+/, "")
    .trim()
    .slice(0, 128)
  return base || "evidence-artifact.bin"
}

function artifactSummary(
  artifact: TaskArtifactListing,
): AppEvidenceArtifactSummary {
  const media = PUBLIC_APP_ARTIFACT_MEDIA.get(artifact.mediaType)
  const downloadable =
    media !== undefined &&
    artifact.byteLength <= APP_EVIDENCE_ARTIFACT_MAX_BYTE_LENGTH
  return {
    contentAddress: artifact.contentAddress,
    mediaType: artifact.mediaType,
    byteLength: artifact.byteLength,
    fileName: safeArtifactFileName(artifact),
    disposition: media?.disposition ?? "attachment",
    downloadable,
  }
}

function evidenceSummary(input: {
  readonly rootId: string
  readonly evidence: {
    readonly evidenceId: string
    readonly taskId: string
    readonly kind: AppEvidenceSummary["kind"]
    readonly summary: string
    readonly source: AppEvidenceSummary["source"]
    readonly createdAt: string
  }
  readonly availability: AppEvidenceAvailability
}): AppEvidenceSummary {
  return {
    schemaVersion: APP_EVIDENCE_INSPECTION_SCHEMA_VERSION,
    address: {
      rootId: input.rootId,
      taskId: input.evidence.taskId,
      evidenceId: input.evidence.evidenceId,
    },
    kind: input.evidence.kind,
    summary: input.evidence.summary,
    source: {
      kind: input.evidence.source.kind,
      label: input.evidence.source.label,
    },
    createdAt: input.evidence.createdAt,
    availability: input.availability,
  }
}

function validArtifactContent(mediaType: string, bytes: Uint8Array) {
  const startsWith = (expected: ReadonlyArray<number>) =>
    expected.every((byte, index) => bytes[index] === byte)
  if (mediaType === "application/pdf") {
    return startsWith([0x25, 0x50, 0x44, 0x46, 0x2d])
  }
  if (mediaType === "image/png") {
    return startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  }
  if (mediaType === "image/jpeg") return startsWith([0xff, 0xd8, 0xff])
  if (mediaType === "image/gif") {
    const signature = new TextDecoder().decode(bytes.slice(0, 6))
    return signature === "GIF87a" || signature === "GIF89a"
  }
  if (mediaType === "image/webp") {
    return (
      new TextDecoder().decode(bytes.slice(0, 4)) === "RIFF" &&
      new TextDecoder().decode(bytes.slice(8, 12)) === "WEBP"
    )
  }
  if (
    mediaType === "text/plain" ||
    mediaType === "text/markdown" ||
    mediaType === "application/json"
  ) {
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
      if (text.includes("\u0000")) return false
      if (mediaType === "application/json") JSON.parse(text)
      return true
    } catch {
      return false
    }
  }
  return false
}

function appAuthority(context: GatewayRouteContext) {
  return Effect.gen(function* () {
    const auth = context.auth
    if (
      auth?.authPrincipal !== "app_token" ||
      !auth.personId?.trim() ||
      !auth.appConnectionId?.trim()
    ) {
      return null
    }
    return {
      personId: auth.personId,
      appConnectionId: auth.appConnectionId,
      ownerPrincipal: personRef(auth.personId),
      scopes: new Set(
        yield* Schema.decodeUnknownEffect(Schema.Array(AppScopeSchema))(
          auth.appScopes ?? [],
        ),
      ),
      spaceIds: new Set(auth.appSpaceIds ?? []),
    } satisfies AppTaskAuthority
  })
}

function hasScope(authority: AppTaskAuthority, scope: AppScope): boolean {
  return authority.scopes.has(scope)
}

function assertScope(
  context: GatewayRouteContext,
  authority: AppTaskAuthority,
  scope: AppScope,
) {
  return hasScope(authority, scope)
    ? null
    : forbidden(
        context.request,
        context.options,
        `App connection is not approved for ${scope}`,
      )
}

function pageQuery(context: GatewayRouteContext) {
  const rawLimit = context.url.searchParams.get("limit")?.trim()
  const raw = {}
  if (rawLimit) Object.assign(raw, { limit: Number(rawLimit) })
  const cursor = context.url.searchParams.get("cursor")?.trim()
  if (cursor) Object.assign(raw, { cursor })
  return Schema.decodeUnknownEffect(AppPageQuerySchema)(raw).pipe(
    Effect.map((page) => ({ limit: page.limit ?? 50, cursor: page.cursor })),
    Effect.catch(() => Effect.succeed(null)),
  )
}

function pageByCursor<A>(input: {
  readonly items: ReadonlyArray<A>
  readonly limit: number
  readonly cursor?: string
  readonly key: (item: A) => string
}) {
  const start = input.cursor
    ? input.items.findIndex((item) => input.key(item) === input.cursor) + 1
    : 0
  if (input.cursor && start === 0) return null
  const items = input.items.slice(start, start + input.limit)
  const hasMore = start + items.length < input.items.length
  return {
    items,
    nextCursor:
      hasMore && items.length > 0 ? input.key(items[items.length - 1]!) : null,
    total: input.items.length,
  }
}

function getOwnedRoot(input: {
  readonly authority: AppTaskAuthority
  readonly rootId: string
}) {
  return Effect.gen(function* () {
    const taskTrees = yield* TaskService
    const taskTree = yield* taskTrees.getRootForOwner({
      rootId: input.rootId,
      ownerPrincipal: input.authority.ownerPrincipal,
    })
    if (Option.isNone(taskTree)) return null
    yield* (yield* TaskSpaceAccess).requireRoot({
      rootId: input.rootId,
      viewerPrincipal: input.authority.ownerPrincipal,
      approvedSpaceIds: input.authority.spaceIds,
    })
    return taskTree.value
  }).pipe(Effect.catch(() => Effect.succeed(null)))
}

function getOwnedTask(input: {
  readonly authority: AppTaskAuthority
  readonly taskId: string
  readonly window?: TaskViewWindow | undefined
}) {
  return Effect.gen(function* () {
    const taskQueries = yield* TaskQueryService
    const task = yield* taskQueries.getTaskForOwner({
      taskId: input.taskId,
      ownerPrincipal: input.authority.ownerPrincipal,
      window: input.window,
    })
    if (Option.isNone(task)) return null
    yield* (yield* TaskSpaceAccess).requireTask({
      rootId: task.value.rootRef.taskId,
      taskId: task.value.taskId,
      viewerPrincipal: input.authority.ownerPrincipal,
      approvedSpaceIds: input.authority.spaceIds,
    })
    return task.value
  }).pipe(Effect.catch(() => Effect.succeed(null)))
}

function appNamedTask(input: {
  readonly authority: AppTaskAuthority
  readonly named: "task" | "root"
  readonly text: string
  readonly spaceSlug: string | null
}) {
  return Effect.gen(function* () {
    const requested = input.spaceSlug?.trim()
    return yield* routeNamedTask({
      named: input.named,
      text: input.text,
      spaceIds: requested
        ? appReachedSpaceId({
            personId: input.authority.personId,
            spaceIds: input.authority.spaceIds,
            spaceSlug: requested,
          }).pipe(Effect.map((reached) => Option.toArray(reached)))
        : Effect.succeed([...input.authority.spaceIds]),
      readable: (candidate) =>
        getOwnedTask({
          authority: input.authority,
          taskId: candidate.taskId,
        }).pipe(Effect.map((task) => task !== null)),
    })
  })
}

function getOwnedEvidenceScope(input: {
  readonly authority: AppTaskAuthority
  readonly route: PublicEvidenceRoute
}) {
  return Effect.gen(function* () {
    const task = yield* getOwnedTask({
      authority: input.authority,
      taskId: input.route.taskId,
    })
    if (!task) return null
    const taskTree = yield* (yield* TaskService).getRootForOwner({
      ownerPrincipal: input.authority.ownerPrincipal,
      rootId: task.rootRef.taskId,
    })
    if (Option.isNone(taskTree)) return null
    return { taskTree: taskTree.value, task }
  })
}

function taskReferencesEvidence(task: TaskView, evidenceId: string) {
  return [...task.evidenceRefs, ...task.content.evidenceRefs].some(
    (ref) => ref.evidenceId === evidenceId && ref.taskId === task.taskId,
  )
}

function unavailableEvidenceInspection(input: {
  readonly route: PublicEvidenceScope
  readonly availability: "pruned" | "unavailable"
}): AppEvidenceInspectionResult {
  return {
    schemaVersion: APP_EVIDENCE_INSPECTION_SCHEMA_VERSION,
    address: {
      rootId: input.route.rootId,
      taskId: input.route.taskId,
      evidenceId: input.route.evidenceId,
    },
    availability: input.availability,
  }
}

function journalEntryInspection(input: {
  readonly route: PublicEvidenceScope
  readonly task: TaskView
  readonly entryId: string
}) {
  return Effect.gen(function* () {
    const item = yield* journalEvidenceItem({
      reader: { kind: "task", taskId: input.task.taskId },
      entryId: input.entryId,
    })
    if (
      item === undefined ||
      conversationItemTaskId(item) !== input.task.taskId
    )
      return unavailableEvidenceInspection({
        route: input.route,
        availability: taskReferencesEvidence(input.task, input.route.evidenceId)
          ? "pruned"
          : "unavailable",
      })
    return {
      schemaVersion: APP_EVIDENCE_INSPECTION_SCHEMA_VERSION,
      address: {
        rootId: input.route.rootId,
        taskId: input.task.taskId,
        evidenceId: input.route.evidenceId,
      },
      availability: "available",
      evidence: evidenceSummary({
        rootId: input.route.rootId,
        evidence: {
          evidenceId: input.route.evidenceId,
          taskId: input.task.taskId,
          kind: "fact",
          summary: item.summary,
          source: {
            kind: conversationItemSourceKind(item),
            label: item.entry.kind,
          },
          createdAt: item.entry.authoredAt,
        },
        availability: "available",
      }),
    } satisfies AppEvidenceInspectionResult
  })
}

function decodedBody<A, I>(
  context: GatewayRouteContext,
  schema: Schema.Codec<A, I>,
) {
  return readJsonBody(context.request).pipe(
    Effect.flatMap((body) =>
      decodeRequest(schema, { onExcessProperty: "error" })(body ?? {}),
    ),
  )
}
function appTaskRoute(
  answer: (
    input: GatewayRouteInput,
    authority: AppTaskAuthority,
  ) => GatewayRouteResult,
): GatewayRouteHandler {
  return (input) =>
    Effect.gen(function* () {
      const authority = yield* appAuthority(input)
      if (!authority) {
        return unauthorized(
          input.request,
          input.options,
          "root Task/Task/Evidence app routes require an active app bearer token",
        )
      }
      return yield* answer(input, authority)
    })
}

function exchangeAppCallMedia(
  input: GatewayRouteInput,
  authority: AppTaskAuthority,
) {
  const { options, request } = input
  return Effect.gen(function* () {
    for (const scope of [
      "task.read",
      "tasks.manage",
      "intent.submit",
    ] as const) {
      const refusal = assertScope(input, authority, scope)
      if (refusal) return refusal
    }
    const task = yield* getOwnedTask({
      authority,
      taskId: routeParameter(input, "taskId"),
    })
    if (!task) return notFound(request, options)
    return yield* exchangeCallMedia({
      context: input,
      taskId: task.taskId,
      attemptId: routeParameter(input, "attemptId"),
    })
  })
}

function inspectAppEvidence(content: boolean) {
  return (input: GatewayRouteInput, authority: AppTaskAuthority) => {
    const { options, request, url } = input
    return Effect.gen(function* () {
      const routeTaskId = routeParameter(input, "taskId")
      const evidenceId = routeParameter(input, "evidenceId")
      if (!validRouteId(routeTaskId) || !validRouteId(evidenceId))
        return undefined
      const scopeError = assertScope(input, authority, "evidence.read")
      if (scopeError) return scopeError
      const namedTask = yield* appNamedTask({
        authority,
        named: "task",
        text: routeTaskId,
        spaceSlug: url.searchParams.get("spaceSlug"),
      })
      if (namedTask.kind !== "named")
        return namedTaskRefusalResponse(request, options, namedTask)
      const scope = yield* getOwnedEvidenceScope({
        authority,
        route: { taskId: namedTask.id, evidenceId, content },
      })
      if (!scope) return notFound(request, options)
      const evidenceRoute = {
        taskId: namedTask.id,
        evidenceId,
        content,
        rootId: scope.taskTree.root.rootId,
      }

      const repository = taskEvidenceOf(yield* SqliteGatewayDatabase)
      const maybeEvidence = yield* repository.getEvidence(
        evidenceRoute.evidenceId,
        scope.task.taskId,
      )
      const entryId = journalEntryIdOf(evidenceRoute.evidenceId)
      if (Option.isNone(maybeEvidence) && entryId !== null)
        return evidenceRoute.content
          ? notFound(request, options)
          : ok(
              request,
              options,
              yield* journalEntryInspection({
                route: evidenceRoute,
                task: scope.task,
                entryId,
              }),
            )
      if (Option.isNone(maybeEvidence)) {
        if (evidenceRoute.content) return notFound(request, options)
        return ok(
          request,
          options,
          unavailableEvidenceInspection({
            route: evidenceRoute,
            availability: taskReferencesEvidence(
              scope.task,
              evidenceRoute.evidenceId,
            )
              ? "pruned"
              : "unavailable",
          }),
        )
      }
      const evidence = maybeEvidence.value
      if (evidence.taskId !== scope.task.taskId) {
        return notFound(request, options)
      }

      const artifact =
        evidence.kind === "artifact"
          ? taskArtifactListings(scope.task).find(
              (listing) => listing.contentAddress === evidence.evidenceId,
            )
          : undefined

      if (evidenceRoute.content) {
        if (!artifact || !artifactSummary(artifact).downloadable) {
          return notFound(request, options)
        }
        if (request.headers.range !== undefined) {
          return HttpServerResponse.empty({
            status: 416,
            headers: {
              ...headersFor(request, options),
              "accept-ranges": "none",
              "cache-control": "no-store",
            },
          })
        }
        const bytes = yield* readTaskArtifactContent({
          listing: artifact,
          maxByteLength: APP_EVIDENCE_ARTIFACT_MAX_BYTE_LENGTH,
        }).pipe(Effect.option)
        if (
          Option.isNone(bytes) ||
          bytes.value.byteLength !== artifact.byteLength ||
          !validArtifactContent(artifact.mediaType, bytes.value)
        ) {
          return notFound(request, options)
        }
        const projected = artifactSummary(artifact)
        return HttpServerResponse.uint8Array(bytes.value, {
          contentType: artifact.mediaType,
          headers: {
            ...headersFor(request, options),
            "accept-ranges": "none",
            "cache-control": "no-store",
            "content-disposition": `${projected.disposition}; filename="${projected.fileName}"`,
            "content-length": String(bytes.value.byteLength),
            "x-content-type-options": "nosniff",
          },
        })
      }

      const result: AppEvidenceInspectionResult = {
        schemaVersion: APP_EVIDENCE_INSPECTION_SCHEMA_VERSION,
        address: {
          rootId: scope.taskTree.root.rootId,
          taskId: scope.task.taskId,
          evidenceId: evidence.evidenceId,
        },
        availability: "available",
        evidence: evidenceSummary({
          rootId: scope.taskTree.root.rootId,
          evidence,
          availability: "available",
        }),
      }
      if (artifact)
        Object.assign(result, { artifact: artifactSummary(artifact) })
      return ok(request, options, result)
    })
  }
}

function submitAppIntake(
  input: GatewayRouteInput,
  authority: AppTaskAuthority,
) {
  const { options, request } = input
  return Effect.gen(function* () {
    const scopeError = assertScope(input, authority, "intent.submit")
    if (scopeError) return scopeError
    const decoded = yield* decodedBody(input, AppIntakeInputSchema)
    const refused = (error: {
      readonly code: string
      readonly message: string
    }) =>
      error.code === "forbidden"
        ? forbidden(request, options, error.message)
        : error.code === "not_found"
          ? notFound(request, options, error.message)
          : badRequest(request, options, error.message)
    if (decoded.kind === "answer") {
      const answer = decoded.answer
      const allowed = yield* pairedAppAnswerAllowed({
        authority,
        requestId: answer.requestId,
      }).pipe(Effect.result)
      if (allowed._tag === "Failure") return refused(allowed.failure)
      const attached = yield* answerWithUploads({
        context: input,
        response: answer.response,
        uploadReferences: answer.uploadReferences,
      })
      if (attached.kind === "refused")
        return badRequest(request, options, attached.message)
      const replied = yield* submitInteractionReply({
        personId: authority.personId,
        requestId: answer.requestId,
        response: attached.response,
      })
      const result = {
        kind: "answer" as const,
        requestId: answer.requestId,
        taskId: replied.taskId,
        rootId: replied.rootId,
        replayed: "replayed" in replied && replied.replayed,
      }
      return ok(request, options, result, appIntakeResultHttpStatus(result))
    }
    const turn = decoded.turn
    const shared = yield* submitSharedAppTurn(input, turn)
    if (shared) return shared
    if (turn.to.kind === "task") {
      const namedTask = yield* routeNamedTask({
        named: "task",
        text: turn.to.taskId,
        spaceIds: Effect.succeed([]),
        readable: (candidate) =>
          getOwnedTask({ authority, taskId: candidate.taskId }).pipe(
            Effect.map((task) => task !== null),
          ),
      })
      if (namedTask.kind !== "named")
        return namedTaskRefusalResponse(request, options, namedTask)
    }
    const uploads = yield* resolvePairedUploadReferences({
      context: input,
      authority,
      input: turn,
    })
    if (uploads.kind === "refused") return uploads.response
    const prepared = yield* pairedAppTurn({
      authority,
      turn,
      resolvedUploads: uploads.references,
      sentBy: sentByPerson(input.auth) ? "person" : "runtime",
    }).pipe(Effect.result)
    if (prepared._tag === "Failure") return refused(prepared.failure)
    const outcome = yield* (yield* TurnIntake)
      .submit(prepared.success)
      .pipe(Effect.result)
    const admitted =
      outcome._tag === "Success"
        ? Option.some({
            kind: outcome.success.kind,
            spaceId: outcome.success.spaceId,
            rootId: outcome.success.rootId,
            taskId: outcome.success.taskId,
          })
        : outcome.failure.committedTaskId === undefined
          ? Option.none()
          : Option.map(
              yield* (yield* TaskQueryService).getTask(
                outcome.failure.committedTaskId,
              ),
              (task) => ({
                kind: "task_created" as const,
                spaceId: task.spaceRef.spaceId,
                rootId: task.rootRef.taskId,
                taskId: task.taskId,
              }),
            )
    if (Option.isNone(admitted))
      return outcome._tag === "Failure"
        ? turnRefusalResponse(input, outcome.failure)
        : badRequest(request, options, "The turn was not admitted.")
    const result = { kind: "turn" as const, outcome: admitted.value }
    return ok(request, options, result, appIntakeResultHttpStatus(result))
  })
}

type AppRootScope = {
  readonly subjectId: string
  readonly rootId: string
}

function appRootRoute(
  action: PublicRootAction,
  answer: (
    input: GatewayRouteInput,
    authority: AppTaskAuthority,
    scope: AppRootScope,
  ) => GatewayRouteResult,
): GatewayRouteHandler {
  return appTaskRoute((input, authority) => {
    const { options, request, url } = input
    return Effect.gen(function* () {
      const requiredScope: AppScope =
        action === "snapshot"
          ? "tasks.read"
          : action === "reactions"
            ? "intent.submit"
            : "tasks.manage"
      const scopeError = assertScope(input, authority, requiredScope)
      if (scopeError) return scopeError
      const namedRoot = yield* appNamedTask({
        authority,
        named: action === "reactions" ? "root" : "task",
        text: routeParameter(input, "taskId"),
        spaceSlug: url.searchParams.get("spaceSlug"),
      })
      if (namedRoot.kind !== "named")
        return namedTaskRefusalResponse(request, options, namedRoot)
      const subjectId = namedRoot.id
      return yield* answer(input, authority, {
        subjectId,
        rootId: (yield* readTaskPlace(subjectId))?.rootId ?? subjectId,
      })
    })
  })
}

function commandAppTask(
  input: GatewayRouteInput,
  authority: AppTaskAuthority,
  scope: AppRootScope,
) {
  const { options, request } = input
  return Effect.gen(function* () {
    const body = yield* decodedBody(input, AppTaskCommandInputSchema)
    const command = body.command
    if (isTaskVerbCommand(command))
      return yield* dispatchAppTaskVerb({
        context: input,
        owner: authority.ownerPrincipal,
        personId: authority.personId,
        approvedSpaceIds: authority.spaceIds,
        rootId: scope.rootId,
        taskId: scope.subjectId,
        command,
      })
    if (command.kind === "admit" || command.rootId !== scope.rootId)
      return badRequest(request, options, "Invalid root Task command")
    return yield* dispatchAppTaskCommand({
      context: input,
      owner: authority.ownerPrincipal,
      personId: authority.personId,
      approvedSpaceIds: authority.spaceIds,
      rootId: scope.rootId,
      taskId: scope.subjectId,
      command,
    })
  })
}

function reactToAppTask(
  input: GatewayRouteInput,
  authority: AppTaskAuthority,
  scope: AppRootScope,
) {
  const { options, request } = input
  return Effect.gen(function* () {
    const taskTree = yield* getOwnedRoot({ authority, rootId: scope.rootId })
    if (!taskTree) return notFound(request, options)
    if (!sentByPerson(input.auth))
      return forbidden(request, options, "A person is required.")
    const reaction = yield* decodedBody(input, ConversationReactionInputSchema)
    return yield* answerConversationReaction({
      context: input,
      taskId: scope.rootId,
      personId: authority.personId,
      reaction,
    })
  })
}

function snapshotAppTask(
  input: GatewayRouteInput,
  authority: AppTaskAuthority,
  scope: AppRootScope,
) {
  const { options, request } = input
  return Effect.gen(function* () {
    const taskTree = yield* getOwnedRoot({ authority, rootId: scope.rootId })
    if (!taskTree) return notFound(request, options)
    const snapshot = yield* readTaskCommandSnapshot({
      rootId: scope.rootId,
      taskId: scope.subjectId,
      viewer: authority.ownerPrincipal,
      minimumGraphHeadRevisionId: null,
    })
    return Option.isNone(snapshot)
      ? notFound(request, options)
      : ok(request, options, snapshot.value)
  })
}

function readAppMessageFile(
  input: GatewayRouteInput,
  authority: AppTaskAuthority,
) {
  const { options, request, url } = input
  return Effect.gen(function* () {
    const scopeError = assertScope(input, authority, "task.read")
    if (scopeError) return scopeError
    const namedTask = yield* appNamedTask({
      authority,
      named: "task",
      text: routeParameter(input, "taskId"),
      spaceSlug: url.searchParams.get("spaceSlug"),
    })
    if (namedTask.kind !== "named")
      return namedTaskRefusalResponse(request, options, namedTask)
    const task = yield* getOwnedTask({ authority, taskId: namedTask.id })
    const store = yield* Effect.serviceOption(MessageFileStore)
    if (!task || Option.isNone(store)) return notFound(request, options)
    const named = yield* messageFileNamedByEntry({
      reader: { kind: "person", personId: authority.personId },
      entryId: routeParameter(input, "entryId"),
      sha256: routeParameter(input, "sha256"),
    }).pipe(Effect.orElseSucceed(() => Option.none()))
    if (Option.isNone(named) || named.value.taskId !== task.taskId)
      return notFound(request, options)
    const here = yield* messageFileHere({
      personId: authority.personId,
      file: named.value.file,
      carrier: named.value.carrier,
    }).pipe(Effect.provideService(MessageFileStore, store.value))
    if (!here) return notFound(request, options)
    return HttpServerResponse.stream(store.value.stream(named.value.file), {
      contentType: named.value.file.mediaType,
      headers: {
        ...headersFor(request, options),
        "accept-ranges": "none",
        "cache-control": "no-store",
        "content-disposition": `attachment; filename="${messageFileBaseName(named.value.file.name)}"`,
        "content-length": String(named.value.file.sizeBytes),
        "x-content-type-options": "nosniff",
      },
    })
  })
}

function appOwnedTaskRoute(
  scope: AppScope,
  window: TaskViewWindow,
  answer: (
    input: GatewayRouteInput,
    authority: AppTaskAuthority,
    task: TaskView,
  ) => GatewayRouteResult,
  readRemote?: typeof sharedAppTranscript,
): GatewayRouteHandler {
  return appTaskRoute((input, authority) => {
    const { options, request, url } = input
    return Effect.gen(function* () {
      const scopeError = assertScope(input, authority, scope)
      if (scopeError) return scopeError
      if (readRemote) {
        const remote = yield* readRemote(input, routeParameter(input, "taskId"))
        if (remote) return remote
      }
      const namedTask = yield* appNamedTask({
        authority,
        named: "task",
        text: routeParameter(input, "taskId"),
        spaceSlug: url.searchParams.get("spaceSlug"),
      })
      if (namedTask.kind !== "named")
        return namedTaskRefusalResponse(request, options, namedTask)
      const task = yield* getOwnedTask({
        authority,
        taskId: namedTask.id,
        window,
      })
      if (!task) return notFound(request, options)
      return yield* answer(input, authority, task)
    })
  })
}

function listAppEvidence(input: GatewayRouteInput, task: TaskView) {
  const { options, request } = input
  return Effect.gen(function* () {
    const page = yield* pageQuery(input)
    if (!page)
      return badRequest(request, options, "Invalid Evidence page query")
    const repository = taskEvidenceOf(yield* SqliteGatewayDatabase)
    const evidence = [
      ...(yield* repository.listEvidenceForTask(task.taskId)),
    ].sort(
      (left, right) =>
        right.createdAt.localeCompare(left.createdAt) ||
        right.evidenceId.localeCompare(left.evidenceId),
    )
    const bounded = pageByCursor({
      items: evidence,
      limit: page.limit,
      ...(page.cursor ? { cursor: page.cursor } : {}),
      key: (record) => record.evidenceId,
    })
    if (!bounded) return badRequest(request, options, "Invalid Evidence cursor")
    const projectedEvidence = bounded.items.map((record) =>
      evidenceSummary({
        rootId: task.rootRef.taskId,
        evidence: record,
        availability: "available",
      }),
    )
    return ok(request, options, {
      taskId: task.taskId,
      evidence: projectedEvidence,
      nextCursor: bounded.nextCursor,
      total: bounded.total,
    })
  })
}

export const publicAppTaskEvidenceOperations = {
  "apps.appCalls.media": appTaskRoute(exchangeAppCallMedia),
  "apps.appEvidence.inspect": appTaskRoute(inspectAppEvidence(false)),
  "apps.appEvidence.content": appTaskRoute(inspectAppEvidence(true)),
  "apps.appIntake.submit": appTaskRoute(submitAppIntake),
  "apps.appTask.snapshot": appRootRoute("snapshot", snapshotAppTask),
  "apps.appTask.command": appRootRoute("command", commandAppTask),
  "apps.appTask.react": appRootRoute("reactions", reactToAppTask),
  "apps.appMessageFile.content": appTaskRoute(readAppMessageFile),
  "apps.appTask.get": appOwnedTaskRoute(
    "task.read",
    PERSON_TASK_WINDOW,
    (input, _authority, task) =>
      outgoingTaskView(appTaskView(task), taskReaderOf(input.auth)).pipe(
        Effect.map((view) => ok(input.request, input.options, { task: view })),
      ),
  ),
  "apps.appTask.transcript": appOwnedTaskRoute(
    "task.read",
    NO_TASK_CONTENT,
    (input, authority, task) =>
      answerTaskTranscript({
        context: input,
        taskId: task.taskId,
        reader: { kind: "person", personId: authority.personId },
      }),
    sharedAppTranscript,
  ),
  "apps.appEvidence.list": appOwnedTaskRoute(
    "evidence.read",
    NO_TASK_CONTENT,
    (input, _authority, task) => listAppEvidence(input, task),
  ),
} satisfies GatewayOperationHandlers
