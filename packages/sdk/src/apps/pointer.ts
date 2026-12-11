import { Schema } from "effect"
import type {
  OuterBoundaryRecord,
  OuterBoundaryValue,
  OuterGatewayPointer,
} from "#types.js"
import { GATEWAY_HOST_REGISTRATION_SCHEMA_VERSION } from "@outer/gate/host"

const REMOTE_POINTER_PATH = "/gateway/v1/computers/pointer"

const NonEmptyString = Schema.Trim.check(Schema.isMinLength(1))
const PositiveInteger = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
)
const HttpUrlString = Schema.Trim.check(
  Schema.isPattern(/^https?:\/\/[^\s/?#]+[^\s]*$/),
)
const Sha256ContentAddress = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/),
)

const RemoteGatewayPointerDocumentSchema = Schema.Struct({
  schemaVersion: Schema.Literal(GATEWAY_HOST_REGISTRATION_SCHEMA_VERSION),
  version: Schema.Literal(3),
  url: HttpUrlString,
  identity: Schema.Struct({
    releaseVersion: NonEmptyString,
    sourceRevision: NonEmptyString,
    gatewayContractVersion: NonEmptyString,
    executableSha256: Sha256ContentAddress,
  }),
  instanceId: NonEmptyString,
  successorOfInstanceId: Schema.NullOr(NonEmptyString),
  epoch: PositiveInteger,
  readiness: Schema.Literals(["starting", "ready", "terminated"]),
  lifetime: Schema.Struct({
    kind: Schema.Literals(["foreground", "service"]),
    relationship: Schema.Literals(["owned", "foreign"]),
    label: NonEmptyString,
  }),
  holderId: NonEmptyString,
  computerId: NonEmptyString,
  pid: PositiveInteger,
  updatedAt: NonEmptyString,
})
type RemoteGatewayPointerDocument = Schema.Schema.Type<
  typeof RemoteGatewayPointerDocumentSchema
>

const RemotePointerEnvelopeSchema = Schema.Struct({
  ok: Schema.Literal(true),
  data: Schema.Struct({
    pointer: RemoteGatewayPointerDocumentSchema,
  }),
})

const decodeRemotePointerEnvelope = Schema.decodeUnknownSync(
  RemotePointerEnvelopeSchema,
)

export type GatewayPointerCredentialSource =
  | string
  | {
      readonly token?: string | null
      readonly get?: () =>
        | string
        | { readonly token?: string | null }
        | null
        | undefined
        | Promise<
            string | { readonly token?: string | null } | null | undefined
          >
    }
  | (() =>
      | string
      | { readonly token?: string | null }
      | null
      | undefined
      | Promise<string | { readonly token?: string | null } | null | undefined>)

export type GatewayPointerRemoteOptions = {
  /**
   * The paired/profile gateway base URL used to read the network pointer.
   * It can itself be a pointer; the network document takes precedence over
   * the optional local fallback once this base is reachable.
   */
  readonly gateway: string | OuterGatewayPointer
  /** Bearer computer credential with `computer.pointer.read` scope. */
  readonly credential: GatewayPointerCredentialSource
  readonly fetch?: typeof fetch
  /**
   * Optional local profile fallback. Node/Bun hosts construct this through
   * `makeSubstrateGatewayPointer` from `@outer/sdk/apps/substrate`; the general
   * paired-app entry intentionally has no substrate dependency. Used only when
   * the remote base is absent or the remote gateway has no pointer document
   * (404). Auth, stale, and invalid-document failures stay typed so callers can
   * render them.
   */
  readonly fallback?: string | OuterGatewayPointer
  /** Reject remote documents older than the caller's known epoch. */
  readonly minimumEpoch?: number
}

export type GatewayPointerRemoteErrorCode =
  | "gateway_remote_pointer_unconfigured"
  | "gateway_remote_pointer_token_missing"
  | "gateway_remote_pointer_fetch_unavailable"
  | "gateway_remote_pointer_http_failed"
  | "gateway_remote_pointer_document_invalid"
  | "gateway_pointer_stale"

export class GatewayPointerRemoteError extends Error {
  readonly code: GatewayPointerRemoteErrorCode
  readonly status?: number
  readonly details?: OuterBoundaryRecord

  constructor(input: {
    readonly code: GatewayPointerRemoteErrorCode
    readonly message: string
    readonly status?: number
    readonly details?: OuterBoundaryRecord
  }) {
    super(input.message)
    this.name = "GatewayPointerRemoteError"
    this.code = input.code
    this.status = input.status
    this.details = input.details
  }
}

function asPointer(input: string | OuterGatewayPointer): OuterGatewayPointer {
  return typeof input === "string" ? GatewayPointer.fixed(input) : input
}

async function resolvePointer(
  input: string | OuterGatewayPointer | undefined,
): Promise<string | null | undefined> {
  return input === undefined ? null : await asPointer(input).resolve()
}

async function resolveCredentialToken(
  source: GatewayPointerCredentialSource,
): Promise<string | null> {
  const resolved =
    typeof source === "function"
      ? await source()
      : typeof source === "object" && source.get
        ? await source.get()
        : source
  const token =
    typeof resolved === "string"
      ? resolved
      : typeof resolved === "object" && resolved !== null
        ? resolved.token
        : null
  const trimmed = token?.trim()
  return trimmed ? trimmed : null
}

function pointerFetchUrl(gateway: string): string {
  return new URL(REMOTE_POINTER_PATH, gateway).toString()
}

function responseMessage(body: OuterBoundaryValue, fallback: string): string {
  if (body && typeof body === "object") {
    // SAFETY: The surrounding guards or construction establish the asserted SDK boundary shape.
    const message = (body as { readonly message?: OuterBoundaryValue }).message
    if (typeof message === "string" && message.trim()) return message
    // SAFETY: The surrounding guards or construction establish the asserted SDK boundary shape.
    const error = (body as { readonly error?: OuterBoundaryValue }).error
    if (typeof error === "string" && error.trim()) return error
  }
  return fallback
}

function remoteErrorFromHttp(input: {
  readonly body: OuterBoundaryValue
  readonly status: number
  readonly url: string
}): GatewayPointerRemoteError {
  const message = responseMessage(
    input.body,
    `Gateway pointer fetch failed with HTTP ${input.status}.`,
  )
  return new GatewayPointerRemoteError({
    code: message.includes("gateway_pointer_stale")
      ? "gateway_pointer_stale"
      : "gateway_remote_pointer_http_failed",
    message,
    status: input.status,
    details: { url: input.url },
  })
}

function decodeRemotePointer(
  body: OuterBoundaryValue,
): RemoteGatewayPointerDocument {
  try {
    return decodeRemotePointerEnvelope(body).data.pointer
  } catch (cause) {
    throw new GatewayPointerRemoteError({
      code: "gateway_remote_pointer_document_invalid",
      message: "Remote gateway pointer response is not decodable.",
      details: { cause: String(cause) },
    })
  }
}

async function readJson(response: Response): Promise<OuterBoundaryValue> {
  try {
    return await response.json()
  } catch {
    return null
  }
}

/**
 * Gateway pointer sources for `OuterApp.make({ gateway })` — target
 * architecture §13 client discovery. Clients consult a pointer to find the
 * *current* gateway and follow it across relocation (a new dev port, a
 * substrate handoff) without reconfiguration. Plain interfaces; no Effect.
 */
export const GatewayPointer = {
  /** A constant gateway URL presented through the pointer interface. */
  fixed(url: string): OuterGatewayPointer {
    return { resolve: () => url }
  },

  /**
   * Reads the computer-token protected network pointer from a paired/profile
   * gateway. Network resolution has precedence; the optional fallback is for
   * local profiles that still read `gateway.pointer` from the substrate root.
   */
  remote(options: GatewayPointerRemoteOptions): OuterGatewayPointer {
    return {
      resolve: async () => {
        const remoteBase = await resolvePointer(options.gateway)
        if (!remoteBase) return await resolvePointer(options.fallback)
        const token = await resolveCredentialToken(options.credential)
        if (!token) {
          throw new GatewayPointerRemoteError({
            code: "gateway_remote_pointer_token_missing",
            message:
              "Remote gateway pointer fetch requires a computer credential.",
          })
        }
        const fetchFn = options.fetch ?? globalThis.fetch
        if (!fetchFn) {
          throw new GatewayPointerRemoteError({
            code: "gateway_remote_pointer_fetch_unavailable",
            message: "fetch is not available for remote gateway pointer reads.",
          })
        }
        const url = pointerFetchUrl(remoteBase)
        const remoteUrl = new URL(url)
        const response = await fetchFn(url, {
          headers: { authorization: `Bearer ${token}` },
          redirect: "error",
          signal: AbortSignal.timeout(15_000),
        })
        if (response.status === 404) {
          await response.body?.cancel().catch(() => undefined)
          return await resolvePointer(options.fallback)
        }
        const body = await readJson(response)
        if (!response.ok) {
          throw remoteErrorFromHttp({ body, status: response.status, url })
        }
        const pointer = decodeRemotePointer(body)
        if (
          remoteUrl.protocol === "https:" &&
          URL.canParse(pointer.url) &&
          new URL(pointer.url).protocol === "http:"
        ) {
          throw new GatewayPointerRemoteError({
            code: "gateway_pointer_stale",
            message:
              "Remote HTTPS gateway pointer refused downgrade to cleartext HTTP.",
            details: { pointerUrl: pointer.url },
          })
        }
        if (pointer.readiness !== "ready") {
          throw new GatewayPointerRemoteError({
            code: "gateway_pointer_stale",
            message: "Remote gateway host registration is not ready.",
            details: {
              instanceId: pointer.instanceId,
              readiness: pointer.readiness,
            },
          })
        }
        if (
          options.minimumEpoch !== undefined &&
          pointer.epoch < options.minimumEpoch
        ) {
          throw new GatewayPointerRemoteError({
            code: "gateway_pointer_stale",
            message: "Remote gateway pointer epoch is stale.",
            details: {
              minimumEpoch: options.minimumEpoch,
              pointerEpoch: pointer.epoch,
            },
          })
        }
        return pointer.url
      },
    }
  },
}
