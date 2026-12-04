import { RequestLocationInputSchema } from "@outer/gate/contracts/message-send"
import { Effect, Schema } from "effect"
import type { TaskPublishedToolInvocationInput } from "#outer/runtime/services/task-callable-invocation"
import {
  sendMessage,
  type MessageSendDependencies,
} from "#outer/task/composition/message-send"

export function requestLocation(
  deps: MessageSendDependencies,
  invocation: TaskPublishedToolInvocationInput,
) {
  return Schema.decodeUnknownEffect(RequestLocationInputSchema)(
    invocation.arguments,
    { onExcessProperty: "error" },
  ).pipe(
    Effect.flatMap((args) =>
      sendMessage(
        deps,
        {
          ...invocation,
          arguments: {
            text: args.prompt,
            ...(args.channel === undefined ? {} : { to: args.channel }),
            question: {
              prompt: args.prompt,
              fields: [
                { kind: "location", id: "location", label: "Current location" },
              ],
            },
          },
        },
        "request_location",
      ),
    ),
  )
}
