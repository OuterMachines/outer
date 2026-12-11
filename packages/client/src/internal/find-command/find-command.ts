import { Action, Command } from "@outer/constellation"
import { openFind } from "@outer/ui-react"
import { Effect, Schema } from "effect"

export const FindOpenAction = Action.define({
  id: "find.open",
  input: Schema.Struct({ version: Schema.Literal(1) }),
  success: Schema.Struct({ version: Schema.Literal(1) }),
  failure: Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("find-open-failure"),
    redacted: Schema.Literal(true),
  }),
  requires: [],
  concurrency: { policy: "replace" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: () => ({ label: "Find could not be opened." }),
  },
  run: () =>
    Effect.sync(() => openFind()).pipe(Effect.as({ version: 1 as const })),
})

export const FindOpenCommand = Command.define({
  id: "find.open",
  action: FindOpenAction,
})
