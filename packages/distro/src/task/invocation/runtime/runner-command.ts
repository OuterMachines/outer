import type { RunnerHostCallableInvokeResult } from "@outer/services/sandbox"
import { Option, Schema } from "effect"

const CreatedSchema = Schema.Struct({
  created: Schema.NonEmptyArray(Schema.Struct({ taskId: Schema.String })),
})
const decodeCreated = Schema.decodeUnknownOption(CreatedSchema)
const decodeJson = Schema.decodeUnknownOption(Schema.Json)

function createdIn(value: Schema.Json): string | undefined {
  const created = decodeCreated(value)
  if (Option.isSome(created)) return created.value.created[0].taskId
  if (value === null || typeof value !== "object") return undefined
  for (const nested of Array.isArray(value) ? value : Object.values(value)) {
    const found = createdIn(nested)
    if (found !== undefined) return found
  }
  return undefined
}

export function createdTaskIdOf(answer: RunnerHostCallableInvokeResult) {
  return Option.match(decodeJson(answer.result), {
    onNone: () => undefined,
    onSome: createdIn,
  })
}

export function toolFailureOf(answer: RunnerHostCallableInvokeResult) {
  return (
    answer.error?.message ?? "Outer could not make the command its own Task."
  )
}

export function commandChildNode(input: {
  readonly toolCallId: string
  readonly placeId: string
  readonly command: string
  readonly title: string
  readonly adoptionKey?: string | undefined
}) {
  return {
    key: `command:${input.toolCallId}`,
    nodes: [
      {
        key: input.adoptionKey ?? "command",
        title: input.title,
        goal: {
          statement: input.title,
          details:
            input.title === input.command
              ? null
              : `The command:\n${input.command}`,
        },
        place: `${input.placeId}:parent`,
        executor: { kind: "program", language: "shell", source: input.command },
      },
    ],
  }
}
