import type { RuntimeEventEnvelope } from "@outer/gate"
import type {
  RuntimeEventPayload,
  RuntimeEventType,
} from "@outer/gate/contracts/runtime-event-payloads"

export function createRuntimeEvent<const Type extends RuntimeEventType>(input: {
  readonly personId: string
  readonly tenantId?: string | null
  readonly type: Type
  readonly source: string
  readonly eventId?: string
  readonly occurredAt?: string
  readonly requestId?: string
  readonly runId?: string
  readonly spaceId?: string
  readonly threadId?: string
  readonly chatJid?: string
  readonly connectionId?: string
  readonly properties: RuntimeEventPayload<Type>
}): RuntimeEventEnvelope {
  let event: RuntimeEventEnvelope = {
    eventId: input.eventId ?? `event:${crypto.randomUUID()}`,
    occurredAt: input.occurredAt ?? new Date().toISOString(),
    type: input.type,
    personId: input.personId,
    source: input.source,
    requestId: input.requestId ?? `req:${crypto.randomUUID()}`,
    properties: input.properties,
  }
  if (input.tenantId !== undefined)
    event = { ...event, tenantId: input.tenantId }
  if (input.runId) event = { ...event, runId: input.runId }
  if (input.spaceId) event = { ...event, spaceId: input.spaceId }
  if (input.threadId) event = { ...event, threadId: input.threadId }
  if (input.chatJid) event = { ...event, chatJid: input.chatJid }
  if (input.connectionId) event = { ...event, connectionId: input.connectionId }
  return event
}
