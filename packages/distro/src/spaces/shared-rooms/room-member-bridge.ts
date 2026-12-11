import {
  AccountAgentsSchema,
  type AccountSettings,
} from "@outer/gate/contracts/account-settings"
import {
  EXECUTION_CREDENTIAL_SCHEMA_VERSION,
  ExecutionProviderAuthProfileSchema,
  type ExecutionCredentialRef,
  type ExecutionProviderAuthProfile,
} from "@outer/gate/contracts/execution-credentials"
import { ExecutionSelectionTupleSchema } from "@outer/gate/contracts/execution-selection"
import type { SharedSpaceRole } from "@outer/gate/contracts/shared-spaces"
import {
  OUTER_MODEL_TRANSPORT_ACCOUNT_PLACEHOLDER,
  OUTER_MODEL_TRANSPORT_CREDENTIAL_PLACEHOLDER,
} from "@outer/processor"
import { Buffer } from "node:buffer"
import { createHash, randomUUID } from "node:crypto"
import { Predicate, Schema, type Types } from "effect"
import type { GatewayProviderAuthCredential } from "#outer/gateway/http/types"

export const RoomCapabilitiesProviderSchema = Schema.Struct({
  providerId: Schema.NonEmptyString,
  credentialType: Schema.Literals(["api_key", "oauth"]),
  label: Schema.String,
})
export type RoomCapabilitiesProvider = Schema.Schema.Type<
  typeof RoomCapabilitiesProviderSchema
>

export const RoomClientCapabilitiesFrameSchema = Schema.Struct({
  type: Schema.Literal("room.capabilities"),
  providers: Schema.Array(RoomCapabilitiesProviderSchema),
  defaults: Schema.optional(ExecutionSelectionTupleSchema),
  agents: Schema.optional(AccountAgentsSchema),
})
export type RoomClientCapabilitiesFrame = Schema.Schema.Type<
  typeof RoomClientCapabilitiesFrameSchema
>

const RoomClientEgressHeadFrameSchema = Schema.Struct({
  type: Schema.Literal("room.egress.head"),
  callId: Schema.NonEmptyString,
  status: Schema.Int,
  statusText: Schema.optional(Schema.String),
  headers: Schema.Record(Schema.String, Schema.String),
})

const RoomClientEgressChunkFrameSchema = Schema.Struct({
  type: Schema.Literal("room.egress.chunk"),
  callId: Schema.NonEmptyString,
  dataBase64: Schema.String,
})

const RoomClientEgressEndFrameSchema = Schema.Struct({
  type: Schema.Literal("room.egress.end"),
  callId: Schema.NonEmptyString,
})

const RoomClientEgressErrorFrameSchema = Schema.Struct({
  type: Schema.Literal("room.egress.error"),
  callId: Schema.NonEmptyString,
  message: Schema.String,
  status: Schema.optional(Schema.Int),
})

export const RoomClientFrameSchema = Schema.Union([
  RoomClientCapabilitiesFrameSchema,
  RoomClientEgressHeadFrameSchema,
  RoomClientEgressChunkFrameSchema,
  RoomClientEgressEndFrameSchema,
  RoomClientEgressErrorFrameSchema,
])
export type RoomClientFrame = Schema.Schema.Type<typeof RoomClientFrameSchema>

export const RoomClientFrameJsonSchema = Schema.fromJsonString(
  RoomClientFrameSchema,
)

export const RoomServerEgressOpenFrameSchema = Schema.Struct({
  type: Schema.Literal("room.egress.open"),
  callId: Schema.NonEmptyString,
  spaceId: Schema.NonEmptyString,
  providerId: Schema.NonEmptyString,
  modelId: Schema.optional(Schema.String),
  url: Schema.NonEmptyString,
  method: Schema.NonEmptyString,
  headers: Schema.Record(Schema.String, Schema.String),
  bodyBase64: Schema.optional(Schema.String),
})
export type RoomServerEgressOpenFrame = Schema.Schema.Type<
  typeof RoomServerEgressOpenFrameSchema
>

export const RoomServerEgressAbortFrameSchema = Schema.Struct({
  type: Schema.Literal("room.egress.abort"),
  callId: Schema.NonEmptyString,
})
export type RoomServerEgressAbortFrame = Schema.Schema.Type<
  typeof RoomServerEgressAbortFrameSchema
>

export type RoomServerEgressFrame =
  | RoomServerEgressOpenFrame
  | RoomServerEgressAbortFrame

const REMOTE_ROOM_REF_PREFIX = "remote-room:"
const REMOTE_ROOM_EGRESS_HEAD_TIMEOUT_MS = 60_000
const REMOTE_ROOM_EGRESS_MAX_BODY_BYTES = 64 * 1024 * 1024

const decodeProviderProfile = Schema.decodeUnknownSync(
  ExecutionProviderAuthProfileSchema,
)

type PendingEgressCall = {
  readonly callId: string
  readonly resolveHead: (response: Response) => void
  readonly rejectHead: (error: Error) => void
  readonly cleanupAbort: () => void
  readonly timer: ReturnType<typeof setTimeout>
  headSettled: boolean
  streamController: ReadableStreamDefaultController<Uint8Array> | null
  streamClosed: boolean
  receivedBytes: number
}

type ActiveMemberBridge = {
  readonly bridgeSessionId: string
  readonly spaceId: string
  readonly memberPersonId: string
  role: SharedSpaceRole
  providers: ReadonlyArray<RoomCapabilitiesProvider>
  accountSettings: AccountSettings | null
  updatedAt: string
  readonly sendFrame: (frame: RoomServerEgressFrame) => void
  readonly pendingCalls: Map<string, PendingEgressCall>
}

const bridgesByMemberSpace = new Map<string, ActiveMemberBridge>()

function bridgeKey(spaceId: string, memberPersonId: string): string {
  return `${spaceId}::${memberPersonId}`
}

function sha256Hex(value: string): `sha256:${string}` {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`
}

function remoteRoomCredentialRefId(input: {
  readonly spaceId: string
  readonly memberPersonId: string
  readonly providerId: string
}): string {
  return `${REMOTE_ROOM_REF_PREFIX}${encodeURIComponent(input.spaceId)}:${encodeURIComponent(input.memberPersonId)}:${encodeURIComponent(input.providerId)}`
}

export function isRemoteRoomCredentialRef(
  ref: Pick<ExecutionCredentialRef, "credentialRefId"> | null | undefined,
): boolean {
  return (
    ref !== null &&
    ref !== undefined &&
    ref.credentialRefId.startsWith(REMOTE_ROOM_REF_PREFIX)
  )
}

function parseRemoteRoomCredentialRef(
  ref: Pick<ExecutionCredentialRef, "credentialRefId" | "credentialVersionId">,
): {
  readonly spaceId: string
  readonly memberPersonId: string
  readonly providerId: string
  readonly bridgeSessionId: string
} | null {
  if (!ref.credentialRefId.startsWith(REMOTE_ROOM_REF_PREFIX)) return null
  const parts = ref.credentialRefId
    .slice(REMOTE_ROOM_REF_PREFIX.length)
    .split(":")
  if (parts.length !== 3) return null
  const [rawSpaceId, rawMemberPersonId, rawProviderId] = parts
  if (!rawSpaceId || !rawMemberPersonId || !rawProviderId) return null
  try {
    return {
      spaceId: decodeURIComponent(rawSpaceId),
      memberPersonId: decodeURIComponent(rawMemberPersonId),
      providerId: decodeURIComponent(rawProviderId),
      bridgeSessionId: ref.credentialVersionId,
    }
  } catch {
    return null
  }
}

function failAllPendingCalls(bridge: ActiveMemberBridge, reason: string) {
  for (const call of bridge.pendingCalls.values()) {
    clearTimeout(call.timer)
    call.cleanupAbort()
    if (!call.headSettled) {
      call.headSettled = true
      call.rejectHead(new Error(reason))
    }
    if (call.streamController !== null && !call.streamClosed) {
      call.streamClosed = true
      try {
        call.streamController.error(new Error(reason))
      } catch {
        // Stream may already be closed.
      }
    }
  }
  bridge.pendingCalls.clear()
}

function activeContributorBridge(
  spaceId: string,
  memberPersonId: string,
): ActiveMemberBridge | undefined {
  const bridge = bridgesByMemberSpace.get(bridgeKey(spaceId, memberPersonId))
  if (bridge === undefined || bridge.role !== "contributor") return undefined
  return bridge
}

function profileForBridgedProvider(
  bridge: ActiveMemberBridge,
  provider: RoomCapabilitiesProvider,
): ExecutionProviderAuthProfile {
  const credentialRefId = remoteRoomCredentialRefId({
    spaceId: bridge.spaceId,
    memberPersonId: bridge.memberPersonId,
    providerId: provider.providerId,
  })
  const credentialVersionId = `remote-room-session:${bridge.bridgeSessionId}`
  return decodeProviderProfile({
    schemaVersion: EXECUTION_CREDENTIAL_SCHEMA_VERSION,
    providerId: provider.providerId,
    connected: true,
    credentialType: provider.credentialType,
    credentialRef: {
      schemaVersion: EXECUTION_CREDENTIAL_SCHEMA_VERSION,
      kind: "credential_ref",
      credentialRefId,
      credentialVersionId,
      providerId: provider.providerId,
      versionFingerprint: sha256Hex(
        `${credentialRefId}:${credentialVersionId}:${provider.credentialType}`,
      ),
      bearer: false,
      resolution: "host_only",
    },
    updatedAt: bridge.updatedAt,
  })
}

export function remoteRoomBridgedProfile(
  personId: string,
  providerId: string,
  spaceId?: string,
): ExecutionProviderAuthProfile | undefined {
  if (spaceId === undefined) return undefined
  const bridge = activeContributorBridge(spaceId, personId)
  if (bridge === undefined) return undefined
  const provider = bridge.providers.find(
    (candidate) => candidate.providerId === providerId,
  )
  return provider === undefined
    ? undefined
    : profileForBridgedProvider(bridge, provider)
}

export function remoteRoomBridgedProfilesForPerson(
  personId: string,
  providerIds?: ReadonlySet<string>,
  spaceId?: string,
): ReadonlyArray<ExecutionProviderAuthProfile> {
  if (spaceId === undefined) return []
  const bridge = activeContributorBridge(spaceId, personId)
  if (bridge === undefined) return []
  const byProvider = new Map<string, ExecutionProviderAuthProfile>()
  for (const provider of bridge.providers) {
    if (providerIds !== undefined && !providerIds.has(provider.providerId)) {
      continue
    }
    if (!byProvider.has(provider.providerId)) {
      byProvider.set(
        provider.providerId,
        profileForBridgedProvider(bridge, provider),
      )
    }
  }
  return [...byProvider.values()]
}

export function remoteRoomBridgedAccountSettings(
  personId: string,
  spaceId?: string,
): AccountSettings | null {
  if (spaceId === undefined) return null
  const bridge = activeContributorBridge(spaceId, personId)
  return bridge?.accountSettings ?? null
}

export function remoteRoomPlaceholderCredential(
  ref: Pick<ExecutionCredentialRef, "credentialRefId" | "credentialVersionId">,
): GatewayProviderAuthCredential | null {
  const parsed = parseRemoteRoomCredentialRef(ref)
  if (parsed === null) return null
  const bridge = activeContributorBridge(parsed.spaceId, parsed.memberPersonId)
  if (bridge === undefined) return null
  const expectedVersionId = `remote-room-session:${bridge.bridgeSessionId}`
  if (parsed.bridgeSessionId !== expectedVersionId) return null
  const provider = bridge.providers.find(
    (candidate) => candidate.providerId === parsed.providerId,
  )
  if (provider === undefined) return null
  if (provider.credentialType === "oauth") {
    return {
      type: "oauth",
      access: OUTER_MODEL_TRANSPORT_CREDENTIAL_PLACEHOLDER,
      refresh: "",
      expires: Number.MAX_SAFE_INTEGER,
      accountId: OUTER_MODEL_TRANSPORT_ACCOUNT_PLACEHOLDER,
    }
  }
  return {
    type: "api_key",
    key: OUTER_MODEL_TRANSPORT_CREDENTIAL_PLACEHOLDER,
  }
}

export function registerRoomMemberBridge(input: {
  readonly spaceId: string
  readonly memberPersonId: string
  readonly role: SharedSpaceRole
  readonly sendFrame: (frame: RoomServerEgressFrame) => void
}) {
  const key = bridgeKey(input.spaceId, input.memberPersonId)
  const existing = bridgesByMemberSpace.get(key)
  if (existing !== undefined) {
    failAllPendingCalls(
      existing,
      "The contributor opened a newer room connection.",
    )
  }
  const bridge: ActiveMemberBridge = {
    bridgeSessionId: randomUUID(),
    spaceId: input.spaceId,
    memberPersonId: input.memberPersonId,
    role: input.role,
    providers: [],
    accountSettings: null,
    updatedAt: new Date().toISOString(),
    sendFrame: input.sendFrame,
    pendingCalls: new Map(),
  }
  bridgesByMemberSpace.set(key, bridge)

  return {
    updateRole: (role: SharedSpaceRole) => {
      bridge.role = role
      if (role !== "contributor") {
        failAllPendingCalls(
          bridge,
          "Contributor access was changed to read-only viewer.",
        )
      }
    },
    handleClientFrame: (frame: RoomClientFrame) => {
      if (frame.type === "room.capabilities") {
        bridge.providers = frame.providers
        const nextSettings: Types.Mutable<AccountSettings> = {}
        if (frame.defaults !== undefined) nextSettings.defaults = frame.defaults
        if (frame.agents !== undefined) nextSettings.agents = frame.agents
        bridge.accountSettings =
          nextSettings.defaults !== undefined ||
          nextSettings.agents !== undefined
            ? nextSettings
            : null
        bridge.updatedAt = new Date().toISOString()
        return
      }
      const pending = bridge.pendingCalls.get(frame.callId)
      if (pending === undefined) return
      if (frame.type === "room.egress.head") {
        if (pending.headSettled) return
        clearTimeout(pending.timer)
        pending.headSettled = true
        if (
          !Number.isInteger(frame.status) ||
          frame.status < 200 ||
          frame.status > 599
        ) {
          bridge.pendingCalls.delete(frame.callId)
          pending.cleanupAbort()
          bridge.sendFrame({ type: "room.egress.abort", callId: frame.callId })
          pending.rejectHead(
            new Error(
              `Contributor Outer returned an invalid HTTP status (${String(frame.status)}).`,
            ),
          )
          return
        }
        const headers = new Headers()
        for (const [name, value] of Object.entries(frame.headers)) {
          try {
            headers.set(name, value)
          } catch {
            // Skip invalid header values.
          }
        }
        const nullBodyStatus =
          frame.status === 204 || frame.status === 205 || frame.status === 304
        const body = nullBodyStatus
          ? null
          : new ReadableStream<Uint8Array>({
              start(controller) {
                pending.streamController = controller
              },
              cancel() {
                pending.streamClosed = true
                pending.cleanupAbort()
                bridge.pendingCalls.delete(frame.callId)
                bridge.sendFrame({
                  type: "room.egress.abort",
                  callId: frame.callId,
                })
              },
            })
        if (nullBodyStatus) {
          pending.streamClosed = true
          pending.cleanupAbort()
          bridge.pendingCalls.delete(frame.callId)
        }
        const responseInit: ResponseInit = {
          status: frame.status,
          headers,
        }
        if (frame.statusText !== undefined) {
          responseInit.statusText = frame.statusText
        }
        try {
          const response = new Response(body, responseInit)
          pending.resolveHead(response)
        } catch (cause) {
          pending.streamClosed = true
          pending.cleanupAbort()
          bridge.pendingCalls.delete(frame.callId)
          bridge.sendFrame({ type: "room.egress.abort", callId: frame.callId })
          pending.rejectHead(
            cause instanceof Error ? cause : new Error(String(cause)),
          )
        }
        return
      }
      if (frame.type === "room.egress.chunk") {
        if (pending.streamController === null || pending.streamClosed) return
        const bytes = new Uint8Array(Buffer.from(frame.dataBase64, "base64"))
        if (
          pending.receivedBytes + bytes.byteLength >
          REMOTE_ROOM_EGRESS_MAX_BODY_BYTES
        ) {
          pending.streamClosed = true
          pending.cleanupAbort()
          bridge.pendingCalls.delete(frame.callId)
          bridge.sendFrame({ type: "room.egress.abort", callId: frame.callId })
          try {
            pending.streamController.error(
              new Error("Contributor model response exceeded the size limit."),
            )
          } catch {
            // Already closed.
          }
          return
        }
        pending.receivedBytes += bytes.byteLength
        if (bytes.byteLength > 0) {
          try {
            pending.streamController.enqueue(bytes)
          } catch {
            pending.streamClosed = true
          }
        }
        return
      }
      if (frame.type === "room.egress.end") {
        clearTimeout(pending.timer)
        pending.cleanupAbort()
        bridge.pendingCalls.delete(frame.callId)
        if (!pending.headSettled) {
          pending.headSettled = true
          pending.rejectHead(
            new Error(
              "Contributor Outer closed the model response before headers arrived.",
            ),
          )
        }
        if (pending.streamController !== null && !pending.streamClosed) {
          pending.streamClosed = true
          try {
            pending.streamController.close()
          } catch {
            // Already closed.
          }
        }
        return
      }
      if (frame.type === "room.egress.error") {
        clearTimeout(pending.timer)
        pending.cleanupAbort()
        bridge.pendingCalls.delete(frame.callId)
        const error = new Error(frame.message)
        if (!pending.headSettled) {
          pending.headSettled = true
          pending.rejectHead(error)
        }
        if (pending.streamController !== null && !pending.streamClosed) {
          pending.streamClosed = true
          try {
            pending.streamController.error(error)
          } catch {
            // Already errored.
          }
        }
      }
    },
    unregister: (reason = "The contributor's Outer disconnected.") => {
      if (bridgesByMemberSpace.get(key) === bridge) {
        bridgesByMemberSpace.delete(key)
      }
      failAllPendingCalls(bridge, reason)
    },
  }
}

async function bodyToBase64(
  body: BodyInit | null | undefined,
): Promise<string | undefined> {
  if (body === null || body === undefined) return undefined
  if (Predicate.isString(body)) {
    return Buffer.from(body, "utf8").toString("base64")
  }
  if (body instanceof Uint8Array) {
    return Buffer.from(body).toString("base64")
  }
  if (body instanceof ArrayBuffer) {
    return Buffer.from(body).toString("base64")
  }
  if (ArrayBuffer.isView(body)) {
    return Buffer.from(body.buffer, body.byteOffset, body.byteLength).toString(
      "base64",
    )
  }
  if (body instanceof ReadableStream) {
    const reader = body.getReader()
    const chunks: Array<Uint8Array> = []
    let total = 0
    for (;;) {
      const next = await reader.read()
      if (next.done) break
      if (next.value instanceof Uint8Array) {
        chunks.push(next.value)
        total += next.value.byteLength
      }
    }
    const merged = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      merged.set(chunk, offset)
      offset += chunk.byteLength
    }
    return Buffer.from(merged).toString("base64")
  }
  const arrayBuffer = await new Response(body).arrayBuffer()
  return Buffer.from(arrayBuffer).toString("base64")
}

export async function fetchViaRemoteRoomBridge(input: {
  readonly credentialRef: Pick<
    ExecutionCredentialRef,
    "credentialRefId" | "credentialVersionId"
  >
  readonly modelId?: string | undefined
  readonly url: URL
  readonly init: RequestInit
}): Promise<Response> {
  const parsed = parseRemoteRoomCredentialRef(input.credentialRef)
  if (parsed === null) {
    throw new Error("Invalid remote contributor model reference.")
  }
  const bridge = activeContributorBridge(parsed.spaceId, parsed.memberPersonId)
  if (bridge === undefined) {
    throw new Error(
      "The contributor's Outer is offline, so their model account cannot be reached right now.",
    )
  }
  const expectedVersionId = `remote-room-session:${bridge.bridgeSessionId}`
  if (parsed.bridgeSessionId !== expectedVersionId) {
    throw new Error(
      "The contributor's Outer reconnected with a new session; retrying this model call.",
    )
  }

  const callId = `rmcall_${randomUUID()}`
  const headerEntries: Record<string, string> = {}
  const incomingHeaders = new Headers(input.init.headers)
  incomingHeaders.forEach((value, name) => {
    headerEntries[name] = value
  })
  const bodyBase64 = await bodyToBase64(input.init.body)

  return await new Promise<Response>((resolve, reject) => {
    const signal = input.init.signal
    if (signal?.aborted) {
      reject(
        signal.reason instanceof Error
          ? signal.reason
          : new Error("Model call aborted."),
      )
      return
    }

    const cleanupAbort = () => {
      signal?.removeEventListener("abort", onAbort)
    }

    const timer = setTimeout(() => {
      const pending = bridge.pendingCalls.get(callId)
      if (pending === undefined || pending.headSettled) return
      pending.headSettled = true
      bridge.pendingCalls.delete(callId)
      cleanupAbort()
      bridge.sendFrame({ type: "room.egress.abort", callId })
      reject(
        new Error(
          "Timed out waiting for the contributor's Outer to answer the model call.",
        ),
      )
    }, REMOTE_ROOM_EGRESS_HEAD_TIMEOUT_MS)

    const onAbort = () => {
      const pending = bridge.pendingCalls.get(callId)
      if (pending === undefined) return
      clearTimeout(pending.timer)
      bridge.pendingCalls.delete(callId)
      bridge.sendFrame({ type: "room.egress.abort", callId })
      const reason =
        signal?.reason instanceof Error
          ? signal.reason
          : new Error("Model call aborted.")
      if (!pending.headSettled) {
        pending.headSettled = true
        reject(reason)
      }
      if (pending.streamController !== null && !pending.streamClosed) {
        pending.streamClosed = true
        try {
          pending.streamController.error(reason)
        } catch {
          // Stream already closed.
        }
      }
    }

    signal?.addEventListener("abort", onAbort, { once: true })

    bridge.pendingCalls.set(callId, {
      callId,
      resolveHead: (response) => {
        resolve(response)
      },
      rejectHead: (error) => {
        cleanupAbort()
        reject(error)
      },
      cleanupAbort,
      timer,
      headSettled: false,
      streamController: null,
      streamClosed: false,
      receivedBytes: 0,
    })

    const frame: Types.Mutable<RoomServerEgressOpenFrame> = {
      type: "room.egress.open",
      callId,
      spaceId: parsed.spaceId,
      providerId: parsed.providerId,
      url: input.url.toString(),
      method: (input.init.method ?? "POST").toUpperCase(),
      headers: headerEntries,
    }
    if (input.modelId !== undefined) frame.modelId = input.modelId
    if (bodyBase64 !== undefined) frame.bodyBase64 = bodyBase64
    bridge.sendFrame(frame)
  })
}
