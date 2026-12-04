import { decodeRequest } from "#outer/gateway/http/request-decode"
import { ConversationReactionInputSchema } from "@outer/gate/contracts/message-send"
import { reactToConversationMessage } from "#outer/conversation/person-message-reaction"
import {
  type ContextIdentityRef,
  personRef,
} from "@outer/gate/contracts/context-identity"
import {
  GatewayTaskForkInputSchema,
  GatewayTaskRewindInputSchema,
} from "@outer/gate/contracts/gateway-api-tasks-schemas"
import { spaceIdOrMain } from "#outer/spaces/designations"
import { personWroteEntry } from "#outer/journal/person-author"
import { resolveSharedSpaceTaskReadability } from "#outer/roots/shared-space-visibility"
import type { TaskSnapshot } from "@outer/gate/contracts/task-commands"
import {
  type OwnerPrincipalRef,
  TASK_TREE_SCHEMA_VERSION,
  TASK_LIST_DEFAULT_LIMIT,
  TASK_LIST_MAX_LIMIT,
  UsersAuthService,
  type TaskIdentityContext,
  type AuthoredSubmission,
  type TaskOutput,
  type TaskView,
} from "@outer/gate"
import { type PersonTaskView, taskViewFor } from "@outer/gate/contracts/task"

import { Effect, Option, Schema } from "effect"
import {
  type TaskCommand,
  TaskCommandRefusal,
  TaskCommandSchema,
  TaskCommandSnapshotSchema,
  taskCommandSubjectTaskId,
} from "@outer/gate/contracts/task-commands"
import { readTaskPlace } from "#outer/roots/root-space"
import {
  executeTaskCommand,
  type TaskCommandActor,
} from "#outer/roots/command-service"
import {
  deleteTaskSubtree,
  TaskSubtreeDeleteRefused,
} from "#outer/roots/task-subtree-delete"
import { taskSeatRoute } from "#outer/journal/person-command"
import { relayTaskCommand } from "#outer/roots/task-command-relay"
import {
  PeerProtocolRefused,
  peerGapSentence,
} from "#outer/fleet/peer-protocol"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { pairedComputerOf } from "#outer/fleet/computer-peer-request"
import { relayConversationReaction } from "#outer/conversation/conversation-reaction-relay"
import { taskTranscript } from "#outer/conversation/task-transcript"
import { taskCommandSeatTaskId } from "#outer/roots/task-command-relay-contract"
import { makeTaskAuthorityQuery } from "#outer/roots/authority-query-service"
import { taskAuthorityRepositoryLayer } from "#outer/roots/authority-repository"
import { taskSnapshotAsOf } from "#outer/roots/task-title"
import { journalReaderRuntimeLayer } from "#outer/journal/roster"

import { TaskService, type TaskServiceApi } from "#outer/roots/service"
import { projectTaskTimelineFromRoot } from "#outer/roots/timeline-service"
import { TaskCommandService } from "#outer/task/commands/service"

import { TaskQueryService } from "#outer/task/queries/service"

import {
  TaskRewindError,
  TaskRewindUnavailable,
  TaskRewindService,
} from "#outer/task/replay/task-rewind-service"
import {
  badRequest,
  notFound,
  notReady,
  ok,
  readJsonBody,
  outgoingPersonTaskView,
  taskReaderOf,
  refusal,
  type Refusal,
} from "#outer/gateway/http/responses"
import {
  type GatewayOperationHandlers,
  type GatewayRouteContext,
  type GatewayRouteHandler,
  type GatewayRouteInput,
  type GatewayRouteResult,
  routeParameter,
} from "#outer/gateway/http/routes/context"
import { nativeRootSpaceVisible } from "#outer/gateway/http/routes/native-root-space-visibility"
import {
  namedTaskRefusalResponse,
  routeSpaceIds,
  routeNamedTask,
  treeCommandRefusalResponse,
  viewerReadsCandidate,
} from "#outer/gateway/http/routes/task-short-id"
import {
  sentByPerson,
  TYPED_BY_PERSON_KEY,
} from "#outer/conversation/typed-by-person"
import { ConversationReader } from "#outer/conversation/conversation-reader"
import { TurnIntake, TurnIntakeError } from "#outer/task/ingress/turn-intake"
import { turnRefusalResponse } from "#outer/gateway/http/routes/turns"
import { TASK_SCHEMA_VERSION } from "@outer/gate/contracts/task"

type GatewayRootMetadata = NonNullable<
  Schema.Schema.Type<typeof GatewayTaskForkInputSchema>["metadata"]
>

function nowIso() {
  return new Date().toISOString()
}

function currentPersonId(context: GatewayRouteContext) {
  if (context.auth?.personId) return Effect.succeed(context.auth.personId)
  return UsersAuthService.pipe(Effect.flatMap((auth) => auth.currentPersonId()))
}

function gatewayRuntimePointer(
  context: GatewayRouteContext,
): TaskIdentityContext["runtime"] | undefined {
  const host = context.request.headers.host?.trim()
  return host ? { gatewayId: `gateway:${host}` } : undefined
}

function routeIdentity(input: {
  readonly context: GatewayRouteContext
  readonly personId: string
  readonly spaceSlug?: string | null
}) {
  return Effect.gen(function* () {
    const runtime = gatewayRuntimePointer(input.context)
    return {
      personId: input.personId,
      spaceId: yield* spaceIdOrMain(input.personId, input.spaceSlug),
      ...(runtime ? { runtime } : {}),
    } satisfies TaskIdentityContext
  })
}
function taskHasTaskRef(input: {
  readonly taskTree: TaskSnapshot
  readonly taskId: string
}) {
  return input.taskTree.tasks.some((task) => task.taskId === input.taskId)
}

export function rootResponse(input: {
  readonly taskTree: TaskSnapshot
  readonly task?: PersonTaskView
}) {
  const response = {
    rootId: input.taskTree.root.rootId,
    rootRef: {
      kind: "task" as const,
      taskId: input.taskTree.root.rootId,
    },
    taskTree: input.taskTree,
  }
  return input.task
    ? { ...response, task: input.task, taskId: input.task.taskId }
    : response
}

function taskRefKey(ref: TaskSnapshot["tasks"][number]) {
  return ref.taskId
}

function treeTaskRefs(taskTree: TaskSnapshot): TaskSnapshot["tasks"] {
  return taskTree.tasks
}

function isRootResponseOutput(output: TaskOutput) {
  return output.kind === "answer" || output.kind === "summary"
}

function outputRecordedTime(output: TaskOutput) {
  const time = new Date(output.recordedAt).getTime()
  return Number.isFinite(time) ? time : 0
}

function rootResponseRows(input: {
  readonly taskTree: TaskSnapshot
  readonly task: TaskView
  readonly taskRef: TaskSnapshot["tasks"][number]
}) {
  return input.task.content.outputs
    .filter(isRootResponseOutput)
    .map((output) => {
      const row = {
        rootId: input.taskTree.root.rootId,
        taskId: input.task.taskId,
        outputId: output.outputId,
        summary: output.summary,
        recordedAt: output.recordedAt,
        status: output.status,
        isCurrent:
          output.outputId === input.task.currentOutputId &&
          output.status === "current",
        taskShortId: input.task.shortId,
        ...(input.task.title === undefined
          ? {}
          : { taskTitle: input.task.title }),
        output,
      }
      return output.title ? { ...row, title: output.title } : row
    })
}

function listTaskResponses(input: {
  readonly ownerPrincipal: OwnerPrincipalRef
  readonly taskTree: TaskSnapshot
}) {
  return Effect.gen(function* () {
    const taskQueries = yield* TaskQueryService
    const responses = yield* Effect.forEach(
      treeTaskRefs(input.taskTree),
      (taskRef) =>
        Effect.gen(function* () {
          const taskId = taskRefKey(taskRef)
          if (!taskId) return []
          const maybeTask = yield* taskQueries
            .getTaskForOwner({
              taskId,
              ownerPrincipal: input.ownerPrincipal,
            })
            .pipe(
              Effect.catchTag("TaskTenancyOwnerFailure", () =>
                Effect.succeed(Option.none()),
              ),
            )
          if (Option.isNone(maybeTask)) return []
          return rootResponseRows({
            taskTree: input.taskTree,
            task: maybeTask.value,
            taskRef,
          })
        }),
    )
    return responses
      .flat()
      .sort(
        (left, right) =>
          outputRecordedTime(right.output) - outputRecordedTime(left.output) ||
          right.outputId.localeCompare(left.outputId),
      )
  })
}

function outputForFork(input: {
  readonly outputId?: string
  readonly task: TaskView
}) {
  if (input.outputId) {
    return input.task.content.outputs.find(
      (output) => output.outputId === input.outputId,
    )
  }
  if (input.task.currentOutputId) {
    const current = input.task.content.outputs.find(
      (output) =>
        output.outputId === input.task.currentOutputId &&
        output.status === "current",
    )
    if (current) return current
  }
  return input.task.content.outputs.at(-1)
}

function taskListLimit(
  value: string | null,
): { readonly limit: number } | { readonly invalid: true } {
  if (value === null) return { limit: TASK_LIST_DEFAULT_LIMIT }
  const normalized = value.trim()
  if (!/^[1-9]\d*$/.test(normalized)) return { invalid: true }
  const parsed = Number(normalized)
  return Number.isSafeInteger(parsed) && parsed <= TASK_LIST_MAX_LIMIT
    ? { limit: parsed }
    : { invalid: true }
}

function loadTaskList(input: {
  readonly taskTree: TaskSnapshot
  readonly ownerPrincipal: OwnerPrincipalRef
  readonly viewer: OwnerPrincipalRef
  readonly limit?: number
}) {
  return Effect.gen(function* () {
    const timeline = projectTaskTimelineFromRoot(input.taskTree)
    const limit = input.limit ?? TASK_LIST_DEFAULT_LIMIT
    const taskIds = input.taskTree.tasks.map((task) => task.taskId)
    const requested = taskIds.slice(0, limit)
    const omittedTaskIds = taskIds.slice(limit)
    const taskQueries = yield* TaskQueryService
    const loaded = yield* Effect.forEach(requested, (taskId) =>
      taskQueries
        .getTaskForOwner({ taskId, ownerPrincipal: input.ownerPrincipal })
        .pipe(
          Effect.catchTag("TaskTenancyOwnerFailure", () =>
            Effect.succeed(Option.none()),
          ),
        ),
    )
    const task = yield* Effect.forEach(
      loaded.flatMap((maybeTask) =>
        Option.isSome(maybeTask) &&
        maybeTask.value.rootRef.taskId === input.taskTree.root.rootId
          ? [maybeTask.value]
          : [],
      ),
      (item) => Effect.succeed(item),
    )
    return {
      schemaVersion: TASK_TREE_SCHEMA_VERSION,
      rootId: input.taskTree.root.rootId,
      rootRef: {
        kind: "task" as const,
        taskId: input.taskTree.root.rootId,
      },
      timeline,
      limit,
      task,
      omittedTaskIds,
    }
  })
}

function latestTaskForProjection(input: {
  readonly fallback: TaskView
  readonly ownerPrincipal: OwnerPrincipalRef
}) {
  return Effect.gen(function* () {
    const taskQueries = yield* TaskQueryService
    const maybeTask = yield* taskQueries
      .getTaskForOwner({
        taskId: input.fallback.taskId,
        ownerPrincipal: input.ownerPrincipal,
      })
      .pipe(
        Effect.catchTag("TaskTenancyOwnerFailure", () =>
          Effect.succeed(Option.none()),
        ),
      )
    return Option.isSome(maybeTask) ? maybeTask.value : input.fallback
  })
}

function projectTreeTask(input: {
  readonly fallbackTask: TaskView
  readonly ownerPrincipal: OwnerPrincipalRef
  readonly reason: string
  readonly rootId: string
}) {
  return Effect.gen(function* () {
    const taskTrees = yield* TaskService
    const task = yield* latestTaskForProjection({
      fallback: input.fallbackTask,
      ownerPrincipal: input.ownerPrincipal,
    })
    const projectedRoot = yield* taskTrees.requireSnapshot(input.rootId)
    if (!projectedRoot.tasks.some((entry) => entry.taskId === task.taskId)) {
      return yield* Effect.fail(
        new Error(
          `root Task "${input.rootId}" did not retain accepted Task "${task.taskId}" in its admitted graph.`,
        ),
      )
    }
    return { taskTree: projectedRoot, task }
  })
}

function goalTypedBy(input: {
  readonly task: TaskView
  readonly personId: string
}) {
  return Effect.gen(function* () {
    const birth = input.task.content.turns[0]
    if (input.task.goal.revision !== 1 || birth === undefined) return false
    const turn = yield* (yield* ConversationReader).turn({
      taskId: input.task.taskId,
      turnId: birth.turnId,
    })
    return turn === null || turn === undefined
      ? false
      : personWroteEntry(turn.entry, input.personId)
  })
}

function forkRequestTurnId(taskId: string) {
  return `turn:fork-request:${taskId}`
}

function forkTreeTask(input: {
  readonly idempotencyKey?: string
  readonly metadata?: GatewayRootMetadata
  readonly ownerPrincipal: OwnerPrincipalRef
  readonly outputId?: string
  readonly parentTaskId: string
  readonly requestedAt?: string
  readonly sentByPerson: boolean
  readonly source: string
  readonly taskTree: TaskSnapshot
  readonly title?: string
  readonly personId: string
}) {
  return Effect.gen(function* () {
    if (
      !taskHasTaskRef({
        taskTree: input.taskTree,
        taskId: input.parentTaskId,
      })
    ) {
      return null
    }

    const kernel = yield* TaskCommandService
    const taskQueries = yield* TaskQueryService
    const intake = yield* TurnIntake
    if (input.ownerPrincipal.kind !== "context_identity") {
      return yield* Effect.fail(
        new Error(
          "root Task's Task fork requires Context-owned root Task authority.",
        ),
      )
    }
    const maybeParent = yield* taskQueries
      .getTaskForOwner({
        taskId: input.parentTaskId,
        ownerPrincipal: input.ownerPrincipal,
      })
      .pipe(
        Effect.catchTag("TaskTenancyOwnerFailure", () =>
          Effect.succeed(Option.none()),
        ),
      )
    if (Option.isNone(maybeParent)) return null

    const parent = maybeParent.value
    const output = outputForFork({
      task: parent,
      ...(input.outputId ? { outputId: input.outputId } : {}),
    })
    if (input.outputId && !output) return null

    const createdAt = input.requestedAt ?? nowIso()
    const evidenceRefs = output?.evidenceRefs ?? []
    let forkMetadata: NonNullable<AuthoredSubmission["metadata"]> = {
      ...input.metadata,
      source: input.source,
      taskSource: input.source,
      rootId: input.taskTree.root.rootId,
      forkedFromTaskId: parent.taskId,
    }
    if (output) {
      forkMetadata = {
        ...forkMetadata,
        forkedFromOutputId: output.outputId,
      }
    }
    const forkIntent: AuthoredSubmission = {
      kind: "command",
      summary: parent.goalContent.statement,
      parts: [
        {
          kind: "text",
          text: parent.goalContent.details ?? parent.goalContent.statement,
        },
      ],
      metadata: {
        ...forkMetadata,
      },
    }
    const ownerPrincipal = input.ownerPrincipal
    const copiedSentBy =
      input.sentByPerson &&
      (yield* goalTypedBy({ task: parent, personId: input.personId }))
        ? ("person" as const)
        : ("runtime" as const)
    const ingressId =
      input.idempotencyKey ?? `task-branch:${crypto.randomUUID()}`
    const forked = yield* intake.submit({
      key: ingressId,
      author: ownerPrincipal,
      to: {
        kind: "task",
        taskId: input.taskTree.root.rootId,
        lineage: { taskId: parent.taskId, relation: "branch" },
      },
      origin: {
        kind: "user",
        source: input.source,
        metadata: forkMetadata,
      },
      sentBy: copiedSentBy,
      submission: forkIntent,
      requestedAt: createdAt,
      start: { kind: "none" },
      evidenceRefs,
    })
    const reloadChild = taskQueries
      .getTaskForOwner({
        taskId: forked.taskId,
        ownerPrincipal: input.ownerPrincipal,
      })
      .pipe(
        Effect.flatMap(
          Option.match({
            onNone: () =>
              Effect.fail(
                new Error("root Task fork branch Task could not be reloaded."),
              ),
            onSome: Effect.succeed,
          }),
        ),
      )
    let child = yield* reloadChild
    const requestTurnId = forkRequestTurnId(child.taskId)
    if (
      input.title !== undefined &&
      child.settlement?.lifecycle !== "terminal" &&
      !child.content.turns.some((turn) => turn.turnId === requestTurnId)
    ) {
      yield* kernel.appendTurn({
        schemaVersion: TASK_SCHEMA_VERSION,
        taskId: child.taskId,
        turnId: requestTurnId,
        from: { kind: "person", personId: input.personId },
        origin: {
          kind: "user",
          personId: input.personId,
          spaceId: child.identity.spaceId,
          source: input.source,
          occurredAt: createdAt,
          ...(input.sentByPerson
            ? { metadata: { [TYPED_BY_PERSON_KEY]: true } }
            : {}),
        },
        submission: {
          kind: "prompt",
          parts: [{ kind: "text", text: input.title }],
        },
        metadata: forkMetadata,
      })
      child = yield* reloadChild
    }

    const forkOutputAlreadyMaterialized = child.content.outputs.some(
      (candidate) =>
        candidate.metadata?.forkedFromTaskId === parent.taskId &&
        (!output || candidate.metadata?.forkedFromOutputId === output.outputId),
    )
    if (output && !forkOutputAlreadyMaterialized) {
      const initialTurn = child.content.turns[0]
      if (!initialTurn) {
        return yield* Effect.fail(
          new Error(`Forked Task "${child.taskId}" has no initial turn.`),
        )
      }
      const outputRevisionInput: Parameters<
        typeof kernel.recordOutputRevision
      >[0] = {
        taskId: child.taskId,
        turnId: initialTurn.turnId,
        outputMutation: "create_initial",
        source: { taskId: parent.taskId, outputId: output.outputId },
        summary: output.summary,
        recordedAt: createdAt,
        metadata: forkMetadata,
      }
      child = yield* kernel.recordOutputRevision(outputRevisionInput)
    }
    if (output && child.settlement?.lifecycle !== "terminal") {
      child = yield* kernel.settleTask({
        taskId: child.taskId,
        outcome: parent.settlement?.terminalOutcome?.kind ?? "succeeded",
        summary: "Forked from Task response.",
        evidenceRefs,
      })
    }

    const projected = yield* projectTreeTask({
      rootId: input.taskTree.root.rootId,
      fallbackTask: child,
      ownerPrincipal: input.ownerPrincipal,
      reason: "root Task forked a Task response.",
    })
    return {
      ...rootResponse({
        taskTree: projected.taskTree,
        task: yield* outgoingPersonTaskView(
          projected.task,
          input.sentByPerson ? "person" : "agent",
        ),
      }),
      turn: {
        kind: forked.kind,
        spaceId: forked.spaceId,
        rootId: forked.rootId,
        taskId: forked.taskId,
      },
    }
  })
}

function subtreeDeletion(input: {
  readonly actor: TaskCommandActor
  readonly personId: string
  readonly command: TaskCommand
}) {
  return deleteTaskSubtree(input).pipe(
    Effect.provide(taskAuthorityRepositoryLayer),
    Effect.map((job) => ({ kind: "deleted" as const, job })),
    Effect.catchIf(
      (cause) =>
        cause instanceof TaskSubtreeDeleteRefused ||
        cause instanceof TaskCommandRefusal,
      (cause) =>
        Effect.succeed({
          kind: "refused" as const,
          refused: (cause instanceof TaskSubtreeDeleteRefused
            ? {
                status: cause.code === "not_found" ? 404 : 409,
                code: cause.code,
                message: `${cause.code}: ${cause.message}`,
              }
            : {
                status: 400,
                code: cause.code,
                message: `Task subtree deletion command refused: ${cause.code}.`,
              }) satisfies Refusal,
        }),
    ),
  )
}

type RootRouteAction =
  | "snapshot"
  | "command"
  | "fork"
  | "goal-revisions"
  | "responses"
  | "rewind"
  | "reactions"
  | "task-list"

type RootRouteScope = {
  readonly personId: string
  readonly ownerPrincipal: ContextIdentityRef
  readonly subjectId: string
  readonly identity: TaskIdentityContext
  readonly readOwner: OwnerPrincipalRef
  readonly taskTree: TaskSnapshot
  readonly subjectTree: Effect.Effect<
    Option.Option<TaskSnapshot>,
    Effect.Error<ReturnType<TaskServiceApi["getSubtreeForOwner"]>>
  >
}

function memberReadableRootRoute(action: RootRouteAction) {
  return (
    action === "snapshot" ||
    action === "task-list" ||
    action === "responses" ||
    action === "goal-revisions"
  )
}

function rootRouteScope(input: GatewayRouteInput, action: RootRouteAction) {
  const { options, request, url } = input
  return Effect.gen(function* () {
    const personId = yield* currentPersonId(input)
    const ownerPrincipal = personRef(personId)
    const subtreeAction =
      action === "snapshot" ||
      action === "command" ||
      action === "goal-revisions"
    const named = yield* routeNamedTask({
      named: subtreeAction ? "task" : "root",
      text: routeParameter(input, "taskId"),
      spaceIds: routeSpaceIds({
        spaceSlug: url.searchParams.get("spaceSlug"),
        personId,
      }),
      readable: viewerReadsCandidate(ownerPrincipal),
    })
    if (named.kind !== "named")
      return {
        kind: "answered",
        response: namedTaskRefusalResponse(request, options, named),
      } as const
    const subjectId = named.id
    const rootId = (yield* readTaskPlace(subjectId))?.rootId ?? subjectId
    const taskTrees = yield* TaskService
    const identity = yield* routeIdentity({
      context: input,
      personId,
      spaceSlug: url.searchParams.get("spaceSlug"),
    })
    const visibility = yield* resolveSharedSpaceTaskReadability({
      rootId,
      viewer: ownerPrincipal,
    })
    const memberRead =
      Option.isSome(visibility) && visibility.value.access === "space_member"
    const readOwner = memberRead
      ? Option.getOrThrow(visibility).tenancyOwner
      : ownerPrincipal
    const memberCommandsOwnRoot =
      memberRead &&
      action === "command" &&
      (yield* taskTrees.requireExecutionIdentity(rootId)).personId === personId
    if (
      memberRead &&
      !memberReadableRootRoute(action) &&
      !memberCommandsOwnRoot &&
      !(action === "reactions" && sentByPerson(input.auth))
    )
      return {
        kind: "answered",
        response: notFound(request, options),
      } as const
    const maybeRoot = yield* taskTrees
      .getRootForOwner({ rootId, ownerPrincipal: readOwner })
      .pipe(
        Effect.catchTag("TaskTenancyOwnerFailure", () =>
          Effect.succeed(Option.none()),
        ),
      )
    if (Option.isNone(maybeRoot))
      return {
        kind: "answered",
        response: notFound(request, options),
      } as const
    const taskTree = maybeRoot.value
    const subjectTree =
      subjectId === rootId
        ? Effect.succeed(Option.some(taskTree))
        : taskTrees
            .getSubtreeForOwner({
              rootId,
              taskId: subjectId,
              ownerPrincipal: readOwner,
            })
            .pipe(
              Effect.catchTag("TaskTenancyOwnerFailure", () =>
                Effect.succeed(Option.none<TaskSnapshot>()),
              ),
            )
    return {
      kind: "scope",
      scope: {
        personId,
        ownerPrincipal,
        subjectId,
        identity,
        readOwner,
        taskTree,
        subjectTree,
      } satisfies RootRouteScope,
    } as const
  })
}

function rootRoute(
  action: RootRouteAction,
  answer: (
    input: GatewayRouteInput,
    scope: RootRouteScope,
  ) => GatewayRouteResult,
): GatewayRouteHandler {
  return nativeRootSpaceVisible((input) =>
    Effect.gen(function* () {
      const scoped = yield* rootRouteScope(input, action)
      if (scoped.kind === "answered") return scoped.response
      return yield* answer(input, scoped.scope)
    }),
  )
}

export function readTaskCommandSnapshot(input: {
  readonly rootId: string
  readonly taskId: string
  readonly viewer: ContextIdentityRef
  readonly minimumGraphHeadRevisionId: string | null
}) {
  return Effect.gen(function* () {
    const queries = yield* makeTaskAuthorityQuery.pipe(
      Effect.provide(taskAuthorityRepositoryLayer),
    )
    const snapshot = yield* queries.snapshot({
      rootId: input.rootId,
      taskId: input.taskId,
      viewerPrincipalId: input.viewer.contextIdentityId,
      minimumGraphHeadRevisionId: input.minimumGraphHeadRevisionId,
    })
    if (Option.isNone(snapshot)) return Option.none()
    return Option.some(
      yield* Schema.decodeUnknownEffect(TaskCommandSnapshotSchema)({
        snapshot: snapshot.value,
        author: input.viewer,
      }),
    )
  })
}

function reactionHolderName(input: {
  readonly personId: string
  readonly holderComputerId: string
}) {
  return pairedComputerOf({
    personId: input.personId,
    computerId: input.holderComputerId,
  }).pipe(
    Effect.map((pair) =>
      Option.isSome(pair)
        ? pair.value.peer.displayName
        : "The computer that holds this conversation",
    ),
  )
}

function relayReactionToHolder(input: {
  readonly context: GatewayRouteContext
  readonly rootId: string
  readonly spaceId: string
  readonly personId: string
  readonly reaction: typeof ConversationReactionInputSchema.Type
  readonly holderComputerId: string
}) {
  const { request, options } = input.context
  return Effect.gen(function* () {
    const gap = peerGapSentence(yield* SqliteGatewayDatabase, {
      computerId: input.holderComputerId,
      name: yield* reactionHolderName(input),
    })
    if (gap !== undefined)
      return refusal(request, options, {
        status: 409,
        code: "needs_update",
        message: gap,
      })
    const relayed = yield* relayConversationReaction({
      rootId: input.rootId,
      spaceId: input.spaceId,
      person: personRef(input.personId),
      reaction: input.reaction,
      holderComputerId: input.holderComputerId,
    }).pipe(Effect.result)
    if (relayed._tag === "Failure")
      return notReady(request, options, {
        message:
          "The reaction could not be sent to the computer that holds this conversation.",
      })
    if (
      relayed.success.kind === "decided" &&
      relayed.success.result.kind === "refused"
    )
      return relayed.success.result.code === "message_not_found"
        ? notFound(request, options)
        : refusal(request, options, {
            status: 403,
            code: relayed.success.result.code,
            message: relayed.success.result.message,
          })
    return ok(
      request,
      options,
      yield* taskTranscript({
        taskId: input.rootId,
        reader: { kind: "person", personId: input.personId },
      }),
      relayed.success.kind === "awaiting" ? 202 : 200,
    )
  })
}

export function answerConversationReaction(input: {
  readonly context: GatewayRouteContext
  readonly rootId: string
  readonly personId: string
  readonly reaction: typeof ConversationReactionInputSchema.Type
}) {
  const { request, options } = input.context
  return Effect.gen(function* () {
    const place = yield* readTaskPlace(input.rootId)
    if (place !== undefined) {
      const route = yield* taskSeatRoute({
        taskId: input.rootId,
        spaceId: place.spaceId,
      })
      if (route.kind === "remote")
        return yield* relayReactionToHolder({
          ...input,
          spaceId: place.spaceId,
          holderComputerId: route.computer.computerId,
        })
    }
    const reacted = yield* reactToConversationMessage({
      rootId: input.rootId,
      personId: input.personId,
      reaction: input.reaction,
    })
    return Option.isNone(reacted)
      ? notFound(request, options)
      : ok(request, options, reacted.value)
  })
}

function commandRoot(input: GatewayRouteInput, scope: RootRouteScope) {
  const { options, request } = input
  const { personId, ownerPrincipal, subjectId, readOwner, taskTree } = scope
  const rootId = taskTree.root.rootId
  return Effect.gen(function* () {
    const taskTrees = yield* TaskService
    const decodedCommand = yield* Schema.decodeUnknownEffect(
      TaskCommandSchema,
      {
        onExcessProperty: "error",
      },
    )(yield* readJsonBody(request)).pipe(Effect.option)
    if (Option.isNone(decodedCommand))
      return badRequest(
        request,
        options,
        "A valid typed root Task command is required.",
      )
    const command = decodedCommand.value
    if (command.kind === "admit" || command.rootId !== rootId)
      return badRequest(
        request,
        options,
        "The root Task command must name its addressed root Task.",
      )
    const commanded = taskCommandSubjectTaskId(command)
    if (subjectId !== rootId && commanded === null)
      return treeCommandRefusalResponse(request, options, {
        taskId: subjectId,
        rootId,
        kind: command.kind,
      })
    if (
      subjectId !== rootId &&
      commanded !== null &&
      !(yield* scope.subjectTree).pipe(
        Option.exists((tree) =>
          tree.tasks.some((task) => task.taskId === commanded),
        ),
      )
    )
      return badRequest(
        request,
        options,
        `The command acts on Task ${commanded}, which is not Task ${subjectId} or a Task under it.`,
      )
    const sentBy = sentByPerson(input.auth) ? "person" : "runtime"
    if (command.kind === "retention" && command.action === "delete") {
      const deleted = yield* subtreeDeletion({
        actor: {
          ownerPrincipal,
          person: { kind: sentBy, personId },
          approvedSpaceIds: null,
        },
        personId,
        command,
      })
      if (deleted.kind === "refused")
        return refusal(request, options, deleted.refused)
      if (commanded === null)
        return ok(request, options, rootResponse({ taskTree }))
      const remaining = yield* taskTrees.getRootForOwner({
        rootId,
        ownerPrincipal: readOwner,
      })
      return Option.isNone(remaining)
        ? notFound(request, options)
        : ok(request, options, rootResponse({ taskTree: remaining.value }))
    }
    const seatTaskId = taskCommandSeatTaskId(command)
    const seatRoute =
      seatTaskId === null
        ? null
        : yield* taskSeatRoute({
            taskId: seatTaskId,
            spaceId: taskTree.root.spaceRef.spaceId,
          })
    if (seatTaskId !== null && seatRoute?.kind === "remote") {
      const relayed = yield* relayTaskCommand({
        person: ownerPrincipal,
        rootId,
        taskId: seatTaskId,
        spaceId: taskTree.root.spaceRef.spaceId,
        sentBy,
        command,
        holderComputerId: seatRoute.computer.computerId,
      }).pipe(Effect.result)
      if (relayed._tag === "Failure")
        return relayed.failure instanceof PeerProtocolRefused
          ? refusal(request, options, {
              status: 409,
              code: relayed.failure.refusal.code,
              message: `${relayed.failure.refusal.code}: ${relayed.failure.message}`,
            })
          : notReady(request, options, {
              message: "The root Task's authority is unavailable.",
            })
      if (relayed.success.kind === "awaiting") {
        const awaited = yield* scope.subjectTree
        return Option.isNone(awaited)
          ? notFound(request, options)
          : ok(request, options, rootResponse({ taskTree: awaited.value }), 202)
      }
      if (relayed.success.result.kind === "refused")
        return refusal(request, options, {
          status: 400,
          code: relayed.success.result.code,
          message: `root Task command refused: ${relayed.success.result.code}.`,
        })
      if (subjectId === rootId)
        return ok(
          request,
          options,
          rootResponse({ taskTree: relayed.success.result.taskTree }),
        )
      const decided = yield* scope.subjectTree
      return Option.isNone(decided)
        ? notFound(request, options)
        : ok(request, options, rootResponse({ taskTree: decided.value }))
    }
    const committed = yield* executeTaskCommand({
      actor: {
        ownerPrincipal,
        person: { kind: sentBy, personId },
        approvedSpaceIds: null,
      },
      command,
    }).pipe(Effect.provide(taskAuthorityRepositoryLayer), Effect.result)
    if (committed._tag === "Failure")
      return refusal(request, options, {
        status: 400,
        code: committed.failure.code,
        message: `root Task command refused: ${committed.failure.code}.`,
      })
    const updated = yield* taskTrees.getSubtreeForOwner({
      rootId,
      taskId: subjectId,
      ownerPrincipal: readOwner,
    })
    if (Option.isNone(updated)) return notFound(request, options)
    const answered =
      committed.success.kind === "journal"
        ? yield* taskSnapshotAsOf({
            snapshot: updated.value,
            entries: committed.success.entries,
            reader: { kind: "person", personId },
          }).pipe(Effect.provide(journalReaderRuntimeLayer))
        : updated.value
    return ok(request, options, rootResponse({ taskTree: answered }))
  })
}

function snapshotRoot(input: GatewayRouteInput, scope: RootRouteScope) {
  const { options, request, url } = input
  return Effect.gen(function* () {
    const snapshot = yield* readTaskCommandSnapshot({
      rootId: scope.taskTree.root.rootId,
      taskId: scope.subjectId,
      viewer: scope.ownerPrincipal,
      minimumGraphHeadRevisionId: url.searchParams.get(
        "minimumGraphHeadRevisionId",
      ),
    })
    return Option.isNone(snapshot)
      ? notFound(request, options)
      : ok(request, options, snapshot.value)
  })
}

function reactToRoot(input: GatewayRouteInput, scope: RootRouteScope) {
  const { options, request } = input
  return Effect.gen(function* () {
    if (!sentByPerson(input.auth)) return notFound(request, options)
    const reaction = yield* Schema.decodeUnknownEffect(
      ConversationReactionInputSchema,
      { onExcessProperty: "error" },
    )(yield* readJsonBody(request)).pipe(Effect.option)
    if (Option.isNone(reaction))
      return badRequest(
        request,
        options,
        "A message, emoji, add/remove action, and request id are required.",
      )
    return yield* answerConversationReaction({
      context: input,
      rootId: scope.taskTree.root.rootId,
      personId: scope.personId,
      reaction: reaction.value,
    })
  })
}

function listRootTasks(input: GatewayRouteInput, scope: RootRouteScope) {
  const { options, request, url } = input
  return Effect.gen(function* () {
    const limit = taskListLimit(url.searchParams.get("limit"))
    if ("invalid" in limit) {
      return badRequest(
        request,
        options,
        `A root Task's Task-list limit must be an integer from 1 through ${TASK_LIST_MAX_LIMIT}.`,
      )
    }
    const listed = yield* loadTaskList({
      taskTree: scope.taskTree,
      ownerPrincipal: scope.readOwner,
      viewer: scope.ownerPrincipal,
      limit: limit.limit,
    })
    const reader = taskReaderOf(input.auth)
    return ok(request, options, {
      ...listed,
      task: listed.task.map((task) => taskViewFor(task, reader)),
    })
  })
}

function listRootResponses(input: GatewayRouteInput, scope: RootRouteScope) {
  return listTaskResponses({
    ownerPrincipal: scope.readOwner,
    taskTree: scope.taskTree,
  }).pipe(
    Effect.map((responses) =>
      ok(input.request, input.options, {
        rootId: scope.taskTree.root.rootId,
        responses,
      }),
    ),
  )
}

function readGoalRevisions(input: GatewayRouteInput, scope: RootRouteScope) {
  const { options, request } = input
  return Effect.gen(function* () {
    const subject = yield* scope.subjectTree
    if (Option.isNone(subject)) return notFound(request, options)
    const revisions = yield* (yield* TaskService).listGoalRevisions(
      scope.taskTree.root.rootId,
      scope.subjectId,
    )
    return ok(request, options, {
      rootId: scope.taskTree.root.rootId,
      taskId: scope.subjectId,
      goal: subject.value.goal,
      revisions,
    })
  })
}

function forkRootTask(input: GatewayRouteInput, scope: RootRouteScope) {
  const { options, request } = input
  return Effect.gen(function* () {
    const body = yield* decodeRequest(GatewayTaskForkInputSchema)(
      (yield* readJsonBody(request)) ?? {},
    )
    let forkInput: Parameters<typeof forkTreeTask>[0] = {
      ownerPrincipal: scope.ownerPrincipal,
      sentByPerson: sentByPerson(input.auth),
      source: "gateway.task.fork",
      taskTree: scope.taskTree,
      personId: scope.personId,
      parentTaskId: body.taskId,
    }
    if (body.outputId) forkInput = { ...forkInput, outputId: body.outputId }
    if (body.title) forkInput = { ...forkInput, title: body.title }
    if (body.idempotencyKey) {
      forkInput = { ...forkInput, idempotencyKey: body.idempotencyKey }
    }
    if (body.requestedAt) {
      forkInput = { ...forkInput, requestedAt: body.requestedAt }
    }
    if (body.metadata) forkInput = { ...forkInput, metadata: body.metadata }
    const result = yield* forkTreeTask(forkInput).pipe(
      Effect.catch((cause) =>
        cause instanceof TurnIntakeError
          ? Effect.succeed(turnRefusalResponse(input, cause))
          : Effect.fail(cause),
      ),
    )
    if (!result) return notFound(request, options)
    return "status" in result ? result : ok(request, options, result)
  })
}

function rewindRootTask(input: GatewayRouteInput, scope: RootRouteScope) {
  const { options, request } = input
  return Effect.gen(function* () {
    const body = yield* decodeRequest(GatewayTaskRewindInputSchema)(
      (yield* readJsonBody(request)) ?? {},
    )
    const rewind = yield* TaskRewindService
    let rewindInput: Parameters<typeof rewind.rewind>[0]["input"] = {
      schemaVersion: TASK_TREE_SCHEMA_VERSION,
      commandId: body.commandId,
      idempotencyKey: body.idempotencyKey,
      expectedGraphHeadRevisionId: body.expectedGraphHeadRevisionId,
      expectedTaskGoalRevisionId: body.expectedTaskGoalRevisionId,
      rootId: scope.taskTree.root.rootId,
      taskId: body.taskId,
      revertTurnId: body.revertTurnId,
    }
    if (body.reason) rewindInput = { ...rewindInput, reason: body.reason }
    if (body.metadata) {
      rewindInput = { ...rewindInput, metadata: body.metadata }
    }
    return yield* rewind
      .rewind({
        input: rewindInput,
        identity: scope.identity,
        source: "gateway.task.rewind",
        personId: scope.personId,
      })
      .pipe(
        Effect.matchEffect({
          onFailure: (cause) =>
            cause instanceof TaskRewindError
              ? Effect.succeed(badRequest(request, options, cause.reason))
              : cause instanceof TaskRewindUnavailable
                ? Effect.succeed(
                    notReady(request, options, { message: cause.reason }),
                  )
                : Effect.fail(cause),
          onSuccess: (result) =>
            Effect.succeed(
              ok(request, options, {
                ...result,
                timeline: projectTaskTimelineFromRoot(result.taskTree),
              }),
            ),
        }),
      )
  })
}

export const rootOperations = {
  "task.command": rootRoute("command", commandRoot),
  "task.snapshot": rootRoute("snapshot", snapshotRoot),
  "task.react": rootRoute("reactions", reactToRoot),
  "task.goalRevisions": rootRoute("goal-revisions", readGoalRevisions),
  "task.listTree": rootRoute("task-list", listRootTasks),
  "task.responses": rootRoute("responses", listRootResponses),
  "task.fork": rootRoute("fork", forkRootTask),
  "task.rewind": rootRoute("rewind", rewindRootTask),
} satisfies GatewayOperationHandlers
