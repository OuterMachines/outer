# `@outer/processor`

The executor contract for Outer harness plugins, with the turn, tool and model-transport helpers executors share. Every executor, whether an agent's harness or the Code Mode program runtime, has the same five operations, and core never asks which kind it is talking to.

The package is not published to a registry. Use it from a checkout of the Outer repository, which is a Bun workspace.

## Quick start

```ts
import { Executor } from "@outer/processor/executor"

export const echoExecutor = Executor.make({
  id: "echo",
  name: "Echo",
  open: async (configuration) => configuration.sessionId,
  turn: async (_session, input) => Executor.settle.succeeded(input.text),
  steer: async () => false,
  interrupt: async () => {},
  close: async () => {},
})
```

A plugin lists its executors in its provider's `processors`, beside a `processor` capability that describes the harness.

## The five operations

- `open(configuration, ports)` starts the harness with its model, system prompt, tools and settings, and returns a session. Rejecting with `ExecutorRefusal` refuses the start, and the Attempt ends as one that could not start.
- `turn(session, input, emit)` sends one turn, streams events through `emit`, and returns the turn's result.
- `steer(session, steer)` offers text to the running turn and returns whether it was taken.
- `interrupt(session)` stops the running turn.
- `close(session)` releases the session.

Tools, model calls, native-tool approval and questions to a person go through `ports`, which check the live Attempt's grant on every call.

An executor may also implement:

- `resume(configuration, ports)` to pick up a session the harness saved. `Executor.harnessSession.save` and `Executor.harnessSession.saved` keep the harness's own session id, and `Executor.cannotResume` builds the refusal when there is none.
- `compact(session)` to shorten the session's history. When a turn rejects with an `ExecutorRefusal` whose code is `context_length_exceeded` or `request_too_large`, the session is compacted, and the turn is taken again if it had not called a tool.
- `llm(input)`, a one-turn session for a program's `llm()` calls.

## Native attachments

A model declares the files it can read in `capabilities.inputModalities`. An executor declares the files it can encode in `messageMediaTypes`. Both lists accept exact MIME types such as `audio/wav` or `application/pdf` and families such as `video/*`. Catalogs can also use `image`, `audio`, `video` and `pdf`. An explicit `["text"]` disables native attachments. Omitting the lists preserves the original image behavior.

The runner supplies a file to the executor when both lists accept it. Use `Executor.messageMedia` for the checked path or to read the bytes. It allows up to 5 MiB per image and 16 MiB total for other files per message. The Task keeps the original files by path even when native delivery is unavailable.

## Defining tools

`tool()` makes a typed tool from an Effect schema. The input is decoded with the schema before `execute()` runs.

```ts
import { tool } from "@outer/processor"
import { Schema } from "effect"

const echo = tool({
  name: "echo",
  description: "Echo the input text",
  effects: "read_only",
  schema: Schema.Struct({
    text: Schema.NonEmptyString,
    count: Schema.Number,
  }),
  async execute(args) {
    return args.text.repeat(args.count)
  },
})
```

`effects` is `read_only` or `mutating`. Plugin preparation, and loading a plugin from its source folder, refuse a tool that has the name of one of Outer's own tools: `create_task`, `update_task`, `task_files`, `search_tasks`, `read_task`, `search_history`, `query_history`, `send_message`, `react`, `request_location`, `draft_config`, `raise`, `places`, `models` or `spaces`.

## Helpers

- `Executor.is(value)`: type guard for a definition made by `Executor.make`.
- `Executor.settle.succeeded`, `failed`, `failedTransiently` and `canceled`: build a turn's result.
- `Executor.modelOf(configuration)`: the session's model, or a refusal when it was opened without one.
- `Executor.turn`: stream state, session event processor and programmatic emitter for translating native harness events into transcript events.

## Entrypoints

| Entrypoint | Contents |
| --- | --- |
| `@outer/processor` | `tool`, turn result and stream event types, tool preflight helpers, and model-transport helpers. |
| `@outer/processor/executor` | `Executor`, `ExecutorRefusal`, and the executor configuration, ports and turn types. |
| `@outer/processor/tool` | The `tool` factory. |
| `@outer/processor/harness-runtime` | Runtime-pack, local HTTP, native-tool and model-transport ports used by executors. |
| `@outer/processor/model-transport` | The model-transport schemas and types. |
| `@outer/processor/turn` | The turn helpers `Executor.turn` wraps. |
| `@outer/processor/program-settle-rule` | `makeProgramSettleRule`, which keeps a turn from settling while a program it started with `program_run` is still running. |
| `@outer/processor/runtime` | `isToolPackageDefinition`. |

## Related packages

- `capabilities/plugins/claude`, `codex`, `cursor`, `opencode` and `pi` implement their harnesses as executors with this contract. `capabilities/plugins/code-mode` runs programs with one, and `capabilities/plugins/openai` runs voice calls with one.
