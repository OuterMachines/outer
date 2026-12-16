import {
  questionChoiceOptions,
  questionOfPayload,
  QuestionFileValueSchema,
  QuestionSecretValueSchema,
  questionShownAlone,
  questionShownToPerson,
  questionTakesOwnWords,
  type Question,
} from "@outer/gate/contracts/question"
import { configDraftOutcomeOf } from "@outer/gate/contracts/config-draft"
import { GatewayRecordSchema } from "@outer/gate/contracts/common"
import { computerReadiness } from "#outer/fleet/computer-readiness"
import {
  answeredOnSentence,
  answersOutrunBy,
  answerWaitsSentence,
  computerNamed,
  holderNamed,
  latestAnswerRefusal,
  readPersonAnswers,
  type SentAnswer,
  standingAnswer,
} from "#outer/journal/person-answers"
import { journalSpaceScope } from "#outer/journal/entry"
import { readJournalEntries } from "#outer/journal/record-reads"
import { taskAuthorizationResolutions } from "#outer/roots/authorization-projection"
import { taskRequestedKind } from "#outer/task/persistence/task-stream"
import {
  answeredOrExpiredRequests,
  requestExpiresAt,
  requestWaitSpan,
} from "#outer/task/persistence/request-task-projection"
import {
  ConversationReader,
  journalEntryEvidenceRef,
  restoredConversationOf,
  readFirstTurnIds,
} from "#outer/conversation/conversation-reader"
import { outerTaskReturns } from "#outer/database/task-return-schema"
import {
  decodeAdmittedTaskReturn,
  type AdmittedTaskReturn,
} from "#outer/task/core/return-kinds"
import { loadReturnAddressForTask } from "#outer/task/queries/return-address"
import {
  readProgressRows,
  taskProgressReadsOf,
} from "#outer/task/queries/task-view-reads"
import { messageSentKind } from "#outer/conversation/conversation-kinds"
import {
  outerRecords,
  RECORD_FAMILY_SUBJECT_POSITION_INDEX,
  recordTakesEffect,
} from "#outer/lead/records-schema"
import { AdmissionReceiptRepository } from "#outer/task/ingress/admission-receipts"
import {
  deriveStoredTaskStatus,
  latestOwnAttempt,
} from "#outer/task/core/progress"
import {
  askedInRootId,
  startedElsewhereTaskId,
} from "#outer/task/core/started-from"
import {
  SPACE_THREAD_SCHEMA_VERSION,
  SPACE_THREAD_SOURCE_OUTPUT_MAX_ROWS,
  SpaceThreadSnapshotSchema,
  SpaceThreadHoleSchema,
  SpaceThreadRowSchema,
  SpaceThreadAskLineageSchema,
  SpaceThreadAskRequestSchema,
  type SpaceThreadCursor,
  type SpaceThreadGivenAnswer,
  type SpaceThreadScope,
  type SpaceThreadSnapshot,
  type SpaceThreadTaskFacts,
  type SpaceThreadIndexedTask,
  type SpaceThreadStartedBoundary,
  type SpaceThreadStartedRuns,
  type SpaceThreadTaskGroup,
  type SpaceThreadTaskGroupKey,
  type SpaceThreadTaskIndex,
  type SpaceThreadWindow,
  SpaceThreadWindowedSchema,
  SPACE_THREAD_MENTIONED_MOST,
  SPACE_THREAD_OPENED_MOST,
} from "@outer/gate/contracts/space-thread"
import { AdmittedInteractionAddressingSchema } from "@outer/gate/contracts/person-addressed-interaction"
import {
  ownerPrincipalRefsEqual,
  type OwnerPrincipalRef,
} from "@outer/gate/contracts/owner-principal"
import { type SpaceMountProjectionNode } from "@outer/gate/contracts/space-refs"
import type { TaskRef } from "@outer/gate/contracts/task-refs"
import type {
  TaskAttemptRef,
  TaskEvidenceRef,
  TaskRecord,
  TaskStatus,
} from "@outer/gate/contracts/task"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  notInArray,
  or,
  type SQL,
  sql,
} from "drizzle-orm"
import {
  Context,
  Data,
  Effect,
  Layer,
  Option,
  Schema,
  type Types,
} from "effect"
import { sha256Hex } from "#outer/crypto/hash"
import {
  outerAdmissionReceipts,
  outerAuthoringAddresses,
} from "#outer/database/authoring-admission-schema"

import { spaceStanding } from "#outer/spaces/space-standing"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { outerRequestTaskProjection } from "#outer/database/task-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { executionDependencies } from "#outer/execution-core/schema"
import { isRootRow, rootRowWhere } from "#outer/roots/root-space"
import {
  PersonalAttentionRefusal,
  personalInteractionRecordFamily,
  readPersonalAttentionPreferences,
} from "#outer/runtime/personal-attention"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { SpaceRepository } from "#outer/spaces/space-repository"
import { projectPersonalRootTree } from "#outer/spaces/space-mount-projection"
import { SpaceMountRepository } from "#outer/spaces/space-mount-repository"
import {
  askVoiceRowId,
  compareVoiceCursors,
  settlementThreadRowId,
  voiceCursorFor,
} from "#outer/spaces/thread/keys"

import { defaultRootFor } from "#outer/spaces/default-root"
import { isGroupConversation } from "#outer/spaces/declared-root"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { groupConversationPeople } from "#outer/spaces/thread/group-conversation-people"
import { OuterTaskRepository } from "#outer/task/persistence/repository"
import {
  taskRecordEvidenceRefs,
  taskRecordResultEvidenceRefs,
} from "#outer/task/projections/evidence-refs"
import { TaskQueryService } from "#outer/task/queries/service"
import { makeTaskShortIds, spacesOnce } from "#outer/task/short-id"
import { loadRecords } from "#outer/task/core/dependency-gates"
import {
  startedBlockOf,
  compareIndexMembers,
  descendantsOf,
  foldStartedRuns,
  indexMembers,
  isCallTask,
  mentionedOf,
  resolveContinuationChains,
  runningOf,
  startedChildren,
  startedSince,
  TASK_GROUP_ORDER,
  voiceRowPlaceOfTask,
  windowCandidates,
  type IndexMember,
  type StartedEntry,
  type VoiceRowPlace,
} from "#outer/spaces/thread/thread-window"
import * as Crypto from "@outer/utils/crypto"

export class SpaceThreadProjectionError extends Data.TaggedError(
  "SpaceThreadProjectionError",
)<{
  readonly code: "unauthorized_scope" | "scope_unavailable" | "source_failed"
  readonly message: string
  readonly cause?: unknown
}> {}

type SpaceThreadProjectionInput = {
  readonly viewer: OwnerPrincipalRef
  readonly scope: SpaceThreadScope
  readonly window?: SpaceThreadWindow | undefined
}

type SpaceThreadStartedRunsInput = {
  readonly viewer: OwnerPrincipalRef
  readonly scope: SpaceThreadScope
  readonly since: string | null
  readonly boundaries: ReadonlyArray<SpaceThreadStartedBoundary>
}

type SpaceThreadProjectionApi = {
  readonly project: (
    input: SpaceThreadProjectionInput,
  ) => Effect.Effect<SpaceThreadSnapshot, SpaceThreadProjectionError>
  /**
   * The standing root Task whose rows are the addressed scope's own conversation
   * rows, resolved through the same viewer fence as `project`. A subtree
   * question is answered only as a lightweight Task in this root Task.
   */
  readonly scopeRootRef: (
    input: SpaceThreadProjectionInput,
  ) => Effect.Effect<TaskRef | null, SpaceThreadProjectionError>
  readonly startedRuns: (
    input: SpaceThreadStartedRunsInput,
  ) => Effect.Effect<SpaceThreadStartedRuns, SpaceThreadProjectionError>
}

export class SpaceThreadProjectionService extends Context.Service<
  SpaceThreadProjectionService,
  SpaceThreadProjectionApi
>()("@outer/distro/SpaceThreadProjectionService") {}

type ScopeSpace = {
  readonly spaceId: string
  /** Mount depth beneath the scope mount; 0 is the scope's own space. */
  readonly depth: number
}

type ResolvedScope = {
  readonly scopeKey: string
  readonly spaces: ReadonlyArray<ScopeSpace>
  /** The root Task whose rows are the scope's own conversation rows. */
  readonly scopeRootRef: TaskRef | null
  readonly exactRootRef: TaskRef | null
  readonly viewerFenceRevision: number
  readonly groupConversation: {
    readonly rootRef: TaskRef
    readonly spaceId: string
  } | null
}

/** Rows are assembled in the wire contract's encoded shape and branded once
 * by the final snapshot decode, so no projector code asserts a brand. */
type VoiceRowInput = Schema.Codec.Encoded<typeof SpaceThreadRowSchema>
type VoiceHoleInput = Schema.Codec.Encoded<typeof SpaceThreadHoleSchema>
type VoiceCountClaimInput = {
  readonly claimId: string
  readonly count: number
  readonly rowIds: ReadonlyArray<string>
}

function principalId(principal: OwnerPrincipalRef) {
  return principal.kind === "context_identity"
    ? principal.contextIdentityId
    : principal.collectiveContextId
}

const decodeAddressing = Schema.decodeUnknownSync(
  Schema.fromJsonString(AdmittedInteractionAddressingSchema),
)
const AskPresentationSchema = Schema.Struct({
  presentation: Schema.optional(
    Schema.Struct({
      message: Schema.optional(Schema.String),
      title: Schema.optional(Schema.String),
      place: Schema.optional(
        Schema.Struct({
          placeId: Schema.NonEmptyString,
          computerId: Schema.NonEmptyString,
          message: Schema.NonEmptyString,
        }),
      ),
      request: Schema.optional(SpaceThreadAskRequestSchema),
    }),
  ),
})

const AskWaitsOnSchema = Schema.Struct({
  waitsOn: Schema.Struct({
    computerId: Schema.NonEmptyString,
    name: Schema.NonEmptyString,
  }),
})

type AskPresentation = Omit<
  Schema.Codec.Encoded<typeof SpaceThreadAskLineageSchema>,
  "interactionRequestId" | "rootRef" | "taskRef" | "evidenceRefs"
>

const ANSWERED_ASK_ROWS = 64
const CONVERSATION_TAIL_LIMIT = 20_000

const AskResponseSchema = Schema.Struct({
  optionId: Schema.optional(Schema.String),
  answer: Schema.optional(Schema.String),
  outcome: Schema.optional(Schema.String),
  values: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
})
type AskResponse = typeof AskResponseSchema.Type
const decodeAskResponse = Schema.decodeUnknownOption(
  Schema.fromJsonString(AskResponseSchema),
)
const decodePickedOptions = Schema.decodeUnknownOption(
  Schema.Array(Schema.String),
)
const decodeSavedSecret = Schema.decodeUnknownOption(QuestionSecretValueSchema)
const decodeAttachedFiles = Schema.decodeUnknownOption(
  Schema.Array(QuestionFileValueSchema),
)

function questionTakesTypedText(question: Question) {
  const [only, ...more] = question.fields
  return only?.kind === "text" && more.length === 0
}

type FormField = NonNullable<AskPresentation["fields"]>[number]

function questionAskedAsForm(question: Question) {
  const [only, ...more] = question.fields
  const oneControl =
    more.length === 0 &&
    (only?.kind === "text" ||
      (only?.kind === "choice" && only.multiple !== true))
  return (
    !oneControl &&
    !questionShownAlone(question) &&
    questionShownToPerson(question)
  )
}

function formFieldsOf(input: {
  readonly question: Question
  readonly response: AskResponse | undefined
  readonly spaceId: string
}): ReadonlyArray<FormField> {
  return input.question.fields.flatMap((field): ReadonlyArray<FormField> => {
    const value = input.response?.values?.[field.id]
    if (field.kind === "text") {
      const shown: Types.Mutable<Extract<FormField, { kind: "text" }>> = {
        kind: "text",
        id: field.id,
        label: field.label,
      }
      if (field.description !== undefined) shown.description = field.description
      if (field.optional === true) shown.optional = true
      if (typeof value === "string") shown.text = value
      return [shown]
    }
    if (field.kind === "secret") {
      const shown: Types.Mutable<Extract<FormField, { kind: "secret" }>> = {
        kind: "secret",
        id: field.id,
        label: field.label,
        name: field.name,
        site: field.site,
      }
      if (field.description !== undefined) shown.description = field.description
      if (field.optional === true) shown.optional = true
      const saved = Option.getOrUndefined(decodeSavedSecret(value))
      if (saved !== undefined) shown.savedAs = saved.savedAs
      return [shown]
    }
    if (field.kind === "file") {
      const shown: Types.Mutable<Extract<FormField, { kind: "file" }>> = {
        kind: "file",
        id: field.id,
        label: field.label,
        spaceId: input.spaceId,
      }
      if (field.description !== undefined) shown.description = field.description
      if (field.optional === true) shown.optional = true
      const attached = Option.getOrUndefined(decodeAttachedFiles(value))
      if (attached !== undefined)
        shown.fileNames = attached.map((file) => file.name)
      return [shown]
    }
    if (field.kind !== "choice") return []
    const shown: Types.Mutable<Extract<FormField, { kind: "choice" }>> = {
      kind: "choice",
      id: field.id,
      label: field.label,
      options: field.options.map((option) => {
        const offered: Types.Mutable<
          Extract<FormField, { kind: "choice" }>["options"][number]
        > = { optionId: option.id, label: option.label }
        if (option.description !== undefined)
          offered.description = option.description
        if (option.recommended === true) offered.recommended = true
        return offered
      }),
    }
    if (field.description !== undefined) shown.description = field.description
    if (field.optional === true) shown.optional = true
    if (field.multiple === true) shown.multiple = true
    const picked = Option.getOrUndefined(decodePickedOptions(value))
    if (picked !== undefined)
      shown.picked = picked.filter((id) => id.trim() !== "")
    return [shown]
  })
}

function givenAnswer(input: {
  readonly responseJson: string | null
  readonly question: Question | undefined
  readonly optionIds: ReadonlySet<string>
}): SpaceThreadGivenAnswer {
  const response = Option.getOrUndefined(
    decodeAskResponse(input.responseJson ?? ""),
  )
  if (response === undefined) return { kind: "other" }
  if (response.optionId !== undefined && input.optionIds.has(response.optionId))
    return { kind: "choice", optionId: response.optionId }
  const field =
    input.question !== undefined &&
    (questionChoiceOptions(input.question).length > 0 ||
      questionTakesTypedText(input.question))
      ? input.question.fields[0]
      : undefined
  const value = field === undefined ? undefined : response.values?.[field.id]
  const picked = Option.getOrUndefined(decodePickedOptions(value))
  if (
    picked !== undefined &&
    picked.length === 1 &&
    picked[0] !== undefined &&
    input.optionIds.has(picked[0])
  )
    return { kind: "choice", optionId: picked[0] }
  const words = (typeof value === "string" ? value : response.answer)?.trim()
  return words ? { kind: "own_words", text: words } : { kind: "other" }
}

const askClassification = (status: string) =>
  status === "pending"
    ? ("ask" as const)
    : status === "expired"
      ? ("expired_ask" as const)
      : ("answered_ask" as const)

function expiredAskSentence(ask: {
  readonly createdAt: string
  readonly payload: unknown
}) {
  const waited = Date.parse(requestExpiresAt(ask)) - Date.parse(ask.createdAt)
  return `Expired — nobody answered within ${requestWaitSpan(waited)}.`
}

function askPresentation(
  ask: {
    readonly interactionId: string
    readonly spaceId: string
    readonly kind: string
    readonly status: string
    readonly payloadJson: string
    readonly responseJson: string | null
    readonly createdAt: string
    readonly shownAt: string | null
    readonly updatedAt: string
  },
  viewer: OwnerPrincipalRef,
) {
  return Effect.gen(function* () {
    const payload = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(GatewayRecordSchema),
    )(ask.payloadJson)
    const presentation = Option.getOrUndefined(
      Schema.decodeUnknownOption(AskPresentationSchema)(payload),
    )?.presentation
    const resolutions = taskAuthorizationResolutions({
      id: ask.interactionId,
      kind: ask.kind,
      payload,
    })
    const question = questionOfPayload(payload)
    const questionOptions = new Map(
      (question === undefined ? [] : questionChoiceOptions(question)).map(
        (option) => [option.id, option] as const,
      ),
    )
    const choices = resolutions.flatMap((resolution) => {
      if (!("optionId" in resolution.command) || !resolution.label.trim())
        return []
      const optionId = resolution.command.optionId
      const option = questionOptions.get(optionId)
      const choice: Types.Mutable<AskPresentation["choices"][number]> = {
        optionId,
        label: resolution.label,
      }
      if (option?.description !== undefined)
        choice.description = option.description
      if (option?.recommended === true) choice.recommended = true
      return [choice]
    })
    const presented: Types.Mutable<AskPresentation> = {
      askedAt: ask.shownAt ?? ask.createdAt,
      question: presentation?.message || presentation?.title || "",
      choices: choices.length === resolutions.length ? choices : [],
      ownAnswer:
        question !== undefined &&
        payload.nativeInput !== true &&
        (questionTakesOwnWords(question) || questionTakesTypedText(question)),
    }
    if (presentation?.place !== undefined)
      presented.place = {
        placeId: presentation.place.placeId,
        computerId: presentation.place.computerId,
        question: presentation.place.message,
      }
    if (presentation?.request !== undefined)
      presented.request = presentation.request
    const location = question?.fields.find((field) => field.kind === "location")
    if (location !== undefined) presented.locationFieldId = location.id
    const config = question?.fields.find((field) => field.kind === "config")
    if (config?.kind === "config") {
      const outcome =
        ask.status !== "resolved"
          ? undefined
          : configDraftOutcomeOf(
              Option.getOrUndefined(decodeAskResponse(ask.responseJson ?? ""))
                ?.values?.[config.id],
            )
      const presentedConfig: Types.Mutable<
        NonNullable<AskPresentation["config"]>
      > = { fieldId: config.id, draft: config.draft }
      if (config.images !== undefined) presentedConfig.images = config.images
      if (config.group !== undefined) presentedConfig.group = config.group
      if (outcome !== undefined) presentedConfig.outcome = outcome
      presented.config = presentedConfig
    }
    if (
      question !== undefined &&
      payload.nativeInput !== true &&
      questionAskedAsForm(question)
    ) {
      const response =
        ask.status !== "resolved"
          ? undefined
          : Option.getOrUndefined(decodeAskResponse(ask.responseJson ?? ""))
      presented.choices = []
      presented.ownAnswer = false
      presented.fields = formFieldsOf({
        question,
        response,
        spaceId: ask.spaceId,
      })
      if (response?.outcome === "skipped") presented.skipped = true
    }
    if (ask.status === "expired")
      presented.expired = {
        message: expiredAskSentence({ createdAt: ask.createdAt, payload }),
      }
    if (ask.status === "resolved")
      presented.answer = givenAnswer({
        responseJson: ask.responseJson,
        question,
        optionIds: new Set(presented.choices.map((choice) => choice.optionId)),
      })
    const waitsOn = Schema.decodeUnknownOption(AskWaitsOnSchema)(payload)
    if (ask.status === "pending" && Option.isSome(waitsOn)) {
      const readiness = yield* computerReadiness(waitsOn.value.waitsOn)
      if (Option.isSome(readiness))
        presented.computerReadiness = readiness.value
    }
    if (viewer.kind === "context_identity" && ask.status !== "expired") {
      const answers = yield* readPersonAnswers({
        database: yield* SqliteGatewayDatabase,
        person: viewer,
        requestId: ask.interactionId,
      })
      const winner =
        ask.status === "pending"
          ? standingAnswer(answers)
          : Option.none<SentAnswer>()
      if (Option.isSome(winner)) {
        const answeredOn = yield* computerNamed(winner.value.answeredOn)
        presented.answerWaits = {
          message: answerWaitsSentence({
            answeredOn,
            holder: yield* holderNamed(winner.value),
          }),
          answer: givenAnswer({
            responseJson: JSON.stringify(winner.value.response),
            question,
            optionIds: new Set(
              presented.choices.map((choice) => choice.optionId),
            ),
          }),
        }
        if (answersOutrunBy(answers, winner.value).length > 0)
          presented.answerRefused = { message: answeredOnSentence(answeredOn) }
      } else {
        const refused = latestAnswerRefusal(answers)
        if (
          Option.isSome(refused) &&
          (ask.status === "pending" || refused.value.refusedAt >= ask.updatedAt)
        )
          presented.answerRefused = { message: refused.value.message }
      }
    }
    return presented
  })
}
const decodeSnapshot = Schema.decodeUnknownSync(SpaceThreadSnapshotSchema, {
  onExcessProperty: "error",
})

/** Membership standing in one exact Space: an active membership, an open
 * Space whose current policy does not require membership, or the owner of a
 * Space whose law is not yet admitted. Returns the membership
 * revision that fences the viewer, or null when the viewer has no standing. */
export function viewerStandingRevision(input: {
  readonly spaceId: string
  readonly principal: OwnerPrincipalRef
}) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const repository = yield* SpaceRepository
    const space = yield* db
      .select({
        spaceId: outerUserSpaces.id,
        ownerPrincipalKind: outerUserSpaces.ownerPrincipalKind,
        ownerPrincipalId: outerUserSpaces.ownerPrincipalId,
      })
      .from(outerUserSpaces)
      .where(eq(outerUserSpaces.id, input.spaceId))
      .get()
    if (!space) return null
    if (
      space.ownerPrincipalKind === input.principal.kind &&
      space.ownerPrincipalId === principalId(input.principal)
    )
      return 0
    const standing =
      input.principal.kind === "context_identity"
        ? yield* spaceStanding(yield* SqliteGatewayDatabase, {
            spaceId: space.spaceId,
            contextIdentityId: input.principal.contextIdentityId,
          })
        : null
    if (standing?.kind === "member") return standing.revision
    if (standing !== null) return 0
    const law = yield* repository
      .loadCurrentLaw(space.spaceId)
      .pipe(Effect.result)
    if (law._tag === "Failure") {
      if (law.failure.code === "not_found" || law.failure.code === "corrupt")
        return null
      return yield* Effect.fail(law.failure)
    }
    return law.success.membershipRequired ? null : 0
  })
}

function collectSubtree(
  node: SpaceMountProjectionNode,
  depth: number,
  into: Array<{ readonly spaceId: string; readonly depth: number }>,
) {
  into.push({ spaceId: node.spaceRef.spaceId, depth })
  for (const child of node.children) collectSubtree(child, depth + 1, into)
}

function findMountNode(
  node: SpaceMountProjectionNode,
  mountId: string,
): SpaceMountProjectionNode | null {
  if (node.mountRef.mountId === mountId) return node
  for (const child of node.children) {
    const found = findMountNode(child, mountId)
    if (found) return found
  }
  return null
}

function resolveScope(input: SpaceThreadProjectionInput) {
  return Effect.gen(function* () {
    const spaceRepository = yield* SpaceRepository
    if (input.scope.kind === "root") {
      const space = yield* spaceRepository
        .loadRootSpace(input.scope.rootRef.taskId)
        .pipe(
          Effect.mapError(
            (cause) =>
              new SpaceThreadProjectionError({
                code: "scope_unavailable",
                message: "The addressed root Task has no Space.",
                cause,
              }),
          ),
        )
      const revision = yield* viewerStandingRevision({
        spaceId: space.spaceId,
        principal: input.viewer,
      })
      if (revision === null) {
        return yield* Effect.fail(
          new SpaceThreadProjectionError({
            code: "unauthorized_scope",
            message: "The viewer has no standing in the root Task's Space.",
          }),
        )
      }
      const authorized: Array<ScopeSpace> = [
        { spaceId: space.spaceId, depth: 0 },
      ]
      const fence = revision
      return {
        scopeKey: `root:${input.scope.rootRef.taskId}`,
        spaces: authorized,
        scopeRootRef: input.scope.rootRef,
        exactRootRef: input.scope.rootRef,
        viewerFenceRevision: fence + 1,
        groupConversation: null,
      } satisfies ResolvedScope
    }
    if (
      input.viewer.kind !== "context_identity" ||
      !ownerPrincipalRefsEqual(input.viewer, input.scope.treeOwner)
    ) {
      return yield* Effect.fail(
        new SpaceThreadProjectionError({
          code: "unauthorized_scope",
          message:
            "A space thread is read by the authenticated owner of its viewer-relative tree.",
        }),
      )
    }
    if (input.scope.mountRef.mountId.startsWith("remote-space:")) {
      const remoteSpaceId = input.scope.mountRef.mountId.slice(
        "remote-space:".length,
      )
      const revision = yield* viewerStandingRevision({
        spaceId: remoteSpaceId,
        principal: input.viewer,
      })
      if (revision === null) {
        return yield* Effect.fail(
          new SpaceThreadProjectionError({
            code: "unauthorized_scope",
            message: "The viewer has no standing in the addressed space.",
          }),
        )
      }
      const defaultRoot = yield* defaultRootFor({
        spaceId: remoteSpaceId,
        viewer: input.viewer.contextIdentityId,
      }).pipe(
        Effect.mapError(
          (cause) =>
            new SpaceThreadProjectionError({
              code: "source_failed",
              message: "The scope's default root could not be read.",
              cause,
            }),
        ),
      )
      const scopeRootRef = Option.match(defaultRoot, {
        onNone: () => null,
        onSome: (root) => root.rootRef,
      })
      const groupConversation = Option.match(defaultRoot, {
        onNone: () => null,
        onSome: (root) =>
          isGroupConversation(root)
            ? { rootRef: root.rootRef, spaceId: remoteSpaceId }
            : null,
      })
      return {
        scopeKey: `space:${remoteSpaceId}`,
        spaces: [{ spaceId: remoteSpaceId, depth: 0 }],
        scopeRootRef,
        exactRootRef: null,
        viewerFenceRevision: revision + 1,
        groupConversation,
      } satisfies ResolvedScope
    }
    const mounts = yield* SpaceMountRepository
    const root = yield* mounts
      .loadPersonalRoot(input.viewer.contextIdentityId)
      .pipe(
        Effect.mapError(
          (cause) =>
            new SpaceThreadProjectionError({
              code: "scope_unavailable",
              message: "The viewer has no persisted Main space.",
              cause,
            }),
        ),
      )
    const tree = yield* mounts.listViewerMounts(input.viewer).pipe(
      Effect.flatMap((records) =>
        projectPersonalRootTree(root.rootRef, records),
      ),
      Effect.mapError(
        (cause) =>
          new SpaceThreadProjectionError({
            code: "scope_unavailable",
            message: "The viewer-relative mount tree could not be projected.",
            cause,
          }),
      ),
    )
    const node = findMountNode(tree.root, input.scope.mountRef.mountId)
    if (!node || node.mountRef.revision !== input.scope.mountRef.revision) {
      return yield* Effect.fail(
        new SpaceThreadProjectionError({
          code: "scope_unavailable",
          message:
            "The addressed mount is missing, foreign, or at another revision in the viewer's tree.",
        }),
      )
    }
    const subtree: Array<{ readonly spaceId: string; readonly depth: number }> =
      []
    collectSubtree(node, 0, subtree)
    const authorized: Array<ScopeSpace> = []
    let fence = 0
    const seen = new Set<string>()
    for (const candidate of subtree) {
      if (seen.has(candidate.spaceId)) continue
      seen.add(candidate.spaceId)
      const revision = yield* viewerStandingRevision({
        spaceId: candidate.spaceId,
        principal: input.viewer,
      })
      if (revision === null) continue
      fence = Math.max(fence, revision)
      authorized.push(candidate)
    }
    const own = authorized.find((candidate) => candidate.depth === 0)
    if (!own) {
      return yield* Effect.fail(
        new SpaceThreadProjectionError({
          code: "unauthorized_scope",
          message: "The viewer has no standing in the addressed space.",
        }),
      )
    }
    const isMain = node.mountRef.mountId === root.rootRef.rootMountRef.mountId
    const defaultRoot = yield* defaultRootFor({
      spaceId: own.spaceId,
      viewer: input.viewer.contextIdentityId,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new SpaceThreadProjectionError({
            code: "source_failed",
            message: "The scope's default root could not be read.",
            cause,
          }),
      ),
    )
    const scopeRootRef = Option.match(defaultRoot, {
      onNone: () => null,
      onSome: (root) => root.rootRef,
    })
    const groupConversation = Option.match(defaultRoot, {
      onNone: () => null,
      onSome: (root) =>
        isGroupConversation(root)
          ? { rootRef: root.rootRef, spaceId: own.spaceId }
          : null,
    })
    return {
      scopeKey: isMain ? `main:${own.spaceId}` : `space:${own.spaceId}`,
      spaces: authorized,
      scopeRootRef,
      exactRootRef: null,
      viewerFenceRevision: fence + 1,
      groupConversation,
    } satisfies ResolvedScope
  })
}

function ownEvidenceAnchors(
  task: TaskRecord,
  refs: ReadonlyArray<TaskEvidenceRef>,
) {
  const seen = new Set<string>()
  const anchors: Array<TaskEvidenceRef> = []
  for (const ref of refs) {
    if (ref.taskId !== task.taskId) continue
    const key = `${ref.kind}:${ref.evidenceId}`
    if (seen.has(key)) continue
    seen.add(key)
    anchors.push(ref)
  }
  return anchors
}

function attemptEvidenceRefs(attempt: TaskAttemptRef | undefined) {
  return attempt === undefined
    ? []
    : [
        ...(attempt.settlement?.evidenceRefs ?? []),
        ...(attempt.output?.evidenceRefs ?? []),
        ...attempt.evidenceRefs,
      ]
}

function rowEvidenceAnchors(
  task: TaskRecord,
  rowRefs: ReadonlyArray<TaskEvidenceRef>,
) {
  const own = ownEvidenceAnchors(task, rowRefs)
  if (own.length > 0) return own
  const [first] = ownEvidenceAnchors(task, [
    ...(task.settlement?.evidenceRefs ?? []),
    ...taskRecordResultEvidenceRefs(task),
    ...taskRecordEvidenceRefs(task),
  ])
  return first === undefined ? [] : [first]
}

function taskRowEvidenceAnchors(task: TaskRecord) {
  return rowEvidenceAnchors(
    task,
    isTerminal(task)
      ? [
          ...(task.settlement?.evidenceRefs ?? []),
          ...taskRecordResultEvidenceRefs(task),
        ]
      : attemptEvidenceRefs(latestOwnAttempt(task)),
  )
}

function askRowEvidenceAnchors(task: TaskRecord, attemptId: string | null) {
  return rowEvidenceAnchors(
    task,
    attemptEvidenceRefs(
      attemptId === null
        ? undefined
        : task.attempts.find((attempt) => attempt.attemptId === attemptId),
    ),
  )
}

function taskTurnId(task: TaskRecord) {
  return Effect.gen(function* () {
    const restored = restoredConversationOf(task.metadata)?.turns[0]?.turnId
    if (restored !== undefined) return restored
    const first = yield* readFirstTurnIds({
      database: yield* SqliteGatewayDatabase,
      tasks: [{ spaceId: task.identity.spaceId, taskId: task.taskId }],
    })
    return first.get(task.taskId) ?? `${task.taskId}:origin`
  })
}

function isTerminal(task: TaskRecord) {
  return (
    task.settlement !== null &&
    task.settlement.lifecycle === "terminal" &&
    task.settlement.terminalOutcome !== null
  )
}

export const spaceThreadProjectionLayer = Layer.effect(
  SpaceThreadProjectionService,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const crypto = yield* Crypto.Crypto
    const spaceRepository = yield* SpaceRepository
    const mounts = yield* SpaceMountRepository
    const tasks = yield* OuterTaskRepository
    const taskQueries = yield* TaskQueryService
    const conversations = yield* ConversationReader
    const addresses = yield* AdmissionReceiptRepository
    const rulesStore = yield* SpaceRulesStore
    const shortIds = yield* makeTaskShortIds
    const accountSettingsContext =
      yield* Effect.context<
        Effect.Services<ReturnType<typeof readPersonalAttentionPreferences>>
      >()

    const conversationTails = new Map<
      string,
      {
        readonly cursor: string
        readonly cursorPosition: number | undefined
        readonly speech?: {
          readonly communicationId: string
          readonly admittedAt: string
        }
        readonly messageAttempts: ReadonlyArray<string>
      }
    >()

    const recordsOf = (taskIds: ReadonlyArray<string>) =>
      loadRecords(database, taskIds).pipe(
        Effect.map((loaded) => loaded.map(({ task }) => task)),
      )
    const statusesOf = (records: ReadonlyArray<TaskRecord>) =>
      Effect.gen(function* () {
        const statuses = new Map<string, TaskStatus>()
        if (records.length === 0) return statuses
        const reads = yield* taskProgressReadsOf({
          database,
          rows: yield* readProgressRows({ database, tasks: records }),
        })
        for (const task of records)
          statuses.set(
            task.taskId,
            (yield* deriveStoredTaskStatus({ database, task, reads })).status,
          )
        return statuses
      })
    const effectiveStatusesOf = (records: ReadonlyArray<TaskRecord>) =>
      Effect.gen(function* () {
        const { latestByHead } = yield* resolveContinuationChains({
          database,
          headIds: records.map((task) => task.taskId),
        })
        const knownIds = new Set(records.map((task) => task.taskId))
        const missingLatest = [
          ...new Set(
            [...latestByHead.values()]
              .map((row) => row.taskId)
              .filter((taskId) => !knownIds.has(taskId)),
          ),
        ]
        const latestRecords =
          missingLatest.length === 0 ? [] : yield* recordsOf(missingLatest)
        const statuses = yield* statusesOf([...records, ...latestRecords])
        return new Map(
          records.flatMap((task) => {
            const effectiveId =
              latestByHead.get(task.taskId)?.taskId ?? task.taskId
            const status = statuses.get(effectiveId)
            return status === undefined ? [] : [[task.taskId, status] as const]
          }),
        )
      })
    const startedFactsOf = (
      records: ReadonlyArray<TaskRecord>,
      ownSpaceId: string,
    ) =>
      Effect.gen(function* () {
        const statuses = yield* effectiveStatusesOf(records)
        const among = spacesOnce(shortIds)
        const facts: Array<SpaceThreadTaskFacts> = []
        for (const task of records) {
          const spaceId = task.identity.spaceId
          const name = yield* shortIds.nameOf({
            task: { taskId: task.taskId, title: task.title },
            spaceId,
            among: yield* among(spaceId),
          })
          const startedFrom = task.lineage?.find(
            (edge) =>
              edge.relation === "started_from" &&
              edge.rootRef.taskId !== task.rootRef.taskId,
          )
          const status = statuses.get(task.taskId)
          const fact: Types.Mutable<SpaceThreadTaskFacts> = {
            taskId: task.taskId,
            shortId: name.shortId,
            createdAt: task.createdAt,
            childOfRoot:
              task.lineage?.some(
                (edge) =>
                  edge.relation === "parent" &&
                  edge.rootRef.taskId === task.rootRef.taskId &&
                  edge.taskRef.taskId === task.rootRef.taskId,
              ) === true,
          }
          if (task.title !== undefined) fact.title = task.title
          if (startedFrom !== undefined) fact.startedFrom = startedFrom.rootRef
          if (isCallTask(task)) fact.call = true
          if (status !== undefined) fact.status = status
          if (spaceId !== ownSpaceId) fact.spaceId = spaceId
          facts.push(fact)
        }
        return facts
      })

    const project: SpaceThreadProjectionApi["project"] = (input) =>
      Effect.gen(function* () {
        const { db } = database
        const scope = yield* resolveScope(input)
        const spaceIds = scope.spaces.map(({ spaceId }) => spaceId)
        const depthBySpace = new Map(
          scope.spaces.map(({ spaceId, depth }) => [spaceId, depth]),
        )
        const heads = yield* db
          .select({ rootId: taskRows.rootId })
          .from(taskRows)
          .where(
            scope.exactRootRef
              ? rootRowWhere(scope.exactRootRef.taskId)
              : and(isRootRow, inArray(taskRows.spaceId, spaceIds)),
          )
          .all()
        const rootIds = [...new Set(heads.map(({ rootId }) => rootId))]
        const assemble = (taskRecords: ReadonlyArray<TaskRecord>) =>
          Effect.gen(function* () {
            const holes: Array<VoiceHoleInput> = []
            const rows: Array<VoiceRowInput> = []
            const cursors = new Map<string, SpaceThreadCursor>()
            const taskIds = taskRecords.map(({ taskId }) => taskId)
            const spaceByTask = new Map(
              taskIds.length === 0
                ? []
                : (yield* db
                    .select({
                      taskId: taskRows.taskId,
                      spaceId: taskRows.spaceId,
                    })
                    .from(taskRows)
                    .where(inArray(taskRows.taskId, taskIds))
                    .all()).map(({ taskId, spaceId }) => [taskId, spaceId]),
            )
            const taskSpaceId = (task: TaskRecord) =>
              spaceByTask.get(task.taskId) ?? ""
            const speechByTask = new Map<
              string,
              { readonly communicationId: string; readonly admittedAt: string }
            >()
            const reportedTaskIds = new Set<string>()
            const conversationSpaces = [...new Set(spaceByTask.values())]
            const headTargets = taskIds.flatMap((taskId) => {
              const spaceId = spaceByTask.get(taskId)
              return spaceId === undefined ? [] : [{ spaceId, taskId }]
            })
            const headRows =
              headTargets.length === 0
                ? []
                : yield* db.all<{
                    readonly taskId: string
                    readonly recordId: string
                    readonly position: number
                  }>(sql`select
                    json_extract(req.value, '$.taskId') as "taskId",
                    ${outerRecords.recordId} as "recordId",
                    ${outerRecords.position} as "position"
                  from json_each(${JSON.stringify(headTargets)}) as req
                  join ${outerRecords} on ${outerRecords}.rowid = (
                    select r.rowid
                    from ${outerRecords} as r indexed by ${sql.identifier(RECORD_FAMILY_SUBJECT_POSITION_INDEX)}
                    where r.scope_kind = 'space'
                      and r.scope_identity_id = json_extract(req.value, '$.spaceId')
                      and r.record_family = 'conversation'
                      and r.record_ref = json_extract(req.value, '$.taskId')
                      and r.state <> 'set_aside'
                    order by r.position desc, r.rowid desc
                    limit 1
                  )`)
            const conversationHeads = new Map(
              headRows.map((row) => [row.taskId, row.recordId] as const),
            )
            const conversationHeadPositions = new Map(
              headRows.map((row) => [row.taskId, row.position] as const),
            )
            const unread = taskIds.filter((taskId) => {
              const head = conversationHeads.get(taskId)
              return (
                head !== undefined &&
                head !== conversationTails.get(taskId)?.cursor
              )
            })
            const speaking = new Set(
              unread.length === 0
                ? []
                : (yield* db
                    .selectDistinct({
                      taskId: outerRecords.recordRef,
                      spaceId: outerRecords.scopeIdentityId,
                    })
                    .from(outerRecords)
                    .where(
                      and(
                        eq(outerRecords.scopeKind, "space"),
                        inArray(
                          outerRecords.scopeIdentityId,
                          conversationSpaces,
                        ),
                        eq(outerRecords.recordFamily, "conversation"),
                        inArray(outerRecords.recordSchemaVersion, [
                          ...messageSentKind.recordSchemaVersions,
                        ]),
                        inArray(outerRecords.recordRef, unread),
                        recordTakesEffect,
                      ),
                    )
                    .all()).flatMap(({ taskId, spaceId }) =>
                    spaceByTask.get(taskId) === spaceId ? [taskId] : [],
                  ),
            )
            const tailCursors = unread.flatMap((taskId) => {
              const cursor = conversationTails.get(taskId)?.cursor
              return cursor === undefined ? [] : [cursor]
            })
            const cursorPositions = new Map(
              tailCursors.length === 0
                ? []
                : (yield* db
                    .select({
                      recordId: outerRecords.recordId,
                      position: outerRecords.position,
                    })
                    .from(outerRecords)
                    .where(inArray(outerRecords.recordId, tailCursors))
                    .all()).map((row) => [row.recordId, row.position]),
            )
            for (const task of taskRecords) {
              const kept = conversationTails.get(task.taskId)
              const tail =
                kept !== undefined &&
                cursorPositions.get(kept.cursor) !== kept.cursorPosition
                  ? undefined
                  : kept
              let speech = tail?.speech
              const messageAttempts = new Set(tail?.messageAttempts)
              const head = conversationHeads.get(task.taskId)
              const read =
                head === undefined || head === tail?.cursor
                  ? { cursor: tail?.cursor, messages: [] }
                  : speaking.has(task.taskId)
                    ? yield* conversations.messageTail(
                        tail === undefined
                          ? { taskId: task.taskId }
                          : { taskId: task.taskId, afterEntryId: tail.cursor },
                      )
                    : { cursor: head, messages: [] }
              const cursor = read.cursor
              for (const item of read.messages) {
                speech = {
                  communicationId: item.entry.entryId,
                  admittedAt: item.entry.authoredAt,
                }
                messageAttempts.add(item.value.attemptId)
              }
              if (speech !== undefined) speechByTask.set(task.taskId, speech)
              for (const attempt of task.attempts)
                if (messageAttempts.has(attempt.attemptId))
                  for (const dependency of attempt.dependencyResults ?? [])
                    reportedTaskIds.add(dependency.taskId)
              if (cursor === undefined) continue
              if (conversationTails.size >= CONVERSATION_TAIL_LIMIT)
                conversationTails.clear()
              conversationTails.set(task.taskId, {
                cursor,
                cursorPosition:
                  cursor === head
                    ? conversationHeadPositions.get(task.taskId)
                    : cursorPositions.get(cursor),
                ...(speech === undefined ? {} : { speech }),
                messageAttempts: [...messageAttempts],
              })
            }
            const addressRows =
              taskIds.length === 0
                ? []
                : yield* db
                    .select({
                      taskId: outerAuthoringAddresses.taskId,
                      turnId: outerAuthoringAddresses.turnId,
                      authoringAddressId:
                        outerAuthoringAddresses.authoringAddressId,
                    })
                    .from(outerAuthoringAddresses)
                    .where(inArray(outerAuthoringAddresses.taskId, taskIds))
                    .orderBy(
                      asc(outerAuthoringAddresses.createdAt),
                      asc(outerAuthoringAddresses.authoringAddressId),
                    )
                    .all()
            const addressByTask = new Map<string, string>()
            const addressedTurns = new Set<string>()
            const tasksWithTwoAddressesOnOneTurn = new Set<string>()
            for (const addressRow of addressRows) {
              const turn = JSON.stringify([
                addressRow.taskId,
                addressRow.turnId,
              ])
              if (addressedTurns.has(turn))
                tasksWithTwoAddressesOnOneTurn.add(addressRow.taskId)
              addressedTurns.add(turn)
              addressByTask.set(
                addressRow.taskId,
                addressRow.authoringAddressId,
              )
            }
            const latestAddressByTask = new Map(addressByTask)
            for (const taskId of tasksWithTwoAddressesOnOneTurn) {
              addressByTask.delete(taskId)
              holes.push({
                kind: "source_unavailable",
                sourceRef: `authoring-address:${taskId}`,
              })
            }
            const receiptRows =
              taskIds.length === 0
                ? []
                : yield* db
                    .select({
                      receiptId: outerAdmissionReceipts.receiptId,
                      taskId: outerAdmissionReceipts.taskId,
                      dedicatedTaskId: outerAdmissionReceipts.dedicatedTaskId,
                      sourceAddressId: outerAdmissionReceipts.sourceAddressId,
                    })
                    .from(outerAdmissionReceipts)
                    .where(
                      or(
                        inArray(outerAdmissionReceipts.taskId, taskIds),
                        inArray(
                          outerAdmissionReceipts.dedicatedTaskId,
                          taskIds,
                        ),
                      ),
                    )
                    .all()
            const admissionReceiptByTask = new Map<string, string>()
            for (const row of receiptRows) {
              if (row.dedicatedTaskId) {
                admissionReceiptByTask.set(row.dedicatedTaskId, row.receiptId)
                if (
                  row.sourceAddressId &&
                  !addressByTask.has(row.dedicatedTaskId)
                )
                  addressByTask.set(row.dedicatedTaskId, row.sourceAddressId)
              }
              if (row.taskId && !admissionReceiptByTask.has(row.taskId))
                admissionReceiptByTask.set(row.taskId, row.receiptId)
            }

            const recordById = new Map(
              taskRecords.map((task) => [task.taskId, task] as const),
            )
            const loadedReturnAddressOf = (task: TaskRecord) =>
              loadReturnAddressForTask(task.taskId).pipe(
                Effect.map((found) =>
                  found === null
                    ? null
                    : {
                        authoringAddressId:
                          found.address.addressRef.authoringAddressId,
                        relation: found.relation,
                      },
                ),
              )
            const returnAddressOf = (task: TaskRecord) =>
              Effect.gen(function* () {
                const visited = new Set<string>()
                let current = task
                while (!visited.has(current.taskId)) {
                  visited.add(current.taskId)
                  const destination = current.returnTo
                  if (destination === undefined) {
                    const authoringAddressId = latestAddressByTask.get(
                      current.taskId,
                    )
                    return authoringAddressId === undefined
                      ? null
                      : {
                          authoringAddressId,
                          relation:
                            current === task
                              ? ("authored" as const)
                              : ("delegated" as const),
                        }
                  }
                  const target = recordById.get(destination.taskId)
                  if (target === undefined)
                    return yield* loadedReturnAddressOf(task)
                  if (target.rootRef.taskId !== destination.rootRef.taskId)
                    return null
                  current = target
                }
                return yield* loadedReturnAddressOf(task)
              })
            const progressReads = yield* taskProgressReadsOf({
              database,
              rows: yield* readProgressRows({ database, tasks: taskRecords }),
            })
            const firstTurns = yield* readFirstTurnIds({
              database,
              tasks: taskRecords
                .filter(
                  (task) =>
                    restoredConversationOf(task.metadata)?.turns[0] ===
                    undefined,
                )
                .map((task) => ({
                  spaceId: task.identity.spaceId,
                  taskId: task.taskId,
                })),
            })
            for (const task of taskRecords) {
              const depth = depthBySpace.get(taskSpaceId(task))
              if (depth === undefined) {
                holes.push({
                  kind: "inaccessible_history",
                  rootRef: task.rootRef,
                })
                continue
              }
              const [firstAnchor, ...restAnchors] = taskRowEvidenceAnchors(task)
              if (!firstAnchor) {
                holes.push({
                  kind: "source_unavailable",
                  sourceRef: `evidence:${task.taskId}`,
                })
                continue
              }
              const terminal = isTerminal(task)
              const address = yield* returnAddressOf(task)
              const speech = speechByTask.get(task.taskId)
              const authoringAddressId =
                address?.authoringAddressId ??
                addressByTask.get(task.taskId) ??
                null
              const reply: VoiceRowInput["reply"] =
                speech !== undefined && authoringAddressId !== null
                  ? {
                      kind: "admitted",
                      communicationId: speech.communicationId,
                    }
                  : address?.relation === "authored"
                    ? { kind: "pending" }
                    : { kind: "none" }
              const receiptId = admissionReceiptByTask.get(task.taskId) ?? null
              const rowId = settlementThreadRowId(task.taskId)
              const settledAt = terminal
                ? (task.settlement?.recordedAt ?? null)
                : null
              const row: VoiceRowInput = {
                rowId,
                classification: terminal ? "settlement" : "activity",
                scopeRow: scope.scopeRootRef?.taskId === task.rootRef.taskId,
                reported: reportedTaskIds.has(task.taskId),
                space: { spaceId: taskSpaceId(task) },
                rootRef: task.rootRef,
                taskRef: { kind: "task", taskId: task.taskId },
                turnId:
                  restoredConversationOf(task.metadata)?.turns[0]?.turnId ??
                  firstTurns.get(task.taskId) ??
                  `${task.taskId}:origin`,
                evidenceRefs: [firstAnchor, ...restAnchors],
                receiptRef: receiptId
                  ? {
                      kind: "admission_receipt",
                      receiptId,
                    }
                  : null,
                authoringAddressRef: authoringAddressId
                  ? {
                      kind: "authoring_address",
                      authoringAddressId,
                    }
                  : null,
                askLineage: null,
                originKind: task.origin.kind,
                taskStatus: (yield* deriveStoredTaskStatus({
                  database,
                  task,
                  reads: progressReads,
                })).status,
                settledAt,
                addresseeKind: "scope",
                reply,
              }
              rows.push(row)
              cursors.set(
                rowId,
                voiceCursorFor({ at: settledAt ?? task.updatedAt, rowId }),
              )
            }

            const taskById = new Map(
              taskRecords.map((task) => [task.taskId, task]),
            )
            const admittedReturns =
              taskIds.length === 0
                ? []
                : yield* db
                    .select()
                    .from(outerTaskReturns)
                    .where(inArray(outerTaskReturns.taskId, taskIds))
                    .orderBy(
                      asc(outerTaskReturns.admittedAt),
                      asc(outerTaskReturns.entryId),
                    )
                    .all()
            const remoteReturns = new Map<
              string,
              {
                readonly row: typeof outerTaskReturns.$inferSelect
                readonly returned: AdmittedTaskReturn
              }
            >()
            for (const row of admittedReturns) {
              if (taskById.has(row.sourceTaskId)) continue
              const returned = yield* decodeAdmittedTaskReturn(row.valueJson)
              const previous = remoteReturns.get(row.sourceTaskId)
              if (
                previous === undefined ||
                returned.settlement.sequence >=
                  previous.returned.settlement.sequence
              )
                remoteReturns.set(row.sourceTaskId, { row, returned })
            }
            for (const { row, returned } of remoteReturns.values()) {
              const requester = taskById.get(row.taskId)
              const outcome = returned.settlement.terminalOutcome?.kind
              if (requester === undefined || outcome === undefined) continue
              const rowId = settlementThreadRowId(returned.sourceTaskId)
              rows.push({
                rowId,
                classification: "settlement",
                scopeRow: false,
                reported: reportedTaskIds.has(returned.sourceTaskId),
                space: { spaceId: taskSpaceId(requester) },
                rootRef: requester.rootRef,
                taskRef: { kind: "task", taskId: requester.taskId },
                returnedFrom: { kind: "task", taskId: returned.sourceTaskId },
                turnId:
                  restoredConversationOf(requester.metadata)?.turns[0]
                    ?.turnId ??
                  firstTurns.get(requester.taskId) ??
                  (yield* taskTurnId(requester)),
                evidenceRefs: [
                  journalEntryEvidenceRef({
                    taskId: requester.taskId,
                    entryId: row.entryId,
                  }),
                ],
                receiptRef: null,
                authoringAddressRef: null,
                askLineage: null,
                originKind: "system",
                taskStatus: outcome === "succeeded" ? "settled" : outcome,
                settledAt: row.admittedAt,
                addresseeKind: "scope",
                reply: { kind: "none" },
              })
              cursors.set(rowId, voiceCursorFor({ at: row.admittedAt, rowId }))
            }

            // Unresolved and recently answered asks addressed to the viewer: the
            // addressee kind and the addressee set are read from the admitted record.
            const askRows =
              rootIds.length === 0
                ? []
                : [
                    ...(yield* db
                      .select()
                      .from(outerRequestTaskProjection)
                      .where(
                        and(
                          inArray(outerRequestTaskProjection.rootId, rootIds),
                          eq(outerRequestTaskProjection.status, "pending"),
                          isNull(outerRequestTaskProjection.heldByTaskId),
                        ),
                      )
                      .all()),
                    ...(yield* db
                      .select()
                      .from(outerRequestTaskProjection)
                      .where(
                        and(
                          inArray(outerRequestTaskProjection.rootId, rootIds),
                          answeredOrExpiredRequests,
                          isNull(outerRequestTaskProjection.heldByTaskId),
                        ),
                      )
                      .orderBy(desc(outerRequestTaskProjection.updatedAt))
                      .limit(ANSWERED_ASK_ROWS)
                      .all()),
                  ]
            const familyPreferences = new Map<
              "interaction" | "approval" | "question",
              { readonly watch: boolean; readonly muted: boolean } | null
            >()
            const preferencesFor = (
              family: "interaction" | "approval" | "question",
            ) =>
              Effect.gen(function* () {
                const cached = familyPreferences.get(family)
                if (cached !== undefined) return cached
                const loaded =
                  input.viewer.kind === "context_identity"
                    ? yield* readPersonalAttentionPreferences({
                        viewer: input.viewer,
                        recordFamily: family,
                      }).pipe(
                        Effect.provide(accountSettingsContext),
                        Effect.map((preferences) =>
                          preferences
                            ? {
                                watch: preferences.watch,
                                muted: preferences.muted,
                              }
                            : null,
                        ),
                        Effect.catchIf(
                          (cause) => cause instanceof PersonalAttentionRefusal,
                          () => Effect.succeed(null),
                        ),
                      )
                    : null
                familyPreferences.set(family, loaded)
                return loaded
              })
            const startedHereAsks =
              rootIds.length === 0
                ? []
                : [
                    ...(yield* db
                      .select()
                      .from(outerRequestTaskProjection)
                      .where(
                        and(
                          notInArray(
                            outerRequestTaskProjection.rootId,
                            rootIds,
                          ),
                          eq(outerRequestTaskProjection.status, "pending"),
                          isNull(outerRequestTaskProjection.heldByTaskId),
                        ),
                      )
                      .all()),
                    ...(yield* db
                      .select()
                      .from(outerRequestTaskProjection)
                      .where(
                        and(
                          notInArray(
                            outerRequestTaskProjection.rootId,
                            rootIds,
                          ),
                          answeredOrExpiredRequests,
                          isNull(outerRequestTaskProjection.heldByTaskId),
                        ),
                      )
                      .orderBy(desc(outerRequestTaskProjection.updatedAt))
                      .limit(ANSWERED_ASK_ROWS)
                      .all()),
                  ]
            const heldTaskOf = (taskId: string) => {
              const held = taskById.get(taskId)
              return held === undefined
                ? tasks.getTask(taskId)
                : Effect.succeed(Option.some(held))
            }
            const askedInOf = (task: TaskRecord) =>
              askedInRootId({ task, taskOf: heldTaskOf })
            const sentToThisRoot = (task: TaskRecord) =>
              scope.exactRootRef?.taskId === task.rootRef.taskId
                ? startedElsewhereTaskId({ task, taskOf: heldTaskOf }).pipe(
                    Effect.map((sent) => sent === task.rootRef.taskId),
                  )
                : Effect.succeed(false)
            const askedInSpaceId = (rootId: string, fallback: string) => {
              const root = taskById.get(rootId)
              return root === undefined ? fallback : taskSpaceId(root)
            }
            const shownAsks: Array<{
              readonly ask: (typeof askRows)[number]
              readonly task: TaskRecord
              readonly spaceId: string
            }> = []
            for (const ask of askRows) {
              const task = taskById.get(ask.taskId)
              if (!task) continue
              if (!depthBySpace.has(taskSpaceId(task))) continue
              if (yield* sentToThisRoot(task)) {
                shownAsks.push({ ask, task, spaceId: taskSpaceId(task) })
                continue
              }
              const askedIn = yield* askedInOf(task)
              if (!rootIds.includes(askedIn)) continue
              shownAsks.push({
                ask,
                task,
                spaceId: askedInSpaceId(askedIn, taskSpaceId(task)),
              })
            }
            for (const ask of startedHereAsks) {
              const found = yield* tasks.getTask(ask.taskId)
              if (Option.isNone(found)) continue
              const askedIn = yield* askedInOf(found.value)
              if (!rootIds.includes(askedIn)) continue
              if (
                (yield* viewerStandingRevision({
                  spaceId: ask.spaceId,
                  principal: input.viewer,
                })) === null
              )
                continue
              shownAsks.push({
                ask,
                task: found.value,
                spaceId: askedInSpaceId(askedIn, ask.spaceId),
              })
            }
            const watchedRowIds: Array<string> = []
            const mutedRowIds: Array<string> = []
            for (const { ask, task, spaceId } of shownAsks) {
              const addressing = decodeAddressing(ask.addressingJson)
              const addressed =
                input.viewer.kind === "context_identity" &&
                addressing.addressees.some((addressee) =>
                  ownerPrincipalRefsEqual(addressee.principal, input.viewer),
                )
              if (!addressed) continue
              const [firstAnchor, ...restAnchors] = askRowEvidenceAnchors(
                task,
                ask.attemptId,
              )
              if (!firstAnchor) {
                holes.push({
                  kind: "source_unavailable",
                  sourceRef: `evidence:${task.taskId}`,
                })
                continue
              }
              const family = personalInteractionRecordFamily(ask.kind)
              const preferences = yield* preferencesFor(family)
              const rowId = askVoiceRowId(ask.interactionId)
              const row: VoiceRowInput = {
                rowId,
                classification: askClassification(ask.status),
                scopeRow: scope.scopeRootRef?.taskId === task.rootRef.taskId,
                reported: false,
                space: { spaceId },
                rootRef: task.rootRef,
                taskRef: { kind: "task", taskId: task.taskId },
                turnId:
                  restoredConversationOf(task.metadata)?.turns[0]?.turnId ??
                  firstTurns.get(task.taskId) ??
                  (yield* taskTurnId(task)),
                evidenceRefs: [firstAnchor, ...restAnchors],
                receiptRef: null,
                authoringAddressRef: null,
                askLineage: {
                  interactionRequestId: ask.interactionId,
                  requestTaskId: ask.requestTaskId,
                  rootRef: task.rootRef,
                  taskRef: { kind: "task", taskId: task.taskId },
                  evidenceRefs: [firstAnchor, ...restAnchors],
                  ...(yield* askPresentation(ask, input.viewer)),
                },
                originKind: task.origin.kind,
                taskStatus: (yield* deriveStoredTaskStatus({
                  database,
                  task,
                  reads: progressReads,
                })).status,
                settledAt: null,
                addresseeKind: "person",
                reply: { kind: "none" },
              }
              if (row.classification === "ask" && preferences?.watch)
                watchedRowIds.push(row.rowId)
              if (row.classification === "ask" && preferences?.muted)
                mutedRowIds.push(row.rowId)
              rows.push(row)
              cursors.set(
                rowId,
                voiceCursorFor({ at: ask.shownAt ?? ask.createdAt, rowId }),
              )
            }

            const peerAsksWith = (shown: SQL | undefined) =>
              db
                .select({ view: outerRequestTaskProjection })
                .from(outerRequestTaskProjection)
                .leftJoin(
                  taskRows,
                  and(
                    eq(taskRows.taskId, outerRequestTaskProjection.rootId),
                    isRootRow,
                  ),
                )
                .where(
                  and(
                    inArray(outerRequestTaskProjection.spaceId, spaceIds),
                    shown,
                    isNull(outerRequestTaskProjection.heldByTaskId),
                    isNull(taskRows.taskId),
                  ),
                )
                .orderBy(desc(outerRequestTaskProjection.updatedAt))
            const peerAsks =
              scope.exactRootRef !== null || spaceIds.length === 0
                ? []
                : [
                    ...(yield* peerAsksWith(
                      eq(outerRequestTaskProjection.status, "pending"),
                    ).all()),
                    ...(yield* peerAsksWith(answeredOrExpiredRequests)
                      .limit(ANSWERED_ASK_ROWS)
                      .all()),
                  ]
            for (const { view: ask } of peerAsks) {
              const addressing = decodeAddressing(ask.addressingJson)
              if (
                input.viewer.kind !== "context_identity" ||
                !addressing.addressees.some((addressee) =>
                  ownerPrincipalRefsEqual(addressee.principal, input.viewer),
                )
              )
                continue
              const requested = yield* readJournalEntries({
                database,
                scope: journalSpaceScope(ask.spaceId),
                groups: [taskRequestedKind.group],
                subject: ask.requestTaskId,
                recordSchemaVersions: taskRequestedKind.recordSchemaVersions,
              })
              const entry = requested.find(
                (candidate) => candidate.kind === taskRequestedKind.kind,
              )
              if (entry === undefined) {
                holes.push({
                  kind: "source_unavailable",
                  sourceRef: `request:${ask.requestTaskId}`,
                })
                continue
              }
              const taskRef = {
                kind: "task",
                taskId: ask.requestTaskId,
              } as const
              const rootRef = {
                kind: "task",
                taskId: ask.rootId,
              } as const
              const evidenceRef = journalEntryEvidenceRef({
                taskId: ask.requestTaskId,
                entryId: entry.entryId,
              })
              const preferences = yield* preferencesFor(
                personalInteractionRecordFamily(ask.kind),
              )
              const rowId = askVoiceRowId(ask.interactionId)
              const row: VoiceRowInput = {
                rowId,
                classification: askClassification(ask.status),
                scopeRow: false,
                reported: false,
                space: { spaceId: ask.spaceId },
                rootRef,
                taskRef,
                turnId: `${ask.requestTaskId}:origin`,
                evidenceRefs: [evidenceRef],
                receiptRef: null,
                authoringAddressRef: null,
                askLineage: {
                  interactionRequestId: ask.interactionId,
                  requestTaskId: ask.requestTaskId,
                  rootRef,
                  taskRef,
                  evidenceRefs: [evidenceRef],
                  ...(yield* askPresentation(ask, input.viewer)),
                },
                originKind: "system",
                taskStatus: "waiting",
                settledAt: null,
                addresseeKind: "person",
                reply: { kind: "none" },
              }
              if (row.classification === "ask" && preferences?.watch)
                watchedRowIds.push(row.rowId)
              if (row.classification === "ask" && preferences?.muted)
                mutedRowIds.push(row.rowId)
              rows.push(row)
              cursors.set(
                rowId,
                voiceCursorFor({ at: ask.shownAt ?? ask.createdAt, rowId }),
              )
            }

            return {
              holes,
              rows,
              cursors,
              taskRecords,
              remoteReturns,
              reportedTaskIds,
              taskSpaceId,
              watchedRowIds,
              mutedRowIds,
            }
          })
        const ownSpaceId =
          scope.spaces.find(({ depth }) => depth === 0)?.spaceId ?? ""
        const scopeRootId = scope.scopeRootRef?.taskId ?? null
        const askTaskIds =
          rootIds.length === 0
            ? Effect.succeed(new Array<string>())
            : Effect.all([
                db
                  .selectDistinct({
                    taskId: outerRequestTaskProjection.taskId,
                  })
                  .from(outerRequestTaskProjection)
                  .where(
                    and(
                      inArray(outerRequestTaskProjection.rootId, rootIds),
                      eq(outerRequestTaskProjection.status, "pending"),
                      isNull(outerRequestTaskProjection.heldByTaskId),
                    ),
                  )
                  .all(),
                db
                  .select({ taskId: outerRequestTaskProjection.taskId })
                  .from(outerRequestTaskProjection)
                  .where(
                    and(
                      inArray(outerRequestTaskProjection.rootId, rootIds),
                      answeredOrExpiredRequests,
                      isNull(outerRequestTaskProjection.heldByTaskId),
                    ),
                  )
                  .orderBy(desc(outerRequestTaskProjection.updatedAt))
                  .limit(ANSWERED_ASK_ROWS)
                  .all(),
              ]).pipe(
                Effect.map(([pending, resolved]) =>
                  [...pending, ...resolved].map(({ taskId }) => taskId),
                ),
              )
        const indexedOf = (members: ReadonlyArray<IndexMember>) =>
          Effect.gen(function* () {
            const records = yield* recordsOf([
              ...new Set(members.map((member) => member.latestTaskId)),
            ])
            const statuses = yield* statusesOf(records)
            const byId = new Map(records.map((task) => [task.taskId, task]))
            return members.flatMap(
              (member): ReadonlyArray<SpaceThreadIndexedTask> => {
                const task = byId.get(member.latestTaskId)
                if (task === undefined) return []
                return [
                  {
                    taskId: member.taskId,
                    kind: member.kind,
                    status: statuses.get(member.latestTaskId) ?? member.status,
                    settledAt: isTerminal(task)
                      ? (task.settlement?.recordedAt ?? null)
                      : null,
                  },
                ]
              },
            )
          })
        const membersOf = (rows: ReadonlyArray<VoiceRowInput>) =>
          scopeRootId === null
            ? Effect.succeed(new Array<IndexMember>())
            : indexMembers({
                database,
                scopeRootId,
                ownSpaceId,
                rootIds,
                viewerId:
                  input.viewer.kind === "context_identity"
                    ? input.viewer.contextIdentityId
                    : null,
                asked: new Set(
                  rows.flatMap((row) =>
                    row.classification === "ask" &&
                    row.space.spaceId === ownSpaceId
                      ? [row.taskRef.taskId]
                      : [],
                  ),
                ),
              })
        const taskIndexOf = (
          members: ReadonlyArray<IndexMember>,
          shownOf: (key: SpaceThreadTaskGroupKey | "deferred") => number,
        ) =>
          Effect.gen(function* () {
            const deferred = (yield* taskQueries.listDeferredTasks({
              ownerPrincipal: input.viewer,
              spaceId: ownSpaceId,
              ...(scope.exactRootRef === null
                ? {}
                : { rootId: scope.exactRootRef.taskId }),
            })).filter((task) => task.taskId !== scopeRootId)
            const pending = new Set(deferred.map((task) => task.taskId))
            const available = members.filter(
              (member) => !pending.has(member.taskId),
            )
            const groups: Array<SpaceThreadTaskGroup> = []
            for (const key of TASK_GROUP_ORDER) {
              const inGroup = available
                .filter((member) => member.group === key)
                .toSorted(compareIndexMembers)
              groups.push({
                key,
                count: inGroup.length,
                tasks: yield* indexedOf(inGroup.slice(0, shownOf(key))),
              })
            }
            const index: SpaceThreadTaskIndex = {
              groups,
              running: runningOf(available),
              ...(deferred.length
                ? {
                    deferred: {
                      count: deferred.length,
                      tasks: deferred.slice(0, shownOf("deferred")),
                    },
                  }
                : {}),
            }
            return index
          })
        const mentionedIn = (
          members: ReadonlyArray<IndexMember>,
          query: string,
        ) =>
          Effect.gen(function* () {
            const among = spacesOnce(shortIds)
            const untitled = new Map<string, string>()
            for (const member of members) {
              if (member.title !== undefined) continue
              const name = yield* shortIds.nameOf({
                task: { taskId: member.taskId, title: undefined },
                spaceId: ownSpaceId,
                among: yield* among(ownSpaceId),
              })
              untitled.set(member.taskId, `Task ${name.shortId}`)
            }
            return mentionedOf({
              members,
              labelOf: (member) =>
                member.title ?? untitled.get(member.taskId) ?? member.taskId,
              query,
              most: SPACE_THREAD_MENTIONED_MOST,
            })
          })
        const placeOf = (rowId: string) =>
          Effect.gen(function* () {
            if (rowId.startsWith("settlement:")) {
              const found = yield* voiceRowPlaceOfTask({
                database,
                taskId: rowId.slice("settlement:".length),
              })
              return found === undefined
                ? undefined
                : ({ at: found.at, rowId } satisfies VoiceRowPlace)
            }
            const ask = yield* db
              .select({
                createdAt: outerRequestTaskProjection.createdAt,
                shownAt: outerRequestTaskProjection.shownAt,
              })
              .from(outerRequestTaskProjection)
              .where(
                eq(
                  outerRequestTaskProjection.interactionId,
                  rowId.slice("ask:".length),
                ),
              )
              .get()
            return ask === undefined
              ? undefined
              : ({
                  at: ask.shownAt ?? ask.createdAt,
                  rowId,
                } satisfies VoiceRowPlace)
          })
        const windowedAssembly = (window: SpaceThreadWindow) =>
          Effect.gen(function* () {
            const before =
              window.before === undefined
                ? undefined
                : yield* placeOf(window.before)
            const beforeCursor =
              before === undefined ? undefined : voiceCursorFor(before)
            const anchored = [
              ...(scopeRootId === null ? [] : [scopeRootId]),
              ...(yield* askTaskIds),
            ]
            const qualifies = (row: VoiceRowInput) =>
              row.scopeRow || row.reply.kind !== "none"
            let wanted = window.rows + 9
            for (;;) {
              const candidates = yield* windowCandidates({
                database,
                rootIds,
                scopeRootId,
                before,
                limit: wanted,
              })
              const built = yield* assemble(
                yield* recordsOf([
                  ...new Set([
                    ...anchored,
                    ...candidates.map(({ taskId }) => taskId),
                  ]),
                ]),
              )
              const cursorOf = (row: VoiceRowInput) =>
                built.cursors.get(row.rowId)!
              const shown = built.rows
                .filter(
                  (row) =>
                    qualifies(row) &&
                    (beforeCursor === undefined ||
                      compareVoiceCursors(cursorOf(row), beforeCursor) < 0),
                )
                .toSorted((left, right) =>
                  compareVoiceCursors(cursorOf(left), cursorOf(right)),
                )
              if (shown.length <= window.rows && candidates.length >= wanted) {
                wanted *= 4
                continue
              }
              const page = shown.slice(-window.rows)
              const pageIds = new Set(page.map(({ rowId }) => rowId))
              const rows = built.rows.filter(
                (row) =>
                  pageIds.has(row.rowId) ||
                  row.askLineage !== null ||
                  (row.scopeRow && row.taskRef.taskId === row.rootRef.taskId),
              )
              const started =
                scopeRootId === null
                  ? { newest: new Array<string>(), total: 0 }
                  : yield* startedChildren({
                      database,
                      rootId: scopeRootId,
                      limit: window.started ?? 0,
                    })
              const facts = yield* startedFactsOf(
                yield* recordsOf(started.newest),
                ownSpaceId,
              )
              const shownTasks = window.tasks
              const mention = window.mention
              const members =
                shownTasks === undefined && mention === undefined
                  ? []
                  : yield* membersOf(built.rows)
              const index =
                shownTasks === undefined
                  ? undefined
                  : yield* taskIndexOf(members, (key) => shownTasks[key] ?? 0)
              const opened = yield* descendantsOf({
                database,
                rootIds,
                taskIds: window.open ?? [],
                most: SPACE_THREAD_OPENED_MOST,
              })
              const mentioned =
                mention === undefined
                  ? []
                  : yield* mentionedIn(members, mention)
              const windowedOf: Types.Mutable<
                Schema.Codec.Encoded<typeof SpaceThreadWindowedSchema>
              > = {
                page: page.map(({ rowId }) => rowId),
                earlier: shown.length > window.rows,
                started: started.total,
              }
              if (window.open !== undefined) windowedOf.opened = opened
              if (mention !== undefined) windowedOf.mentioned = mentioned
              return {
                ...built,
                rows,
                windowed: { window: windowedOf, facts, index },
              }
            }
          })
        const window = input.window
        const assembled =
          window === undefined
            ? {
                ...(yield* assemble(
                  (yield* Effect.forEach(rootIds, (rootId) =>
                    tasks.listTaskForRootRef({ kind: "task", taskId: rootId }),
                  )).flat(),
                )),
                windowed: undefined,
              }
            : yield* windowedAssembly(window)
        const {
          holes,
          rows,
          cursors,
          taskRecords,
          remoteReturns,
          reportedTaskIds,
          taskSpaceId,
          watchedRowIds,
          mutedRowIds,
          windowed,
        } = assembled
        const returnedRowIds = new Set([
          ...taskRecords
            .filter((task) => task.returnTo !== undefined)
            .map((task) => settlementThreadRowId(task.taskId)),
          ...[...remoteReturns.keys()].map(settlementThreadRowId),
        ])
        const mentionedRowIds = new Set(
          [...reportedTaskIds].map(settlementThreadRowId),
        )

        rows.sort((left, right) =>
          compareVoiceCursors(
            cursors.get(left.rowId)!,
            cursors.get(right.rowId)!,
          ),
        )
        let visibleRows = rows
        if (rows.length > SPACE_THREAD_SOURCE_OUTPUT_MAX_ROWS) {
          const dropped = rows.length - SPACE_THREAD_SOURCE_OUTPUT_MAX_ROWS
          visibleRows = rows.slice(dropped)
          holes.push({
            kind: "source_unavailable",
            sourceRef: `rows-before-cursor:${dropped}`,
          })
        }
        const visibleIds = new Set(visibleRows.map(({ rowId }) => rowId))
        const startedIds = new Set(
          visibleRows.flatMap((row) =>
            row.scopeRow && row.taskRef.taskId !== row.rootRef.taskId
              ? [row.taskRef.taskId]
              : [],
          ),
        )
        const amongSpace = spacesOnce(shortIds)
        const taskFacts: Array<SpaceThreadTaskFacts> = []
        for (const task of windowed === undefined ? taskRecords : []) {
          if (!startedIds.has(task.taskId)) continue
          const spaceId = taskSpaceId(task)
          const name = yield* shortIds.nameOf({
            task: { taskId: task.taskId, title: task.title },
            spaceId,
            among: yield* amongSpace(spaceId),
          })
          const startedFrom = task.lineage?.find(
            (edge) =>
              edge.relation === "started_from" &&
              edge.rootRef.taskId !== task.rootRef.taskId,
          )
          const facts: Types.Mutable<SpaceThreadTaskFacts> = {
            taskId: task.taskId,
            shortId: name.shortId,
            createdAt: task.createdAt,
            childOfRoot:
              task.lineage?.some(
                (edge) =>
                  edge.relation === "parent" &&
                  edge.rootRef.taskId === task.rootRef.taskId &&
                  edge.taskRef.taskId === task.rootRef.taskId,
              ) === true,
          }
          if (task.title !== undefined) facts.title = task.title
          if (startedFrom !== undefined) facts.startedFrom = startedFrom.rootRef
          if (isCallTask(task)) facts.call = true
          taskFacts.push(facts)
        }
        const last = visibleRows[visibleRows.length - 1]
        const cursor: SpaceThreadCursor = last
          ? cursors.get(last.rowId)!
          : { revision: 1, ordinal: 0, tieBreaker: scope.scopeKey }

        const claim = (
          claimId: string,
          predicate: (row: VoiceRowInput) => boolean,
        ): VoiceCountClaimInput => {
          const rowIds = visibleRows.filter(predicate).map(({ rowId }) => rowId)
          return { claimId, count: rowIds.length, rowIds }
        }
        const countClaims: Array<VoiceCountClaimInput> = [
          claim("unresolved_asks", (row) => row.classification === "ask"),
          claim("pending_replies", (row) => row.reply.kind === "pending"),
          claim("admitted_replies", (row) => row.reply.kind === "admitted"),
          claim(
            "settled",
            (row) => row.classification !== "ask" && row.settledAt !== null,
          ),
          claim(
            "in_flight",
            (row) =>
              row.classification === "activity" && row.settledAt === null,
          ),
          claim("returned_reported", (row) => mentionedRowIds.has(row.rowId)),
          claim(
            "returned_unreported",
            (row) => returnedRowIds.has(row.rowId) && !row.reported,
          ),
        ]

        const snapshotId = `thread-snapshot:${yield* sha256Hex([
          canonicalJson({
            scope: input.scope,
            viewer: input.viewer,
            fence: scope.viewerFenceRevision,
            cursor,
            rowIds: visibleRows.map(({ rowId }) => rowId),
            rows: visibleRows,
          }),
        ])}`
        const sourceRevision = Math.max(
          1,
          ...visibleRows.map((row) => cursors.get(row.rowId)!.ordinal),
        )
        const groupConversation =
          scope.groupConversation === null
            ? undefined
            : {
                rootRef: scope.groupConversation.rootRef,
                people: yield* groupConversationPeople(
                  scope.groupConversation.spaceId,
                ),
              }
        return decodeSnapshot({
          schemaVersion: SPACE_THREAD_SCHEMA_VERSION,
          completeness: "complete",
          snapshotId,
          scope: input.scope,
          viewer: input.viewer,
          viewerFenceRevision: scope.viewerFenceRevision,
          generation: 1,
          sourceRevision,
          cursor,
          rows: visibleRows,
          presenceRows: [],
          countClaims,
          holes,
          viewerOverrides: {
            watchedRowIds: watchedRowIds.filter((rowId) =>
              visibleIds.has(rowId),
            ),
            mutedRowIds: mutedRowIds.filter((rowId) => visibleIds.has(rowId)),
          },
          groupConversation,
          tasks: windowed === undefined ? taskFacts : windowed.facts,
          ...(windowed === undefined
            ? {}
            : {
                window: windowed.window,
                ...(windowed.index === undefined
                  ? {}
                  : { index: windowed.index }),
              }),
        })
      }).pipe(
        Effect.provideService(SqliteGatewayDatabase, database),
        Effect.provideService(Crypto.Crypto, crypto),
        Effect.provideService(SpaceRepository, spaceRepository),
        Effect.provideService(SpaceMountRepository, mounts),
        Effect.provideService(SpaceRulesStore, rulesStore),
        Effect.provideService(OuterTaskRepository, tasks),
        Effect.provideService(TaskQueryService, taskQueries),
        Effect.provideService(AdmissionReceiptRepository, addresses),
        Effect.mapError((cause) =>
          cause instanceof SpaceThreadProjectionError
            ? cause
            : new SpaceThreadProjectionError({
                code: "source_failed",
                message: `Space thread projection failed: ${String(cause)}`,
                cause,
              }),
        ),
      )

    const scopeRootRef: SpaceThreadProjectionApi["scopeRootRef"] = (input) =>
      resolveScope(input).pipe(
        Effect.map((scope) => scope.scopeRootRef),
        Effect.provideService(SqliteGatewayDatabase, database),
        Effect.provideService(Crypto.Crypto, crypto),
        Effect.provideService(SpaceRepository, spaceRepository),
        Effect.provideService(SpaceMountRepository, mounts),
        Effect.provideService(SpaceRulesStore, rulesStore),
        Effect.mapError((cause) =>
          cause instanceof SpaceThreadProjectionError
            ? cause
            : new SpaceThreadProjectionError({
                code: "source_failed",
                message: `Space thread scope resolution failed: ${String(cause)}`,
                cause,
              }),
        ),
      )

    const delegatedStarts = (input: {
      readonly rootId: string
      readonly ownSpaceId: string
      readonly since: string | null
    }) =>
      Effect.gen(function* () {
        const sources = yield* database.db
          .select({ taskId: executionDependencies.sourceTaskId })
          .from(executionDependencies)
          .where(eq(executionDependencies.dependentTaskId, input.rootId))
          .all()
        const records = yield* recordsOf(sources.map(({ taskId }) => taskId))
        const statuses = yield* effectiveStatusesOf(records)
        return records.flatMap((task): ReadonlyArray<StartedEntry> => {
          const started = task.lineage?.find(
            (edge) =>
              edge.relation === "started_from" &&
              edge.taskRef.taskId === input.rootId,
          )
          if (
            started === undefined ||
            task.identity.spaceId === input.ownSpaceId ||
            (input.since !== null && started.createdAt < input.since)
          )
            return []
          return [
            {
              taskId: task.taskId,
              sentAt: started.createdAt,
              id: `${task.taskId}:started`,
              status: statuses.get(task.taskId) ?? "waiting",
              call: false,
            },
          ]
        })
      })

    const startedRuns: SpaceThreadProjectionApi["startedRuns"] = (input) =>
      Effect.gen(function* () {
        const scope = yield* resolveScope(input)
        const rootId = scope.scopeRootRef?.taskId
        if (rootId === undefined) return { blocks: [] }
        const ownSpaceId =
          scope.spaces.find(({ depth }) => depth === 0)?.spaceId ?? ""
        const entries = [
          ...(yield* startedSince({ database, rootId, since: input.since })),
          ...(yield* delegatedStarts({
            rootId,
            ownSpaceId,
            since: input.since,
          })),
        ]
        const folded = foldStartedRuns({
          entries,
          boundaries: input.boundaries,
        }).map(startedBlockOf)
        const sentAt = new Map(entries.map((entry) => [entry.taskId, entry]))
        const facts = new Map(
          (yield* startedFactsOf(
            yield* recordsOf(
              folded.flatMap((block) =>
                block.shown.map(({ taskId }) => taskId),
              ),
            ),
            ownSpaceId,
          )).map((fact) => [fact.taskId, fact] as const),
        )
        return {
          blocks: folded.flatMap((block) => {
            const tasks = block.shown.flatMap((entry) => {
              const fact = facts.get(entry.taskId)
              return fact === undefined
                ? []
                : [
                    {
                      ...fact,
                      createdAt:
                        sentAt.get(entry.taskId)?.sentAt ?? fact.createdAt,
                    },
                  ]
            })
            const [first, ...rest] = tasks
            return first === undefined
              ? []
              : [
                  {
                    tasks: [first, ...rest] as const,
                    count: block.count,
                    statuses: block.statuses,
                  },
                ]
          }),
        }
      }).pipe(
        Effect.provideService(SqliteGatewayDatabase, database),
        Effect.provideService(Crypto.Crypto, crypto),
        Effect.provideService(SpaceRepository, spaceRepository),
        Effect.provideService(SpaceMountRepository, mounts),
        Effect.provideService(SpaceRulesStore, rulesStore),
        Effect.provideService(OuterTaskRepository, tasks),
        Effect.provideService(TaskQueryService, taskQueries),
        Effect.mapError((cause) =>
          cause instanceof SpaceThreadProjectionError
            ? cause
            : new SpaceThreadProjectionError({
                code: "source_failed",
                message: `Started-Task runs could not be read: ${String(cause)}`,
                cause,
              }),
        ),
      )

    return SpaceThreadProjectionService.of({
      project,
      scopeRootRef,
      startedRuns,
    })
  }),
)
