import { RequestLocationInputSchema } from "@outer/gate/contracts/message-send"
import { OuterTaskToolNames } from "@outer/gate/contracts/task-tools"
import { Effect } from "effect"
import type { TaskPublishedToolInvocationInput } from "#outer/runtime/services/task-callable-invocation"
import {
  sendMessage,
  type MessageSendDependencies,
} from "#outer/task/composition/message-send"
import {
  explainedSchemaRefusal,
  strictDecode,
} from "#outer/task/composition/schema-refusal"

export function requestLocation(
  deps: MessageSendDependencies,
  invocation: TaskPublishedToolInvocationInput,
) {
  return strictDecode(RequestLocationInputSchema)(invocation.arguments).pipe(
    Effect.mapError(
      explainedSchemaRefusal(
        OuterTaskToolNames.requestLocation,
        invocation.arguments,
      ),
    ),
    Effect.flatMap((args) =>
      sendMessage(deps, {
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
      }),
    ),
  )
}
