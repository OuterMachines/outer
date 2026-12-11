import {
  Data,
  Effect,
  Context as EffectContext,
  type Redacted,
  Schema,
} from "effect"

const NonEmptyString = Schema.Trim.check(Schema.isMinLength(1))
const PositiveInteger = Schema.Number.check(
  Schema.isFinite(),
  Schema.isInt(),
  Schema.isGreaterThan(0),
)
const Sha256 = Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u))

export const WEBHOOK_RECEIVER_PORT = 4041

const ComputerWebhookExposureSchema = Schema.Struct({
  enabled: Schema.Boolean,
  status: Schema.Literals(["disabled", "pending", "ready", "failed"]),
  url: Schema.optional(NonEmptyString),
  message: Schema.optional(NonEmptyString),
})
export type ComputerWebhookExposure = Schema.Schema.Type<
  typeof ComputerWebhookExposureSchema
>

export const InfrastructureHostId = NonEmptyString.pipe(
  Schema.brand("InfrastructureHostId"),
)
export type InfrastructureHostId = Schema.Schema.Type<
  typeof InfrastructureHostId
>

export const InfrastructureHostProviderKind = Schema.String.check(
  Schema.isPattern(/^[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?$/u),
)
export type InfrastructureHostProviderKind = Schema.Schema.Type<
  typeof InfrastructureHostProviderKind
>

export const InfrastructureHostSize = Schema.Literals([
  "default",
  "s",
  "m",
  "l",
])
export type InfrastructureHostSize = Schema.Schema.Type<
  typeof InfrastructureHostSize
>

export const InfrastructureHostState = Schema.Literals([
  "provisioning",
  "running",
  "stopped",
  "archived",
  "destroyed",
])
export type InfrastructureHostState = Schema.Schema.Type<
  typeof InfrastructureHostState
>

export const InfrastructureHostCapacity = Schema.Struct({
  cpuMillis: PositiveInteger,
  memoryBytes: PositiveInteger,
  persistentBytes: PositiveInteger,
})
export type InfrastructureHostCapacity = Schema.Schema.Type<
  typeof InfrastructureHostCapacity
>

export const InfrastructureHostSpec = Schema.Struct({
  requestId: NonEmptyString,
  hostId: InfrastructureHostId,
  region: NonEmptyString,
  size: InfrastructureHostSize,
  imageRef: NonEmptyString,
  capacity: Schema.optional(InfrastructureHostCapacity),
  bootstrap: Schema.Struct({
    environment: Schema.Record(
      Schema.String.check(Schema.isPattern(/^[A-Z][A-Z0-9_]*$/u)),
      NonEmptyString,
    ),
  }),
  network: Schema.Struct({
    publicIpv4: Schema.Boolean,
    firewallProfile: Schema.Literal("outer-host-default"),
  }),
  labels: Schema.Record(NonEmptyString, NonEmptyString),
})
export type InfrastructureHostSpec = Schema.Schema.Type<
  typeof InfrastructureHostSpec
>

export const InfrastructureHostRecord = Schema.Struct({
  hostId: InfrastructureHostId,
  provider: InfrastructureHostProviderKind,
  providerHostRef: NonEmptyString,
  observedState: InfrastructureHostState,
  region: NonEmptyString,
  size: InfrastructureHostSize,
  imageRef: NonEmptyString,
  capacity: InfrastructureHostCapacity,
  labels: Schema.Record(NonEmptyString, NonEmptyString),
  endpoints: Schema.Struct({
    gatewayUrl: Schema.optional(NonEmptyString),
    ipv6: Schema.optional(NonEmptyString),
    privateIp: Schema.optional(NonEmptyString),
  }),
  webhooks: Schema.optional(ComputerWebhookExposureSchema),
  createdAt: NonEmptyString,
  updatedAt: NonEmptyString,
})
export type InfrastructureHostRecord = Schema.Schema.Type<
  typeof InfrastructureHostRecord
>

export const InfrastructureHostOpReceipt = Schema.Struct({
  opId: NonEmptyString,
  op: Schema.Literals([
    "provision_host",
    "start_host",
    "stop_host",
    "reimage_host",
    "update_host",
    "archive_host",
    "restore_host",
    "destroy_host",
  ]),
  hostId: InfrastructureHostId,
  providerRef: NonEmptyString,
  startedAt: NonEmptyString,
  completedAt: NonEmptyString,
  outcome: Schema.Literals(["ok", "refused", "failed"]),
  providerRequestIds: Schema.Array(NonEmptyString),
})
export type InfrastructureHostOpReceipt = Schema.Schema.Type<
  typeof InfrastructureHostOpReceipt
>

const NetworkAddressOrigin = Schema.String.check(
  Schema.isPattern(/^https?:\/\/[A-Za-z0-9.[\]:-]{1,260}$/u),
  Schema.makeFilter((value) => {
    if (!URL.canParse(value)) return "Expected a valid HTTP(S) origin."
    const parsed = new URL(value)
    return (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      parsed.origin === value &&
      parsed.username === "" &&
      parsed.password === ""
      ? undefined
      : "Expected a canonical HTTP(S) origin without credentials or path."
  }),
)

const HttpSignInUrl = NonEmptyString.check(
  Schema.makeFilter((value) => {
    if (!URL.canParse(value)) return "Expected a valid HTTP(S) URL."
    const parsed = new URL(value)
    return (parsed.protocol === "https:" || parsed.protocol === "http:") &&
      parsed.username === "" &&
      parsed.password === ""
      ? undefined
      : "Expected an HTTP(S) URL without embedded credentials."
  }),
)

export const ComputerNetworkAnswerSchema = Schema.Union([
  Schema.Struct({
    state: Schema.Literal("joined"),
    address: NetworkAddressOrigin,
  }),
  Schema.Struct({
    state: Schema.Literal("starting"),
    message: Schema.optional(NonEmptyString),
  }),
  Schema.Struct({
    state: Schema.Literal("needs_you"),
    url: HttpSignInUrl,
    message: NonEmptyString,
  }),
  Schema.Struct({
    state: Schema.Literal("failed"),
    reason: NonEmptyString,
  }),
]).annotate({
  description:
    "Where the network option a hosted computer is reached through stands, as the computer answers over its setup channel: joined with the address its other computers reach it at, starting, needs_you with the page the person opens and what to do there, or failed with the reason the option gives while it tries again.",
})
export type ComputerNetworkAnswer = Schema.Schema.Type<
  typeof ComputerNetworkAnswerSchema
>

export type InfrastructureHostExecKey = {
  readonly privateKey: Redacted.Redacted
  readonly publicKey: string
}

export type InfrastructureHostNetworkSetup = {
  readonly optionId: string
  readonly credential: Redacted.Redacted | undefined
  readonly execKey: InfrastructureHostExecKey
}

export const INFRASTRUCTURE_HOST_STOCK_IMAGE = "stock" as const
export const INFRASTRUCTURE_HOST_COMPUTER_LABEL = "outer-computer"
export const INFRASTRUCTURE_HOST_GATEWAY_TARGET_LABEL =
  "outer-gateway-target" as const

export type InfrastructureHostConnection = {
  readonly credential: Redacted.Redacted | undefined
  readonly stateRoot: string
}

export type InfrastructureHostNetworkRead = {
  readonly optionId: string
  readonly execKey: InfrastructureHostExecKey
}

export const InfrastructureHostGatewayFile = Schema.Struct({
  path: Schema.String.check(
    Schema.isPattern(
      /^(?:(?!\.{1,2}(?:\/|$))[A-Za-z0-9._@+][A-Za-z0-9._@+-]*\/)*(?!\.{1,2}$)[A-Za-z0-9._@+][A-Za-z0-9._@+-]*$/u,
    ),
  ),
  bytes: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  mode: Schema.Number.check(
    Schema.isInt(),
    Schema.isBetween({ minimum: 0, maximum: 0o777 }),
  ),
  sha256: Sha256,
})
export type InfrastructureHostGatewayFile = Schema.Schema.Type<
  typeof InfrastructureHostGatewayFile
>

export const InfrastructureHostGatewayTarget = Schema.Struct({
  releaseVersion: Schema.String.check(
    Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u),
  ),
  target: Schema.String.check(Schema.isPattern(/^bun-linux-[a-z0-9-]+$/u)),
  executableSha256: Sha256,
  root: NonEmptyString,
  files: Schema.Array(InfrastructureHostGatewayFile).check(
    Schema.isMinLength(1),
    Schema.makeFilter((files) =>
      new Set(files.map((file) => file.path)).size === files.length
        ? undefined
        : "Gateway target file paths must be unique.",
    ),
  ),
  archive: Schema.optional(
    Schema.Struct({
      url: Schema.String.check(
        Schema.isPattern(/^https:\/\/[A-Za-z0-9._~:/%+@=-]+$/u),
        Schema.makeFilter((value) => {
          if (!URL.canParse(value)) return "Expected a valid HTTPS archive URL."
          const parsed = new URL(value)
          return parsed.protocol === "https:" &&
            parsed.username === "" &&
            parsed.password === ""
            ? undefined
            : "Expected an HTTPS archive URL without embedded credentials."
        }),
      ),
      sha256: Sha256,
    }),
  ),
}).annotate({
  description:
    "A Gateway Linux release target this computer fetched and checked, in its folder root, with every file it holds. A provider installs exactly these files. When the release is published at a public address, archive names where the hosted computer can fetch the same archive itself and the digest of the bytes this computer checked; the files it unpacks are still held to the digests listed here.",
})
export type InfrastructureHostGatewayTarget = Schema.Schema.Type<
  typeof InfrastructureHostGatewayTarget
>

export const InfrastructureHostGatewayUpdateStep = Schema.TaggedStruct(
  "install",
  {
    target: InfrastructureHostGatewayTarget,
    probationSeconds: PositiveInteger,
  },
).annotate({
  description:
    "The first install of a Gateway on a hosted computer: stages the target, checks every file and starts it. A hosted computer that already runs a Gateway updates itself from its own release server, so the target is swapped in on probation there and rolled back by itself unless that computer keeps it within probationSeconds.",
})
export type InfrastructureHostGatewayUpdateStep = Schema.Schema.Type<
  typeof InfrastructureHostGatewayUpdateStep
>

export type InfrastructureHostGatewayUpdate = {
  readonly requestId: string
  readonly execKey: InfrastructureHostExecKey
  readonly step: InfrastructureHostGatewayUpdateStep
}

export type InfrastructureHostMutationResult = {
  readonly host: InfrastructureHostRecord
  readonly receipt: InfrastructureHostOpReceipt
}

export const InfrastructureHostProvisionedSchema = Schema.Struct({
  host: InfrastructureHostRecord,
  receipt: InfrastructureHostOpReceipt,
  network: ComputerNetworkAnswerSchema,
})
export type InfrastructureHostProvisioned = Schema.Schema.Type<
  typeof InfrastructureHostProvisionedSchema
>

export const InfrastructureHostNetworkResultSchema = Schema.Struct({
  host: InfrastructureHostRecord,
  network: ComputerNetworkAnswerSchema,
})
export type InfrastructureHostNetworkResult = Schema.Schema.Type<
  typeof InfrastructureHostNetworkResultSchema
>

export const InfrastructureHostProviderCapabilities = Schema.Struct({
  scaleToZero: Schema.Boolean,
  archiveRestore: Schema.Boolean,
  nestedVirtualization: Schema.Boolean,
  attachedVolumes: Schema.Boolean,
  publicIngress: Schema.Boolean,
  regions: Schema.Array(NonEmptyString),
  quota: Schema.optional(
    Schema.Struct({
      serversUsed: Schema.Number.check(
        Schema.isInt(),
        Schema.isGreaterThanOrEqualTo(0),
      ),
      serversLimit: PositiveInteger,
    }),
  ),
})
export type InfrastructureHostProviderCapabilities = Schema.Schema.Type<
  typeof InfrastructureHostProviderCapabilities
>

export class InfrastructureHostProviderError extends Data.TaggedError(
  "InfrastructureHostProviderError",
)<{
  readonly code:
    | "infrastructure_host_not_found"
    | "infrastructure_host_idempotency_conflict"
    | "infrastructure_host_provider_failed"
    | "infrastructure_host_provider_not_connected"
    | "infrastructure_host_operation_unsupported"
    | "infrastructure_host_providers_conflict"
    | "infrastructure_host_provider_artifact_mismatch"
    | "infrastructure_host_network_pending"
    | "infrastructure_host_update_refused"
  readonly message: string
  readonly cause?: unknown
}> {}

export type InfrastructureHostListFilter = {
  readonly labels?: Readonly<Record<string, string>>
}

export type InfrastructureHostProviderApi = {
  readonly configureWebhooks?: (input: {
    readonly hostId: InfrastructureHostId
    readonly enabled: boolean
    readonly requestId: string
  }) => Effect.Effect<InfrastructureHostRecord, InfrastructureHostProviderError>
  readonly connect?: (
    connection: InfrastructureHostConnection,
  ) => Effect.Effect<void, InfrastructureHostProviderError>
  readonly capabilities: (
    providerId?: string,
  ) => Effect.Effect<InfrastructureHostProviderCapabilities>
  readonly provisionHost: (
    spec: InfrastructureHostSpec,
    network: InfrastructureHostNetworkSetup,
  ) => Effect.Effect<
    InfrastructureHostProvisioned,
    InfrastructureHostProviderError
  >
  readonly networkStatus: (
    hostId: InfrastructureHostId,
    network: InfrastructureHostNetworkRead,
  ) => Effect.Effect<
    InfrastructureHostNetworkResult,
    InfrastructureHostProviderError
  >
  readonly getHost: (
    hostId: InfrastructureHostId,
  ) => Effect.Effect<InfrastructureHostRecord, InfrastructureHostProviderError>
  readonly listHosts: (
    filter?: InfrastructureHostListFilter,
  ) => Effect.Effect<
    ReadonlyArray<InfrastructureHostRecord>,
    InfrastructureHostProviderError
  >
  readonly startHost: (
    hostId: InfrastructureHostId,
    requestId: string,
  ) => Effect.Effect<
    InfrastructureHostMutationResult,
    InfrastructureHostProviderError
  >
  readonly stopHost: (
    hostId: InfrastructureHostId,
    requestId: string,
  ) => Effect.Effect<
    InfrastructureHostMutationResult,
    InfrastructureHostProviderError
  >
  readonly reimageHost: (
    hostId: InfrastructureHostId,
    patch: {
      readonly imageRef?: string
      readonly size?: InfrastructureHostSize
    },
    requestId: string,
  ) => Effect.Effect<
    InfrastructureHostMutationResult,
    InfrastructureHostProviderError
  >
  readonly updateHost: (
    hostId: InfrastructureHostId,
    update: InfrastructureHostGatewayUpdate,
  ) => Effect.Effect<
    InfrastructureHostMutationResult,
    InfrastructureHostProviderError
  >
  readonly destroyHost: (
    hostId: InfrastructureHostId,
    requestId: string,
  ) => Effect.Effect<
    InfrastructureHostOpReceipt,
    InfrastructureHostProviderError
  >
}

export class InfrastructureHostProvider extends EffectContext.Service<
  InfrastructureHostProvider,
  InfrastructureHostProviderApi
>()("@outer/fleet-computer-provider/InfrastructureHostProvider") {}

export const decodeInfrastructureHostId =
  Schema.decodeUnknownSync(InfrastructureHostId)
export const decodeInfrastructureHostSpec = Schema.decodeUnknownSync(
  InfrastructureHostSpec,
)
export const decodeInfrastructureHostRecord = Schema.decodeUnknownSync(
  InfrastructureHostRecord,
)
