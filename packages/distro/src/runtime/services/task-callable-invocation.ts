import { RequestTaskService } from "#outer/task/core/request-task"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { asksQuestion } from "#outer/task/composition/task-verb-callables"
import {
  type EmissionContract,
  standingEmissionContract,
} from "@outer/gate/contracts/emission"
import type { AttemptStartInput } from "@outer/gate/contracts/invocation"
import type { TaskAttemptRef } from "@outer/gate/contracts/task"
import type { StoredTask } from "#outer/task/persistence/task-attempts"
import {
  decodePublishedCallable,
  type PublishedCallable,
} from "@outer/services/tool"
import {
  Effect,
  Context as EffectContext,
  Layer,
  Option,
  type Types,
} from "effect"
import { ConversationJournal } from "#outer/conversation/conversation-journal"
import { ConversationReader } from "#outer/conversation/conversation-reader"
import { ExecutionCoreCommit } from "#outer/execution-core/ports"
import {
  OuterToolResultCommit,
  outerToolResultCommit,
} from "#outer/execution-core/tool-result"
import {
  type TaskCallableInvocationOutput,
  TaskCallableInvocationService,
} from "../../task/invocation/scheduler.js"
import { TaskQueryService } from "../../task/queries/service.js"
import * as Crypto from "@outer/utils/crypto"

export type PublishedToolCaller = {
  readonly canPlanJobs: boolean
  readonly attemptId: string
  readonly grantId: string
  readonly startedAt: string
  readonly processorId: string | undefined
  readonly toolCallId: string | undefined
  readonly sourceAttemptId: string
}

export type TaskToolCaller = StoredTask

export type TaskPublishedToolInvocationInput = {
  readonly caller: PublishedToolCaller
  readonly task: TaskToolCaller
  readonly sourceAttempt?: TaskAttemptRef
  readonly sourceEmissionContract?: EmissionContract
  readonly callable: PublishedCallable
  readonly arguments: AttemptStartInput["input"]
  readonly authorityRefs: ReadonlyArray<string>
}

export type TaskPublishedToolInvocationHandler = (
  input: TaskPublishedToolInvocationInput,
) => Effect.Effect<TaskCallableInvocationOutput, Error, Crypto.Crypto>

type TaskPublishedToolRegistration = {
  readonly callable: PublishedCallable
  readonly invoke: TaskPublishedToolInvocationHandler
}

type TaskPublishedToolRegistryApi = {
  readonly register: (
    input: TaskPublishedToolRegistration,
  ) => Effect.Effect<void>
  readonly findForCallable: (
    address: string,
  ) => Effect.Effect<Option.Option<TaskPublishedToolRegistration>>
  readonly invoke: (
    input: TaskPublishedToolInvocationInput,
  ) => Effect.Effect<TaskCallableInvocationOutput, Error>
}

export class TaskPublishedToolRegistry extends EffectContext.Service<
  TaskPublishedToolRegistry,
  TaskPublishedToolRegistryApi
>()("@outer/distro/TaskPublishedToolRegistry") {}

function unique(values: ReadonlyArray<string>) {
  return [...new Set(values)]
}

function publishedToolKeys(callable: PublishedCallable) {
  return unique([callable.address, callable.name])
}

export const taskPublishedToolRegistryLayer = Layer.effect(
  TaskPublishedToolRegistry,
  Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const registrations = new Map<string, TaskPublishedToolRegistration>()
    return TaskPublishedToolRegistry.of({
      register: (input) =>
        Effect.sync(() => {
          const record = {
            ...input,
            callable: decodePublishedCallable(input.callable),
          }
          for (const key of publishedToolKeys(input.callable)) {
            registrations.set(key, record)
          }
        }),
      findForCallable: (address) =>
        Effect.sync(() => Option.fromNullishOr(registrations.get(address))),
      invoke: (input) =>
        Effect.gen(function* () {
          const registration = registrations.get(input.callable.address)
          if (!registration) {
            return yield* Effect.fail(
              new Error(
                `Runtime tool "${input.callable.address}" is not registered.`,
              ),
            )
          }
          return yield* registration
            .invoke(input)
            .pipe(Effect.provideService(Crypto.Crypto, crypto))
        }),
    })
  }),
)

function runtimeToolSummary(input: {
  readonly callable: PublishedCallable
  readonly output: TaskCallableInvocationOutput
}) {
  if (input.output.summary.trim()) return input.output.summary
  return `Executed runtime tool ${input.callable.name}.`
}

export const taskCallableInvocationAppToolLayer = Layer.effect(
  TaskCallableInvocationService,
  Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const taskQueries = yield* TaskQueryService
    const publishedTools = yield* Effect.serviceOption(
      TaskPublishedToolRegistry,
    )
    const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
    const toolJournal = yield* Effect.serviceOption(ConversationJournal)
    const toolReader = yield* Effect.serviceOption(ConversationReader)
    const toolCommits = yield* Effect.serviceOption(ExecutionCoreCommit)
    const requestTasks = yield* Effect.serviceOption(RequestTaskService)
    const runPublished = (input: {
      readonly caller: PublishedToolCaller
      readonly task: TaskToolCaller
      readonly sourceAttempt: TaskAttemptRef | undefined
      readonly registration: TaskPublishedToolRegistration
      readonly arguments: AttemptStartInput["input"]
      readonly authorityRefs: ReadonlyArray<string>
      readonly sourceContract: (
        sourceAttempt: TaskAttemptRef,
      ) => Effect.Effect<EmissionContract, Error, Crypto.Crypto>
    }) =>
      Effect.gen(function* () {
        if (Option.isNone(publishedTools))
          return yield* Effect.fail(
            new Error("The published tool registry is unavailable."),
          )
        const callable = input.registration.callable
        const task = input.task
        const sourceAttempt =
          input.sourceAttempt?.execution.attemptRef.attemptId ===
          input.caller.sourceAttemptId
            ? input.sourceAttempt
            : undefined
        const question = asksQuestion({
          callable,
          arguments: input.arguments,
        })
        if (question && !sourceAttempt) {
          return yield* Effect.fail(
            new Error(
              `Callable Invocation ${input.caller.attemptId} has no exact source Invocation in Task ${task.taskId}.`,
            ),
          )
        }
        const sourceContract =
          sourceAttempt && question
            ? yield* input.sourceContract(sourceAttempt)
            : undefined
        const invocation: Types.Mutable<TaskPublishedToolInvocationInput> = {
          caller: input.caller,
          task,
          callable,
          arguments: input.arguments,
          authorityRefs: input.authorityRefs,
        }
        if (sourceAttempt !== undefined)
          invocation.sourceAttempt = sourceAttempt
        if (sourceContract !== undefined)
          invocation.sourceEmissionContract = sourceContract
        const resultCommit =
          invocation.caller.toolCallId !== undefined &&
          Option.isSome(toolJournal) &&
          Option.isSome(toolReader) &&
          Option.isSome(database)
            ? yield* outerToolResultCommit(invocation).pipe(
                Effect.provideService(ConversationJournal, toolJournal.value),
                Effect.provideService(ConversationReader, toolReader.value),
                Effect.provideService(SqliteGatewayDatabase, database.value),
                (effect) =>
                  Option.isSome(toolCommits)
                    ? Effect.provideService(
                        effect,
                        ExecutionCoreCommit,
                        toolCommits.value,
                      )
                    : effect,
              )
            : undefined
        const previous =
          resultCommit === undefined ? undefined : yield* resultCommit.replay
        const executed =
          previous ??
          (yield* publishedTools.value.invoke(invocation).pipe(
            (effect) =>
              resultCommit === undefined
                ? effect
                : Effect.provideService(
                    effect,
                    OuterToolResultCommit,
                    resultCommit,
                  ),
            (effect) =>
              Option.isSome(requestTasks)
                ? requestTasks.value.relayingAsks(effect)
                : effect,
          ))
        const runtimeResult =
          resultCommit === undefined
            ? executed
            : ((yield* resultCommit.replay) ?? executed)
        return {
          ...runtimeResult,
          summary: runtimeToolSummary({ callable, output: runtimeResult }),
          output: {
            callableAddress: callable.address,
            toolName: callable.name,
            result: runtimeResult.output,
          },
        } satisfies TaskCallableInvocationOutput
      }).pipe(Effect.provideService(Crypto.Crypto, crypto))
    const taskOf = (input: {
      readonly taskId: string
      readonly attemptId: string
    }) =>
      Effect.gen(function* () {
        const maybeTask = yield* taskQueries.getTaskWithAttempt(input)
        if (Option.isNone(maybeTask))
          return yield* Effect.fail(
            new Error(
              `Task "${input.taskId}" was not found for callable invocation.`,
            ),
          )
        return maybeTask.value
      })
    return TaskCallableInvocationService.of({
      invokePublished: (input) =>
        Effect.gen(function* () {
          const { task, attempt } = yield* taskOf({
            taskId: input.live.attempt.taskId,
            attemptId: input.live.attempt.attemptId,
          })
          const registration = Option.isNone(publishedTools)
            ? Option.none<TaskPublishedToolRegistration>()
            : yield* publishedTools.value.findForCallable(
                input.callable.address,
              )
          if (Option.isNone(registration))
            return yield* Effect.fail(
              new Error(
                `Callable "${input.callable.address}" has no exact registered published callable.`,
              ),
            )
          return yield* runPublished({
            caller: {
              canPlanJobs: input.canPlanJobs,
              attemptId: input.live.attempt.attemptId,
              grantId: input.live.grant.grantId,
              startedAt: input.live.attempt.startedAt,
              processorId: input.live.attempt.executorId ?? undefined,
              toolCallId: input.toolCallId,
              sourceAttemptId: input.live.attempt.attemptId,
            },
            task,
            sourceAttempt: attempt,
            registration: registration.value,
            arguments: input.arguments,
            authorityRefs: input.live.grant.authorityRefs,
            sourceContract: () =>
              Effect.succeed(standingEmissionContract(input.emissionClass)),
          })
        }),
    })
  }),
)
