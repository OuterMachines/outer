import type { Question } from "@outer/gate/contracts/question"
import { Effect } from "effect"

type Placed = {
  readonly taskId: string
  readonly rootRef: { readonly taskId: string }
  readonly lineage?:
    | ReadonlyArray<{
        readonly relation: string
        readonly rootRef: { readonly taskId: string }
        readonly taskRef: { readonly kind: string; readonly taskId?: string }
      }>
    | undefined
}
type Taker = Placed & {
  readonly executor?: { readonly kind: string } | undefined
  readonly settlement?: { readonly lifecycle?: string } | null | undefined
}

export function takesQuestionTurn(
  task: Pick<Taker, "executor" | "settlement">,
) {
  return (
    (task.executor === undefined || task.executor.kind === "agent") &&
    task.settlement?.lifecycle !== "terminal"
  )
}

export function questionTakerAbove<T extends Taker, E, R>(input: {
  readonly task: Placed
  readonly taskOf: (taskId: string) => Effect.Effect<T | undefined, E, R>
  readonly except?: ReadonlySet<string>
}): Effect.Effect<T | undefined, E, R> {
  return Effect.gen(function* () {
    const seen = new Set<string>([input.task.taskId])
    let current: Placed | undefined = input.task
    while (current !== undefined) {
      const parentId = parentTaskIdOf(current)
      if (parentId === undefined || seen.has(parentId)) return undefined
      seen.add(parentId)
      const parent: T | undefined = yield* input.taskOf(parentId)
      if (
        parent !== undefined &&
        takesQuestionTurn(parent) &&
        input.except?.has(parentId) !== true
      )
        return parent
      current = parent
    }
    return undefined
  })
}

export function parentTaskIdOf(task: Placed): string | undefined {
  const parent = (task.lineage ?? []).find(
    (edge) =>
      edge.relation === "parent" &&
      edge.taskRef.kind === "task" &&
      edge.rootRef.taskId === task.rootRef.taskId,
  )
  return parent?.taskRef.kind === "task" ? parent.taskRef.taskId : undefined
}

export function taskIsAbove<E, R>(input: {
  readonly above: string
  readonly task: Placed
  readonly parentOf: (taskId: string) => Effect.Effect<Placed | undefined, E, R>
}): Effect.Effect<boolean, E, R> {
  return Effect.gen(function* () {
    const seen = new Set<string>([input.task.taskId])
    let current: Placed | undefined = input.task
    while (current !== undefined) {
      const parentId = parentTaskIdOf(current)
      if (parentId === undefined || seen.has(parentId)) return false
      if (parentId === input.above) return true
      seen.add(parentId)
      current = yield* input.parentOf(parentId)
    }
    return false
  })
}

export function questionCommandKey(requestTaskId: string) {
  return `question:${requestTaskId}`
}

function fieldLine(field: Question["fields"][number]) {
  const optional = field.optional === true ? ", optional" : ""
  switch (field.kind) {
    case "choice":
      return `- ${field.id} (choice, ${field.multiple === true ? "pick one or several" : "pick one"}${optional}) ${field.label}: ${field.options.map((option) => `${option.id} (${option.label})`).join(", ")}`
    case "text":
      return `- ${field.id} (text${optional}) ${field.label}`
    case "secret":
      return `- ${field.id} (secret saved as ${field.name}${optional}) ${field.label}: only a person answers it, by saving the secret; pass the question up`
    case "file":
      return `- ${field.id} (file${optional}) ${field.label}: only a person answers it, by attaching a file; pass the question up`
    case "location":
      return `- ${field.id} (location${optional}) ${field.label}: only a person answers it; pass the question up`
    case "config":
      return `- ${field.id} (drafted change${optional}) ${field.label}: only a person answers it, by submitting the form; pass the question up`
  }
  return field satisfies never
}

export type QuestionMessage = {
  readonly askingTaskId: string
  readonly text: string
  readonly files: ReadonlyArray<{
    readonly name: string
    readonly mediaType: string
    readonly sha256: string
  }>
}

function questionMessageLines(message: QuestionMessage | undefined) {
  if (message === undefined) return []
  const said = message.text.trim()
  const files = message.files
    .map(
      (file) =>
        `${file.name} (${file.mediaType}) as ${JSON.stringify({ task: message.askingTaskId, file: file.sha256 })}`,
    )
    .join("; ")
  return [
    ...(said === ""
      ? []
      : [
          "Its message with the question said:",
          ...said.split("\n").map((line) => `> ${line}`),
        ]),
    ...(files === ""
      ? []
      : [
          `Its message with the question carries files the person sees only if you attach them to your own tools.tasks.sendMessage files when you pass the question on (embed them inline in text with ![caption](attachment:<filename>), :::compare[Title], or ![name](artifact:<filename>) so the update and passed-on card render together as one composed card): ${files}.`,
        ]),
  ]
}

export function questionTurnText(input: {
  readonly asking: string
  readonly requestTaskId: string
  readonly question: Question
  readonly message?: QuestionMessage | undefined
}) {
  return [
    `A Task, "${input.asking}", asks you a question and waits for the answer.`,
    ...(input.question.title === undefined ? [] : [input.question.title]),
    input.question.prompt,
    "Fields:",
    ...input.question.fields.map(fieldLine),
    ...questionMessageLines(input.message),
    `Answer it yourself only if you know the answer: tools.tasks.update with action "settle", taskId "${input.requestTaskId}" and answer {"values": {<field id>: <value>}}, where a choice's value is a list of its option ids and a text's value is a string.`,
    `Otherwise pass it on unchanged, by reference, never retyped: with tools.tasks.create, question {"passOn": "${input.requestTaskId}"}, it goes up to the Task above you; with no Task above you, show it to the person with tools.tasks.sendMessage, question {"passOn": "${input.requestTaskId}"} and your context (with any attached files embedded inline in text; the passed-on card docks at the bottom of your message). The person sees it only once you show it.`,
    "If you end your turn without answering it or passing it on, it goes on as it is, unless a question of your own to the person is open: then it waits for that answer, so one question of yours may cover several. Either way the answer goes straight to the Task that asked: you are told when it is answered and do not relay it.",
  ].join("\n")
}

export function questionAnsweredText(input: {
  readonly question: Question | undefined
  readonly outcome: string
}) {
  const asked = input.question?.title ?? input.question?.prompt
  return `The question you passed on${asked === undefined ? "" : ` ("${asked}")`} is ${input.outcome === "answered" ? "answered" : input.outcome.replaceAll("_", " ")}: its answer went straight to the Task that asked. Nothing is needed from you.`
}
