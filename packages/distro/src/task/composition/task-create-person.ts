import { notePersonStart } from "#outer/task/triggers/schedule-pacing"
import { personRef } from "@outer/gate/contracts/context-identity"
import {
  COMPUTER_REMOVED,
  COMPUTER_REMOVED_MESSAGE,
  removedFromPersonHere,
} from "#outer/computers/removed-computer-starts"
import { goalContentText } from "@outer/gate/contracts/root-goal"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import { taskSeatRoute } from "#outer/journal/person-command"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { RequestTaskService } from "#outer/task/core/request-task"
import { AnsweredAsks, AskHeldElsewhere } from "#outer/task/core/task-ask-error"
import { programLanguageOf } from "@outer/gate/contracts/task-execution"
import {
  ADMIT_SUBMISSION_SCHEMA_VERSION,
  type AdmitSubmissionCommand,
  type AdmitSubmissionCreateTaskTarget,
  type AdmitSubmissionResult,
} from "@outer/gate/contracts/admit-submission"
import type { ContextIdentityOwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import type {
  TaskDependency,
  TaskReturnTo,
  TaskView,
} from "@outer/gate/contracts/task"
import {
  decodeTaskGraphProposal,
  flattenTaskCreateTrees,
  type TaskCreate,
  type TaskCreateDependency,
  type TaskCreateNode,
  existingTaskDependencies,
  taskCreateHasCycle,
  taskCreateTreeWithin,
  taskPlaceRequestOf,
  taskCreateVmNames,
  taskCreateWithPlaces,
  taskCreateWithRefusal,
  worksInParentCopy,
  TASK_RESULTS_TO_CONVERSATION,
} from "@outer/gate/contracts/task-graph"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { parsePlaceName } from "@outer/gate/contracts/place"
import { and, eq } from "drizzle-orm"
import { outerLocalAuthContextBindings } from "#outer/database/context-identity-schema"
import { Data, Effect, Option, Predicate, Schema, type Types } from "effect"
import {
  nodeTaskPlan,
  startFolderRefusalText,
  taskTitleOf,
} from "#outer/task/composition/task-node-plan"
import { SpaceFolderRepository } from "#outer/folders/repository"
import {
  type SpaceFolderId,
  SpaceFolderSpaceIdSchema,
} from "@outer/gate/contracts/space-folders"
import { canonicalJson } from "@outer/utils/canonical-json"
import { CollectiveAuthoredSubmissionAdmission } from "#outer/collectives/collective-task-intent-admission"
import { TYPED_BY_PERSON_KEY } from "#outer/conversation/typed-by-person"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import {
  agentWithoutPlace,
  TaskPlaceAuthority,
} from "#outer/execution-host/task-place"
import { RuntimePackRepository } from "#outer/runtime-packs/repository"
import {
  gatherOfferedPlaces,
  nothingGathered,
  withOfferedPlaces,
} from "#outer/execution-host/space-place-attachments"
import {
  resolveSpaceOwner,
  spaceMemberAdmissionAuthority,
} from "#outer/spaces/task-space-access"
import { AdmitSubmissionCommandService } from "#outer/roots/admit-submission-command"
import { TaskAuthorityRepository } from "#outer/roots/authority-repository"
import { requireTaskControlAuthorPrincipal } from "#outer/task/authority/task-control-author"
import { TaskCommandService } from "#outer/task/commands/service"
import {
  createOnManagerComputer,
  managerComputerForNewTasks,
  TaskCreateOnManagerComputerRefused,
} from "#outer/task/composition/task-create-on-manager-computer"
import {
  TaskGraphAdmissionRefused,
  TaskGraphAdmissionService,
} from "#outer/task/composition/task-graph-admission"
import { taskPlacePin } from "@outer/gate/contracts/space-places"
import { TaskSelection } from "#outer/task/core/task-selection"
import { selectionNotWarmIn } from "#outer/task/invocation/start-refusal"
import {
  type TaskQueryFailure,
  TaskQueryService,
} from "#outer/task/queries/service"
import {
  readableDependency,
  readableDependencyFromPairedComputers,
} from "#outer/task/composition/readable-dependency"
import {
  makeTaskShortIds,
  type TaskShortIdCandidate,
  TaskShortIdUnreadable,
} from "#outer/task/short-id"
import { resolveSharedSpaceTaskReadability } from "#outer/roots/shared-space-visibility"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { defaultRootFor } from "#outer/spaces/default-root"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import {
  resultsToAnotherPersons,
  resultsToNotFound,
} from "#outer/task/composition/task-results-to"
import * as NodeCrypto from "@outer/utils/node-crypto"

function holdsAccountOf(contextIdentityId: string) {
  return Effect.gen(function* () {
    const binding = yield* (yield* SqliteGatewayDatabase).db
      .select({ id: outerLocalAuthContextBindings.contextIdentityId })
      .from(outerLocalAuthContextBindings)
      .where(
        and(
          eq(
            outerLocalAuthContextBindings.contextIdentityId,
            contextIdentityId,
          ),
          eq(outerLocalAuthContextBindings.status, "active"),
        ),
      )
      .get()
    return binding !== undefined
  })
}

export class PersonTaskCreateRefused extends Data.TaggedError(
  "PersonTaskCreateRefused",
)<{
  readonly code:
    | "invalid"
    | "not_found"
    | "forbidden"
    | "cycle"
    | "refused"
    | "unavailable"
    | typeof COMPUTER_REMOVED
  readonly message: string
  readonly cause?: unknown
}> {}

type PersonTaskCreated = {
  readonly key: string
  readonly taskId: string
  readonly rootId: string
}

const WARM_RETRIES = 7

const PERSON_CREATE_CODES: ReadonlyArray<PersonTaskCreateRefused["code"]> = [
  "invalid",
  "not_found",
  "forbidden",
  "cycle",
  "refused",
  "unavailable",
  COMPUTER_REMOVED,
]

const personCreateCode = (code: string) =>
  PERSON_CREATE_CODES.find((known) => known === code) ?? "refused"

const refused = (
  code: PersonTaskCreateRefused["code"],
  message: string,
  cause?: unknown,
) => new PersonTaskCreateRefused({ code, message, cause })

function messageOf(cause: unknown) {
  return Predicate.hasProperty(cause, "message") &&
    Predicate.isString(cause.message)
    ? cause.message
    : String(cause)
}

function loneRoot(
  entry: PersonTaskCreated,
  created: ReadonlyArray<PersonTaskCreated>,
) {
  return (
    entry.taskId === entry.rootId &&
    !created.some(
      (other) => other.rootId === entry.taskId && other.taskId !== entry.taskId,
    )
  )
}

function refuseNode(node: TaskCreateNode) {
  if (node.forkTurns !== undefined)
    return "forkTurns copies the creating Task's conversation, and a person's create call has none"
  if (node.runsAs !== undefined)
    return "runsAs names a delivery's sender, and a person's create call is already their own turn"
  return undefined
}

function personStartFolder(input: {
  readonly node: TaskCreateNode
  readonly person: ContextIdentityOwnerPrincipalRef
  readonly spaceId: string
}) {
  return Effect.gen(function* () {
    const name = input.node.folder
    if (name === undefined) return undefined
    const folders = yield* Effect.serviceOption(SpaceFolderRepository)
    if (Option.isNone(folders))
      return yield* refused(
        "unavailable",
        "This Gateway reads no Folders, so a Task cannot start in one.",
      )
    const attached = yield* folders.value
      .listAttached(
        input.person,
        Schema.decodeUnknownSync(SpaceFolderSpaceIdSchema)(input.spaceId),
      )
      .pipe(
        Effect.mapError((cause) => refused("refused", cause.message, cause)),
      )
    const named = attached.find(
      (folder) =>
        folder.family === "materializable_file_tree" &&
        folder.mentionHandle === name,
    )
    return named === undefined
      ? yield* refused("invalid", startFolderRefusalText(input.node.key, name))
      : named.folderId
  })
}

function rootCommand(input: {
  readonly key: string
  readonly node: TaskCreateNode
  readonly personId: string
  readonly spaceId: string
  readonly sentByPerson: boolean
  readonly requestedAt: string
  readonly dependsOn: ReadonlyArray<TaskDependency>
  readonly startFolderId: SpaceFolderId | undefined
  readonly returnTo: TaskReturnTo | undefined
}): AdmitSubmissionCommand {
  const node = input.node
  const target: Types.Mutable<AdmitSubmissionCreateTaskTarget> = {
    kind: "create_task",
    title: taskTitleOf(node),
  }
  const origin: Types.Mutable<AdmitSubmissionCommand["origin"]> = {
    kind: "user",
    personId: input.personId,
    spaceId: input.spaceId,
    source: "gateway.task.create",
    occurredAt: input.requestedAt,
  }
  if (input.sentByPerson) origin.metadata = { [TYPED_BY_PERSON_KEY]: true }
  const task = nodeTaskPlan({ node, forkTurns: undefined, child: false })
  task.consequenceClass = "reversible"
  if (node.executionSelection !== undefined)
    task.executionSelection = {
      selection: node.executionSelection,
      source: "prompt_structured",
    }
  if (input.dependsOn.length > 0) task.dependsOn = input.dependsOn
  if (input.startFolderId !== undefined)
    task.startFolderId = input.startFolderId
  if (input.returnTo !== undefined) task.returnTo = input.returnTo
  return {
    schemaVersion: ADMIT_SUBMISSION_SCHEMA_VERSION,
    idempotencyKey: `create:${input.key}:${node.key}`,
    identity: { personId: input.personId, spaceId: input.spaceId },
    target,
    sender: { kind: "person", personId: input.personId },
    origin,
    submission: {
      kind: "prompt",
      summary: node.goal.statement,
      parts: [{ kind: "text", text: goalContentText(node.goal) }],
    },
    resourceScope: { kind: "space_wide" },
    task,
    originEvidence: {
      kind: "fact",
      source: { kind: "user", label: "Task created by its author" },
      summary: node.goal.statement,
      visibility: "task",
    },
    requestedAt: input.requestedAt,
  }
}

const NO_CONVERSATION_FOR_RESULTS =
  'results_to_refused: this Space has no conversation of yours for "conversation" to name, so nothing can be woken by this Task\'s results; name a Task you may message, or leave resultsTo off. Nothing was asked or created.'

function rootResultsTo(input: {
  readonly person: ContextIdentityOwnerPrincipalRef
  readonly spaceId: string
  readonly node: TaskCreateNode
}) {
  return Effect.gen(function* () {
    const named = input.node.resultsTo
    if (named === undefined) return undefined
    if (named === TASK_RESULTS_TO_CONVERSATION)
      return yield* refused("refused", NO_CONVERSATION_FOR_RESULTS)
    const queries = yield* TaskQueryService
    const target = Option.getOrUndefined(
      yield* queries
        .getTask(named)
        .pipe(Effect.mapError((cause) => refused("refused", messageOf(cause)))),
    )
    if (target === undefined)
      return yield* refused("refused", resultsToNotFound(named))
    if (target.spaceRef.spaceId !== input.spaceId)
      return yield* refused(
        "refused",
        `results_to_refused: Task ${named} is in another Space, and a new root's results wake only a Task in its own Space. Nothing was asked or created.`,
      )
    const member = target.declaration?.member
    if (member !== undefined && member !== input.person.contextIdentityId)
      return yield* refused("refused", resultsToAnotherPersons(named))
    yield* requireTaskControlAuthorPrincipal({
      task: target,
      caller: input.person,
      operation: "steer",
      tenancyOwner:
        (yield* queries.getTaskOwnerBinding(target.taskId))?.ownerPrincipal ??
        null,
    }).pipe(
      Effect.provideService(
        SqliteGatewayDatabase,
        yield* SqliteGatewayDatabase,
      ),
      Effect.mapError(() =>
        refused(
          "refused",
          `results_to_refused: you may not message Task ${named}, so this Task cannot have it woken by its results. Nothing was asked or created.`,
        ),
      ),
    )
    return {
      taskId: target.taskId,
      rootRef: { kind: "task" as const, taskId: target.rootRef.taskId },
    }
  })
}

function admitChildren(input: {
  readonly key: string
  readonly root: AdmitSubmissionResult
  readonly children: ReadonlyArray<TaskCreateNode>
  readonly requestedAt: string
}) {
  return Effect.gen(function* () {
    const graph = yield* TaskGraphAdmissionService
    const taskTrees = yield* TaskAuthorityRepository
    const root = Option.getOrUndefined(
      yield* taskTrees.getRoot(input.root.rootRef.taskId),
    )
    if (root === undefined || root.kind !== "ordinary")
      return yield* refused(
        "refused",
        `root Task ${input.root.rootRef.taskId} cannot take children created with its root.`,
      )
    const receipt = yield* graph.admit({
      proposal: decodeTaskGraphProposal({
        proposalId: `create:${input.key}:${input.root.taskRef.taskId}`,
        rootId: root.rootId,
        expectedPriorHeadRevisionId: root.graphHeadRevisionId,
        rootGoalRef: root.goalHead,
        parentTaskId: input.root.taskRef.taskId,
        originEvidenceRef: input.root.originEvidenceRef,
        trees: input.children,
      }),
      actorAttemptId: null,
      proposedAt: input.requestedAt,
    })
    return receipt.labelMap.map((entry) => ({
      key: entry.label,
      taskId: entry.taskRef.taskId,
      rootId: root.rootId,
    }))
  })
}

function createUnderParent(input: {
  readonly person: ContextIdentityOwnerPrincipalRef
  readonly parent: TaskView
  readonly call: TaskCreate & { readonly key: string }
  readonly requestedAt: string
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const queries = yield* TaskQueryService
    yield* requireTaskControlAuthorPrincipal({
      task: input.parent,
      caller: input.person,
      operation: "steer",
      tenancyOwner:
        (yield* queries.getTaskOwnerBinding(input.parent.taskId))
          ?.ownerPrincipal ?? null,
    }).pipe(
      Effect.provideService(SqliteGatewayDatabase, database),
      Effect.mapError((cause) => refused("forbidden", cause.message, cause)),
    )
    if (
      input.call.space !== undefined &&
      input.call.space !== input.parent.spaceRef.spaceId
    )
      return yield* refused(
        "invalid",
        `Task ${input.parent.taskId} is not in Space ${input.call.space}.`,
      )
    const root = Option.getOrUndefined(
      yield* (yield* TaskAuthorityRepository).getRoot(
        input.parent.rootRef.taskId,
      ),
    )
    const originEvidenceRef = input.parent.initiatingEvidenceRefs[0]
    if (
      root === undefined ||
      root.kind !== "ordinary" ||
      originEvidenceRef === undefined
    )
      return yield* refused(
        "refused",
        `Task ${input.parent.taskId} is not in a root Task that takes new Tasks.`,
      )
    const proposalId = `create:${input.person.contextIdentityId}:${input.call.key}`
    const graph = yield* TaskGraphAdmissionService
    const facts = yield* FleetFactRepository
    const localIdentity = yield* LocalComputerIdentity
    const admitHere = Effect.gen(function* () {
      const answered = (yield* AnsweredAsks).get(proposalId)
      if (answered !== undefined)
        return answered.created.map((created) => ({
          key: created.label,
          taskId: created.taskId,
          rootId: root.rootId,
        }))
      const receipt = yield* graph
        .admit({
          proposal: decodeTaskGraphProposal({
            proposalId,
            rootId: root.rootId,
            expectedPriorHeadRevisionId: root.graphHeadRevisionId,
            rootGoalRef: root.goalHead,
            parentTaskId: input.parent.taskId,
            originEvidenceRef,
            trees: input.call.trees,
          }),
          actorAttemptId: null,
          proposedAt: input.requestedAt,
        })
        .pipe(
          Effect.catch((cause) =>
            Effect.gen(function* () {
              const seat = yield* taskSeatRoute({
                taskId: root.rootId,
                spaceId: input.parent.spaceRef.spaceId,
              }).pipe(
                Effect.provideService(FleetFactRepository, facts),
                Effect.provideService(LocalComputerIdentity, localIdentity),
                Effect.option,
              )
              if (Option.isNone(seat) || seat.value.kind !== "remote")
                return yield* Effect.fail(cause)
              return yield* new AskHeldElsewhere({
                rootId: root.rootId,
                spaceId: input.parent.spaceRef.spaceId,
                person: personRef(input.parent.identity.personId),
                askingTaskId: input.parent.taskId,
                attemptId: null,
                message:
                  "The computer that holds this Task's tree has to admit the new Tasks.",
                ask: {
                  kind: "graph",
                  key: proposalId,
                  parentTaskId: input.parent.taskId,
                  originEvidenceRef,
                  trees: input.call.trees,
                  authorityRefs: [],
                  proposedAt: input.requestedAt,
                  forkedConversation: [],
                  placements: {},
                },
              })
            }),
          ),
        )
      return receipt.labelMap.map((entry) => ({
        key: entry.label,
        taskId: entry.taskRef.taskId,
        rootId: root.rootId,
      }))
    })
    return yield* admitHere
  })
}

function createRoots(input: {
  readonly personId: string
  readonly person: ContextIdentityOwnerPrincipalRef
  readonly spaceId: string
  readonly call: TaskCreate & { readonly key: string }
  readonly sentByPerson: boolean
  readonly requestedAt: string
}) {
  return Effect.gen(function* () {
    const accepts = yield* AdmitSubmissionCommandService
    const places = yield* TaskPlaceAuthority
    const kernel = yield* TaskCommandService
    const collective = yield* Effect.serviceOption(
      CollectiveAuthoredSubmissionAdmission,
    )
    const space = yield* resolveSpaceOwner(input.spaceId).pipe(
      Effect.mapError((cause) => refused("not_found", cause.message, cause)),
    )
    yield* requireReadableDependencies({
      person: input.person,
      spaceId: space.spaceId,
      trees: input.call.trees,
      read: readableDependency,
    })
    if (
      flattenTaskCreateTrees(input.call.trees).some(
        ({ node }) => node.checkout !== undefined,
      )
    )
      return yield* refused(
        "refused",
        "checkout_refused: a Task is created with no checkout; it checks out what it needs itself, with task_files checkout. Nothing was created.",
      )
    const returnsTo = yield* Effect.forEach(input.call.trees, (tree) =>
      rootResultsTo({
        person: input.person,
        spaceId: space.spaceId,
        node: tree,
      }),
    )
    const created: Array<PersonTaskCreated> = []
    for (const [index, tree] of input.call.trees.entries()) {
      const returnTo = returnsTo[index]
      const treeKeys = new Set(
        flattenTaskCreateTrees([tree]).map(({ node }) => node.key),
      )
      const own = taskCreateTreeWithin(tree, treeKeys)
      const startFolderId = yield* personStartFolder({
        node: own,
        person: input.person,
        spaceId: space.spaceId,
      })
      const withDependencies = rootCommand({
        key: input.call.key,
        node: { ...own, children: undefined, dependsOn: undefined },
        personId: input.personId,
        spaceId: space.spaceId,
        sentByPerson: input.sentByPerson,
        requestedAt: input.requestedAt,
        dependsOn: existingTaskDependencies(tree.dependsOn),
        startFolderId,
        returnTo,
      })
      const placeRequest = taskPlaceRequestOf(tree.places)
      const committed = yield* accepts
        .getCommandState({
          ownerPrincipal: space.owner,
          identity: withDependencies.identity,
          idempotencyKey: withDependencies.idempotencyKey,
        })
        .pipe(
          Effect.mapError((cause) => refused("refused", cause.message, cause)),
        )
      if (Option.isSome(committed)) {
        const earlier = yield* (yield* TaskQueryService).getTask(
          committed.value.result.taskRef.taskId,
        )
        if (
          Option.isNone(earlier) ||
          canonicalJson(earlier.value.goalContent) !== canonicalJson(tree.goal)
        )
          return yield* refused(
            "invalid",
            `key_reused: create call ${input.call.key} already created a different ${tree.key}.`,
          )
      }
      const accepted = Option.isSome(committed)
        ? committed.value.result
        : space.owner.kind === "collective"
          ? Option.isNone(collective)
            ? yield* refused(
                "unavailable",
                "A Task in a collective's Space cannot be created on this computer.",
              )
            : yield* collective.value
                .accept({
                  personId: input.personId,
                  owner: space.owner,
                  command: withDependencies,
                  ...(placeRequest === undefined
                    ? {}
                    : { place: placeRequest }),
                })
                .pipe(
                  Effect.mapError((cause) =>
                    refused("refused", cause.message, cause),
                  ),
                )
          : yield* Effect.gen(function* () {
              if (
                space.owner.kind === "context_identity" &&
                space.owner.contextIdentityId !==
                  input.person.contextIdentityId &&
                !(yield* holdsAccountOf(space.owner.contextIdentityId))
              )
                return yield* refused(
                  "refused",
                  "A Task in a Space another person owns starts on one of that person's computers, and this computer is not one of them. Send it to the Space as a message, or start it from one of those computers.",
                )
              const authority = yield* spaceMemberAdmissionAuthority({
                authority: {
                  ownerPrincipal: input.person,
                  actingPrincipal: input.person,
                  source: "local_auth_context",
                  authorityRef: `person:${input.personId}`,
                },
                spaceId: space.spaceId,
              }).pipe(
                Effect.mapError((cause) =>
                  refused("forbidden", messageOf(cause), cause),
                ),
              )
              const executor = tree.executor
              const codeMode = programLanguageOf(executor) === "code_mode"
              const place = taskPlacePin({
                choice: yield* places
                  .pin({
                    spaceId: space.spaceId,
                    author: input.person,
                    executor:
                      executor?.kind === "program" ? "program" : "agent",
                    isolatedOnly: codeMode,
                    ...(placeRequest === undefined
                      ? {}
                      : { requested: placeRequest }),
                  })
                  .pipe(
                    agentWithoutPlace(
                      executor?.kind === "program" ? "program" : "agent",
                    ),
                    Effect.mapError((cause) =>
                      refused("refused", messageOf(cause), cause),
                    ),
                  ),
                withoutWorkspace: codeMode,
              })
              return yield* accepts.acceptWithAuthority({
                command:
                  place === undefined
                    ? withDependencies
                    : {
                        ...withDependencies,
                        task: { ...withDependencies.task, place },
                      },
                authority,
                selectionRequired: true,
              })
            }).pipe(
              Effect.mapError((cause) =>
                cause instanceof PersonTaskCreateRefused
                  ? cause
                  : refused("refused", messageOf(cause), cause),
              ),
            )
      if (returnTo !== undefined && Option.isNone(committed))
        yield* kernel.addDependencies({
          taskId: returnTo.taskId,
          dependsOn: [{ taskId: accepted.taskRef.taskId }],
          reason: `Create call ${input.call.key} has Task ${returnTo.taskId} woken by the results of ${tree.key}.`,
        })
      created.push({
        key: tree.key,
        taskId: accepted.taskRef.taskId,
        rootId: accepted.rootRef.taskId,
      })
      if (own.children !== undefined && own.children.length > 0)
        created.push(
          ...(yield* admitChildren({
            key: input.call.key,
            root: accepted,
            children: own.children,
            requestedAt: input.requestedAt,
          })),
        )
    }
    const taskIdByKey = new Map(
      created.map((entry) => [entry.key, entry.taskId]),
    )
    const treeOf = new Map<string, number>()
    input.call.trees.forEach((tree, index) => {
      for (const { node } of flattenTaskCreateTrees([tree]))
        treeOf.set(node.key, index)
    })
    for (const { node } of flattenTaskCreateTrees(input.call.trees)) {
      const crossTree = (node.dependsOn ?? []).flatMap((dependency) =>
        "key" in dependency &&
        treeOf.get(dependency.key) !== treeOf.get(node.key)
          ? [
              {
                taskId: taskIdByKey.get(dependency.key)!,
              },
            ]
          : [],
      )
      if (crossTree.length > 0)
        yield* kernel.addDependencies({
          taskId: taskIdByKey.get(node.key)!,
          dependsOn: crossTree,
          reason: `Create call ${input.call.key} ordered ${node.key} after another tree.`,
        })
    }
    return created
  })
}

function resolvedNames(input: {
  readonly person: ContextIdentityOwnerPrincipalRef
  readonly call: TaskCreate & { readonly key: string }
}) {
  return Effect.gen(function* () {
    const queries = yield* TaskQueryService
    const database = yield* SqliteGatewayDatabase
    const shortIds = yield* makeTaskShortIds.pipe(
      Effect.provide(NodeCrypto.layer),
    )
    const readable = (candidate: TaskShortIdCandidate) =>
      resolveSharedSpaceTaskReadability({
        rootId: candidate.rootId,
        viewer: input.person,
      }).pipe(
        Effect.map(Option.isSome),
        Effect.provideService(SqliteGatewayDatabase, database),
        Effect.mapError(
          (cause) =>
            new TaskShortIdUnreadable({
              message: "A short id candidate's visibility is unreadable.",
              cause,
            }),
        ),
      )
    const named = (text: string, spaceIds: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        if (Option.isSome(yield* queries.getTask(text))) return text
        const resolved = yield* shortIds
          .resolve({ spaceIds, text, readable })
          .pipe(
            Effect.catchTag("TaskShortIdAmbiguous", (ambiguity) =>
              Effect.fail(refused("invalid", ambiguity.message, ambiguity)),
            ),
          )
        return Option.isSome(resolved) ? resolved.value.taskId : text
      })
    const homeSpaceIds =
      input.call.space === undefined
        ? yield* (yield* OuterSpacesRepository)
            .getUserSpace(input.person, "main")
            .pipe(Effect.map((space) => (space === null ? [] : [space.id])))
        : [input.call.space]
    const parent =
      input.call.parent === undefined
        ? undefined
        : yield* named(input.call.parent, homeSpaceIds)
    const parentTask =
      parent === undefined
        ? undefined
        : Option.getOrUndefined(yield* queries.getTask(parent))
    const treeSpaceIds =
      parentTask === undefined ? homeSpaceIds : [parentTask.spaceRef.spaceId]
    const rules = yield* Effect.serviceOption(SpaceRulesStore)
    const conversation =
      parent === undefined &&
      input.call.space !== undefined &&
      Option.isSome(rules) &&
      input.call.trees.some(
        (tree) => tree.resultsTo === TASK_RESULTS_TO_CONVERSATION,
      )
        ? Option.getOrUndefined(
            yield* defaultRootFor({
              spaceId: input.call.space,
              viewer: input.person.contextIdentityId,
            }).pipe(
              Effect.provideService(SpaceRulesStore, rules.value),
              Effect.provideService(SqliteGatewayDatabase, database),
              Effect.orElseSucceed(() => Option.none()),
            ),
          )?.taskId
        : undefined
    const node = (
      tree: TaskCreateNode,
      top: boolean,
    ): Effect.Effect<
      TaskCreateNode,
      PersonTaskCreateRefused | TaskShortIdUnreadable | TaskQueryFailure
    > =>
      Effect.gen(function* () {
        const resolved: Types.Mutable<TaskCreateNode> = { ...tree }
        if (tree.dependsOn !== undefined) {
          const dependsOn: Array<TaskCreateDependency> = []
          for (const dependency of tree.dependsOn)
            dependsOn.push(
              "taskId" in dependency
                ? {
                    ...dependency,
                    taskId: yield* named(dependency.taskId, treeSpaceIds),
                  }
                : dependency,
            )
          resolved.dependsOn = dependsOn
        }
        if (tree.resultsTo !== undefined)
          resolved.resultsTo =
            tree.resultsTo !== TASK_RESULTS_TO_CONVERSATION
              ? yield* named(tree.resultsTo, treeSpaceIds)
              : top && parent === undefined && conversation !== undefined
                ? conversation
                : tree.resultsTo
        if (tree.children !== undefined) {
          const children: Array<TaskCreateNode> = []
          for (const child of tree.children)
            children.push(yield* node(child, false))
          resolved.children = children
        }
        return resolved
      })
    const trees = yield* Effect.forEach(input.call.trees, (tree) =>
      node(tree, true),
    )
    return {
      ...input.call,
      ...(parent === undefined ? {} : { parent }),
      trees,
    }
  })
}

function taskIdDependencies(trees: ReadonlyArray<TaskCreateNode>) {
  return flattenTaskCreateTrees(trees).flatMap(({ node }) =>
    (node.dependsOn ?? []).flatMap((dependency) =>
      "taskId" in dependency ? [dependency.taskId] : [],
    ),
  )
}

function dependencySpace(call: TaskCreate) {
  return Effect.gen(function* () {
    if (taskIdDependencies(call.trees).length === 0) return undefined
    if (call.parent !== undefined) {
      const parent = yield* (yield* TaskQueryService)
        .getTask(call.parent)
        .pipe(
          Effect.mapError((cause) =>
            refused("refused", messageOf(cause), cause),
          ),
        )
      return Option.getOrUndefined(parent)?.spaceRef.spaceId
    }
    if (call.space === undefined) return undefined
    const space = yield* resolveSpaceOwner(call.space).pipe(
      Effect.mapError((cause) => refused("not_found", cause.message, cause)),
    )
    return space.spaceId
  })
}

function requireReadableDependencies(input: {
  readonly person: ContextIdentityOwnerPrincipalRef
  readonly spaceId: string
  readonly trees: ReadonlyArray<TaskCreateNode>
  readonly read: typeof readableDependency
}) {
  return Effect.forEach(
    taskIdDependencies(input.trees),
    (taskId) =>
      input
        .read({
          taskId,
          spaceId: input.spaceId,
          reader: input.person,
        })
        .pipe(
          Effect.mapError((cause) =>
            refused("forbidden", cause.message, cause),
          ),
        ),
    { discard: true },
  )
}

function leasesBeforeTheDatabase(call: TaskCreate) {
  return Effect.gen(function* () {
    if (call.parent === undefined)
      return [
        ...new Set(
          call.trees.flatMap((tree) =>
            tree.resultsTo === undefined ||
            tree.resultsTo === TASK_RESULTS_TO_CONVERSATION
              ? []
              : [tree.resultsTo],
          ),
        ),
      ]
    const parent = yield* (yield* TaskQueryService)
      .getStoredTask(call.parent)
      .pipe(Effect.orElseSucceed(() => Option.none()))
    const named = flattenTaskCreateTrees(call.trees).flatMap(({ node }) =>
      node.resultsTo === undefined
        ? []
        : node.resultsTo === TASK_RESULTS_TO_CONVERSATION
          ? Option.isSome(parent)
            ? [parent.value.rootRef.taskId]
            : []
          : [node.resultsTo],
    )
    return [...new Set([call.parent, ...named])]
  })
}

export function createTaskForPerson(input: {
  readonly personId: string
  readonly person: ContextIdentityOwnerPrincipalRef
  readonly call: TaskCreate
  readonly sentByPerson: boolean
  readonly requestedAt: string
  readonly onManagerComputer?: true
}) {
  return Effect.gen(function* () {
    const key = input.call.key
    if (key === undefined)
      return yield* refused(
        "invalid",
        "A person's create call names its key, so a retry returns the Task it already created.",
      )
    if (
      yield* removedFromPersonHere(input.personId).pipe(
        Effect.mapError((cause) =>
          refused(
            "unavailable",
            "Whether this computer was removed from your computers could not be read.",
            cause,
          ),
        ),
      )
    )
      return yield* refused(COMPUTER_REMOVED, COMPUTER_REMOVED_MESSAGE)
    for (const { node } of flattenTaskCreateTrees(input.call.trees)) {
      const withRefusal = taskCreateWithRefusal(node)
      if (withRefusal !== undefined)
        return yield* refused("invalid", `with_removed: ${withRefusal}`)
      const vm = taskCreateVmNames(node.place)[0]
      if (vm !== undefined)
        return yield* refused(
          "invalid",
          `vm_named: node ${node.key} names the VM ${vm}, and a person's create call names a place, so nothing was created: name ${parsePlaceName(vm).place} and say in its goal to run places use "${vm}".`,
        )
    }
    const placed = taskCreateWithPlaces(input.call)
    if (placed.kind === "refused")
      return yield* refused("invalid", `${placed.issue} Nothing was created.`)
    const call = yield* resolvedNames({
      person: input.person,
      call: { ...placed.call, key },
    }).pipe(
      Effect.mapError((cause) =>
        cause instanceof PersonTaskCreateRefused
          ? cause
          : refused("refused", messageOf(cause), cause),
      ),
    )
    for (const { node } of flattenTaskCreateTrees(call.trees)) {
      const issue = refuseNode(node)
      if (issue !== undefined)
        return yield* refused("invalid", `${node.key}: ${issue}.`)
      if (worksInParentCopy(node))
        return yield* refused(
          "invalid",
          `parent_workspace_refused (${call.parent === undefined ? "new_root" : "not_own_child"}): Task ${node.key} cannot work in a creator's copy: only a running Task gives its own direct child its copy, with place "<place>:parent".`,
        )
    }
    if (taskCreateHasCycle(call.trees))
      return yield* refused(
        "cycle",
        "The create call's dependencies form a cycle, so nothing was created.",
      )
    if (
      call.wait !== undefined ||
      call.deadline !== undefined ||
      call.authorityExpiresAt !== undefined ||
      call.consequence !== undefined
    )
      return yield* refused(
        "invalid",
        "wait, deadline, authorityExpiresAt and consequence belong to a Task creating Tasks, not to a person's own create call.",
      )
    const managerComputer =
      input.onManagerComputer === true ||
      call.parent !== undefined ||
      call.space === undefined
        ? Option.none<string>()
        : yield* resolveSpaceOwner(call.space).pipe(
            Effect.option,
            Effect.flatMap((owned) =>
              Option.isNone(owned)
                ? Effect.succeed(Option.none<string>())
                : managerComputerForNewTasks(owned.value.spaceId),
            ),
          )
    if (Option.isSome(managerComputer))
      return yield* createOnManagerComputer({
        personId: input.personId,
        computerId: managerComputer.value,
        call,
        sentByPerson: input.sentByPerson,
        requestedAt: input.requestedAt,
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof TaskCreateOnManagerComputerRefused
            ? refused(personCreateCode(cause.code), cause.message, cause)
            : refused("unavailable", messageOf(cause), cause),
        ),
      )
    const database = yield* SqliteGatewayDatabase
    const queries = yield* TaskQueryService
    const kernel = yield* TaskCommandService
    const supply = yield* Effect.serviceOption(RuntimePackRepository)
    const pinsPlaces =
      call.parent === undefined ||
      flattenTaskCreateTrees(call.trees).some(
        ({ node }) => node.places !== undefined,
      )
    const offered = pinsPlaces
      ? withOfferedPlaces(
          yield* gatherOfferedPlaces((yield* TaskPlaceAuthority).declarations),
        )
      : nothingGathered
    const selection = yield* Effect.serviceOption(TaskSelection)
    const warm =
      Option.isSome(selection) &&
      call.parent === undefined &&
      call.space !== undefined
        ? resolveSpaceOwner(call.space).pipe(
            Effect.option,
            Effect.flatMap((owned) =>
              Option.isNone(owned)
                ? Effect.void
                : selection.value.prepare({
                    spaceId: owned.value.spaceId,
                    personId: input.personId,
                    ownerPrincipal: owned.value.owner,
                  }),
            ),
          )
        : Effect.void
    const dependencySpaceId = yield* dependencySpace(call)
    if (dependencySpaceId !== undefined)
      yield* requireReadableDependencies({
        person: input.person,
        spaceId: dependencySpaceId,
        trees: call.trees,
        read: readableDependencyFromPairedComputers,
      })
    const leased = yield* leasesBeforeTheDatabase(call)
    const transact = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      leased.length === 0
        ? withSqliteTransaction(
            effect,
            database,
            Option.isSome(supply) ? supply.value.withSupplyMutation : undefined,
          )
        : kernel.withTaskTransactions(leased, effect)
    const commit = transact(
      Effect.gen(function* () {
        if (call.parent !== undefined) {
          const parent = Option.getOrUndefined(
            yield* queries.getTask(call.parent),
          )
          if (parent === undefined)
            return yield* refused(
              "not_found",
              `Task ${call.parent} was not found.`,
            )
          return yield* createUnderParent({
            person: input.person,
            parent,
            call,
            requestedAt: input.requestedAt,
          })
        }
        if (call.space === undefined)
          return yield* refused(
            "invalid",
            "A person's create call names the Space for its new roots, or the parent to create under.",
          )
        return yield* createRoots({
          personId: input.personId,
          person: input.person,
          spaceId: call.space,
          call,
          sentByPerson: input.sentByPerson,
          requestedAt: input.requestedAt,
        })
      }).pipe(
        Effect.tap((created) => {
          const lone = created.filter((entry) => loneRoot(entry, created))
          return kernel
            .releaseWithin(lone.map((entry) => entry.taskId))
            .pipe(
              Effect.andThen(
                kernel.releaseOnceCommitted(
                  created
                    .filter((entry) => !lone.includes(entry))
                    .map((entry) => entry.taskId),
                ),
              ),
            )
        }),
        Effect.tap((created) => {
          if (!input.sentByPerson) return Effect.void
          const nodes = new Map<string, (typeof call.trees)[number]>(
            call.trees.map((tree) => [tree.key, tree]),
          )
          return notePersonStart(
            created
              .filter((entry) => {
                const node = nodes.get(entry.key)
                return (
                  node !== undefined &&
                  loneRoot(entry, created) &&
                  (node.dependsOn ?? []).length === 0 &&
                  (node.executor === undefined ||
                    node.executor.kind === "agent")
                )
              })
              .map((entry) => entry.taskId),
          )
        }),
        offered,
      ),
    ).pipe(
      Effect.mapError((cause) =>
        cause instanceof PersonTaskCreateRefused
          ? cause
          : cause instanceof TaskGraphAdmissionRefused
            ? refused(
                cause.refusal.kind === "cycle" ? "cycle" : "refused",
                cause.message.startsWith(`${cause.refusal.kind}:`)
                  ? cause.message
                  : `${cause.refusal.kind}: ${cause.message}`,
                cause,
              )
            : refused("refused", messageOf(cause), cause),
      ),
    )
    const requests = yield* Effect.serviceOption(RequestTaskService)
    const relayed = Option.isSome(requests)
      ? requests.value
          .relayingAsks(commit)
          .pipe(
            Effect.mapError((cause) =>
              cause instanceof PersonTaskCreateRefused
                ? cause
                : refused("refused", messageOf(cause), cause),
            ),
          )
      : commit
    return yield* warm.pipe(
      Effect.andThen(relayed),
      Effect.retry({
        times: WARM_RETRIES,
        while: (cause) => Option.isSome(selectionNotWarmIn(cause)),
      }),
    )
  })
}
