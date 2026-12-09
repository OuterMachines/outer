import { triggerJsonSchemaValueIssue } from "@outer/services/trigger"
import {
  TaskWebhookSubscriptionSchema,
  TaskWebhookValueSchema,
} from "@outer/gate/contracts/task-trigger"
import { hmac } from "@noble/hashes/hmac.js"
import { sha256 } from "@noble/hashes/sha2.js"
import { Data, Effect, Predicate, Schema } from "effect"
import { timingSafeEqualBytes } from "#outer/webhooks/security"
import type { TaskWebhookSecretsSchema } from "#outer/webhooks/task-subscriptions"
import * as Crypto from "@outer/utils/crypto"
import * as Base64 from "effect/encoding/Base64"
import * as Hex from "effect/encoding/Hex"

export class TaskWebhookRequestRefused extends Data.TaggedError(
  "TaskWebhookRequestRefused",
)<{
  readonly status: 400 | 401
  readonly message: string
}> {}

const same = (left: string, right: string) =>
  timingSafeEqualBytes({
    expected: new TextEncoder().encode(left),
    actual: new TextEncoder().encode(right),
  })

const isJsonObject = (
  value: Schema.MutableJson | undefined,
): value is Schema.MutableJsonObject => Predicate.isObject(value)

const extracted = (
  field: typeof TaskWebhookValueSchema.Type,
  body: Schema.MutableJson,
  headers: Readonly<Record<string, string>>,
) => {
  let value: Schema.MutableJson | undefined =
    field.kind === "header" ? headers[field.name] : body
  if (field.kind === "body")
    for (const part of field.path.split(".")) {
      if (!isJsonObject(value) || !Object.hasOwn(value, part)) return undefined
      value = value[part]
    }
  if (!Predicate.isString(value) && !Predicate.isNumber(value)) return undefined
  const text = String(value)
  return text.length > 0 && text.length <= 512 ? text : undefined
}

export const authenticateTaskWebhook = (input: {
  readonly webhook: typeof TaskWebhookSubscriptionSchema.Type
  readonly secrets: typeof TaskWebhookSecretsSchema.Type
  readonly body: string
  readonly headers: Readonly<Record<string, string>>
}) =>
  Effect.gen(function* () {
    const { webhook, secrets, body } = input
    if (new TextEncoder().encode(body).byteLength > 1024 * 1024)
      return yield* new TaskWebhookRequestRefused({
        status: 400,
        message: "Webhook JSON exceeds the 1 MiB limit.",
      })
    const headers = Object.fromEntries(
      Object.entries(input.headers).map(([key, value]) => [
        key.toLowerCase(),
        value,
      ]),
    )
    const authentication = webhook.authentication
    const expected =
      authentication.kind === "bearer"
        ? `Bearer ${secrets.token}`
        : yield* Effect.sync(() => {
            const encoder = new TextEncoder()
            const signature = hmac(
              sha256,
              encoder.encode(secrets.signingSecret),
              encoder.encode(body),
            )
            const encoded =
              authentication.encoding === "hex"
                ? Hex.encode(signature)
                : Base64.encode(signature)
            return `${authentication.prefix}${encoded}`
          })
    const authenticated = same(
      headers[
        authentication.kind === "bearer"
          ? "authorization"
          : authentication.header
      ] ?? "",
      expected,
    )
    if (!authenticated)
      return yield* new TaskWebhookRequestRefused({
        status: 401,
        message: "Invalid webhook authentication.",
      })
    const contentType = (headers["content-type"] ?? "application/json")
      .split(";")[0]!
      .trim()
      .toLowerCase()
    if (
      contentType !== "application/json" &&
      !/^application\/[a-z0-9.+-]+\+json$/u.test(contentType)
    )
      return yield* new TaskWebhookRequestRefused({
        status: 400,
        message: "Task webhooks require JSON.",
      })
    let depth = 0
    let quoted = false
    let escaped = false
    for (const character of body) {
      if (escaped) {
        escaped = false
        continue
      }
      if (quoted && character === "\\") {
        escaped = true
        continue
      }
      if (character === '"') {
        quoted = !quoted
        continue
      }
      if (quoted) continue
      if (character === "{" || character === "[") depth += 1
      if (character === "}" || character === "]") depth -= 1
      if (depth > 32)
        return yield* new TaskWebhookRequestRefused({
          status: 400,
          message: "Webhook JSON is too deeply nested.",
        })
    }
    const json = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(Schema.MutableJson),
    )(body).pipe(
      Effect.mapError(
        () =>
          new TaskWebhookRequestRefused({
            status: 400,
            message: "Invalid webhook JSON.",
          }),
      ),
    )
    if (
      triggerJsonSchemaValueIssue(
        { "x-outer-json": { maxDepth: 32, maxNodes: 16_384 } },
        json,
      ) !== undefined
    )
      return yield* new TaskWebhookRequestRefused({
        status: 400,
        message: "Webhook JSON exceeds its structure limits.",
      })
    const selectedHeaders: Record<string, string> = {}
    for (const name of webhook.headers ?? []) {
      const value = headers[name]
      if (value === undefined) continue
      if (value.length > 4096)
        return yield* new TaskWebhookRequestRefused({
          status: 400,
          message: "An exposed webhook header is too long.",
        })
      selectedHeaders[name] = value
    }
    const eventId =
      webhook.eventId === undefined
        ? yield* Crypto.Crypto.use((crypto) => crypto.randomUUIDv4)
        : extracted(webhook.eventId, json, headers)
    const subject =
      webhook.subject === undefined
        ? eventId
        : extracted(webhook.subject, json, headers)
    if (eventId === undefined || subject === undefined)
      return yield* new TaskWebhookRequestRefused({
        status: 400,
        message: "The configured delivery ID or subject is missing or invalid.",
      })
    return {
      eventId,
      subject,
      payload: { id: eventId, subject, body: json, headers: selectedHeaders },
    }
  })
