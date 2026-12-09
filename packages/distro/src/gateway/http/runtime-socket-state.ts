import type { UserRuntimeStateSnapshot } from "@outer/gate"
import type { RuntimeEventEnvelope } from "@outer/gate/contracts/event-bus"
import {
  RUNTIME_EVENT_COMPUTER_SETUP_CHANGED,
  RUNTIME_EVENT_NETWORK_OPTIONS_CHANGED,
  RUNTIME_EVENT_RECORDS_CHANGED,
  RUNTIME_EVENT_PLUGIN_DOWNLOADS_CHANGED,
} from "@outer/gate/contracts/runtime-rpc"
import { Schema } from "effect"

type RuntimeSocketEvent = {
  readonly type?: string
  readonly personId?: string
  readonly spaceId?: string
  readonly threadId?: string
  readonly properties?: RuntimeEventEnvelope["properties"]
}

const isString = Schema.is(Schema.String)

export function runtimeTokenMatchesCurrentRuntime(input: {
  readonly tokenRuntimeInstanceId?: string | null
  readonly currentRuntime?: UserRuntimeStateSnapshot | null
}): boolean {
  const tokenRuntimeInstanceId = input.tokenRuntimeInstanceId?.trim()
  const currentRuntimeInstanceId =
    input.currentRuntime?.runtimeInstanceId?.trim()
  if (
    input.currentRuntime?.lifecycleState === "stopped" ||
    input.currentRuntime?.lifecycleState === "error"
  ) {
    return false
  }
  return Boolean(
    tokenRuntimeInstanceId &&
    currentRuntimeInstanceId &&
    tokenRuntimeInstanceId === currentRuntimeInstanceId,
  )
}

export function runtimeSocketEventIsUserNotice(input: {
  readonly event: RuntimeSocketEvent
  readonly personId: string
}) {
  if (input.event.personId !== input.personId) return false
  return (
    input.event.type === "runtime.configuration.updated" ||
    input.event.type === RUNTIME_EVENT_PLUGIN_DOWNLOADS_CHANGED ||
    input.event.type === RUNTIME_EVENT_COMPUTER_SETUP_CHANGED ||
    input.event.type === RUNTIME_EVENT_NETWORK_OPTIONS_CHANGED ||
    (input.event.type === RUNTIME_EVENT_RECORDS_CHANGED &&
      input.event.spaceId === undefined) ||
    input.event.type === "fleet.computer_added" ||
    input.event.type === "fleet.computer_removed" ||
    input.event.type === "runtime.app_event.claimed"
  )
}

export function runtimeSocketShouldDeliverEvent(input: {
  readonly event: RuntimeSocketEvent
  readonly personId: string
  readonly watchedSpaceIds: ReadonlySet<string>
}) {
  if (runtimeSocketEventIsUserNotice(input)) return true

  const eventSpaceId = runtimeSocketEventStringProperty(input.event, "spaceId")
  return (
    input.event.personId === input.personId &&
    eventSpaceId !== null &&
    input.watchedSpaceIds.has(eventSpaceId)
  )
}

export function runtimeSocketEventStringProperty(
  event: RuntimeSocketEvent,
  property: string,
): string | null {
  const topLevel =
    property === "spaceId"
      ? event.spaceId
      : property === "threadId"
        ? event.threadId
        : undefined
  if (topLevel?.trim()) {
    return topLevel.trim()
  }

  const properties = event.properties
  const value = properties?.[property]
  return isString(value) && value.trim() ? value.trim() : null
}

export function runtimeSocketEventIsLifecycle(input: {
  readonly event: RuntimeSocketEvent
  readonly personId: string
}) {
  return (
    input.event.personId === input.personId &&
    Boolean(input.event.type?.startsWith("runtime.user_runtime."))
  )
}

export function runtimeSocketEventEndsRuntime(input: {
  readonly event: RuntimeSocketEvent
  readonly runtimeInstanceId: string | null
}) {
  const lifecycleState = runtimeSocketEventStringProperty(
    input.event,
    "lifecycleState",
  )
  return (
    (lifecycleState === "stopped" || lifecycleState === "error") &&
    Boolean(input.runtimeInstanceId) &&
    runtimeSocketEventStringProperty(input.event, "runtimeInstanceId") ===
      input.runtimeInstanceId
  )
}

type RuntimeSocketRuntimeChange = "keep" | "rebind" | "close"

export function runtimeSocketRuntimeChange(input: {
  readonly activeRuntime: UserRuntimeStateSnapshot | null
  readonly runtimeInstanceId: string | null
  readonly socketClientKind: string | null
}): RuntimeSocketRuntimeChange {
  const active = input.activeRuntime
  if (
    !active ||
    active.lifecycleState === "stopped" ||
    active.lifecycleState === "error"
  )
    return "close"
  if (
    !active.runtimeInstanceId ||
    active.runtimeInstanceId === input.runtimeInstanceId
  )
    return "keep"
  if (input.socketClientKind === "runtime") return "close"
  return active.ready ? "rebind" : "keep"
}

export function hostRuntimeSocketCanUseActiveRuntime(input: {
  readonly activeRuntime?: UserRuntimeStateSnapshot | null
  readonly runtimeInstanceId?: string | null
  readonly socketConnectionId: string
}) {
  if (!input.activeRuntime) return false
  if (
    input.activeRuntime.lifecycleState === "stopped" ||
    input.activeRuntime.lifecycleState === "error"
  ) {
    return false
  }
  if (
    !input.runtimeInstanceId ||
    input.activeRuntime.runtimeInstanceId !== input.runtimeInstanceId
  ) {
    return false
  }
  return input.activeRuntime.socketConnectionId === input.socketConnectionId
}
