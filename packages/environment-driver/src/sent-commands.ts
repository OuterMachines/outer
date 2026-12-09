import { Option, Schema } from "effect"
import type { Observation } from "#environment-driver/contracts"

const COMMANDS_KEPT = 10_000

const decodeSentCommand = Schema.decodeUnknownOption(
  Schema.Struct({
    operation: Schema.Literal("api.invoke"),
    input: Schema.Struct({
      correlationId: Schema.String,
      operationId: Schema.Literals(["task.create", "task.turn"]),
    }),
  }),
)

type SentCommand = {
  readonly correlationId: string
  readonly ordinal: number
  readonly at: string
}

export type SentCommands = ReturnType<typeof makeSentCommands>

export function makeSentCommands() {
  const kept: Array<SentCommand> = []
  let forgotten = 0
  return {
    note: (
      event: Pick<Observation, "ordinal" | "at" | "kind">,
      value: Schema.Json,
    ) => {
      if (event.kind !== "operation_requested") return
      const sent = decodeSentCommand(value)
      if (Option.isNone(sent)) return
      kept.push({
        correlationId: sent.value.input.correlationId,
        ordinal: event.ordinal,
        at: event.at,
      })
      if (kept.length <= COMMANDS_KEPT) return
      kept.shift()
      forgotten += 1
    },
    named: (correlationId: string): ReadonlyArray<SentCommand> =>
      kept.filter((command) => command.correlationId === correlationId),
    forgotten: () => forgotten,
  }
}
