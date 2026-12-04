import {
  PROGRAM_READ_ADDRESS,
  PROGRAM_RUN_ADDRESS,
} from "@outer/gate/contracts/callable-admission"
import {
  conversationEffectTool,
  DELIVERY_TARGET_PREFIX,
  outwardToolCap,
  OWN_TASK_TARGET,
  SPACE_CONVERSATION_TARGET,
  type TaskEffect,
  type TaskEffects,
  type TaskReach,
} from "@outer/gate/contracts/task-effects"
import type { TaskRecord } from "@outer/gate/contracts/task"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import type { PublishedCallable } from "@outer/services/tool"
import { canonicalJson } from "@outer/utils/canonical-json"
import { eq } from "drizzle-orm"
import { Clock, Effect, Option, Predicate, Schema } from "effect"
import { currentCollectiveMembers } from "#outer/collectives/collective-standing"
import { sha256Hex } from "#outer/crypto/hash"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { answerApproves } from "#outer/task/authority/request-approval"
import { OuterInteractionRepository } from "#outer/runtime/interaction-repository"
import { TaskInteractionService } from "#outer/task/ingress/interaction-delivery"
import { TaskQueryService } from "#outer/task/queries/service"
import { taskSpeakingEffects } from "#outer/task/authority/speaking-effects"

const DECLARED_EFFECT_REQUESTER = "declared-effect"

const CallableArgumentsSchema = Schema.Record(Schema.String, Schema.Unknown)

type CallableArguments = typeof CallableArgumentsSchema.Type

const CORE_CALLABLE_ADDRESS_PREFIX = "outer://system/"

export const REACH_INTERNAL_WITHHELD: ReadonlySet<string> = new Set([
  PROGRAM_RUN_ADDRESS,
  PROGRAM_READ_ADDRESS,
])

function coreCallable(callable: PublishedCallable) {
  return callable.address.startsWith(CORE_CALLABLE_ADDRESS_PREFIX)
}

function outwardCallable(callable: PublishedCallable) {
  return (
    !coreCallable(callable) &&
    callable.effects !== "read_only" &&
    callable.internal !== true
  )
}

export function withinDeclaredEffects(input: {
  readonly effects: TaskEffects | undefined
  readonly reach: TaskReach | undefined
  readonly callables: ReadonlyArray<PublishedCallable>
}) {
  const effects = input.effects
  const named = (callable: PublishedCallable) =>
    (effects ?? []).some((effect) => effect.tool === callable.name)
  if (input.reach === "internal")
    return input.callables.filter(
      (callable) =>
        (coreCallable(callable) &&
          !REACH_INTERNAL_WITHHELD.has(callable.address)) ||
        callable.internal === true ||
        named(callable),
    )
  if (outwardToolCap(effects) === undefined) return input.callables
  return input.callables.filter(
    (callable) => !outwardCallable(callable) || named(callable),
  )
}

function deliveryValue(task: Pick<TaskRecord, "origin">, field: string) {
  const delivery = task.origin.metadata?.delivery
  if (!Predicate.isObject(delivery) || !Predicate.hasProperty(delivery, field))
    return undefined
  const value = delivery[field]
  return Predicate.isString(value) ? value : undefined
}

function argumentText(value: unknown) {
  return Predicate.isString(value)
    ? value
    : Predicate.isNumber(value) || Predicate.isBoolean(value)
      ? String(value)
      : canonicalJson(value ?? null)
}

function effectAllows(input: {
  readonly effect: TaskEffect
  readonly task: Pick<TaskRecord, "origin" | "rootRef">
  readonly arguments: CallableArguments
  readonly conversationTaskId: string | undefined
}) {
  return Object.entries(input.effect.target ?? {}).every(([field, wanted]) => {
    const resolved =
      wanted === OWN_TASK_TARGET
        ? input.task.rootRef.taskId
        : wanted === SPACE_CONVERSATION_TARGET
          ? input.conversationTaskId
          : wanted.startsWith(DELIVERY_TARGET_PREFIX)
            ? deliveryValue(
                input.task,
                wanted.slice(DELIVERY_TARGET_PREFIX.length),
              )
            : wanted
    return (
      resolved !== undefined &&
      Predicate.hasProperty(input.arguments, field) &&
      argumentText(input.arguments[field]) === resolved
    )
  })
}

type DeclaredEffectDecision =
  | { readonly kind: "allowed" }
  | { readonly kind: "outside"; readonly requestId: string }

export type DeclaredEffectOutcome =
  | { readonly kind: "allowed" }
  | { readonly kind: "outside"; readonly asked: boolean }

type DeclaringTask = Pick<
  TaskRecord,
  "taskId" | "outwardEffects" | "reach" | "origin" | "identity" | "rootRef"
>

function outsideRequestId(input: {
  readonly task: Pick<TaskRecord, "taskId">
  readonly tool: string
  readonly arguments: CallableArguments
}) {
  return sha256Hex([
    "outer.declared-effect-request.v1\0",
    canonicalJson({
      taskId: input.task.taskId,
      tool: input.tool,
      arguments: input.arguments,
    }),
  ]).pipe(Effect.map((digest) => `declared-effect:${digest}`))
}

function declaredToolDecision(input: {
  readonly task: DeclaringTask
  readonly tool: string
  readonly arguments: CallableArguments
  readonly speaking: TaskEffects | undefined
  readonly conversationTaskId?: string | undefined
}) {
  return Effect.gen(function* () {
    const effects = conversationEffectTool(input.tool)
      ? input.speaking
      : input.task.outwardEffects
    if (
      effects === undefined ||
      (input.task.reach !== "internal" &&
        !conversationEffectTool(input.tool) &&
        outwardToolCap(effects) === undefined)
    )
      return { kind: "allowed" } satisfies DeclaredEffectDecision
    if (
      effects.some(
        (effect) =>
          effect.tool === input.tool &&
          effectAllows({
            effect,
            task: input.task,
            arguments: input.arguments,
            conversationTaskId: input.conversationTaskId,
          }),
      )
    )
      return { kind: "allowed" } satisfies DeclaredEffectDecision
    const requestId = yield* outsideRequestId(input)
    const answered = yield* (yield* OuterInteractionRepository).getInteraction({
      personId: input.task.identity.personId,
      requestId,
    })
    return answered !== null &&
      answered.status === "resolved" &&
      answerApproves(answered.response)
      ? ({ kind: "allowed" } satisfies DeclaredEffectDecision)
      : ({ kind: "outside", requestId } satisfies DeclaredEffectDecision)
  })
}

function spaceAdministrators(spaceId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const owner = yield* database.db
      .select({
        kind: outerUserSpaces.ownerPrincipalKind,
        id: outerUserSpaces.ownerPrincipalId,
      })
      .from(outerUserSpaces)
      .where(eq(outerUserSpaces.id, spaceId))
      .get()
    if (owner === undefined) return []
    if (owner.kind === "context_identity") return [owner.id]
    return (yield* currentCollectiveMembers(database, owner.id))
      .filter((member) => member.admin)
      .map((member) => member.contextIdentityId)
      .toSorted()
  })
}

function askForOutsideEffect(input: {
  readonly task: Pick<TaskRecord, "taskId" | "identity">
  readonly tool: string
  readonly arguments: CallableArguments
  readonly requestId: string
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const row = yield* database.db
      .select({ spaceId: taskRows.spaceId })
      .from(taskRows)
      .where(eq(taskRows.taskId, input.task.taskId))
      .get()
    const administrators =
      row === undefined ? [] : yield* spaceAdministrators(row.spaceId)
    if (administrators.length === 0) return false
    const existing = yield* (yield* OuterInteractionRepository).getInteraction({
      personId: input.task.identity.personId,
      requestId: input.requestId,
    })
    if (existing !== null) return true
    const createdAt = new Date(yield* Clock.currentTimeMillis).toISOString()
    yield* (yield* TaskInteractionService).request({
      requester: DECLARED_EFFECT_REQUESTER,
      forTask: input.task.taskId,
      review: false,
      interaction: {
        personId: input.task.identity.personId,
        id: input.requestId,
        kind: "choice",
        status: "pending",
        response: null,
        createdAt,
        updatedAt: createdAt,
        payload: {
          addressee: {
            kind: "person",
            principals: administrators.map((contextIdentityId) => ({
              kind: "context_identity",
              contextIdentityId,
            })),
          },
          declaredEffect: {
            tool: input.tool,
            arguments: input.arguments,
          },
          presentation: {
            title: `Allow ${input.tool} outside what this Space declared?`,
            message: `A Task the Space runs asked to call ${input.tool} with ${canonicalJson(input.arguments)}, which its declaration does not list. Approve to let it make this one call.`,
            options: [
              { id: "approve", label: "Approve" },
              { id: "deny", label: "Don't approve" },
            ],
          },
        },
      },
    })
    return true
  })
}

export function requireDeclaredEffect(input: {
  readonly task: DeclaringTask
  readonly tool: string
  readonly arguments: CallableArguments
  readonly speaking: TaskEffects | undefined
  readonly conversationTaskId?: string | undefined
}) {
  return Effect.gen(function* () {
    const decision = yield* declaredToolDecision(input)
    if (decision.kind === "allowed") return decision
    const interactions = yield* Effect.serviceOption(TaskInteractionService)
    const asked = Option.isSome(interactions)
      ? yield* askForOutsideEffect({
          task: input.task,
          tool: input.tool,
          arguments: input.arguments,
          requestId: decision.requestId,
        }).pipe(
          Effect.provideService(TaskInteractionService, interactions.value),
        )
      : false
    return { kind: "outside", asked } satisfies DeclaredEffectOutcome
  })
}

export function callableDeclaredEffect(input: {
  readonly taskId: string | undefined
  readonly callable: PublishedCallable
  readonly arguments: CallableArguments
}) {
  return Effect.gen(function* () {
    if (!outwardCallable(input.callable))
      return { kind: "allowed" } satisfies DeclaredEffectOutcome
    if (input.taskId === undefined)
      return yield* Effect.fail(
        new Error(
          `${input.callable.name} is an outward tool, so it runs only in an Attempt of a Task whose declaration it is checked against.`,
        ),
      )
    const queries = yield* TaskQueryService
    const task = yield* queries.getTask(input.taskId)
    if (Option.isNone(task))
      return yield* Effect.fail(
        new Error(
          `Task "${input.taskId}" was not found, so ${input.callable.name} cannot be checked against its declaration.`,
        ),
      )
    return yield* requireDeclaredEffect({
      task: task.value,
      tool: input.callable.name,
      arguments: input.arguments,
      speaking: conversationEffectTool(input.callable.name)
        ? yield* taskSpeakingEffects({
            task: task.value,
            taskOf: (taskId) => queries.getTask(taskId),
          })
        : undefined,
    })
  })
}
