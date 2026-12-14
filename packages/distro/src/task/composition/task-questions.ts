import { personRef } from "@outer/gate/contracts/context-identity"
import {
  QUESTION_ASK_PAYLOAD_KEY,
  QUESTION_PAYLOAD_KEY,
  type Question,
  questionAskOfPayload,
  questionChoiceOptions,
  questionOfPayload,
  questionSecretNames,
} from "@outer/gate/contracts/question"
import { secretAskRefusal } from "#outer/task/core/question-secrets"
import { questionTaskMayAnswer } from "#outer/task/core/asked-questions"
import { canonicalJson } from "@outer/utils/canonical-json"
import { durableIdentityDigest } from "#outer/crypto/hash"
import type { TaskInteractionServiceApi } from "#outer/task/ingress/interaction-delivery"
import type { TaskView } from "@outer/gate/contracts/task"
import type { StoredTask } from "#outer/task/persistence/task-attempts"
import { Clock, Effect, Option } from "effect"
import { messageFromUnknown } from "#outer/shared/message-from-unknown"
import type { ConversationReaderApi } from "#outer/conversation/conversation-reader"
import type { OuterInteractionRepositoryApi } from "#outer/runtime/interaction-repository"
import type { TaskPublishedToolInvocationInput } from "#outer/runtime/services/task-callable-invocation"
import { askingTaskName } from "#outer/task/core/card-wake"
import { heldByOf } from "#outer/task/core/held-asks"
import {
  parentTaskIdOf,
  questionCommandKey,
  type QuestionMessage,
  questionTakerAbove,
  questionTurnText,
  takesQuestionTurn,
  taskIsAbove,
} from "#outer/task/core/question-rise"
import {
  type AskedQuestion,
  askQuestion,
  type TaskQuestionDependencies,
} from "#outer/task/emission/ports"
import { taskVerbRefusal } from "#outer/task/composition/schema-refusal"
import type * as Crypto from "@outer/utils/crypto"

export type QuestionSteer = (input: {
  readonly actorTaskId: string
  readonly asks: "question"
  readonly guidance: string
  readonly taskId: string
  readonly commandKey: string
  readonly requestedAt: string
}) => Effect.Effect<void, Error>

export type AskHolds = {
  readonly move: (input: {
    readonly requestTaskId: string
    readonly fromTaskId: string
    readonly toTaskId: string
    readonly at: string
  }) => Effect.Effect<boolean, Error>
  readonly show: (input: {
    readonly requestTaskId: string
    readonly byTaskId: string
    readonly holderTaskId?: string | undefined
    readonly at: string
  }) => Effect.Effect<boolean, Error>
  readonly contactOf: (
    taskId: string,
  ) => Effect.Effect<string | undefined, Error>
}

export type TaskQuestionVerbDependencies = {
  readonly questions: TaskQuestionDependencies | undefined
  readonly interactions: TaskInteractionServiceApi | undefined
  readonly records: Pick<OuterInteractionRepositoryApi, "findInteraction">
  readonly taskQueries: {
    readonly getTask: (
      taskId: string,
    ) => Effect.Effect<Option.Option<TaskView>, Error>
  }
  readonly conversations:
    | Pick<ConversationReaderApi, "taskConversation">
    | undefined
  readonly steer: QuestionSteer | undefined
  readonly holds: AskHolds | undefined
}

export function toolCallOf(invocation: TaskPublishedToolInvocationInput) {
  return invocation.caller.toolCallId ?? invocation.caller.attemptId
}

export function sourceAttemptOf(invocation: TaskPublishedToolInvocationInput) {
  return invocation.caller.sourceAttemptId
}

function refusal(message: string) {
  return taskVerbRefusal(message)
}

function refuseSecretElsewhere(input: {
  readonly deps: TaskQuestionVerbDependencies
  readonly invocation: TaskPublishedToolInvocationInput
  readonly question: Question
}) {
  return Effect.gen(function* () {
    if (questionSecretNames(input.question).length === 0)
      return yield* Effect.void
    const issue = secretAskRefusal({
      question: input.question,
      accountHeld:
        input.deps.questions === undefined
          ? false
          : yield* input.deps.questions.accountHeld(
              input.invocation.task.identity.personId,
            ),
    })
    if (issue !== undefined) return yield* refusal(issue)
    return yield* Effect.void
  })
}

function latestTurnId(
  deps: TaskQuestionVerbDependencies,
  taskId: string,
): Effect.Effect<string | undefined> {
  if (deps.conversations === undefined) return Effect.succeed(undefined)
  return deps.conversations.taskConversation({ taskId }).pipe(
    Effect.map((items) =>
      items
        .flatMap((item) =>
          item.kind === "turn" && item.turn !== null ? [item.turn.turnId] : [],
        )
        .at(-1),
    ),
    Effect.catch(() => Effect.succeed(undefined)),
  )
}

type ReceivedQuestion = {
  readonly requestTaskId: string
  readonly interactionId: string
  readonly askingTaskId: string
  readonly question: Question
}

function receivedQuestion(input: {
  readonly deps: TaskQuestionVerbDependencies
  readonly holder: StoredTask
  readonly reference: string
}): Effect.Effect<ReceivedQuestion, Error> {
  return Effect.gen(function* () {
    const { deps, holder, reference } = input
    const record =
      (yield* deps.records.findInteraction({ requestTaskId: reference })) ??
      (yield* deps.records.findInteraction({ requestId: reference }))
    const heldHere =
      record !== null &&
      (yield* holderOf(deps, record.requestTaskId))?.taskId === holder.taskId
    if (
      record === null ||
      (!heldHere && record.rootId !== holder.rootRef.taskId)
    )
      return yield* refusal(
        `question_unknown: ${reference} is not a question in this root Task, so nothing was passed on.`,
      )
    if (record.status !== "pending")
      return yield* refusal(
        `question_settled: question ${reference} is already answered or closed, so nothing was passed on.`,
      )
    const question = questionOfPayload(record.payload)
    const asking = yield* deps.taskQueries.getTask(record.taskId)
    if (
      question === undefined ||
      Option.isNone(asking) ||
      (!heldHere &&
        (questionAskOfPayload(record.payload)?.to !== "parent" ||
          !(yield* taskIsAbove({
            above: holder.taskId,
            task: asking.value,
            parentOf: (taskId) =>
              deps.taskQueries
                .getTask(taskId)
                .pipe(Effect.map(Option.getOrUndefined)),
          }))))
    )
      return yield* refusal(
        `question_not_yours: only a question a Task below you asked upward, or one you hold, is passed on, and ${reference} is not one.`,
      )
    return {
      requestTaskId: record.requestTaskId,
      interactionId: record.id,
      askingTaskId: record.taskId,
      question,
    }
  })
}

function questionRecordOf(
  records: TaskQuestionVerbDependencies["records"],
  reference: string,
) {
  return Effect.gen(function* () {
    return (
      (yield* records.findInteraction({ requestTaskId: reference })) ??
      (yield* records.findInteraction({ requestId: reference }))
    )
  })
}

function asksItsWaiter(input: {
  readonly deps: Pick<TaskQuestionVerbDependencies, "taskQueries">
  readonly holder: StoredTask
  readonly asking: TaskView
  readonly rootId: string
}) {
  return Effect.gen(function* () {
    if (input.asking.returnTo?.taskId === input.holder.taskId) return true
    return (
      input.rootId === input.holder.rootRef.taskId &&
      (yield* taskIsAbove({
        above: input.holder.taskId,
        task: input.asking,
        parentOf: (taskId) =>
          input.deps.taskQueries
            .getTask(taskId)
            .pipe(Effect.map(Option.getOrUndefined)),
      }))
    )
  })
}

export function questionAnsweredByTask(input: {
  readonly deps: Pick<TaskQuestionVerbDependencies, "records" | "taskQueries">
  readonly holder: StoredTask
  readonly reference: string | undefined
}) {
  return Effect.gen(function* () {
    if (input.reference === undefined) return false
    const record = yield* questionRecordOf(input.deps.records, input.reference)
    if (record === null || questionOfPayload(record.payload) === undefined)
      return false
    if (questionAskOfPayload(record.payload)?.to === "parent") return true
    const asking = yield* input.deps.taskQueries.getTask(record.taskId)
    return (
      Option.isSome(asking) &&
      (yield* asksItsWaiter({
        deps: input.deps,
        holder: input.holder,
        asking: asking.value,
        rootId: record.rootId,
      }))
    )
  })
}

export function questionForTaskToAnswer(input: {
  readonly deps: TaskQuestionVerbDependencies
  readonly holder: StoredTask
  readonly reference: string
}): Effect.Effect<ReceivedQuestion, Error> {
  return Effect.gen(function* () {
    const { deps, holder, reference } = input
    const record = yield* questionRecordOf(deps.records, reference)
    const heldHere =
      record !== null &&
      (yield* holderOf(deps, record.requestTaskId))?.taskId === holder.taskId
    if (
      record !== null &&
      questionAskOfPayload(record.payload)?.to === "parent"
    )
      return yield* receivedQuestion(input)
    if (heldHere) {
      const received = yield* receivedQuestion(input)
      if (!questionTaskMayAnswer(received.question))
        return yield* refusal(
          `question_for_the_person: a question with a secret, file, location or drafted-change field is answered only by the person, so ${reference} waits for them.`,
        )
      return received
    }
    const question =
      record === null ? undefined : questionOfPayload(record.payload)
    const asking =
      record === null
        ? Option.none<TaskView>()
        : yield* deps.taskQueries.getTask(record.taskId)
    if (record === null || question === undefined || Option.isNone(asking))
      return yield* refusal(
        `question_unknown: ${reference} is not a question, so nothing was answered.`,
      )
    if (record.status !== "pending")
      return yield* refusal(
        `question_settled: question ${reference} is already answered or closed, so nothing was answered.`,
      )
    if (
      !(yield* asksItsWaiter({
        deps,
        holder,
        asking: asking.value,
        rootId: record.rootId,
      }))
    )
      return yield* refusal(
        `question_not_yours: you answer only a question a Task below you, or a Task you handed work to, asked the person, and ${reference} is not one.`,
      )
    if (!questionTaskMayAnswer(question))
      return yield* refusal(
        `question_for_the_person: a question with a secret, file, location or drafted-change field is answered only by the person, so ${reference} waits for them.`,
      )
    return {
      requestTaskId: record.requestTaskId,
      interactionId: record.id,
      askingTaskId: record.taskId,
      question,
    }
  })
}

function wakeWithQuestion(input: {
  readonly deps: TaskQuestionVerbDependencies
  readonly steer: QuestionSteer
  readonly invocation: TaskPublishedToolInvocationInput
  readonly asked: ReceivedQuestion
}): Effect.Effect<string | undefined, Error, Crypto.Crypto> {
  return Effect.gen(function* () {
    const message = yield* questionMessageOf({
      conversations: input.deps.conversations,
      askingTaskId: input.asked.askingTaskId,
      interactionId: input.asked.interactionId,
    })
    const asking = Option.match(
      yield* input.deps.taskQueries.getTask(input.asked.askingTaskId),
      { onNone: () => "a Task below you", onSome: askingTaskName },
    )
    const unwoken = new Set<string>()
    const contact =
      input.deps.holds === undefined
        ? undefined
        : yield* input.deps.holds.contactOf(input.asked.askingTaskId)
    const contactTask =
      contact === undefined || contact === input.invocation.task.taskId
        ? undefined
        : Option.getOrUndefined(yield* input.deps.taskQueries.getTask(contact))
    while (true) {
      const taker =
        (yield* questionTakerAbove({
          task: input.invocation.task,
          taskOf: (taskId) =>
            input.deps.taskQueries
              .getTask(taskId)
              .pipe(Effect.map(Option.getOrUndefined)),
          except: unwoken,
        })) ??
        (contactTask !== undefined &&
        takesQuestionTurn(contactTask) &&
        !unwoken.has(contactTask.taskId)
          ? contactTask
          : undefined)
      if (taker === undefined) return undefined
      const woken = yield* input
        .steer({
          actorTaskId: input.invocation.task.taskId,
          asks: "question",
          taskId: taker.taskId,
          guidance: questionTurnText({
            asking,
            requestTaskId: input.asked.requestTaskId,
            question: input.asked.question,
            message,
          }),
          commandKey: questionCommandKey(input.asked.requestTaskId),
          requestedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
        })
        .pipe(
          Effect.as(true),
          Effect.catch((cause) =>
            Effect.logWarning(
              `Task ${taker.taskId} could not be given question ${input.asked.requestTaskId}, so it goes to whoever is above it: ${cause.message}`,
            ).pipe(Effect.as(false)),
          ),
        )
      if (woken) return taker.taskId
      unwoken.add(taker.taskId)
    }
  })
}

function moveHold(input: {
  readonly deps: TaskQuestionVerbDependencies
  readonly requestTaskId: string
  readonly fromTaskId: string | undefined
  readonly takenBy: string | undefined
  readonly at: string
}) {
  const { deps, fromTaskId, takenBy } = input
  if (
    deps.holds === undefined ||
    fromTaskId === undefined ||
    fromTaskId === takenBy
  )
    return Effect.void
  return (
    takenBy === undefined
      ? deps.holds.show({
          requestTaskId: input.requestTaskId,
          byTaskId: fromTaskId,
          at: input.at,
        })
      : deps.holds.move({
          requestTaskId: input.requestTaskId,
          fromTaskId,
          toTaskId: takenBy,
          at: input.at,
        })
  ).pipe(Effect.asVoid)
}

function holderOf(deps: TaskQuestionVerbDependencies, requestTaskId: string) {
  return deps.taskQueries
    .getTask(requestTaskId)
    .pipe(
      Effect.map((task) =>
        Option.isNone(task) ? undefined : heldByOf(task.value.metadata),
      ),
    )
}

export function receivedHeldAsk(input: {
  readonly deps: TaskQuestionVerbDependencies
  readonly holder: StoredTask
  readonly reference: string
}): Effect.Effect<
  {
    readonly requestTaskId: string
    readonly interactionId: string
    readonly holderTaskId: string | undefined
    readonly askingTaskId: string
  },
  Error
> {
  return Effect.gen(function* () {
    const record = yield* questionRecordOf(input.deps.records, input.reference)
    if (record === null)
      return yield* refusal(
        `question_unknown: ${input.reference} is not a card or question waiting below you, so nothing was passed on.`,
      )
    if (record.status !== "pending")
      return yield* refusal(
        `question_settled: ${input.reference} is already answered or closed, so nothing was passed on.`,
      )
    const held = yield* holderOf(input.deps, record.requestTaskId)
    if (held?.taskId === input.holder.taskId)
      return {
        requestTaskId: record.requestTaskId,
        interactionId: record.id,
        holderTaskId: held.taskId,
        askingTaskId: record.taskId,
      }
    const received = yield* receivedQuestion(input)
    return {
      requestTaskId: received.requestTaskId,
      interactionId: received.interactionId,
      holderTaskId: held?.taskId,
      askingTaskId: received.askingTaskId,
    }
  })
}

function requiredSteer(deps: TaskQuestionVerbDependencies) {
  return deps.steer === undefined
    ? refusal("Asking the Task above is unavailable on this computer.")
    : Effect.succeed(deps.steer)
}

function questionAboveRequestId(input: {
  readonly taskId: string
  readonly attemptId: string
  readonly key: string
}) {
  return durableIdentityDigest("outer.task.question-above.v1", [
    canonicalJson(input),
  ]).pipe(Effect.map((digest) => `question:${digest}`))
}

export function questionMessageOf(input: {
  readonly conversations:
    | Pick<ConversationReaderApi, "taskConversation">
    | undefined
  readonly askingTaskId: string
  readonly interactionId: string
}): Effect.Effect<QuestionMessage | undefined, never, Crypto.Crypto> {
  return Effect.gen(function* () {
    if (input.conversations === undefined) return undefined
    const items = yield* input.conversations
      .taskConversation({ taskId: input.askingTaskId })
      .pipe(Effect.orElseSucceed(() => []))
    for (const item of items.toReversed()) {
      if (item.kind !== "message") continue
      const requestId = yield* questionAboveRequestId({
        taskId: input.askingTaskId,
        attemptId: item.value.attemptId,
        key: item.value.toolCallId,
      })
      if (requestId !== input.interactionId) continue
      return {
        askingTaskId: input.askingTaskId,
        text: item.content?.text ?? "",
        files: item.files.map((file) => ({
          name: file.name,
          mediaType: file.mediaType,
          sha256: file.sha256,
        })),
      }
    }
    return undefined
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning(
        `The message Task ${input.askingTaskId} sent with question ${input.interactionId} could not be read, so the question goes on without it.`,
        { cause },
      ).pipe(Effect.as(undefined)),
    ),
  )
}

function askAbove(input: {
  readonly deps: TaskQuestionVerbDependencies
  readonly invocation: TaskPublishedToolInvocationInput
  readonly question: Question
  readonly parentTaskId: string
}): Effect.Effect<AskedQuestion, Error, Crypto.Crypto> {
  return Effect.gen(function* () {
    const { deps, invocation, question } = input
    if (deps.interactions === undefined)
      return yield* refusal(
        "Asking a question is unavailable on this computer.",
      )
    const attemptId = sourceAttemptOf(invocation)
    const requestId = yield* questionAboveRequestId({
      taskId: invocation.task.taskId,
      attemptId,
      key: toolCallOf(invocation),
    })
    const existing = yield* deps.records.findInteraction({ requestId })
    if (existing !== null)
      return {
        interactionId: existing.id,
        requestTaskId: existing.requestTaskId,
        replayed: true,
        evidenceRefs: [],
      }
    const createdAt = new Date(yield* Clock.currentTimeMillis).toISOString()
    const registered = yield* deps.interactions
      .request({
        requester: "task.question",
        review: false,
        interaction: {
          id: requestId,
          personId: invocation.task.identity.personId,
          kind: "question",
          status: "pending",
          response: null,
          createdAt,
          updatedAt: createdAt,
          payload: {
            addressee: {
              kind: "person",
              principals: [personRef(invocation.task.identity.personId)],
            },
            scope: { taskId: invocation.task.taskId, attemptId },
            presentation: {
              ...(question.title === undefined
                ? {}
                : { title: question.title }),
              message: question.prompt,
              options: questionChoiceOptions(question).map((option) => ({
                id: option.id,
                label: option.label,
                ...(option.description === undefined
                  ? {}
                  : { description: option.description }),
              })),
            },
            [QUESTION_PAYLOAD_KEY]: question,
            [QUESTION_ASK_PAYLOAD_KEY]: {
              to: "parent",
              parentTaskId: input.parentTaskId,
            },
            wait: true,
          },
        },
      })
      .pipe(
        Effect.mapError((cause) =>
          cause instanceof Error ? cause : new Error(messageFromUnknown(cause)),
        ),
      )
    return {
      interactionId: registered.id,
      requestTaskId: registered.requestTaskId,
      replayed: false,
      evidenceRefs: [],
    }
  })
}

function noParent(invocation: TaskPublishedToolInvocationInput) {
  return refusal(
    `no_parent: Task ${invocation.task.taskId} has no Task above it to ask. Ask the person with tools.tasks.sendMessage's question instead; nothing was asked.`,
  )
}

export function askParent(input: {
  readonly deps: TaskQuestionVerbDependencies
  readonly invocation: TaskPublishedToolInvocationInput
  readonly question: Question
  readonly beforeWake?: (requestTaskId: string) => Effect.Effect<void, Error>
}): Effect.Effect<
  AskedQuestion & { readonly takenBy: string | undefined },
  Error,
  Crypto.Crypto
> {
  return Effect.gen(function* () {
    const { deps, invocation } = input
    const parentTaskId = parentTaskIdOf(invocation.task)
    if (parentTaskId === undefined) return yield* noParent(invocation)
    yield* refuseSecretElsewhere(input)
    const steer = yield* requiredSteer(deps)
    const asked = yield* askAbove({
      deps,
      invocation,
      question: input.question,
      parentTaskId,
    })
    const firstHolder = yield* holderOf(deps, asked.requestTaskId)
    if (input.beforeWake !== undefined)
      yield* input.beforeWake(asked.requestTaskId)
    const takenBy = yield* wakeWithQuestion({
      deps,
      steer,
      invocation,
      asked: {
        requestTaskId: asked.requestTaskId,
        interactionId: asked.interactionId,
        askingTaskId: invocation.task.taskId,
        question: input.question,
      },
    })
    yield* moveHold({
      deps,
      requestTaskId: asked.requestTaskId,
      fromTaskId: firstHolder?.taskId,
      takenBy,
      at: new Date(yield* Clock.currentTimeMillis).toISOString(),
    })
    return { ...asked, takenBy }
  })
}

export function passQuestionUp(input: {
  readonly deps: TaskQuestionVerbDependencies
  readonly invocation: TaskPublishedToolInvocationInput
  readonly reference: string
}) {
  return Effect.gen(function* () {
    const { deps, invocation } = input
    const steer = yield* requiredSteer(deps)
    const received = yield* receivedQuestion({
      deps,
      holder: invocation.task,
      reference: input.reference,
    })
    const takenBy = yield* wakeWithQuestion({
      deps,
      steer,
      invocation,
      asked: received,
    })
    yield* moveHold({
      deps,
      requestTaskId: received.requestTaskId,
      fromTaskId: invocation.task.taskId,
      takenBy,
      at: new Date(yield* Clock.currentTimeMillis).toISOString(),
    })
    return { ...received, takenBy }
  })
}

export function askPerson(input: {
  readonly deps: TaskQuestionVerbDependencies
  readonly invocation: TaskPublishedToolInvocationInput
  readonly question: Question
  readonly commitWithRequest?: (
    requestTaskId: string,
  ) => Effect.Effect<void, Error>
}): Effect.Effect<AskedQuestion, Error, Crypto.Crypto> {
  return Effect.gen(function* () {
    const { deps, invocation } = input
    if (deps.questions === undefined)
      return yield* refusal(
        "Asking the person is unavailable on this computer.",
      )
    yield* refuseSecretElsewhere(input)
    return yield* askQuestion(deps.questions, invocation, {
      question: input.question,
      ask: { to: "person" },
      key: toolCallOf(invocation),
      turnId: yield* latestTurnId(deps, invocation.task.taskId),
      ...(input.commitWithRequest === undefined
        ? {}
        : { commitWithRequest: input.commitWithRequest }),
    })
  })
}
