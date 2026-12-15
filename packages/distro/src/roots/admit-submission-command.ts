import { automaticChild } from "#outer/task/core/agent-child"
import { forgetSpaceTasks } from "#outer/task/short-id"
import { TaskHolders } from "#outer/lead/task-holders"
import { inheritTaskBudgets } from "#outer/task/resources/task-budgets"
import { TASK_BUDGET_CREATORS_KEY } from "#outer/database/task-tree-budget-schema"
import { personRef } from "@outer/gate/contracts/context-identity"
import { isAccountSpaceId } from "@outer/gate/contracts/space-rules"
import { shellTaskRunOff } from "#outer/spaces/callable-admission"
import {
  currentSpaceRulesPin,
  SpaceRulesStore,
} from "#outer/spaces/space-rules"
import { typedByPerson } from "#outer/conversation/typed-by-person"
import {
  creatorsToolsIntersection,
  toolsOutside,
} from "#outer/spaces/callable-admission"
import { canonicalJson as sharedCanonicalJson } from "@outer/utils/canonical-json"
import { makeTaskAuthorityQuery } from "#outer/roots/authority-query-service"
import { taskAuthorityRepositoryLayer } from "#outer/roots/authority-repository"
import {
  admitSubmissionAuthority,
  type HostExecutionSelection,
} from "#outer/roots/admit-submission-authority"
import {
  spaceExecutionRefusal,
  type SpaceExecutionRefusal,
} from "@outer/gate/contracts/execution-selection"
import { TaskAuthorityRepository } from "#outer/roots/authority-repository"
import type { SpaceRef } from "@outer/gate/contracts/space-refs"
import {
  validateTaskEffectOperation,
  taskEffectAdmissionCommandFingerprint,
  type TaskEffectAdmissionRequest,
} from "#outer/task/ingress/task-effect-admission"
import { GatewayEventBus, type RuntimeEventEnvelope } from "@outer/gate"
import {
  ADMIT_SUBMISSION_COMMAND_STATE_SCHEMA_VERSION,
  ADMIT_SUBMISSION_OUTBOX_SCHEMA_VERSION,
  ADMIT_SUBMISSION_SCHEMA_VERSION,
  type AdmitSubmissionCommand,
  type AdmitSubmissionCommandState,
  type AdmitSubmissionOutboxRecord,
  type AdmitSubmissionResult,
  decodeAdmitSubmissionCommand,
  decodeAdmitSubmissionCommandState,
  decodeAdmitSubmissionResult,
} from "@outer/gate/contracts/admit-submission"
import { TaskSelection } from "#outer/task/core/task-selection"
import { readSavedProgram } from "#outer/task/core/saved-program"
import { announceTaskCommit } from "#outer/task/persistence/task-commits"
import {
  isSavedProgram,
  type TaskExecutor,
} from "@outer/gate/contracts/task-execution"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import {
  type OwnerPrincipalRef,
  OwnerPrincipalRefSchema,
  ownerPrincipalRefsEqual,
} from "@outer/gate/contracts/owner-principal"
import { type GatewayUnknownValue } from "@outer/gate/contracts/common"
import {
  decodeSpaceFolderReceipt,
  decodeTaskFolderScopeRevision,
  EMPTY_TASK_FOLDER_BINDING_SET,
  SPACE_FOLDER_RECEIPT_SCHEMA_VERSION,
  type TaskFolderScope,
  type TaskFolderScopeRevision,
  TASK_FOLDER_SCOPE_SCHEMA_VERSION,
} from "@outer/gate/contracts/space-folders"
import {
  TASK_TENANCY_OWNER_SCHEMA_VERSION,
  type TaskTenancyOwnerFailure,
} from "@outer/gate/contracts/task-tenancy-owner"

import {
  crossRootLineage,
  decodeTaskRecord,
  TASK_SCHEMA_VERSION,
  type TaskEvidenceRef,
  type TaskIdentityContext,
  type TaskRecord,
  type TaskAdmissionDisposition,
} from "@outer/gate/contracts/task"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  OfflineTaskOwner,
  supportsOfflineTasks,
} from "#outer/lead/offline-task"
import { recordTaskContinuity } from "#outer/execution-host/task-continuity"
import { taskBirthStamp } from "#outer/lead/task-birth"
import { privateRootMember } from "#outer/spaces/private-root-reader"
import { parentTaskIdOf } from "#outer/task/core/task-parent"
import {
  SPACE_ARCHIVED,
  spaceArchived,
  spaceArchivedMessage,
} from "#outer/spaces/space-archive"
import {
  resolveRootInputOwner,
  SharedSpaceTaskAuthorError,
} from "#outer/roots/shared-space-visibility"
import { LoadedPlugins } from "#outer/plugins/loaded-plugins-service"
import { OuterMcpRuntime } from "#outer/apps/mcp-runtime"
import { and, eq, inArray, or, sql } from "drizzle-orm"
import {
  Cause,
  Clock,
  Context,
  Data,
  Effect,
  Layer,
  Option,
  Result,
  Schema,
} from "effect"
import type { PlatformError } from "effect/PlatformError"
import { outerRootRetentionStates } from "#outer/database/retention-schema"
import {
  outerSpaceCurrentRegistrations,
  outerSpaceRegistrationRevisions,
} from "#outer/database/space-schema"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import {
  outerSpaceFolderReceipts,
  outerRootFolderScopeRevisions,
} from "#outer/database/space-folder-schema"
import {
  afterSqliteTransactionCommit,
  asksToRunAgainOutside,
  withSqliteTransaction,
} from "#outer/database/sqlite-transaction"
import { outerAdmitSubmissionCommands } from "#outer/database/task-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import {
  putTaskRow,
  storedTaskOfRow,
  TaskReadRestrictionSchema,
} from "#outer/execution-core/task-rows"
import { dependencyRowValues } from "#outer/execution-core/dependencies"
import { executionDependencies } from "#outer/execution-core/schema"
import { readTaskSpaceId, rootRowWhere } from "#outer/roots/root-space"
import {
  ConversationJournal,
  type TaskTurnDraft,
} from "#outer/conversation/conversation-journal"
import { defaultUserBudgetTaskResources } from "#outer/task/resources/user-budget-policy"
import { SpaceRepository } from "#outer/spaces/space-repository"
import {
  resolveSpaceMemberAccess,
  resolveTaskSpaceAccess,
  spaceMemberAdmissionAuthority,
  TaskSpaceAccessError,
} from "#outer/spaces/task-space-access"
import { sqliteTaskTenancyOwnerAtomicParticipantFactory } from "#outer/roots/tenancy-owner-repository"
import {
  commitTaskAdmitted,
  commitTaskGraphRevised,
} from "#outer/task/persistence/task-stream"
import { combineReadRestrictions } from "#outer/task/core/read-restriction-record"
import { Journal } from "#outer/journal/journal"
import { RuntimeSchedulerProviderService } from "@outer/services/scheduler"
import {
  admitTaskTriggerSources,
  scheduleProviderOrUnavailable,
  TaskTriggerAdmissionError,
  timedTaskTriggers,
} from "#outer/task/triggers/trigger-admission"
import type { TaskClosure } from "@outer/gate/contracts/task-authority"
import {
  PREWARM_PLUGIN_ID,
  type TaskDeclaration,
} from "@outer/gate/contracts/space-declaration"
import {
  ModelDiscoveryUnavailable,
  ModelRouteNotConnected,
  TaskStartRefused,
} from "#outer/task/invocation/start-refusal"
import { createRuntimeEvent } from "#outer/runtime/events"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

const ADMIT_SUBMISSION_PREPARED_ADMISSION_SCHEMA_VERSION =
  "admit-submission-prepared-admission.v1" as const

export class AdmitSubmissionContractError extends Data.TaggedError(
  "AdmitSubmissionContractError",
)<{
  readonly message: string
  readonly cause: unknown
}> {}

export class AdmitSubmissionExecutionRefusedError extends Data.TaggedError(
  "AdmitSubmissionExecutionRefusedError",
)<{
  readonly code:
    | SpaceExecutionRefusal["code"]
    | TaskStartRefused["code"]
    | ModelDiscoveryUnavailable["code"]
    | ModelRouteNotConnected["code"]
  readonly message: string
  readonly cause?: ModelDiscoveryUnavailable | ModelRouteNotConnected
}> {}

export class AdmitSubmissionIdempotencyConflictError extends Data.TaggedError(
  "AdmitSubmissionIdempotencyConflictError",
)<{
  readonly idempotencyKey: string
  readonly commandKey: string
  readonly message: string
}> {}

export class AdmitSubmissionTargetTaskMissingError extends Data.TaggedError(
  "AdmitSubmissionTargetTaskMissingError",
)<{
  readonly rootId: string
  readonly message: string
}> {}

export class AdmitSubmissionTargetTaskClosedError extends Data.TaggedError(
  "AdmitSubmissionTargetTaskClosedError",
)<{
  readonly rootId: string
  readonly outcome: TaskClosure["outcome"]
  readonly commandKey: string
  readonly message: string
}> {}

export class AdmitSubmissionDependencyTaskMissingError extends Data.TaggedError(
  "AdmitSubmissionDependencyTaskMissingError",
)<{
  readonly taskId: string
  readonly message: string
}> {}

export class AdmitSubmissionOwnershipError extends Data.TaggedError(
  "AdmitSubmissionOwnershipError",
)<{
  readonly rootId: string
  readonly expected: TaskIdentityContext
  readonly received: TaskIdentityContext
  readonly message: string
}> {}

export class AdmitSubmissionTenancyError extends Data.TaggedError(
  "AdmitSubmissionTenancyError",
)<{
  readonly code:
    | TaskTenancyOwnerFailure["code"]
    | "authority_resolution_failed"
    | typeof SPACE_ARCHIVED
  readonly rootId?: string
  readonly expectedOwnerPrincipal?: OwnerPrincipalRef
  readonly actualOwnerPrincipal?: OwnerPrincipalRef
  readonly message: string
  readonly cause?: unknown
}> {}

export class AdmitSubmissionLineageError extends Data.TaggedError(
  "AdmitSubmissionLineageError",
)<{
  readonly taskId: string
  readonly expectedRootId: string
  readonly actualRootId: string | null
  readonly message: string
}> {}

export class AdmitSubmissionTransactionError extends Data.TaggedError(
  "AdmitSubmissionTransactionError",
)<{
  readonly stage: string
  readonly message: string
  readonly cause: unknown
}> {}

export class AdmitSubmissionRetentionBindingError extends Schema.TaggedError<AdmitSubmissionRetentionBindingError>()(
  "AdmitSubmissionRetentionBindingError",
  {
    rootId: Schema.String,
    spaceId: Schema.String,
    message: Schema.String,
  },
) {}

export class AdmitSubmissionAccountSpaceError extends Schema.TaggedError<AdmitSubmissionAccountSpaceError>()(
  "AdmitSubmissionAccountSpaceError",
  {
    spaceId: Schema.String,
    message: Schema.String,
  },
) {}

type DecodedAdmitSubmissionCommand = ReturnType<
  typeof decodeAdmitSubmissionCommand
>

type ResolvedAdmitSubmissionCommand = Omit<
  DecodedAdmitSubmissionCommand,
  "task"
> & {
  readonly task: Omit<DecodedAdmitSubmissionCommand["task"], "executor"> & {
    readonly executor?: TaskExecutor | undefined
  }
}

function replayedCommand(
  decoded: DecodedAdmitSubmissionCommand,
): ResolvedAdmitSubmissionCommand {
  const executor = decoded.task.executor
  return {
    ...decoded,
    task: {
      ...decoded.task,
      executor: isSavedProgram(executor) ? undefined : executor,
    },
  }
}

function stableOwnerPrincipalId(owner: OwnerPrincipalRef): string {
  return owner.kind === "context_identity"
    ? owner.contextIdentityId
    : owner.collectiveContextId
}

export type AdmitSubmissionCommandFailure =
  | AdmitSubmissionAccountSpaceError
  | AdmitSubmissionContractError
  | AdmitSubmissionDependencyTaskMissingError
  | AdmitSubmissionExecutionRefusedError
  | AdmitSubmissionIdempotencyConflictError
  | AdmitSubmissionLineageError
  | AdmitSubmissionOwnershipError
  | AdmitSubmissionRetentionBindingError
  | AdmitSubmissionTenancyError
  | AdmitSubmissionTargetTaskClosedError
  | AdmitSubmissionTargetTaskMissingError
  | AdmitSubmissionTransactionError
  | PlatformError

export type AdmitSubmissionCommandServiceApi = {
  /**
   * Host-only admission of a Space subtree command in its exact target Space:
   * the target owner's authority with the author as acting member, the
   * Task-effect disposition the target admitted, and the ordinary target
   * admission rules.
   */
  readonly acceptDelegated?: (input: {
    readonly command: AdmitSubmissionCommand
    readonly authority: TaskAdmissionAuthority
    readonly request: TaskEffectAdmissionRequest
    readonly disposition: TaskAdmissionDisposition
    readonly taskId?: string
    readonly readRestriction?: ReadonlyArray<string>
  }) => Effect.Effect<
    AdmitSubmissionResult,
    AdmitSubmissionCommandFailure,
    Crypto.Crypto
  >
  readonly acceptDeclared: (input: {
    readonly command: AdmitSubmissionCommand
    readonly authority: TaskAdmissionAuthority
    readonly declaration: TaskDeclaration
  }) => Effect.Effect<
    AdmitSubmissionResult,
    AdmitSubmissionCommandFailure,
    Crypto.Crypto
  >
  readonly accept: (
    command: AdmitSubmissionCommand,
  ) => Effect.Effect<
    AdmitSubmissionResult,
    AdmitSubmissionCommandFailure,
    Crypto.Crypto
  >
  /**
   * Trusted host-only admission for an authority already resolved at another
   * kernel boundary (for example, an active target Share grant). Routes and
   * untrusted payloads must use `accept`; this authority is never decoded from
   * the command body.
   */
  readonly acceptWithAuthority: (input: {
    readonly command: AdmitSubmissionCommand
    readonly authority: TaskAdmissionAuthority
    readonly taskId?: string
    readonly hostRaised?: true
    readonly selectionRequired?: true
  }) => Effect.Effect<
    AdmitSubmissionResult,
    AdmitSubmissionCommandFailure,
    Crypto.Crypto
  >
  /**
   * Normal-authority lock-order seam. It resolves the same admission authority
   * as `accept` while allocating a stable graph identity before a caller owns
   * the Task-command lease and SQLite root.
   */
  readonly prepareReentrantAdmission?: (
    command: AdmitSubmissionCommand,
  ) => Effect.Effect<
    AdmitSubmissionPreparedAdmission,
    AdmitSubmissionCommandFailure,
    Crypto.Crypto
  >
  /** Commits only the exact normal-authority prepared identity. */
  readonly acceptPrepared?: (input: {
    readonly command: AdmitSubmissionCommand
    readonly prepared: AdmitSubmissionPreparedAdmission
  }) => Effect.Effect<
    AdmitSubmissionResult,
    AdmitSubmissionCommandFailure,
    Crypto.Crypto
  >
  /**
   * Trusted host-only lock-order seam. It allocates the exact admission graph
   * identity before a caller acquires the Task-command lease and SQLite root.
   */
  readonly prepareReentrantAdmissionWithAuthority?: (input: {
    readonly command: AdmitSubmissionCommand
    readonly authority: TaskAdmissionAuthority
  }) => Effect.Effect<
    AdmitSubmissionPreparedAdmission,
    AdmitSubmissionCommandFailure,
    Crypto.Crypto
  >
  /** Commits only the exact owner-prepared identity inside a reentrant root. */
  readonly acceptPreparedWithAuthority?: (input: {
    readonly command: AdmitSubmissionCommand
    readonly authority: TaskAdmissionAuthority
    readonly prepared: AdmitSubmissionPreparedAdmission
  }) => Effect.Effect<
    AdmitSubmissionResult,
    AdmitSubmissionCommandFailure,
    Crypto.Crypto
  >
  readonly getCommandState: (input: {
    readonly ownerPrincipal: OwnerPrincipalRef
    readonly identity: TaskIdentityContext
    readonly idempotencyKey: string
  }) => Effect.Effect<
    Option.Option<AdmitSubmissionCommandState>,
    AdmitSubmissionTransactionError | PlatformError,
    Crypto.Crypto
  >
  readonly lookupCommandKey: (input: {
    readonly ownerPrincipal: OwnerPrincipalRef
    readonly identity: TaskIdentityContext
    readonly idempotencyKey: string
    readonly actingPersonId: string
  }) => Effect.Effect<
    AdmitSubmissionKeyLookup,
    AdmitSubmissionTransactionError | PlatformError,
    Crypto.Crypto
  >
}

export type AdmitSubmissionKeyLookup = {
  readonly here: Option.Option<AdmitSubmissionCommandState>
  readonly elsewhere: boolean
}

const TaskAdmissionAuthorityNonEmptyStringSchema = Schema.Trim.check(
  Schema.isMinLength(1),
)

/**
 * Host-resolved admission authority. It is deliberately absent from the Gate
 * intent payload: authenticated context/collective policy selects the owner,
 * while the separately retained actor explains who caused the admission.
 */
export const TaskAdmissionAuthoritySchema = Schema.Struct({
  ownerPrincipal: OwnerPrincipalRefSchema,
  actingPrincipal: OwnerPrincipalRefSchema,
  source: Schema.Literals([
    "local_auth_context",
    "collective_authority",
    "space_subtree_delegation",
    "space_membership",
    "plugin_external_actor",
    "remote_grant",
  ]),
  authorityRef: TaskAdmissionAuthorityNonEmptyStringSchema,
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
})
export type TaskAdmissionAuthority = Schema.Codec.Encoded<
  typeof TaskAdmissionAuthoritySchema
>

export const AdmitSubmissionPreparedAdmissionSchema = Schema.Struct({
  schemaVersion: Schema.Literal(
    ADMIT_SUBMISSION_PREPARED_ADMISSION_SCHEMA_VERSION,
  ),
  scopeKey: TaskAdmissionAuthorityNonEmptyStringSchema,
  commandKey: TaskAdmissionAuthorityNonEmptyStringSchema,
  commandFingerprint: TaskAdmissionAuthorityNonEmptyStringSchema,
  rootId: TaskAdmissionAuthorityNonEmptyStringSchema,
  taskId: TaskAdmissionAuthorityNonEmptyStringSchema,
  evidenceId: TaskAdmissionAuthorityNonEmptyStringSchema,
  outboxId: TaskAdmissionAuthorityNonEmptyStringSchema,
})
export type AdmitSubmissionPreparedAdmission = Schema.Schema.Type<
  typeof AdmitSubmissionPreparedAdmissionSchema
>
const decodeAdmitSubmissionPreparedAdmission = Schema.decodeUnknownSync(
  AdmitSubmissionPreparedAdmissionSchema,
)

function withTaskOfTask(
  target: AdmitSubmissionCommand["target"],
  prepared: Omit<AdmitSubmissionPreparedAdmission, "rootId">,
) {
  return {
    ...prepared,
    rootId: target.kind === "root" ? target.rootRef.taskId : prepared.taskId,
  }
}

function preparedAdmissionsEqual(
  left: AdmitSubmissionPreparedAdmission,
  right: AdmitSubmissionPreparedAdmission,
) {
  return (
    left.schemaVersion === right.schemaVersion &&
    left.scopeKey === right.scopeKey &&
    left.commandKey === right.commandKey &&
    left.commandFingerprint === right.commandFingerprint &&
    left.rootId === right.rootId &&
    left.taskId === right.taskId &&
    left.evidenceId === right.evidenceId &&
    left.outboxId === right.outboxId
  )
}

export type TaskAdmissionAuthorityResolver = (input: {
  readonly identity: TaskIdentityContext
}) => Effect.Effect<TaskAdmissionAuthority, AdmitSubmissionTenancyError>

const decodeTaskAdmissionAuthority = Schema.decodeUnknownSync(
  TaskAdmissionAuthoritySchema,
)

export class AdmitSubmissionCommandService extends Context.Service<
  AdmitSubmissionCommandService,
  AdmitSubmissionCommandServiceApi
>()("@outer/distro/AdmitSubmissionCommandService") {}

const StoredJsonSchema = Schema.fromJsonString(Schema.Unknown)
const decodeStoredJson = Schema.decodeUnknownSync(StoredJsonSchema)
const decodeStoredRestriction = Schema.decodeUnknownSync(
  Schema.fromJsonString(TaskReadRestrictionSchema),
)

function nowIso() {
  return Clock.currentTimeMillis.pipe(
    Effect.map((currentTimeMillis) =>
      new Date(currentTimeMillis).toISOString(),
    ),
  )
}

function uniqueDependencies(
  dependencies: AdmitSubmissionCommand["task"]["dependsOn"],
) {
  const seen = new Set<string>()
  return (dependencies ?? []).filter((dependency) => {
    if (seen.has(dependency.taskId)) return false
    seen.add(dependency.taskId)
    return true
  })
}

function sha256(
  value: GatewayUnknownValue,
): Effect.Effect<`sha256:${string}`, PlatformError, Crypto.Crypto> {
  const bytes = new TextEncoder().encode(sharedCanonicalJson(value))
  return Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const digest = yield* crypto.digest("SHA-256", bytes)
    const contentAddress: `sha256:${string}` = `sha256:${Hex.encode(digest)}`
    return contentAddress
  })
}

function acceptTenancyError(
  failure: TaskTenancyOwnerFailure,
): AdmitSubmissionTenancyError {
  return new AdmitSubmissionTenancyError(
    Object.assign(
      {
        code: failure.code,
        message: failure.message,
      },
      failure.rootRef ? { rootId: failure.rootRef.taskId } : undefined,
      failure.expectedOwnerPrincipal
        ? { expectedOwnerPrincipal: failure.expectedOwnerPrincipal }
        : undefined,
      failure.actualOwnerPrincipal
        ? { actualOwnerPrincipal: failure.actualOwnerPrincipal }
        : undefined,
    ),
  )
}

/** Personal admission resolves stable ownership from host authentication. */
const resolveLocalTaskAdmissionAuthority: TaskAdmissionAuthorityResolver = (
  input,
) =>
  Effect.try({
    try: () =>
      decodeTaskAdmissionAuthority({
        ownerPrincipal: personRef(input.identity.personId),
        actingPrincipal: personRef(input.identity.personId),
        source: "local_auth_context",
        authorityRef: `person:${input.identity.personId}`,
      }),
    catch: (cause) =>
      new AdmitSubmissionTenancyError({
        code: "authority_resolution_failed",
        message:
          "Resolved local root Task admission authority failed its exact host schema.",
        cause,
      }),
  })

function originEvidenceRef(input: {
  readonly taskId: string
  readonly evidenceId: string
  readonly kind: "fact" | "diagnostic"
}): TaskEvidenceRef {
  return {
    taskId: input.taskId,
    evidenceId: input.evidenceId,
    kind: input.kind,
  }
}

function commandStateFromRow(
  row: typeof outerAdmitSubmissionCommands.$inferSelect,
) {
  return decodeAdmitSubmissionCommandState(decodeStoredJson(row.stateJson))
}

function transactionError(stage: string, cause: unknown) {
  return new AdmitSubmissionTransactionError({
    stage,
    message: `Atomic admit-submission ${stage} failed.`,
    cause,
  })
}

function admitSubmissionRuntimeEvent(input: {
  readonly event: AdmitSubmissionOutboxRecord
  readonly task: TaskRecord
}): RuntimeEventEnvelope {
  return createRuntimeEvent({
    eventId: input.event.outboxId,
    occurredAt: input.event.result.acceptedAt,
    type: input.event.eventType,
    personId: input.task.identity.personId,
    source: "admit-submission.outbox",
    requestId: input.event.commandKey,
    spaceId: input.task.identity.spaceId,
    properties: {
      schemaVersion: input.event.schemaVersion,
      outboxId: input.event.outboxId,
      commandKey: input.event.commandKey,
      rootId: input.event.result.rootRef.taskId,
      taskId: input.event.result.taskRef.taskId,
      originEvidenceRef: input.event.result.originEvidenceRef,
    },
  })
}

export function makeAdmitSubmissionCommandServiceLayer(options?: {
  /** Test/host policy seam; untrusted intent payloads never provide it. */
  readonly resolveAdmissionAuthority?: TaskAdmissionAuthorityResolver
}) {
  const resolveAdmissionAuthority =
    options?.resolveAdmissionAuthority ?? resolveLocalTaskAdmissionAuthority
  return Layer.effect(
    AdmitSubmissionCommandService,
    Effect.gen(function* () {
      const rootAuthority = yield* TaskAuthorityRepository
      const sqlite = yield* SqliteGatewayDatabase
      const loadedPlugins = yield* LoadedPlugins
      const mcpRuntime = yield* Effect.serviceOption(OuterMcpRuntime)
      const rootQueries = yield* makeTaskAuthorityQuery.pipe(
        Effect.provide(taskAuthorityRepositoryLayer),
      )
      const db = sqlite.db
      const eventBus = yield* GatewayEventBus
      const spaceRepository = yield* SpaceRepository
      const rulesStore = yield* SpaceRulesStore
      const savedProgramFolders = yield* Effect.serviceOption(
        SpaceFolderRepository,
      )
      const savedProgramRuntime = yield* Effect.serviceOption(
        SpaceFolderRuntimeService,
      )
      const taskSelection = yield* Effect.serviceOption(TaskSelection)
      const journal = yield* Journal
      const conversation = yield* ConversationJournal
      const admissionCrypto = yield* Crypto.Crypto
      const deliveries = yield* Effect.scope
      const scopeKey = (input: {
        readonly ownerPrincipal: OwnerPrincipalRef
        readonly identity: TaskIdentityContext
      }) => sha256(input)
      const commandKey = (input: {
        readonly scopeKey: string
        readonly idempotencyKey: string
      }) => sha256(input).pipe(Effect.map((hash) => `admit-submission:${hash}`))

      const getCommandState: AdmitSubmissionCommandServiceApi["getCommandState"] =
        (input) =>
          Effect.gen(function* () {
            const scope = yield* scopeKey({
              ownerPrincipal: input.ownerPrincipal,
              identity: input.identity,
            })
            const row = yield* db
              .select()
              .from(outerAdmitSubmissionCommands)
              .where(
                and(
                  eq(outerAdmitSubmissionCommands.scopeKey, scope),
                  eq(
                    outerAdmitSubmissionCommands.idempotencyKey,
                    input.idempotencyKey,
                  ),
                ),
              )
              .get()
            return row ? Option.some(commandStateFromRow(row)) : Option.none()
          }).pipe(
            Effect.mapError((error) =>
              transactionError("command-state lookup", error),
            ),
          )

      const lookupCommandKey: AdmitSubmissionCommandServiceApi["lookupCommandKey"] =
        (input) =>
          Effect.gen(function* () {
            const scope = yield* scopeKey({
              ownerPrincipal: input.ownerPrincipal,
              identity: input.identity,
            })
            const rows = yield* db
              .select()
              .from(outerAdmitSubmissionCommands)
              .where(
                and(
                  eq(
                    outerAdmitSubmissionCommands.idempotencyKey,
                    input.idempotencyKey,
                  ),
                  or(
                    eq(outerAdmitSubmissionCommands.scopeKey, scope),
                    eq(
                      sql`json_extract(${outerAdmitSubmissionCommands.stateJson}, '$.actingPrincipal.contextIdentityId')`,
                      input.actingPersonId,
                    ),
                  ),
                ),
              )
              .all()
            const here = rows.find((row) => row.scopeKey === scope)
            return {
              here:
                here === undefined
                  ? Option.none()
                  : Option.some(commandStateFromRow(here)),
              elsewhere: rows.some((row) => row.scopeKey !== scope),
            } satisfies AdmitSubmissionKeyLookup
          }).pipe(
            Effect.mapError((error) =>
              transactionError("command-key lookup", error),
            ),
          )

      const resolveSavedProgramOf = (input: {
        readonly decoded: ReturnType<typeof decodeAdmitSubmissionCommand>
        readonly ownerPrincipal: OwnerPrincipalRef
      }) =>
        Effect.gen(function* () {
          const decoded = input.decoded
          const executor = decoded.task.executor
          if (!isSavedProgram(executor))
            return { ...decoded, task: { ...decoded.task, executor } }
          const space = yield* db
            .select({ spaceId: outerUserSpaces.id })
            .from(outerUserSpaces)
            .where(
              and(
                eq(
                  outerUserSpaces.ownerPrincipalKind,
                  input.ownerPrincipal.kind,
                ),
                eq(
                  outerUserSpaces.ownerPrincipalId,
                  stableOwnerPrincipalId(input.ownerPrincipal),
                ),
                eq(outerUserSpaces.id, decoded.identity.spaceId),
              ),
            )
            .get()
            .pipe(
              Effect.mapError((cause) =>
                transactionError("saved workflow Space lookup", cause),
              ),
            )
          if (space === undefined)
            return yield* new AdmitSubmissionContractError({
              message: `saved_program_unknown: Space ${decoded.identity.spaceId} has no folder to read the saved workflow ${executor.saved} from.`,
              cause: executor,
            })
          if (
            Option.isNone(savedProgramFolders) ||
            Option.isNone(savedProgramRuntime)
          )
            return yield* new AdmitSubmissionContractError({
              message: `saved_program_unreadable: this computer cannot read the Space folder to start the saved workflow ${executor.saved}.`,
              cause: executor,
            })
          const program = yield* readSavedProgram({
            spaceId: space.spaceId,
            personId: decoded.identity.personId,
            executor,
          }).pipe(
            Effect.provideService(LoadedPlugins, loadedPlugins),
            Effect.provideService(SpaceRulesStore, rulesStore),
            Effect.provideService(
              SpaceFolderRepository,
              savedProgramFolders.value,
            ),
            Effect.provideService(
              SpaceFolderRuntimeService,
              savedProgramRuntime.value,
            ),
            Effect.mapError(
              (cause) =>
                new AdmitSubmissionContractError({
                  message: cause.message,
                  cause,
                }),
            ),
          )
          return { ...decoded, task: { ...decoded.task, executor: program } }
        })

      const memberAuthorityInRoot = (input: {
        readonly authority: TaskAdmissionAuthority
        readonly decoded: ReturnType<typeof decodeAdmitSubmissionCommand>
      }) =>
        Effect.gen(function* () {
          if (input.decoded.target.kind !== "root") return input.authority
          const taskTree = yield* db
            .select({ spaceId: taskRows.spaceId })
            .from(taskRows)
            .where(rootRowWhere(input.decoded.target.rootRef.taskId))
            .get()
          if (taskTree === undefined) return input.authority
          return yield* spaceMemberAdmissionAuthority({
            authority: input.authority,
            spaceId: taskTree.spaceId,
          }).pipe(
            Effect.provideService(SqliteGatewayDatabase, sqlite),
            Effect.provideService(SpaceRepository, spaceRepository),
          )
        }).pipe(
          Effect.mapError((cause) =>
            cause instanceof TaskSpaceAccessError
              ? new AdmitSubmissionTenancyError({
                  code: "authority_resolution_failed",
                  message:
                    "A member's Task is admitted into a root Task of another person's Space only under that member's own active membership.",
                  cause,
                })
              : transactionError("member admission authority lookup", cause),
          ),
        )

      const refuseAnotherPrivateRoot = (input: {
        readonly authority: TaskAdmissionAuthority
        readonly decoded: ReturnType<typeof decodeAdmitSubmissionCommand>
      }) =>
        Effect.gen(function* () {
          if (input.decoded.target.kind !== "root") return
          const rootId = input.decoded.target.rootRef.taskId
          const member = yield* privateRootMember(rootId).pipe(
            Effect.provideService(SqliteGatewayDatabase, sqlite),
            Effect.mapError((cause) =>
              transactionError("private root lookup", cause),
            ),
          )
          const acting = input.authority.actingPrincipal
          if (
            Option.isNone(member) ||
            (acting.kind === "context_identity" &&
              acting.contextIdentityId === member.value)
          )
            return
          yield* new AdmitSubmissionTenancyError({
            code: "authority_resolution_failed",
            rootId,
            message: `root Task ${rootId} is another person's private root of its Space; only that person's Tasks are admitted into it.`,
          })
        })

      const refuseAnotherPersonsRoot = (input: {
        readonly authority: TaskAdmissionAuthority
        readonly decoded: ReturnType<typeof decodeAdmitSubmissionCommand>
      }) =>
        Effect.gen(function* () {
          if (input.decoded.target.kind !== "root") return
          const rootId = input.decoded.target.rootRef.taskId
          yield* resolveRootInputOwner<never, never>({
            rootId,
            viewer: input.authority.actingPrincipal,
            personId: input.decoded.identity.personId,
          }).pipe(
            Effect.provideService(SqliteGatewayDatabase, sqlite),
            Effect.mapError((cause) =>
              cause instanceof SharedSpaceTaskAuthorError
                ? new AdmitSubmissionTenancyError({
                    code: "authority_resolution_failed",
                    rootId,
                    message: cause.message,
                  })
                : transactionError("root Task author lookup", cause),
            ),
          )
        })

      const refuseArchivedSpace = (input: {
        readonly decoded: ReturnType<typeof decodeAdmitSubmissionCommand>
      }) =>
        Effect.gen(function* () {
          const target = input.decoded.target
          const space =
            target.kind === "root"
              ? yield* db
                  .select({ spaceId: taskRows.spaceId })
                  .from(taskRows)
                  .where(rootRowWhere(target.rootRef.taskId))
                  .get()
              : { spaceId: input.decoded.identity.spaceId }
          return space !== undefined &&
            (yield* spaceArchived(space.spaceId).pipe(
              Effect.provideService(SqliteGatewayDatabase, sqlite),
            ))
            ? Option.some(space.spaceId)
            : Option.none<string>()
        }).pipe(
          Effect.mapError((cause) =>
            transactionError("archived Space lookup", cause),
          ),
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.void,
              onSome: (spaceId) =>
                Effect.fail(
                  new AdmitSubmissionTenancyError({
                    code: SPACE_ARCHIVED,
                    message: spaceArchivedMessage(spaceId),
                  }),
                ),
            }),
          ),
        )

      const externalWithoutAgent = (
        task: ResolvedAdmitSubmissionCommand["task"],
      ) =>
        task.external !== undefined &&
        !(
          task.external.kind === "request" &&
          task.external.reviewer !== undefined
        )

      const runsAgent = (task: ResolvedAdmitSubmissionCommand["task"]) =>
        (task.executor === undefined || task.executor.kind === "agent") &&
        !externalWithoutAgent(task)

      const selectionAtCreate = (input: {
        readonly decoded: ResolvedAdmitSubmissionCommand
        readonly authority: TaskAdmissionAuthority
        readonly taskId: string
        readonly deferrable: boolean
      }) =>
        Effect.gen(function* () {
          const task = input.decoded.task
          if (
            Option.isNone(taskSelection) ||
            !runsAgent(task) ||
            input.authority.ownerPrincipal.kind === "collective"
          )
            return undefined
          const named = task.executionSelection?.selection
          const selected = yield* taskSelection.value
            .resolve({
              taskId: input.taskId,
              spaceId: input.decoded.identity.spaceId,
              personId: input.decoded.identity.personId,
              ownerPrincipal: input.authority.ownerPrincipal,
              named,
              deferrable: input.deferrable,
            })
            .pipe(
              Effect.mapError((cause) =>
                cause instanceof ModelDiscoveryUnavailable ||
                cause instanceof ModelRouteNotConnected
                  ? new AdmitSubmissionExecutionRefusedError({
                      code: cause.code,
                      message: cause.message,
                      cause,
                    })
                  : cause instanceof TaskStartRefused
                    ? new AdmitSubmissionExecutionRefusedError({
                        code: cause.code,
                        message: cause.message,
                      })
                    : transactionError("execution selection", cause),
              ),
            )
          if (Option.isNone(selected)) return undefined
          const { selection, fallback } = selected.value
          return (
            fallback === undefined
              ? {
                  source: task.executionSelection?.source ?? "default",
                  selection,
                }
              : { source: "default_fallback", selection, fallback }
          ) satisfies HostExecutionSelection
        })

      const prepareCommit = (
        command: AdmitSubmissionCommand,
        hostAuthority?: TaskAdmissionAuthority,
        stableIdentity = false,
        mintedTaskId?: string,
        hostRaised = false,
        selectionDeferrable = true,
      ) =>
        Effect.gen(function* () {
          const decoded = yield* Effect.try({
            try: () => decodeAdmitSubmissionCommand(command),
            catch: (cause) =>
              new AdmitSubmissionContractError({
                message: "AdmitSubmissionCommand failed schema validation.",
                cause,
              }),
          })
          const executor = decoded.task.executor
          if (
            executor?.kind === "program" &&
            "source" in executor &&
            executor.plugin !== undefined
          )
            return yield* new AdmitSubmissionContractError({
              message: `program_plugin_unread: an inline program cannot name plugin ${executor.plugin}; name the plugin's saved workflow instead, which the Space reads from the version it pins.`,
              cause: executor,
            })
          if (
            executor?.kind === "program" &&
            "source" in executor &&
            executor.saved !== undefined
          )
            return yield* new AdmitSubmissionContractError({
              message: `program_saved_unread: an inline program cannot carry the saved workflow label ${executor.saved}; name the saved workflow without a source instead, which the Space reads from its folder.`,
              cause: executor,
            })
          const authority = hostAuthority
            ? yield* Effect.try({
                try: () => decodeTaskAdmissionAuthority(hostAuthority),
                catch: (cause) =>
                  new AdmitSubmissionTenancyError({
                    code: "authority_resolution_failed",
                    message:
                      "Trusted host root Task admission authority failed schema validation.",
                    cause,
                  }),
              })
            : yield* resolveAdmissionAuthority({
                identity: decoded.identity,
              }).pipe(
                Effect.flatMap((local) =>
                  memberAuthorityInRoot({ authority: local, decoded }),
                ),
              )
          yield* refuseAnotherPrivateRoot({ authority, decoded })
          if (hostAuthority === undefined)
            yield* refuseAnotherPersonsRoot({ authority, decoded })
          const scope = yield* scopeKey({
            ownerPrincipal: authority.ownerPrincipal,
            identity: decoded.identity,
          })
          const key = yield* commandKey({
            scopeKey: scope,
            idempotencyKey: decoded.idempotencyKey,
          })
          const fingerprint = yield* sha256({
            command: decoded,
            ownerPrincipal: authority.ownerPrincipal,
            actingPrincipal: authority.actingPrincipal,
          })
          const existingRow = yield* db
            .select()
            .from(outerAdmitSubmissionCommands)
            .where(eq(outerAdmitSubmissionCommands.commandKey, key))
            .get()
            .pipe(
              Effect.mapError((cause) =>
                transactionError("prepared admission lookup", cause),
              ),
            )
          if (existingRow === undefined && !hostRaised)
            yield* refuseArchivedSpace({ decoded })
          const resolved =
            existingRow === undefined
              ? yield* resolveSavedProgramOf({
                  decoded,
                  ownerPrincipal: authority.ownerPrincipal,
                })
              : replayedCommand(decoded)
          if (stableIdentity && existingRow) {
            const existing = commandStateFromRow(existingRow)
            if (existing.commandFingerprint !== fingerprint) {
              return yield* Effect.fail(
                new AdmitSubmissionIdempotencyConflictError({
                  idempotencyKey: decoded.idempotencyKey,
                  commandKey: key,
                  message:
                    "The scoped idempotency key is already committed for a different admit-submission command.",
                }),
              )
            }
            return {
              decoded: resolved,
              authority,
              prepared: decodeAdmitSubmissionPreparedAdmission({
                schemaVersion:
                  ADMIT_SUBMISSION_PREPARED_ADMISSION_SCHEMA_VERSION,
                scopeKey: scope,
                commandKey: key,
                commandFingerprint: fingerprint,
                rootId: existing.result.rootRef.taskId,
                taskId: existing.result.taskRef.taskId,
                evidenceId: existing.result.originEvidenceRef.evidenceId,
                outboxId: existing.result.outboxId,
              }),
            }
          }
          const minted = (yield* Crypto.Crypto).randomUUIDv4
          const prepared = decodeAdmitSubmissionPreparedAdmission(
            withTaskOfTask(decoded.target, {
              schemaVersion: ADMIT_SUBMISSION_PREPARED_ADMISSION_SCHEMA_VERSION,
              scopeKey: scope,
              commandKey: key,
              commandFingerprint: fingerprint,
              taskId:
                mintedTaskId ??
                (stableIdentity ? `task:${key}` : `task:${yield* minted}`),
              evidenceId: stableIdentity
                ? `evidence:${key}`
                : `evidence:${yield* minted}`,
              outboxId: stableIdentity
                ? `admit-submission-outbox:${key}`
                : `admit-submission-outbox:${yield* minted}`,
            }),
          )
          const executionSelection =
            existingRow === undefined
              ? yield* selectionAtCreate({
                  decoded: resolved,
                  authority,
                  taskId: prepared.taskId,
                  deferrable: selectionDeferrable,
                })
              : undefined
          return {
            decoded: resolved,
            authority,
            prepared,
            ...(executionSelection === undefined ? {} : { executionSelection }),
          }
        })

      const releaseUnadmitted = (
        owner: ReturnType<
          typeof decodeTaskAdmissionAuthority
        >["ownerPrincipal"],
        claimedHere: ReadonlyArray<string>,
      ) =>
        Effect.gen(function* () {
          const holders = yield* Effect.serviceOption(TaskHolders)
          if (Option.isNone(holders)) return
          for (const taskId of claimedHere) {
            const place = yield* readTaskSpaceId({ taskId }).pipe(
              Effect.provideService(SqliteGatewayDatabase, sqlite),
            )
            if (place === undefined)
              yield* holders.value.release({
                owner,
                taskId,
                quietSince: Number.POSITIVE_INFINITY,
              })
          }
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning(
              "A claim made for a Task that was not admitted could not be released; the Task does not exist, so nothing runs under it.",
              { cause },
            ),
          ),
        )

      type IsolatedAdmission = { stamp?: string }
      const claimedFirst = (
        preparedCommit: {
          readonly decoded: ResolvedAdmitSubmissionCommand
          readonly authority: ReturnType<typeof decodeTaskAdmissionAuthority>
          readonly prepared: AdmitSubmissionPreparedAdmission
        },
        claimedHere: Array<string>,
        isolated: IsolatedAdmission,
      ) =>
        Effect.gen(function* () {
          const holders = yield* Effect.serviceOption(TaskHolders)
          if (Option.isNone(holders)) return
          const target = preparedCommit.decoded.target
          const minted = preparedCommit.prepared.taskId
          const bornFree = Effect.gen(function* () {
            const here = yield* holders.value.computer
            yield* holders.value.bear(
              preparedCommit.authority.ownerPrincipal,
              minted,
              taskBirthStamp(minted, here),
            )
          })
          const ownerHere = preparedCommit.authority.ownerPrincipal
          if (
            target.kind === "root" &&
            automaticChild(preparedCommit.decoded.origin)
          ) {
            if (!holders.value.holdsHere(minted)) yield* bornFree
            return
          }
          if (
            target.kind === "create_task" &&
            ownerHere.kind === "context_identity" &&
            ownerHere.contextIdentityId ===
              preparedCommit.decoded.identity.personId &&
            ownerHere.contextIdentityId === (yield* OfflineTaskOwner) &&
            !holders.value.holdsHere(minted)
          ) {
            yield* bornFree
            isolated.stamp = taskBirthStamp(
              minted,
              yield* holders.value.computer,
            )
            yield* Effect.logInfo(
              "A new personal Task can start under its local admission while the lead is away.",
              { code: "offline_task_admitted", taskId: minted },
            )
            return
          }
          if (target.kind !== "root" && !holders.value.holdsHere(minted)) {
            const free = yield* holders.value.freeClaimIn({
              owner: preparedCommit.authority.ownerPrincipal,
              spaceId: preparedCommit.decoded.identity.spaceId,
            })
            if (free.kind === "after") {
              yield* bornFree
              return
            }
          }
          const taskIds = new Set([
            preparedCommit.prepared.taskId,
            ...(target.kind === "root" ? [target.rootRef.taskId] : []),
          ])
          for (const taskId of taskIds)
            if (!holders.value.holdsHere(taskId)) {
              const claimed = yield* holders.value
                .claim({
                  owner: preparedCommit.authority.ownerPrincipal,
                  taskId,
                  atOnce: true,
                })
                .pipe(Effect.result)
              if (Result.isSuccess(claimed)) {
                claimedHere.push(taskId)
                continue
              }
              if (
                taskId === minted &&
                claimed.failure.code === "unavailable" &&
                (claimed.failure.unreached === true ||
                  asksToRunAgainOutside(claimed.failure))
              ) {
                yield* bornFree
                const owner = preparedCommit.authority.ownerPrincipal
                if (
                  target.kind === "create_task" &&
                  owner.kind === "context_identity" &&
                  owner.contextIdentityId ===
                    preparedCommit.decoded.identity.personId &&
                  claimed.failure.unreached === true &&
                  (yield* supportsOfflineTasks(sqlite, owner.contextIdentityId))
                )
                  isolated.stamp = taskBirthStamp(
                    minted,
                    yield* holders.value.computer,
                  )
                yield* Effect.logInfo(
                  "The new Task was admitted under its birth stamp.",
                  { code: "task_born_unclaimed", taskId },
                )
              }
            }
        })

      const commitPrepared = (preparedCommit: {
        readonly decoded: ResolvedAdmitSubmissionCommand
        readonly authority: ReturnType<typeof decodeTaskAdmissionAuthority>
        readonly prepared: AdmitSubmissionPreparedAdmission
        readonly admissionDisposition?: TaskAdmissionDisposition
        readonly admissionSpace?: SpaceRef
        readonly executionSelection?: HostExecutionSelection
        readonly readRestriction?: ReadonlyArray<string>
        readonly declaration?: TaskDeclaration
      }) => {
        const { decoded, authority, prepared, admissionDisposition } =
          preparedCommit
        const scope = prepared.scopeKey
        const key = prepared.commandKey
        const fingerprint = prepared.commandFingerprint

        const claimedHere: Array<string> = []
        const isolated: IsolatedAdmission = {}
        return claimedFirst(preparedCommit, claimedHere, isolated)
          .pipe(
            Effect.andThen(
              withSqliteTransaction(
                Effect.gen(function* () {
                  const tx = db
                  const tenancy =
                    sqliteTaskTenancyOwnerAtomicParticipantFactory.forTransaction(
                      sqlite,
                    )
                  const assertRootOwner = (assertedRootId: string) =>
                    tenancy
                      .assertOwner({
                        schemaVersion: TASK_TENANCY_OWNER_SCHEMA_VERSION,
                        rootRef: {
                          kind: "task",
                          taskId: assertedRootId,
                        },
                        ownerPrincipal: authority.ownerPrincipal,
                      })
                      .pipe(Effect.mapError(acceptTenancyError))
                  const existingRow = yield* tx
                    .select()
                    .from(outerAdmitSubmissionCommands)
                    .where(eq(outerAdmitSubmissionCommands.commandKey, key))
                    .get()
                  if (existingRow) {
                    const existing = commandStateFromRow(existingRow)
                    if (existing.commandFingerprint !== fingerprint) {
                      return yield* Effect.fail(
                        new AdmitSubmissionIdempotencyConflictError({
                          idempotencyKey: decoded.idempotencyKey,
                          commandKey: key,
                          message:
                            "The scoped idempotency key is already committed for a different admit-submission command.",
                        }),
                      )
                    }
                    return existing.result
                  }

                  const acceptedAt = yield* nowIso()
                  const { rootId, taskId, evidenceId, outboxId } = prepared
                  const taskFolderScope: TaskFolderScope = decoded.resourceScope
                  const taskFolderScopeRevisionId = `task_folder_scope_revision:${crypto.randomUUID()}`
                  const taskFolderScopeReceiptId = `receipt:${crypto.randomUUID()}`
                  const evidenceRef = originEvidenceRef({
                    taskId,
                    evidenceId,
                    kind: decoded.originEvidence.kind,
                  })

                  const selectedRoot = Option.getOrUndefined(
                    yield* rootQueries.getAdmittingRoot(rootId),
                  )
                  if (decoded.target.kind === "root" && !selectedRoot) {
                    return yield* Effect.fail(
                      new AdmitSubmissionTargetTaskMissingError({
                        rootId,
                        message: `Selected root Task ${rootId} does not exist.`,
                      }),
                    )
                  }
                  if (selectedRoot) yield* assertRootOwner(rootId)
                  const closure =
                    selectedRoot === undefined ? null : selectedRoot.closed
                  if (closure !== null) {
                    return yield* Effect.fail(
                      new AdmitSubmissionTargetTaskClosedError({
                        rootId,
                        outcome: closure.outcome,
                        commandKey: closure.commandId,
                        message: `Selected root Task ${rootId} closed as ${closure.outcome} and cannot accept new Tasks; continue in a new root Task linked to it.`,
                      }),
                    )
                  }

                  const memberActor =
                    (authority.source === "space_subtree_delegation" ||
                      authority.source === "space_membership") &&
                    authority.ownerPrincipal.kind === "context_identity" &&
                    authority.actingPrincipal.kind === "context_identity" &&
                    !ownerPrincipalRefsEqual(
                      authority.ownerPrincipal,
                      authority.actingPrincipal,
                    )
                  const selectedSpaceAccess = selectedRoot
                    ? yield* resolveTaskSpaceAccess({
                        rootId,
                        principal: memberActor
                          ? authority.actingPrincipal
                          : authority.ownerPrincipal,
                      }).pipe(
                        Effect.provideService(SqliteGatewayDatabase, sqlite),
                        Effect.provideService(SpaceRepository, spaceRepository),
                        Effect.mapError(
                          (cause) =>
                            new AdmitSubmissionRetentionBindingError({
                              rootId,
                              spaceId: decoded.identity.spaceId,
                              message: cause.message,
                            }),
                        ),
                      )
                    : undefined
                  const stableSpace = selectedSpaceAccess
                    ? selectedSpaceAccess.spaceId === decoded.identity.spaceId
                      ? selectedSpaceAccess
                      : undefined
                    : yield* tx
                        .select({ spaceId: outerUserSpaces.id })
                        .from(outerUserSpaces)
                        .where(
                          and(
                            eq(
                              outerUserSpaces.ownerPrincipalKind,
                              authority.ownerPrincipal.kind,
                            ),
                            eq(
                              outerUserSpaces.ownerPrincipalId,
                              stableOwnerPrincipalId(authority.ownerPrincipal),
                            ),
                            eq(outerUserSpaces.id, decoded.identity.spaceId),
                          ),
                        )
                        .get()
                  if (isAccountSpaceId(decoded.identity.spaceId)) {
                    return yield* Effect.fail(
                      new AdmitSubmissionAccountSpaceError({
                        spaceId: decoded.identity.spaceId,
                        message:
                          "The account Space holds no Tasks: an agent changes account settings through the account settings request, which the person approves.",
                      }),
                    )
                  }
                  if (!stableSpace) {
                    return yield* Effect.fail(
                      new AdmitSubmissionRetentionBindingError({
                        rootId,
                        spaceId: decoded.identity.spaceId,
                        message: selectedRoot
                          ? "Continuing root Task admission requires its exact active space Space."
                          : "root Task admission requires an exact immutable Space owner.",
                      }),
                    )
                  }
                  if (
                    preparedCommit.admissionSpace &&
                    preparedCommit.admissionSpace.spaceId !==
                      stableSpace.spaceId
                  ) {
                    return yield* Effect.fail(
                      new AdmitSubmissionRetentionBindingError({
                        rootId,
                        spaceId: decoded.identity.spaceId,
                        message:
                          "The standing root Task must retain the exact host-admitted source space.",
                      }),
                    )
                  }
                  const ownerMembershipId = selectedSpaceAccess
                    ? selectedSpaceAccess.membershipId
                    : null
                  const spaceMembershipId =
                    memberActor && !selectedSpaceAccess
                      ? (yield* resolveSpaceMemberAccess({
                          spaceId: stableSpace.spaceId,
                          principal: authority.actingPrincipal,
                        }).pipe(
                          Effect.provideService(SqliteGatewayDatabase, sqlite),
                          Effect.provideService(
                            SpaceRepository,
                            spaceRepository,
                          ),
                          Effect.mapError(
                            (cause) =>
                              new AdmitSubmissionRetentionBindingError({
                                rootId,
                                spaceId: decoded.identity.spaceId,
                                message: cause.message,
                              }),
                          ),
                        )).membershipId
                      : ownerMembershipId
                  if (memberActor && spaceMembershipId === null) {
                    return yield* Effect.fail(
                      new AdmitSubmissionRetentionBindingError({
                        rootId,
                        spaceId: decoded.identity.spaceId,
                        message:
                          "A member's Task is admitted only under that member's own active membership in the exact Space.",
                      }),
                    )
                  }

                  const inheritedRestrictions: Array<string> = [
                    ...(preparedCommit.readRestriction ?? []),
                  ]
                  for (const lineage of decoded.task.lineage ?? []) {
                    if (
                      crossRootLineage(lineage) ||
                      lineage.taskRef.kind !== "task"
                    ) {
                      continue
                    }
                    const lineageRow = yield* tx
                      .select()
                      .from(taskRows)
                      .where(eq(taskRows.taskId, lineage.taskRef.taskId))
                      .get()
                    if (!lineageRow || lineageRow.rootId !== rootId) {
                      return yield* Effect.fail(
                        new AdmitSubmissionLineageError({
                          taskId: lineage.taskRef.taskId,
                          expectedRootId: rootId,
                          actualRootId: lineageRow?.rootId ?? null,
                          message:
                            "root Task-local Task lineage must resolve to a Task owned by the selected root Task.",
                        }),
                      )
                    }
                    if (lineage.relation === "parent")
                      inheritedRestrictions.push(
                        ...decodeStoredRestriction(
                          lineageRow.readRestrictionJson,
                        ),
                      )
                    const lineageTask = yield* storedTaskOfRow(
                      sqlite,
                      lineageRow,
                    )
                    if (lineageTask.rootRef.taskId !== rootId) {
                      return yield* Effect.fail(
                        new AdmitSubmissionLineageError({
                          taskId: lineageTask.taskId,
                          expectedRootId: rootId,
                          actualRootId: lineageTask.rootRef.taskId,
                          message:
                            "root Task-local Task lineage cannot cross its structural root Task owner.",
                        }),
                      )
                    }
                  }

                  const openedUnder =
                    decoded.origin.kind === "user"
                      ? decoded.task.returnTo?.taskId
                      : undefined
                  const creatorTaskIds = [
                    ...new Set([
                      ...(decoded.task.lineage ?? []).flatMap((lineage) =>
                        lineage.taskRef.kind === "task" &&
                        lineage.taskRef.taskId !== openedUnder
                          ? [lineage.taskRef.taskId]
                          : [],
                      ),
                      ...(decoded.task.returnTo === undefined ||
                      openedUnder !== undefined
                        ? []
                        : [decoded.task.returnTo.taskId]),
                    ]),
                  ]
                  const callingTask =
                    openedUnder !== undefined &&
                    decoded.sender.kind === "task" &&
                    decoded.sender.taskId === openedUnder
                      ? decoded.sender
                      : undefined
                  const budgetCreatorTaskIds = new Set([
                    ...creatorTaskIds,
                    ...(callingTask === undefined ? [] : [callingTask.taskId]),
                  ])
                  let admittedBudgets = decoded.task.budgets
                  const budgetCreatorIds: Array<string> = []
                  const creatorTools: Array<{
                    readonly taskId: string
                    readonly tools: ReadonlyArray<string>
                  }> = []
                  let creatorReplyOnly = false
                  for (const creatorTaskId of budgetCreatorTaskIds) {
                    const createdTools = creatorTaskIds.includes(creatorTaskId)
                    const creatorRow = yield* tx
                      .select()
                      .from(taskRows)
                      .where(eq(taskRows.taskId, creatorTaskId))
                      .get()
                    if (!creatorRow) {
                      const sameSpaceCaller =
                        callingTask?.taskId === creatorTaskId &&
                        (callingTask.spaceId === undefined ||
                          callingTask.spaceId === decoded.identity.spaceId)
                      const returnsHere =
                        callingTask === undefined &&
                        decoded.task.returnTo?.taskId === creatorTaskId &&
                        (decoded.task.returnTo.route?.spaceId ??
                          decoded.identity.spaceId) === decoded.identity.spaceId
                      if (sameSpaceCaller || returnsHere)
                        budgetCreatorIds.push(creatorTaskId)
                      continue
                    }
                    const creatorTask = yield* storedTaskOfRow(
                      sqlite,
                      creatorRow,
                    )
                    const inherited = yield* inheritTaskBudgets({
                      requested: admittedBudgets,
                      creator: creatorTask,
                      parentTaskId: parentTaskIdOf({
                        lineage: decoded.task.lineage,
                      }),
                      spaceId: decoded.identity.spaceId,
                    }).pipe(
                      Effect.provideService(SqliteGatewayDatabase, sqlite),
                      Effect.mapError(
                        (cause) =>
                          new AdmitSubmissionContractError({
                            message: cause.message,
                            cause,
                          }),
                      ),
                    )
                    admittedBudgets = inherited.budgets
                    if (inherited.linked)
                      budgetCreatorIds.push(creatorTask.taskId)
                    if (!createdTools) continue
                    if (creatorTask.tools !== undefined)
                      creatorTools.push({
                        taskId: creatorTask.taskId,
                        tools: creatorTask.tools,
                      })
                    if (creatorTask.replyOnly === true) creatorReplyOnly = true
                  }
                  const admittedReplyOnly =
                    decoded.task.replyOnly === true || creatorReplyOnly
                      ? true
                      : undefined
                  for (const creator of creatorTools) {
                    const widenedTools = toolsOutside(
                      decoded.task.tools ?? [],
                      creator.tools,
                    )
                    if (widenedTools.length > 0)
                      return yield* new AdmitSubmissionContractError({
                        message: `tools_widened: a child Task's tools stay within its creator's, which do not include ${widenedTools.join(", ")}.`,
                        cause: { widenedTools, creatorTaskId: creator.taskId },
                      })
                  }
                  const admittedTools =
                    decoded.task.tools ??
                    creatorsToolsIntersection(
                      creatorTools.map((creator) => creator.tools),
                    )
                  const taskDependencies = uniqueDependencies([
                    ...(decoded.task.dependsOn ?? []),
                    ...(decoded.target.kind === "create_task"
                      ? (decoded.target.dependsOn ?? []).map((upstream) => ({
                          taskId: upstream.rootId,
                        }))
                      : []),
                  ])
                  for (const dependencyRef of taskDependencies) {
                    const dependencyRow = yield* tx
                      .select()
                      .from(taskRows)
                      .where(eq(taskRows.taskId, dependencyRef.taskId))
                      .get()
                    if (!dependencyRow) {
                      return yield* Effect.fail(
                        new AdmitSubmissionDependencyTaskMissingError({
                          taskId: dependencyRef.taskId,
                          message: `Upstream Task ${dependencyRef.taskId} does not exist.`,
                        }),
                      )
                    }
                    const dependencyTask = yield* storedTaskOfRow(
                      sqlite,
                      dependencyRow,
                    )
                    yield* assertRootOwner(dependencyTask.rootRef.taskId)
                  }

                  const turn: TaskTurnDraft = Object.assign(
                    {
                      turnId: `turn:${crypto.randomUUID()}`,
                      taskId,
                      sequence: 0,
                      origin: decoded.origin,
                      submission: decoded.submission,
                      appendedAt: acceptedAt,
                      evidenceRefs: [evidenceRef],
                    },
                    decoded.metadata
                      ? { metadata: decoded.metadata }
                      : undefined,
                  )
                  const {
                    [TASK_BUDGET_CREATORS_KEY]: _claimedCreators,
                    ...givenMetadata
                  } = { ...decoded.task.metadata, ...decoded.metadata }
                  const taskMetadata = {
                    ...givenMetadata,
                    admitSubmissionCommandKey: key,
                    ...(budgetCreatorIds.length === 0
                      ? {}
                      : { [TASK_BUDGET_CREATORS_KEY]: budgetCreatorIds }),
                  }
                  const rootTitle =
                    (decoded.target.kind === "create_task"
                      ? decoded.target.title
                      : undefined) ??
                    decoded.task.title ??
                    null
                  const namedExecution = (
                    preparedCommit.executionSelection ??
                    decoded.task.executionSelection
                  )?.selection
                  if (
                    namedExecution !== undefined &&
                    !externalWithoutAgent(decoded.task)
                  ) {
                    const refused = spaceExecutionRefusal(
                      yield* rulesStore.current(stableSpace.spaceId).pipe(
                        Effect.map(
                          (view) => view.rules.policies.executionDefaults,
                        ),
                        Effect.catchIf(
                          (cause) => cause.code === "rules_missing",
                          () => Effect.succeed(undefined),
                        ),
                        Effect.mapError(
                          (cause) =>
                            new AdmitSubmissionContractError({
                              message:
                                "The Space's current rules could not be read to check the Task's harness and model.",
                              cause,
                            }),
                        ),
                      ),
                      namedExecution,
                    )
                    if (refused !== undefined)
                      return yield* new AdmitSubmissionExecutionRefusedError(
                        refused,
                      )
                  }
                  const admittedAuthority = yield* admitSubmissionAuthority({
                    command: decoded,
                    ...(preparedCommit.executionSelection === undefined
                      ? {}
                      : {
                          hostExecutionSelection:
                            preparedCommit.executionSelection,
                        }),
                    commandKey: key,
                    rootId,
                    taskId,
                    existingRoot: Boolean(selectedRoot),
                    evidenceRef,
                    author: authority.actingPrincipal,
                    acceptedAt,
                  }).pipe(
                    Effect.provideService(
                      TaskAuthorityRepository,
                      rootAuthority,
                    ),
                    Effect.provideService(SqliteGatewayDatabase, sqlite),
                  )
                  const rulesPin = yield* currentSpaceRulesPin(
                    rulesStore,
                    stableSpace.spaceId,
                  ).pipe(
                    Effect.mapError(
                      (cause) =>
                        new AdmitSubmissionContractError({
                          message:
                            "The Space's current rules could not be pinned to the admitted Task.",
                          cause,
                        }),
                    ),
                  )
                  const runOff = shellTaskRunOff({
                    executor: decoded.task.executor,
                    tools: admittedTools,
                    policy: yield* rulesStore.current(stableSpace.spaceId).pipe(
                      Effect.map(
                        (view) => view.rules.policies.callableAdmission,
                      ),
                      Effect.catchIf(
                        (cause) => cause.code === "rules_missing",
                        () => Effect.succeed(undefined),
                      ),
                      Effect.mapError(
                        (cause) =>
                          new AdmitSubmissionContractError({
                            message:
                              "The Space's current rules could not be read to admit the Task.",
                            cause,
                          }),
                      ),
                    ),
                  })
                  if (runOff !== undefined)
                    return yield* new AdmitSubmissionContractError({
                      message: runOff,
                      cause: { code: "run_off" },
                    })
                  const admittedTriggers =
                    decoded.task.triggers === undefined
                      ? undefined
                      : yield* timedTaskTriggers({
                          triggers: decoded.task.triggers,
                          admittedAt: acceptedAt,
                        }).pipe(
                          Effect.provideService(
                            RuntimeSchedulerProviderService,
                            yield* scheduleProviderOrUnavailable,
                          ),
                          Effect.tap((triggers) =>
                            Effect.gen(function* () {
                              const rules =
                                rulesPin === undefined
                                  ? null
                                  : (yield* rulesStore
                                      .at({
                                        spaceId: stableSpace.spaceId,
                                        pin: rulesPin,
                                      })
                                      .pipe(
                                        Effect.mapError(
                                          (cause) =>
                                            new TaskTriggerAdmissionError({
                                              trigger: "rules",
                                              message:
                                                "The Space's pinned rules are unreadable.",
                                              cause,
                                            }),
                                        ),
                                      )).rules
                              return yield* admitTaskTriggerSources({
                                triggers,
                                task: decoded.task,
                                spaceId: stableSpace.spaceId,
                                personId: decoded.identity.personId,
                                rules,
                                prewarm:
                                  preparedCommit.declaration?.plugin ===
                                  PREWARM_PLUGIN_ID,
                              })
                            }),
                          ),
                          Effect.provideService(SqliteGatewayDatabase, sqlite),
                          Effect.provideService(LoadedPlugins, loadedPlugins),
                          Option.isSome(mcpRuntime)
                            ? Effect.provideService(
                                OuterMcpRuntime,
                                mcpRuntime.value,
                              )
                            : (admitting) => admitting,
                          Effect.mapError(
                            (cause) =>
                              new AdmitSubmissionContractError({
                                message: cause.message,
                                cause,
                              }),
                          ),
                        )
                  const taskRecordInput = Object.assign(
                    {
                      schemaVersion: TASK_SCHEMA_VERSION,
                      executionSelection: admittedAuthority.executionSelection,
                      goalRef: admittedAuthority.goalRef,
                      rootRef: { kind: "task", taskId: rootId },
                      taskId,
                      identity: decoded.identity,
                      origin: decoded.origin,
                      executor: decoded.task.executor ?? { kind: "agent" },
                      standing: decoded.task.standing,
                      dependsOn: taskDependencies,
                      returnTo: decoded.task.returnTo,
                      attempts: [],
                      initiatingEvidenceRefs: [evidenceRef],
                      currentOutputId: null,
                      lineage: [...(decoded.task.lineage ?? [])],
                      authority: { blockedReasons: [], grants: [] },
                      resources:
                        decoded.task.resources ??
                        defaultUserBudgetTaskResources(),
                      folderBindings: EMPTY_TASK_FOLDER_BINDING_SET,
                      settlement: null,
                      createdAt: acceptedAt,
                      updatedAt: acceptedAt,
                      metadata: taskMetadata,
                    },
                    rulesPin === undefined ? undefined : { rules: rulesPin },
                    decoded.task.title === undefined
                      ? undefined
                      : { title: decoded.task.title },
                    decoded.task.statusLine === undefined
                      ? undefined
                      : { statusLine: decoded.task.statusLine },
                    admittedTools === undefined
                      ? undefined
                      : { tools: admittedTools },
                    admittedReplyOnly === undefined
                      ? undefined
                      : { replyOnly: admittedReplyOnly },
                    preparedCommit.declaration === undefined
                      ? undefined
                      : { declaration: preparedCommit.declaration },
                    decoded.task.startFolderId === undefined
                      ? undefined
                      : { startFolderId: decoded.task.startFolderId },
                    decoded.task.cwd === undefined
                      ? undefined
                      : { cwd: decoded.task.cwd },
                    decoded.task.forkTurns === undefined
                      ? undefined
                      : { forkTurns: decoded.task.forkTurns },
                    decoded.task.instructions === undefined
                      ? undefined
                      : { instructions: decoded.task.instructions },
                    admittedBudgets === undefined
                      ? undefined
                      : { budgets: admittedBudgets },
                    decoded.task.detached === undefined
                      ? undefined
                      : { detached: decoded.task.detached },
                    decoded.task.wake === undefined
                      ? undefined
                      : { wake: decoded.task.wake },
                    decoded.task.external === undefined
                      ? undefined
                      : { external: decoded.task.external },
                    admittedTriggers === undefined
                      ? undefined
                      : { triggers: admittedTriggers },
                    decoded.task.consequenceClass
                      ? { consequenceClass: decoded.task.consequenceClass }
                      : undefined,
                    admissionDisposition ? { admissionDisposition } : undefined,
                    decoded.task.place
                      ? {
                          place:
                            decoded.task.place.list === undefined ||
                            decoded.task.place.pinnedAt !== undefined
                              ? decoded.task.place
                              : {
                                  ...decoded.task.place,
                                  pinnedAt: acceptedAt,
                                },
                        }
                      : undefined,
                  )

                  const taskRecord: TaskRecord =
                    decodeTaskRecord(taskRecordInput)
                  yield* putTaskRow({
                    database: sqlite,
                    task: taskRecord,
                    held: null,
                    placement: {
                      readRestrictionJson: JSON.stringify(
                        combineReadRestrictions(inheritedRestrictions),
                      ),
                    },
                  })
                  yield* forgetSpaceTasks(sqlite, stableSpace.spaceId)
                  const dependencyRows = dependencyRowValues({
                    dependentTaskId: taskId,
                    dependsOn: taskRecord.dependsOn,
                    at: acceptedAt,
                  })
                  if (dependencyRows.length > 0)
                    yield* tx
                      .insert(executionDependencies)
                      .values(dependencyRows)
                      .onConflictDoNothing()
                  let openedScope: TaskFolderScopeRevision | null = null
                  if (!selectedRoot) {
                    if (taskFolderScope.kind === "restricted") {
                      const admittedRegistrations = yield* tx
                        .select({
                          folderId: outerSpaceRegistrationRevisions.folderId,
                        })
                        .from(outerSpaceCurrentRegistrations)
                        .innerJoin(
                          outerSpaceRegistrationRevisions,
                          eq(
                            outerSpaceRegistrationRevisions.registrationRevisionId,
                            outerSpaceCurrentRegistrations.registrationRevisionId,
                          ),
                        )
                        .where(
                          and(
                            eq(
                              outerSpaceCurrentRegistrations.destinationSpaceId,
                              stableSpace.spaceId,
                            ),
                            eq(
                              outerSpaceRegistrationRevisions.family,
                              "folder",
                            ),
                            eq(
                              outerSpaceRegistrationRevisions.status,
                              "active",
                            ),
                            inArray(outerSpaceRegistrationRevisions.folderId, [
                              ...taskFolderScope.folderIds,
                            ]),
                          ),
                        )
                        .all()
                      const admittedFolderIds = new Set(
                        admittedRegistrations.flatMap(({ folderId }) =>
                          folderId === null ? [] : [folderId],
                        ),
                      )
                      if (
                        admittedRegistrations.length !==
                          taskFolderScope.folderIds.length ||
                        admittedFolderIds.size !==
                          taskFolderScope.folderIds.length ||
                        !taskFolderScope.folderIds.every((folderId) =>
                          admittedFolderIds.has(folderId),
                        )
                      ) {
                        return yield* Effect.fail(
                          new AdmitSubmissionRetentionBindingError({
                            rootId,
                            spaceId: decoded.identity.spaceId,
                            message:
                              "root Task folder scope may include only Folders with one active registration in its immutable destination Space.",
                          }),
                        )
                      }
                    }
                    yield* tx.insert(outerRootRetentionStates).values({
                      rootId,
                      terminalAt: null,
                      evaluatedAt: acceptedAt,
                    })
                    const folderScopeRevision = decodeTaskFolderScopeRevision({
                      schemaVersion: TASK_FOLDER_SCOPE_SCHEMA_VERSION,
                      revisionId: taskFolderScopeRevisionId,
                      rootRef: { kind: "task", taskId: rootId },
                      sequence: 1,
                      scope: taskFolderScope,
                      actor: authority.ownerPrincipal,
                      receiptId: taskFolderScopeReceiptId,
                      createdAt: acceptedAt,
                    })
                    openedScope = folderScopeRevision
                    const folderScopeReceipt = decodeSpaceFolderReceipt({
                      schemaVersion: SPACE_FOLDER_RECEIPT_SCHEMA_VERSION,
                      receiptId: taskFolderScopeReceiptId,
                      spaceId: stableSpace.spaceId,
                      subject: {
                        kind: "root",
                        rootRef: { kind: "task", taskId: rootId },
                      },
                      action: "root_scope_declared",
                      disposition: "completed",
                      actor: authority.ownerPrincipal,
                      folderId: null,
                      taskRef: null,
                      attemptId: null,
                      credentialBinding: null,
                      details: {
                        scope: taskFolderScope,
                        sequence: 1,
                      },
                      occurredAt: acceptedAt,
                    })
                    yield* tx.insert(outerRootFolderScopeRevisions).values({
                      revisionId: folderScopeRevision.revisionId,
                      rootId,
                      sequence: folderScopeRevision.sequence,
                      scopeKind: folderScopeRevision.scope.kind,
                      actorJson: sharedCanonicalJson(folderScopeRevision.actor),
                      receiptId: folderScopeRevision.receiptId,
                      sourceKey: `admit-submission:${key}`,
                      revisionJson: sharedCanonicalJson(folderScopeRevision),
                      createdAt: folderScopeRevision.createdAt,
                    })
                    yield* tx.insert(outerSpaceFolderReceipts).values({
                      receiptId: folderScopeReceipt.receiptId,
                      spaceId: folderScopeReceipt.spaceId,
                      folderId: null,
                      taskId: null,
                      action: folderScopeReceipt.action,
                      disposition: folderScopeReceipt.disposition,
                      receiptJson: sharedCanonicalJson(folderScopeReceipt),
                      occurredAt: folderScopeReceipt.occurredAt,
                    })
                  }
                  const turnPlace = {
                    rootId,
                    spaceId: stableSpace.spaceId,
                    owner: authority.ownerPrincipal,
                  }
                  const turnAuthor = {
                    kind: typedByPerson(decoded.origin)
                      ? ("person" as const)
                      : ("runtime" as const),
                    personId: decoded.identity.personId,
                  }
                  const commitTurn = conversation
                    .commitTurn({
                      taskId,
                      turn,
                      from: decoded.sender,
                      receiving: {
                        taskId,
                        spaceId: stableSpace.spaceId,
                        parentTaskId: parentTaskIdOf({
                          lineage: decoded.task.lineage,
                        }),
                        returnToTaskId: decoded.task.returnTo?.taskId,
                      },
                      author: turnAuthor,
                      place: turnPlace,
                    })
                    .pipe(
                      Effect.mapError(
                        (cause) =>
                          new AdmitSubmissionTransactionError({
                            stage: "turn_entry",
                            message:
                              "The person's turn could not be committed to its conversation stream.",
                            cause,
                          }),
                      ),
                    )

                  const result = decodeAdmitSubmissionResult({
                    schemaVersion: ADMIT_SUBMISSION_SCHEMA_VERSION,
                    idempotencyKey: decoded.idempotencyKey,
                    rootRef: { kind: "task", taskId: rootId },
                    taskRef: { kind: "task", taskId },
                    originEvidenceRef: evidenceRef,
                    outboxId,
                    acceptedAt,
                  })
                  const admissionGraph = admittedAuthority.graph
                  yield* commitTaskAdmitted({
                    journal,
                    place: {
                      spaceId: stableSpace.spaceId,
                      owner: authority.ownerPrincipal,
                    },
                    task: taskRecord,
                    goal: admittedAuthority.goal,
                    goalTurn: turn,
                    author: turnAuthor,
                    causes: yield* conversation
                      .turnCauses({
                        place: turnPlace,
                        personId: turnAuthor.personId,
                      })
                      .pipe(
                        Effect.mapError(
                          (cause) =>
                            new AdmitSubmissionTransactionError({
                              stage: "turn_entry",
                              message:
                                "What the person's turn follows could not be read for its Task's admission.",
                              cause,
                            }),
                        ),
                      ),
                    ...(selectedRoot === undefined && openedScope !== null
                      ? {
                          opensRoot: { title: rootTitle, scope: openedScope },
                        }
                      : {}),
                  }).pipe(
                    Effect.andThen(
                      admissionGraph === null
                        ? Effect.void
                        : commitTaskGraphRevised({
                            journal,
                            place: {
                              spaceId: stableSpace.spaceId,
                              owner: authority.ownerPrincipal,
                            },
                            revision: admissionGraph,
                            author: turnAuthor,
                          }),
                    ),
                    Effect.provideService(Crypto.Crypto, admissionCrypto),
                    Effect.mapError(
                      (cause) =>
                        new AdmitSubmissionTransactionError({
                          stage: "task_stream",
                          message:
                            "The Task's admission could not be committed to its stream.",
                          cause,
                        }),
                    ),
                  )
                  yield* commitTurn
                  if (isolated.stamp !== undefined)
                    yield* recordTaskContinuity(
                      sqlite,
                      {
                        ownerId: decoded.identity.personId,
                        spaceId: decoded.identity.spaceId,
                        taskId: taskRecord.taskId,
                      },
                      { localBirth: isolated.stamp },
                    ).pipe(
                      Effect.mapError(
                        (cause) =>
                          new AdmitSubmissionTransactionError({
                            stage: "task_stream",
                            message:
                              "The local Task's admission could not be saved.",
                            cause,
                          }),
                      ),
                    )
                  yield* announceTaskCommit(sqlite, taskRecord.taskId)
                  const state = decodeAdmitSubmissionCommandState({
                    schemaVersion:
                      ADMIT_SUBMISSION_COMMAND_STATE_SCHEMA_VERSION,
                    commandKey: key,
                    idempotencyKey: decoded.idempotencyKey,
                    ownerPrincipal: authority.ownerPrincipal,
                    actingPrincipal: authority.actingPrincipal,
                    authority: {
                      source: authority.source,
                      authorityRef: authority.authorityRef,
                    },
                    identity: decoded.identity,
                    commandFingerprint: fingerprint,
                    status: "committed",
                    result,
                    createdAt: acceptedAt,
                    committedAt: acceptedAt,
                  })
                  yield* tx.insert(outerAdmitSubmissionCommands).values({
                    commandKey: key,
                    rootId,
                    scopeKey: scope,
                    idempotencyKey: decoded.idempotencyKey,
                    commandFingerprint: fingerprint,
                    stateJson: sharedCanonicalJson(state),
                    createdAt: acceptedAt,
                    committedAt: acceptedAt,
                  })
                  yield* afterSqliteTransactionCommit(
                    eventBus
                      .publish(
                        admitSubmissionRuntimeEvent({
                          event: {
                            schemaVersion:
                              ADMIT_SUBMISSION_OUTBOX_SCHEMA_VERSION,
                            outboxId,
                            commandKey: key,
                            eventType: "task.submission.admitted",
                            result,
                            createdAt: acceptedAt,
                          },
                          task: taskRecord,
                        }),
                      )
                      .pipe(
                        Effect.catchCause((cause) =>
                          Effect.logWarning(
                            "An admitted Task was committed but its live update was not published.",
                            { outboxId, cause: Cause.pretty(cause) },
                          ),
                        ),
                        Effect.forkIn(deliveries),
                        Effect.asVoid,
                      ),
                    sqlite,
                    `admit-submission-outbox:${outboxId}`,
                  )
                  return result
                }),
                sqlite,
              ),
            ),
          )
          .pipe(
            Effect.mapError((error) =>
              error instanceof AdmitSubmissionAccountSpaceError ||
              error instanceof AdmitSubmissionContractError ||
              error instanceof AdmitSubmissionDependencyTaskMissingError ||
              error instanceof AdmitSubmissionExecutionRefusedError ||
              error instanceof AdmitSubmissionIdempotencyConflictError ||
              error instanceof AdmitSubmissionLineageError ||
              error instanceof AdmitSubmissionOwnershipError ||
              error instanceof AdmitSubmissionRetentionBindingError ||
              error instanceof AdmitSubmissionTenancyError ||
              error instanceof AdmitSubmissionTargetTaskClosedError ||
              error instanceof AdmitSubmissionTargetTaskMissingError ||
              error instanceof AdmitSubmissionTransactionError
                ? error
                : transactionError("transaction", error),
            ),
          )
          .pipe(
            Effect.onExit(() =>
              releaseUnadmitted(
                preparedCommit.authority.ownerPrincipal,
                claimedHere,
              ),
            ),
          )
      }

      const commit = (
        command: AdmitSubmissionCommand,
        hostAuthority?: TaskAdmissionAuthority,
        taskId?: string,
        hostRaised = false,
        selectionDeferrable = true,
      ) =>
        prepareCommit(
          command,
          hostAuthority,
          false,
          taskId,
          hostRaised,
          selectionDeferrable,
        ).pipe(Effect.flatMap(commitPrepared))

      const accept: AdmitSubmissionCommandServiceApi["accept"] = (command) =>
        Effect.gen(function* () {
          return yield* commit(command)
        })

      const acceptWithAuthority: AdmitSubmissionCommandServiceApi["acceptWithAuthority"] =
        ({ command, authority, taskId, hostRaised, selectionRequired }) =>
          Effect.gen(function* () {
            const result = yield* commit(
              command,
              authority,
              taskId,
              hostRaised === true,
              selectionRequired !== true,
            )
            return result
          })

      const acceptDeclared: AdmitSubmissionCommandServiceApi["acceptDeclared"] =
        (input) =>
          Effect.gen(function* () {
            if (
              input.command.target.kind !== "create_task" ||
              input.command.origin.kind !== "system" ||
              input.command.task.executor?.kind === "person"
            )
              return yield* Effect.fail(
                new AdmitSubmissionContractError({
                  message:
                    "A declared root is a new root Task the Space's converge creates, run by an agent or a program.",
                  cause: input.declaration,
                }),
              )
            const current = yield* prepareCommit(
              input.command,
              input.authority,
              true,
            )
            const result = yield* commitPrepared({
              ...current,
              declaration: input.declaration,
            })
            return result
          })

      const acceptDelegated: NonNullable<
        AdmitSubmissionCommandServiceApi["acceptDelegated"]
      > = (input) =>
        Effect.gen(function* () {
          if (input.request.operation !== "subtree_delegation") {
            return yield* Effect.fail(
              new AdmitSubmissionContractError({
                message:
                  "Delegated admission requires the host subtree-delegation operation.",
                cause: input.disposition.dispositionRef,
              }),
            )
          }
          yield* validateTaskEffectOperation(input)
          const fingerprint = yield* taskEffectAdmissionCommandFingerprint(
            input.command,
          )
          const current = yield* prepareCommit(
            input.command,
            input.authority,
            false,
            input.taskId,
          )
          const targetScope = input.request.sourceScope
          if (
            fingerprint !== input.request.commandFingerprint ||
            targetScope.kind !== "space" ||
            !ownerPrincipalRefsEqual(
              input.request.viewer,
              current.authority.actingPrincipal,
            )
          ) {
            return yield* Effect.fail(
              new AdmitSubmissionContractError({
                message:
                  "A delegated admission requires its exact host-admitted command, author, target Space and declared consequence.",
                cause: input.disposition.dispositionRef,
              }),
            )
          }
          const result = yield* commitPrepared({
            ...current,
            prepared: {
              ...current.prepared,
              commandFingerprint: yield* sha256({
                commandFingerprint: current.prepared.commandFingerprint,
                disposition: input.disposition,
              }),
            },
            admissionDisposition: input.disposition,
            admissionSpace: targetScope.space,
            readRestriction: (input.readRestriction ?? []).filter(
              (spaceId) => spaceId !== targetScope.space.spaceId,
            ),
          })
          return result
        }).pipe(
          Effect.catchTag("TaskEffectAdmissionError", (cause) =>
            Effect.fail(
              new AdmitSubmissionContractError({
                message: cause.message,
                cause,
              }),
            ),
          ),
        )

      const prepareReentrantAdmissionWithAuthority: NonNullable<
        AdmitSubmissionCommandServiceApi["prepareReentrantAdmissionWithAuthority"]
      > = ({ command, authority }) =>
        prepareCommit(command, authority, true).pipe(
          Effect.map(({ prepared }) => prepared),
        )

      const prepareReentrantAdmission: NonNullable<
        AdmitSubmissionCommandServiceApi["prepareReentrantAdmission"]
      > = (command) =>
        prepareCommit(command, undefined, true).pipe(
          Effect.map(({ prepared }) => prepared),
        )

      const acceptPreparedCommit = (
        command: AdmitSubmissionCommand,
        rawPrepared: AdmitSubmissionPreparedAdmission,
        authority?: TaskAdmissionAuthority,
      ) =>
        Effect.gen(function* () {
          const supplied = yield* Effect.try({
            try: () => decodeAdmitSubmissionPreparedAdmission(rawPrepared),
            catch: (cause) =>
              new AdmitSubmissionContractError({
                message:
                  "Prepared admit-submission admission identity failed schema validation.",
                cause,
              }),
          })
          const current = yield* prepareCommit(command, authority, true)
          if (!preparedAdmissionsEqual(supplied, current.prepared)) {
            return yield* Effect.fail(
              new AdmitSubmissionContractError({
                message:
                  "Prepared admit-submission admission identity is not current for the exact command and authority.",
                cause: { supplied, expected: current.prepared },
              }),
            )
          }
          const result = yield* commitPrepared(current)
          return result
        })

      const acceptPrepared: NonNullable<
        AdmitSubmissionCommandServiceApi["acceptPrepared"]
      > = ({ command, prepared }) => acceptPreparedCommit(command, prepared)

      const acceptPreparedWithAuthority: NonNullable<
        AdmitSubmissionCommandServiceApi["acceptPreparedWithAuthority"]
      > = ({ command, authority, prepared }) =>
        acceptPreparedCommit(command, prepared, authority)

      return AdmitSubmissionCommandService.of({
        acceptDeclared,
        acceptDelegated,
        accept,
        acceptWithAuthority,
        prepareReentrantAdmission,
        acceptPrepared,
        prepareReentrantAdmissionWithAuthority,
        acceptPreparedWithAuthority,
        getCommandState,
        lookupCommandKey,
      })
    }),
  )
}

export const admitSubmissionCommandServiceLayer =
  makeAdmitSubmissionCommandServiceLayer()
