import { personRef } from "@outer/gate/contracts/context-identity"
import {
  TASK_SCHEMA_VERSION,
  type AuthoredSubmission,
  type TaskOrigin,
} from "@outer/gate/contracts/task"
import type { StoredTask } from "#outer/task/persistence/task-attempts"
import type { TurnSender } from "@outer/gate/contracts/turn-from"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { eq } from "drizzle-orm"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { taskSteeringCommandIdentityPreimage } from "@outer/invocation-kernel/scheduler/programs/wake-commands"
import { Context, Effect, Layer, Option, type Types } from "effect"
import type { TurnPlaced } from "#outer/execution-core/accept"
import { latestAttemptOf } from "#outer/execution-core/rows"
import {
  clearTurnEndSettle,
  isPreemptingTurnOrigin,
  turnEndRequestOf,
} from "#outer/execution-core/turn-end-requests"
import { completeTaskDatabaseTool } from "#outer/execution-core/tool-result"
import { afterSqliteTransactionCommit } from "#outer/database/sqlite-transaction"
import { signalAddressed } from "#outer/task/core/addressed-command-kinds"
import { durableIdentityDigest } from "#outer/crypto/hash"
import { TYPED_BY_PERSON_KEY } from "#outer/conversation/typed-by-person"
import { ConversationReader } from "#outer/conversation/conversation-reader"
import { filesHandedOnBy } from "#outer/conversation/task-message-files"
import { messageFilesNamedApart } from "#outer/conversation/turn-attachments"
import { FORWARDED_TURN_SOURCE } from "#outer/conversation/turn-text"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import {
  TaskCommandService,
  TaskTurnOnRewoundTaskError,
} from "#outer/task/commands/service"
import { taskSteeringTurnId } from "#outer/task/core/task-steering-turn"
import {
  SchedulerLifecycleError,
  TaskSteeringRefusedError,
} from "#outer/task/errors"
import type {
  ForwardedMessage,
  MessageInput,
} from "#outer/task/invocation/scheduler-contracts"
import { recordValue } from "#outer/task/invocation/scheduler-internal/coerce"
import { parentTaskIdOf } from "#outer/task/core/task-parent"
import { TaskQueryService } from "#outer/task/queries/service"
import { isGroupConversation } from "#outer/spaces/declared-root"
import { gatewayStoodDown } from "#outer/fleet/gateway-instance"
import * as Crypto from "@outer/utils/crypto"

function lifecycle(message: string) {
  return (cause: unknown) =>
    new SchedulerLifecycleError({
      message,
      module: "task.scheduler",
      cause,
    })
}

function channelTurnOfItsPerson(input: MessageInput, target: StoredTask) {
  return (
    input.steeredBy?.kind === "person" &&
    input.steeredBy.personId === target.identity.personId &&
    input.from?.kind === "channel" &&
    input.from.sender?.personId === target.identity.personId
  )
}

function turnSenderOf(
  input: MessageInput,
  asking: Option.Option<StoredTask>,
): TurnSender {
  if (Option.isSome(asking))
    return { kind: "task", taskId: asking.value.taskId }
  if (input.from !== undefined) return input.from
  if (input.steeredBy?.kind === "person")
    return { kind: "person", personId: input.steeredBy.personId }
  if (input.actorTaskId !== input.taskId)
    return { kind: "task", taskId: input.actorTaskId }
  return { kind: "outer", reason: input.origin?.source ?? "steer" }
}

const makeTurnRecordProgram = Effect.gen(function* () {
  const cryptoService = yield* Crypto.Crypto
  const conversations = yield* ConversationReader
  const taskCommands = yield* TaskCommandService
  const taskQueries = yield* TaskQueryService
  const database = yield* SqliteGatewayDatabase

  const hash = (namespace: string, parts: ReadonlyArray<string>) =>
    durableIdentityDigest(namespace, parts).pipe(
      Effect.provideService(Crypto.Crypto, cryptoService),
      Effect.mapError(lifecycle("Task steering identity hashing failed.")),
    )

  const authorOf = (taskId: string) =>
    database.db
      .select({ personId: taskRows.personId })
      .from(taskRows)
      .where(eq(taskRows.taskId, taskId))
      .get()
      .pipe(
        Effect.mapError(
          lifecycle(`The author of Task ${taskId} could not be read.`),
        ),
        Effect.flatMap((row) =>
          row === undefined
            ? Effect.fail(
                new SchedulerLifecycleError({
                  message: `Task "${taskId}" was not found for steering.`,
                  module: "task.scheduler",
                }),
              )
            : Effect.succeed(row.personId),
        ),
      )

  const isAncestor = (task: StoredTask, ancestorTaskId: string) =>
    Effect.gen(function* () {
      const seen = new Set<string>([task.taskId])
      let parentTaskId = parentTaskIdOf(task)
      while (parentTaskId !== undefined && !seen.has(parentTaskId)) {
        if (parentTaskId === ancestorTaskId) return true
        seen.add(parentTaskId)
        const parent = yield* taskQueries
          .getStoredTask(parentTaskId)
          .pipe(
            Effect.mapError(
              lifecycle(`Task ${parentTaskId} could not be read for steering.`),
            ),
          )
        if (Option.isNone(parent)) return false
        parentTaskId = parentTaskIdOf(parent.value)
      }
      return false
    })

  const actorOf = (input: MessageInput) =>
    Effect.gen(function* () {
      if (input.actorTaskId === input.taskId && input.asks === undefined)
        return Option.none<StoredTask>()
      const read = (taskId: string) =>
        taskQueries
          .getStoredTask(taskId)
          .pipe(
            Effect.mapError(
              lifecycle(`The Task steering ${input.taskId} could not be read.`),
            ),
          )
      const target = yield* read(input.taskId)
      if (Option.isNone(target))
        return yield* new SchedulerLifecycleError({
          message: `Task "${input.taskId}" was not found for steering.`,
          module: "task.scheduler",
          cause: input,
        })
      const actor = yield* read(input.actorTaskId)
      if (input.asks === "rebase") {
        if (
          Option.isNone(actor) ||
          (actor.value.taskId !== target.value.taskId &&
            !(yield* isAncestor(target.value, actor.value.taskId)))
        )
          return yield* new TaskSteeringRefusedError({
            reason: "steering_author_mismatch",
            message: `Task ${input.actorTaskId} is neither Task ${input.taskId} nor above it, so it may not ask it to pull.`,
            taskId: input.taskId,
            actorTaskId: input.actorTaskId,
          })
        return actor
      }
      if (
        Option.isNone(actor) ||
        (canonicalJson(personRef(target.value.identity.personId)) !==
          canonicalJson(personRef(actor.value.identity.personId)) &&
          !(
            isGroupConversation(actor.value) &&
            input.steeredBy?.personId === target.value.identity.personId &&
            (yield* isAncestor(target.value, actor.value.taskId))
          ) &&
          !channelTurnOfItsPerson(input, target.value))
      )
        return yield* new TaskSteeringRefusedError({
          reason: "steering_author_mismatch",
          message: `Task ${input.actorTaskId} is not authored by the author of Task ${input.taskId}, so it may not steer it.`,
          taskId: input.taskId,
          actorTaskId: input.actorTaskId,
        })
      return actor
    })

  const forwardedSubmissionOf = (input: {
    readonly actor: Option.Option<StoredTask>
    readonly from: NonNullable<MessageInput["forwardedFrom"]>
  }) =>
    Effect.gen(function* () {
      if (
        !Option.exists(
          input.actor,
          (actor) =>
            actor.taskId === input.from.taskId ||
            actor.rootRef.taskId === input.from.taskId,
        )
      )
        return undefined
      const source = yield* conversations
        .turn({ taskId: input.from.taskId, turnId: input.from.turnId })
        .pipe(
          Effect.mapError(
            lifecycle(
              `The forwarded message ${input.from.turnId} could not be read.`,
            ),
          ),
        )
      return source?.entry.author.kind === "person"
        ? source.turn?.submission
        : undefined
    })

  const forwardedSubmissionsOf = (input: {
    readonly actor: Option.Option<StoredTask>
    readonly turns: ReadonlyArray<ForwardedMessage>
  }) =>
    Effect.gen(function* () {
      const parts: Array<AuthoredSubmission["parts"][number]> = []
      for (const turn of input.turns) {
        const submission = yield* forwardedSubmissionOf({
          actor: input.actor,
          from: turn.from,
        })
        if (submission !== undefined && submission.parts.length > 0)
          parts.push(...submission.parts)
        else parts.push({ kind: "text", text: turn.text })
      }
      return {
        kind: "prompt" as const,
        parts,
      } satisfies AuthoredSubmission
    })

  const prepare = (input: MessageInput) =>
    Effect.gen(function* () {
      const guidance = input.guidance.trim()
      if (!guidance)
        return yield* new SchedulerLifecycleError({
          message: "Task steering requires non-empty guidance.",
          module: "task.scheduler",
          cause: input,
        })
      const forwardedNote = input.forwardedNote?.trim() || undefined
      const actor = yield* actorOf(input)
      const forwardedSubmission =
        input.submission !== undefined
          ? undefined
          : input.forwarded !== undefined && input.forwarded.length > 1
            ? yield* forwardedSubmissionsOf({ actor, turns: input.forwarded })
            : input.forwardedFrom === undefined
              ? undefined
              : yield* forwardedSubmissionOf({
                  actor,
                  from: input.forwardedFrom,
                })
      const commandPreimage = {
        actorTaskId: input.actorTaskId,
        authorityRefs: input.authorityRefs ?? [],
        commandKey: input.commandKey,
        evidenceRefs: input.evidenceRefs ?? [],
        guidance,
        steeredBy: input.steeredBy ?? null,
        targetAttemptId: input.targetAttemptId ?? null,
        taskId: input.taskId,
      }
      if (input.asks !== undefined)
        Object.assign(commandPreimage, { asks: input.asks })
      if (input.delivered !== undefined)
        Object.assign(commandPreimage, { delivered: input.delivered })
      if (input.forwardedFrom !== undefined)
        Object.assign(commandPreimage, { forwardedFrom: input.forwardedFrom })
      if (input.forwarded !== undefined && input.forwarded.length > 1)
        Object.assign(commandPreimage, { forwarded: input.forwarded })
      if (forwardedNote !== undefined)
        Object.assign(commandPreimage, { forwardedNote })
      if (input.origin !== undefined)
        Object.assign(commandPreimage, { origin: input.origin })
      if (input.submission !== undefined)
        Object.assign(commandPreimage, { submission: input.submission })
      const whenBusy = input.whenBusy ?? "steer"
      if (whenBusy !== "steer") Object.assign(commandPreimage, { whenBusy })
      const commandIdentity = taskSteeringCommandIdentityPreimage(
        canonicalJson(commandPreimage),
      )
      const commandDigest = yield* hash(
        commandIdentity.namespace,
        commandIdentity.parts,
      )
      const turnId = yield* taskSteeringTurnId({
        taskId: input.taskId,
        commandKey: input.commandKey,
      }).pipe(
        Effect.provideService(Crypto.Crypto, cryptoService),
        Effect.mapError(lifecycle("Task steering identity hashing failed.")),
      )
      const asking = input.asks === "question" ? actor : Option.none()
      const passedOn =
        input.actorTaskId === input.taskId ||
        Option.isNone(actor) ||
        input.forwardedFrom !== undefined ||
        input.passesOnFiles === false
          ? []
          : yield* filesHandedOnBy({ conversations, task: actor.value }).pipe(
              Effect.mapError(
                lifecycle(
                  `The files of the message Task ${input.actorTaskId} passes on could not be read.`,
                ),
              ),
            )
      const replayConflicts = conversations
        .turn({ taskId: input.taskId, turnId })
        .pipe(
          Effect.map(
            (prior) =>
              prior !== undefined &&
              recordValue(recordValue(prior.turn?.metadata).steering)
                .commandDigest !== commandDigest,
          ),
          Effect.mapError(
            lifecycle(`Task steering turn ${turnId} could not be read.`),
          ),
        )
      const record = (placed: TurnPlaced) =>
        Effect.gen(function* () {
          const steering = {
            commandKey: input.commandKey,
            commandDigest,
            actorTaskId: input.actorTaskId,
            targetAttemptId: placed.handedTo,
          }
          if (input.steeredBy !== undefined)
            Object.assign(steering, { steeredBy: input.steeredBy.kind })
          if (placed.followsUp !== null)
            Object.assign(steering, { followsUp: placed.followsUp })
          if (input.asks !== undefined)
            Object.assign(steering, { asks: input.asks })
          if (input.delivered !== undefined)
            Object.assign(steering, { delivered: input.delivered })
          if (input.forwardedFrom !== undefined)
            Object.assign(steering, { forwardedFrom: input.forwardedFrom })
          if (input.forwarded !== undefined && input.forwarded.length > 1)
            Object.assign(steering, { forwarded: input.forwarded })
          if (forwardedNote !== undefined)
            Object.assign(steering, { forwardedNote })
          if (input.passesOnFiles === false)
            Object.assign(
              steering,
              input.forwardedFrom === undefined
                ? { notesForwarded: true }
                : { noteFollows: true },
            )
          const occurredAt = input.requestedAt
          const from = turnSenderOf(input, asking)
          const sent: Types.Mutable<TaskOrigin> = {
            kind: "user",
            personId:
              input.steeredBy?.personId ?? (yield* authorOf(input.taskId)),
            source:
              input.forwardedFrom === undefined
                ? "steer"
                : FORWARDED_TURN_SOURCE,
            occurredAt,
          }
          if (input.steeredBy?.kind === "person")
            sent.metadata = { [TYPED_BY_PERSON_KEY]: true }
          const resolvedOrigin = Option.isSome(asking)
            ? ({
                kind: "system",
                personId: asking.value.identity.personId,
                source: `ask:${input.asks}`,
                occurredAt,
              } as const)
            : (input.origin ?? sent)
          if (isPreemptingTurnOrigin(resolvedOrigin)) {
            const targetTask = yield* taskQueries
              .getStoredTask(input.taskId)
              .pipe(
                Effect.mapError(
                  lifecycle(
                    `Task ${input.taskId} could not be read for settle preemption.`,
                  ),
                ),
              )
            const targetCanSettle =
              Option.isSome(targetTask) &&
              !(
                targetTask.value.standing === true &&
                targetTask.value.declaration !== undefined
              )
            if (targetCanSettle) {
              const checkAttemptId =
                placed.handedTo ??
                placed.followsUp ??
                (yield* latestAttemptOf(input.taskId).pipe(
                  Effect.provideService(SqliteGatewayDatabase, database),
                  Effect.map((attempt) => attempt?.attemptId),
                  Effect.mapError(
                    lifecycle(
                      `Task ${input.taskId}'s latest Attempt could not be read.`,
                    ),
                  ),
                ))
              if (checkAttemptId !== undefined) {
                const pendingSettle = yield* turnEndRequestOf(
                  checkAttemptId,
                ).pipe(
                  Effect.provideService(SqliteGatewayDatabase, database),
                  Effect.map((request) => request?.settle === true),
                  Effect.mapError(
                    lifecycle(
                      `The turn-end settle request of Task ${input.taskId} could not be read.`,
                    ),
                  ),
                )
                if (pendingSettle) {
                  yield* clearTurnEndSettle(input.taskId).pipe(
                    Effect.provideService(SqliteGatewayDatabase, database),
                    Effect.mapError(
                      lifecycle(
                        `The turn-end settle request of Task ${input.taskId} could not be cleared.`,
                      ),
                    ),
                  )
                  Object.assign(steering, { cancelledSettle: true })
                }
              }
            }
          }
          if (input.keepsFiles !== undefined)
            yield* input.keepsFiles.pipe(
              Effect.mapError(
                lifecycle(
                  `The files of the message to Task ${input.taskId} could not be kept.`,
                ),
              ),
            )
          yield* taskCommands
            .appendTurn({
              schemaVersion: TASK_SCHEMA_VERSION,
              taskId: input.taskId,
              turnId,
              from,
              origin: resolvedOrigin,
              submission: input.submission ??
                forwardedSubmission ?? {
                  kind: "prompt",
                  parts: [{ kind: "text", text: guidance }],
                },
              evidenceRefs: [...(input.evidenceRefs ?? [])],
              metadata: { steering },
              files: messageFilesNamedApart([
                ...passedOn,
                ...(input.files ?? []),
              ]),
            })
            .pipe(
              Effect.mapError((cause) =>
                cause instanceof TaskTurnOnRewoundTaskError
                  ? new TaskSteeringRefusedError({
                      reason: "task_rewound",
                      message: cause.reason,
                      taskId: input.taskId,
                      actorTaskId: input.actorTaskId,
                    })
                  : lifecycle(
                      Option.match(gatewayStoodDown(), {
                        onNone: () =>
                          `Task steering turn for ${input.taskId} could not be recorded.`,
                        onSome: (stoodDown) => stoodDown.sentence,
                      }),
                    )(cause),
              ),
            )
          if (from.kind === "channel")
            yield* afterSqliteTransactionCommit(
              signalAddressed(database, "waiting", input.taskId),
              database,
              `task-command-waiting:${input.taskId}`,
            )
          if (input.recordsWith !== undefined)
            yield* input.recordsWith.pipe(
              Effect.mapError(
                lifecycle(
                  `Task ${input.taskId} could not record who sent the message.`,
                ),
              ),
            )
          if (
            input.forwardedFrom === undefined ||
            input.passesOnFiles !== false
          )
            yield* completeTaskDatabaseTool(input.taskId).pipe(
              Effect.mapError(
                lifecycle(
                  "The message tool's result could not commit with its turn.",
                ),
              ),
            )
        })
      return { turnId, guidance, replayConflicts, record }
    })

  return { prepare }
})

type TurnRecordProgramApi = Effect.Success<typeof makeTurnRecordProgram>

export class TurnRecordProgram extends Context.Service<
  TurnRecordProgram,
  TurnRecordProgramApi
>()("@outer/distro/TurnRecordProgram") {}

export const turnRecordProgramLayer = Layer.effect(
  TurnRecordProgram,
  makeTurnRecordProgram.pipe(Effect.map(TurnRecordProgram.of)),
)
