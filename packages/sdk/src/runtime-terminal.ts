import { RuntimeRunTerminalEventSchema } from "@outer/gate/contracts"
import { Option, Predicate, Schema } from "effect"
import type {
  SdkBoundaryRecord,
  SdkBoundaryValue,
} from "./gate/boundary-values.js"
import type { GatewayRuntimeEvent } from "./gate/runtime-socket.js"

const UnknownRecord = Schema.Record(Schema.String, Schema.Unknown)
const AppTerminalRuntimeEventSchema = Schema.StructWithRest(
  Schema.Struct({
    type: Schema.Literals([
      "runtime.app_event.completed",
      "runtime.app_event.failed",
    ]),
    properties: UnknownRecord,
  }),
  [UnknownRecord],
)

export type OuterRuntimeTerminalInterruptedReason = "aborted"

export type OuterRuntimeTerminalFailureReason = "error" | "unknown"

export type OuterRuntimeTerminalResult =
  | { readonly type: "completed" }
  | {
      readonly type: "interrupted"
      readonly reason: OuterRuntimeTerminalInterruptedReason
    }
  | {
      readonly type: "failed"
      readonly reason: OuterRuntimeTerminalFailureReason
      readonly message: string
      readonly rawMessage?: string
    }

export type OuterRuntimeTerminalEvent = GatewayRuntimeEvent & {
  readonly type:
    | "runtime.app_event.completed"
    | "runtime.app_event.failed"
    | "runtime.invocation.finished"
    | "runtime.invocation.failed"
}

const decodeTerminalRuntimeEvent = Schema.decodeUnknownOption(
  AppTerminalRuntimeEventSchema,
)
const decodeRunTerminalRuntimeEvent = Schema.decodeUnknownSync(
  RuntimeRunTerminalEventSchema,
)

function record(input: SdkBoundaryValue): SdkBoundaryRecord {
  return Predicate.isObject(input) ? input : {}
}

function stringField(input: SdkBoundaryRecord, key: string): string | null {
  const value = input[key]
  return typeof value === "string" && value.trim() ? value.trim() : null
}

function statusField(status: string): OuterRuntimeTerminalFailureReason {
  if (status === "error") return "error"
  return "unknown"
}

function failedResult(
  reason: OuterRuntimeTerminalFailureReason,
  rawMessage: string | null,
  fallbackMessage: string,
): OuterRuntimeTerminalResult {
  return {
    type: "failed",
    reason,
    message: rawMessage || fallbackMessage,
    ...(rawMessage ? { rawMessage } : undefined),
  }
}

export function classifyRuntimeTerminalEvent(
  event: GatewayRuntimeEvent | OuterRuntimeTerminalEvent | undefined,
): OuterRuntimeTerminalResult | null {
  if (
    event?.type === "runtime.invocation.finished" ||
    event?.type === "runtime.invocation.failed"
  ) {
    const terminal = decodeRunTerminalRuntimeEvent(event)
    const rawMessage =
      terminal.properties.error ?? terminal.properties.reason ?? null
    if (terminal.properties.status === "aborted") {
      return {
        type: "interrupted",
        reason: "aborted",
      }
    }

    if (terminal.properties.status === "ok") {
      return { type: "completed" }
    }

    const reason = statusField(terminal.properties.status)
    if (reason === "error") {
      return failedResult(reason, rawMessage, "Run failed.")
    }
    return rawMessage ? failedResult("unknown", rawMessage, rawMessage) : null
  }

  const terminal = decodeTerminalRuntimeEvent(event)
  if (Option.isNone(terminal)) return null

  const properties = record(terminal.value.properties)
  const rawMessage = stringField(properties, "error")
  if (terminal.value.type === "runtime.app_event.completed")
    return { type: "completed" }

  if (terminal.value.type === "runtime.app_event.failed") {
    if (stringField(properties, "status") === "aborted") {
      return { type: "interrupted", reason: "aborted" }
    }
    return rawMessage
      ? failedResult("error", rawMessage, "Run failed.")
      : failedResult("unknown", null, "Run failed.")
  }
  return null
}
