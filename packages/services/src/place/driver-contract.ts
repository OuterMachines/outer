import { GatewayContentAddressSchema } from "@outer/gate/contracts/common"
import { ExecutionNetworkPostureSchema } from "@outer/gate/contracts/execution-host"
import {
  EnvironmentDigestSchema,
  PlaceDeclarationSchema,
  PlaceStartSchema,
  TaskPlaceBindingSchema,
} from "@outer/gate/contracts/place"
import { VmSetupHarnessInstallSchema } from "@outer/gate/contracts/vm-setup"
import { ExecFenceMetadataSchema } from "@outermachines/visor/agent/protocol"
import { Context, type Effect, type Option, Schema } from "effect"
import {
  PlaceAttemptWorkspaceSchema,
  PlaceHostRuntimePackResultSchema,
  PlaceHostValidatorBindingSchema,
  type PlaceHostRuntimePackResult,
} from "#services/place/host-broker"
import { PlaceResourceSampleSchema } from "#services/place/resource-observation"
import {
  PlacePreparationInputSchema,
  PlaceWorkspacePathBindingsSchema,
  type PlaceError,
} from "#services/place/service"
import { VmSetupPlanSchema } from "#services/place/vm-setup"
import { RuntimePackRequirementSchema } from "#services/runtime-executable/runtime-pack-provision"
import { RuntimeExecutableTargetArtifactSchema } from "#services/runtime-executable/runtime-target"
import { RuntimeExecutableAdmissionEnvelopeSchema } from "#services/runtime-executable/types"

export const placeDriverControlSocketName = (instanceId: string) =>
  `c${instanceId}`

export const PLACE_DRIVER_PROTOCOL_ID = "outer.place-driver"
export const PLACE_DRIVER_PROTOCOL_VERSION = "1.1.0"

const Name = Schema.NonEmptyString
const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
const Positive = Schema.Int.check(Schema.isGreaterThan(0))
const Nothing = Schema.Null

export const PlaceDriverGuestPlatformSchema = Schema.Literals([
  "linux",
  "macos",
])
export type PlaceDriverGuestPlatform = Schema.Schema.Type<
  typeof PlaceDriverGuestPlatformSchema
>

export const PlaceDriverRuntimeTargetSchema = Schema.Struct({
  platform: Schema.Literals(["darwin", "linux"]),
  architecture: Schema.Literals(["arm64", "x64", "host"]),
  compatibilityTier: Name,
})

export const PlaceDriverPlaceSchema = Schema.Struct({
  place: PlaceDeclarationSchema,
  notSupported: Schema.optional(Name),
  credential: Schema.optional(Schema.Struct({ providerId: Name, label: Name })),
  administrator: Schema.optional(
    Schema.Struct({
      command: Name,
      module: Name,
      exportName: Name,
      busyRefusal: Schema.optional(Name),
    }),
  ),
  localBuild: Schema.optional(
    Schema.Struct({ tools: RuntimePackRequirementSchema }),
  ),
  installedPart: Schema.optional(Schema.Literal(true)),
  readinessChanges: Schema.optional(Schema.Literal(true)),
})
export type PlaceDriverPlace = Schema.Schema.Type<typeof PlaceDriverPlaceSchema>

export const PlaceDriverDeclarationSchema = Schema.Struct({
  providerId: Name,
  validatorFingerprint: GatewayContentAddressSchema,
  module: Name,
  exportName: Name,
  account: Schema.optional(Schema.Trim.check(Schema.isMinLength(1))),
  protocol: Schema.Struct({
    id: Schema.Literal(PLACE_DRIVER_PROTOCOL_ID),
    version: Name,
    range: Name,
  }),
  guestPlatform: PlaceDriverGuestPlatformSchema,
  runtimeTarget: PlaceDriverRuntimeTargetSchema,
  accepts: Schema.Struct({
    profileIds: Schema.Array(Name).check(Schema.isMinLength(1)),
    requirement: Schema.Literals(["kernel_local", "computer_attestation"]),
  }),
  execEgress: Schema.optional(Schema.Literal("brokered")),
  vmSetup: Schema.optional(
    Schema.Struct({
      setupEgress: Schema.Literals(["brokered", "package-cache", "direct"]),
    }),
  ),
  spares: Schema.optional(Schema.Literal(true)),
  standing: Schema.optional(Schema.Struct({ maximum: Positive })),
  samples: Schema.optional(Schema.Literal(true)),
  folderDisks: Schema.optional(Schema.Struct({ slots: Positive })),
  places: Schema.Array(PlaceDriverPlaceSchema),
})
export type PlaceDriverDeclaration = Schema.Schema.Type<
  typeof PlaceDriverDeclarationSchema
>

export const PlaceDriverResolvedArtifactSchema = Schema.Struct({
  manifest: RuntimeExecutableTargetArtifactSchema,
  executablePath: Name,
  execServer: Schema.Struct({
    executablePath: Name,
    sha256: Name,
    byteCount: Positive,
  }),
})

export const PlaceDriverOpeningSchema = Schema.Struct({
  providerId: Name,
  pluginId: Name,
  pluginKey: Name,
  artifactFingerprint: Name,
  artifactRoot: Name,
  principalFingerprint: Name,
  computerId: Name,
  dataRoot: Name,
  privateStateRoot: Name,
  sshAgentSocket: Schema.optional(Name),
  artifact: Schema.optional(PlaceDriverResolvedArtifactSchema),
  runtimePacks: Schema.Array(
    Schema.Struct({ packId: Name, entrypoint: Name, grantRef: Name }),
  ),
})
export type PlaceDriverOpening = Schema.Schema.Type<
  typeof PlaceDriverOpeningSchema
>

export const PlaceDriverEndpointSchema = Schema.Struct({
  path: Name,
  openingBase64: Schema.optional(Name),
  link: Schema.Literals(["local", "remote"]),
})
export type PlaceDriverEndpoint = Schema.Schema.Type<
  typeof PlaceDriverEndpointSchema
>

export const PlaceDriverExecTargetSchema = Schema.Struct({
  endpoint: PlaceDriverEndpointSchema,
  fence: ExecFenceMetadataSchema,
  workspaceBase: Name,
  maxFrameBytes: Positive,
  guestPlatform: PlaceDriverGuestPlatformSchema,
  runtimeRoot: Schema.optional(Name),
  runtimeHandOff: Schema.optional(
    Schema.Struct({ processId: Name, artifactDigest: Name }),
  ),
})
export type PlaceDriverExecTarget = Schema.Schema.Type<
  typeof PlaceDriverExecTargetSchema
>

export const PlaceDriverGuestPackCopySchema = Schema.Struct({
  packId: Name,
  version: Name,
  copyDigest: Name,
  files: Schema.Array(
    Schema.Struct({
      path: Name,
      hostPath: Name,
      sha256: Name,
      bytes: Count,
      executable: Schema.Boolean,
    }),
  ),
  entrypoints: Schema.Array(
    Schema.Struct({ entrypoint: Name, path: Name, digest: Name }),
  ),
})

const SetupFitFields = {
  plan: VmSetupPlanSchema,
  ownerPrincipalRef: Name,
  networkPosture: ExecutionNetworkPostureSchema,
}

export const PlaceDriverPreparationSchema = Schema.Struct({
  binding: PlaceHostValidatorBindingSchema,
  preparation: PlacePreparationInputSchema,
  place: TaskPlaceBindingSchema,
  artifact: PlaceDriverResolvedArtifactSchema,
  runtimeAdmission: RuntimeExecutableAdmissionEnvelopeSchema,
  workspace: PlaceAttemptWorkspaceSchema,
  instanceFolder: Name,
  guestPackCopies: Schema.optional(
    Schema.Array(PlaceDriverGuestPackCopySchema),
  ),
  holdsWhileShared: Schema.optional(Schema.Boolean),
  setup: Schema.optional(Schema.Struct(SetupFitFields)),
})
export type PlaceDriverPreparation = Schema.Schema.Type<
  typeof PlaceDriverPreparationSchema
>

const {
  taskId: _taskId,
  identity: _identity,
  ...spareFields
} = PlacePreparationInputSchema.fields

export const PlaceDriverSparePreparationSchema = Schema.Struct({
  binding: PlaceHostValidatorBindingSchema,
  preparation: Schema.Struct(spareFields),
  artifact: PlaceDriverResolvedArtifactSchema,
  setupPlan: Schema.optional(VmSetupPlanSchema),
  guestPackCopyDigests: Schema.optional(Schema.Array(Name)),
  runtimeAdmission: Schema.optional(RuntimeExecutableAdmissionEnvelopeSchema),
})

export const PlaceDriverPreparedSchema = Schema.Struct({
  disposableJob: Schema.optional(Name),
  recoveryHandle: Schema.Json,
  value: Schema.Json,
  environmentDigest: EnvironmentDigestSchema,
  placeStart: Schema.optional(PlaceStartSchema),
  processId: Name,
  target: PlaceDriverExecTargetSchema,
  sharedHostFolder: Schema.optional(Name),
  workspacePathBindings: Schema.optional(PlaceWorkspacePathBindingsSchema),
  execEgressPorts: Schema.optional(Schema.Array(Positive)),
  networkCard: Schema.optional(Schema.Struct({ egressFile: Name })),
  shareId: Schema.optional(Name),
  instanceId: Schema.optional(Name),
})
export type PlaceDriverPrepared = Schema.Schema.Type<
  typeof PlaceDriverPreparedSchema
>

export const PlaceDriverSnapshotSchema = Schema.Struct({
  snapshotRef: Name,
  createdAtEpochMs: Count,
  incomplete: Schema.optional(Schema.Literal(true)),
})

export const PlaceDriverErrorCodeSchema = Schema.Literals([
  "provider_unavailable",
  "profile_unavailable",
  "workspace_incompatible",
  "policy_refused",
  "offer_refused",
  "presence_expired",
  "admission_refused",
  "launch_failed",
  "validation_failed",
  "transport_failed",
  "resource_exhausted",
  "cell_join_unsupported",
  "shutdown",
])

export const PlaceDriverFailureSchema = Schema.Struct({
  _tag: Schema.Literal("PlaceError"),
  code: PlaceDriverErrorCodeSchema,
  message: Schema.String,
  retryable: Schema.Boolean,
})
export type PlaceDriverFailure = Schema.Schema.Type<
  typeof PlaceDriverFailureSchema
>

export const PlaceFolderDiskWantSchema = Schema.Literals([
  "image",
  "image_or_fresh",
  "fresh",
])
export type PlaceFolderDiskWant = Schema.Schema.Type<
  typeof PlaceFolderDiskWantSchema
>

export const PlaceFolderKeySchema = Schema.String.check(
  Schema.isPattern(/^[a-f0-9]{64}$/u),
)

export const PLACE_FOLDER_IMAGE_LABEL_BYTES = 16_384

export const PlaceFolderImageLabelSchema = Schema.String.check(
  Schema.isMaxLength(PLACE_FOLDER_IMAGE_LABEL_BYTES),
)

export const PlaceFolderDiskDeviceSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("block"), serial: Name }),
  Schema.Struct({ kind: Schema.Literal("file"), path: Name }),
])
export type PlaceFolderDiskDevice = Schema.Schema.Type<
  typeof PlaceFolderDiskDeviceSchema
>

export const PlaceFolderDiskAttachedSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("attached"),
    device: PlaceFolderDiskDeviceSchema,
    image: Schema.NullOr(
      Schema.Struct({ imageId: Name, label: PlaceFolderImageLabelSchema }),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("taken"),
    device: Schema.NullOr(PlaceFolderDiskDeviceSchema),
  }),
])
export type PlaceFolderDiskAttached = Schema.Schema.Type<
  typeof PlaceFolderDiskAttachedSchema
>

const StandingSpaceSchema = Schema.Struct({
  spaceId: Name,
  spaceName: Name,
  count: Count,
  networkPosture: ExecutionNetworkPostureSchema,
})

const PlaceRefSchema = Schema.Struct({ placeId: Name })

const call = <
  Request extends Schema.Top & { readonly DecodingServices: never },
  Reply extends Schema.Top & { readonly DecodingServices: never },
>(
  request: Request,
  reply: Reply,
) => ({ request, reply })

const PlaceDriverCalls = {
  inspect: call(Schema.Struct({}), Schema.Json),
  capacity: call(
    Schema.Struct({
      binding: PlaceHostValidatorBindingSchema,
      preparation: PlacePreparationInputSchema,
    }),
    Schema.Struct({
      limit: Count,
      units: Count,
      active: Schema.optional(Positive),
    }),
  ),
  "prepare.boot": call(
    PlaceDriverPreparationSchema,
    Schema.Struct({
      bootId: Name,
      setup: Schema.Literals(["ready", "needed"]),
      target: PlaceDriverExecTargetSchema,
    }),
  ),
  "prepare.setupDone": call(
    Schema.Struct({
      bootId: Name,
      harnessInstalls: Schema.Array(VmSetupHarnessInstallSchema),
    }),
    Nothing,
  ),
  "prepare.take": call(
    Schema.Struct({ bootId: Name }),
    PlaceDriverPreparedSchema,
  ),
  "prepare.abort": call(Schema.Struct({ bootId: Name }), Nothing),
  close: call(
    Schema.Struct({
      recoveryHandle: Schema.Json,
      reason: PlaceDriverFailureSchema,
      handOff: Schema.optional(Schema.Literal(true)),
      keepForChildren: Schema.optional(Schema.Literal(true)),
    }),
    Nothing,
  ),
  release: call(
    Schema.Struct({
      preparation: PlacePreparationInputSchema,
      recoveryHandle: Schema.Json,
      returnsToTask: Schema.optional(Schema.Literal(true)),
    }),
    Schema.NullOr(Schema.Struct({ kept: Schema.Literal(true) })),
  ),
  stopping: call(
    Schema.Struct({ how: Schema.Literals(["silent", "quit"]) }),
    Nothing,
  ),
  share: call(
    Schema.Struct({
      recoveryHandle: Schema.Json,
      taskId: Name,
      workspace: PlaceAttemptWorkspaceSchema,
      guestPackCopies: Schema.optional(
        Schema.Array(PlaceDriverGuestPackCopySchema),
      ),
    }),
    Schema.Struct({
      shareId: Name,
      workspacePathBindings: Schema.optional(PlaceWorkspacePathBindingsSchema),
    }),
  ),
  unshare: call(Schema.Struct({ shareId: Name }), Nothing),
  sample: call(
    Schema.Struct({ recoveryHandle: Schema.Json }),
    Schema.NullOr(PlaceResourceSampleSchema),
  ),
  endpoint: call(
    Schema.Struct({
      of: Schema.Union([
        Schema.Struct({
          kind: Schema.Literal("prepared"),
          recoveryHandle: Schema.Json,
        }),
        Schema.Struct({ kind: Schema.Literal("boot"), bootId: Name }),
        Schema.Struct({ kind: Schema.Literal("spare"), spareId: Name }),
        Schema.Struct({ kind: Schema.Literal("build"), key: Name }),
      ]),
    }),
    Schema.Union([
      Schema.Struct({
        kind: Schema.Literal("endpoint"),
        endpoint: PlaceDriverEndpointSchema,
      }),
      Schema.Struct({ kind: Schema.Literal("gone") }),
    ]),
  ),
  spare: call(
    PlaceDriverSparePreparationSchema,
    Schema.NullOr(
      Schema.Struct({ spareId: Name, target: PlaceDriverExecTargetSchema }),
    ),
  ),
  "spare.claim": call(
    Schema.Struct({
      spareId: Name,
      preparation: PlaceDriverPreparationSchema,
    }),
    Schema.NullOr(PlaceDriverPreparedSchema),
  ),
  "spare.drop": call(Schema.Struct({ spareId: Name }), Nothing),
  "folderDisk.attach": call(
    Schema.Struct({
      recoveryHandle: Schema.Json,
      slot: Positive,
      folderKey: PlaceFolderKeySchema,
      want: PlaceFolderDiskWantSchema,
    }),
    Schema.NullOr(PlaceFolderDiskAttachedSchema),
  ),
  "folderDisk.release": call(
    Schema.Struct({ recoveryHandle: Schema.Json, slot: Positive }),
    Nothing,
  ),
  "folderImage.save": call(
    Schema.Struct({
      recoveryHandle: Schema.Json,
      slot: Positive,
      folderKey: PlaceFolderKeySchema,
      label: PlaceFolderImageLabelSchema,
    }),
    Schema.NullOr(Schema.Struct({ imageId: Name, allocatedBytes: Count })),
  ),
  "standing.keep": call(
    Schema.Struct({
      binding: PlaceHostValidatorBindingSchema,
      spaces: Schema.Array(StandingSpaceSchema),
    }),
    Schema.Array(Schema.String),
  ),
  "standing.reset": call(
    Schema.Struct({
      binding: PlaceHostValidatorBindingSchema,
      space: StandingSpaceSchema,
    }),
    Nothing,
  ),
  "standing.vms": call(
    Schema.Struct({ spaceId: Name }),
    Schema.Array(
      Schema.Struct({
        state: Schema.Literals(["starting", "running", "stopped", "failed"]),
        tasks: Count,
        statement: Schema.optional(Schema.String),
      }),
    ),
  ),
  "standing.wait": call(
    Schema.Struct({ spaceId: Name, taskId: Schema.optional(Name) }),
    Schema.NullOr(Schema.String),
  ),
  "vmSetup.key": call(
    Schema.Struct({
      binding: PlaceHostValidatorBindingSchema,
      ...SetupFitFields,
    }),
    Schema.Struct({ key: Name }),
  ),
  "vmSetup.begin": call(
    Schema.Struct({
      binding: PlaceHostValidatorBindingSchema,
      key: Name,
      ...SetupFitFields,
      artifact: PlaceDriverResolvedArtifactSchema,
    }),
    Schema.Union([
      Schema.Struct({
        kind: Schema.Literal("ready"),
        snapshot: PlaceDriverSnapshotSchema,
      }),
      Schema.Struct({
        kind: Schema.Literal("build"),
        target: PlaceDriverExecTargetSchema,
        deadlineEpochMs: Positive,
      }),
    ]),
  ),
  "vmSetup.commit": call(
    Schema.Struct({
      key: Name,
      harnessInstalls: Schema.Array(VmSetupHarnessInstallSchema),
    }),
    PlaceDriverSnapshotSchema,
  ),
  "vmSetup.abort": call(Schema.Struct({ key: Name }), Nothing),
  "vmSetup.snapshot": call(
    Schema.Struct({
      binding: PlaceHostValidatorBindingSchema,
      snapshotRef: Name,
      fit: Schema.optional(Schema.Struct(SetupFitFields)),
    }),
    Schema.NullOr(PlaceDriverSnapshotSchema),
  ),
  "vmSetup.attachedSpaces": call(
    Schema.Struct({ placeId: Name, spaceIds: Schema.Array(Name) }),
    Nothing,
  ),
  "provisioner.ready": call(
    PlaceRefSchema,
    Schema.Union([
      Schema.Struct({
        ready: Schema.Literal(true),
        note: Schema.optional(Schema.String),
      }),
      Schema.Struct({
        ready: Schema.Literal(false),
        reason: Schema.String,
        underway: Schema.optional(Schema.Boolean),
      }),
    ]),
  ),
  "provisioner.installedPart": call(
    Schema.Struct({ placeId: Name, packFeed: Name }),
    Schema.Union([
      Schema.Struct({ kind: Schema.Literal("unknown") }),
      Schema.Struct({ kind: Schema.Literal("current"), sentence: Name }),
      Schema.Struct({
        kind: Schema.Literal("differs"),
        sentence: Name,
        running: Count,
      }),
    ]),
  ),
  "provisioner.built": call(PlaceRefSchema, Schema.Boolean),
  "provisioner.toolsUnavailable": call(PlaceRefSchema, Schema.String),
  "provisioner.build": call(
    Schema.Struct({ placeId: Name, toolPath: Name }),
    Schema.Union([
      Schema.Struct({ kind: Schema.Literal("built") }),
      Schema.Struct({
        kind: Schema.Literal("needs_setup"),
        message: Schema.String,
      }),
    ]),
  ),
  "provisioner.remove": call(PlaceRefSchema, Nothing),
  "provisioner.administratorArguments": call(
    Schema.Struct({
      placeId: Name,
      packFeed: Name,
      gatewayRoot: Name,
      whenIdle: Schema.Boolean,
    }),
    Schema.Array(Schema.String),
  ),
}

export type PlaceDriverMethod = keyof typeof PlaceDriverCalls
export type PlaceDriverRequest<M extends PlaceDriverMethod> =
  Schema.Schema.Type<(typeof PlaceDriverCalls)[M]["request"]>
export type PlaceDriverReply<M extends PlaceDriverMethod> = Schema.Schema.Type<
  (typeof PlaceDriverCalls)[M]["reply"]
>

export type PlaceDriverCodec<Request, Reply> = {
  readonly request: Schema.Codec<Request, unknown>
  readonly reply: Schema.Codec<Reply, unknown>
}

export type PlaceDriverCodecTable = {
  readonly [M in PlaceDriverMethod]: PlaceDriverCodec<
    PlaceDriverRequest<M>,
    PlaceDriverReply<M>
  >
}

export const PlaceDriverCodecs: PlaceDriverCodecTable = PlaceDriverCalls

export const PLACE_DRIVER_EVENTS_METHOD = "events"

export const PlaceDriverEventSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("leaving"),
    recoveryHandle: Schema.Json,
  }),
  Schema.Struct({ kind: Schema.Literal("standing-changed") }),
  Schema.Struct({ kind: Schema.Literal("readiness-changed"), placeId: Name }),
])
export type PlaceDriverEvent = Schema.Schema.Type<typeof PlaceDriverEventSchema>

export const PlaceDriverProgressSchema = Schema.Struct({
  message: Schema.String,
  fraction: Schema.NullOr(
    Schema.Number.check(
      Schema.isGreaterThanOrEqualTo(0),
      Schema.isLessThanOrEqualTo(1),
    ),
  ),
})
export type PlaceDriverProgress = Schema.Schema.Type<
  typeof PlaceDriverProgressSchema
>

const PlaceDriverHostCalls = {
  event: call(PlaceDriverEventSchema, Nothing),
  progress: call(PlaceDriverProgressSchema, Nothing),
  "runtime-pack.execute": call(
    Schema.Struct({
      grantRef: Name,
      args: Schema.Array(Schema.String),
      environment: Schema.Record(Schema.String, Schema.String),
      timeoutMs: Positive,
    }),
    PlaceHostRuntimePackResultSchema,
  ),
  "account.secret": call(
    Schema.Struct({}),
    Schema.Struct({ secret: Schema.NullOr(Schema.String) }),
  ),
  "account.settings": call(
    Schema.Struct({}),
    Schema.Struct({
      settings: Schema.NullOr(Schema.Record(Schema.String, Schema.Json)),
    }),
  ),
  "place.dial-in": call(
    Schema.Struct({
      instanceKey: Name,
      jobSocket: Schema.optional(Schema.Boolean),
    }),
    Schema.Struct({
      instanceId: Name,
      credential: Name,
      handoverSocketPath: Name,
      notifySocketPath: Name,
      jobSocketPath: Schema.optional(Name),
      relaySocketPath: Name,
    }),
  ),
  "place.dial-in.connected": call(
    Schema.Struct({ instanceId: Name, withinMs: Schema.optional(Positive) }),
    Schema.Struct({ fence: ExecFenceMetadataSchema }),
  ),
  "place.dial-in.rotate": call(
    Schema.Struct({ instanceId: Name }),
    Schema.Struct({ fence: ExecFenceMetadataSchema }),
  ),
  "place.dial-in.end": call(
    Schema.Struct({ instanceId: Name, reason: Schema.String }),
    Nothing,
  ),
  "place.dial-in.launched": call(
    Schema.Struct({ instanceId: Name, processId: Positive }),
    Nothing,
  ),
  "place.dial-in.resume": call(
    Schema.Struct({ instanceKey: Name }),
    Schema.NullOr(
      Schema.Struct({
        instanceId: Name,
        relaySocketPath: Name,
        fence: ExecFenceMetadataSchema,
      }),
    ),
  ),
}

export type PlaceDriverHostMethod = keyof typeof PlaceDriverHostCalls
export type PlaceDriverHostRequest<M extends PlaceDriverHostMethod> =
  Schema.Schema.Type<(typeof PlaceDriverHostCalls)[M]["request"]>
export type PlaceDriverHostReply<M extends PlaceDriverHostMethod> =
  Schema.Schema.Type<(typeof PlaceDriverHostCalls)[M]["reply"]>

export type PlaceDriverHostCodecTable = {
  readonly [M in PlaceDriverHostMethod]: PlaceDriverCodec<
    PlaceDriverHostRequest<M>,
    PlaceDriverHostReply<M>
  >
}

export const PlaceDriverHostCodecs: PlaceDriverHostCodecTable =
  PlaceDriverHostCalls

export type PlaceDriverCall = {
  readonly progress: (progress: PlaceDriverProgress) => Effect.Effect<void>
}

export type PlaceDriverApi = {
  readonly [M in PlaceDriverMethod]?: (
    request: PlaceDriverRequest<M>,
    call: PlaceDriverCall,
  ) => Effect.Effect<PlaceDriverReply<M>, PlaceError>
}

export class PlaceDriver extends Context.Service<PlaceDriver, PlaceDriverApi>()(
  "@outer/services/PlaceDriver",
) {}

export type PlaceDriverHostApi = {
  readonly opening: PlaceDriverOpening
  readonly emit: (event: PlaceDriverEvent) => Effect.Effect<void>
  readonly executeRuntimePack: (
    input: PlaceDriverHostRequest<"runtime-pack.execute">,
  ) => Effect.Effect<PlaceHostRuntimePackResult, PlaceError>
  readonly accountSecret: Effect.Effect<Option.Option<string>, PlaceError>
  readonly accountSettings: Effect.Effect<
    Option.Option<Readonly<Record<string, Schema.Json>>>,
    PlaceError
  >
  readonly dialIn: (
    input: PlaceDriverHostRequest<"place.dial-in">,
  ) => Effect.Effect<PlaceDriverHostReply<"place.dial-in">, PlaceError>
  readonly dialInConnected: (
    input: PlaceDriverHostRequest<"place.dial-in.connected">,
  ) => Effect.Effect<
    PlaceDriverHostReply<"place.dial-in.connected">,
    PlaceError
  >
  readonly rotateDialIn: (
    input: PlaceDriverHostRequest<"place.dial-in.rotate">,
  ) => Effect.Effect<PlaceDriverHostReply<"place.dial-in.rotate">, PlaceError>
  readonly endDialIn: (
    input: PlaceDriverHostRequest<"place.dial-in.end">,
  ) => Effect.Effect<void, PlaceError>
  readonly dialInLaunched: (
    input: PlaceDriverHostRequest<"place.dial-in.launched">,
  ) => Effect.Effect<void, PlaceError>
  readonly resumeDialIn: (
    input: PlaceDriverHostRequest<"place.dial-in.resume">,
  ) => Effect.Effect<PlaceDriverHostReply<"place.dial-in.resume">, PlaceError>
}

export class PlaceDriverHost extends Context.Service<
  PlaceDriverHost,
  PlaceDriverHostApi
>()("@outer/services/PlaceDriverHost") {}
