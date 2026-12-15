import { readTaskControls, taskControlHeads } from "#outer/roots/task-controls"
import { isRootRow } from "#outer/roots/root-space"
import { makeTaskAuthorityQuery } from "#outer/roots/authority-query-service"
import { taskAuthorityRepositoryLayer } from "#outer/roots/authority-repository"
import {
  type SpaceOperationContext,
  SpaceOperationContextSchema,
  SpaceProjectionService,
  SpaceRetentionService,
  type SpaceRetentionServiceApi,
} from "@outer/gate"
import { GatewayNonEmptyStringSchema } from "@outer/gate/contracts/common"
import {
  DEFAULT_SPACE_RETENTION_POLICY,
  EffectiveSpaceRetentionPolicySchema,
  type RetentionBlocker,
  RetentionBlockerSchema,
  RetentionContractError,
  type RetentionDataClass,
  RetentionDeletionReceiptSchema,
  type RetentionInventoryCounts,
  RetentionInventoryCountsSchema,
  type RetentionJob,
  RetentionJobSchema,
  type RetentionParticipantDescriptor,
  type RetentionParticipantInventory,
  RetentionParticipantInventorySchema,
  type RetentionScope,
  type SpaceRetentionInventory,
  SpaceRetentionInventorySchema,
  type SpaceRetentionPolicy,
  SpaceRetentionPolicySchema,
  type SpaceRetentionPreview,
  SpaceRetentionPreviewSchema,
  SpaceRetentionStatusSchema,
  SPACE_RETENTION_JOB_SCHEMA_VERSION,
  SPACE_RETENTION_PREVIEW_SCHEMA_VERSION,
  SPACE_RETENTION_RECEIPT_SCHEMA_VERSION,
} from "@outer/gate/contracts/retention"
import type { TaskSnapshot } from "@outer/gate/contracts/task-commands"
import { taskSnapshotStatus } from "@outer/gate/contracts/task-commands"

import {
  outerDeletedSpaceReaders,
  outerUserSpaces,
} from "#outer/database/space-ownership-schema"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import { personMainMount } from "#outer/spaces/main-mount"
import { spaceStanders } from "#outer/spaces/space-standing"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { outerRequestTaskProjection } from "#outer/database/task-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import {
  type PersistedRetentionJob,
  RetentionJobPlanSchema,
  RetentionRepository,
  ROOT_RETENTION_EVALUATION_SCHEMA_VERSION,
  type RootRetentionControl,
  type RootRetentionEvaluation,
  RootRetentionEvaluationSchema,
  type SpaceRootRetentionState,
  type StoredRetentionPreview,
  RETENTION_JOB_PLAN_SCHEMA_VERSION,
} from "#outer/retention/repository"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { readStoredTasks } from "#outer/execution-core/task-rows"
import { withTaskAttempts } from "#outer/task/persistence/task-attempts"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import type { TaskRecord } from "@outer/gate/contracts/task"
import {
  RetentionParticipantError,
  RetentionParticipantRegistryService,
} from "@outer/services/retention"
import { and, eq, inArray, isNull } from "drizzle-orm"
import { alias } from "drizzle-orm/sqlite-core"
import {
  outerTaskAncestry,
  outerTaskBudgetOwners,
} from "#outer/database/task-tree-budget-schema"
import { Clock, Effect, Layer, Option, Schema, Semaphore, Struct } from "effect"
import type { SpaceRules } from "@outer/gate"
import { canonicalJson } from "@outer/utils/canonical-json"
import { readRootSpaceId, subtreeTaskIds } from "#outer/roots/root-space"
import { asReadOnlySqliteWork } from "#outer/database/sqlite-transaction"
import { distroCurrentSchemaInventory } from "#outer/database/current-schema/roster"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

const TERMINAL_ROOT_STATUSES = new Set(["completed", "failed", "canceled"])
const ENDED_ATTEMPT_STATUSES = new Set([
  "completed",
  "failed",
  "canceled",
  "waiting",
])
const PREVIEW_TTL_MS = 15 * 60 * 1_000
const DELETION_RECEIPT_TTL_MS = 90 * 24 * 60 * 60 * 1_000
const RETENTION_RETRY_LIMIT = 8

const decodeContext = Schema.decodeUnknownSync(SpaceOperationContextSchema)
const decodePolicy = Schema.decodeUnknownSync(SpaceRetentionPolicySchema)
const decodeEffectivePolicy = Schema.decodeUnknownSync(
  EffectiveSpaceRetentionPolicySchema,
)
const decodeCounts = Schema.decodeUnknownSync(RetentionInventoryCountsSchema)
const decodeBlocker = Schema.decodeUnknownSync(RetentionBlockerSchema)
const decodeParticipantInventory = Schema.decodeUnknownSync(
  RetentionParticipantInventorySchema,
)
const decodeInventory = Schema.decodeUnknownSync(SpaceRetentionInventorySchema)
const decodePreview = Schema.decodeUnknownSync(SpaceRetentionPreviewSchema)
const decodeJob = Schema.decodeUnknownSync(RetentionJobSchema)
const decodeReceipt = Schema.decodeUnknownSync(RetentionDeletionReceiptSchema)
const decodeStatus = Schema.decodeUnknownSync(SpaceRetentionStatusSchema)
const decodeEvaluation = Schema.decodeUnknownSync(RootRetentionEvaluationSchema)

type RootRetentionView = {
  readonly rootId: string
  readonly taskIds: ReadonlyArray<string>
  readonly blockers: ReadonlyArray<RetentionBlocker>
  readonly control: RootRetentionControl | null
  readonly terminalAt: string | null
}

const LoadedSpaceSchema = Schema.Struct({
  personId: GatewayNonEmptyStringSchema,
  spaceId: GatewayNonEmptyStringSchema,
  spaceSlug: GatewayNonEmptyStringSchema,
  declarationHash: GatewayNonEmptyStringSchema,
  policy: SpaceRetentionPolicySchema,
})
type LoadedSpace = Schema.Schema.Type<typeof LoadedSpaceSchema>
const decodeLoadedSpace = Schema.decodeUnknownSync(LoadedSpaceSchema)

const nowMillis = Clock.currentTimeMillis
const toIso = (millis: number) => new Date(millis).toISOString()

function retentionError(input: {
  readonly code: string
  readonly message: string
  readonly details?: RetentionContractError["details"]
}) {
  return new RetentionContractError(input)
}

function boundary<A, E, R>(effect: Effect.Effect<A, E, R>) {
  return effect.pipe(
    Effect.mapError((cause) =>
      cause instanceof RetentionContractError
        ? cause
        : retentionError({
            code: "retention_operation_failed",
            message: "Retention operation failed.",
            details: { cause: String(cause) },
          }),
    ),
  )
}

function addCounts(
  left: RetentionInventoryCounts,
  right: RetentionInventoryCounts,
) {
  return decodeCounts({
    taskTrees: left.taskTrees + right.taskTrees,
    taskItems: left.taskItems + right.taskItems,
    artifacts: left.artifacts + right.artifacts,
    artifactObjects: left.artifactObjects + right.artifactObjects,
    telemetryRows: left.telemetryRows + right.telemetryRows,
  })
}

const emptyCounts = () =>
  decodeCounts({
    taskTrees: 0,
    taskItems: 0,
    artifacts: 0,
    artifactObjects: 0,
    telemetryRows: 0,
  })

type RetentionInventorySum = {
  counts: RetentionInventoryCounts
  bytes: number
  estimated: boolean
  blockers: RetentionBlocker[]
}

function sumInventories(
  inventories: ReadonlyArray<RetentionParticipantInventory>,
) {
  const initial: RetentionInventorySum = {
    counts: emptyCounts(),
    bytes: 0,
    estimated: false,
    blockers: [],
  }
  return inventories.reduce(
    (result, inventory) => ({
      counts: addCounts(result.counts, inventory.counts),
      bytes: result.bytes + inventory.storage.bytes,
      estimated: result.estimated || inventory.storage.accuracy === "estimated",
      blockers: [...result.blockers, ...inventory.blockers],
    }),
    initial,
  )
}

const TASK_BUDGET_COVERS_OPEN_WORK = "task_budget_covers_open_work"

function isTaskGraphTerminal(input: {
  readonly taskTree: TaskSnapshot
  readonly tasks: ReadonlyArray<TaskRecord>
  readonly pendingInteractions: number
  readonly budgetCoveringOpenWork: string | undefined
}) {
  const blockers: RetentionBlocker[] = []
  const add = (code: string, message: string, taskId?: string) =>
    blockers.push(
      decodeBlocker({
        code,
        message,
        rootId: input.taskTree.root.rootId,
        ...(taskId ? { taskId } : {}),
      }),
    )

  if (!TERMINAL_ROOT_STATUSES.has(taskSnapshotStatus(input.taskTree))) {
    add("root_not_terminal", "root Task has not reached a terminal state.")
  }
  if (
    input.taskTree.blockers.some((blocker) => blocker.kind === "dependency")
  ) {
    add("dependency_pending", "root Task still has a pending dependency.")
  }
  if (input.budgetCoveringOpenWork !== undefined)
    add(
      TASK_BUDGET_COVERS_OPEN_WORK,
      "A budget in this root still covers a Task that has not settled.",
      input.budgetCoveringOpenWork,
    )
  for (const task of input.tasks) {
    if (task.settlement?.lifecycle !== "terminal") {
      add("task_not_terminal", "Owned Task is not terminal.", task.taskId)
    }
    if (
      task.attempts.some(
        (attempt) => !ENDED_ATTEMPT_STATUSES.has(attempt.status),
      )
    ) {
      add(
        "attempt_pending",
        "Owned Task has a pending invocation.",
        task.taskId,
      )
    }
    if (task.settlement?.continuation) {
      add(
        "continuation_pending",
        "Owned Task still carries a retry or continuation directive.",
        task.taskId,
      )
    }
  }
  if (input.pendingInteractions > 0) {
    add("interaction_pending", "root Task has a pending user interaction.")
  }
  return blockers
}

function policyEligibleAt(terminalAt: string, days: number) {
  return toIso(Date.parse(terminalAt) + days * 24 * 60 * 60 * 1_000)
}

function authorityLast(
  descriptors: ReadonlyArray<RetentionParticipantDescriptor>,
) {
  return [...descriptors].sort((left, right) => {
    const leftAuthority = left.retentionClasses.includes("authority") ? 1 : 0
    const rightAuthority = right.retentionClasses.includes("authority") ? 1 : 0
    return (
      leftAuthority - rightAuthority ||
      left.participantId.localeCompare(right.participantId)
    )
  })
}

export const spaceRetentionServiceLayer = Layer.effect(
  SpaceRetentionService,
  Effect.gen(function* () {
    const rootQueries = yield* makeTaskAuthorityQuery.pipe(
      Effect.provide(taskAuthorityRepositoryLayer),
    )
    const readRoot = (rootId: string) =>
      rootQueries.getRoot(rootId).pipe(
        Effect.flatMap(
          Option.match({
            onNone: () =>
              Effect.fail(
                new RetentionContractError({
                  code: "root_not_found",
                  message: "root Task authority root is missing.",
                }),
              ),
            onSome: Effect.succeed,
          }),
        ),
      )
    const database = yield* SqliteGatewayDatabase
    const db = database.db
    const spaces = yield* OuterSpacesRepository
    const rulesStore = yield* SpaceRulesStore
    const crypto = yield* Crypto.Crypto
    const hashText = (text: string) =>
      crypto
        .digest("SHA-256", new TextEncoder().encode(text))
        .pipe(Effect.map((digest) => `sha256:${Hex.encode(digest)}`))
    const declarationHashOf = (file: SpaceRules) =>
      hashText(
        canonicalJson({
          ...file,
          policies: Struct.omit(file.policies, ["callableAdmission"]),
        }),
      )
    const loadSpaceRetention = (spaceId: string) =>
      Effect.gen(function* () {
        const view = yield* rulesStore
          .current(spaceId)
          .pipe(Effect.catch(() => Effect.succeed(null)))
        if (view === null) return null
        return {
          personId:
            view.owner.kind === "collective"
              ? view.owner.collectiveContextId
              : view.owner.contextIdentityId,
          spaceId: view.spaceId,
          spaceSlug: view.spaceSlug,
          declarationHash: yield* declarationHashOf(view.file),
          policy: decodePolicy(
            view.rules.retention ?? DEFAULT_SPACE_RETENTION_POLICY,
          ),
        } satisfies LoadedSpace
      })
    const projection = yield* SpaceProjectionService

    const repository = yield* RetentionRepository
    const participants = yield* RetentionParticipantRegistryService
    const evaluating = yield* Semaphore.make(1)

    const taskRetentionControl = (rootId: string) =>
      Effect.gen(function* () {
        const controls = yield* readTaskControls({ database, rootId })
        const head = taskControlHeads(controls).retention
        const record = controls.find((control) => control.revisionId === head)
        if (record === undefined) return null
        if (record.command.kind !== "retention")
          return yield* Effect.fail(
            retentionError({
              code: "retention_authority_invalid",
              message:
                "root Task retention head does not resolve to its retention control.",
            }),
          )
        return {
          action: record.command.action,
          retainUntil: record.command.retainUntil,
          committedAt: record.committedAt,
        }
      })
    const retainedBlockers = (
      rootId: string,
      control: RootRetentionControl | null,
      at: string,
    ): RetentionBlocker[] =>
      control?.action === "retain" &&
      (control.retainUntil === null || control.retainUntil > at)
        ? [
            {
              code: "task_retained",
              message: "The root Task has an explicit retention hold.",
              rootId,
            },
          ]
        : []
    const listTaskForRoot = (rootId: string) =>
      readStoredTasks(database, eq(taskRows.rootId, rootId)).pipe(
        Effect.flatMap((tasks) => withTaskAttempts({ database, tasks })),
      )

    const policyHash = (policy: SpaceRetentionPolicy) =>
      hashText(JSON.stringify(decodePolicy(policy)))

    const effectivePolicy = (policy: SpaceRetentionPolicy) =>
      decodeEffectivePolicy({
        requested: policy,
        effective: policy,
        limits: {},
      })

    const loadSpace = (
      rawContext: Parameters<SpaceRetentionServiceApi["status"]>[0],
      spaceSlug: string,
    ) =>
      boundary(
        Effect.gen(function* () {
          const context = decodeContext(rawContext, {
            onExcessProperty: "error",
          })
          const projected = yield* projection.get(context, spaceSlug)
          if (!projected.space) {
            return yield* Effect.fail(
              retentionError({
                code: "space_missing",
                message: `Space "${spaceSlug}" does not exist.`,
              }),
            )
          }
          const userSpace = yield* spaces.getUserSpace(
            context.actingPrincipal,
            spaceSlug,
          )
          const view = userSpace
            ? yield* rulesStore
                .current(userSpace.id)
                .pipe(Effect.catch(() => Effect.succeed(null)))
            : null
          if (!userSpace || !view) {
            return yield* Effect.fail(
              retentionError({
                code: "space_declaration_missing",
                message: `Space "${spaceSlug}" has no current declaration.`,
              }),
            )
          }
          return decodeLoadedSpace({
            personId: context.actingPrincipal.contextIdentityId,
            spaceId: userSpace.id,
            spaceSlug,
            declarationHash: yield* declarationHashOf(view.file),
            policy: decodePolicy(
              view.rules.retention ?? DEFAULT_SPACE_RETENTION_POLICY,
              { onExcessProperty: "error" },
            ),
          })
        }),
      )

    const evaluateRoot = (rootId: string) =>
      Effect.gen(function* () {
        const taskTree = yield* readRoot(rootId)
        const tasks = yield* listTaskForRoot(rootId)
        const taskIds = tasks.map((task) => task.taskId)
        const pendingInteractions =
          taskIds.length === 0
            ? 0
            : (yield* db
                .select({ id: outerRequestTaskProjection.interactionId })
                .from(outerRequestTaskProjection)
                .where(
                  and(
                    inArray(outerRequestTaskProjection.taskId, taskIds),
                    eq(outerRequestTaskProjection.status, "pending"),
                  ),
                )
                .all()).length
        const budgetOwner = alias(taskRows, "budget_owner")
        const coveringBudget = yield* db
          .select({ taskId: outerTaskBudgetOwners.taskId })
          .from(outerTaskBudgetOwners)
          .innerJoin(
            budgetOwner,
            eq(budgetOwner.taskId, outerTaskBudgetOwners.taskId),
          )
          .innerJoin(
            outerTaskAncestry,
            eq(outerTaskAncestry.ancestorId, outerTaskBudgetOwners.taskId),
          )
          .innerJoin(taskRows, eq(taskRows.taskId, outerTaskAncestry.taskId))
          .where(
            and(
              eq(budgetOwner.rootId, rootId),
              isNull(taskRows.settlementJson),
            ),
          )
          .limit(1)
          .get()
        return decodeEvaluation({
          schemaVersion: ROOT_RETENTION_EVALUATION_SCHEMA_VERSION,
          storeGeneration: distroCurrentSchemaInventory.generation,
          taskIds,
          blockers: isTaskGraphTerminal({
            taskTree,
            tasks,
            pendingInteractions,
            budgetCoveringOpenWork: coveringBudget?.taskId,
          }),
          control: yield* taskRetentionControl(rootId),
        })
      })

    const blockersAt = (
      rootId: string,
      evaluation: RootRetentionEvaluation,
      at: string,
    ) => [
      ...retainedBlockers(rootId, evaluation.control, at),
      ...evaluation.blockers,
    ]

    const evaluateAndRecordRoots = (rootIds: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        if (rootIds.length === 0) return []
        const now = toIso(yield* nowMillis)
        yield* repository.openRootEvaluations({ rootIds, openedAt: now })
        const evaluations = yield* Effect.forEach(rootIds, (rootId) =>
          evaluateRoot(rootId).pipe(
            Effect.map((evaluation) => ({
              rootId,
              evaluation,
              blockers: blockersAt(rootId, evaluation, now),
            })),
          ),
        ).pipe(asReadOnlySqliteWork)
        const terminalAt = yield* repository.recordRootEvaluations(
          evaluations.map((entry) => ({
            rootId: entry.rootId,
            evaluatedAt: now,
            evaluation: entry.evaluation,
            ...(entry.blockers.length === 0 ? { terminalAt: now } : {}),
          })),
        )
        return evaluations.map(
          (entry): RootRetentionView => ({
            rootId: entry.rootId,
            taskIds: entry.evaluation.taskIds,
            blockers: entry.blockers,
            control: entry.evaluation.control,
            terminalAt: terminalAt.get(entry.rootId) ?? null,
          }),
        )
      })

    const evaluateRootsNow = (rootIds: ReadonlyArray<string>) =>
      evaluating.withPermit(evaluateAndRecordRoots(rootIds))

    const currentEvaluation = (state: SpaceRootRetentionState) =>
      state.stale ||
      state.evaluation === null ||
      state.evaluation.storeGeneration !==
        distroCurrentSchemaInventory.generation ||
      state.evaluation.blockers.some(
        (blocker) =>
          blocker.code === "dependency_pending" ||
          blocker.code === TASK_BUDGET_COVERS_OPEN_WORK,
      )
        ? null
        : state.evaluation

    const evaluateSpaceRoots = (space: LoadedSpace) =>
      boundary(
        Effect.gen(function* () {
          const now = toIso(yield* nowMillis)
          const states = yield* repository.readSpaceRootStates({
            spaceId: space.spaceId,
          })
          const evaluated = yield* evaluateRootsNow(
            states
              .filter((state) => currentEvaluation(state) === null)
              .map((state) => state.rootId),
          )
          const kept = states.flatMap((state): Array<RootRetentionView> => {
            const evaluation = currentEvaluation(state)
            return evaluation === null
              ? []
              : [
                  {
                    rootId: state.rootId,
                    taskIds: evaluation.taskIds,
                    blockers: blockersAt(state.rootId, evaluation, now),
                    control: evaluation.control,
                    terminalAt: state.terminalAt,
                  },
                ]
          })
          const nowTerminal = new Set(
            kept
              .filter(
                (view) =>
                  view.terminalAt === null && view.blockers.length === 0,
              )
              .map((view) => view.rootId),
          )
          if (nowTerminal.size > 0)
            yield* repository.recordRootsTerminal({
              rootIds: [...nowTerminal],
              terminalAt: now,
            })
          const views = new Map(
            [
              ...kept.map((view) =>
                nowTerminal.has(view.rootId)
                  ? { ...view, terminalAt: now }
                  : view,
              ),
              ...evaluated,
            ].map((view) => [view.rootId, view] as const),
          )
          return states.flatMap((state) => {
            const view = views.get(state.rootId)
            return view === undefined ? [] : [view]
          })
        }),
      )

    const participantInventory = (input: {
      readonly scope: RetentionScope
      readonly dataClass: RetentionDataClass
      readonly cutoffAt?: string
      readonly descriptors?: ReadonlyArray<RetentionParticipantDescriptor>
    }) =>
      boundary(
        Effect.gen(function* () {
          const descriptors =
            input.descriptors ?? (yield* participants.descriptors())
          return yield* Effect.forEach(descriptors, (descriptor) =>
            participants
              .inventory(descriptor.participantId, {
                scope: input.scope,
                dataClass: input.dataClass,
                ...(input.cutoffAt ? { cutoffAt: input.cutoffAt } : {}),
              })
              .pipe(Effect.map(decodeParticipantInventory)),
          )
        }),
      )

    const buildInventory = (input: {
      readonly space: LoadedSpace
      readonly policy: SpaceRetentionPolicy
      readonly deletion?: boolean
    }): Effect.Effect<SpaceRetentionInventory, RetentionContractError> =>
      boundary(
        Effect.gen(function* () {
          const now = yield* nowMillis
          const generatedAt = toIso(now)
          const effective = effectivePolicy(input.policy)
          const descriptors = yield* participants.descriptors()

          if (input.deletion) {
            const inventories = yield* participantInventory({
              scope: { kind: "space", spaceId: input.space.spaceId },
              dataClass: "space_delete",
              descriptors,
            })
            const sum = sumInventories(inventories)
            return decodeInventory({
              spaceId: input.space.spaceId,
              spaceSlug: input.space.spaceSlug,
              generatedAt,
              policy: effective,
              counts: sum.counts,
              storage: {
                bytes: sum.bytes,
                accuracy: sum.estimated ? "estimated" : "exact",
              },
              candidates: [],
              blockers: sum.blockers,
            })
          }

          const terminalEvaluations = (yield* evaluateSpaceRoots(
            input.space,
          )).filter((evaluation) => evaluation.terminalAt !== null)
          const candidates = []
          const terminalPolicy = effective.effective.terminalTask
          let nextEligibleAt: string | undefined
          {
            for (const evaluation of terminalEvaluations) {
              const terminalAt = evaluation.terminalAt
              if (!terminalAt) continue
              const override = evaluation.control
              if (
                terminalPolicy.kind !== "delete_after" &&
                override?.action !== "expire" &&
                override?.action !== "delete"
              )
                continue
              const eligibleAt =
                override?.action === "expire" || override?.action === "delete"
                  ? override.committedAt
                  : terminalPolicy.kind === "delete_after"
                    ? policyEligibleAt(terminalAt, terminalPolicy.days)
                    : terminalAt
              if (evaluation.blockers.length > 0) continue
              if (Date.parse(eligibleAt) > now) {
                if (!nextEligibleAt || eligibleAt < nextEligibleAt) {
                  nextEligibleAt = eligibleAt
                }
                continue
              }
              const inventories = yield* participantInventory({
                scope: {
                  kind: "root",
                  spaceId: input.space.spaceId,
                  rootId: evaluation.rootId,
                },
                dataClass: "terminal_task",
                descriptors,
              })
              const sum = sumInventories(inventories)
              candidates.push({
                rootId: evaluation.rootId,
                terminalAt,
                eligibleAt,
                taskIds: evaluation.taskIds,
                counts: sum.counts,
                storage: {
                  bytes: sum.bytes,
                  accuracy: sum.estimated ? "estimated" : "exact",
                },
                blockers: sum.blockers,
              })
            }
          }

          const telemetryCutoff = toIso(
            now - effective.effective.telemetry.days * 24 * 60 * 60 * 1_000,
          )
          const telemetryInventories = yield* participantInventory({
            scope: { kind: "space", spaceId: input.space.spaceId },
            dataClass: "telemetry",
            cutoffAt: telemetryCutoff,
            descriptors,
          })
          const telemetrySum = sumInventories(telemetryInventories)
          const candidateCounts = candidates.reduce(
            (counts, candidate) => addCounts(counts, candidate.counts),
            emptyCounts(),
          )
          const candidateBytes = candidates.reduce(
            (bytes, candidate) => bytes + candidate.storage.bytes,
            0,
          )
          const terminalTimes = terminalEvaluations
            .flatMap((evaluation) =>
              evaluation.terminalAt ? [evaluation.terminalAt] : [],
            )
            .sort()
          return decodeInventory(
            Object.assign(
              {
                spaceId: input.space.spaceId,
                spaceSlug: input.space.spaceSlug,
                generatedAt,
                policy: effective,
                counts: addCounts(candidateCounts, telemetrySum.counts),
                storage: {
                  bytes: candidateBytes + telemetrySum.bytes,
                  accuracy:
                    telemetrySum.estimated ||
                    candidates.some(
                      (candidate) => candidate.storage.accuracy === "estimated",
                    )
                      ? "estimated"
                      : "exact",
                },
                candidates,
                blockers: [
                  ...telemetrySum.blockers,
                  ...candidates.flatMap((candidate) => candidate.blockers),
                ],
              },
              terminalTimes[0]
                ? { oldestTerminalAt: terminalTimes[0] }
                : undefined,
              terminalTimes.at(-1)
                ? { newestTerminalAt: terminalTimes.at(-1) }
                : undefined,
              nextEligibleAt ? { nextEligibleAt } : undefined,
            ),
          )
        }),
      )

    const inventoryWatermark = (input: {
      readonly declarationHash: string
      readonly policyHash: string
      readonly inventory: SpaceRetentionInventory
    }) =>
      hashText(
        JSON.stringify({
          declarationHash: input.declarationHash,
          policyHash: input.policyHash,
          inventory: {
            spaceId: input.inventory.spaceId,
            spaceSlug: input.inventory.spaceSlug,
            counts: input.inventory.counts,
            storage: input.inventory.storage,
            oldestTerminalAt: input.inventory.oldestTerminalAt,
            newestTerminalAt: input.inventory.newestTerminalAt,
            nextEligibleAt: input.inventory.nextEligibleAt,
            candidates: input.inventory.candidates,
            blockers: input.inventory.blockers,
          },
        }),
      )

    const makePreview = (input: {
      readonly space: LoadedSpace
      readonly policy: SpaceRetentionPolicy
      readonly kind: "policy_update" | "space_deletion"
    }): Effect.Effect<SpaceRetentionPreview, RetentionContractError> =>
      boundary(
        Effect.gen(function* () {
          const policyFingerprint = yield* policyHash(input.policy)
          const inventory = yield* buildInventory({
            space: input.space,
            policy: input.policy,
            deletion: input.kind === "space_deletion",
          })
          const watermark = yield* inventoryWatermark({
            declarationHash: input.space.declarationHash,
            policyHash: policyFingerprint,
            inventory,
          })
          const now = yield* nowMillis
          const token = yield* crypto.randomUUIDv7
          const preview = decodePreview({
            schemaVersion: SPACE_RETENTION_PREVIEW_SCHEMA_VERSION,
            previewToken: `retention-preview:${token}`,
            expiresAt: toIso(now + PREVIEW_TTL_MS),
            declarationHash: input.space.declarationHash,
            policyHash: policyFingerprint,
            inventoryWatermark: watermark,
            inventory,
          })
          yield* repository.savePreview({
            kind: input.kind,
            personId: input.space.personId,
            spaceId: input.space.spaceId,
            preview,
            ...(input.kind === "policy_update"
              ? { proposedPolicy: input.policy }
              : {}),
          })
          return preview
        }),
      )

    const requirePreview = (input: {
      readonly stored: Option.Option<StoredRetentionPreview>
      readonly token: string
      readonly space: LoadedSpace
      readonly kind: "policy_update" | "space_deletion"
    }) =>
      Effect.gen(function* () {
        if (Option.isNone(input.stored)) {
          return yield* Effect.fail(
            retentionError({
              code: "preview_missing",
              message: "Retention preview token is missing or unknown.",
            }),
          )
        }
        const stored = input.stored.value
        const now = yield* nowMillis
        if (
          stored.kind !== input.kind ||
          stored.personId !== input.space.personId ||
          stored.spaceId !== input.space.spaceId ||
          stored.consumedAt !== null ||
          Date.parse(stored.preview.expiresAt) <= now ||
          stored.preview.declarationHash !== input.space.declarationHash
        ) {
          return yield* Effect.fail(
            retentionError({
              code: "preview_stale",
              message:
                "Retention preview no longer matches the current Space state.",
            }),
          )
        }
        return stored
      })

    const enqueueJob = (input: {
      readonly space: LoadedSpace
      readonly personId?: string
      readonly scope: RetentionScope
      readonly dataClass: RetentionDataClass
      readonly trigger: RetentionJob["trigger"]
      readonly policyHash: string
      readonly inventoryWatermark: string
      readonly cutoffAt?: string
    }) =>
      boundary(
        Effect.gen(function* () {
          const descriptors = authorityLast(yield* participants.descriptors())
          const now = toIso(yield* nowMillis)
          const idempotencyKey = yield* hashText(
            JSON.stringify({
              scope: input.scope,
              dataClass: input.dataClass,
              trigger: input.trigger,
              policyHash: input.policyHash,
              inventoryWatermark: input.inventoryWatermark,
              cutoffAt: input.cutoffAt,
            }),
          )
          const jobUuid = yield* crypto.randomUUIDv7
          const job = decodeJob({
            schemaVersion: SPACE_RETENTION_JOB_SCHEMA_VERSION,
            jobId: `retention-job:${jobUuid}`,
            scope: input.scope,
            trigger: input.trigger,
            status: "queued",
            policyHash: input.policyHash,
            attempt: 0,
            createdAt: now,
            updatedAt: now,
            blockers: [],
            participantReceipts: [],
          })
          const plan = Schema.decodeUnknownSync(RetentionJobPlanSchema)({
            schemaVersion: RETENTION_JOB_PLAN_SCHEMA_VERSION,
            scope: input.scope,
            dataClass: input.dataClass,
            ...(input.cutoffAt ? { cutoffAt: input.cutoffAt } : {}),
            inventoryWatermark: input.inventoryWatermark,
            declarationHash: input.space.declarationHash,
            requiredParticipants: descriptors,
          })
          return yield* repository.enqueueJob({
            job,
            idempotencyKey,
            personId: input.personId ?? input.space.personId,
            spaceId: input.space.spaceId,
            inventoryWatermark: input.inventoryWatermark,
            plan,
          })
        }),
      )

    const enqueueTerminalJobs = (input: {
      readonly space: LoadedSpace
      readonly rootIds: ReadonlyArray<string>
      readonly trigger: "scheduled" | "run_now"
      readonly policyHash: string
      readonly inventoryWatermark: string
    }) =>
      Effect.gen(function* () {
        if (input.rootIds.length === 0) return []
        const roots = yield* db
          .select({ rootId: taskRows.rootId, personId: taskRows.personId })
          .from(taskRows)
          .where(and(isRootRow, inArray(taskRows.rootId, [...input.rootIds])))
          .all()
        const personOf = new Map(
          roots.map((root) => [root.rootId, root.personId] as const),
        )
        const byPerson = new Map<string, Array<string>>()
        for (const rootId of input.rootIds) {
          const personId = personOf.get(rootId) ?? input.space.personId
          byPerson.set(personId, [...(byPerson.get(personId) ?? []), rootId])
        }
        const persons = [...byPerson.keys()].sort((left, right) =>
          left === input.space.personId
            ? -1
            : right === input.space.personId
              ? 1
              : left.localeCompare(right),
        )
        return yield* Effect.forEach(persons, (personId) =>
          enqueueJob({
            space: input.space,
            personId,
            scope: {
              kind: "task_set",
              spaceId: input.space.spaceId,
              rootIds: byPerson.get(personId) ?? [],
            },
            dataClass: "terminal_task",
            trigger:
              personId === input.space.personId ? input.trigger : "scheduled",
            policyHash: input.policyHash,
            inventoryWatermark: input.inventoryWatermark,
          }),
        )
      })

    const terminalScopeBlockers = (scope: RetentionScope) =>
      boundary(
        Effect.gen(function* () {
          const rootIds =
            scope.kind === "task_set"
              ? [...scope.rootIds]
              : scope.kind === "root" || scope.kind === "task"
                ? [scope.rootId]
                : []
          if (rootIds.length === 0) return []
          const rootRows = yield* db
            .select({
              rootId: taskRows.rootId,
            })
            .from(taskRows)
            .where(and(isRootRow, inArray(taskRows.rootId, rootIds)))
            .all()
          const now = toIso(yield* nowMillis)
          return (yield* Effect.forEach(rootRows, (rootRow) =>
            evaluateRoot(rootRow.rootId).pipe(
              Effect.map((evaluation) =>
                blockersAt(rootRow.rootId, evaluation, now),
              ),
            ),
          )).flat()
        }).pipe(asReadOnlySqliteWork),
      )

    const activeJobLocks = new Map<
      string,
      { readonly semaphore: Semaphore.Semaphore; waiters: number }
    >()
    const withJobLock = <A, E, R>(
      jobId: string,
      effect: Effect.Effect<A, E, R>,
    ) =>
      Effect.acquireUseRelease(
        Effect.sync(() => {
          const existing = activeJobLocks.get(jobId)
          if (existing !== undefined) {
            existing.waiters += 1
            return existing
          }
          const created = { semaphore: Semaphore.makeUnsafe(1), waiters: 1 }
          activeJobLocks.set(jobId, created)
          return created
        }),
        (entry) => entry.semaphore.withPermit(effect),
        (entry) =>
          Effect.sync(() => {
            entry.waiters -= 1
            if (entry.waiters <= 0 && activeJobLocks.get(jobId) === entry) {
              activeJobLocks.delete(jobId)
            }
          }),
      )

    const runPersistedJobUnlocked = (
      persisted: PersistedRetentionJob,
    ): Effect.Effect<RetentionJob, RetentionContractError> =>
      boundary(
        Effect.gen(function* () {
          if (
            persisted.job.status === "completed" ||
            persisted.job.status === "failed_terminal"
          )
            return persisted.job
          const now = toIso(yield* nowMillis)
          yield* repository.updateJob({
            jobId: persisted.job.jobId,
            status: "rechecking",
            attempt: persisted.job.attempt + 1,
            updatedAt: now,
            retryAt: null,
            blockers: [],
          })
          const currentDescriptors = authorityLast(
            yield* participants.descriptors(),
          )
          const expected = persisted.plan.requiredParticipants
          const descriptorMismatch =
            currentDescriptors.length !== expected.length ||
            expected.some((descriptor, index) => {
              const current = currentDescriptors[index]
              return (
                current?.participantId !== descriptor.participantId ||
                current.participantVersion !== descriptor.participantVersion
              )
            })
          if (descriptorMismatch) {
            const blocker = decodeBlocker({
              code: "participant_set_changed",
              message:
                "Required retention participants changed after the job was created.",
            })
            return (yield* repository.updateJob({
              jobId: persisted.job.jobId,
              status: "failed_terminal",
              attempt: persisted.job.attempt + 1,
              updatedAt: now,
              completedAt: now,
              blockers: [blocker],
            })).job
          }

          if (persisted.plan.dataClass === "terminal_task") {
            const blockers = yield* terminalScopeBlockers(persisted.plan.scope)
            if (blockers.length > 0) {
              return (yield* repository.updateJob({
                jobId: persisted.job.jobId,
                status: "failed_terminal",
                attempt: persisted.job.attempt + 1,
                updatedAt: now,
                completedAt: now,
                blockers,
              })).job
            }
          }

          if (
            persisted.plan.dataClass === "space_delete" &&
            persisted.job.participantReceipts.length === 0
          ) {
            const row = yield* loadSpaceRetention(persisted.spaceId)
            if (row) {
              const space: LoadedSpace = row
              const inventory = yield* buildInventory({
                space,
                policy: space.policy,
                deletion: true,
              })
              const fingerprint = yield* policyHash(space.policy)
              const watermark = yield* inventoryWatermark({
                declarationHash: space.declarationHash,
                policyHash: fingerprint,
                inventory,
              })
              if (watermark !== persisted.inventoryWatermark) {
                const blocker = decodeBlocker({
                  code: "inventory_watermark_mismatch",
                  message:
                    "Space inventory changed after deletion confirmation.",
                })
                return (yield* repository.updateJob({
                  jobId: persisted.job.jobId,
                  status: "failed_terminal",
                  attempt: persisted.job.attempt + 1,
                  updatedAt: now,
                  completedAt: now,
                  blockers: [blocker],
                })).job
              }
            }
          }

          const inventories = yield* participantInventory({
            scope: persisted.plan.scope,
            dataClass: persisted.plan.dataClass,
            cutoffAt: persisted.plan.cutoffAt,
            descriptors: expected,
          })
          const inventorySum = sumInventories(inventories)
          if (inventorySum.blockers.length > 0) {
            return (yield* repository.updateJob({
              jobId: persisted.job.jobId,
              status: "failed_terminal",
              attempt: persisted.job.attempt + 1,
              updatedAt: now,
              completedAt: now,
              blockers: inventorySum.blockers,
            })).job
          }

          yield* repository.updateJob({
            jobId: persisted.job.jobId,
            status: "deleting",
            attempt: persisted.job.attempt + 1,
            updatedAt: now,
            blockers: [],
          })
          let current = yield* repository.getJob(persisted.job.jobId)
          if (Option.isNone(current)) {
            return yield* Effect.fail(
              retentionError({
                code: "job_missing",
                message: "Retention job disappeared during execution.",
              }),
            )
          }
          for (const descriptor of expected) {
            const alreadyCompleted = current.value.job.participantReceipts.some(
              (receipt) => receipt.participantId === descriptor.participantId,
            )
            if (alreadyCompleted) continue
            const receipt = yield* participants.erase(
              descriptor.participantId,
              {
                jobId: persisted.job.jobId,
                scope: persisted.plan.scope,
                dataClass: persisted.plan.dataClass,
                ...(persisted.plan.cutoffAt
                  ? { cutoffAt: persisted.plan.cutoffAt }
                  : {}),
                idempotencyKey: `${persisted.idempotencyKey}:${descriptor.participantId}:${descriptor.participantVersion}`,
              },
            )
            yield* repository.recordParticipantReceipt({
              jobId: persisted.job.jobId,
              participantVersion: descriptor.participantVersion,
              receipt,
            })
            current = yield* repository.getJob(persisted.job.jobId)
            if (Option.isNone(current)) {
              return yield* Effect.fail(
                retentionError({
                  code: "job_missing",
                  message: "Retention job disappeared during execution.",
                }),
              )
            }
          }

          const completedAtMillis = yield* nowMillis
          const completedAt = toIso(completedAtMillis)
          const receipts = current.value.job.participantReceipts
          const deleted = receipts.reduce(
            (counts, receipt) => addCounts(counts, receipt.deletedCounts),
            emptyCounts(),
          )
          const deletedBytes = receipts.reduce(
            (bytes, receipt) => bytes + receipt.deletedStorage.bytes,
            0,
          )
          const scopeHash = yield* hashText(JSON.stringify(persisted.job.scope))
          const receiptUuid = yield* crypto.randomUUIDv7
          const deletionReceipt = decodeReceipt({
            schemaVersion: SPACE_RETENTION_RECEIPT_SCHEMA_VERSION,
            receiptId: `retention-receipt:${receiptUuid}`,
            jobId: persisted.job.jobId,
            scopeHash,
            policyHash: persisted.job.policyHash,
            completedAt,
            expiresAt: toIso(completedAtMillis + DELETION_RECEIPT_TTL_MS),
            deletedCounts: deleted,
            deletedStorage: {
              bytes: deletedBytes,
              accuracy: receipts.some(
                (receipt) => receipt.deletedStorage.accuracy === "estimated",
              )
                ? "estimated"
                : "exact",
            },
            participantReceipts: receipts,
          })
          yield* repository.recordDeletionReceipt({
            spaceId: persisted.spaceId,
            ...(persisted.job.scope.kind === "root"
              ? { rootId: persisted.job.scope.rootId }
              : {}),
            receipt: deletionReceipt,
          })
          return (yield* repository.updateJob({
            jobId: persisted.job.jobId,
            status: "completed",
            attempt: persisted.job.attempt + 1,
            updatedAt: completedAt,
            completedAt,
            retryAt: null,
            blockers: [],
          })).job
        }).pipe(
          Effect.catch((cause) =>
            Effect.gen(function* () {
              const nowMs = yield* nowMillis
              const attempt = persisted.job.attempt + 1
              const terminal = attempt >= RETENTION_RETRY_LIMIT
              const blocker = decodeBlocker({
                code: terminal
                  ? "retry_limit_exhausted"
                  : "participant_retry_scheduled",
                message:
                  cause instanceof RetentionParticipantError
                    ? cause.message
                    : String(cause),
                ...(cause instanceof RetentionParticipantError
                  ? {
                      participantId: cause.participantId,
                      details: {
                        participantCode: cause.code,
                        retryable: cause.retryable,
                        ...cause.details,
                      },
                    }
                  : {}),
              })
              const updated = yield* repository.updateJob({
                jobId: persisted.job.jobId,
                status: terminal ? "failed_terminal" : "retrying",
                attempt,
                updatedAt: toIso(nowMs),
                retryAt: terminal
                  ? null
                  : toIso(
                      nowMs + Math.min(60 * 60 * 1_000, 2 ** attempt * 1_000),
                    ),
                ...(terminal ? { completedAt: toIso(nowMs) } : {}),
                blockers: [blocker],
              })
              return updated.job
            }),
          ),
        ),
      )

    const runPersistedJob = (
      initialPersisted: PersistedRetentionJob,
    ): Effect.Effect<RetentionJob, RetentionContractError> =>
      withJobLock(
        initialPersisted.job.jobId,
        boundary(
          repository
            .getJob(initialPersisted.job.jobId)
            .pipe(
              Effect.flatMap((latest) =>
                runPersistedJobUnlocked(
                  Option.getOrElse(latest, () => initialPersisted),
                ),
              ),
            ),
        ),
      )

    const statusFor = (space: LoadedSpace) =>
      boundary(
        Effect.gen(function* () {
          const inventory = yield* buildInventory({
            space,
            policy: space.policy,
          })
          const jobs = yield* repository.listSpaceJobs(space.spaceId)
          const receipts = yield* repository.listSpaceDeletionReceipts(
            space.spaceId,
          )
          const completed = jobs
            .flatMap((job) =>
              job.job.completedAt ? [job.job.completedAt] : [],
            )
            .sort()
          return decodeStatus({
            spaceId: space.spaceId,
            spaceSlug: space.spaceSlug,
            declarationHash: space.declarationHash,
            policy: effectivePolicy(space.policy),
            inventory,
            ...(completed.at(-1) ? { lastCompletedAt: completed.at(-1) } : {}),
            jobs: jobs.map((job) => job.job),
            receipts,
          })
        }),
      )

    const status: SpaceRetentionServiceApi["status"] = (context, spaceSlug) =>
      boundary(
        Effect.gen(function* () {
          const space = yield* loadSpace(context, spaceSlug)
          return yield* statusFor(space)
        }),
      )

    const keepDeletedSpaceReaders = (
      spaceId: string,
      readers: ReadonlyArray<ContextIdentityRef>,
    ) =>
      Effect.gen(function* () {
        if (readers.length === 0) return
        const left = yield* db
          .select({ id: outerUserSpaces.id })
          .from(outerUserSpaces)
          .where(eq(outerUserSpaces.id, spaceId))
          .get()
        if (left !== undefined) return
        yield* db
          .insert(outerDeletedSpaceReaders)
          .values(
            readers.map((reader) => ({
              spaceId,
              contextIdentityId: reader.contextIdentityId,
            })),
          )
          .onConflictDoNothing()
          .run()
      })

    const refuseMainDeletion = (space: LoadedSpace) =>
      personMainMount(db, space.personId).pipe(
        Effect.flatMap((main) =>
          main?.spaceId === space.spaceId
            ? Effect.fail(
                retentionError({
                  code: "main_space_delete_refused",
                  message: "Main can't be deleted.",
                }),
              )
            : Effect.void,
        ),
      )

    const previewDeletion: SpaceRetentionServiceApi["previewDeletion"] = (
      context,
      spaceSlug,
      input,
    ) =>
      boundary(
        Effect.gen(function* () {
          const space = yield* loadSpace(context, spaceSlug)
          if (input.expectedDeclarationHash !== space.declarationHash) {
            return yield* Effect.fail(
              retentionError({
                code: "declaration_hash_mismatch",
                message: "Space declaration changed before deletion preview.",
              }),
            )
          }
          return yield* makePreview({
            space,
            policy: space.policy,
            kind: "space_deletion",
          })
        }),
      )

    const deleteSpace: SpaceRetentionServiceApi["deleteSpace"] = (
      context,
      spaceSlug,
      input,
    ) =>
      boundary(
        Effect.gen(function* () {
          const space = yield* loadSpace(context, spaceSlug)
          yield* refuseMainDeletion(space)
          if (input.confirmation !== spaceSlug) {
            return yield* Effect.fail(
              retentionError({
                code: "space_delete_confirmation_mismatch",
                message:
                  "Space deletion confirmation must exactly match its slug.",
              }),
            )
          }
          const stored = yield* requirePreview({
            stored: yield* repository.getPreview(input.previewToken),
            token: input.previewToken,
            space,
            kind: "space_deletion",
          })
          const policyFingerprint = yield* policyHash(space.policy)
          const inventory = yield* buildInventory({
            space,
            policy: space.policy,
            deletion: true,
          })
          const watermark = yield* inventoryWatermark({
            declarationHash: space.declarationHash,
            policyHash: policyFingerprint,
            inventory,
          })
          if (watermark !== stored.preview.inventoryWatermark) {
            return yield* Effect.fail(
              retentionError({
                code: "inventory_watermark_mismatch",
                message: "Space inventory changed after deletion preview.",
              }),
            )
          }
          const consumed = yield* repository.consumePreview({
            previewToken: input.previewToken,
            consumedAt: toIso(yield* nowMillis),
          })
          if (!consumed) {
            return yield* Effect.fail(
              retentionError({
                code: "preview_already_consumed",
                message: "Space deletion preview was already consumed.",
              }),
            )
          }
          const readers = yield* spaceStanders(database, space.spaceId)
          const job = yield* enqueueJob({
            space,
            scope: { kind: "space", spaceId: space.spaceId },
            dataClass: "space_delete",
            trigger: "space_delete",
            policyHash: policyFingerprint,
            inventoryWatermark: watermark,
          })
          const done = yield* runPersistedJob(job)
          yield* keepDeletedSpaceReaders(space.spaceId, readers)
          return done
        }),
      )

    const eraseDeletedElsewhere: SpaceRetentionServiceApi["eraseDeletedElsewhere"] =
      (spaceId) =>
        boundary(
          Effect.gen(function* () {
            const space = yield* loadSpaceRetention(spaceId)
            if (space === null) return null
            const policyFingerprint = yield* policyHash(space.policy)
            const inventory = yield* buildInventory({
              space,
              policy: space.policy,
              deletion: true,
            })
            const watermark = yield* inventoryWatermark({
              declarationHash: space.declarationHash,
              policyHash: policyFingerprint,
              inventory,
            })
            const readers = yield* spaceStanders(database, space.spaceId)
            const job = yield* enqueueJob({
              space,
              scope: { kind: "space", spaceId: space.spaceId },
              dataClass: "space_delete",
              trigger: "space_delete",
              policyHash: policyFingerprint,
              inventoryWatermark: watermark,
            })
            const done = yield* runPersistedJob(job)
            yield* keepDeletedSpaceReaders(space.spaceId, readers)
            return done
          }),
        )

    const requestTaskDeletion: SpaceRetentionServiceApi["requestTaskDeletion"] =
      (context, rootId) =>
        boundary(
          Effect.gen(function* () {
            const binding = yield* readRootSpaceId(rootId).pipe(
              Effect.provideService(SqliteGatewayDatabase, database),
            )
            if (!binding) {
              return yield* Effect.fail(
                retentionError({
                  code: "root_space_binding_missing",
                  message: `root Task "${rootId}" has no immutable Space owner.`,
                }),
              )
            }
            const stableSpace = yield* db
              .select({ slug: outerUserSpaces.slug })
              .from(outerUserSpaces)
              .where(eq(outerUserSpaces.id, binding.spaceId))
              .get()
            if (!stableSpace) {
              return yield* Effect.fail(
                retentionError({
                  code: "root_space_missing",
                  message: `root Task "${rootId}" belongs to a missing Space.`,
                }),
              )
            }
            const space = yield* loadSpace(context, stableSpace.slug)
            if (space.spaceId !== binding.spaceId) {
              return yield* Effect.fail(
                retentionError({
                  code: "root_space_authority_mismatch",
                  message: `root Task "${rootId}" is not owned by this Space authority.`,
                }),
              )
            }
            const owned = yield* repository.readSpaceRootStates({
              spaceId: space.spaceId,
              rootId,
            })
            const evaluation =
              owned.length === 0
                ? undefined
                : (yield* evaluateRootsNow([rootId])).at(0)
            if (!evaluation) {
              return yield* Effect.fail(
                retentionError({
                  code: "task_missing",
                  message: `root Task "${rootId}" does not exist.`,
                }),
              )
            }
            const scope = {
              kind: "root" as const,
              spaceId: space.spaceId,
              rootId,
            }
            const inventory = yield* participantInventory({
              scope,
              dataClass: "task_delete",
            })
            const blockers = [
              ...evaluation.blockers,
              ...inventory.flatMap((entry) => entry.blockers),
            ]
            if (blockers.length > 0) {
              return yield* Effect.fail(
                retentionError({
                  code: "task_delete_blocked",
                  message: `root Task "${rootId}" is not safe to erase.`,
                  details: { blockers },
                }),
              )
            }
            const policyFingerprint = yield* policyHash(space.policy)
            const watermark = yield* hashText(
              JSON.stringify({
                declarationHash: space.declarationHash,
                policyHash: policyFingerprint,
                scope,
                inventory,
              }),
            )
            const job = yield* enqueueJob({
              space,
              scope,
              dataClass: "task_delete",
              trigger: "task_delete",
              policyHash: policyFingerprint,
              inventoryWatermark: watermark,
            })
            return yield* runPersistedJob(job)
          }),
        )

    const subtreeDeletionSpace = (
      context: SpaceOperationContext,
      rootId: string,
      taskId: string,
    ) =>
      Effect.gen(function* () {
        const binding = yield* readRootSpaceId(rootId).pipe(
          Effect.provideService(SqliteGatewayDatabase, database),
        )
        if (!binding)
          return yield* Effect.fail(
            retentionError({
              code: "root_space_binding_missing",
              message: `root Task "${rootId}" has no immutable Space owner.`,
            }),
          )
        const stableSpace = yield* db
          .select({ slug: outerUserSpaces.slug })
          .from(outerUserSpaces)
          .where(eq(outerUserSpaces.id, binding.spaceId))
          .get()
        if (!stableSpace)
          return yield* Effect.fail(
            retentionError({
              code: "root_space_missing",
              message: `root Task "${rootId}" belongs to a missing Space.`,
            }),
          )
        const space = yield* loadSpace(context, stableSpace.slug)
        if (space.spaceId !== binding.spaceId)
          return yield* Effect.fail(
            retentionError({
              code: "root_space_authority_mismatch",
              message: `root Task "${rootId}" is not owned by this Space authority.`,
            }),
          )
        const subtree = yield* subtreeTaskIds({
          database,
          rootId,
          taskId,
        })
        if (taskId === rootId || subtree.size === 0)
          return yield* Effect.fail(
            retentionError({
              code: "task_missing",
              message: `Task "${taskId}" is not a Task under root Task "${rootId}".`,
            }),
          )
        const held = retainedBlockers(
          rootId,
          yield* taskRetentionControl(rootId),
          toIso(yield* nowMillis),
        )
        if (held.length > 0)
          return yield* Effect.fail(
            retentionError({
              code: "task_delete_blocked",
              message: `Task "${taskId}" is in a Task tree with a retention hold, so no part of it is erased.`,
              details: { blockers: held },
            }),
          )
        return { space, subtree }
      })

    const checkSubtreeDeletion: SpaceRetentionServiceApi["checkSubtreeDeletion"] =
      (context, rootId, taskId) =>
        boundary(
          subtreeDeletionSpace(context, rootId, taskId).pipe(Effect.asVoid),
        )

    const requestSubtreeDeletion: SpaceRetentionServiceApi["requestSubtreeDeletion"] =
      (context, rootId, taskId) =>
        boundary(
          Effect.gen(function* () {
            const { space, subtree } = yield* subtreeDeletionSpace(
              context,
              rootId,
              taskId,
            )
            const tasks = (yield* listTaskForRoot(rootId)).filter((task) =>
              subtree.has(task.taskId),
            )
            const pendingInteractions = (yield* db
              .select({ id: outerRequestTaskProjection.interactionId })
              .from(outerRequestTaskProjection)
              .where(
                and(
                  inArray(outerRequestTaskProjection.taskId, [...subtree]),
                  eq(outerRequestTaskProjection.status, "pending"),
                ),
              )
              .all()).length
            const blocker = (code: string, message: string, blocked?: string) =>
              decodeBlocker({
                code,
                message,
                rootId,
                ...(blocked === undefined ? {} : { taskId: blocked }),
              })
            const blockers = [
              ...retainedBlockers(
                rootId,
                yield* taskRetentionControl(rootId),
                toIso(yield* nowMillis),
              ),
              ...tasks.flatMap((task) => [
                ...(task.settlement?.lifecycle === "terminal"
                  ? []
                  : [
                      blocker(
                        "task_not_terminal",
                        "A Task in the deleted subtree is not terminal.",
                        task.taskId,
                      ),
                    ]),
                ...(task.attempts.some(
                  (attempt) => !ENDED_ATTEMPT_STATUSES.has(attempt.status),
                )
                  ? [
                      blocker(
                        "attempt_pending",
                        "A Task in the deleted subtree has a pending invocation.",
                        task.taskId,
                      ),
                    ]
                  : []),
              ]),
              ...(pendingInteractions > 0
                ? [
                    blocker(
                      "interaction_pending",
                      "A Task in the deleted subtree has a pending user interaction.",
                    ),
                  ]
                : []),
            ]
            const scope = {
              kind: "task" as const,
              spaceId: space.spaceId,
              rootId,
              taskId,
            }
            const inventory = yield* participantInventory({
              scope,
              dataClass: "task_delete",
            })
            const allBlockers = [
              ...blockers,
              ...inventory.flatMap((entry) => entry.blockers),
            ]
            if (allBlockers.length > 0)
              return yield* Effect.fail(
                retentionError({
                  code: "task_delete_blocked",
                  message: `Task "${taskId}" and the Tasks under it are not safe to erase.`,
                  details: { blockers: allBlockers },
                }),
              )
            const policyFingerprint = yield* policyHash(space.policy)
            const watermark = yield* hashText(
              JSON.stringify({
                declarationHash: space.declarationHash,
                policyHash: policyFingerprint,
                scope,
                inventory,
              }),
            )
            const job = yield* enqueueJob({
              space,
              scope,
              dataClass: "task_delete",
              trigger: "task_delete",
              policyHash: policyFingerprint,
              inventoryWatermark: watermark,
            })
            return yield* runPersistedJob(job)
          }),
        )

    const runJob: SpaceRetentionServiceApi["runJob"] = (jobId) =>
      boundary(
        Effect.gen(function* () {
          const persisted = yield* repository.getJob(jobId)
          if (Option.isNone(persisted)) {
            return yield* Effect.fail(
              retentionError({
                code: "job_missing",
                message: `Retention job "${jobId}" does not exist.`,
              }),
            )
          }
          return yield* runPersistedJob(persisted.value)
        }),
      )

    const resumeIncomplete: SpaceRetentionServiceApi["resumeIncomplete"] = () =>
      boundary(
        Effect.gen(function* () {
          const jobs = yield* repository.listResumableJobs(
            toIso(yield* nowMillis),
          )
          yield* Effect.forEach(
            jobs,
            (job) => runPersistedJob(job).pipe(Effect.asVoid),
            { concurrency: 1 },
          )
        }),
      )

    const sweep: SpaceRetentionServiceApi["sweep"] = () =>
      boundary(
        Effect.gen(function* () {
          const now = yield* nowMillis
          yield* repository.purgeExpiredControlRecords(toIso(now))
          yield* resumeIncomplete()
          const rows = yield* db
            .select({ spaceId: outerUserSpaces.id })
            .from(outerUserSpaces)
            .all()
          for (const { spaceId } of rows) {
            const loaded = yield* loadSpaceRetention(spaceId)
            if (loaded === null) continue
            const space: LoadedSpace = loaded
            const inventory = yield* buildInventory({
              space,
              policy: space.policy,
            })
            const fingerprint = yield* policyHash(space.policy)
            const watermark = yield* inventoryWatermark({
              declarationHash: space.declarationHash,
              policyHash: fingerprint,
              inventory,
            })
            const jobs: PersistedRetentionJob[] = []
            const rootIds = inventory.candidates
              .filter((candidate) => candidate.blockers.length === 0)
              .map((candidate) => candidate.rootId)
            jobs.push(
              ...(yield* enqueueTerminalJobs({
                space,
                rootIds,
                trigger: "scheduled",
                policyHash: fingerprint,
                inventoryWatermark: watermark,
              })),
            )
            if (inventory.counts.telemetryRows > 0) {
              jobs.push(
                yield* enqueueJob({
                  space,
                  scope: { kind: "space", spaceId: space.spaceId },
                  dataClass: "telemetry",
                  cutoffAt: toIso(
                    now - space.policy.telemetry.days * 24 * 60 * 60 * 1_000,
                  ),
                  trigger: "scheduled",
                  policyHash: fingerprint,
                  inventoryWatermark: watermark,
                }),
              )
            }
            yield* Effect.forEach(
              jobs,
              (job) => runPersistedJob(job).pipe(Effect.asVoid),
              { concurrency: 1 },
            )
          }
        }),
      )

    return SpaceRetentionService.of({
      runJob,
      resumeIncomplete,
      sweep,
      status,
      previewDeletion,
      deleteSpace,
      eraseDeletedElsewhere,
      requestTaskDeletion,
      checkSubtreeDeletion,
      requestSubtreeDeletion,
    })
  }),
)
