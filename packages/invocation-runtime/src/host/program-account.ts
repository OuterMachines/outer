import { Data, Schema } from "effect"
import {
  getExecutionSurfaceToolInputJsonSchema,
  type ProgramPlaceHost,
  type ToolDispatchSource,
  type ToolDispatchInvocation,
  type ToolExecutionCatalogEntry,
} from "@outer/services/execution-surface/runtime"
import type { ToolCallHook } from "#runner-host/tool-call-hooks"

const marker = Schema.is(
  Schema.Struct({
    kind: Schema.Literal("outer.account.v1"),
    alias: Schema.NonEmptyString,
  }),
)
const explicit = Schema.is(
  Schema.Struct({
    properties: Schema.Struct({
      accountId: Schema.Struct({ type: Schema.Literal("string") }),
    }),
  }),
)
const implicit = Schema.is(
  Schema.Struct({
    type: Schema.Literal("object"),
    properties: Schema.Record(Schema.String, Schema.Unknown),
  }),
)
const denied = {
  kind: "refused" as const,
  message:
    "tool_refused: This provider cannot use that account. Choose the account selected for this Space.",
}

export class ProgramAccountDenied extends Data.TaggedError(
  "ProgramAccountDenied",
) {
  override readonly message = denied.message
}

export function accountCall(input: {
  readonly entry: ToolExecutionCatalogEntry
  readonly placeHost: ProgramPlaceHost
  readonly source: ToolDispatchSource
  readonly args: NonNullable<ToolDispatchInvocation["args"]>
  readonly callId: string
  readonly signal: AbortSignal | undefined
  readonly hook: ToolCallHook
}) {
  const { args, placeHost, signal, callId, source } = input
  const selected = args.account ?? args.accountId
  const executionId = source.programExecutionId
  const callableAddress = input.entry.descriptor.callableAddress
  if (
    !marker(selected) ||
    !executionId ||
    !callableAddress ||
    !signal ||
    !placeHost.selectAccount ||
    !source.metadata ||
    source.metadata.accountAlias !== selected.alias ||
    source.kind !== "tool_program" ||
    (args.account !== undefined && args.accountId !== undefined)
  )
    throw new ProgramAccountDenied()
  const field = args.account === undefined ? "accountId" : "account"
  const other = field === "account" ? "accountId" : "account"
  const schema = getExecutionSurfaceToolInputJsonSchema(input.entry.tool)
  let admitted = false
  const hook: ToolCallHook = async (request) => {
    if (request.phase === "after") {
      const { accountId: _, ...ordinary } = request.call.input
      return input.hook({
        ...request,
        call: { ...request.call, input: { ...ordinary, [field]: selected } },
      })
    }
    const answer = await input.hook(request)
    if (answer.kind !== "changed" && answer.kind !== "unchanged") return answer
    const next = answer.kind === "changed" ? answer.input : request.call.input
    const value = next[field]
    if (
      !marker(value) ||
      value.alias !== selected.alias ||
      next[other] !== undefined ||
      request.call.toolCallId !== callId ||
      !placeHost.selectAccount
    )
      return denied
    const choice = await placeHost.selectAccount(
      { accountAlias: selected.alias, callableAddress },
      { callId, executionId, signal },
    )
    const afterHookFields =
      answer.afterHooksRequired === undefined
        ? { afterHooks: answer.afterHooks }
        : {
            afterHooks: answer.afterHooks,
            afterHooksRequired: answer.afterHooksRequired,
          }
    const { accountId: _, account: __, ...params } = next
    if (choice.kind === "selected_space_account") {
      if (!implicit(schema) || "accountId" in schema.properties) return denied
    } else {
      if (!explicit(schema)) return denied
      admitted = true
      return {
        kind: "changed",
        input: { ...params, accountId: choice.accountId },
        ...afterHookFields,
      }
    }
    admitted = true
    return { kind: "changed", input: params, ...afterHookFields }
  }
  return { hook, confirmed: () => admitted }
}
