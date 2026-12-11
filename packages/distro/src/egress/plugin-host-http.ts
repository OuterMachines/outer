import { STATUS_CODES } from "node:http"
import {
  type ExecutionCredentialRef,
  ExecutionCredentialRefSchema,
  ExecutionCredentialScopeSchema,
} from "@outer/gate/contracts/execution-credentials"
import {
  ExecutionDestinationPolicySchema,
  ExecutionInternalDestinationGrantSchema,
  EXECUTION_EGRESS_SCHEMA_VERSION,
} from "@outer/gate/contracts/execution-egress"
import {
  type OwnerPrincipalRef,
  ownerPrincipalRefsEqual,
} from "@outer/gate/contracts/owner-principal"
import type { RuntimeExecutableAuthorityScope } from "@outer/services/runtime-executable"
import { Context, Data, Effect, Layer, Schema } from "effect"
import {
  HostCredentialAuthority,
  HostCredentialAuthorityError,
} from "#outer/credentials/host-credential-authority"
import { executionProviderAuthProfile } from "#outer/credentials/provider-auth-projection"
import {
  ProviderCredentialFreshness,
  type ProviderCredentialFreshnessError,
} from "#outer/credentials/provider-credential-freshness"
import { ProductDistributionService } from "#outer/distribution/product-distribution"
import { HostHttpFetch } from "#outer/egress/host-http-fetch"
import { responseContainsCredential } from "@outermachines/visor/swap/response-scan"
import { OuterUsersRepository } from "#outer/users/repository"
import * as Crypto from "@outer/utils/crypto"

const StringRecordSchema = Schema.Record(Schema.String, Schema.String)
const JsonArraySchema = Schema.Array(Schema.Json)
const JsonObjectSchema = Schema.Record(Schema.String, Schema.Json)
const decodeJsonString = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Json),
)
const CredentialHeaderNames = new Set([
  "authorization",
  "proxy-authorization",
  "x-api-key",
  "api-key",
  "x-auth-token",
  "cookie",
])
const PluginHostHttpMultipartPartSchema = Schema.Struct({
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512)),
  valueBase64: Schema.String,
  filename: Schema.optional(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1024)),
  ),
  contentType: Schema.optional(
    Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(512),
      Schema.isPattern(/^[^\r\n]+$/u),
    ),
  ),
})
const PluginHostHttpRequestSchema = Schema.Struct({
  url: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(8192)),
  method: Schema.optional(Schema.String.check(Schema.isMinLength(1))),
  headers: Schema.optional(StringRecordSchema),
  bodyBase64: Schema.optional(Schema.String),
  multipart: Schema.optional(
    Schema.Array(PluginHostHttpMultipartPartSchema).check(
      Schema.isMaxLength(256),
    ),
  ),
  timeoutMs: Schema.optional(
    Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(60_000),
    ),
  ),
  maximumResponseBytes: Schema.optional(
    Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(64 * 1024 * 1024),
    ),
  ),
  credentialRefs: Schema.Array(ExecutionCredentialRefSchema).check(
    Schema.isMaxLength(32),
  ),
})

type PluginHostHttpRequest = Schema.Schema.Type<
  typeof PluginHostHttpRequestSchema
>

type PluginHostHttpCaller = {
  readonly pluginId: string
  readonly pluginKey: string
  readonly artifactFingerprint: string
  readonly principalFingerprint: string
  readonly authority: RuntimeExecutableAuthorityScope
}

export class PluginHostHttpError extends Data.TaggedError(
  "PluginHostHttpError",
)<{
  readonly code:
    | "credential_refused"
    | "invalid_request"
    | "request_failed"
    | "unsupported_substitution"
  readonly message: string
  readonly cause?: unknown
}> {}

type PluginHostHttpApi = {
  readonly fetch: (input: {
    readonly request: unknown
    readonly caller: PluginHostHttpCaller
    readonly credentialOwner?: {
      readonly personId: string
      readonly ownerPrincipal: OwnerPrincipalRef
    }
    readonly evidenceTaskId?: string
  }) => Effect.Effect<
    {
      readonly status: number
      readonly statusText: string
      readonly headers: Readonly<Record<string, string>>
      readonly bodyBase64: string
      readonly receiptIds: ReadonlyArray<string>
    },
    PluginHostHttpError
  >
}

export class PluginHostHttp extends Context.Service<
  PluginHostHttp,
  PluginHostHttpApi
>()("@outer/distro/PluginHostHttp") {}

function hostError(
  code: PluginHostHttpError["code"],
  message: string,
  cause?: unknown,
) {
  return new PluginHostHttpError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

function authorityOwner(
  authority: RuntimeExecutableAuthorityScope,
): OwnerPrincipalRef | null {
  return authority.kind === "gateway"
    ? null
    : (authority.ownerPrincipal ?? null)
}

function enrolledRoute(input: {
  readonly caller: PluginHostHttpCaller
  readonly url: URL
  readonly method: string
  readonly locations: ReadonlyArray<CredentialLocation["location"]>
  readonly adapters: ReadonlyArray<{
    readonly pluginId: string
    readonly artifactFingerprint: string
    readonly routes: ReadonlyArray<{
      readonly scheme: "http" | "https"
      readonly hostname: string
      readonly port: number
      readonly methods: ReadonlyArray<string>
      readonly pathPrefix: string
      readonly credentialLocations: ReadonlyArray<
        CredentialLocation["location"]
      >
    }>
  }>
}) {
  const scheme = input.url.protocol === "https:" ? "https" : "http"
  const port = input.url.port
    ? Number(input.url.port)
    : scheme === "https"
      ? 443
      : 80
  if (
    /%(?:2f|5c|2e|25)/iu.test(input.url.pathname) ||
    input.url.pathname.includes("\\")
  ) {
    return undefined
  }
  return input.adapters
    .filter(
      (adapter) =>
        adapter.pluginId === input.caller.pluginId &&
        adapter.artifactFingerprint === input.caller.artifactFingerprint,
    )
    .flatMap((adapter) => adapter.routes)
    .find((route) => {
      const pathMatches = route.pathPrefix.endsWith("/")
        ? input.url.pathname.startsWith(route.pathPrefix)
        : input.url.pathname === route.pathPrefix ||
          input.url.pathname.startsWith(`${route.pathPrefix}/`)
      return (
        route.scheme === scheme &&
        route.hostname === input.url.hostname.toLowerCase() &&
        route.port === port &&
        route.methods.includes(input.method) &&
        pathMatches &&
        input.locations.every((location) =>
          route.credentialLocations.includes(location),
        )
      )
    })
}

function placeholder(ref: ExecutionCredentialRef) {
  return `{{OUTER_CREDENTIAL_SLOT:${ref.credentialRefId}}}`
}

function escapePointer(value: string) {
  return value.replaceAll("~", "~0").replaceAll("/", "~1")
}

type CredentialLocation = {
  readonly ref: ExecutionCredentialRef
  readonly location:
    | "authorization_header"
    | "named_header"
    | "query_parameter"
    | "request_body_field"
  readonly locationName: string
}

type DecodedMultipartPart = {
  readonly name: string
  readonly value: Uint8Array
  readonly filename?: string
  readonly contentType?: string
}

function jsonCredentialLocations(
  value: Schema.Json,
  refs: ReadonlyArray<ExecutionCredentialRef>,
  path = "",
): ReadonlyArray<CredentialLocation> {
  if (Schema.is(Schema.String)(value)) {
    return refs.flatMap((ref) =>
      value.includes(placeholder(ref))
        ? [
            {
              ref,
              location: "request_body_field" as const,
              locationName: path || "/",
            },
          ]
        : [],
    )
  }
  if (Schema.is(JsonArraySchema)(value)) {
    return value.flatMap((entry, index) =>
      jsonCredentialLocations(entry, refs, `${path}/${index}`),
    )
  }
  if (!Schema.is(JsonObjectSchema)(value)) return []
  return Object.entries(value).flatMap(([key, entry]) =>
    jsonCredentialLocations(entry, refs, `${path}/${escapePointer(key)}`),
  )
}

function locations(input: {
  readonly request: PluginHostHttpRequest
  readonly url: URL
  readonly body: Uint8Array | undefined
  readonly multipart: ReadonlyArray<DecodedMultipartPart>
}) {
  const rawForbiddenUrlLocations = `${input.url.origin}${input.url.username}${input.url.password}${input.url.pathname}${input.url.hash}`
  let forbiddenUrlLocations = rawForbiddenUrlLocations
  try {
    forbiddenUrlLocations = decodeURIComponent(rawForbiddenUrlLocations)
  } catch {
    // Check raw string when percent-encoding is malformed.
  }
  if (
    input.request.credentialRefs.some(
      (ref) =>
        rawForbiddenUrlLocations.includes(placeholder(ref)) ||
        forbiddenUrlLocations.includes(placeholder(ref)),
    )
  ) {
    throw hostError(
      "unsupported_substitution",
      "Credential slots are unsupported in URL authority, path, and fragment locations.",
    )
  }
  const output: CredentialLocation[] = []
  for (const [name, value] of Object.entries(input.request.headers ?? {})) {
    for (const ref of input.request.credentialRefs) {
      if (!value.includes(placeholder(ref))) continue
      output.push({
        ref,
        location:
          name.toLowerCase() === "authorization"
            ? "authorization_header"
            : "named_header",
        locationName: name.toLowerCase(),
      })
    }
  }
  for (const [name, value] of input.url.searchParams) {
    for (const ref of input.request.credentialRefs) {
      if (!value.includes(placeholder(ref))) continue
      output.push({
        ref,
        location: "query_parameter",
        locationName: name,
      })
    }
  }
  if (input.body) {
    const bodyText = new TextDecoder().decode(input.body)
    const containsPlaceholder = input.request.credentialRefs.some((ref) =>
      bodyText.includes(placeholder(ref)),
    )
    if (containsPlaceholder) {
      let decoded: Schema.Json
      try {
        decoded = decodeJsonString(bodyText)
      } catch (cause) {
        throw hostError(
          "unsupported_substitution",
          "Credential substitution in plugin HTTP bodies requires bounded JSON.",
          cause,
        )
      }
      output.push(
        ...jsonCredentialLocations(decoded, input.request.credentialRefs),
      )
    }
  }
  for (const [index, part] of input.multipart.entries()) {
    const value = new TextDecoder().decode(part.value)
    for (const ref of input.request.credentialRefs) {
      if (!value.includes(placeholder(ref))) continue
      output.push({
        ref,
        location: "request_body_field",
        locationName: `/multipart/${index}`,
      })
    }
  }
  const serialized = JSON.stringify({
    url: input.url.toString(),
    headers: input.request.headers ?? {},
    body: input.body ? new TextDecoder().decode(input.body) : "",
    multipart: input.multipart.map((part) => ({
      name: part.name,
      value: new TextDecoder().decode(part.value),
      filename: part.filename,
      contentType: part.contentType,
    })),
  })
  for (const marker of serialized.matchAll(
    /\{\{OUTER_CREDENTIAL_SLOT:([^}]+)\}\}/gu,
  )) {
    const markerId = marker[1]
    if (
      !input.request.credentialRefs.some(
        (ref) => ref.credentialRefId === markerId,
      )
    ) {
      throw hostError(
        "credential_refused",
        "Plugin HTTP referenced a credential slot outside its projected public refs.",
      )
    }
  }
  const usedRefIds = new Set(output.map((entry) => entry.ref.credentialRefId))
  if (
    input.request.credentialRefs.some(
      (ref) => !usedRefIds.has(ref.credentialRefId),
    )
  ) {
    throw hostError(
      "credential_refused",
      "Plugin HTTP supplied an unused credential ref.",
    )
  }
  return output
}

function credentialValue(credential: {
  readonly type: "api_key" | "oauth"
  readonly key?: string
  readonly access?: string
}) {
  const value =
    credential.type === "api_key" ? credential.key : credential.access
  if (!value) {
    throw hostError(
      "credential_refused",
      "The enrolled host credential has no usable request value.",
    )
  }
  return value
}

function replaceJson(
  value: Schema.Json,
  replacements: ReadonlyMap<string, string>,
): Schema.Json {
  if (Schema.is(Schema.String)(value)) {
    let result = value
    for (const [marker, replacement] of replacements) {
      result = result.replaceAll(marker, replacement)
    }
    return result
  }
  if (Schema.is(JsonArraySchema)(value))
    return value.map((entry) => replaceJson(entry, replacements))
  if (!Schema.is(JsonObjectSchema)(value)) return value
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      replaceJson(entry, replacements),
    ]),
  )
}

function substitute(input: {
  readonly request: PluginHostHttpRequest
  readonly replacements: ReadonlyMap<string, string>
  readonly body: Uint8Array | undefined
  readonly multipart: ReadonlyArray<DecodedMultipartPart>
  readonly multipartBoundary: string | undefined
}) {
  const replaceText = (value: string) => {
    let result = value
    for (const [marker, replacement] of input.replacements) {
      result = result.replaceAll(marker, replacement)
    }
    return result
  }
  let body = input.body
  if (body && input.replacements.size > 0) {
    const bodyText = new TextDecoder().decode(body)
    if (
      [...input.replacements.keys()].some((marker) => bodyText.includes(marker))
    ) {
      body = new TextEncoder().encode(
        JSON.stringify(
          replaceJson(decodeJsonString(bodyText), input.replacements),
        ),
      )
    }
  }
  const headers = Object.fromEntries(
    Object.entries(input.request.headers ?? {}).map(([name, value]) => [
      name,
      replaceText(value),
    ]),
  )
  if (input.multipart.length > 0) {
    if (!input.multipartBoundary) {
      throw hostError(
        "request_failed",
        "Plugin HTTP multipart boundary authority is unavailable.",
      )
    }
    const boundary = input.multipartBoundary
    const chunks: Uint8Array[] = []
    const pushText = (value: string) =>
      chunks.push(new TextEncoder().encode(value))
    const escapeDisposition = (value: string) =>
      value
        .replaceAll("\\", "_")
        .replaceAll('"', "_")
        .replaceAll("\r", "_")
        .replaceAll("\n", "_")
    for (const part of input.multipart) {
      pushText(`--${boundary}\r\n`)
      pushText(
        `Content-Disposition: form-data; name="${escapeDisposition(part.name)}"${
          part.filename
            ? `; filename="${escapeDisposition(part.filename)}"`
            : ""
        }\r\n`,
      )
      if (part.contentType) {
        if (/[\r\n]/u.test(part.contentType)) {
          throw hostError(
            "invalid_request",
            "Plugin HTTP multipart content-type must not contain CR or LF.",
          )
        }
        pushText(`Content-Type: ${part.contentType}\r\n`)
      }
      pushText("\r\n")
      const partText = new TextDecoder().decode(part.value)
      chunks.push(
        [...input.replacements.keys()].some((marker) =>
          partText.includes(marker),
        )
          ? new TextEncoder().encode(replaceText(partText))
          : part.value,
      )
      pushText("\r\n")
    }
    pushText(`--${boundary}--\r\n`)
    const byteLength = chunks.reduce(
      (total, chunk) => total + chunk.byteLength,
      0,
    )
    body = new Uint8Array(byteLength)
    let offset = 0
    for (const chunk of chunks) {
      body.set(chunk, offset)
      offset += chunk.byteLength
    }
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === "content-type") delete headers[key]
    }
    headers["content-type"] = `multipart/form-data; boundary=${boundary}`
  }
  const queryStart = input.request.url.indexOf("?")
  let url = input.request.url
  if (queryStart >= 0 && input.replacements.size > 0) {
    const fragmentStart = input.request.url.indexOf("#", queryStart)
    const queryEnd =
      fragmentStart < 0 ? input.request.url.length : fragmentStart
    const query = new URLSearchParams(
      input.request.url.slice(queryStart + 1, queryEnd),
    )
    const substitutedQuery = new URLSearchParams()
    for (const [name, value] of query)
      substitutedQuery.append(name, replaceText(value))
    url = `${input.request.url.slice(0, queryStart + 1)}${substitutedQuery.toString()}${input.request.url.slice(queryEnd)}`
  }
  return {
    url,
    headers,
    body,
  }
}

export const pluginHostHttpLayer = Layer.effect(
  PluginHostHttp,
  Effect.gen(function* () {
    const credentials = yield* HostCredentialAuthority
    const http = yield* HostHttpFetch
    const distribution = yield* ProductDistributionService
    const effectCrypto = yield* Crypto.Crypto
    const freshness = yield* ProviderCredentialFreshness
    const users = yield* OuterUsersRepository
    const currentRefs = (personId: string) =>
      users.listProviderAuth(personId).pipe(
        Effect.map(
          (records) =>
            new Map(
              records.flatMap((record) => {
                const profile = executionProviderAuthProfile(record)
                return profile.credentialRef === null
                  ? []
                  : [
                      [
                        profile.credentialRef.credentialRefId,
                        {
                          ref: profile.credentialRef,
                          oauth: profile.credentialType === "oauth",
                        },
                      ] as const,
                    ]
              }),
            ),
        ),
      )
    const signInRefusal = (error: ProviderCredentialFreshnessError) =>
      error.code === "refresh_failed"
        ? Effect.fail(
            hostError(
              "request_failed",
              `The ${error.providerId} sign-in could not be refreshed just now.`,
              error,
            ),
          )
        : Effect.succeed(false)
    return PluginHostHttp.of({
      fetch: ({
        request: rawRequest,
        caller,
        credentialOwner,
        evidenceTaskId,
      }) =>
        Effect.gen(function* () {
          const request = yield* Schema.decodeUnknownEffect(
            PluginHostHttpRequestSchema,
            { onExcessProperty: "error" },
          )(rawRequest)
          const method = (request.method ?? "GET").toUpperCase()
          let parsed: URL
          try {
            parsed = new URL(request.url)
          } catch (cause) {
            return yield* Effect.fail(
              hostError(
                "invalid_request",
                "Plugin HTTP URL is invalid.",
                cause,
              ),
            )
          }
          if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            return yield* Effect.fail(
              hostError(
                "invalid_request",
                "Plugin HTTP supports only HTTP(S) destinations.",
              ),
            )
          }
          const body = request.bodyBase64
            ? Uint8Array.from(Buffer.from(request.bodyBase64, "base64"))
            : undefined
          if (
            request.bodyBase64 !== undefined &&
            request.multipart !== undefined
          ) {
            return yield* Effect.fail(
              hostError(
                "invalid_request",
                "Plugin HTTP accepts either a byte body or multipart parts, not both.",
              ),
            )
          }
          if (
            request.bodyBase64 !== undefined &&
            Buffer.from(body ?? []).toString("base64") !== request.bodyBase64
          ) {
            return yield* Effect.fail(
              hostError(
                "invalid_request",
                "Plugin HTTP request body must be canonical base64.",
              ),
            )
          }
          const multipart = yield* Effect.forEach(
            request.multipart ?? [],
            (part) =>
              Effect.try({
                try: (): DecodedMultipartPart => {
                  const value = Uint8Array.from(
                    Buffer.from(part.valueBase64, "base64"),
                  )
                  if (
                    Buffer.from(value).toString("base64") !== part.valueBase64
                  ) {
                    throw new TypeError(
                      "Multipart value is not canonical base64.",
                    )
                  }
                  const decodedPart = {
                    name: part.name,
                    value,
                    filename: part.filename,
                    contentType: part.contentType,
                  } satisfies DecodedMultipartPart
                  return decodedPart
                },
                catch: (cause) =>
                  hostError(
                    "invalid_request",
                    "Plugin HTTP multipart data is invalid.",
                    cause,
                  ),
              }),
          )
          const requestBytes =
            (body?.byteLength ?? 0) +
            multipart.reduce((total, part) => total + part.value.byteLength, 0)
          if (requestBytes > 16 * 1024 * 1024) {
            return yield* Effect.fail(
              hostError(
                "invalid_request",
                "Plugin HTTP request body is too large.",
              ),
            )
          }
          if ((body?.byteLength ?? 0) > 16 * 1024 * 1024) {
            return yield* Effect.fail(
              hostError(
                "invalid_request",
                "Plugin HTTP request body is too large.",
              ),
            )
          }
          const bindings = yield* Effect.try({
            try: () => locations({ request, url: parsed, body, multipart }),
            catch: (cause) =>
              cause instanceof PluginHostHttpError
                ? cause
                : hostError(
                    "unsupported_substitution",
                    "Plugin HTTP credential substitution is invalid.",
                    cause,
                  ),
          })
          const unboundCredentialHeader = Object.keys(
            request.headers ?? {},
          ).find(
            (name) =>
              CredentialHeaderNames.has(name.toLowerCase()) &&
              !bindings.some(
                (binding) =>
                  binding.locationName === name.toLowerCase() &&
                  (binding.location === "authorization_header" ||
                    binding.location === "named_header"),
              ),
          )
          if (unboundCredentialHeader) {
            return yield* Effect.fail(
              hostError(
                "credential_refused",
                `Plugin HTTP credential header ${unboundCredentialHeader.toLowerCase()} must use an admitted credential slot.`,
              ),
            )
          }
          const ownerPrincipal = authorityOwner(caller.authority)
          const personId = credentialOwner?.personId ?? null
          const enrolled = enrolledRoute({
            caller,
            url: parsed,
            method,
            locations: bindings.map((binding) => binding.location),
            adapters: distribution.credentialHttpAdapters,
          })
          if (
            bindings.length > 0 &&
            (!personId ||
              !credentialOwner ||
              !ownerPrincipal ||
              !ownerPrincipalRefsEqual(
                credentialOwner.ownerPrincipal,
                ownerPrincipal,
              ))
          ) {
            return yield* Effect.fail(
              hostError(
                "credential_refused",
                "Credentialed plugin HTTP requires an exact host-bound local user and owner authority.",
              ),
            )
          }
          if (bindings.length > 0 && !enrolled) {
            return yield* Effect.fail(
              hostError(
                "credential_refused",
                "The active product does not enroll this artifact, route, method, and credential location.",
              ),
            )
          }
          const attemptId =
            caller.authority.kind === "attempt"
              ? caller.authority.attemptId
              : `plugin-operation:${caller.pluginId}:${yield* effectCrypto.randomUUIDv4}`
          const cellId = `plugin-cell:${caller.principalFingerprint}`
          const taskId =
            caller.authority.kind === "attempt"
              ? (caller.authority.taskId ?? evidenceTaskId)
              : evidenceTaskId
          const credentialTaskId =
            taskId ??
            `plugin-task:${caller.pluginId}:${caller.principalFingerprint}`
          const egressAttemptId =
            caller.authority.kind === "attempt" && caller.authority.attemptId
              ? caller.authority.attemptId
              : `plugin-attempt:${yield* effectCrypto.randomUUIDv4}`
          const scheme = parsed.protocol === "https:" ? "https" : "http"
          const port = parsed.port
            ? Number(parsed.port)
            : scheme === "https"
              ? 443
              : 80
          const send = (
            refs: ReadonlyMap<string, { readonly ref: ExecutionCredentialRef }>,
            exchangeId: string,
          ) =>
            Effect.gen(function* () {
              const sendNow = new Date()
              const credentialRequestId = yield* effectCrypto.randomUUIDv4
              const spent = bindings.map((binding, index) => ({
                commandId: `credential-command:plugin-http:${exchangeId}:${credentialRequestId}:${index + 1}`,
                idempotencyKey: `plugin-http:mint:${exchangeId}:${credentialRequestId}:${index + 1}`,
                grantId: `credential-grant:plugin-http:${exchangeId}:${credentialRequestId}:${index + 1}`,
                personId: personId!,
                spaceId:
                  caller.authority.kind === "space" ||
                  caller.authority.kind === "attempt"
                    ? (caller.authority.spaceId ?? "plugin-space:global")
                    : "plugin-space:global",
                taskId: credentialTaskId,
                attemptId,
                cellId,
                credentialRef:
                  refs.get(binding.ref.credentialRefId)?.ref ?? binding.ref,
                slotId: `slot:plugin-http:${exchangeId}:${credentialRequestId}:${index + 1}`,
                scope: Schema.decodeUnknownSync(ExecutionCredentialScopeSchema)(
                  {
                    kind: "http_request",
                    destinationId: `plugin-http:${caller.pluginId}`,
                    scheme,
                    hostname: parsed.hostname.toLowerCase(),
                    port,
                    method,
                    path: parsed.pathname,
                    location: binding.location,
                    locationName: binding.locationName,
                  },
                ),
                issuedAt: sendNow.toISOString(),
                expiresAt: new Date(
                  sendNow.getTime() +
                    Math.min(request.timeoutMs ?? 30_000, 60_000),
                ).toISOString(),
              }))
              const replacements = new Map<string, string>()
              const rejectedAccess = new Map<string, string>()
              yield* credentials.withSpentGrants({
                grants: spent,
                use: (revealed) =>
                  Effect.sync(() => {
                    for (const [index, credential] of revealed.entries()) {
                      const value = credentialValue(credential)
                      replacements.set(placeholder(bindings[index]!.ref), value)
                      if (credential.type === "oauth")
                        rejectedAccess.set(
                          spent[index]!.credentialRef.providerId,
                          value,
                        )
                    }
                  }),
              })
              const multipartBoundary =
                multipart.length > 0
                  ? `outer-${Array.from(
                      yield* effectCrypto.randomBytes(24),
                      (byte) => byte.toString(16).padStart(2, "0"),
                    ).join("")}`
                  : undefined
              const substituted = yield* Effect.try({
                try: () =>
                  substitute({
                    request,
                    replacements,
                    body,
                    multipart,
                    multipartBoundary,
                  }),
                catch: (cause) =>
                  hostError(
                    "unsupported_substitution",
                    "Plugin HTTP credential substitution failed safely.",
                    cause,
                  ),
              })
              const credentialHeaderNames = new Set(
                bindings.flatMap((binding) =>
                  binding.location === "authorization_header" ||
                  binding.location === "named_header"
                    ? [binding.locationName.toLowerCase()]
                    : [],
                ),
              )
              const credentialHeaders = Object.fromEntries(
                Object.entries(substituted.headers).filter(([name]) =>
                  credentialHeaderNames.has(name.toLowerCase()),
                ),
              )
              const publicHeaders = Object.fromEntries(
                Object.entries(substituted.headers).filter(
                  ([name]) => !credentialHeaderNames.has(name.toLowerCase()),
                ),
              )
              const policy = Schema.decodeUnknownSync(
                ExecutionDestinationPolicySchema,
              )({
                schemaVersion: EXECUTION_EGRESS_SCHEMA_VERSION,
                policyId: "destination-policy:plugin-public-http",
                version: 1,
                publicDestinations: "allow",
                allowedSchemes: ["http", "https"],
                allowedPorts: [
                  ...new Set([80, 443, ...(enrolled ? [port] : [])]),
                ],
                controlPlaneHostnames: [],
                mixedAddressSets: "deny",
                redirectLimit: 5,
              })
              const result = yield* http.fetch({
                taskId,
                attemptId,
                cellId,
                egressAttemptId: exchangeId,
                url: substituted.url,
                method,
                headers: publicHeaders,
                credentialHeaders:
                  Object.keys(credentialHeaders).length > 0
                    ? credentialHeaders
                    : undefined,
                credentialed: bindings.length > 0,
                body: substituted.body,
                policy,
                internalGrant: enrolled
                  ? Schema.decodeUnknownSync(
                      ExecutionInternalDestinationGrantSchema,
                    )({
                      schemaVersion: EXECUTION_EGRESS_SCHEMA_VERSION,
                      grantId: `internal-destination-grant:plugin-http:${exchangeId}`,
                      attemptId,
                      cellId,
                      hostname: parsed.hostname.toLowerCase(),
                      port,
                      scheme,
                      method,
                      normalizedPath: parsed.pathname,
                      expiresAt: new Date(
                        sendNow.getTime() +
                          Math.min(request.timeoutMs ?? 30_000, 60_000),
                      ).toISOString(),
                    })
                  : null,
                credentialSlotIds: spent.map((entry) => entry.slotId),
                credentialGrantIds: spent.map((entry) => entry.grantId),
                enforcement: "cooperative",
                limits: {
                  requestBytes: 16 * 1024 * 1024,
                  responseBytes:
                    request.maximumResponseBytes ?? 8 * 1024 * 1024,
                  durationMilliseconds: request.timeoutMs ?? 30_000,
                },
              })
              if (
                responseContainsCredential({
                  body: result.body,
                  headers: result.headers,
                  credentials: [
                    ...replacements.values(),
                    ...Object.values(credentialHeaders),
                  ],
                })
              ) {
                return yield* Effect.fail(
                  hostError(
                    "request_failed",
                    "Upstream credential reflection was refused.",
                  ),
                )
              }
              return { result, rejectedAccess }
            })
          const owner = personId ?? ""
          const before =
            bindings.length === 0
              ? new Map<
                  string,
                  {
                    readonly ref: ExecutionCredentialRef
                    readonly oauth: boolean
                  }
                >()
              : yield* currentRefs(owner)
          const oauthProviderIds = new Set(
            bindings.flatMap((binding) =>
              before.get(binding.ref.credentialRefId)?.oauth === true
                ? [binding.ref.providerId]
                : [],
            ),
          )
          for (const providerId of oauthProviderIds)
            yield* freshness
              .ensureFresh({ personId: owner, providerId })
              .pipe(
                Effect.catchTag(
                  "ProviderCredentialFreshnessError",
                  signInRefusal,
                ),
              )
          const sendFresh = (exchangeId: string) => {
            const current = currentRefs(owner).pipe(
              Effect.flatMap((refs) => send(refs, exchangeId)),
            )
            return current.pipe(
              Effect.catchIf(
                (error) =>
                  error instanceof HostCredentialAuthorityError &&
                  error.code === "credential_version_mismatch",
                () => current,
              ),
            )
          }
          const first = yield* oauthProviderIds.size === 0
            ? send(before, egressAttemptId)
            : sendFresh(egressAttemptId)
          const refreshed =
            first.result.status === 401 &&
            (yield* Effect.forEach(
              [...first.rejectedAccess],
              ([providerId, rejectedAccess]) =>
                freshness
                  .refreshAfterUnauthorized({
                    personId: owner,
                    providerId,
                    rejectedAccess,
                  })
                  .pipe(
                    Effect.as(true),
                    Effect.catchTag(
                      "ProviderCredentialFreshnessError",
                      signInRefusal,
                    ),
                  ),
            )).includes(true)
          const result = refreshed
            ? (yield* sendFresh(`${egressAttemptId}:after-unauthorized`)).result
            : first.result
          return {
            status: result.status,
            statusText: STATUS_CODES[result.status] ?? "",
            headers: result.headers,
            bodyBase64: Buffer.from(result.body).toString("base64"),
            receiptIds: refreshed
              ? [...first.result.receiptIds, ...result.receiptIds]
              : result.receiptIds,
          }
        }).pipe(
          Effect.provideService(Crypto.Crypto, effectCrypto),
          Effect.mapError((cause) =>
            cause instanceof PluginHostHttpError
              ? cause
              : hostError(
                  "request_failed",
                  "Plugin HTTP request failed through host authority.",
                  cause,
                ),
          ),
        ),
    })
  }),
)
