import { decodeRequest } from "#outer/gateway/http/request-decode"
import {
  OuterSpacesRepository,
  SpaceOwnerOperationError,
} from "#outer/spaces/repository"
import {
  receiveTaskWebhook,
  taskWebhookForEndpoint,
} from "#outer/webhooks/task-delivery"
import { personRef } from "@outer/gate/contracts/context-identity"
import { createHmac } from "node:crypto"
import { isIP } from "node:net"
import { GatewayEventBus, type GatewayUnknownValue } from "@outer/gate"
import {
  type GatewayJsonValue,
  GatewayJsonValueSchema,
} from "@outer/gate/contracts/common"
import { ByteSize, Effect, Option, Schema } from "effect"
import { HttpIncomingMessage } from "effect/http"
import { createRuntimeEvent } from "#outer/runtime/events"
import { submitAuthenticatedAppIngress } from "#outer/runtime/services/app-ingress-command"
import {
  type OuterWebhookEndpoint,
  OuterWebhookRepository,
  publicWebhookEndpoint,
  type RecordWebhookSecurityFailureResult,
  type WebhookSecurityFailureReason,
} from "#outer/webhooks/repository"
import { timingSafeEqualBytes } from "#outer/webhooks/security"
import {
  type GatewayExposureConfig,
  gatewayExposureConfigFromEnv,
} from "#outer/gateway/exposure-mode"
import { requestClientAddress } from "#outer/gateway/http/fields"
import {
  badRequest,
  forbidden,
  jsonResponse,
  notFound,
  ok,
  readJsonBody,
  unauthorized,
} from "#outer/gateway/http/responses"
import type {
  GatewayNonApiHandlers,
  GatewayOperationHandlers,
  GatewayRouteContext,
  GatewayRouteInput,
} from "#outer/gateway/http/routes/context"
import { routeParameter } from "#outer/gateway/http/routes/context"
import {
  GatewayWebhookEndpointCreateInputSchema,
  GatewayWebhookEndpointUpdateInputSchema,
} from "@outer/gate/contracts/gateway-api-shell-schemas"
import {
  WEBHOOK_PROBE_NEEDS_ATTENTION_EVENT_TYPE,
  WEBHOOK_PROBE_NEEDS_ATTENTION_SCHEMA_VERSION,
} from "@outer/gate/contracts/runtime-event-payloads"

const WEBHOOK_APP_ID = "com.outer.webhooks"
const MAX_WEBHOOK_BODY_BYTES = 1024 * 1024
const RATE_LIMIT_WINDOW_MS = 60_000
const RATE_LIMIT_MAX_REQUESTS = 60
const WEBHOOK_PROBE_ALERT_THRESHOLD = 3
const WEBHOOK_SIGNATURE_HEADERS = [
  "x-hub-signature-256",
  "x-outer-webhook-signature-256",
] as const
const OUTER_GATEWAY_PUBLIC_BASE_URL_ENV = "OUTER_GATEWAY_PUBLIC_BASE_URL"
const OUTER_WEBHOOK_IP_ALLOWLIST_ENABLED_ENV =
  "OUTER_WEBHOOK_IP_ALLOWLIST_ENABLED"
const OUTER_WEBHOOK_IP_ALLOWLIST_CIDRS_ENV = "OUTER_WEBHOOK_IP_ALLOWLIST_CIDRS"

const rateLimitBuckets = new Map<
  string,
  {
    readonly resetAt: number
    readonly count: number
  }
>()

function authPersonId(context: GatewayRouteContext): string | null {
  return context.auth?.personId || null
}

function configuredPublicBaseUrl(): URL | null {
  const configured = process.env[OUTER_GATEWAY_PUBLIC_BASE_URL_ENV]?.trim()
  if (!configured) return null
  try {
    const url = new URL(configured)
    return url.protocol === "https:" && url.hostname ? url : null
  } catch {
    return null
  }
}

function envFlagEnabled(name: string): boolean {
  const value = process.env[name]?.trim().toLowerCase()
  return value === "1" || value === "true" || value === "yes"
}

function endpointUrl(input: {
  readonly context: GatewayRouteContext
  readonly endpointId: string
  readonly secret: string
  readonly public: boolean
}) {
  const baseUrl = input.public
    ? (configuredPublicBaseUrl() ?? input.context.url)
    : input.context.url
  return new URL(
    `/gateway/v1/webhooks/${encodeURIComponent(
      input.endpointId,
    )}/${encodeURIComponent(input.secret)}`,
    baseUrl,
  ).toString()
}

function currentExposureConfig(): GatewayExposureConfig {
  return gatewayExposureConfigFromEnv(process.env)
}

function endpointExposure(input: {
  readonly context: GatewayRouteContext
  readonly endpoint: OuterWebhookEndpoint
  readonly secret?: string | null
}) {
  const exposure = currentExposureConfig()
  const publiclyReachable = exposure.mode !== "private"
  const secret = input.secret?.trim()
  const publicUrl =
    publiclyReachable && secret
      ? endpointUrl({
          context: input.context,
          endpointId: input.endpoint.id,
          secret,
          public: true,
        })
      : null
  const tailnetUrl = secret
    ? endpointUrl({
        context: input.context,
        endpointId: input.endpoint.id,
        secret,
        public: false,
      })
    : null
  return {
    mode: exposure.mode,
    status: publiclyReachable
      ? ("publicly_reachable" as const)
      : ("not_publicly_exposed" as const),
    publiclyReachable,
    needsAttention: input.endpoint.enabled && !publiclyReachable,
    publicUrl,
    tailnetUrl,
  }
}

function endpointManagementPayload(input: {
  readonly context: GatewayRouteContext
  readonly endpoint: OuterWebhookEndpoint
  readonly secret?: string | null
}) {
  const exposure = endpointExposure(input)
  return {
    endpoint: publicWebhookEndpoint(input.endpoint),
    exposure,
    publicUrl: exposure.publicUrl,
    url: exposure.publicUrl ?? exposure.tailnetUrl,
  }
}

function normalizedContentType(headers: Record<string, string | undefined>) {
  const [contentType = ""] = (headers["content-type"] ?? "").split(";")
  return contentType.trim().toLowerCase()
}

function webhookContentTypeAllowed(contentType: string): boolean {
  return (
    contentType === "" ||
    contentType === "application/json" ||
    contentType.endsWith("+json") ||
    contentType === "text/plain" ||
    contentType === "application/x-www-form-urlencoded"
  )
}

function headerValue(
  headers: Record<string, string | undefined>,
  name: string,
): string | null {
  const direct = headers[name]?.trim()
  if (direct) return direct
  const lowerName = name.toLowerCase()
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lowerName && value?.trim()) {
      return value.trim()
    }
  }
  return null
}

function sourceHeaderReceipt(
  headers: Record<string, string | undefined>,
): Record<string, string> {
  const receiptHeaders = [
    "forwarded",
    "x-forwarded-for",
    "x-real-ip",
    "cf-connecting-ip",
    "fastly-client-ip",
    "user-agent",
  ]
  return Object.fromEntries(
    receiptHeaders.flatMap((headerName) => {
      const value = headerValue(headers, headerName)
      return value ? [[headerName, value]] : []
    }),
  )
}

function remoteAddressFromRequest(
  request: GatewayRouteContext["request"],
): string | null {
  return (
    Option.getOrUndefined(request.remoteAddress ?? Option.none())?.trim() ||
    null
  )
}

function sourceAddressForRequest(
  request: GatewayRouteContext["request"],
): string | null {
  return (
    requestClientAddress(request)?.trim() ||
    headerValue(request.headers, "cf-connecting-ip") ||
    headerValue(request.headers, "x-real-ip") ||
    remoteAddressFromRequest(request)
  )
}

function parseSha256SignatureHeader(value: string): string | null {
  const [first = ""] = value.split(",")
  const normalized = first.trim().toLowerCase()
  const hex = normalized.startsWith("sha256=")
    ? normalized.slice("sha256=".length)
    : normalized
  return /^[a-f0-9]{64}$/.test(hex) ? hex : null
}

function verifyWebhookBodySignature(input: {
  readonly body: string
  readonly headers: Record<string, string | undefined>
  readonly signingSecret: string
}): boolean {
  const signatureHeader = WEBHOOK_SIGNATURE_HEADERS.map((headerName) =>
    headerValue(input.headers, headerName),
  ).find((value) => value !== null)
  if (!signatureHeader) return false
  const signatureHex = parseSha256SignatureHeader(signatureHeader)
  if (!signatureHex) return false
  const expectedHex = createHmac("sha256", input.signingSecret)
    .update(input.body)
    .digest("hex")
  return timingSafeEqualBytes({
    actual: Buffer.from(signatureHex, "hex"),
    expected: Buffer.from(expectedHex, "hex"),
  })
}

function canonicalIpAddress(input: string): string {
  return input
    .trim()
    .replace(/^\[(.*)\]$/, "$1")
    .replace(/%.+$/, "")
    .toLowerCase()
}

function ipv4ToBigInt(input: string): bigint | null {
  const parts = input.split(".")
  if (parts.length !== 4) return null
  let value = 0n
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    const octet = Number(part)
    if (!Number.isInteger(octet) || octet < 0 || octet > 255) return null
    value = (value << 8n) + BigInt(octet)
  }
  return value
}

function expandIpv6Hextets(input: string): ReadonlyArray<number> | null {
  const normalized = canonicalIpAddress(input)
  const hasEmbeddedIpv4 = normalized.includes(".")
  const ipv6Input = hasEmbeddedIpv4
    ? normalized.replace(/:([^:]+)$/u, (_match, embedded: string) => {
        const ipv4 = ipv4ToBigInt(embedded)
        if (ipv4 === null) return embedded
        const high = Number((ipv4 >> 16n) & 0xffffn).toString(16)
        const low = Number(ipv4 & 0xffffn).toString(16)
        return `:${high}:${low}`
      })
    : normalized
  const parts = ipv6Input.split("::")
  if (parts.length > 2) return null
  const left = parts[0] ? parts[0].split(":") : []
  const right = parts[1] ? parts[1].split(":") : []
  const hextets = [...left, ...right].filter((part) => part.length > 0)
  const missing = 8 - hextets.length
  if (parts.length === 1 && missing !== 0) return null
  if (parts.length === 2 && missing < 1) return null
  const expanded = [
    ...left,
    ...Array.from({ length: parts.length === 2 ? missing : 0 }, () => "0"),
    ...right,
  ]
  if (expanded.length !== 8) return null
  return expanded.flatMap((part) => {
    if (!/^[a-f0-9]{1,4}$/iu.test(part)) return []
    const value = Number.parseInt(part, 16)
    return Number.isInteger(value) && value >= 0 && value <= 0xffff
      ? [value]
      : []
  }).length === 8
    ? expanded.map((part) => Number.parseInt(part, 16))
    : null
}

function ipv6ToBigInt(input: string): bigint | null {
  const hextets = expandIpv6Hextets(input)
  if (!hextets) return null
  return hextets.reduce((value, hextet) => (value << 16n) + BigInt(hextet), 0n)
}

function parseIpAddress(input: string): {
  readonly version: 4 | 6
  readonly value: bigint
} | null {
  const address = canonicalIpAddress(input)
  const version = isIP(address)
  if (version === 4) {
    const value = ipv4ToBigInt(address)
    return value === null ? null : { version, value }
  }
  if (version === 6) {
    const value = ipv6ToBigInt(address)
    return value === null ? null : { version, value }
  }
  return null
}

function cidrContainsAddress(input: {
  readonly cidr: string
  readonly address: string
}): boolean {
  const [rangeAddress = "", prefixText] = input.cidr.trim().split("/")
  const range = parseIpAddress(rangeAddress)
  const address = parseIpAddress(input.address)
  if (!range || !address || range.version !== address.version) return false
  const maxBits = range.version === 4 ? 32 : 128
  const prefix =
    prefixText === undefined || prefixText === "" ? maxBits : Number(prefixText)
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > maxBits) {
    return false
  }
  const shift = BigInt(maxBits - prefix)
  const mask = prefix === 0 ? 0n : ((1n << BigInt(prefix)) - 1n) << shift
  return (range.value & mask) === (address.value & mask)
}

function configuredWebhookIpAllowlistCidrs(
  providerKind: string,
): ReadonlyArray<string> {
  const providerEnvName = `OUTER_WEBHOOK_${providerKind
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")}_IP_ALLOWLIST_CIDRS`
  const configured =
    process.env[providerEnvName]?.trim() ||
    process.env[OUTER_WEBHOOK_IP_ALLOWLIST_CIDRS_ENV]?.trim() ||
    ""
  return configured.split(/[\s,]+/).filter((entry) => entry.length > 0)
}

function webhookSourceAllowedByIpConfig(input: {
  readonly endpoint: OuterWebhookEndpoint
  readonly sourceAddress: string | null
}): boolean {
  if (!envFlagEnabled(OUTER_WEBHOOK_IP_ALLOWLIST_ENABLED_ENV)) return true
  if (!input.sourceAddress) return false
  const cidrs = configuredWebhookIpAllowlistCidrs(input.endpoint.providerKind)
  return cidrs.some((cidr) =>
    cidrContainsAddress({ cidr, address: input.sourceAddress ?? "" }),
  )
}

function deliveryIdFromHeaders(headers: Record<string, string | undefined>) {
  return (
    headers["x-outer-webhook-idempotency-key"]?.trim() ||
    headers["x-github-delivery"]?.trim() ||
    headers["x-webhook-id"]?.trim() ||
    headers["x-delivery-id"]?.trim() ||
    headers["x-event-id"]?.trim() ||
    headers["x-request-id"]?.trim() ||
    null
  )
}

function parseWebhookPayload(input: {
  readonly body: string
  readonly contentType: string
}): GatewayJsonValue {
  if (
    input.contentType === "application/json" ||
    input.contentType.endsWith("+json")
  ) {
    try {
      return input.body.trim()
        ? Schema.decodeUnknownSync(GatewayJsonValueSchema)(
            JSON.parse(input.body),
          )
        : null
    } catch {
      return { text: input.body }
    }
  }
  if (input.contentType === "application/x-www-form-urlencoded") {
    return Object.fromEntries(new URLSearchParams(input.body))
  }
  return { text: input.body }
}

function bodySizeAllowed(input: {
  readonly body: string
  readonly headers: Record<string, string | undefined>
}) {
  const contentLength = Number(input.headers["content-length"] ?? "0")
  if (
    Number.isFinite(contentLength) &&
    contentLength > MAX_WEBHOOK_BODY_BYTES
  ) {
    return false
  }
  return (
    new TextEncoder().encode(input.body).byteLength <= MAX_WEBHOOK_BODY_BYTES
  )
}

function checkWebhookRateLimit(endpointId: string): boolean {
  const now = Date.now()
  for (const [bucketEndpointId, bucket] of rateLimitBuckets)
    if (bucket.resetAt <= now) rateLimitBuckets.delete(bucketEndpointId)
  const current = rateLimitBuckets.get(endpointId)
  if (!current || current.resetAt <= now) {
    rateLimitBuckets.set(endpointId, {
      resetAt: now + RATE_LIMIT_WINDOW_MS,
      count: 1,
    })
    return true
  }
  if (current.count >= RATE_LIMIT_MAX_REQUESTS) return false
  rateLimitBuckets.set(endpointId, {
    resetAt: current.resetAt,
    count: current.count + 1,
  })
  return true
}

function publishWebhookProbeNeedsAttention(input: {
  readonly endpoint: OuterWebhookEndpoint
  readonly reason: WebhookSecurityFailureReason
  readonly result: RecordWebhookSecurityFailureResult
}) {
  if (!input.result.alertCreated) return Effect.void
  return Effect.gen(function* () {
    const bus = yield* GatewayEventBus
    yield* bus.publish(
      createRuntimeEvent({
        personId: input.endpoint.personId,
        tenantId: input.endpoint.tenantId,
        type: WEBHOOK_PROBE_NEEDS_ATTENTION_EVENT_TYPE,
        source: "gateway_webhook_security",
        connectionId: `webhook:${input.endpoint.id}`,
        spaceId: input.endpoint.spaceId ?? undefined,
        properties: {
          schemaVersion: WEBHOOK_PROBE_NEEDS_ATTENTION_SCHEMA_VERSION,
          notificationKind: "needs_attention",
          notificationType: "webhook_probe_streak",
          notificationSource: "gateway_webhook_ingress",
          endpointId: input.endpoint.id,
          endpointName: input.endpoint.displayName,
          providerKind: input.endpoint.providerKind,
          reason: input.reason,
          failureCount: input.result.streakCount,
          totalFailureCount: input.result.totalCount,
          alertId: input.result.alert?.id ?? null,
          receiptId: input.result.record.id,
          sourceAddresses: input.result.sourceAddresses,
        },
      }),
    )
  })
}

function recordWebhookSecurityFailure(input: {
  readonly request: GatewayRouteContext["request"]
  readonly endpoint: OuterWebhookEndpoint
  readonly reason: WebhookSecurityFailureReason
}) {
  return Effect.gen(function* () {
    const webhooks = yield* OuterWebhookRepository
    const result = yield* webhooks.recordSecurityFailure({
      endpointId: input.endpoint.id,
      personId: input.endpoint.personId,
      reason: input.reason,
      sourceAddress: sourceAddressForRequest(input.request),
      sourceHeaders: {
        ...sourceHeaderReceipt(input.request.headers),
        ...(remoteAddressFromRequest(input.request)
          ? { remoteAddress: remoteAddressFromRequest(input.request) ?? "" }
          : {}),
      },
      alertThreshold: WEBHOOK_PROBE_ALERT_THRESHOLD,
    })
    yield* publishWebhookProbeNeedsAttention({
      endpoint: input.endpoint,
      reason: input.reason,
      result,
    })
    return result
  })
}

function createEndpointInput(input: GatewayUnknownValue) {
  return decodeRequest(GatewayWebhookEndpointCreateInputSchema, {
    onExcessProperty: "error",
  })(input ?? {})
}

function updateEndpointInput(input: GatewayUnknownValue) {
  return decodeRequest(GatewayWebhookEndpointUpdateInputSchema, {
    onExcessProperty: "error",
  })(input ?? {})
}

function webhookSpaceIdOf(personId: string) {
  return (spaceSlug: string | null | undefined) =>
    Effect.gen(function* () {
      if (spaceSlug === undefined || spaceSlug === null) return spaceSlug
      const space = yield* (yield* OuterSpacesRepository).getUserSpace(
        personRef(personId),
        spaceSlug,
      )
      if (space === null)
        return yield* new SpaceOwnerOperationError({
          code: "space_owner_mismatch",
          message: `Space "${spaceSlug}" was not found.`,
          spaceSlug,
        })
      return space.id
    })
}

function missingWebhookOwner(input: GatewayRouteInput) {
  return unauthorized(
    input.request,
    input.options,
    "Missing authenticated user",
  )
}

function listWebhookEndpoints(input: GatewayRouteInput) {
  const { options, request } = input
  return Effect.gen(function* () {
    const personId = authPersonId(input)
    if (!personId) return missingWebhookOwner(input)
    const webhooks = yield* OuterWebhookRepository
    const endpoints = yield* webhooks.listEndpoints({ personId })
    return ok(request, options, {
      personId,
      endpoints: endpoints.map((endpoint) =>
        endpointManagementPayload({ context: input, endpoint }),
      ),
    })
  })
}

function createWebhookEndpoint(input: GatewayRouteInput) {
  const { options, request } = input
  return Effect.gen(function* () {
    const personId = authPersonId(input)
    if (!personId) return missingWebhookOwner(input)
    const webhooks = yield* OuterWebhookRepository
    const body = yield* createEndpointInput(yield* readJsonBody(request))
    if (body.providerKind === "task")
      return badRequest(
        request,
        options,
        "Task webhook endpoints are created through the standing Task's trigger",
      )
    const created = yield* webhooks.createEndpoint({
      personId,
      tenantId: body.tenantId,
      displayName: body.displayName,
      spaceId: yield* webhookSpaceIdOf(personId)(body.spaceSlug),
      eventType: body.eventType,
      providerKind: body.providerKind,
      signingSecret: body.signingSecret,
      enabled: body.enabled,
    })
    return ok(
      request,
      options,
      {
        secret: created.secret,
        ...endpointManagementPayload({
          context: input,
          endpoint: created.endpoint,
          secret: created.secret,
        }),
      },
      201,
    )
  })
}

function taskOwnedEndpointRefusal(input: {
  readonly route: GatewayRouteInput
  readonly personId: string
  readonly endpointId: string
  readonly message: string
}) {
  return taskWebhookForEndpoint(input.endpointId).pipe(
    Effect.map((taskWebhook) =>
      taskWebhook !== undefined && taskWebhook.personId === input.personId
        ? badRequest(input.route.request, input.route.options, input.message)
        : undefined,
    ),
  )
}

function updateWebhookEndpoint(input: GatewayRouteInput) {
  const { options, request } = input
  return Effect.gen(function* () {
    const personId = authPersonId(input)
    if (!personId) return missingWebhookOwner(input)
    const webhooks = yield* OuterWebhookRepository
    const endpointId = routeParameter(input, "endpointId")
    const refused = yield* taskOwnedEndpointRefusal({
      route: input,
      personId,
      endpointId,
      message:
        "Edit the standing Task's trigger to change its webhook subscription",
    })
    if (refused) return refused
    const body = yield* updateEndpointInput(yield* readJsonBody(request))
    const endpoint = yield* webhooks.updateEndpoint({
      personId,
      endpointId,
      displayName: body.displayName,
      spaceId: yield* webhookSpaceIdOf(personId)(body.spaceSlug),
      eventType: body.eventType,
      providerKind: body.providerKind,
      signingSecret: body.signingSecret,
      enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
    })
    return endpoint
      ? ok(request, options, {
          ...endpointManagementPayload({ context: input, endpoint }),
        })
      : notFound(request, options)
  })
}

function deleteWebhookEndpoint(input: GatewayRouteInput) {
  const { options, request } = input
  return Effect.gen(function* () {
    const personId = authPersonId(input)
    if (!personId) return missingWebhookOwner(input)
    const webhooks = yield* OuterWebhookRepository
    const endpointId = routeParameter(input, "endpointId")
    const refused = yield* taskOwnedEndpointRefusal({
      route: input,
      personId,
      endpointId,
      message:
        "Edit the standing Task's trigger to change its webhook subscription",
    })
    if (refused) return refused
    return ok(request, options, {
      deleted: yield* webhooks.deleteEndpoint({ personId, endpointId }),
    })
  })
}

function rotateWebhookEndpoint(input: GatewayRouteInput) {
  const { options, request } = input
  return Effect.gen(function* () {
    const personId = authPersonId(input)
    if (!personId) return missingWebhookOwner(input)
    const webhooks = yield* OuterWebhookRepository
    const endpointId = routeParameter(input, "endpointId")
    const refused = yield* taskOwnedEndpointRefusal({
      route: input,
      personId,
      endpointId,
      message:
        "Replace the standing Task's webhook subscription to rotate its secrets",
    })
    if (refused) return refused
    const rotated = yield* webhooks.rotateEndpointSecret({
      personId,
      endpointId,
    })
    return rotated
      ? ok(request, options, {
          secret: rotated.secret,
          ...endpointManagementPayload({
            context: input,
            endpoint: rotated.endpoint,
            secret: rotated.secret,
          }),
        })
      : notFound(request, options)
  })
}

function receiveWebhook(context: GatewayRouteInput) {
  const { options, request } = context
  return Effect.gen(function* () {
    const endpointId = routeParameter(context, "endpointId")
    const secret = routeParameter(context, "secret")
    if (!endpointId) return notFound(request, options)

    const webhooks = yield* OuterWebhookRepository
    const endpoint = yield* webhooks.getEndpoint(endpointId)
    if (!endpoint || !endpoint.enabled) return notFound(request, options)
    if (endpoint.providerKind === "task" && secret)
      return notFound(request, options)
    if (
      endpoint.providerKind !== "task" &&
      !(yield* webhooks.verifyEndpointSecret({
        endpoint,
        secret,
      }))
    ) {
      yield* recordWebhookSecurityFailure({
        request,
        endpoint,
        reason: "failed_secret",
      })
      return notFound(request, options)
    }

    const sourceAddress = sourceAddressForRequest(request)
    if (
      !webhookSourceAllowedByIpConfig({
        endpoint,
        sourceAddress,
      })
    ) {
      yield* recordWebhookSecurityFailure({
        request,
        endpoint,
        reason: "failed_ip_allowlist",
      })
      return forbidden(
        request,
        options,
        "Webhook source address is not allowed",
      )
    }

    const contentType = normalizedContentType(request.headers)
    if (!webhookContentTypeAllowed(contentType)) {
      return badRequest(request, options, "Unsupported webhook content type")
    }
    const bodyResult = yield* request.text.pipe(
      Effect.provideService(
        HttpIncomingMessage.MaxBodySize,
        ByteSize.bytes(MAX_WEBHOOK_BODY_BYTES),
      ),
      Effect.result,
    )
    if (bodyResult._tag === "Failure")
      return badRequest(
        request,
        options,
        "The webhook body is unreadable or too large",
      )
    const body = bodyResult.success
    if (!bodySizeAllowed({ body, headers: request.headers })) {
      return badRequest(request, options, "Webhook body is too large")
    }
    const signatureVerified = endpoint.signingSecret
      ? verifyWebhookBodySignature({
          body,
          headers: request.headers,
          signingSecret: endpoint.signingSecret,
        })
      : false
    if (endpoint.signingSecret && !signatureVerified) {
      yield* recordWebhookSecurityFailure({
        request,
        endpoint,
        reason: "failed_signature",
      })
      return unauthorized(request, options, "Invalid webhook signature")
    }

    if (!checkWebhookRateLimit(endpoint.id)) {
      return jsonResponse(
        request,
        options,
        {
          _tag: "WebhookRateLimitError",
          name: "WebhookRateLimitError",
          data: { message: "Webhook endpoint rate limit exceeded" },
        },
        429,
      )
    }

    const receivedAt = new Date().toISOString()
    const taskWebhook = yield* taskWebhookForEndpoint(endpoint.id)
    if (taskWebhook !== undefined) {
      const result = yield* receiveTaskWebhook({
        row: taskWebhook,
        body,
        headers: Object.fromEntries(
          Object.entries(request.headers).flatMap(([key, value]) =>
            value === undefined ? [] : [[key, value]],
          ),
        ),
      })
      return ok(request, options, result.body, result.status)
    }
    if (endpoint.providerKind === "task")
      return notFound(request, options, "The Task no longer owns this endpoint")
    const deliveryId = deliveryIdFromHeaders(request.headers)
    const payload = parseWebhookPayload({ body, contentType })
    const admitted = yield* submitAuthenticatedAppIngress({
      connectionRef: `webhook:${endpoint.id}`,
      appId: WEBHOOK_APP_ID,
      eventType: endpoint.eventType,
      content: payload,
      externalEventId: deliveryId ? `${endpoint.id}:${deliveryId}` : null,
      occurredAt: receivedAt,
      ...(signatureVerified
        ? { providerProofRef: `webhook-signature:${endpoint.id}` }
        : {}),
      workerRef: "gateway.webhook.ingress",
    })
    if (admitted.result.admission === "duplicate") {
      return ok(
        request,
        options,
        {
          accepted: true,
          endpointId: endpoint.id,
          ingressEventId: admitted.result.arrivalId,
          deduplicated: true,
        },
        202,
      )
    }

    yield* webhooks.recordEndpointTriggered({
      endpointId: endpoint.id,
      triggeredAt: receivedAt,
    })

    const bus = yield* GatewayEventBus
    yield* bus.publish(
      createRuntimeEvent({
        personId: endpoint.personId,
        tenantId: endpoint.tenantId,
        type: "runtime.app_event.received",
        source: "gateway_webhook_ingress",
        connectionId: `webhook:${endpoint.id}`,
        spaceId: endpoint.spaceId ?? undefined,
        properties: {
          endpointId: endpoint.id,
          ingressEventId: admitted.result.arrivalId,
          eventType: endpoint.eventType,
          status: admitted.result.deliveryDeferred
            ? "delivery_deferred"
            : "committed",
        },
      }),
    )
    return ok(
      request,
      options,
      {
        accepted: true,
        endpointId: endpoint.id,
        ingressEventId: admitted.result.arrivalId,
      },
      202,
    )
  })
}

export const webhooksOperations = {
  "users.me.webhooks.endpoints.list": listWebhookEndpoints,
  "users.me.webhooks.endpoints.create": createWebhookEndpoint,
  "users.me.webhooks.endpoints.update": updateWebhookEndpoint,
  "users.me.webhooks.endpoints.delete": deleteWebhookEndpoint,
  "users.me.webhooks.endpoints.rotate": rotateWebhookEndpoint,
} satisfies GatewayOperationHandlers

export const webhooksNonApiRoutes = {
  "webhooks.receive": receiveWebhook,
  "webhooks.receiveWithSecret": receiveWebhook,
} satisfies GatewayNonApiHandlers
