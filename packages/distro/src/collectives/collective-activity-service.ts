import {
  taskSnapshotStatus,
  taskSnapshotTitle,
} from "@outer/gate/contracts/task-commands"
import type { TaskSnapshot } from "@outer/gate/contracts/task-commands"
import {
  COLLECTIVE_ACTIVITY_SCHEMA_VERSION,
  CollectiveActivityManagementSnapshotSchema,
  type CollectiveActivityProjection,
  CollectiveActivityProjectionSchema,
} from "@outer/gate/contracts/collective-activity"
import type { CollectiveMembership } from "@outer/gate/contracts/collective-context"
import {
  type ContextIdentityRef,
  ContextIdentityRefSchema,
} from "@outer/gate/contracts/context-identity"
import {
  type ShareDisclosureTier,
  shareDisclosureTierRank,
} from "@outer/gate/contracts/share-disclosure"

import type { TaskView } from "@outer/gate/contracts/task"
import { Data, Effect, Context as EffectContext, Layer, Schema } from "effect"
import {
  CollectiveContextPersistenceRepository,
  type CollectiveContextPersistenceRepositoryApi,
} from "#outer/database/collective-context-repository"
import { readSharedObserverNarrative } from "#outer/collectives/shared-observer-narrative"
import { TaskService, type TaskServiceApi } from "#outer/roots/service"
import { JournalReader, type JournalReaderApi } from "#outer/journal/read"
import {
  type TaskQueryApi,
  TaskQueryService,
} from "#outer/task/queries/service"

const CollectiveActivityQueryInputSchema = Schema.Struct({
  actor: ContextIdentityRefSchema,
  requestedAt: Schema.Trim.check(Schema.isMinLength(1)),
})

type CollectiveActivityFailureCode =
  | "collective_activity_input_invalid"
  | "collective_activity_authority_refused"
  | "collective_activity_projection_failed"

export class CollectiveActivityError extends Data.TaggedError(
  "CollectiveActivityError",
)<{
  readonly code: CollectiveActivityFailureCode
  readonly message: string
  readonly collectiveContextId?: string
  readonly membershipId?: string
  readonly cause?: unknown
}> {}

type CollectiveActivityServiceApi = {
  readonly listForActor: (input: {
    readonly actor: ContextIdentityRef
    readonly requestedAt?: string
  }) => Effect.Effect<
    Schema.Codec.Encoded<typeof CollectiveActivityManagementSnapshotSchema>,
    CollectiveActivityError
  >
}

export class CollectiveActivityService extends EffectContext.Service<
  CollectiveActivityService,
  CollectiveActivityServiceApi
>()("@outer/distro/CollectiveActivityService") {}

type RootReader = Pick<TaskServiceApi, "listRootsForOwner">
type TaskReader = Pick<TaskQueryApi, "listTaskForRootOwner">

function fail(input: {
  readonly code: CollectiveActivityFailureCode
  readonly message: string
  readonly collectiveContextId?: string
  readonly membershipId?: string
  readonly cause?: unknown
}) {
  return Effect.fail(new CollectiveActivityError(input))
}

function parseInstant(input: {
  readonly value: string
  readonly label: string
  readonly collectiveContextId?: string
}) {
  return Number.isFinite(Date.parse(input.value))
    ? Effect.succeed(Date.parse(input.value))
    : fail({
        code: "collective_activity_input_invalid",
        message: `${input.label} must be a valid UTC instant.`,
        ...(input.collectiveContextId
          ? { collectiveContextId: input.collectiveContextId }
          : {}),
      })
}

function membershipActiveAt(
  membership: CollectiveMembership,
  requestedAt: string,
) {
  const requested = Date.parse(requestedAt)
  const joined = Date.parse(membership.joinedAt)
  return (
    membership.status === "joined" &&
    Number.isFinite(requested) &&
    Number.isFinite(joined) &&
    joined <= requested
  )
}

function canonicalRootSort(left: TaskSnapshot, right: TaskSnapshot) {
  return (
    left.root.createdAt.localeCompare(right.root.createdAt) ||
    left.root.rootId.localeCompare(right.root.rootId)
  )
}

function canonicalTaskSort(left: TaskView, right: TaskView) {
  return (
    left.createdAt.localeCompare(right.createdAt) ||
    left.taskId.localeCompare(right.taskId)
  )
}

function evidenceRefKey(ref: {
  readonly taskId: string
  readonly evidenceId: string
}) {
  return `${ref.taskId}:${ref.evidenceId}`
}

function uniqueEvidenceRefs<
  A extends { readonly taskId: string; readonly evidenceId: string },
>(refs: ReadonlyArray<A>) {
  const byKey = new Map<string, A>()
  for (const ref of refs) byKey.set(evidenceRefKey(ref), ref)
  return [...byKey.values()].sort((left, right) =>
    evidenceRefKey(left).localeCompare(evidenceRefKey(right)),
  )
}

function makeCollectiveActivityService(input: {
  readonly collectives: CollectiveContextPersistenceRepositoryApi
  readonly taskTrees: RootReader
  readonly task: TaskReader
  readonly journal: JournalReaderApi
  readonly now?: () => string
}): CollectiveActivityServiceApi {
  const now = input.now ?? (() => new Date().toISOString())

  const projectCollective = (projectInput: {
    readonly membership: CollectiveMembership
  }): Effect.Effect<CollectiveActivityProjection, CollectiveActivityError> =>
    Effect.gen(function* () {
      const { membership } = projectInput
      const collectiveContextId = membership.collective.collectiveContextId
      const collective = yield* input.collectives.getCollective(
        membership.collective,
      )
      if (!collective || collective.status !== "active") {
        return yield* fail({
          code: "collective_activity_authority_refused",
          message: "The collective context is not active at read time.",
          collectiveContextId,
          membershipId: membership.membershipId,
        })
      }
      const disclosureTier: ShareDisclosureTier = "artifacts"
      const disclosureRank = shareDisclosureTierRank(disclosureTier)
      const ownerPrincipal = membership.collective
      const rootRecords = (yield* input.taskTrees.listRootsForOwner({
        ownerPrincipal,
      }))
        .slice()
        .sort(canonicalRootSort)
      const projections = yield* Effect.forEach(
        rootRecords,
        (taskTree) =>
          Effect.gen(function* () {
            const taskRecords =
              disclosureRank >= shareDisclosureTierRank("activity-narrative")
                ? (yield* input.task.listTaskForRootOwner({
                    rootRef: {
                      kind: "task",
                      taskId: taskTree.root.rootId,
                    },
                    ownerPrincipal,
                  }))
                    .slice()
                    .sort(canonicalTaskSort)
                : []
            const tasks = yield* Effect.forEach(
              taskRecords,
              (task) =>
                Effect.gen(function* () {
                  const treeTaskRef = taskTree.tasks.find(
                    (candidate) => candidate.taskId === task.taskId,
                  )
                  if (
                    !treeTaskRef ||
                    task.rootRef.taskId !== taskTree.root.rootId
                  ) {
                    return yield* fail({
                      code: "collective_activity_projection_failed",
                      message:
                        "A Task escaped the root Task of the collective it belongs to.",
                      collectiveContextId,
                      membershipId: membership.membershipId,
                    })
                  }
                  const activityNarrative = yield* readSharedObserverNarrative({
                    reader: input.journal,
                    tasks: [
                      { taskId: task.taskId, spaceId: task.spaceRef.spaceId },
                    ],
                  })
                  return {
                    rootRef: {
                      kind: "task" as const,
                      taskId: taskTree.root.rootId,
                    },
                    taskRef: { kind: "task" as const, taskId: task.taskId },
                    goalRef: treeTaskRef.goal.ref,
                    status: task.status,
                    activityNarrative,
                    evidenceRefs:
                      disclosureTier === "artifacts"
                        ? uniqueEvidenceRefs(task.evidenceRefs)
                        : [],
                  }
                }),
              { concurrency: 4 },
            )
            return {
              ownerPrincipal,
              rootRef: {
                kind: "task" as const,
                taskId: taskTree.root.rootId,
              },
              disclosureTier,
              displayLabel: taskSnapshotTitle(taskTree) || undefined,
              status:
                disclosureRank >= shareDisclosureTierRank("status")
                  ? taskSnapshotStatus(taskTree)
                  : undefined,
              currentResult:
                disclosureRank >= shareDisclosureTierRank("status")
                  ? taskTree.result
                  : undefined,
              goalSummary:
                disclosureRank >= shareDisclosureTierRank("activity-narrative")
                  ? (taskTree.goal?.goal.statement ??
                    taskSnapshotTitle(taskTree))
                  : undefined,
              tasks,
              evidenceRefs:
                disclosureTier === "artifacts"
                  ? uniqueEvidenceRefs([
                      taskTree.root.originEvidenceRef,
                      taskTree.evidenceSummary.frontierRef,
                      ...taskRecords.flatMap((task) => task.evidenceRefs),
                    ])
                  : [],
            }
          }),
        { concurrency: 4 },
      )
      return yield* Schema.decodeUnknownEffect(
        CollectiveActivityProjectionSchema,
      )({
        schemaVersion: COLLECTIVE_ACTIVITY_SCHEMA_VERSION,
        collective: membership.collective,
        collectiveDisplayName: collective.display.displayName,
        membershipId: membership.membershipId,
        currentContextIdentityId: membership.memberContext.contextIdentityId,
        disclosureTier,
        taskTrees: projections,
      }).pipe(
        Effect.mapError(
          (cause) =>
            new CollectiveActivityError({
              code: "collective_activity_projection_failed",
              message: "The collective activity projection was invalid.",
              collectiveContextId,
              membershipId: membership.membershipId,
              cause,
            }),
        ),
      )
    }).pipe(
      Effect.mapError((cause) =>
        cause instanceof CollectiveActivityError
          ? cause
          : new CollectiveActivityError({
              code: "collective_activity_projection_failed",
              message: "Collective activity projection failed closed.",
              membershipId: projectInput.membership.membershipId,
              collectiveContextId:
                projectInput.membership.collective.collectiveContextId,
              cause,
            }),
      ),
    )

  return {
    listForActor: (rawInput) =>
      Effect.gen(function* () {
        const decoded = yield* Schema.decodeUnknownEffect(
          CollectiveActivityQueryInputSchema,
        )(
          {
            actor: rawInput.actor,
            requestedAt: rawInput.requestedAt ?? now(),
          },
          { onExcessProperty: "error" },
        ).pipe(
          Effect.mapError(
            (cause) =>
              new CollectiveActivityError({
                code: "collective_activity_input_invalid",
                message: "Collective activity query input is invalid.",
                cause,
              }),
          ),
        )
        yield* parseInstant({
          value: decoded.requestedAt,
          label: "Collective activity read time",
        })
        const memberships =
          (yield* input.collectives.listMembershipsForMemberContext(
            decoded.actor.contextIdentityId,
          )).slice()
        const activeMemberships = memberships
          .filter((membership) =>
            membershipActiveAt(membership, decoded.requestedAt),
          )
          .sort((left, right) =>
            left.collective.collectiveContextId.localeCompare(
              right.collective.collectiveContextId,
            ),
          )
        const activeIds = activeMemberships.map(
          (membership) => membership.collective.collectiveContextId,
        )
        if (new Set(activeIds).size !== activeIds.length) {
          return yield* fail({
            code: "collective_activity_authority_refused",
            message:
              "The actor has ambiguous active membership in one collective.",
          })
        }
        const collectives = yield* Effect.forEach(
          activeMemberships,
          (membership) => projectCollective({ membership }),
          { concurrency: 1 },
        )
        return yield* Schema.decodeUnknownEffect(
          CollectiveActivityManagementSnapshotSchema,
        )({
          schemaVersion: COLLECTIVE_ACTIVITY_SCHEMA_VERSION,
          currentContextIdentityId: decoded.actor.contextIdentityId,
          collectives,
        }).pipe(
          Effect.mapError(
            (cause) =>
              new CollectiveActivityError({
                code: "collective_activity_projection_failed",
                message: "The collective activity snapshot was invalid.",
                cause,
              }),
          ),
        )
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof CollectiveActivityError
            ? cause
            : new CollectiveActivityError({
                code: "collective_activity_projection_failed",
                message: "Collective activity query failed closed.",
                cause,
              }),
        ),
      ),
  }
}

export const collectiveActivityServiceLayer = Layer.effect(
  CollectiveActivityService,
  Effect.gen(function* () {
    const collectives = yield* CollectiveContextPersistenceRepository
    const taskTrees = yield* TaskService
    const task = yield* TaskQueryService
    const journal = yield* JournalReader
    return CollectiveActivityService.of(
      makeCollectiveActivityService({
        collectives,
        taskTrees,
        task,
        journal,
      }),
    )
  }),
)
