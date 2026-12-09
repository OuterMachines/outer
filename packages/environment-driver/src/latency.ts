import { Effect } from "effect"
import type { ScriptedModelArrival } from "#environment-driver/model-server"
import type { SentCommands } from "#environment-driver/sent-commands"

function times(count: number) {
  return count === 1 ? "once" : `${count} times`
}

function dropped(count: number, kind: string) {
  return count === 0 ? "" : ` ${count} older ${kind} are no longer listed.`
}

export function commandToModelLatency(input: {
  readonly correlationId: string
  readonly requestId: string
  readonly commands: SentCommands
  readonly arrivals: ReadonlyArray<ScriptedModelArrival>
  readonly arrivalsForgotten: number
}) {
  return Effect.sync(() => {
    const commands = input.commands.named(input.correlationId)
    const requests = input.arrivals.filter(
      (request) => request.requestId === input.requestId,
    )
    const command = commands[0]
    const request = requests[0]
    if (commands.length !== 1 || command === undefined)
      return {
        status: "unavailable",
        reason: `A task.create or task.turn with the correlation id ${input.correlationId} was sent ${times(commands.length)}; one is needed.${dropped(input.commands.forgotten(), "commands")}`,
      }
    if (request === undefined)
      return {
        status: "unavailable",
        reason: `The scripted model server lists no request ${input.requestId}.${dropped(input.arrivalsForgotten, "requests")}`,
      }
    const commandAt = Date.parse(command.at)
    const elapsedMs = request.receivedAt - commandAt
    if (!Number.isFinite(elapsedMs) || elapsedMs < 0)
      return {
        status: "unavailable",
        reason:
          "The selected arrival precedes the command or its clock value is invalid.",
      }
    return {
      status: "observed",
      boundary: "driver_command_to_scripted_model_arrival",
      correlation: "explicit_caller_selection",
      clock: "same_host_wall_clock",
      elapsedMs,
      command: {
        correlationId: input.correlationId,
        ordinal: command.ordinal,
        at: command.at,
      },
      model: {
        requestId: request.requestId,
        receivedAt: new Date(request.receivedAt).toISOString(),
      },
      internalHarnessStartup: {
        status: "unavailable",
        reason: "No execution instrumentation was added.",
      },
    }
  })
}
