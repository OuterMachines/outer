import { TaskSnapshotSchema } from "@outer/gate/contracts/task-commands"
import { TaskGoalRefSchema } from "@outer/gate/contracts/root-goal"
import {
  CollectiveContextRefSchema,
  CollectiveMembershipIdSchema,
} from "@outer/gate/contracts/collective-context"
import { ContextIdentityIdSchema } from "@outer/gate/contracts/context-identity"
import { decodeUnknownSyncWithVersionGuard } from "@outer/gate/contracts/schema-version"
import { ShareDisclosureTierSchema } from "@outer/gate/contracts/share-disclosure"
import { ShareDisclosureNarrativeItemSchema } from "@outer/gate/contracts/share-disclosure-projection"
import { TaskRefSchema } from "@outer/gate/contracts/task-refs"
import { RootStatusSchema } from "@outer/gate/contracts/task-tree"
import {
  TaskEvidenceRefSchema,
  TaskStatusSchema,
} from "@outer/gate/contracts/task"
import { Schema } from "effect"

export const COLLECTIVE_ACTIVITY_SCHEMA_VERSION =
  "collective-activity.v1" as const

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))

export const CollectiveActivityTaskProjectionSchema = Schema.Struct({
  rootRef: TaskRefSchema,
  taskRef: TaskRefSchema,
  goalRef: TaskGoalRefSchema,
  status: TaskStatusSchema,
  activityNarrative: Schema.Array(ShareDisclosureNarrativeItemSchema),
  evidenceRefs: Schema.Array(TaskEvidenceRefSchema),
}).check(
  Schema.makeFilter((task) => {
    if (task.goalRef.rootId !== task.rootRef.taskId) {
      return "Collective activity Task must belong to its exact root Task."
    }
    const exactTaskRef = task.taskRef
    if (exactTaskRef.taskId !== task.goalRef.taskId) {
      return "Collective activity may project only canonical Task roots."
    }
    if (task.evidenceRefs.some((ref) => ref.taskId !== exactTaskRef.taskId)) {
      return "Collective activity Evidence must remain inside its exact Task."
    }
    return undefined
  }),
)
export type CollectiveActivityTaskProjection = Schema.Codec.Encoded<
  typeof CollectiveActivityTaskProjectionSchema
>

export const CollectiveActivityRootProjectionSchema = Schema.Struct({
  ownerPrincipal: CollectiveContextRefSchema,
  rootRef: TaskRefSchema,
  disclosureTier: ShareDisclosureTierSchema,
  displayLabel: Schema.optional(NonEmptyStringSchema),
  status: Schema.optional(RootStatusSchema),
  goalSummary: Schema.optional(NonEmptyStringSchema),
  currentResult: Schema.optional(TaskSnapshotSchema.fields.result),
  tasks: Schema.Array(CollectiveActivityTaskProjectionSchema),
  evidenceRefs: Schema.Array(TaskEvidenceRefSchema),
}).check(
  Schema.makeFilter((taskTree) => {
    if (
      taskTree.tasks.some(
        (task) => task.rootRef.taskId !== taskTree.rootRef.taskId,
      )
    ) {
      return "Collective activity may include only Tasks admitted by the exact root Task."
    }
    if (taskTree.disclosureTier === "exists") {
      return taskTree.status === undefined &&
        taskTree.goalSummary === undefined &&
        taskTree.currentResult === undefined &&
        taskTree.tasks.length === 0 &&
        taskTree.evidenceRefs.length === 0
        ? undefined
        : "Exists disclosure may expose only the identity and label of a collective's root Task."
    }
    if (taskTree.status === undefined) {
      return "Status-or-higher collective disclosure requires root Task lifecycle."
    }
    if (taskTree.disclosureTier === "status") {
      return taskTree.goalSummary === undefined &&
        taskTree.tasks.length === 0 &&
        taskTree.evidenceRefs.length === 0
        ? undefined
        : "Status disclosure cannot expose root Task narrative, Task, or Evidence."
    }
    if (
      taskTree.goalSummary === undefined ||
      (taskTree.disclosureTier === "activity-narrative" &&
        (taskTree.evidenceRefs.length > 0 ||
          taskTree.tasks.some((task) => task.evidenceRefs.length > 0)))
    ) {
      return "Collective narrative and Evidence fields must follow the exact disclosure tier."
    }
    return undefined
  }),
)
export type CollectiveActivityRootProjection = Schema.Codec.Encoded<
  typeof CollectiveActivityRootProjectionSchema
>
export const CollectiveActivityProjectionV1Schema = Schema.Struct({
  schemaVersion: Schema.Literal(COLLECTIVE_ACTIVITY_SCHEMA_VERSION),
  collective: CollectiveContextRefSchema,
  collectiveDisplayName: NonEmptyStringSchema,
  membershipId: CollectiveMembershipIdSchema,
  currentContextIdentityId: ContextIdentityIdSchema,
  disclosureTier: ShareDisclosureTierSchema,
  taskTrees: Schema.Array(CollectiveActivityRootProjectionSchema),
}).check(
  Schema.makeFilter((projection) => {
    if (
      projection.taskTrees.some(
        (taskTree) =>
          taskTree.ownerPrincipal.collectiveContextId !==
            projection.collective.collectiveContextId ||
          taskTree.disclosureTier !== projection.disclosureTier,
      )
    ) {
      return "Collective activity may project only exact collective-owned root Tasks in canonical order."
    }
    return undefined
  }),
)
export type CollectiveActivityProjectionV1 = Schema.Codec.Encoded<
  typeof CollectiveActivityProjectionV1Schema
>

export const CollectiveActivityManagementSnapshotV1Schema = Schema.Struct({
  schemaVersion: Schema.Literal(COLLECTIVE_ACTIVITY_SCHEMA_VERSION),
  currentContextIdentityId: ContextIdentityIdSchema,
  collectives: Schema.Array(CollectiveActivityProjectionV1Schema),
}).check(
  Schema.makeFilter((snapshot) => {
    const ids = snapshot.collectives.map(
      (projection) => projection.collective.collectiveContextId,
    )
    return snapshot.collectives.every(
      (projection) =>
        projection.currentContextIdentityId ===
        snapshot.currentContextIdentityId,
    ) && new Set(ids).size === ids.length
      ? undefined
      : "Collective activity snapshot must contain one projection per collective for the exact authenticated context."
  }),
)
export type CollectiveActivityManagementSnapshotV1 = Schema.Codec.Encoded<
  typeof CollectiveActivityManagementSnapshotV1Schema
>

export const decodeCollectiveActivityProjectionV1 =
  decodeUnknownSyncWithVersionGuard({
    schema: CollectiveActivityProjectionV1Schema,
    schemaName: "CollectiveActivityProjectionV1",
    supportedVersion: COLLECTIVE_ACTIVITY_SCHEMA_VERSION,
  })

export const decodeCollectiveActivityManagementSnapshotV1 =
  decodeUnknownSyncWithVersionGuard({
    schema: CollectiveActivityManagementSnapshotV1Schema,
    schemaName: "CollectiveActivityManagementSnapshotV1",
    supportedVersion: COLLECTIVE_ACTIVITY_SCHEMA_VERSION,
  })

export const CollectiveActivityProjectionSchema =
  CollectiveActivityProjectionV1Schema
export const CollectiveActivityManagementSnapshotSchema =
  CollectiveActivityManagementSnapshotV1Schema

export type CollectiveActivityProjection = CollectiveActivityProjectionV1
export type CollectiveActivityManagementSnapshot =
  CollectiveActivityManagementSnapshotV1

export const decodeCollectiveActivityProjection =
  decodeCollectiveActivityProjectionV1
export const decodeCollectiveActivityManagementSnapshot =
  decodeCollectiveActivityManagementSnapshotV1
