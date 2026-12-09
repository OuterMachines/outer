import { TaskAuthorityContextSchema } from "#outer/task/authority/context"
import {
  type ComputerIdentityRef,
  ComputerIdentityRefSchema,
} from "@outer/gate/contracts/computer-identity"
import {
  TaskEvidenceRefSchema,
  type TaskRecord,
  TaskRecordSchema,
} from "@outer/gate/contracts/task"
import {
  WorkspaceAccessModeSchema,
  WorkspaceRootRoleSchema,
} from "@outer/gate/contracts/workspace"
import { WorkspaceAuthorityService } from "@outer/services/workspace"
import { Data, Effect, Context as EffectContext, Layer, Schema } from "effect"
import type { TaskAuthorityContext } from "#outer/task/authority/context"

export const TASK_WORKSPACE_BOUNDARY_SCHEMA_VERSION =
  "task-workspace-boundary.v1" as const

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const UnknownRecordSchema = Schema.Record(Schema.String, Schema.Unknown)

const retiredRootKey = (left: string, right: string) => `${left}${right}`

const retiredConversationRootKey = retiredRootKey("ses", "sionId")
const retiredExecutionRootKey = retiredRootKey("run", "Id")

/**
 * Identifies whose root a grant is being written for.
 *
 * `task` is the existing behaviour and stays the default — a root the Task owns,
 * visible to every Invocation under it. `invocation` says the root is the
 * DECLARING Invocation's own workspace, and is the only thing in this boundary
 * that makes a root per-Invocation: the grant is written narrowed to that
 * Invocation's execution, so a sibling Invocation's reflection does not return
 * it and cannot mistake it for a tree it may read or promote.
 *
 * It is a declaration rather than an inference off `authorityContext`, because
 * an Invocation is entitled to grant a Task-owned root while holding invocation
 * authority — a grant that silently became per-Invocation because an Invocation
 * happened to be in context would strand roots the Task meant to share.
 */
const TaskWorkspaceGrantOwnerSchema = Schema.Literals(["task", "attempt"])

export const TaskWorkspaceGrantInputSchema = Schema.Struct({
  task: TaskRecordSchema,
  authorityContext: TaskAuthorityContextSchema,
  hostPath: NonEmptyStringSchema,
  targetPath: Schema.optional(Schema.NullOr(NonEmptyStringSchema)),
  accessMode: WorkspaceAccessModeSchema,
  rootRole: Schema.optional(WorkspaceRootRoleSchema),
  grantedFor: Schema.optional(TaskWorkspaceGrantOwnerSchema),
  siteRef: Schema.optional(Schema.NullOr(ComputerIdentityRefSchema)),
  sourceId: Schema.optional(NonEmptyStringSchema),
  evidenceRefs: Schema.Array(TaskEvidenceRefSchema),
  metadata: Schema.optional(UnknownRecordSchema),
  [retiredConversationRootKey]: Schema.optional(Schema.Never),
  [retiredExecutionRootKey]: Schema.optional(Schema.Never),
})
/**
 * Named off the schema's *encoded* side, because that is the face a caller holds
 * and the face `grantAccessRoot` decodes *from* — the body's first act is
 * `Schema.decodeUnknownEffect(TaskWorkspaceGrantInputSchema)`, so the Type side
 * is the decode's output, not this method's input. `TaskRecordSchema` is the one
 * sub-schema here whose two faces differ, and they differ at exactly one leaf:
 * `OuterAddressSchema` brands on the Type side only, so the decoded `task`
 * carries a `Brand<"OuterAddress">` on `action.binding.callableRef` that the
 * encoded `TaskView` every caller passes does not. Same the implementation finding as the
 * previous distro repair — name the type once, off the parent — in a different
 * position: the parent of a whole-Task parameter is the method's own input
 * schema, so this is an encoded-face alias rather than an indexed access off
 * `TaskView`.  put the other three input aliases in this file on the
 * same face, so the module now carries one idiom.
 */
export type TaskWorkspaceGrantInput = Schema.Codec.Encoded<
  typeof TaskWorkspaceGrantInputSchema
>

export const TaskWorkspaceFileAccessInputSchema = Schema.Struct({
  task: TaskRecordSchema,
  authorityContext: TaskAuthorityContextSchema,
  requestedPath: NonEmptyStringSchema,
  requiredAccessMode: Schema.optional(WorkspaceAccessModeSchema),
  siteRef: Schema.optional(Schema.NullOr(ComputerIdentityRefSchema)),
  evidenceRefs: Schema.Array(TaskEvidenceRefSchema),
  [retiredConversationRootKey]: Schema.optional(Schema.Never),
  [retiredExecutionRootKey]: Schema.optional(Schema.Never),
})
/** Encoded, for the same reason as {@link TaskWorkspaceGrantInput}. */
export type TaskWorkspaceFileAccessInput = Schema.Codec.Encoded<
  typeof TaskWorkspaceFileAccessInputSchema
>

const TaskWorkspaceSourceRefSchema = Schema.Struct({
  grantId: NonEmptyStringSchema,
  siteRef: Schema.NullOr(ComputerIdentityRefSchema),
  sourceKind: NonEmptyStringSchema,
  sourceId: Schema.NullOr(NonEmptyStringSchema),
  producerKind: Schema.NullOr(NonEmptyStringSchema),
  producerId: Schema.NullOr(NonEmptyStringSchema),
})

export const TaskWorkspaceGrantSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_WORKSPACE_BOUNDARY_SCHEMA_VERSION),
  grantId: NonEmptyStringSchema,
  taskId: NonEmptyStringSchema,
  /**
   * The Invocation this root was granted to, or `null` when the Task
   * owns it. Task vocabulary, deliberately: the narrowing the grant is actually
   * written under is an execution id, and it never leaves this boundary.
   */
  attemptId: Schema.NullOr(NonEmptyStringSchema),
  personId: NonEmptyStringSchema,
  spaceId: NonEmptyStringSchema,
  siteRef: Schema.NullOr(ComputerIdentityRefSchema),
  hostPath: NonEmptyStringSchema,
  canonicalHostPath: NonEmptyStringSchema,
  targetPath: Schema.NullOr(NonEmptyStringSchema),
  accessMode: WorkspaceAccessModeSchema,
  rootRole: WorkspaceRootRoleSchema,
  evidenceRefs: Schema.Array(TaskEvidenceRefSchema),
  metadata: Schema.optional(UnknownRecordSchema),
})
export type TaskWorkspaceGrant = Schema.Schema.Type<
  typeof TaskWorkspaceGrantSchema
>

export const TaskWorkspaceFileAccessDecisionSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_WORKSPACE_BOUNDARY_SCHEMA_VERSION),
  taskId: NonEmptyStringSchema,
  attemptId: NonEmptyStringSchema,
  requestedPath: NonEmptyStringSchema,
  requiredAccessMode: WorkspaceAccessModeSchema,
  root: TaskWorkspaceSourceRefSchema,
  evidenceRefs: Schema.Array(TaskEvidenceRefSchema),
})
export type TaskWorkspaceFileAccessDecision = Schema.Schema.Type<
  typeof TaskWorkspaceFileAccessDecisionSchema
>

/**
 * Measure one file: its whole-file byte length, a content hash, a line count, and
 * — only when the file is small enough and the snapshot's budget allows — its
 * text, so the delta can be diffed rather than counted.
 *
 * A file over the hash limit is measured over its leading bytes and says
 * `bounded_prefix`, streamed rather than read, so no single file can be pulled
 * whole into memory to be hashed.
 */
export const decodeTaskWorkspaceGrantInput = Schema.decodeUnknownSync(
  TaskWorkspaceGrantInputSchema,
)
export const decodeTaskWorkspaceFileAccessInput = Schema.decodeUnknownSync(
  TaskWorkspaceFileAccessInputSchema,
)

export class TaskWorkspaceBoundaryError extends Data.TaggedError(
  "TaskWorkspaceBoundaryError",
)<{
  readonly reason: string
  readonly taskId?: string
  readonly attemptId?: string
}> {}

export type TaskWorkspaceBoundaryServiceApi = {
  readonly grantAccessRoot: (
    input: TaskWorkspaceGrantInput,
  ) => Effect.Effect<TaskWorkspaceGrant, import("../errors.js").TaskShellError>
  readonly assertFileAccess: (
    input: TaskWorkspaceFileAccessInput,
  ) => Effect.Effect<
    TaskWorkspaceFileAccessDecision,
    import("../errors.js").TaskShellError
  >
}

export class TaskWorkspaceBoundaryService extends EffectContext.Service<
  TaskWorkspaceBoundaryService,
  TaskWorkspaceBoundaryServiceApi
>()("@outer/distro/TaskWorkspaceBoundaryService") {}

function hasTaskSubject(context: TaskAuthorityContext, taskId: string) {
  return context.subjects.some(
    (subject) => subject.kind === "task" && subject.taskId === taskId,
  )
}

function hasAttemptSubject(context: TaskAuthorityContext, taskId: string) {
  return context.subjects.some(
    (subject) =>
      subject.kind === "attempt" &&
      subject.taskId === taskId &&
      subject.attemptId === context.attemptId,
  )
}

function requireTaskAuthority(input: {
  readonly task: TaskRecord
  readonly context: TaskAuthorityContext
  readonly attemptRequired?: boolean
}) {
  if (
    input.context.taskId !== input.task.taskId ||
    !hasTaskSubject(input.context, input.task.taskId)
  ) {
    return Effect.fail(
      new TaskWorkspaceBoundaryError({
        reason: "Workspace access requires matching Task authority.",
        taskId: input.task.taskId,
      }),
    )
  }
  if (input.attemptRequired && !input.context.attemptId) {
    return Effect.fail(
      new TaskWorkspaceBoundaryError({
        reason: "Workspace access requires invocation authority.",
        taskId: input.task.taskId,
      }),
    )
  }
  if (
    input.attemptRequired &&
    !hasAttemptSubject(input.context, input.task.taskId)
  ) {
    return Effect.fail(
      new TaskWorkspaceBoundaryError({
        reason: "Workspace access requires an invocation authority subject.",
        taskId: input.task.taskId,
        attemptId: input.context.attemptId,
      }),
    )
  }
  return Effect.void
}

function sourceRef(root: {
  readonly grantId: string
  readonly siteRef?: ComputerIdentityRef | null
  readonly sourceKind: string
  readonly sourceId: string | null
  readonly producerKind: string | null
  readonly producerId: string | null
}) {
  return {
    grantId: root.grantId,
    siteRef: root.siteRef ?? null,
    sourceKind: root.sourceKind,
    sourceId: root.sourceId,
    producerKind: root.producerKind,
    producerId: root.producerId,
  }
}

function siteMetadata(siteRef: ComputerIdentityRef | null) {
  return { siteRef }
}

/** The Invocation an authority context declares, or `null` for Task authority. */
function declaringAttemptId(context: TaskAuthorityContext): string | null {
  return context.attemptId?.trim() || null
}

/**
 * The execution narrowing an Invocation's own workspace grants carry.
 *
 * A Task Invocation *is* its own execution. The runtime runner queues it with
 * `runId: attempt.attemptId` (`task/invocation/runtime-runner.ts:277`), so
 * every run-scoped grant written for an Invocation — by the sandbox input path
 * or by this boundary's own `grantAccessRoot` — is keyed on the invocation id.
 * The narrowing therefore needs no lookup and no new identifier: the id this
 * boundary already holds IS it.
 *
 * Passing it is the whole routing fix. `grantAppliesToResolveInput`
 * (`workspace/workspace-authority-service.ts:117-122`) drops every thread- and
 * run-scoped grant when the reader states neither, so a Task boundary that
 * declined the narrowing filtered the Invocation's own tree out of the very read
 * that has to compare it. Stated once, here, and spread into the three reads
 * that resolve roots — reflection, access assertion and runner mounts — because
 * a boundary that reflects a root it then refuses to open is not a boundary.
 *
 * This is the only place in the file that names an execution id, and nothing it
 * returns leaves the boundary: every result is stated in Task vocabulary.
 */
function attemptWorkspaceNarrowing(attemptId: string | null) {
  return attemptId ? { runId: attemptId } : {}
}

const taskWorkspaceBoundaryServiceLayerBase = Layer.effect(
  TaskWorkspaceBoundaryService,
  Effect.gen(function* () {
    const authority = yield* WorkspaceAuthorityService

    return TaskWorkspaceBoundaryService.of({
      grantAccessRoot: (rawInput) =>
        Effect.gen(function* () {
          const input = yield* Schema.decodeUnknownEffect(
            TaskWorkspaceGrantInputSchema,
          )(rawInput)
          // A root granted to an Invocation needs that Invocation's
          // authority, not merely the Task's — the narrowing it is written under
          // is the Invocation's own execution, and no other subject may claim it.
          const grantedFor = input.grantedFor ?? "task"
          yield* requireTaskAuthority({
            task: input.task,
            context: input.authorityContext,
            attemptRequired: grantedFor === "attempt",
          })
          const stagedForAttempt =
            grantedFor === "attempt"
              ? declaringAttemptId(input.authorityContext)
              : null
          const siteRef = input.siteRef ?? null
          const grant = yield* authority.grantAccessRoot({
            personId: input.task.identity.personId,
            spaceId: input.task.identity.spaceId,
            siteRef,
            // The one place the routing is written down: a Task-owned root stays
            // service-scoped and visible to every Invocation, an Invocation-owned
            // root is scoped to that Invocation's execution so the reflection
            // returns it to its own Invocation and to no sibling.
            scope: stagedForAttempt ? "run" : "service",
            ...attemptWorkspaceNarrowing(stagedForAttempt),
            rootRole: input.rootRole ?? "additional",
            sourceKind: "permission_grant",
            sourceId:
              input.sourceId ??
              (stagedForAttempt
                ? `invocation:${stagedForAttempt}`
                : `task:${input.task.taskId}`),
            producerKind: "core",
            producerId: "task-workspace-boundary",
            hostPath: input.hostPath,
            targetPath: input.targetPath ?? null,
            accessMode: input.accessMode,
            metadata: {
              ...input.metadata,
              taskId: input.task.taskId,
              authority: stagedForAttempt ? "task-invocation" : "task",
              ...(stagedForAttempt ? { attemptId: stagedForAttempt } : {}),
              ...siteMetadata(siteRef),
              evidenceRefs: input.evidenceRefs.map((ref) => ref.evidenceId),
            },
          })
          return {
            schemaVersion: TASK_WORKSPACE_BOUNDARY_SCHEMA_VERSION,
            grantId: grant.id,
            taskId: input.task.taskId,
            attemptId: stagedForAttempt,
            personId: grant.personId,
            spaceId: grant.spaceId,
            siteRef: grant.siteRef,
            hostPath: grant.hostPath,
            canonicalHostPath: grant.canonicalHostPath,
            targetPath: grant.targetPath,
            accessMode: grant.accessMode,
            rootRole: grant.rootRole,
            evidenceRefs: [],
            metadata: {
              sourceKind: grant.sourceKind,
              sourceId: grant.sourceId,
            },
          }
        }),
      assertFileAccess: (rawInput) =>
        Effect.gen(function* () {
          const input = yield* Schema.decodeUnknownEffect(
            TaskWorkspaceFileAccessInputSchema,
          )(rawInput)
          yield* requireTaskAuthority({
            task: input.task,
            context: input.authorityContext,
            attemptRequired: true,
          })
          const siteRef = input.siteRef ?? null
          const state = yield* authority.assertAccess({
            personId: input.task.identity.personId,
            spaceId: input.task.identity.spaceId,
            siteRef,
            // The same narrowing the reflection reads under. Without it
            // an Invocation could reflect its own root and then be refused every
            // path inside it.
            ...attemptWorkspaceNarrowing(
              declaringAttemptId(input.authorityContext),
            ),
            requestedPath: input.requestedPath,
            requiredAccessMode: input.requiredAccessMode ?? "read",
          })
          const root =
            state.accessRoots.find((candidate) =>
              input.requestedPath.startsWith(candidate.canonicalHostPath),
            ) ?? state.primaryAccessRoot
          if (!root) {
            return yield* Effect.fail(
              new TaskWorkspaceBoundaryError({
                reason: "Workspace grant resolved without an access root.",
                taskId: input.task.taskId,
                attemptId: input.authorityContext.attemptId,
              }),
            )
          }
          return {
            schemaVersion: TASK_WORKSPACE_BOUNDARY_SCHEMA_VERSION,
            taskId: input.task.taskId,
            attemptId: input.authorityContext.attemptId ?? "",
            requestedPath: input.requestedPath,
            requiredAccessMode: input.requiredAccessMode ?? "read",
            root: sourceRef(root),
            evidenceRefs: [],
          }
        }),
    })
  }),
)

export const taskWorkspaceBoundaryServiceLayer =
  taskWorkspaceBoundaryServiceLayerBase
