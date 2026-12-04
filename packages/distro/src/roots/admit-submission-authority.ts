import type { AdmitSubmissionCommand } from "@outer/gate/contracts/admit-submission"
import {
  type CommittedExecutionSelection,
  CommittedExecutionSelectionSchema,
  EXECUTION_SELECTION_SCHEMA_VERSION,
} from "@outer/gate/contracts/execution-selection"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import {
  TASK_GOAL_SCHEMA_VERSION,
  TaskGoalRevisionSchema,
} from "@outer/gate/contracts/root-goal"
import {
  TaskResponsibilityGraphRevisionSchema,
  TASK_RESPONSIBILITY_GRAPH_SCHEMA_VERSION,
} from "@outer/gate/contracts/task-responsibility-graph"
import type { TaskEvidenceRef } from "@outer/gate/contracts/task"
import { Effect, Option, Schema } from "effect"
import { TaskGraphMaterialization } from "#outer/roots/authority-admission"
import { sha256Hex } from "#outer/crypto/hash"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import {
  TaskAuthorityRepository,
  TaskAuthorityRepositoryError,
} from "#outer/roots/authority-repository"

export type HostExecutionSelection = Pick<
  CommittedExecutionSelection,
  "source" | "selection" | "fallback"
>

export const admitSubmissionAuthority = (input: {
  readonly command: Pick<AdmitSubmissionCommand, "idempotencyKey" | "task">
  readonly commandKey: string
  readonly rootId: string
  readonly taskId: string
  readonly existingRoot: boolean
  readonly evidenceRef: TaskEvidenceRef
  readonly author: OwnerPrincipalRef
  readonly acceptedAt: string
  readonly hostExecutionSelection?: HostExecutionSelection
}) =>
  Effect.gen(function* () {
    const repository = yield* TaskAuthorityRepository
    const existing = yield* repository.getRoot(input.rootId)
    if (input.existingRoot && Option.isNone(existing)) {
      return yield* Effect.fail(
        new TaskAuthorityRepositoryError({
          code: "not_found",
          message: "Existing root Task has no admitted authority root.",
        }),
      )
    }
    const root = Option.getOrUndefined(existing)
    const decisionId = `admission:${input.commandKey}`
    const provenance = {
      commandId: input.commandKey,
      idempotencyKey: input.command.idempotencyKey,
      author: input.author,
      authorityEvidenceRef: input.evidenceRef,
      sourceEvidenceRefs: [input.evidenceRef],
      admissionDecisionId: decisionId,
      reason: "Accept authored intent",
      recordedAt: input.acceptedAt,
    }
    const goal = input.command.task.goal
    const createsRoot = root === undefined
    if (createsRoot && input.rootId !== input.taskId)
      return yield* Effect.fail(
        new TaskAuthorityRepositoryError({
          code: "invalid_record",
          message: "A new root Task's id is its root Task's id.",
        }),
      )
    const goalRevisionId = `task-goal:${input.commandKey}`
    const rootGoalRef =
      root === undefined
        ? { rootId: input.rootId, revisionId: goalRevisionId }
        : root.goalHead
    const authored: HostExecutionSelection | undefined =
      input.hostExecutionSelection ?? input.command.task.executionSelection
    const selection = yield* Schema.decodeUnknownEffect(
      CommittedExecutionSelectionSchema,
    )({
      schemaVersion: EXECUTION_SELECTION_SCHEMA_VERSION,
      rootRevision: rootGoalRef.revisionId,
      source: "default",
      ...authored,
    })
    const taskGoalBody = {
      schemaVersion: TASK_GOAL_SCHEMA_VERSION,
      ref: {
        rootId: input.rootId,
        taskId: input.taskId,
        revisionId: goalRevisionId,
      },
      revision: 1,
      parentRevisionId: null,
      rootGoalRef: createsRoot ? null : rootGoalRef,
      goal,
      provenance,
    }
    const taskGoal = yield* Schema.decodeUnknownEffect(TaskGoalRevisionSchema)({
      ...taskGoalBody,
      contentAddress: `sha256:${yield* sha256Hex([canonicalJson(taskGoalBody)])}`,
    })
    const graphMaterialization = yield* Effect.serviceOption(
      TaskGraphMaterialization,
    )
    const graphManagedByProposal =
      authored?.source === "task_graph" &&
      !createsRoot &&
      Option.isSome(graphMaterialization)
    if (
      graphManagedByProposal &&
      (graphMaterialization.value.rootId !== input.rootId ||
        graphMaterialization.value.rootGoalRevisionId !==
          rootGoalRef.revisionId)
    ) {
      return yield* Effect.fail(
        new TaskAuthorityRepositoryError({
          code: "invalid_record",
          message:
            "Task graph selection requires the exact graph transaction materialization authority.",
        }),
      )
    }
    const revisions =
      root !== undefined && !graphManagedByProposal
        ? yield* repository.getGraphRevisionCount(input.rootId)
        : 0
    const graphBody = {
      schemaVersion: TASK_RESPONSIBILITY_GRAPH_SCHEMA_VERSION,
      rootId: input.rootId,
      revisionId: `task-graph:${input.commandKey}`,
      revision: revisions + 1,
      expectedPriorHeadRevisionId:
        root === undefined ? null : root.graphHeadRevisionId,
      rootGoalRef,
      proposingTaskId: input.taskId,
      proposalId: `intent-proposal:${input.commandKey}`,
      receiptId: `intent-receipt:${input.commandKey}`,
      originEvidenceRef: input.evidenceRef,
      provenance,
      mutations: [
        {
          kind: "admit_task",
          label: input.taskId,
          goalRef: taskGoal.ref,
        },
        ...(input.command.task.lineage ?? []).flatMap((lineage, index) =>
          lineage.relation === "branch" && lineage.taskRef.kind === "task"
            ? [
                {
                  kind: "add_edge",
                  edge: {
                    kind: "lineage",
                    edgeId: `task-graph:${input.commandKey}:branch:${index}`,
                    fromTaskId: lineage.taskRef.taskId,
                    toTaskId: input.taskId,
                    evidenceRef: input.evidenceRef,
                  },
                },
              ]
            : [],
        ),
      ],
      committedAt: input.acceptedAt,
    }
    const graph = graphManagedByProposal
      ? null
      : yield* Schema.decodeUnknownEffect(
          TaskResponsibilityGraphRevisionSchema,
        )({
          ...graphBody,
          contentAddress: `sha256:${yield* sha256Hex([canonicalJson(graphBody)])}`,
        })
    if (root === undefined) {
      if (graph === null)
        return yield* Effect.fail(
          new TaskAuthorityRepositoryError({
            code: "invalid_record",
            message: "A new root Task opens its graph with its root Task.",
          }),
        )
      yield* repository.openGraph(graph)
    } else if (graphManagedByProposal)
      yield* repository.stageGraphAdmission({
        rootId: input.rootId,
        rootGoalRevisionId: rootGoalRef.revisionId,
        taskIds: [input.taskId],
      })
    else if (graph !== null)
      yield* repository.commitAdmission({ graph, taskGoals: [taskGoal] })
    const graphGoal = Option.isSome(graphMaterialization)
      ? graphMaterialization.value.taskGoals.find(
          (goal) =>
            goal.ref.taskId === input.taskId &&
            goal.ref.rootId === input.rootId,
        )
      : undefined
    if (graphManagedByProposal && graphGoal === undefined)
      return yield* Effect.fail(
        new TaskAuthorityRepositoryError({
          code: "invalid_record",
          message:
            "Graph materialization requires the exact prepared Task Goal reference.",
        }),
      )
    const admittedGoal = graphGoal ?? taskGoal
    return {
      executionSelection: selection,
      goalRef: admittedGoal.ref,
      goal: admittedGoal,
      graph,
    }
  })
