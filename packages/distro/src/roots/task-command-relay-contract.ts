import {
  type TaskCommandSender,
  RelayedCommandSchema,
  type RelayedCommand,
} from "@outer/gate/contracts/journal-command-kinds"
import type { TaskVerbCommand } from "@outer/gate/contracts/task-commands"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Effect, Schema } from "effect"
import { durableIdentityDigest } from "#outer/crypto/hash"

export function isTaskVerbCommand(
  command: RelayedCommand,
): command is TaskVerbCommand {
  return (
    command.kind === "task.turn" ||
    command.kind === "task.stop" ||
    command.kind === "task.cancel" ||
    command.kind === "task.settle"
  )
}

export function taskCommandSeatTaskId(command: RelayedCommand) {
  if (isTaskVerbCommand(command)) return command.taskId
  if (
    command.kind === "admit" ||
    command.kind === "rename" ||
    command.kind === "update_viewer"
  )
    return null
  return command.rootId
}

export function taskCommandRelayId(input: {
  readonly rootId: string
  readonly sentBy: TaskCommandSender
  readonly command: RelayedCommand
}) {
  return Schema.encodeEffect(RelayedCommandSchema)(input.command).pipe(
    Effect.flatMap((command) =>
      durableIdentityDigest("outer.task-command-relay.v1", [
        canonicalJson({
          rootId: input.rootId,
          sentBy: input.sentBy,
          command,
        }),
      ]),
    ),
    Effect.map((digest) => `task-command:sha256:${digest}`),
  )
}
