import { Schema } from "effect"
import {
  type Conversation,
  ConversationMatchSchema,
  matchesConversation,
} from "#scripted-model/script"

export const CacheControlSchema = Schema.Struct({
  enabled: Schema.Boolean,
  scope: Schema.optional(Schema.NonEmptyString.check(Schema.isMaxLength(128))),
  match: Schema.optional(ConversationMatchSchema),
})

const SectionSchema = Schema.Struct({
  bytes: Schema.Number,
  previousBytes: Schema.Number,
  identical: Schema.Boolean,
})
const SectionNameSchema = Schema.Literals(["tools", "system", "messages"])
export const CacheReuseSchema = Schema.Struct({
  status: Schema.Literals(["cold", "compared", "too_large"]),
  scope: Schema.String,
  coverage: Schema.Literals(["provider-prompt", "cursor-history"]),
  previousRequestId: Schema.NullOr(Schema.String),
  conversationId: Schema.NullOr(Schema.String),
  previousConversationId: Schema.NullOr(Schema.String),
  sameConversation: Schema.NullOr(Schema.Boolean),
  bytes: Schema.Number,
  previousBytes: Schema.Number,
  reusedBytes: Schema.Number,
  estimate: Schema.Struct({ input: Schema.Number, read: Schema.Number }),
  reusedPreviousFraction: Schema.Number,
  reusedCurrentFraction: Schema.Number,
  completePrevious: Schema.Boolean,
  firstDifference: Schema.NullOr(
    Schema.Struct({
      section: SectionNameSchema,
      index: Schema.Number,
      offset: Schema.Number,
      reason: Schema.Literals(["changed", "current_ended"]),
      previousPreview: Schema.optional(Schema.String),
      currentPreview: Schema.optional(Schema.String),
    }),
  ),
  sections: Schema.Struct({
    tools: SectionSchema,
    system: SectionSchema,
    messages: SectionSchema,
  }),
})
export type CacheReuse = typeof CacheReuseSchema.Type

export type CachePrompt = {
  readonly tools: ReadonlyArray<Schema.Json>
  readonly system: ReadonlyArray<Schema.Json>
  readonly messages: ReadonlyArray<Schema.Json>
  readonly coverage: CacheReuse["coverage"]
  readonly conversationId?: string
}

const JsonObject = Schema.Record(Schema.String, Schema.Json)
const object = (value: Schema.Json | undefined) =>
  Schema.is(JsonObject)(value) ? value : {}
const entries = (value: Schema.Json | undefined): ReadonlyArray<Schema.Json> =>
  value === undefined || value === null
    ? []
    : Array.isArray(value)
      ? value
      : [value]
const isSystem = (value: Schema.Json) => {
  const role = object(value).role
  return role === "system" || role === "developer"
}
const isAdditionalTools = (value: Schema.Json) =>
  object(value).type === "additional_tools"
const withoutCacheControl = (value: Schema.Json): Schema.Json =>
  Schema.is(JsonObject)(value)
    ? Object.fromEntries(
        Object.entries(value).filter(([key]) => key !== "cache_control"),
      )
    : value

function anthropicCacheMessage(value: Schema.Json): Schema.Json {
  if (!Schema.is(JsonObject)(value)) return value
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== "cache_control")
      .map(([key, part]) => [
        key,
        key !== "content"
          ? part
          : Schema.is(Schema.String)(part)
            ? [{ type: "text", text: part }]
            : Array.isArray(part)
              ? part.map(withoutCacheControl)
              : part,
      ]),
  )
}

function responsesCacheMessage(value: Schema.Json): Schema.Json {
  if (!Schema.is(JsonObject)(value) || (value.type ?? "message") !== "message")
    return value
  return Object.fromEntries(
    Object.entries(value).filter(([key]) => key !== "id"),
  )
}

export function providerCachePrompt(
  api: string,
  request: Schema.JsonObject,
): CachePrompt {
  const rawInput = entries(
    api === "openai-responses" ? request.input : request.messages,
  )
  const input =
    api === "openai-responses" ? rawInput.map(responsesCacheMessage) : rawInput
  const additionalTools =
    api === "openai-responses"
      ? input
          .filter(isAdditionalTools)
          .flatMap((item) => entries(object(item).tools))
      : []
  const messages =
    api === "openai-responses"
      ? input.filter((item) => !isAdditionalTools(item))
      : input
  const firstMessage = messages.findIndex((message) => !isSystem(message))
  const systemEnd = firstMessage === -1 ? messages.length : firstMessage
  const prompt: CachePrompt = {
    tools: [...entries(request.tools), ...additionalTools],
    system: [
      ...entries(
        api === "openai-responses" ? request.instructions : request.system,
      ),
      ...messages.slice(0, systemEnd),
    ],
    messages: messages.slice(systemEnd),
    coverage: "provider-prompt",
  }
  return api === "anthropic-messages"
    ? {
        ...prompt,
        tools: prompt.tools.map(withoutCacheControl),
        system: prompt.system.map((part) =>
          Schema.is(Schema.String)(part)
            ? { type: "text", text: part }
            : withoutCacheControl(part),
        ),
        messages: prompt.messages.map(anthropicCacheMessage),
      }
    : prompt
}

type Segment = {
  readonly section: typeof SectionNameSchema.Type
  readonly index: number
  readonly bytes: Uint8Array
}
type Snapshot = {
  readonly requestId: string
  readonly conversationId: string | null
  readonly segments: ReadonlyArray<Segment>
  readonly bytes: number
  readonly tooLarge: boolean
}
const MAX_PREFIX_BYTES = 1_048_576
const MAX_PREFIXES = 8
const MAX_SEGMENTS = 8192
const encoder = new TextEncoder()
const decoder = new TextDecoder()
const sectionNames = ["tools", "system", "messages"] as const

const preview = (segment: Segment | undefined, offset: number) =>
  segment === undefined
    ? ""
    : decoder.decode(
        segment.bytes.subarray(Math.max(0, offset - 64), offset + 128),
      )

function snapshot(prompt: CachePrompt, requestId: string): Snapshot {
  const segments: Array<Segment> = []
  let bytes = 0
  for (const section of sectionNames) {
    for (const [index, value] of prompt[section].entries()) {
      const encoded = encoder.encode(JSON.stringify(value))
      bytes += encoded.byteLength
      segments.push({ section, index, bytes: encoded })
      if (bytes > MAX_PREFIX_BYTES || segments.length > MAX_SEGMENTS)
        return {
          requestId,
          conversationId: prompt.conversationId ?? null,
          segments: [],
          bytes,
          tooLarge: true,
        }
    }
  }
  return {
    requestId,
    conversationId: prompt.conversationId ?? null,
    segments,
    bytes,
    tooLarge: false,
  }
}

function commonBytes(left: Uint8Array, right: Uint8Array) {
  const size = Math.min(left.byteLength, right.byteLength)
  let shared = 0
  while (shared < size && left[shared] === right[shared]) shared += 1
  return shared
}

function sectionReuse(
  section: Segment["section"],
  current: Snapshot,
  previous: Snapshot | undefined,
) {
  const now = current.segments.filter((segment) => segment.section === section)
  const before =
    previous?.segments.filter((segment) => segment.section === section) ?? []
  return {
    bytes: now.reduce((sum, segment) => sum + segment.bytes.byteLength, 0),
    previousBytes: before.reduce(
      (sum, segment) => sum + segment.bytes.byteLength,
      0,
    ),
    identical:
      previous !== undefined &&
      now.length === before.length &&
      now.every((segment, index) => {
        const other = before[index]
        return (
          other !== undefined &&
          segment.bytes.byteLength === other.bytes.byteLength &&
          commonBytes(segment.bytes, other.bytes) === segment.bytes.byteLength
        )
      }),
  }
}

export function makeCacheReuse() {
  let enabled = false
  let scope = "default"
  let match: typeof ConversationMatchSchema.Type | undefined
  const previous = new Map<string, Snapshot>()
  return {
    get enabled() {
      return enabled
    },
    configure(config: typeof CacheControlSchema.Type) {
      enabled = config.enabled
      scope = config.scope ?? "default"
      match = config.match
      previous.clear()
    },
    accepts(conversation: Conversation) {
      return (
        enabled &&
        (match === undefined || matchesConversation(conversation, match))
      )
    },
    compare(
      api: string,
      model: string | undefined,
      prompt: CachePrompt,
      requestId: string,
    ): CacheReuse {
      const key = JSON.stringify([api, model ?? null])
      const current = snapshot(prompt, requestId)
      const before = previous.get(key)
      let reusedBytes = 0
      let firstDifference: CacheReuse["firstDifference"] = null
      for (const [index, left] of (before?.segments ?? []).entries()) {
        const right = current.segments[index]
        if (
          right === undefined ||
          right.section !== left.section ||
          right.index !== left.index
        ) {
          firstDifference = {
            section: right?.section ?? left.section,
            index: right?.index ?? left.index,
            offset: 0,
            reason: right === undefined ? "current_ended" : "changed",
            previousPreview: preview(left, 0),
            currentPreview: preview(right, 0),
          }
          break
        }
        const shared = commonBytes(left.bytes, right.bytes)
        reusedBytes += shared
        if (
          shared !== left.bytes.byteLength ||
          shared !== right.bytes.byteLength
        ) {
          firstDifference = {
            section: left.section,
            index: left.index,
            offset: shared,
            reason: "changed",
            previousPreview: preview(left, shared),
            currentPreview: preview(right, shared),
          }
          break
        }
      }
      const tooLarge = current.tooLarge
      if (tooLarge) previous.delete(key)
      else {
        previous.delete(key)
        previous.set(key, current)
        if (previous.size > MAX_PREFIXES) {
          const oldest = previous.keys().next().value
          if (oldest !== undefined) previous.delete(oldest)
        }
      }
      return {
        status: tooLarge
          ? "too_large"
          : before === undefined
            ? "cold"
            : "compared",
        scope,
        coverage: prompt.coverage,
        previousRequestId: before?.requestId ?? null,
        conversationId: current.conversationId,
        previousConversationId: before?.conversationId ?? null,
        sameConversation:
          current.conversationId === null ||
          before?.conversationId === null ||
          before === undefined
            ? null
            : current.conversationId === before.conversationId,
        bytes: current.bytes,
        previousBytes: before?.bytes ?? 0,
        reusedBytes,
        estimate: {
          read: Math.floor(reusedBytes / 4),
          input: Math.ceil(current.bytes / 4),
        },
        reusedPreviousFraction:
          before === undefined || before.bytes === 0
            ? 0
            : reusedBytes / before.bytes,
        reusedCurrentFraction:
          current.bytes === 0 ? 0 : reusedBytes / current.bytes,
        completePrevious:
          before !== undefined &&
          before.bytes > 0 &&
          reusedBytes === before.bytes &&
          firstDifference === null,
        firstDifference,
        sections: {
          tools: sectionReuse("tools", current, before),
          system: sectionReuse("system", current, before),
          messages: sectionReuse("messages", current, before),
        },
      }
    },
  }
}
