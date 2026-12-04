import {
  type GoalContent,
  type TaskGoalRef,
  TaskGoalRevisionSchema,
} from "@outer/gate/contracts/root-goal"
import { TaskResponsibilityGraphRevisionSchema } from "@outer/gate/contracts/task-responsibility-graph"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Clock, Data, Effect, Option, Schema } from "effect"
import { sha256Hex } from "#outer/crypto/hash"
import { TaskAuthorityRepository } from "#outer/roots/authority-repository"
import { executeTaskCommand } from "#outer/roots/command-service"
import { erasedTaskIds } from "#outer/roots/root-space"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { TASK_COMMAND_SCHEMA_VERSION } from "@outer/gate/contracts/task-commands"

export class RootGoalRevisionError extends Data.TaggedError(
  "RootGoalRevisionError",
)<{
  readonly rootId: string
  readonly message: string
}> {}

export function treeRootGoal(rootId: string) {
  return Effect.gen(function* () {
    const authority = yield* TaskAuthorityRepository
    const treeRoot = yield* authority.getRoot(rootId)
    if (Option.isNone(treeRoot) || treeRoot.value.kind !== "ordinary")
      return Option.none()
    return yield* authority.getGoal(
      treeRoot.value.rootId,
      treeRoot.value.goalHead.revisionId,
    )
  })
}

export function reviseGoalOfRoot(input: {
  readonly rootId: string
  readonly key: string
  readonly goal: GoalContent
  readonly reason: string
}) {
  return Effect.gen(function* () {
    const authority = yield* TaskAuthorityRepository
    const treeRoot = yield* authority.getRoot(input.rootId)
    if (Option.isNone(treeRoot) || treeRoot.value.kind !== "ordinary")
      return yield* new RootGoalRevisionError({
        rootId: input.rootId,
        message: "A goal revision needs a dedicated root Task.",
      })
    const current = yield* authority.getGoal(
      treeRoot.value.rootId,
      treeRoot.value.goalHead.revisionId,
    )
    if (Option.isNone(current))
      return yield* new RootGoalRevisionError({
        rootId: input.rootId,
        message: "The root Task's root goal head is missing.",
      })
    const provenance = {
      ...current.value.provenance,
      commandId: input.key,
      idempotencyKey: input.key,
      reason: input.reason,
      recordedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
    }
    const body = {
      schemaVersion: current.value.schemaVersion,
      ref: { ...current.value.ref, revisionId: `task-goal:${input.key}` },
      revision: current.value.revision + 1,
      parentRevisionId: current.value.ref.revisionId,
      rootGoalRef: null,
      goal: input.goal,
      provenance,
    }
    const revision = yield* Schema.decodeUnknownEffect(TaskGoalRevisionSchema)({
      ...body,
      contentAddress: `sha256:${yield* sha256Hex([canonicalJson(body)])}`,
    })
    const history = yield* authority.getGraph(treeRoot.value.rootId)
    const previous = history.at(-1)
    if (previous === undefined)
      return yield* new RootGoalRevisionError({
        rootId: input.rootId,
        message: "The root Task has no responsibility graph.",
      })
    const heads = new Map<string, TaskGoalRef>()
    for (const graph of history)
      for (const mutation of graph.mutations)
        if (
          mutation.kind === "admit_task" ||
          mutation.kind === "admit_replay_task" ||
          mutation.kind === "revise_task_goal"
        )
          heads.set(mutation.goalRef.taskId, mutation.goalRef)
    for (const erased of yield* erasedTaskIds({
      database: yield* SqliteGatewayDatabase,
      rootId: treeRoot.value.rootId,
    }))
      heads.delete(erased)
    const { contentAddress: _previousAddress, ...prior } = previous
    const graphBody = {
      ...prior,
      revisionId: `graph:${input.key}`,
      revision: history.length + 1,
      expectedPriorHeadRevisionId: previous.revisionId,
      rootGoalRef: {
        rootId: treeRoot.value.rootId,
        revisionId: revision.ref.revisionId,
      },
      proposalId: `proposal:${input.key}`,
      receiptId: `receipt:${input.key}`,
      provenance,
      committedAt: provenance.recordedAt,
      mutations: [
        ...[...heads.values()].map((taskGoalRef) => ({
          kind: "reconcile_task" as const,
          taskGoalRef,
          disposition: "retain" as const,
          replacementTaskId: null,
          evidenceRef: provenance.authorityEvidenceRef,
        })),
        { kind: "revise_task_goal" as const, goalRef: revision.ref },
      ],
    }
    const graphRevision = yield* Schema.decodeUnknownEffect(
      TaskResponsibilityGraphRevisionSchema,
    )({
      ...graphBody,
      contentAddress: `sha256:${yield* sha256Hex([canonicalJson(graphBody)])}`,
    })
    yield* executeTaskCommand({
      actor: { ownerPrincipal: provenance.author, approvedSpaceIds: null },
      command: {
        kind: "revise_goal",
        schemaVersion: TASK_COMMAND_SCHEMA_VERSION,
        rootId: treeRoot.value.rootId,
        expectedGoalHead: treeRoot.value.goalHead,
        goal: revision,
        graphRevision,
        provenance,
      },
    })
    return revision
  })
}
