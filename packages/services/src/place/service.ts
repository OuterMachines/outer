import type { ExplicitProcessEnvironment } from "@outer/process-environment/host"
import type { FolderContentStore } from "#services/folder-content/index"
import { OwnerPrincipalRefSchema } from "@outer/gate/contracts/owner-principal"
import type { RuntimePackGuestCopyRoots } from "@outer/gate/contracts/runtime-packs"
import { VmSetupToolPathSchema } from "@outer/gate/contracts/vm-setup"
import { createHash } from "node:crypto"
import {
  PlaceCapabilitiesSchema,
  PlaceSizeRangeSchema,
  PlaceSizeSchema,
  SpaceVmDiskBytesSchema,
  type PlaceCapabilities,
  type PlaceSizeRange,
} from "@outer/gate/contracts/place-requirements"
import type { WorkspaceLogicalFolderCapture } from "#services/place/workspace-capture"
import type { PlaceExecEgress } from "#services/place/host-broker"
import {
  ExecutionSurfaceResourceQuantitiesSchema,
  ExecutionSurfaceRuntimePackAvailabilityListSchema,
  ExecutionSurfaceRuntimePackGuestSupplySchema,
  ExecutionSurfaceRuntimePackSupplyBoundarySchema,
  executionSurfaceRuntimePackGuestSupplyFailure,
  type ExecutionSurfaceRuntimePackAvailability,
  type ExecutionSurfaceRuntimePackGuestSupply,
  type ExecutionSurfaceRuntimePackSupplyBoundary,
} from "@outer/gate/contracts/execution-surface-placement"
import {
  type EnvironmentDigest,
  type PlaceStart,
  type PlaceDeclaration,
  PlaceDeclarationSchema,
  type WorkspaceIsolationOwner,
  WorkspaceIsolationOwnerSchema,
} from "@outer/gate/contracts/place"
import type {
  ExecutionBrokerSupport,
  ExecutionCellLaunchRequest as PhysicalExecutionLaunchRequest,
  ExecutionConfinementClaims,
  ExecutionConfinementClass,
  ExecutionEgressFact,
  ExecutionEnforcementMechanism,
  ExecutionEnvironmentProjectionClass,
  ExecutionEvidenceCustody,
  ExecutionHostProviderRef,
  ExecutionNetworkPosture,
  ExecutionRecoverySupport,
  ExecutionValidatorRequirement,
  ExecutionWorkspaceKind,
  PhysicalExecutionReceipt,
} from "@outer/gate/contracts/execution-host"
import {
  decodePhysicalExecutionReceipt,
  ExecutionBrokerSupportSchema,
  ExecutionCellLaunchRequestSchema as PhysicalExecutionLaunchRequestSchema,
  ExecutionConfinementClaimsSchema,
  ExecutionConfinementClassSchema,
  ExecutionEnforcementMechanismSchema,
  ExecutionEnvironmentProjectionClassSchema,
  ExecutionEvidenceCustodySchema,
  ExecutionHostProviderRefSchema,
  ExecutionNetworkPostureSchema,
  ExecutionRecoverySupportSchema,
  ExecutionValidatorRequirementSchema,
  ExecutionWorkspaceKindSchema,
  executionReceiptSatisfies,
} from "@outer/gate/contracts/execution-host"
import {
  Data,
  Effect,
  Context as EffectContext,
  Layer,
  type Option,
  Queue,
  Ref,
  Schema,
  type Scope,
  type Types,
} from "effect"
import * as Crypto from "@outer/utils/crypto"
import { VisorError } from "@outermachines/visor/shared/errors"
import * as Hex from "effect/encoding/Hex"
import * as NodeCrypto from "@outer/utils/node-crypto"

export type PlaceFrame = {
  readonly streamId: string
  readonly sequence: number
  readonly kind: "data" | "end" | "error" | "heartbeat"
  readonly payload?: Uint8Array
  readonly error?: {
    readonly code: string
    readonly message: string
  }
}

export type PlaceChannel = {
  readonly send: (frame: PlaceFrame) => Effect.Effect<void, PlaceError>
  readonly receive: Effect.Effect<PlaceFrame, PlaceError>
  readonly close: (reason: PlaceError) => Effect.Effect<void>
}

export type PlaceObservation = {
  readonly status: "starting" | "ready" | "stopping" | "stopped" | "failed"
  readonly activeStreams: number
  readonly lastHeartbeatAt: string | null
}

export type PlaceResourceSample = {
  readonly processId: number | null
  readonly rssBytes: number
  readonly cpuTimeMs: number
  readonly processCount: number | null
  readonly openFileCount: number | null
  readonly sampledAt: string
}

export type PlaceReadOnlyProcessStart = {
  readonly command: string
  readonly cwd: string
  readonly environment: Readonly<Record<string, string>>
}

export type PlaceProcessOutput =
  | {
      readonly kind: "stdout" | "stderr"
      readonly payload: Uint8Array
    }
  | {
      readonly kind: "exit"
      readonly exitCode: number | null
      readonly exitSignal?: string
      readonly jobs?: true
    }

export type PlaceReadOnlyProcess = {
  readonly output: Effect.Effect<PlaceProcessOutput, PlaceError>
  readonly write: (payload: Uint8Array) => Effect.Effect<void, PlaceError>
}

export type PlaceMcpServerStart = {
  readonly folder: string
  readonly readPaths: ReadonlyArray<string>
  readonly executablePaths: ReadonlyArray<string>
  readonly packs: ReadonlyArray<string>
  readonly within?: "task"
  readonly writePaths?: ReadonlyArray<string>
  readonly outboundEndpoints?: ReadonlyArray<{
    readonly address: string
    readonly port: number
    readonly inside?: PlaceNetworkHolder
  }>
  readonly keep?: PlaceServerKeep
}

export type PlaceServerKeep = {
  readonly folder: string
  readonly reads: ReadonlyArray<string>
  readonly needs: ReadonlyArray<string>
  readonly copies: string
  readonly init?: string
  readonly compare: boolean
  readonly taskOwn: ReadonlyArray<string>
}

export type PlaceNetworkHolder = {
  readonly argv: ReadonlyArray<string>
  readonly environment: ExplicitProcessEnvironment
}

export type PlaceProcessOwner = {
  readonly taskId: string
  readonly placeId: string
  readonly attemptId?: string
  readonly toolCallId?: string
  readonly command?: string
}

export type ExecutableStatus = "present" | "absent" | "unknown"
export type ExecutableLookup = (input: {
  readonly discoveryScope?: string
  readonly name: string
  readonly cwd: string
  readonly environment: Readonly<Record<string, string>>
}) => Effect.Effect<ExecutableStatus>

export type PlaceProcessStart = {
  readonly argv: ReadonlyArray<string>
  readonly cwd: string
  readonly environment: Readonly<Record<string, string>>
  readonly mcpServer?: PlaceMcpServerStart
  readonly backgroundJobs?: "kept"
  readonly owner?: PlaceProcessOwner
  readonly toolServer?: { readonly key: string }
  readonly outsideSandbox?: true
}

export type PlaceProcess = PlaceReadOnlyProcess & {
  readonly closeInput: Effect.Effect<void, PlaceError>
  readonly stop: Effect.Effect<void, PlaceError>
  readonly reown?: (owner: PlaceProcessOwner) => Effect.Effect<void>
  readonly jobsRunning?: Effect.Effect<boolean, PlaceError>
  readonly processGroup?: number
}

export type PlaceCopyEntry =
  WorkspaceLogicalFolderCapture["materializations"][number]["entries"][number]

export type PlaceCopyAt = {
  readonly folder: string
  readonly name: string
}

export type PlaceCopyDisk = {
  readonly folderKey: string
  readonly want: "image" | "image_or_fresh" | "fresh"
}

export type PlaceCopyDiskUsed = {
  readonly imageId: string | null
  readonly label: string | null
}

export type PlaceCopyOutput = {
  readonly path: string
  readonly directory: boolean
}

export type PlaceCopyDiskSaved = {
  readonly imageId: string
  readonly allocatedBytes: number
}

export type PlaceCopies = {
  readonly laysOutIn?: (folder: string) => boolean
  readonly open: (copy: {
    readonly key: string
    readonly logicalTarget: string
    readonly entries: ReadonlyArray<PlaceCopyEntry>
    readonly at?: PlaceCopyAt | undefined
    readonly disk?: PlaceCopyDisk | undefined
  }) => Effect.Effect<
    {
      readonly root: string
      readonly reused: boolean
      readonly disk?: PlaceCopyDiskUsed
    },
    PlaceError
  >
  readonly diskOf?: (key: string) => PlaceCopyDiskUsed | undefined
  readonly surveyOutputs?: (
    key: string,
  ) => Effect.Effect<ReadonlyArray<PlaceCopyOutput>, PlaceError>
  readonly saveDisk?: (
    key: string,
    input: {
      readonly folderKey: string
      readonly label: string
      readonly drop: ReadonlyArray<string>
    },
  ) => Effect.Effect<PlaceCopyDiskSaved | null, PlaceError>
  readonly update: (
    key: string,
    changes: {
      readonly entries: ReadonlyArray<PlaceCopyEntry>
      readonly removed: ReadonlyArray<string>
    },
  ) => Effect.Effect<
    | { readonly kind: "applied" }
    | { readonly kind: "clash"; readonly paths: ReadonlyArray<string> },
    PlaceError
  >
  readonly hold: (
    key: string,
    changes: {
      readonly entries: ReadonlyArray<PlaceCopyEntry>
      readonly removed: ReadonlyArray<string>
    },
  ) => Effect.Effect<void, PlaceError>
  readonly capture: (
    key: string,
    since: string | null | undefined,
  ) => Effect.Effect<WorkspaceLogicalFolderCapture, PlaceError>
  readonly read: (request: {
    readonly key: string
    readonly path: string
    readonly contentDigest: string
    readonly offset: number
  }) => Effect.Effect<Uint8Array, PlaceError>
  readonly madeHere?: (key: string) => Effect.Effect<PlaceCopyMade, PlaceError>
  readonly madeBefore?: (
    key: string,
    at?: PlaceCopyAt,
  ) => Effect.Effect<PlaceCopyMade | null, PlaceError>
}

export type PlaceCopyMade = {
  readonly entries: ReadonlyArray<PlaceCopyEntry>
  readonly removed: ReadonlyArray<string>
  readonly was: ReadonlyMap<string, PlaceCopyEntry | undefined>
}

export const PlaceWorkspacePathBindingsSchema = Schema.Array(
  Schema.Struct({
    from: Schema.NonEmptyString.check(Schema.isMaxLength(8192)),
    to: Schema.NonEmptyString.check(Schema.isMaxLength(8192)),
  }),
).check(Schema.isMaxLength(1024))

export function environmentDigestOf(
  parts: Readonly<Record<string, string | number | null>>,
): Effect.Effect<EnvironmentDigest, PlaceError> {
  const ordered = Object.keys(parts)
    .sort()
    .map((key) => [key, parts[key]])
  return Crypto.Crypto.use((crypto) =>
    crypto.digest("SHA-256", new TextEncoder().encode(JSON.stringify(ordered))),
  ).pipe(
    Effect.map((bytes): EnvironmentDigest => `sha256:${Hex.encode(bytes)}`),
    Effect.mapError((cause) =>
      placeError({
        code: "validation_failed",
        message: "A place digest could not be computed.",
        cause,
      }),
    ),
    Effect.provide(NodeCrypto.layer),
  )
}

export function vmSetupDigestOf(plan: {
  readonly assembledDigest: string
  readonly bootDigest: string
}) {
  return environmentDigestOf({
    assembled: plan.assembledDigest,
    boot: plan.bootDigest,
  })
}

export type PlaceReach = {
  readonly reads: ReadonlyArray<string>
  readonly writes: ReadonlyArray<string>
  readonly widerPlaceId?: string
}

export type PlaceResource = {
  readonly environmentDigest: EnvironmentDigest
  readonly placeStart?: PlaceStart
  readonly workspacePathBindings?: Schema.Schema.Type<
    typeof PlaceWorkspacePathBindingsSchema
  >
  readonly request: PhysicalExecutionLaunchRequest
  readonly value: unknown
  /**
   * Provider-private, JSON-serializable identity used only to fence a launch
   * that survived its supervising computer process.
   */
  readonly recoveryHandle?: unknown
  readonly channel: PlaceChannel
  /**
   * Provider-issued receipt for profiles whose validator is part of the
   * provider boundary. Profiles that require an independent validator must
   * return null; the host authority constructs their receipt after launch.
   */
  readonly receipt: PhysicalExecutionReceipt | null
  readonly observe: Effect.Effect<PlaceObservation, PlaceError>
  readonly sampleResources: Effect.Effect<PlaceResourceSample, PlaceError>
  readonly startReadOnlyProcess?: (
    start: PlaceReadOnlyProcessStart,
  ) => Effect.Effect<PlaceReadOnlyProcess, PlaceError, Scope.Scope>
  readonly lookupExecutable?: ExecutableLookup
  readonly verifyJobRenderNode?: (
    minor: number,
  ) => Effect.Effect<ExecutableStatus>
  readonly prepareCommands?: (cwd: string) => Effect.Effect<void, PlaceError>
  readonly startProcess?: (
    start: PlaceProcessStart,
  ) => Effect.Effect<PlaceProcess, PlaceError, Scope.Scope>
  readonly keptToolServer?: (
    key: string,
  ) => Effect.Effect<Option.Option<PlaceProcess>, PlaceError, Scope.Scope>
  readonly instanceId?: string
  readonly quietForMs?: Effect.Effect<number> | undefined
  readonly placeCopies?: PlaceCopies
  readonly sharedHostFolder?: string
  readonly processTools?: string
  readonly processMounts?: Effect.Effect<string>
  readonly startEgress?: (
    egress: PlaceExecEgress,
    key: string,
  ) => Effect.Effect<void, PlaceError, Scope.Scope>
  readonly connectPort?: PlacePortDial
  readonly reach?: PlaceReach
  readonly confinesCommands?: true
  readonly leavesSandbox?: true
  readonly processRoot?: number
  readonly shutdown: (
    reason: PlaceError,
    options?: PlaceShutdownOptions,
  ) => Effect.Effect<void>
}

export type PlacePortConnection = {
  readonly write: (bytes: Uint8Array) => Effect.Effect<void, PlaceError>
  readonly end: Effect.Effect<void, PlaceError>
  readonly read: Effect.Effect<Uint8Array | null, PlaceError>
  readonly close: Effect.Effect<void>
}

export type PlacePortRefusal =
  | "nothing_listens"
  | "timed_out"
  | "too_many_connections"

export type PlacePortDialed =
  | { readonly kind: "open"; readonly connection: PlacePortConnection }
  | { readonly kind: "refused"; readonly refusal: PlacePortRefusal }

export type PlacePortDial = (
  port: number,
) => Effect.Effect<PlacePortDialed, PlaceError, Scope.Scope>

export type PlaceShutdownOptions = {
  readonly handOff?: true
  readonly keepForChildren?: true
}

export type PlaceProfile = {
  readonly availableConcurrentAttempts?: number
  readonly placeSizes?: PlaceSizeRange
  readonly placeCapabilities?: PlaceCapabilities
  readonly profileId: string
  readonly profileFingerprint: string
  readonly confinementClass: ExecutionConfinementClass
  readonly claims: ExecutionConfinementClaims
  readonly place?: PlaceDeclaration
  readonly enforcementMechanisms: ReadonlyArray<ExecutionEnforcementMechanism>
  readonly brokerSupport: ExecutionBrokerSupport
  readonly environmentProjectionClasses: ReadonlyArray<ExecutionEnvironmentProjectionClass>
  readonly recoverySupport: ExecutionRecoverySupport
  readonly validatorRequirement: ExecutionValidatorRequirement
  readonly supportedWorkspaceKinds: ReadonlyArray<ExecutionWorkspaceKind>
  readonly supportedWorkspaceIsolationOwners: ReadonlyArray<WorkspaceIsolationOwner>
  readonly runtimePackAvailability?: ReadonlyArray<ExecutionSurfaceRuntimePackAvailability>
  readonly runtimePackSupplyBoundary?: ExecutionSurfaceRuntimePackSupplyBoundary
  readonly runtimePackGuestSupply?: ExecutionSurfaceRuntimePackGuestSupply
  readonly runtimePackGuestCopyRoots?: RuntimePackGuestCopyRoots
}

function orderedUniqueWorkspaceIsolationOwners(
  owners: ReadonlyArray<WorkspaceIsolationOwner>,
) {
  return (
    owners.length > 0 &&
    owners.every((owner, index) => index === 0 || owners[index - 1]! < owner)
  )
}

export const PlaceProfileSchema = Schema.Struct({
  availableConcurrentAttempts: Schema.optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  ),
  placeSizes: Schema.optional(PlaceSizeRangeSchema),
  placeCapabilities: Schema.optional(PlaceCapabilitiesSchema),
  profileId: Schema.NonEmptyString,
  profileFingerprint: Schema.String.check(
    Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
  ),
  confinementClass: ExecutionConfinementClassSchema,
  claims: ExecutionConfinementClaimsSchema,
  place: Schema.optional(PlaceDeclarationSchema),
  enforcementMechanisms: Schema.Array(
    ExecutionEnforcementMechanismSchema,
  ).check(Schema.isMinLength(1)),
  brokerSupport: ExecutionBrokerSupportSchema,
  environmentProjectionClasses: Schema.Array(
    ExecutionEnvironmentProjectionClassSchema,
  ).check(Schema.isMinLength(1)),
  recoverySupport: ExecutionRecoverySupportSchema,
  validatorRequirement: ExecutionValidatorRequirementSchema,
  supportedWorkspaceKinds: Schema.Array(ExecutionWorkspaceKindSchema),
  supportedWorkspaceIsolationOwners: Schema.Array(
    WorkspaceIsolationOwnerSchema,
  ).check(
    Schema.makeFilter((owners) =>
      orderedUniqueWorkspaceIsolationOwners(owners)
        ? undefined
        : "Place workspace-isolation owners must be nonempty, sorted, and unique.",
    ),
  ),
  runtimePackAvailability: Schema.optional(
    ExecutionSurfaceRuntimePackAvailabilityListSchema,
  ),
  runtimePackSupplyBoundary: Schema.optional(
    ExecutionSurfaceRuntimePackSupplyBoundarySchema,
  ),
  runtimePackGuestSupply: Schema.optional(
    ExecutionSurfaceRuntimePackGuestSupplySchema,
  ),
  runtimePackGuestCopyRoots: Schema.optional(
    Schema.Struct({
      copies: VmSetupToolPathSchema,
      records: VmSetupToolPathSchema,
    }),
  ),
}).check(Schema.makeFilter(executionSurfaceRuntimePackGuestSupplyFailure))

export type PlaceCapabilityReport = {
  readonly provider: ExecutionHostProviderRef
  readonly trust: "built_in" | "verified_host_extension"
  readonly validatorFingerprint: string
  readonly supportedCustodies: ReadonlyArray<ExecutionEvidenceCustody>
  readonly profiles: ReadonlyArray<PlaceProfile>
  readonly reportedAt: string
}

export const PlaceCapabilityReportSchema = Schema.Struct({
  provider: ExecutionHostProviderRefSchema,
  trust: Schema.Literals(["built_in", "verified_host_extension"]),
  validatorFingerprint: Schema.String.check(
    Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
  ),
  supportedCustodies: Schema.Array(ExecutionEvidenceCustodySchema),
  profiles: Schema.Array(PlaceProfileSchema),
  reportedAt: Schema.NonEmptyString,
})

export const decodePlaceCapabilityReport = Schema.decodeUnknownSync(
  PlaceCapabilityReportSchema,
  {
    onExcessProperty: "error",
  },
)

export type PlaceLaunchInput = {
  readonly request: PhysicalExecutionLaunchRequest
  readonly content?: FolderContentStore
  /**
   * Host-private launch material. It is deliberately not part of the Gate ABI:
   * local pipes, container attach handles, and remote streams have different
   * construction state but must all honor the same immutable request.
   */
  readonly payload: unknown
}

export const PlaceSuccessorInputSchema = Schema.Struct({
  request: PhysicalExecutionLaunchRequestSchema,
  predecessor: PhysicalExecutionLaunchRequestSchema,
  payload: Schema.optional(Schema.Unknown),
}).check(
  Schema.makeFilter((input) => {
    const next = input.request
    const previous = input.predecessor
    return next.launchId !== previous.launchId &&
      next.executionIdentity.attemptId !==
        previous.executionIdentity.attemptId &&
      next.taskPlaceBinding !== undefined &&
      previous.taskPlaceBinding !== undefined &&
      next.taskPlaceBinding.providerId ===
        previous.taskPlaceBinding.providerId &&
      next.taskPlaceBinding.profileId === previous.taskPlaceBinding.profileId &&
      Schema.toEquivalence(
        PhysicalExecutionLaunchRequestSchema.fields.ownerPrincipal,
      )(next.ownerPrincipal, previous.ownerPrincipal) &&
      Schema.toEquivalence(
        PhysicalExecutionLaunchRequestSchema.fields.provider,
      )(next.provider, previous.provider) &&
      next.selectedProfileId === previous.selectedProfileId &&
      next.selectedProfileFingerprint === previous.selectedProfileFingerprint &&
      next.imageFingerprint === previous.imageFingerprint &&
      next.networkPosture === previous.networkPosture &&
      Schema.toEquivalence(
        PhysicalExecutionLaunchRequestSchema.fields.runtimePackSupplyTarget,
      )(next.runtimePackSupplyTarget, previous.runtimePackSupplyTarget)
      ? undefined
      : "A successor takes over only the same author's place on the same computer, provider, profile, image and network setting; after a network change the successor's place is rebuilt under the new setting."
  }),
)

export type PlaceSuccessorInput = Schema.Schema.Type<
  typeof PlaceSuccessorInputSchema
>

export function validatePlaceSuccessorInput(
  value: Schema.Schema.Type<typeof Schema.Unknown>,
) {
  return Schema.decodeUnknownEffect(PlaceSuccessorInputSchema, {
    onExcessProperty: "error",
  })(value).pipe(
    Effect.mapError((cause) =>
      placeError({
        code: "validation_failed",
        message: "Execution host received an invalid successor place binding.",
        cause,
      }),
    ),
  )
}

export type PlaceReleaseInput = {
  readonly request: PhysicalExecutionLaunchRequest
  readonly recoveryHandle: unknown
  readonly reason: PlaceError
}

export const DISPOSABLE_JOB_BROKER = "declared_job:disposable.v1"

export const PlacePreparationInputSchema = Schema.Struct({
  taskId: Schema.NonEmptyString,
  spaceId: Schema.NonEmptyString,
  ownerPrincipal: OwnerPrincipalRefSchema,
  identity: Schema.NonEmptyString,
  placeId: Schema.NonEmptyString,
  provider: ExecutionHostProviderRefSchema,
  profileId: Schema.NonEmptyString,
  profileFingerprint: Schema.NonEmptyString,
  networkPosture: ExecutionNetworkPostureSchema,
  placeSize: Schema.optional(PlaceSizeSchema),
  placeDiskBytes: Schema.optional(SpaceVmDiskBytesSchema),
  disposableJob: Schema.optional(
    Schema.Struct({
      reservationId: Schema.NonEmptyString,
      resources: ExecutionSurfaceResourceQuantitiesSchema,
    }),
  ),
  expiresAtEpochMs: Schema.Number.check(
    Schema.isInt(),
    Schema.isGreaterThan(0),
  ),
})
export type PlacePreparationInput = Schema.Schema.Type<
  typeof PlacePreparationInputSchema
>

const { taskId: _taskId, ...pooledPreparationFields } =
  PlacePreparationInputSchema.fields

export const PlacePoolPreparationInputSchema = Schema.Struct({
  ...pooledPreparationFields,
  slotId: Schema.NonEmptyString,
})
export type PlacePoolPreparationInput = Schema.Schema.Type<
  typeof PlacePoolPreparationInputSchema
>

export type PlaceProviderApi = {
  readonly prepare?: (input: {
    readonly preparation: PlacePreparationInput | PlacePoolPreparationInput
    readonly payload: unknown
  }) => Effect.Effect<Omit<PlaceResource, "request">, PlaceError>
  readonly releasePrepared?: (input: {
    readonly preparation: PlacePreparationInput
    readonly recoveryHandle: unknown
  }) => Effect.Effect<void, PlaceError>
  readonly capabilities: Effect.Effect<PlaceCapabilityReport, PlaceError>
  readonly launch?: (
    input: PlaceLaunchInput,
  ) => Effect.Effect<PlaceResource, PlaceError>
  readonly launchSuccessor?: (
    input: PlaceSuccessorInput,
  ) => Effect.Effect<PlaceResource, PlaceError>
  readonly release?: (
    input: PlaceReleaseInput,
  ) => Effect.Effect<void, PlaceError>
}

export class PlaceProvider extends EffectContext.Service<
  PlaceProvider,
  PlaceProviderApi
>()("@outer/services/PlaceProvider") {}

export type PlaceValidatorApi = {
  readonly validate: (input: {
    readonly request: PhysicalExecutionLaunchRequest
    readonly constructedEvidence: unknown
  }) => Effect.Effect<PhysicalExecutionReceipt, PlaceError>
}

export class PlaceValidator extends EffectContext.Service<
  PlaceValidator,
  PlaceValidatorApi
>()("@outer/services/PlaceValidator") {}

export type PlaceRequestDelivery = "not_sent" | "unanswered"

type PlaceErrorFields = {
  readonly code:
    | "provider_unavailable"
    | "profile_unavailable"
    | "workspace_incompatible"
    | "policy_refused"
    | "offer_refused"
    | "presence_expired"
    | "admission_refused"
    | "launch_failed"
    | "validation_failed"
    | "transport_failed"
    | "resource_exhausted"
    | "cell_join_unsupported"
    | "shutdown"
  readonly message: string
  readonly retryable: boolean
  readonly delivery?: PlaceRequestDelivery
  readonly cause?: unknown
}

export class PlaceError extends Data.TaggedError(
  "PlaceError",
)<PlaceErrorFields> {}

export const OUTSIDE_SANDBOX_REFUSED =
  "This place runs every command inside its sandbox, so it cannot run one outside it; nothing ran."

export function placeError(input: {
  readonly code: PlaceError["code"]
  readonly message: string
  readonly retryable?: boolean
  readonly delivery?: PlaceRequestDelivery | undefined
  readonly cause?: unknown
}) {
  const fields: Types.Mutable<PlaceErrorFields> = {
    code: input.code,
    message: input.message,
    retryable: input.retryable ?? false,
  }
  if (input.delivery !== undefined) fields.delivery = input.delivery
  if (input.cause !== undefined) fields.cause = input.cause
  return new PlaceError(fields)
}

const placeCodeOfVisor = (code: VisorError["code"]): PlaceError["code"] =>
  code === "not_found" || code === "conflict"
    ? "validation_failed"
    : code === "lease_refused"
      ? "admission_refused"
      : code

export function placeErrorFromVisor(error: VisorError | PlaceError) {
  return error instanceof PlaceError
    ? error
    : placeError({
        code: placeCodeOfVisor(error.code),
        message: error.message,
        retryable: error.retryable,
        delivery: error.delivery,
        cause: error.cause,
      })
}

export const placeExecServerError = (message: string) => (cause: unknown) =>
  cause instanceof PlaceError || cause instanceof VisorError
    ? placeErrorFromVisor(cause)
    : placeError({ code: "transport_failed", message, cause })

export function withDelivery(
  cause: PlaceError,
  delivery: PlaceRequestDelivery,
) {
  return placeError({
    code: cause.code,
    message: cause.message,
    retryable: cause.retryable,
    delivery,
    cause: cause.cause,
  })
}

function sameProvider(
  left: ExecutionHostProviderRef,
  right: ExecutionHostProviderRef,
) {
  return JSON.stringify(left) === JSON.stringify(right)
}

export function validateExecutionHostReceiptBinding(input: {
  readonly request: PhysicalExecutionLaunchRequest
  readonly receipt: unknown
  readonly profile: PlaceProfile
  readonly validatorFingerprint: string
  readonly supportedCustodies: ReadonlyArray<ExecutionEvidenceCustody>
}) {
  return Effect.try({
    try: () => decodePhysicalExecutionReceipt(input.receipt),
    catch: (cause) =>
      placeError({
        code: "validation_failed",
        message: "Execution host returned an invalid physical receipt.",
        cause,
      }),
  }).pipe(
    Effect.flatMap((receipt) => {
      const workspaceFingerprint =
        input.request.workspaceLease?.leaseFingerprint ?? null
      const expectedAssurance = executionReceiptAssuranceFacts({
        request: input.request,
        profile: input.profile,
        validatorFingerprint: input.validatorFingerprint,
      })
      const {
        validatorEvidence: _expectedValidatorEvidence,
        ...expectedBindingFacts
      } = expectedAssurance
      if (
        receipt.launchId !== input.request.launchId ||
        receipt.cellId !== input.request.cellId ||
        receipt.imageFingerprint !== input.request.imageFingerprint ||
        receipt.authorityFingerprint !== input.request.authorityFingerprint ||
        receipt.profileId !== input.request.selectedProfileId ||
        receipt.profileId !== input.profile.profileId ||
        receipt.profileFingerprint !==
          input.request.selectedProfileFingerprint ||
        receipt.profileFingerprint !== input.profile.profileFingerprint ||
        receipt.confinementClass !== input.profile.confinementClass ||
        JSON.stringify(receipt.claims) !==
          JSON.stringify(
            executionLaunchReceiptClaims({
              request: input.request,
              profile: input.profile,
            }),
          ) ||
        JSON.stringify({
          executionIdentity: receipt.executionIdentity,
          ranIn: receipt.ranIn,
          directNetwork: receipt.directNetwork,
          brokerEnforcement: receipt.brokerEnforcement,
          credentialCustody: receipt.credentialCustody,
          place: receipt.place,
          recovery: receipt.recovery,
          ...(receipt.network === undefined
            ? {}
            : {
                network: {
                  posture: receipt.network.posture,
                  egress: receipt.network.egress,
                },
              }),
        }) !== JSON.stringify(expectedBindingFacts) ||
        receipt.validatorEvidence.challengeFingerprint !==
          input.request.receiptChallengeFingerprint ||
        receipt.validatorEvidence.validatorFingerprint !==
          input.validatorFingerprint ||
        receipt.validatorEvidence.result !== "verified" ||
        receipt.validatorFingerprint !== input.validatorFingerprint ||
        !input.supportedCustodies.includes(receipt.custody) ||
        receipt.workspaceLeaseFingerprint !== workspaceFingerprint ||
        receipt.admissionNonceFingerprint !==
          `sha256:${createHash("sha256")
            .update(JSON.stringify(input.request.admission.nonce))
            .digest("hex")}` ||
        !sameProvider(receipt.provider, input.request.provider)
      ) {
        return Effect.fail(
          placeError({
            code: "validation_failed",
            message:
              "Physical execution receipt does not bind the exact launch, provider, profile, validator, admission, image, authority, workspace, and custody.",
          }),
        )
      }
      if (
        executionLaunchPlaceIssue({
          request: input.request,
          profile: input.profile,
        }) !== undefined ||
        !input.profile.environmentProjectionClasses.includes(
          input.request.place.projectionClass,
        )
      ) {
        return Effect.fail(
          placeError({
            code: "policy_refused",
            message:
              "Execution host profile contradicts the admitted place or does not advertise the place projection class.",
          }),
        )
      }
      if (
        !executionReceiptSatisfies({
          receipt,
          requirement: input.request.confinement,
        })
      ) {
        return Effect.fail(
          placeError({
            code: "policy_refused",
            message:
              "Physical execution receipt does not satisfy the launch confinement requirement.",
          }),
        )
      }
      return Effect.succeed(receipt)
    }),
  )
}

export function executionLaunchPlaceIssue(input: {
  readonly request: Pick<PhysicalExecutionLaunchRequest, "ranIn" | "provider">
  readonly profile: Pick<PlaceProfile, "place" | "claims">
}) {
  const declared = input.profile.place
  if ((declared?.placeId ?? null) !== input.request.ranIn.placeId)
    return "The launch names a place the selected profile does not offer."
  const own = input.request.ranIn.isolation.kind === "own"
  if (
    (declared !== undefined && input.profile.claims.process === "ambient") !==
    own
  )
    return "The launch and the profile disagree on whether this is a person's own place."
  if (own && input.profile.claims.process !== "ambient")
    return "A person's own place runs unconfined."
  if (!own && input.profile.claims.process === "ambient")
    return "An isolated launch cannot run on a profile whose processes run ambient."
  return undefined
}

export function executionReceiptAssuranceFacts(input: {
  readonly request: PhysicalExecutionLaunchRequest
  readonly profile: PlaceProfile
  readonly validatorFingerprint: string
}) {
  const credentialGrantIds = input.request.credentialGrants
    .map((grant) => grant.grantId)
    .sort()
  const evidenceFingerprint = `sha256:${createHash("sha256")
    .update(
      JSON.stringify({
        challenge: input.request.receiptChallengeFingerprint,
        provider: input.request.provider.providerFingerprint,
        profile: input.profile.profileFingerprint,
        claims: executionLaunchReceiptClaims(input),
        place: input.request.place.projectionDigest,
      }),
    )
    .digest("hex")}` as const
  const networkPosture = input.request.networkPosture
  const direct = networkPosture === "direct"
  const own = input.request.ranIn.isolation.kind === "own"
  return {
    executionIdentity: input.request.executionIdentity,
    ranIn: input.request.ranIn,
    directNetwork:
      direct || input.profile.claims.network.direct === "ambient"
        ? ("possible" as const)
        : input.profile.brokerSupport.egress === "enforced"
          ? ("denied_enforced" as const)
          : ("unobserved" as const),
    brokerEnforcement: direct
      ? ("cooperative" as const)
      : input.profile.brokerSupport.egress === "none"
        ? ("not_available" as const)
        : input.profile.brokerSupport.egress,
    credentialCustody: {
      holder: own ? ("own_logins" as const) : ("outer_custody" as const),
      rawMaterialDelivered: false as const,
      method:
        credentialGrantIds.length === 0
          ? ("not_required" as const)
          : input.profile.brokerSupport.credential === "host_operation"
            ? ("host_operation" as const)
            : ("host_substitution" as const),
      grantIds: credentialGrantIds,
    },
    place: input.request.place,
    validatorEvidence: {
      challengeFingerprint: input.request.receiptChallengeFingerprint,
      evidenceFingerprint,
      validatorFingerprint: input.validatorFingerprint,
      result: "verified" as const,
    },
    recovery: {
      recovery: "not_required" as const,
      cleanup:
        input.profile.recoverySupport === "none"
          ? ("not_applicable" as const)
          : ("pending" as const),
    },
    ...(networkPosture === undefined
      ? {}
      : {
          network: {
            posture: networkPosture,
            egress: executionNetworkEgressFact({
              posture: networkPosture,
              profile: input.profile,
            }),
          },
        }),
  }
}

export function executionLaunchReceiptClaims(input: {
  readonly request: Pick<PhysicalExecutionLaunchRequest, "networkPosture">
  readonly profile: Pick<PlaceProfile, "claims">
}): ExecutionConfinementClaims {
  return input.request.networkPosture === "direct"
    ? {
        ...input.profile.claims,
        network: { ...input.profile.claims.network, direct: "ambient" },
      }
    : input.profile.claims
}

export function executionNetworkEgressFact(input: {
  readonly posture: ExecutionNetworkPosture
  readonly profile: Pick<PlaceProfile, "claims" | "brokerSupport">
}): ExecutionEgressFact {
  if (input.posture === "direct") return "brokered_cooperative"
  if (input.profile.claims.network.direct === "ambient") return "ambient_direct"
  if (input.profile.brokerSupport.egress === "enforced")
    return "brokered_enforced"
  if (input.profile.brokerSupport.egress === "cooperative")
    return "brokered_cooperative"
  return "denied"
}

export function makeInMemoryPlaceChannel() {
  return Effect.gen(function* () {
    const inbound = yield* Queue.unbounded<PlaceFrame>()
    const outbound = yield* Queue.unbounded<PlaceFrame>()
    const closed = yield* Ref.make<PlaceError | null>(null)

    const side = (
      receiveQueue: Queue.Queue<PlaceFrame>,
      sendQueue: Queue.Queue<PlaceFrame>,
    ): PlaceChannel => ({
      send: (frame) =>
        Ref.get(closed).pipe(
          Effect.flatMap((reason) =>
            reason
              ? Effect.fail(reason)
              : Queue.offer(sendQueue, frame).pipe(Effect.asVoid),
          ),
        ),
      receive: Ref.get(closed).pipe(
        Effect.flatMap((reason) =>
          reason ? Effect.fail(reason) : Queue.take(receiveQueue),
        ),
      ),
      close: (reason) =>
        Effect.gen(function* () {
          yield* Ref.set(closed, reason)
          yield* Queue.shutdown(inbound)
          yield* Queue.shutdown(outbound)
        }).pipe(Effect.catch(() => Effect.void)),
    })

    return {
      host: side(inbound, outbound),
      cell: side(outbound, inbound),
    } as const
  })
}

export function placeProviderLayer(provider: PlaceProviderApi) {
  return Layer.succeed(PlaceProvider, provider)
}
