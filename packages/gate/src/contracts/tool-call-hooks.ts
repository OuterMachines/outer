import { Option, Schema } from "effect"
import {
  type GatewayJsonObject,
  GatewayJsonObjectSchema,
  type GatewayJsonValue,
  GatewayJsonValueSchema,
} from "@outer/gate/contracts/common"

export const TOOL_CALL_BEFORE_EVENT = "outer.tool_call.before" as const
export const TOOL_CALL_AFTER_EVENT = "outer.tool_call.after" as const

export const ToolCallHookPhaseSchema = Schema.Literals(["before", "after"])
export type ToolCallHookPhase = Schema.Schema.Type<
  typeof ToolCallHookPhaseSchema
>

const Text = Schema.Trim.check(Schema.isMinLength(1))

export const HookedToolCallSchema = Schema.Struct({
  toolName: Text,
  toolCallId: Schema.NullOr(Text),
  input: GatewayJsonObjectSchema,
}).annotate({
  identifier: "HookedToolCall",
  description:
    "A tool call as the harness made it, before any secret is filled in: the tool's name, the harness's call id when it gave one, and the call's input.",
})
export type HookedToolCall = Schema.Schema.Type<typeof HookedToolCallSchema>

export const HookedToolResultSchema = Schema.Struct({
  ...HookedToolCallSchema.fields,
  result: GatewayJsonValueSchema,
}).annotate({
  identifier: "HookedToolResult",
  description:
    "A tool call that ran, with the input it ran with and the result it returned.",
})
export type HookedToolResult = Schema.Schema.Type<typeof HookedToolResultSchema>

export const ToolCallBeforeAnswerSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("unchanged") }),
  Schema.Struct({
    kind: Schema.Literal("changed"),
    input: GatewayJsonObjectSchema,
  }),
  Schema.Struct({ kind: Schema.Literal("refused"), reason: Text }),
]).annotate({
  identifier: "ToolCallBeforeAnswer",
  description:
    "What a plugin's before hook does with a tool call: leaves it unchanged, changes its input, or refuses it with a reason.",
})
export type ToolCallBeforeAnswer = Schema.Schema.Type<
  typeof ToolCallBeforeAnswerSchema
>

export const ToolCallAfterAnswerSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("unchanged") }),
  Schema.Struct({
    kind: Schema.Literal("changed"),
    result: GatewayJsonValueSchema,
  }),
]).annotate({
  identifier: "ToolCallAfterAnswer",
  description:
    "What a plugin's after hook does with a tool call's result: leaves it unchanged or changes it.",
})
export type ToolCallAfterAnswer = Schema.Schema.Type<
  typeof ToolCallAfterAnswerSchema
>

const JsonObjectText = Schema.fromJsonString(GatewayJsonObjectSchema)
const JsonText = Schema.fromJsonString(GatewayJsonValueSchema)

export function hookJsonOf(
  value: Schema.Schema.Type<typeof Schema.Unknown>,
): Option.Option<GatewayJsonValue> {
  return Option.flatMap(
    Option.liftThrowable(JSON.stringify)(value ?? null),
    Schema.decodeUnknownOption(JsonText),
  )
}

export function hookInputOf(
  value: Schema.Schema.Type<typeof Schema.Unknown>,
): GatewayJsonObject {
  return Option.getOrElse(
    Option.flatMap(
      Option.liftThrowable(JSON.stringify)(value ?? {}),
      Schema.decodeUnknownOption(JsonObjectText),
    ),
    () => ({}),
  )
}
