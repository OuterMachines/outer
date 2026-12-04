import { personRef } from "@outer/gate/contracts/context-identity"
import {
  ConversationReader,
  journalEntryEvidenceRef,
} from "#outer/conversation/conversation-reader"
import type {
  GoalContent,
  TaskGoalRevision,
} from "@outer/gate/contracts/root-goal"
import type { TaskSnapshot } from "@outer/gate/contracts/task-commands"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  TASK_GOAL_SCHEMA_VERSION,
  TaskGoalRevisionSchema,
} from "@outer/gate/contracts/root-goal"
import {
  TaskResponsibilityGraphRevisionSchema,
  type TaskResponsibilityMutation,
  TASK_RESPONSIBILITY_GRAPH_SCHEMA_VERSION,
} from "@outer/gate/contracts/task-responsibility-graph"
import { sha256Hex } from "#outer/crypto/hash"
import { requireTaskControlAuthorPrincipal } from "#outer/task/authority/task-control-author"
import { ContextIdentityPersistenceRepository } from "#outer/database/context-identity-repository"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import {
  flushSqliteTransactionBatches,
  withSqliteTransaction,
} from "#outer/database/sqlite-transaction"
import { TaskAuthorityRepository } from "#outer/roots/authority-repository"
import { announceTaskCommit } from "#outer/task/persistence/task-commits"
import { makeTaskAuthorityQuery } from "#outer/roots/authority-query-service"
import {
  TaskTenancyOwnerQueryService,
  TASK_TENANCY_OWNER_SCHEMA_VERSION,
} from "@outer/gate/contracts/task-tenancy-owner"
import {
  decodeTaskRewindBoundary,
  decodeTaskRewindResult,
  type TaskRewindBoundary,
  TaskRewindInputSchema,
  type TaskRewindResult,
} from "@outer/gate/contracts/task-tree"
import {
  type TaskSettlement,
  decodeTaskRecord,
  TASK_SCHEMA_VERSION,
  TaskContentProjectionSchema,
  type TaskEvidenceRef,
  TaskIdentityContextSchema,
  type TaskRecord,
  type TaskTurn,
  type TaskView,
} from "@outer/gate/contracts/task"
import {
  Clock,
  Data,
  Effect,
  Context as EffectContext,
  Layer,
  Option,
  Schema,
} from "effect"
import { messageFromUnknown } from "#outer/shared/message-from-unknown"
import { FleetFactJsonValueSchema } from "@outer/gate/contracts/fleet-fact"
import { Journal } from "#outer/journal/journal"
import { commitTaskGraphRevised } from "#outer/task/persistence/task-stream"
import { journalSpaceScope } from "#outer/journal/entry"
import { JournalReader } from "#outer/journal/read"
import { taskSnapshotAsOf } from "#outer/roots/task-title"
import { rewindRoot } from "#outer/roots/task-rewind-set"
import { taskRewoundOf } from "#outer/roots/task-rewound"
import { TaskService } from "#outer/roots/service"
import { projectTaskTimelineFromRoot } from "#outer/roots/timeline-service"
import {
  TaskCommandPolicyError,
  TaskCommandService,
} from "#outer/task/commands/service"
import { TaskQueryService } from "#outer/task/queries/service"
import { CollectiveTaskProvisionService } from "#outer/collectives/collective-task-provision"
import { TaskSeatBirthAuthority } from "#outer/fleet/task-seat-birth-authority"
import { ContextTaskProvisionService } from "#outer/roots/context-task-provision"
import { birthDerivedTaskSeat } from "#outer/roots/derived-task-seat-birth"
import * as Crypto from "@outer/utils/crypto"

const RewindNonEmptyString = Schema.Trim.check(Schema.isMinLength(1))

const TaskRewindCommandSchema = Schema.Struct({
  input: TaskRewindInputSchema,
  identity: TaskIdentityContextSchema,
  source: RewindNonEmptyString,
  personId: RewindNonEmptyString,
})
type TaskRewindCommand = Schema.Schema.Type<typeof TaskRewindCommandSchema>

export class TaskRewindError extends Data.TaggedError("TaskRewindError")<{
  readonly rootId: string
  readonly taskId: string
  readonly reason: string
}> {}

export class TaskRewindUnavailable extends Data.TaggedError(
  "TaskRewindUnavailable",
)<{
  readonly rootId: string
  readonly taskId: string
  readonly reason: string
}> {}

type TaskRewindServiceApi = {
  readonly rewind: (
    command: TaskRewindCommand,
  ) => Effect.Effect<
    TaskRewindResult,
    TaskRewindError | TaskRewindUnavailable,
    Crypto.Crypto
  >
}

export class TaskRewindService extends EffectContext.Service<
  TaskRewindService,
  TaskRewindServiceApi
>()("@outer/distro/TaskRewindService") {}

const decodeCommand = Schema.decodeUnknownEffect(TaskRewindCommandSchema)
const decodeTaskContentProjection = Schema.decodeUnknownSync(
  TaskContentProjectionSchema,
)
function makeTurnId() {
  return Crypto.Crypto.use((crypto) => crypto.randomUUIDv4).pipe(
    Effect.map((uuid) => `turn:${uuid}`),
    Effect.orDie,
  )
}

function makeOutputId() {
  return Crypto.Crypto.use((crypto) => crypto.randomUUIDv4).pipe(
    Effect.map((uuid) => `output:${uuid}`),
    Effect.orDie,
  )
}

function serviceError(input: {
  readonly rootId: string
  readonly taskId: string
  readonly reason: string
}) {
  return new TaskRewindError(input)
}

function taskOwnsTask(input: {
  readonly taskTree: TaskSnapshot
  readonly taskId: string
}) {
  return input.taskTree.tasks.some((task) => task.taskId === input.taskId)
}

function isActiveTask(task: TaskRecord) {
  if (task.settlement?.lifecycle !== "terminal") return true
  return task.attempts.some(
    (attempt) =>
      attempt.status === "planned" ||
      attempt.status === "queued" ||
      attempt.status === "running" ||
      attempt.status === "waiting" ||
      attempt.status === "blocked",
  )
}

function uniqueEvidenceRefs(
  refs: ReadonlyArray<TaskEvidenceRef>,
): ReadonlyArray<TaskEvidenceRef> {
  const seen = new Set<string>()
  const unique: TaskEvidenceRef[] = []
  for (const ref of refs) {
    const key = `${ref.taskId}:${ref.evidenceId}:${ref.kind}`
    if (seen.has(key)) continue
    seen.add(key)
    unique.push(ref)
  }
  return unique
}

function consequenceClassOf(parent: TaskView) {
  const consequenceClass =
    parent.admissionDisposition?.consequenceClass ?? parent.consequenceClass
  return consequenceClass === undefined ? {} : { consequenceClass }
}

function remapSurvivingTask(input: {
  readonly childTaskId: string
  readonly goalRef: TaskRecord["goalRef"]
  readonly boundary: TaskRewindBoundary
  readonly command: TaskRewindCommand
  readonly createdAt: string
  readonly parent: TaskView
  readonly goalContent: GoalContent
  readonly goalRevision: TaskGoalRevision
  readonly survivingTurns: ReadonlyArray<TaskTurn>
}) {
  return Effect.gen(function* () {
    const childTaskId = input.childTaskId
    const turnIdByParent = new Map<string, string>()
    const survivingParentTurnIds = new Set(
      input.survivingTurns.map((turn) => turn.turnId),
    )
    const childTurns = yield* Effect.forEach(
      input.survivingTurns,
      (turn, index) =>
        Effect.gen(function* () {
          const childTurnId = yield* makeTurnId()
          turnIdByParent.set(turn.turnId, childTurnId)
          return {
            ...turn,
            turnId: childTurnId,
            taskId: childTaskId,
            sequence: index,
            metadata: {
              ...turn.metadata,
              parentTaskId: input.parent.taskId,
              parentTurnId: turn.turnId,
              rewindId: input.boundary.rewindId,
              source: input.command.source,
            },
          }
        }),
    )
    const childOutputs = yield* Effect.forEach(
      input.parent.content.outputs.filter((output) =>
        survivingParentTurnIds.has(output.turnId),
      ),
      (output) =>
        Effect.gen(function* () {
          return {
            ...output,
            outputId: yield* makeOutputId(),
            taskId: childTaskId,
            turnId: turnIdByParent.get(output.turnId) ?? output.turnId,
            metadata: {
              ...output.metadata,
              parentOutputId: output.outputId,
              parentTaskId: input.parent.taskId,
              rewindId: input.boundary.rewindId,
              source: input.command.source,
            },
          }
        }),
    )
    const currentOutput = childOutputs.at(-1)
    const outputs = childOutputs.map((output) =>
      currentOutput && output.outputId === currentOutput.outputId
        ? { ...output, status: "current" as const }
        : { ...output, status: "superseded" as const },
    )
    const evidenceRefs = uniqueEvidenceRefs([
      ...childTurns.flatMap((turn) => turn.evidenceRefs),
      ...outputs.flatMap((output) => output.evidenceRefs),
    ])
    const { forkedOutput: _forkedOutput, ...inheritedMetadata } =
      input.parent.metadata ?? {}
    const rewound = {
      schemaVersion: TASK_SCHEMA_VERSION,
      rootRef: input.parent.rootRef,
      executionSelection: input.parent.executionSelection,
      executor: input.parent.executor,
      taskId: childTaskId,
      identity: input.parent.identity,
      origin: {
        kind: "user",
        personId: input.command.personId,
        spaceId: input.parent.identity.spaceId,
        source: input.command.source,
        occurredAt: input.createdAt,
        metadata: {
          parentTaskId: input.parent.taskId,
          revertTurnId: input.boundary.revertTurnId,
          rewindId: input.boundary.rewindId,
        },
      },
      goalRef: input.goalRef,
      dependsOn: [],
      ...consequenceClassOf(input.parent),
      createdAt: input.createdAt,
      updatedAt: input.createdAt,
      initiatingEvidenceRefs: [],
      currentOutputId: currentOutput?.outputId ?? null,
      attempts: [],
      lineage: [
        ...(input.parent.lineage ?? []),
        {
          relation: "parent",
          rootRef: input.parent.rootRef,
          taskRef: { kind: "task", taskId: input.parent.taskId },
          evidenceRefs,
          createdAt: input.createdAt,
        },
      ],
      settlement: currentOutput
        ? ({
            lifecycle: "terminal",
            terminalOutcome: {
              kind: "succeeded",
              summary: "Rewound to an earlier result.",
              recordedAt: input.createdAt,
              evidenceRefs,
            },
            continuation: null,
            resourceUsage: {
              measurements: [],
              debitRefs: [],
              evidenceRefs: [],
            },
            evidenceRefs,
            sequence: 1,
            recordedAt: input.createdAt,
          } satisfies TaskSettlement)
        : null,
      authority: {
        blockedReasons: [],
        grants: [],
      },
      resources: {
        budgets: [],
        locks: [],
      },
      folderBindings: { revision: 1, bindings: [], primaryFolderId: null },
      metadata: {
        ...inheritedMetadata,
        source: input.command.source,
        rootId: input.command.input.rootId,
        parentTaskId: input.parent.taskId,
        revertTurnId: input.boundary.revertTurnId,
        rewindId: input.boundary.rewindId,
      },
    }
    const titled =
      input.parent.title === undefined
        ? rewound
        : { ...rewound, title: `Rewind: ${input.parent.title}` }
    const task = decodeTaskRecord({
      ...titled,
      tools: input.parent.tools,
    })
    return {
      task,
      content: decodeTaskContentProjection({
        taskId: childTaskId,
        turns: childTurns,
        outputs,
        evidenceRefs: [],
      }),
    }
  })
}

export const taskRewindServiceLayer = Layer.effect(
  TaskRewindService,
  Effect.gen(function* () {
    const taskTrees = yield* TaskService
    const kernel = yield* TaskCommandService
    const taskQueries = yield* TaskQueryService
    const database = yield* SqliteGatewayDatabase
    const authority = yield* TaskAuthorityRepository
    const queries = yield* makeTaskAuthorityQuery
    const tenancy = yield* TaskTenancyOwnerQueryService
    const journal = yield* Journal
    const reader = yield* JournalReader
    const conversations = yield* ConversationReader
    const contextIdentities = yield* Effect.serviceOption(
      ContextIdentityPersistenceRepository,
    )
    const derivedSeatContext = yield* Effect.context<TaskSeatBirthAuthority>()
    const contextProvisions = yield* Effect.serviceOption(
      ContextTaskProvisionService,
    )
    const collectiveProvisions = yield* Effect.serviceOption(
      CollectiveTaskProvisionService,
    )
    const seatCrypto = yield* Crypto.Crypto
    const birthRewoundTaskSeat = (
      seatInput: Parameters<typeof birthDerivedTaskSeat>[0],
    ) => {
      let birth = birthDerivedTaskSeat(seatInput).pipe(
        Effect.provideContext(derivedSeatContext),
        Effect.provideService(Crypto.Crypto, seatCrypto),
      )
      if (Option.isSome(contextProvisions))
        birth = birth.pipe(
          Effect.provideService(
            ContextTaskProvisionService,
            contextProvisions.value,
          ),
        )
      if (Option.isSome(collectiveProvisions))
        birth = birth.pipe(
          Effect.provideService(
            CollectiveTaskProvisionService,
            collectiveProvisions.value,
          ),
        )
      return birth
    }

    return TaskRewindService.of({
      rewind: (command) =>
        Effect.gen(function* () {
          const decodedCommand = yield* decodeCommand(command)
          const { input, identity } = decodedCommand
          const commandFingerprint = `sha256:${yield* sha256Hex([canonicalJson(decodedCommand)])}`
          const operationId = yield* sha256Hex([
            input.rootId,
            input.commandId,
            input.idempotencyKey,
          ])
          const rewindId = `rewind:${operationId}`
          const childTaskId = `task:rewind:${operationId}`
          const refuse = (reason: string) =>
            Effect.fail(
              serviceError({
                rootId: input.rootId,
                taskId: input.taskId,
                reason,
              }),
            )
          return yield* kernel.withTaskTransactions(
            [input.taskId, childTaskId],
            withSqliteTransaction(
              Effect.gen(function* () {
                const maybeRoot = yield* taskTrees.getRootForIdentity({
                  rootId: input.rootId,
                  identity,
                })
                if (
                  Option.isNone(maybeRoot) ||
                  !taskOwnsTask({
                    taskTree: maybeRoot.value,
                    taskId: input.taskId,
                  })
                )
                  return yield* refuse(
                    "The root Task does not own this rewind Task for the authenticated identity.",
                  )
                const taskTree = maybeRoot.value
                if (taskTree.root.kind !== "ordinary")
                  return yield* refuse(
                    "Only an ordinary root Task with complete Goal authority can be rewound.",
                  )
                const owner = yield* tenancy.require({
                  schemaVersion: TASK_TENANCY_OWNER_SCHEMA_VERSION,
                  rootRef: {
                    kind: "task",
                    taskId: input.rootId,
                  },
                })
                const principal = owner.ownerPrincipal
                const viewerPrincipalId =
                  principal.kind === "context_identity"
                    ? principal.contextIdentityId
                    : principal.collectiveContextId
                const decide = Effect.gen(function* () {
                  const found = yield* queries.snapshot({
                    rootId: input.rootId,
                    taskId: input.rootId,
                    viewerPrincipalId,
                    minimumGraphHeadRevisionId: null,
                  })
                  if (
                    Option.isNone(found) ||
                    found.value.root.kind !== "ordinary" ||
                    found.value.goal === null
                  )
                    return yield* refuse(
                      "Only an ordinary root Task with complete Goal authority can be rewound.",
                    )
                  const snapshot = found.value
                  const root = snapshot.root
                  const parentGoal = snapshot.tasks.find(
                    (task) => task.taskId === input.taskId,
                  )?.goal
                  if (!parentGoal)
                    return yield* refuse("The parent Task Goal is missing.")
                  if (
                    root.kind !== "ordinary" ||
                    root.graphHeadRevisionId !==
                      input.expectedGraphHeadRevisionId ||
                    parentGoal.ref.revisionId !==
                      input.expectedTaskGoalRevisionId
                  )
                    return yield* refuse(
                      "The observed root Task graph or Task Goal head changed before rewind admission.",
                    )
                  const maybeTask = yield* taskQueries.getTaskForIdentity({
                    taskId: input.taskId,
                    identity,
                  })
                  if (Option.isNone(maybeTask))
                    return yield* refuse("The parent Task is missing.")
                  const parent = maybeTask.value
                  const authorCheck = Effect.gen(function* () {
                    const caller = personRef(decodedCommand.personId)
                    yield* requireTaskControlAuthorPrincipal({
                      task: parent,
                      caller,
                      operation: "steer",
                      tenancyOwner: principal,
                    })
                    return caller
                  }).pipe(Effect.catch((refusal) => refuse(refusal.message)))
                  const caller = yield* Option.isSome(contextIdentities)
                    ? authorCheck.pipe(
                        Effect.provideService(
                          ContextIdentityPersistenceRepository,
                          contextIdentities.value,
                        ),
                      )
                    : authorCheck
                  if (isActiveTask(parent))
                    return yield* refuse(
                      "A Task is rewound only once it has settled and no Attempt of it is running.",
                    )
                  const cutIndex = parent.content.turns.findIndex(
                    (turn) => turn.turnId === input.revertTurnId,
                  )
                  const cutTurn = parent.content.turns[cutIndex]
                  if (
                    cutIndex < 0 ||
                    !cutTurn ||
                    cutTurn.origin.kind !== "user"
                  )
                    return yield* refuse(
                      "The requested turn is not a user rewind boundary.",
                    )
                  const cutTurnEntry = yield* conversations
                    .turn({ taskId: parent.taskId, turnId: cutTurn.turnId })
                    .pipe(
                      Effect.mapError(
                        (cause) =>
                          new TaskRewindUnavailable({
                            rootId: input.rootId,
                            taskId: input.taskId,
                            reason: `The cut turn could not be read: ${cause.message}`,
                          }),
                      ),
                    )
                  if (cutTurnEntry === undefined)
                    return yield* refuse(
                      "The cut turn is not on the root Task's conversation stream.",
                    )
                  if (
                    cutTurnEntry.value.rootId !== taskTree.root.rootId ||
                    parent.rootRef.taskId !== taskTree.root.rootId
                  )
                    return yield* refuse(
                      "The rewind's cut turn must belong to the same root Task.",
                    )
                  const cutEvidence = journalEntryEvidenceRef({
                    taskId: cutTurn.taskId,
                    entryId: cutTurnEntry.entry.entryId,
                  })
                  const createdAt = new Date(
                    yield* Clock.currentTimeMillis,
                  ).toISOString()
                  const survivingTurns = parent.content.turns.slice(0, cutIndex)
                  const boundary = decodeTaskRewindBoundary({
                    rewindId,
                    parentTaskId: parent.taskId,
                    revertTurnId: cutTurn.turnId,
                    cutTurnId: cutTurn.turnId,
                    survivingThroughTurnId:
                      survivingTurns.at(-1)?.turnId ?? null,
                    survivingTurnIds: survivingTurns.map((turn) => turn.turnId),
                    restoredTurnRef: {
                      kind: "task_turn",
                      taskId: cutTurn.taskId,
                      turnId: cutTurn.turnId,
                    },
                    sourceEvidenceRef: cutEvidence,
                    createdAt,
                  })
                  const goalContent = parentGoal.goal
                  const child =
                    survivingTurns.length === 0
                      ? null
                      : yield* remapSurvivingTask({
                          childTaskId,
                          goalRef: {
                            rootId: taskTree.root.rootId,
                            taskId: childTaskId,
                            revisionId: `task-goal:${operationId}`,
                          },
                          boundary,
                          command: decodedCommand,
                          createdAt,
                          parent,
                          goalContent,
                          goalRevision: parentGoal,
                          survivingTurns,
                        })
                  const provenance = {
                    commandId: input.commandId,
                    idempotencyKey: input.idempotencyKey,
                    author: principal,
                    authorityEvidenceRef: cutEvidence,
                    sourceEvidenceRefs: [cutEvidence],
                    admissionDecisionId: root.admissionDecisionId,
                    reason:
                      input.reason ??
                      "Rewind conversation history while preserving the root Task Goal.",
                    recordedAt: createdAt,
                  }
                  const mutations: TaskResponsibilityMutation[] = []
                  let childGoal: TaskGoalRevision | null = null
                  if (child !== null) {
                    const goalBody = {
                      schemaVersion: TASK_GOAL_SCHEMA_VERSION,
                      ref: {
                        rootId: taskTree.root.rootId,
                        taskId: child.task.taskId,
                        revisionId: `task-goal:${operationId}`,
                      },
                      rootGoalRef: root.goalHead,
                      revision: 1,
                      parentRevisionId: null,
                      goal: goalContent,
                      provenance,
                    }
                    childGoal = yield* Schema.decodeUnknownEffect(
                      TaskGoalRevisionSchema,
                    )({
                      ...goalBody,
                      contentAddress: `sha256:${yield* sha256Hex([canonicalJson(goalBody)])}`,
                    })
                    mutations.push({
                      kind: "admit_replay_task",
                      goalRef: childGoal.ref,
                      parentTaskGoalRef: parentGoal.ref,
                      rewindEvidenceRef: cutEvidence,
                    })
                  }
                  mutations.push({
                    kind: "reconcile_task",
                    taskGoalRef: parentGoal.ref,
                    disposition: child === null ? "replan" : "supersede",
                    replacementTaskId: child?.task.taskId ?? null,
                    evidenceRef: cutEvidence,
                  })
                  const graphBody = {
                    schemaVersion: TASK_RESPONSIBILITY_GRAPH_SCHEMA_VERSION,
                    rootId: taskTree.root.rootId,
                    revisionId: `task-graph:rewind:${operationId}`,
                    revision: snapshot.graph.length + 1,
                    expectedPriorHeadRevisionId:
                      input.expectedGraphHeadRevisionId,
                    rootGoalRef: root.goalHead,
                    proposingTaskId: parent.taskId,
                    proposalId: commandFingerprint,
                    receiptId: rewindId,
                    originEvidenceRef: cutEvidence,
                    provenance,
                    mutations,
                    committedAt: createdAt,
                  }
                  const graph = yield* Schema.decodeUnknownEffect(
                    TaskResponsibilityGraphRevisionSchema,
                  )({
                    ...graphBody,
                    contentAddress: `sha256:${yield* sha256Hex([canonicalJson(graphBody)])}`,
                  })
                  yield* authority.appendGraph(graph)
                  yield* commitTaskGraphRevised({
                    journal,
                    place: {
                      spaceId: taskTree.root.spaceRef.spaceId,
                      owner: principal,
                    },
                    revision: graph,
                    author: {
                      kind: "person",
                      personId: decodedCommand.personId,
                    },
                  })
                  const persisted =
                    child === null || childGoal === null
                      ? null
                      : yield* kernel.restoreRewoundTask({
                          task: child.task,
                          goal: childGoal,
                          author: {
                            kind: "person",
                            personId: decodedCommand.personId,
                          },
                          seat: flushSqliteTransactionBatches().pipe(
                            Effect.andThen(
                              birthRewoundTaskSeat({
                                parent,
                                taskId: child.task.taskId,
                                owner: principal,
                                actor: caller,
                                evidenceRefs: [cutEvidence],
                                admittedAt: createdAt,
                              }),
                            ),
                            Effect.mapError(
                              (cause) =>
                                new TaskCommandPolicyError({
                                  taskId: child.task.taskId,
                                  operation: "restoreRewoundTask",
                                  reason: cause.message,
                                }),
                            ),
                          ),
                          content: child.content,
                        })
                  yield* flushSqliteTransactionBatches()
                  const heads = yield* reader
                    .frontier({
                      reader: { kind: "task", taskId: parent.taskId },
                      scope: journalSpaceScope(taskTree.root.spaceRef.spaceId),
                      streams: [
                        { group: "conversation", subject: parent.taskId },
                      ],
                    })
                    .pipe(
                      Effect.mapError(
                        (cause) =>
                          new TaskRewindUnavailable({
                            rootId: input.rootId,
                            taskId: input.taskId,
                            reason: `The rewound Task's conversation head could not be read: ${cause.message}`,
                          }),
                      ),
                    )
                  return {
                    childTaskId: persisted?.taskId ?? null,
                    boundary,
                    cutTurnEntryId: cutTurnEntry.entry.entryId,
                    causes: [
                      ...new Set([cutTurnEntry.entry.entryId, ...heads]),
                    ].map((entryId) => ({
                      factId: entryId,
                      payloadDigest: entryId,
                    })),
                  }
                })
                const recorded = yield* rewindRoot({
                  rootId: taskTree.root.rootId,
                  spaceId: taskTree.root.spaceRef.spaceId,
                  owner: principal,
                  author: { kind: "person", personId: decodedCommand.personId },
                  idempotencyKey: input.idempotencyKey,
                  input: yield* Schema.decodeUnknownEffect(
                    FleetFactJsonValueSchema,
                  )(decodedCommand),
                  decide,
                }).pipe(
                  Effect.provideService(Journal, journal),
                  Effect.provideService(SqliteGatewayDatabase, database),
                  Effect.catchTag("JournalCommandConflict", () =>
                    refuse(
                      "The rewind command identity was already used with different bytes.",
                    ),
                  ),
                )
                const entry = recorded.entries[0]
                const [value] =
                  entry === undefined ? [] : yield* taskRewoundOf(entry)
                if (value === undefined)
                  return yield* refuse("The rewind recorded no rewound entry.")
                yield* announceTaskCommit(database, value.boundary.parentTaskId)
                const projected = yield* taskTrees.getRootForIdentity({
                  rootId: taskTree.root.rootId,
                  identity,
                })
                if (Option.isNone(projected))
                  return yield* refuse(
                    "The rewound root Task projection is unavailable.",
                  )
                const asRecorded = yield* taskSnapshotAsOf({
                  snapshot: projected.value,
                  entries: recorded.entries,
                  reader: { kind: "person", personId: decodedCommand.personId },
                }).pipe(Effect.provideService(JournalReader, reader))
                const sourceTask = yield* taskQueries.getTaskForIdentity({
                  taskId: value.boundary.restoredTurnRef.taskId,
                  identity,
                })
                const restoredTurn = Option.isSome(sourceTask)
                  ? sourceTask.value.content.turns.find(
                      (turn) =>
                        turn.turnId === value.boundary.restoredTurnRef.turnId,
                    )
                  : undefined
                if (restoredTurn === undefined)
                  return yield* refuse(
                    "The exact restored turn is unavailable.",
                  )
                const replayTask =
                  value.childTaskId === null
                    ? Option.none<TaskView>()
                    : yield* taskQueries.getTaskForIdentity({
                        taskId: value.childTaskId,
                        identity,
                      })
                if (value.childTaskId !== null && Option.isNone(replayTask))
                  return yield* refuse("The committed replay Task is missing.")
                return decodeTaskRewindResult({
                  status: "rewound",
                  rootId: taskTree.root.rootId,
                  rewindId: value.boundary.rewindId,
                  parentTaskId: value.boundary.parentTaskId,
                  taskTree: asRecorded,
                  timeline: projectTaskTimelineFromRoot(asRecorded),
                  restoredSubmission: restoredTurn.submission,
                  boundary: value.boundary,
                  ...(Option.isSome(replayTask)
                    ? {
                        taskId: replayTask.value.taskId,
                        task: replayTask.value,
                      }
                    : undefined),
                })
              }),
              database,
            ),
          )
        }).pipe(
          Effect.mapError((cause) =>
            cause instanceof TaskRewindError ||
            cause instanceof TaskRewindUnavailable
              ? cause
              : serviceError({
                  rootId: command.input.rootId,
                  taskId: command.input.taskId,
                  reason:
                    cause instanceof Error
                      ? String(cause)
                      : messageFromUnknown(cause),
                }),
          ),
        ),
    })
  }),
)
