import { hostDirectNetworkRefusal } from "@outer/services/host-process"
import {
  ATTACH_PLACE_CHANGE,
  DETACH_PLACE_CHANGE,
  personOnlyChange,
  personOnlyMutationChange,
  personOnlySettingMessage,
  FOLDER_INSTRUCTIONS_CHANGE,
  IDLE_COMPACTION_CHANGE,
  SPACE_AGENT_CHANGE,
} from "#outer/spaces/person-only-settings"
import {
  answerModelSignIn,
  startModelSignIn,
} from "#outer/plugins/model-logins"
import {
  listPersonProviderAuth,
  updateProviderAuth,
} from "#outer/users/services/users-auth-service"
import {
  modelAccountsChanged,
  modelAccountVersions,
} from "#outer/users/model-accounts-changed"
import {
  managedCap,
  managedPlaceDenialOf,
  managedPermissionWriteRefusal,
  managedProviderDenial,
  summarizeManagedPolicy,
} from "@outer/gate/contracts/managed-policy"
import { ComputerIdSchema } from "@outer/gate/contracts/computer-identity"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  type ComputerCandidate,
  placeKey,
  placeFolderMode,
} from "@outer/gate/contracts/place"
import {
  spacePlacePermission,
  type SpaceRulesPlaceRef,
} from "@outer/gate/contracts/space-rules"
import {
  type SpaceRulesCommitError,
  SpaceRulesService,
} from "#outer/spaces/services/space-rules-service"
import {
  withComputerPorts,
  withPlacePermission,
} from "#outer/spaces/space-place-permissions"
import { SpaceCommandService } from "@outer/gate"
import { type SpaceOperationContext } from "@outer/gate"
import type { SpaceModuleMutation } from "@outer/gate/contracts/spaces"
import { providerAuthMethodSignsIn } from "@outer/gate/contracts/users-auth"
import {
  PlaceAdministratorPasswordSchema,
  type PlaceProvisioning,
  SpaceMessageActionOperationSchema,
  type SpacePlaceView,
  type SpaceExecutionModelScope,
  type SpaceExecutionSetup,
} from "@outer/gate/contracts/space-messages"
import {
  type SpaceFolderId,
  SpaceFolderIdSchema,
  SpaceFolderSpaceIdSchema,
} from "@outer/gate/contracts/space-folders"
import { unattachedPrewarmFolders } from "#outer/folders/prewarm"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { Cause, Data, Effect, Option, Redacted, Schema } from "effect"
import { TaskPlaces } from "#outer/execution-host/task-places"
import { TaskQueryService } from "#outer/task/queries/service"
import { compareCanonicalText } from "@outer/utils/canonical-json"
import { accountSettingsForPerson } from "#outer/users/account-settings"
import { spaceOwnerLabel } from "#outer/users/person-label"
import {
  disableUnusedHarnesses,
  enableAgentHarnesses,
  ensureAgentHarnessModelGraphs,
} from "#outer/spaces/agent-harness-plugins"
import type { SecretName } from "@outer/gate/contracts/account-settings"
import { openNamedSecret } from "#outer/passwords/vault-service"
import { accountSpaceIdOf } from "#outer/task/core/question-secrets"
import { processorsUnpinnedInSpace } from "#outer/spaces/execution-selection-policy"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { spaceStanding } from "#outer/spaces/space-standing"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { SpaceRuntimeContextMap } from "#outer/task/invocation/runtime/space-runtime-context-map-contract"
import {
  ProcessorModelDiscoveryPatience,
  awaitProcessorRuntimePacks,
} from "#outer/spaces/services/processor-model-discovery"
import { processorCompatibilityForSpace } from "#outer/spaces/services/space-projection/models"
import { accountProcessorModelCatalog } from "#outer/spaces/services/space-projection-lazy-operations"
import { spaceOperationContextForPerson } from "#outer/spaces/operation-context"
import { productPluginImagesFor } from "#outer/plugins/plugin-image"
import {
  agentExecutionDefaults,
  agentRoutes,
  withoutAgentIds,
  spaceExecutionChoiceId as choiceId,
  spaceExecutionModelsInScope,
  spaceExecutionRoleRefusal,
  spaceExecutionSetupChoices,
  spaceExecutionSetupProviders,
  spaceExecutionSetupProcessors,
} from "#outer/spaces/message-execution-setup"
import { VmSetupService } from "#outer/vm-setup/service"
import {
  reportAttachedVmSpaces,
  vmSetupHostElsewhere,
} from "#outer/vm-setup/attached-places"
import {
  modelDiscoveryUnavailable,
  modelRouteRefusal,
} from "#outer/task/invocation/start-refusal"
import { unavailableRouteFor } from "#outer/spaces/services/space-projection/models"
import {
  samePlace,
  SpacePlaceAttachments,
} from "#outer/execution-host/space-place-attachments"
import {
  type PlaceVmFact,
  spaceVmSetupLaunch,
} from "#outer/execution-host/space-vm-place"
import { readPlaceVmFacts } from "#outer/execution-host/computer-vm-places"
import { PlaceHostBroker } from "#outer/execution-host/host-broker-service"
import { SPACE_NETWORK_POSTURE_DEFAULT } from "@outer/gate/contracts/execution-egress"
import { placeProvisioningView } from "#outer/execution-host/computer-place-provisioning"
import { forwardPlaceAdministratorPassword } from "#outer/execution-host/place-administrator-peer"
import {
  askComputerStatus,
  cantReach,
  type ComputerStatusRead,
} from "#outer/fleet/computer-status"
import { askSpaceVmRebuild } from "#outer/fleet/space-vm-rebuild-ask"
import { pairedComputerOf } from "#outer/fleet/computer-peer-request"
import { computerReadiness } from "#outer/fleet/computer-readiness"
import { jobGpuHostCheck } from "#outer/execution-host/job-gpu"
import { provisionOnComputer } from "#outer/execution-host/place-provision-command"
import { TaskPlaceAuthority } from "#outer/execution-host/task-place"
import { PlaceRegistry } from "#outer/execution-host/registry"
import { pendingPlacePlugins } from "#outer/execution-host/offered-places"
import { warmSpaceAhead } from "#outer/execution-host/space-warm-command"
import {
  type OwnerPrincipalRef,
  ownerPrincipalRefsEqual,
} from "@outer/gate/contracts/owner-principal"
import {
  type PlaceSize,
  type PlaceSizeRange,
  placeSizeWithinRange,
} from "@outer/gate/contracts/place-requirements"
import {
  placeCannot,
  taskPlaceEntries,
  type OfferedPlace,
  type OfferedPlaces,
  type PlaceAt,
  placeNameOf,
  productAllowsPlace,
  type ProductPlaceRules,
  runsAsItsOwner,
  type SpacePlaces,
} from "@outer/gate/contracts/space-places"
import { SPACE_EXECUTION_DEFAULTS_SCHEMA_VERSION } from "@outer/gate/contracts/execution-selection"
import { TaskPlacePreparation } from "#outer/place/preparation"

const refusedPermissionCodes: ReadonlySet<SpaceRulesCommitError["code"]> =
  new Set([
    "place_owner_required",
    "managed_policy",
    "not_authorized",
    "base_changed",
    "changed_elsewhere",
    "rules_invalid",
  ])

export class SpaceMessageActionError extends Data.TaggedError(
  "SpaceMessageActionError",
)<{
  readonly message: string
}> {}

type SpaceMessageActionOperation = Schema.Schema.Type<
  typeof SpaceMessageActionOperationSchema
>

type ExecutionSettingsRequest =
  | SpaceMessageActionOperation
  | { readonly kind: "read" }

function withComputer<T extends object>(
  value: T,
  computer: string | undefined,
): T & { readonly computer?: string } {
  return computer === undefined ? value : { ...value, computer }
}

function spacePlaceMutation(input: {
  readonly places: SpacePlaces | null
  readonly here: string
  readonly listed: {
    readonly agents: ReadonlyArray<SpaceRulesPlaceRef> | undefined
    readonly programs: ReadonlyArray<SpaceRulesPlaceRef> | undefined
  }
  readonly operation: ExecutionSettingsRequest
}): SpaceModuleMutation | null {
  const operation = input.operation
  if (operation.kind === "attach_place")
    return withComputer(
      {
        type: "runtime.places.attach" as const,
        placeId: operation.placeId,
      },
      operation.computer,
    )
  if (operation.kind === "detach_place")
    return withComputer(
      {
        type: "runtime.places.detach" as const,
        placeId: operation.placeId,
      },
      operation.computer,
    )
  if (operation.kind === "set_default_place") {
    const first = withComputer(
      { placeId: operation.placeId },
      operation.computer,
    )
    const chosenFirst = (
      list: ReadonlyArray<SpaceRulesPlaceRef> | undefined,
    ) => [
      first,
      ...(list ?? [])
        .filter(
          (entry) =>
            entry.placeId !== operation.placeId ||
            (operation.computer !== undefined &&
              entry.computer !== operation.computer),
        )
        .map((entry) =>
          withComputer({ placeId: entry.placeId }, entry.computer),
        ),
    ]
    return {
      type: "runtime.places.order.set",
      agents: chosenFirst(input.listed.agents),
      programs: chosenFirst(input.listed.programs),
    }
  }
  if (operation.kind === "set_place_order") {
    const order = operation.places.map((entry) =>
      withComputer({ placeId: entry.placeId }, entry.computer),
    )
    return {
      type: "runtime.places.order.set",
      agents: order,
      programs: order,
    }
  }
  if (operation.kind !== "configure_place") return null
  const current = attachedOn({
    attached: input.places?.attached,
    placeId: operation.placeId,
    computer: operation.computer,
    here: input.here,
  })
  const network = operation.network ?? current?.network
  const jobGpu =
    operation.jobGpu === undefined
      ? current?.jobGpu
      : (operation.jobGpu ?? undefined)
  const vmSize =
    operation.vmSize === undefined
      ? current?.vmSize
      : (operation.vmSize ?? undefined)
  const vmDiskBytes =
    operation.vmDiskBytes === undefined
      ? current?.vmDiskBytes
      : (operation.vmDiskBytes ?? undefined)
  const vmCount =
    operation.vmCount === undefined
      ? current?.vmCount
      : (operation.vmCount ?? undefined)
  const setupScript = operation.setupScript ?? current?.setupScript
  const folders =
    operation.folders === undefined
      ? current?.folders
      : (operation.folders ?? undefined)
  const toolServersOff =
    operation.toolServersOff === undefined
      ? current?.toolServersOff
      : [...new Set(operation.toolServersOff)].sort((left, right) =>
          left < right ? -1 : 1,
        )
  const mutation: PlaceAttachMutationDraft = {
    type: "runtime.places.attach",
    placeId: operation.placeId,
  }
  const computer = operation.computer ?? current?.computer.computerId
  if (computer !== undefined) mutation.computer = computer
  if (network !== undefined) mutation.network = network
  if (jobGpu !== undefined) mutation.jobGpu = jobGpu
  if (vmSize !== undefined) mutation.vmSize = vmSize
  if (vmDiskBytes !== undefined) mutation.vmDiskBytes = vmDiskBytes
  if (vmCount !== undefined && vmCount !== 1) mutation.vmCount = vmCount
  if (setupScript !== undefined) mutation.setupScript = setupScript
  if (folders !== undefined) mutation.folders = folders
  if (toolServersOff !== undefined && toolServersOff.length > 0)
    mutation.toolServersOff = toolServersOff
  return mutation
}

type Mutable<T> = { -readonly [Key in keyof T]: T[Key] }

function memoryWords(bytes: number) {
  return bytes % 1_073_741_824 === 0
    ? `${bytes / 1_073_741_824} GiB`
    : `${bytes / 1_048_576} MiB`
}

function vmSizeRefusal(input: {
  readonly placeId: string
  readonly size: PlaceSize
  readonly range: PlaceSizeRange
}) {
  const { cpuCount, memoryBytes } = input.range
  return `The ${input.placeId} place offers VMs of ${cpuCount.minimum} to ${cpuCount.maximum} CPUs and ${memoryWords(memoryBytes.minimum)} to ${memoryWords(memoryBytes.maximum)} of memory, so its VM size cannot be ${input.size.cpuCount} CPUs and ${memoryWords(input.size.memoryBytes)}.`
}

type PlaceAttachMutationDraft = Mutable<
  Extract<SpaceModuleMutation, { type: "runtime.places.attach" }>
>

type SpacePlaceViewDraft = Mutable<SpacePlaceView>

function pluginsOnInSpace(
  plan: {
    readonly capabilityModules: {
      readonly providers: ReadonlyArray<{
        readonly pluginId?: string | undefined
        readonly enabled?: boolean | undefined
      }>
    }
  },
  pins: ReadonlyArray<{ readonly id: string }>,
): ReadonlySet<string> {
  return new Set([
    ...plan.capabilityModules.providers.flatMap((provider) =>
      provider.enabled === false || provider.pluginId === undefined
        ? []
        : [provider.pluginId],
    ),
    ...pins.map((pin) => pin.id),
  ])
}

function offeredInSpace(
  declaration: { readonly pluginId?: string | undefined },
  pluginsOn: ReadonlySet<string> | undefined,
) {
  return (
    pluginsOn === undefined ||
    declaration.pluginId === undefined ||
    pluginsOn.has(declaration.pluginId)
  )
}

function directNetworkUnavailableHere(
  attachments: SpacePlaceAttachments["Service"],
) {
  return Effect.gen(function* () {
    const here = yield* attachments.localComputerId
    const refusal = yield* hostDirectNetworkRefusal
    return (declaration: OfferedPlace | undefined) =>
      refusal !== null &&
      declaration !== undefined &&
      declaration.host.computerId === here &&
      declaration.confinement === "kernel_confined"
        ? refusal
        : undefined
  })
}

function spacePlaceViews(input: {
  readonly places: SpacePlaces | null
  readonly declarations: OfferedPlaces
  readonly pluginsOn?: ReadonlySet<string>
  readonly product: ProductPlaceRules
  readonly viewer: OwnerPrincipalRef
  readonly vmPlaces: ReadonlyMap<string, PlaceVmFact>
  readonly images: ReadonlyMap<string, string>
  readonly managedDenial?: ((placeId: string) => string | undefined) | undefined
  readonly directNetworkUnavailable: (
    declaration: OfferedPlace | undefined,
  ) => string | undefined
  readonly computers: ReadonlyArray<ComputerCandidate>
}): ReadonlyArray<SpacePlaceView> {
  const keyOf = (placeId: string, computerId: string) =>
    placeKey(placeId, computerId)
  const attached = new Map(
    (input.places?.attached ?? []).map((attachment) => [
      keyOf(attachment.placeId, attachment.computer.computerId),
      attachment,
    ]),
  )
  const offered = new Map(
    [...input.declarations.values()]
      .filter(
        (declaration) =>
          !declaration.unbound &&
          (declaration.joined === undefined ||
            attached.has(
              keyOf(declaration.placeId, declaration.host.computerId),
            )) &&
          (offeredInSpace(declaration, input.pluginsOn) ||
            attached.has(
              keyOf(declaration.placeId, declaration.host.computerId),
            )),
      )
      .map((declaration) => [
        keyOf(declaration.placeId, declaration.host.computerId),
        declaration,
      ]),
  )
  const first = input.places?.agents[0]
  const attachedAt = [...attached.values()].map(
    (attachment): PlaceAt => ({
      placeId: attachment.placeId,
      computerId: attachment.computer.computerId,
    }),
  )
  const keys = [...new Set([...offered.keys(), ...attached.keys()])].sort()
  const listedAt = keys.map((key): PlaceAt => {
    const place = offered.get(key) ?? attached.get(key)!
    return {
      placeId: place.placeId,
      computerId:
        "host" in place ? place.host.computerId : place.computer.computerId,
    }
  })
  const nameOf = (place: PlaceAt) =>
    placeNameOf({
      place,
      places: attached.has(keyOf(place.placeId, place.computerId))
        ? attachedAt
        : listedAt,
      computers: input.computers,
    })
  return keys.map((key) => {
    const declaration = offered.get(key)
    const attachment = attached.get(key)
    const placeId = declaration?.placeId ?? attachment!.placeId
    const computerId =
      declaration?.host.computerId ?? attachment!.computer.computerId
    const managedDenial = input.managedDenial?.(placeId)
    const vmFact = input.vmPlaces.get(keyOf(placeId, computerId))
    const vm = vmFact?.vm
    const pluginId = declaration?.pluginId ?? vmFact?.pluginId
    const image =
      pluginId === undefined ? undefined : input.images.get(pluginId)
    const view: SpacePlaceViewDraft = {
      placeId,
      name: nameOf({ placeId, computerId }),
      displayName: declaration?.displayName ?? placeId,
      computer: { computerId, name: declaration?.hostName ?? computerId },
      attached: attachment !== undefined && declaration?.joined === undefined,
      isDefault:
        first !== undefined &&
        first.placeId === placeId &&
        first.host?.computerId === computerId,
      attachable:
        managedDenial === undefined &&
        declaration !== undefined &&
        productAllowsPlace(input.product, placeId) &&
        (!runsAsItsOwner(declaration) ||
          (declaration.owner !== null &&
            ownerPrincipalRefsEqual(declaration.owner, input.viewer) &&
            placeCannot(declaration, ["harness"]) === undefined)),
    }
    if (image !== undefined) view.image = image
    if (pluginId !== undefined) view.pluginId = pluginId
    if (managedDenial !== undefined) view.managedDenial = managedDenial
    if (declaration?.joined !== undefined)
      view.joined = {
        labels: declaration.joined.labels,
        state: declaration.joined.state,
      }
    if (declaration !== undefined && declaration.cannot.length > 0)
      view.cannot = declaration.cannot
    const network = attachment?.network ?? declaration?.defaultNetwork
    if (network !== undefined) view.network = network
    const directNetworkUnavailable = input.directNetworkUnavailable(declaration)
    if (directNetworkUnavailable !== undefined)
      view.directNetworkUnavailable = directNetworkUnavailable
    if (attachment?.setupScript !== undefined)
      view.setupScript = attachment.setupScript
    if (
      attachment?.toolServersOff !== undefined &&
      attachment.toolServersOff.length > 0
    )
      view.toolServersOff = attachment.toolServersOff
    const notInEffect =
      attachment?.folders !== undefined &&
      declaration !== undefined &&
      !declaration.folders.supports.includes(attachment.folders)
        ? attachment.folders
        : undefined
    if (
      declaration !== undefined &&
      (declaration.folders.supports.length > 1 || notInEffect !== undefined)
    )
      view.folders = {
        supports: declaration.folders.supports,
        setting: placeFolderMode({
          folders: declaration.folders,
          chosen: attachment?.folders,
        }),
        ...(notInEffect === undefined ? {} : { notInEffect }),
      }
    if (attachment && (attachment.jobGpu || declaration?.jobGpus))
      view.jobGpu = attachment.jobGpu ?? null
    if (vm !== undefined) {
      view.vmSize = attachment?.vmSize ?? null
      view.vmDiskBytes = attachment?.vmDiskBytes ?? null
      view.vm = vm
    }
    return view
  })
}

function provisionedView(
  view: SpacePlaceView,
  provisioning: PlaceProvisioning,
): SpacePlaceView {
  return view.vm === undefined || provisioning.state === "ready"
    ? { ...view, provisioning }
    : { ...view, provisioning, vm: { ...view.vm, available: false } }
}

const usedInSpace = (view: SpacePlaceView) =>
  view.attached || view.joined !== undefined

function withUnplacedReasons(input: {
  readonly spaceId: string
  readonly author: OwnerPrincipalRef
  readonly order: ReadonlyArray<{
    readonly placeId: string
    readonly computer?: string
  }>
  readonly views: ReadonlyArray<SpacePlaceView>
}) {
  return Effect.gen(function* () {
    const authority = yield* TaskPlaceAuthority
    return yield* Effect.forEach(input.views, (view) =>
      Effect.gen(function* () {
        if (
          !usedInSpace(view) ||
          input.order.some(
            (entry) =>
              entry.placeId === view.placeId &&
              (entry.computer === undefined ||
                entry.computer === view.computer.computerId),
          )
        )
          return view
        const checked = yield* authority
          .check({
            spaceId: input.spaceId,
            author: input.author,
            choice: {
              placeId: view.placeId,
              host: { computerId: view.computer.computerId },
              source: "chosen",
            },
            needs: ["harness"],
          })
          .pipe(Effect.option)
        const reason = Option.match(checked, {
          onNone: () => undefined,
          onSome: (found) => found.refusal?.message,
        })
        return reason === undefined ? view : { ...view, unplaced: reason }
      }),
    )
  })
}

function withStandingVms(input: {
  readonly spaceId: string
  readonly owner: OwnerPrincipalRef
  readonly personId: string
  readonly places: SpacePlaces | null
  readonly views: ReadonlyArray<SpacePlaceView>
}) {
  return Effect.gen(function* () {
    const hostBroker = yield* Effect.serviceOption(PlaceHostBroker)
    if (Option.isNone(hostBroker)) return input.views
    const attachments = yield* SpacePlaceAttachments
    const here = yield* attachments.localComputerId
    return yield* Effect.forEach(input.views, (view) =>
      Effect.gen(function* () {
        if (
          !usedInSpace(view) ||
          view.vm === undefined ||
          view.computer.computerId !== here
        )
          return view
        const launch = yield* spaceVmSetupLaunch({
          placeId: view.placeId,
          ownerPrincipal: input.owner,
          personId: input.personId,
        })
        if (launch.kind === "unlaunchable") return view
        const standing = yield* hostBroker.value.standing(
          launch.context.binding,
        )
        if (standing === null) return view
        const attachment = attachedOn({
          attached: input.places?.attached,
          placeId: view.placeId,
          computer: view.computer.computerId,
          here,
        })
        return {
          ...view,
          standing: {
            count: attachment?.vmCount ?? 1,
            maximum: standing.maximum,
            vms: yield* hostBroker.value.standingVms({
              binding: launch.context.binding,
              spaceId: input.spaceId,
            }),
          },
        }
      }),
    )
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning(
            "The VMs a place keeps running for this Space could not be read; the place shows without them until the next read.",
            cause,
          ).pipe(Effect.as(input.views)),
    ),
  )
}

function withPlaceProvisioning(input: {
  readonly spaceId: string
  readonly views: ReadonlyArray<SpacePlaceView>
  readonly viewer: OwnerPrincipalRef
}) {
  return Effect.gen(function* () {
    const attachments = yield* SpacePlaceAttachments
    const vmSetup = yield* Effect.serviceOption(VmSetupService)
    const here = yield* attachments.localComputerId
    const hostOwner = yield* attachments.hostOwner
    const viewerOwnsComputer =
      hostOwner !== null && ownerPrincipalRefsEqual(hostOwner, input.viewer)
    const remote = [
      ...new Map(
        input.views
          .filter(
            (view) => usedInSpace(view) && view.computer.computerId !== here,
          )
          .map((view) => [view.computer.computerId, view.computer] as const),
      ).values(),
    ]
    const others =
      remote.length > 0 ? yield* attachments.computerProvisioning : []
    const live = new Map<string, ComputerStatusRead>(
      hostOwner === null
        ? []
        : yield* Effect.forEach(
            remote,
            (computer) =>
              askComputerStatus({
                personId: hostOwner.contextIdentityId,
                computerId: computer.computerId,
                name: computer.name,
                ask: { places: true, spaceSetups: [input.spaceId] },
              }).pipe(
                Effect.map((read) => [computer.computerId, read] as const),
              ),
            { concurrency: "unbounded" },
          ),
    )
    const readiness = new Map(
      yield* Effect.forEach(remote, (computer) =>
        computerReadiness(computer).pipe(
          Effect.map((found) => [computer.computerId, found] as const),
        ),
      ),
    )
    return yield* Effect.forEach(input.views, (view) =>
      Effect.gen(function* () {
        if (!usedInSpace(view)) return view
        if (view.computer.computerId !== here) {
          const read = live.get(view.computer.computerId)
          const notReady = Option.flatten(
            Option.fromNullishOr(readiness.get(view.computer.computerId)),
          )
          const recorded = others
            .find(
              (computer) => computer.computerId === view.computer.computerId,
            )
            ?.places.find((place) => place.placeId === view.placeId)
          const asked =
            read?.kind === "status"
              ? read.status.places?.find(
                  (place) => place.placeId === view.placeId,
                )
              : undefined
          const entry =
            read?.kind === "status"
              ? asked
              : recorded === undefined
                ? undefined
                : recorded.state === "ready"
                  ? {
                      placeId: recorded.placeId,
                      state: "ready" as const,
                    }
                  : {
                      placeId: recorded.placeId,
                      state: recorded.state,
                      message:
                        Option.isSome(notReady) &&
                        notReady.value.state !== "unreachable"
                          ? notReady.value.message
                          : (read?.message ?? cantReach(view.computer.name)),
                    }
          const shown: SpacePlaceViewDraft =
            entry === undefined
              ? { ...view }
              : {
                  ...provisionedView(
                    view,
                    placeProvisioningView(entry, {
                      computerName: view.computer.name,
                      viewerOwnsComputer,
                      elsewhere: read?.kind === "status",
                    }),
                  ),
                }
          const setup =
            read?.kind === "status"
              ? read.status.spaceSetups.find(
                  (candidate) =>
                    candidate.spaceId === input.spaceId &&
                    candidate.placeId === view.placeId,
                )
              : undefined
          if (setup !== undefined)
            shown.setup = { state: setup.state, rebuild: setup.rebuild }
          if (Option.isSome(notReady)) shown.computerReadiness = notReady.value
          return shown
        }
        if (view.managedDenial === undefined)
          yield* attachments.provisioning.ensure(view.placeId)
        const provisioning = yield* attachments.provisioning.view({
          placeId: view.placeId,
          computerName: view.computer.name,
          viewerOwnsComputer,
        })
        const setup =
          view.vm === undefined || Option.isNone(vmSetup)
            ? null
            : yield* vmSetup.value
                .readiness({
                  spaceId: input.spaceId,
                  placeId: view.placeId,
                })
                .pipe(
                  Effect.map((readiness) => readiness.setup),
                  Effect.orElseSucceed(() => null),
                )
        const shown: SpacePlaceViewDraft =
          provisioning === undefined
            ? { ...view }
            : { ...provisionedView(view, provisioning) }
        if (setup !== null) shown.setup = setup
        return shown
      }),
    )
  }).pipe(
    Effect.mapError(
      () =>
        new SpaceMessageActionError({
          message: "The places' setup could not be read.",
        }),
    ),
  )
}

function attachedOn<
  Attachment extends {
    readonly placeId: string
    readonly computer: { readonly computerId: string }
  },
>(input: {
  readonly attached: ReadonlyArray<Attachment> | undefined
  readonly placeId: string
  readonly computer: string | undefined
  readonly here: string
}) {
  const matching = (input.attached ?? []).filter(
    (attachment) =>
      attachment.placeId === input.placeId &&
      (input.computer === undefined ||
        attachment.computer.computerId === input.computer),
  )
  return (
    matching.find(
      (attachment) => attachment.computer.computerId === input.here,
    ) ?? matching[0]
  )
}

function provisionAttached(input: {
  readonly person: SpaceOperationContext["actingPrincipal"]
  readonly attachment: {
    readonly placeId: string
    readonly computer: { readonly computerId: string }
  }
  readonly here: string
  readonly action: "ensure" | "restart"
}) {
  return Effect.gen(function* () {
    const attachments = yield* SpacePlaceAttachments
    const placeId = input.attachment.placeId
    if (input.attachment.computer.computerId === input.here)
      return yield* input.action === "restart"
        ? attachments.provisioning.restart(placeId)
        : attachments.provisioning.ensure(placeId)
    const paired = yield* pairedComputerOf({
      personId: input.person.contextIdentityId,
      computerId: input.attachment.computer.computerId,
    })
    if (Option.isNone(paired)) {
      if (input.action === "ensure") return yield* Effect.void
      return yield* new SpaceMessageActionError({
        message: `Only the person whose computer hosts the ${placeId} place sets it up, from another of their own computers.`,
      })
    }
    yield* provisionOnComputer({
      person: input.person,
      holder: input.attachment.computer,
      placeId,
      action: input.action,
    }).pipe(
      Effect.mapError(
        (error) => new SpaceMessageActionError({ message: error.message }),
      ),
    )
    return yield* Effect.void
  })
}

export function submitSpacePlaceAdministratorPassword(
  context: SpaceOperationContext,
  spaceSlug: string,
  body: unknown,
  scope: SpaceExecutionModelScope = "connected",
) {
  return Effect.gen(function* () {
    const request = yield* Schema.decodeUnknownEffect(
      PlaceAdministratorPasswordSchema,
    )(body).pipe(
      Effect.mapError(
        () =>
          new SpaceMessageActionError({
            message:
              "Name the place and enter this computer's administrator password.",
          }),
      ),
    )
    const password = Redacted.make(request.password)
    const spaces = yield* OuterSpacesRepository
    const space =
      (yield* spaces.getUserSpace(context.actingPrincipal, spaceSlug)) ??
      (yield* spaces.listJoinedSpaces(context.actingPrincipal)).find(
        (joined) => joined.slug === spaceSlug || joined.id === spaceSlug,
      )
    if (!space)
      return yield* new SpaceMessageActionError({
        message: "This Space is no longer available.",
      })
    const attachments = yield* SpacePlaceAttachments
    const here = yield* attachments.localComputerId
    const attachment = attachedOn({
      attached: (yield* attachments.forSpace(space.id)).places?.attached,
      placeId: request.placeId,
      computer: request.computer,
      here,
    })
    if (attachment === undefined)
      return yield* new SpaceMessageActionError({
        message: `The ${request.placeId} place is not attached to this Space on that computer.`,
      })
    if (attachment.computer.computerId !== here) {
      const computerName =
        (yield* attachments.computers).find(
          (computer) => computer.computerId === attachment.computer.computerId,
        )?.name ?? attachment.computer.computerId
      yield* forwardPlaceAdministratorPassword({
        person: context.actingPrincipal,
        computerId: attachment.computer.computerId,
        computerName,
        placeId: request.placeId,
        password,
      }).pipe(
        Effect.mapError(
          (error) => new SpaceMessageActionError({ message: error.message }),
        ),
      )
      return yield* readSpaceExecutionSettings(context, spaceSlug, scope)
    }
    const hostOwner = yield* attachments.hostOwner
    if (
      hostOwner === null ||
      !ownerPrincipalRefsEqual(hostOwner, context.actingPrincipal)
    )
      return yield* new SpaceMessageActionError({
        message:
          "Only the person whose computer this is can enter its administrator password.",
      })
    yield* attachments.provisioning
      .administratorPassword({
        placeId: request.placeId,
        password,
      })
      .pipe(
        Effect.mapError(
          (error) => new SpaceMessageActionError({ message: error.message }),
        ),
      )
    return yield* readSpaceExecutionSettings(context, spaceSlug, scope)
  }).pipe(
    Effect.mapError((error) =>
      error instanceof SpaceMessageActionError
        ? error
        : new SpaceMessageActionError({
            message: "The administrator password could not be used.",
          }),
    ),
  )
}

function applySpaceVmSetupRetry(input: {
  readonly spaceId: string
  readonly operation: ExecutionSettingsRequest
}) {
  return Effect.gen(function* () {
    if (input.operation.kind !== "retry_vm_setup") return yield* Effect.void
    const host = yield* vmSetupHostElsewhere({
      spaceId: input.spaceId,
      placeId: input.operation.placeId,
      computer: input.operation.computer,
    })
    if (Option.isSome(host)) {
      const refused = yield* askSpaceVmRebuild({
        personId: host.value.personId,
        computerId: host.value.computerId,
        name: host.value.name,
        spaceId: input.spaceId,
        placeId: input.operation.placeId,
      })
      if (Option.isSome(refused))
        return yield* new SpaceMessageActionError({ message: refused.value })
      return yield* Effect.void
    }
    const service = yield* Effect.serviceOption(VmSetupService)
    if (Option.isNone(service))
      return yield* new SpaceMessageActionError({
        message: "VM setup is not available on this computer.",
      })
    yield* service.value
      .retry({
        spaceId: input.spaceId,
        placeId: input.operation.placeId,
      })
      .pipe(
        Effect.mapError(
          (error) => new SpaceMessageActionError({ message: error.message }),
        ),
      )
    return yield* Effect.void
  })
}

function applyVmHoldRelease(input: {
  readonly spaceId: string
  readonly places: SpacePlaces | null
  readonly operation: ExecutionSettingsRequest
}) {
  return Effect.gen(function* () {
    const operation = input.operation
    if (operation.kind !== "release_vm_hold") return yield* Effect.void
    const here = yield* (yield* SpacePlaceAttachments).localComputerId.pipe(
      Effect.mapError(
        (error) => new SpaceMessageActionError({ message: error.message }),
      ),
    )
    const attachment = attachedOn({
      attached: input.places?.attached,
      placeId: operation.placeId,
      computer: operation.computer,
      here,
    })
    if (attachment === undefined)
      return yield* new SpaceMessageActionError({
        message: `The ${operation.placeId} place is not attached to this Space, so this Space holds no VM there. Nothing changed.`,
      })
    const places = yield* Effect.serviceOption(TaskPlaces)
    const queries = yield* Effect.serviceOption(TaskQueryService)
    if (Option.isNone(places) || Option.isNone(queries))
      return yield* new SpaceMessageActionError({
        message: "This computer keeps no places, so no hold could be let go.",
      })
    const holder = yield* queries.value
      .getTask(operation.taskId)
      .pipe(Effect.orElseSucceed(() => Option.none()))
    if (
      Option.isNone(holder) ||
      holder.value.spaceRef.spaceId !== input.spaceId
    )
      return yield* new SpaceMessageActionError({
        message: `Task ${operation.taskId} is not a Task of this Space, so its holds are not let go here. Nothing changed.`,
      })
    const released = yield* places.value
      .release(
        operation.taskId,
        `${placeKey(operation.placeId, attachment.computer.computerId)}:${operation.vm}`,
      )
      .pipe(
        Effect.mapError(
          (failure) =>
            new SpaceMessageActionError({
              message: `${failure.message} Nothing changed.`,
            }),
        ),
      )
    yield* Effect.logInfo(
      "A person let go of a Task's hold on a VM from the Space's settings.",
      {
        code: "vm_hold_released",
        spaceId: input.spaceId,
        placeId: operation.placeId,
        taskId: operation.taskId,
        vms: released,
      },
    )
    return yield* Effect.void
  })
}

function applySpacePlaceReset(input: {
  readonly spaceId: string
  readonly owner: OwnerPrincipalRef
  readonly personId: string
  readonly places: SpacePlaces | null
  readonly operation: ExecutionSettingsRequest
}) {
  return Effect.gen(function* () {
    const operation = input.operation
    if (operation.kind !== "reset_place") return yield* Effect.void
    const attachments = yield* SpacePlaceAttachments
    const here = yield* attachments.localComputerId.pipe(
      Effect.mapError(
        (error) => new SpaceMessageActionError({ message: error.message }),
      ),
    )
    const attachment = attachedOn({
      attached: input.places?.attached,
      placeId: operation.placeId,
      computer: operation.computer,
      here,
    })
    if (attachment === undefined)
      return yield* new SpaceMessageActionError({
        message: `The ${operation.placeId} place is not attached to this Space, so it has no VM to reset.`,
      })
    if (attachment.computer.computerId !== here) {
      const name =
        (yield* attachments.computers.pipe(
          Effect.orElseSucceed(() => []),
        )).find(
          (computer) => computer.computerId === attachment.computer.computerId,
        )?.name ?? attachment.computer.computerId
      return yield* new SpaceMessageActionError({
        message: `This Space's ${operation.placeId} VM runs on ${name}, so it is reset from this Space's settings in Outer on ${name}. Nothing changed.`,
      })
    }
    const hostBroker = yield* Effect.serviceOption(PlaceHostBroker)
    const launch = yield* spaceVmSetupLaunch({
      placeId: operation.placeId,
      ownerPrincipal: input.owner,
      personId: input.personId,
    })
    if (Option.isNone(hostBroker) || launch.kind === "unlaunchable")
      return yield* new SpaceMessageActionError({
        message:
          launch.kind === "unlaunchable"
            ? `This Space's ${operation.placeId} VM cannot be reset right now: ${launch.reason}`
            : "This computer runs no VMs, so there is nothing to reset.",
      })
    if ((yield* hostBroker.value.standing(launch.context.binding)) === null)
      return yield* new SpaceMessageActionError({
        message: `The ${operation.placeId} place makes a VM for each Task and keeps none running, so it has nothing to reset.`,
      })
    yield* hostBroker.value
      .resetStanding({
        binding: launch.context.binding,
        space: {
          spaceId: input.spaceId,
          spaceName: (yield* attachments
            .forSpace(input.spaceId)
            .pipe(
              Effect.mapError(
                (error) =>
                  new SpaceMessageActionError({ message: error.message }),
              ),
            )).rules.name,
          count: attachment.vmCount ?? 1,
          networkPosture: attachment.network ?? SPACE_NETWORK_POSTURE_DEFAULT,
        },
      })
      .pipe(
        Effect.mapError(
          (error) =>
            new SpaceMessageActionError({
              message: `This Space's ${operation.placeId} VM could not be reset: ${error.message}`,
            }),
        ),
      )
    yield* Effect.logInfo(
      "A person reset a Space's VM: it is made fresh from its image and the Space's setup runs in it again.",
      {
        code: "standing_vm_reset",
        spaceId: input.spaceId,
        placeId: operation.placeId,
      },
    )
    const vmSetup = yield* Effect.serviceOption(VmSetupService)
    if (Option.isSome(vmSetup)) {
      yield* vmSetup.value.rememberLaunchContext({
        spaceId: input.spaceId,
        context: launch.context,
      })
      yield* vmSetup.value.inputsChanged({ spaceId: input.spaceId })
    }
    return yield* Effect.void
  })
}

const readSpaceVmSetupSections = (spaceId: string) =>
  Effect.gen(function* () {
    const service = yield* Effect.serviceOption(VmSetupService)
    return Option.isNone(service)
      ? undefined
      : yield* service.value.pluginSections(spaceId)
  })

const SECRET_REFERENCE_REQUIRED =
  "secret_reference_required: an Attempt connects a provider only with a key named by reference (apiKeySecret), never with its value."

function providerKeyOf(input: {
  readonly personId: string
  readonly apiKey: string | undefined
  readonly apiKeySecret: SecretName | undefined
  readonly underAttemptGrant: boolean
}) {
  return Effect.gen(function* () {
    const refused = (message: string) =>
      new SpaceMessageActionError({ message })
    if (input.apiKeySecret === undefined) {
      if (input.underAttemptGrant || input.apiKey === undefined)
        return yield* refused(SECRET_REFERENCE_REQUIRED)
      return Redacted.make(input.apiKey)
    }
    const name = input.apiKeySecret
    const spaceId = yield* accountSpaceIdOf({
      spaces: yield* OuterSpacesRepository,
      personId: input.personId,
    })
    if (spaceId === undefined)
      return yield* refused(
        "secret_account_elsewhere: this computer does not hold your account.",
      )
    return yield* openNamedSecret({
      spaceId,
      name,
      use: (_entry, held) => Effect.succeed(held),
    }).pipe(
      Effect.mapError((refusal) =>
        refused(
          refusal.code === "password_not_found"
            ? `secret_not_saved: no token named ${name} is saved in your account's Passwords vault or keychain.`
            : `secret_account_elsewhere: ${refusal.message}`,
        ),
      ),
    )
  })
}

function requireAttachedFolder(input: {
  readonly actor: OwnerPrincipalRef
  readonly spaceId: string
  readonly folderId: SpaceFolderId
}) {
  return Effect.gen(function* () {
    const repository = yield* Effect.serviceOption(SpaceFolderRepository)
    if (Option.isNone(repository))
      return yield* new SpaceMessageActionError({
        message:
          "This computer cannot read the Space's Folders, so their prewarm setting cannot change here. Nothing changed.",
      })
    const spaceId = Schema.decodeUnknownSync(SpaceFolderSpaceIdSchema)(
      input.spaceId,
    )
    const unreadable = () =>
      new SpaceMessageActionError({
        message:
          "The Space's Folders could not be read, so the prewarm setting was not changed. Nothing changed.",
      })
    const unattached = yield* unattachedPrewarmFolders({
      reads: repository.value,
      actor: input.actor,
      spaceId,
      folderIds: [input.folderId],
    }).pipe(Effect.mapError(unreadable))
    if (unattached.length > 0)
      return yield* new SpaceMessageActionError({
        message: `${input.folderId} is not a folder attached to this Space, so it has no prewarm setting here. Nothing changed.`,
      })
    return input.folderId
  })
}

const PERSON_ONLY_OPERATIONS: ReadonlySet<ExecutionSettingsRequest["kind"]> =
  new Set([
    "configure_place_permissions",
    "configure_web_access",
    "configure_who_may_run",
    "configure_computer_ports",
    "attach_place",
    "detach_place",
    "set_default_place",
    "set_place_order",
    "configure_place",
    "configure_folder_instructions",
    "configure_idle_compaction",
    "reset_place",
    "release_vm_hold",
    "set_agent",
  ])

function personOnlyChangeOf(kind: ExecutionSettingsRequest["kind"]) {
  if (kind === "attach_place") return ATTACH_PLACE_CHANGE
  if (kind === "detach_place") return DETACH_PLACE_CHANGE
  if (kind === "set_agent") return SPACE_AGENT_CHANGE
  if (kind === "configure_folder_instructions")
    return FOLDER_INSTRUCTIONS_CHANGE
  if (kind === "configure_idle_compaction") return IDLE_COMPACTION_CHANGE
  return personOnlyChange(kind.replaceAll("_", " "))
}

const PLACE_PERMISSION_OPERATIONS: ReadonlySet<
  ExecutionSettingsRequest["kind"]
> = new Set([
  "configure_place_permissions",
  "configure_web_access",
  "configure_who_may_run",
])

const BACKGROUND_DECLARATION_OPERATIONS: ReadonlySet<
  ExecutionSettingsRequest["kind"]
> = new Set([
  "attach_place",
  "detach_place",
  "set_default_place",
  "set_place_order",
  "configure_place",
  "configure_folder_prewarm",
  "configure_folder_instructions",
  "configure_idle_compaction",
])

export function readSpaceExecutionSettings(
  context: SpaceOperationContext,
  spaceSlug: string,
  scope: SpaceExecutionModelScope = "connected",
) {
  return spaceExecutionSettings(
    context,
    spaceSlug,
    { kind: "read" },
    {
      underAttemptGrant: false,
      scope,
    },
  )
}

export function executeSpaceExecutionSettings(
  context: SpaceOperationContext,
  spaceSlug: string,
  value: unknown,
  options: {
    readonly underAttemptGrant?: boolean
    readonly scope?: SpaceExecutionModelScope
  } = {},
) {
  return Schema.decodeUnknownEffect(SpaceMessageActionOperationSchema)(value, {
    onExcessProperty: "error",
  }).pipe(
    Effect.flatMap((operation) =>
      spaceExecutionSettings(context, spaceSlug, operation, {
        underAttemptGrant: options.underAttemptGrant ?? false,
        scope: options.scope ?? "connected",
      }),
    ),
  )
}

const ChoiceIdSchema = Schema.fromJsonString(
  Schema.Tuple([Schema.String, Schema.String, Schema.String]),
)

function chosenProcessorIds(operation: ExecutionSettingsRequest) {
  if (operation.kind === "select_execution")
    return Option.match(
      Schema.decodeUnknownOption(ChoiceIdSchema)(operation.choiceId),
      { onNone: () => [], onSome: ([processorId]) => [processorId] },
    )
  if (operation.kind === "set_defaults")
    return [
      operation.defaults.default,
      operation.defaults.permission,
      operation.defaults.voice,
    ].flatMap((execution) =>
      execution === undefined ? [] : [execution.processorId],
    )
  return []
}

function administersCollectiveSpace(
  space: { readonly id: string; readonly ownerPrincipal: OwnerPrincipalRef },
  person: ContextIdentityRef,
) {
  return space.ownerPrincipal.kind !== "collective"
    ? Effect.succeed(false)
    : Effect.flatMap(SqliteGatewayDatabase, (database) =>
        spaceStanding(database, {
          spaceId: space.id,
          contextIdentityId: person.contextIdentityId,
        }),
      ).pipe(
        Effect.map((standing) => standing?.administers === true),
        Effect.orDie,
      )
}

function spaceExecutionSettings(
  context: SpaceOperationContext,
  spaceSlug: string,
  operation: ExecutionSettingsRequest,
  options: {
    readonly underAttemptGrant: boolean
    readonly scope: SpaceExecutionModelScope
  },
) {
  const { underAttemptGrant, scope } = options
  return Effect.gen(function* () {
    if (underAttemptGrant && PERSON_ONLY_OPERATIONS.has(operation.kind))
      return yield* new SpaceMessageActionError({
        message: personOnlySettingMessage(personOnlyChangeOf(operation.kind)),
      })
    const spaces = yield* OuterSpacesRepository
    const owned = yield* spaces.getUserSpace(context.actingPrincipal, spaceSlug)
    const persistedSpace =
      owned ??
      (yield* spaces.listJoinedSpaces(context.actingPrincipal)).find(
        (joined) => joined.slug === spaceSlug || joined.id === spaceSlug,
      )
    if (!persistedSpace)
      return yield* new SpaceMessageActionError({
        message: "This Space is no longer available.",
      })
    const owner = yield* spaceOwnerLabel(persistedSpace.id)
    const mayChangeAgent =
      owned !== null ||
      (yield* administersCollectiveSpace(
        persistedSpace,
        context.actingPrincipal,
      ))
    if (
      !mayChangeAgent &&
      operation.kind !== "read" &&
      !PLACE_PERMISSION_OPERATIONS.has(operation.kind)
    )
      return yield* new SpaceMessageActionError({
        message: `Only ${owner.name}, who owns this Space, ${operation.kind === "set_agent" ? "sets its agent" : "changes how its work runs"}. Nothing changed.`,
      })
    const placeAuthority = yield* TaskPlaceAuthority
    const managedPolicy = yield* placeAuthority.managedPolicyOf(
      persistedSpace.id,
    )
    const placesBefore = (yield* placeAuthority.space(persistedSpace.id)).places
    if (
      operation.kind === "retry_vm_setup" ||
      operation.kind === "provision_place" ||
      operation.kind === "reset_place"
    ) {
      const denied = managedPlaceDenialOf(managedPolicy)?.(operation.placeId)
      if (denied !== undefined)
        return yield* new SpaceMessageActionError({ message: denied })
    }
    yield* applySpaceVmSetupRetry({ spaceId: persistedSpace.id, operation })
    yield* applyVmHoldRelease({
      spaceId: persistedSpace.id,
      places: placesBefore,
      operation,
    })
    if (operation.kind === "reset_place")
      yield* applySpacePlaceReset({
        spaceId: persistedSpace.id,
        owner: persistedSpace.ownerPrincipal,
        personId: context.actingPrincipal.contextIdentityId,
        places: placesBefore,
        operation,
      })
    const attachments = yield* SpacePlaceAttachments
    if (operation.kind === "provision_place") {
      const here = yield* attachments.localComputerId
      const attachment = attachedOn({
        attached: placesBefore?.attached,
        placeId: operation.placeId,
        computer: operation.computer,
        here,
      })
      if (attachment === undefined)
        return yield* new SpaceMessageActionError({
          message: `The ${operation.placeId} place is not attached to this Space, so there is nothing to set up. Attach it first.`,
        })
      yield* provisionAttached({
        person: context.actingPrincipal,
        attachment,
        here,
        action: "restart",
      })
    }
    const rulesView = yield* (yield* SpaceRulesStore)
      .current(persistedSpace.id)
      .pipe(
        Effect.mapError(
          () =>
            new SpaceMessageActionError({
              message: "This Space is no longer available.",
            }),
        ),
      )
    const declaration = rulesView.rules
    const declarationFile = rulesView.file
    const providers = yield* listPersonProviderAuth()
    let authorization: SpaceExecutionSetup["authorization"]
    if ("providerId" in operation) {
      const provider = providers.providers.find(
        (item) => item.id === operation.providerId,
      )
      if (
        !provider?.methods.some((item) =>
          operation.kind === "connect_api_key"
            ? item.type === "api_key"
            : providerAuthMethodSignsIn(item),
        )
      ) {
        return yield* new SpaceMessageActionError({
          message: "This provider does not support that connection method.",
        })
      }
      if (operation.kind === "connect_api_key") {
        const key = yield* providerKeyOf({
          personId: context.actingPrincipal.contextIdentityId,
          apiKey: operation.apiKey,
          apiKeySecret: operation.apiKeySecret,
          underAttemptGrant,
        })
        yield* updateProviderAuth({
          providerId: operation.providerId,
          credentialType: "api_key",
          apiKey: Redacted.value(key),
        })
      } else {
        const personId = context.actingPrincipal.contextIdentityId
        const before = yield* modelAccountVersions(personId)
        const signIn = yield* (
          operation.kind === "authorize"
            ? startModelSignIn({ personId, providerId: operation.providerId })
            : answerModelSignIn({
                personId,
                providerId: operation.providerId,
                loginId: operation.loginId,
                value: operation.value,
                cancel: false,
              })
        ).pipe(
          Effect.mapError(
            (cause) => new SpaceMessageActionError({ message: cause.message }),
          ),
        )
        yield* modelAccountsChanged({
          personId,
          before,
          reason: `provider_auth:${operation.providerId}`,
        })
        authorization = {
          providerId: operation.providerId,
          step: signIn?.step ?? {
            state: "error",
            message: "The sign-in has ended. Start it again.",
          },
        }
      }
    }
    yield* awaitProcessorRuntimePacks({
      personId: context.actingPrincipal.contextIdentityId,
      processorIds: chosenProcessorIds(operation),
    })
    const ownerPersonId =
      persistedSpace.ownerPrincipal.kind === "context_identity"
        ? persistedSpace.ownerPrincipal.contextIdentityId
        : context.actingPrincipal.contextIdentityId
    const runtime = yield* (yield* SpaceRuntimeContextMap)
      .resolve({ personId: ownerPersonId, spaceId: persistedSpace.id })
      .pipe(Effect.provideService(ProcessorModelDiscoveryPatience, "wait"))
    const unpinned = processorsUnpinnedInSpace({
      spaceId: persistedSpace.id,
      rules: declaration,
      processors: runtime.processors,
    })
    const routes = runtime.internalModelCatalog.executionModels.filter(
      (route) => !unpinned.has(route.processorId),
    )
    const accountSettings = yield* accountSettingsForPerson(ownerPersonId).pipe(
      Effect.orElseSucceed(() => null),
    )
    const agents = accountSettings?.agents ?? {}
    const hasAgents = Object.keys(agents).length > 0
    let configured = false
    if (
      operation.kind === "configure_place_permissions" ||
      operation.kind === "configure_web_access" ||
      operation.kind === "configure_who_may_run"
    ) {
      const setting =
        operation.kind === "configure_web_access"
          ? "web access"
          : operation.kind === "configure_who_may_run"
            ? "setting for who may run work"
            : "permissions"
      const managedRefusal =
        managedPolicy === null || operation.kind === "configure_who_may_run"
          ? undefined
          : managedPermissionWriteRefusal({
              policy: managedPolicy,
              placeId: operation.placeId,
              choice:
                operation.kind === "configure_place_permissions"
                  ? operation.choice
                  : undefined,
              webAccess:
                operation.kind === "configure_web_access"
                  ? {
                      enabled: operation.enabled,
                      commandNetwork: operation.commandNetwork,
                    }
                  : undefined,
            })
      if (managedRefusal !== undefined)
        return yield* new SpaceMessageActionError({ message: managedRefusal })
      const attachment = attachedOn({
        attached: placesBefore?.attached,
        placeId: operation.placeId,
        computer: operation.computer,
        here: yield* attachments.localComputerId,
      })
      if (attachment === undefined)
        return yield* new SpaceMessageActionError({
          message: `The ${operation.placeId} place is not attached to this Space, so it has no ${setting} to change. Attach it first.`,
        })
      const committed = yield* (yield* SpaceRulesService)
        .commit({
          personId: context.actingPrincipal.contextIdentityId,
          spaceId: persistedSpace.id,
          rules: withPlacePermission(declarationFile, {
            placeId: operation.placeId,
            computer: attachment.computer.computerId,
            ...(operation.kind === "configure_web_access"
              ? {
                  webAccess: {
                    enabled: operation.enabled,
                    ...(operation.commandNetwork === undefined
                      ? {}
                      : { commandNetwork: operation.commandNetwork }),
                  },
                }
              : operation.kind === "configure_who_may_run"
                ? { whoMayRun: operation.whoMayRun }
                : {
                    choice: operation.choice,
                    commandRules: operation.commandRules,
                  }),
          }),
          author: { kind: "person" },
          madeFrom: rulesView.pin,
          declarationsInBackground: true,
        })
        .pipe(
          Effect.catchIf(
            (cause) => refusedPermissionCodes.has(cause.code),
            (cause) =>
              Effect.fail(
                new SpaceMessageActionError({ message: cause.message }),
              ),
          ),
        )
      const errors = committed.diagnostics.filter(
        (item) => item.severity === "error",
      )
      if (errors.length > 0)
        return yield* new SpaceMessageActionError({
          message: `The Space could not change its ${setting}: ${errors
            .map((item) => item.message)
            .join(" ")}`,
        })
      configured = committed.applied
    }
    if (operation.kind === "configure_computer_ports") {
      const committed = yield* (yield* SpaceRulesService)
        .commit({
          personId: context.actingPrincipal.contextIdentityId,
          spaceId: persistedSpace.id,
          rules: withComputerPorts(declarationFile, {
            computer: operation.computer,
            ports: operation.ports,
            names: operation.names,
          }),
          author: { kind: "person" },
          madeFrom: rulesView.pin,
          declarationsInBackground: true,
        })
        .pipe(
          Effect.catchIf(
            (cause) => refusedPermissionCodes.has(cause.code),
            (cause) =>
              Effect.fail(
                new SpaceMessageActionError({ message: cause.message }),
              ),
          ),
        )
      const errors = committed.diagnostics.filter(
        (item) => item.severity === "error",
      )
      if (errors.length > 0)
        return yield* new SpaceMessageActionError({
          message: `The Space could not change its computer services: ${errors
            .map((item) => item.message)
            .join(" ")}`,
        })
      configured = committed.applied
    }
    let mutation: SpaceModuleMutation | undefined
    const boundAgentId = declaration.policies.executionDefaults?.agentId
    if (
      boundAgentId !== undefined &&
      (operation.kind === "select_execution" ||
        operation.kind === "set_defaults" ||
        operation.kind === "clear_defaults")
    )
      return yield* new SpaceMessageActionError({
        message: `This Space uses the agent ${agents[boundAgentId]?.name ?? boundAgentId}, which holds its models and defaults. Change them in Settings > Agents, or choose another agent for this Space. Nothing changed.`,
      })
    if (operation.kind === "set_agent") {
      const agentId = operation.agentId
      const previous = declaration.policies.executionDefaults
      if (agentId === null) {
        if (previous !== undefined) {
          const { agentId: _bound, ...rest } = previous
          mutation = {
            type: "execution.defaults.set",
            defaults: withoutAgentIds(rest),
          }
        }
      } else {
        const agent = agents[agentId]
        if (agent === undefined)
          return yield* new SpaceMessageActionError({
            message: `You have no agent named ${agentId}. Nothing changed.`,
          })
        if (agent.harnesses.length === 0)
          return yield* new SpaceMessageActionError({
            message: `The agent ${agent.name} has no harnesses yet. Add one in Settings > Agents, then choose it for this Space. Nothing changed.`,
          })
        mutation = {
          type: "execution.defaults.set",
          defaults: agentExecutionDefaults({ agentId, agent }),
        }
      }
    } else if (operation.kind === "select_execution") {
      const route = routes.find(
        (item) =>
          choiceId(item) === operation.choiceId &&
          !item.permissionOnly &&
          item.availability === "available",
      )
      if (!route) {
        const chosen = Option.filter(
          Schema.decodeUnknownOption(ChoiceIdSchema)(operation.choiceId),
          (choice) => !unpinned.has(choice[0]),
        )
        if (
          Option.isSome(chosen) &&
          runtime.internalModelCatalog.discoveryUnavailable.includes(
            chosen.value[0],
          )
        )
          return yield* modelDiscoveryUnavailable([chosen.value[0]])
        const failedRoute = Option.isNone(chosen)
          ? undefined
          : unavailableRouteFor(runtime.internalModelCatalog, {
              processorId: chosen.value[0],
              accessProviderId: chosen.value[1],
              routeId: chosen.value[2],
            })
        if (failedRoute !== undefined)
          return yield* modelRouteRefusal(failedRoute)
        return yield* new SpaceMessageActionError({
          message:
            "That processor and model are not connected in this Space. Refresh the available models and try again.",
        })
      }
      const modelId = route.modelId ?? route.nativeModelId
      if (!modelId)
        return yield* new SpaceMessageActionError({
          message: "This model has no executable identity.",
        })
      const previous = declaration.policies.executionDefaults
      const previousReasoning = previous?.default?.reasoning
      mutation = {
        type: "execution.defaults.set",
        defaults: {
          ...(previous ?? {
            schemaVersion: SPACE_EXECUTION_DEFAULTS_SCHEMA_VERSION,
            processorSelection: { mode: "all" as const },
          }),
          default: {
            processorId: route.processorId,
            modelRouteRef: route.modelRouteRef,
            reasoning:
              previousReasoning?.kind === "set" &&
              route.variants.includes(previousReasoning.value)
                ? previousReasoning
                : { kind: "omit" as const },
            speed: { kind: "standard" as const },
          },
        },
      }
    } else if (operation.kind === "set_defaults") {
      const misplaced = spaceExecutionRoleRefusal(routes, operation.defaults)
      if (misplaced !== undefined)
        return yield* new SpaceMessageActionError({
          message: `${misplaced} Nothing changed.`,
        })
      mutation = {
        type: "execution.defaults.set",
        defaults: operation.defaults,
      }
    } else if (operation.kind === "clear_defaults") {
      mutation = { type: "execution.defaults.clear" }
    } else if (operation.kind === "configure_folder_prewarm") {
      const folderId = yield* Schema.decodeUnknownEffect(SpaceFolderIdSchema)(
        operation.folderId,
      ).pipe(
        Effect.mapError(
          () =>
            new SpaceMessageActionError({
              message: `${operation.folderId} is not a Folder id. Nothing changed.`,
            }),
        ),
      )
      yield* requireAttachedFolder({
        actor: context.actingPrincipal,
        spaceId: persistedSpace.id,
        folderId,
      })
      if (operation.placeId !== undefined) {
        const here = yield* attachments.localComputerId
        const attachment = attachedOn({
          attached: (yield* placeAuthority.space(persistedSpace.id)).places
            ?.attached,
          placeId: operation.placeId,
          computer: operation.computer,
          here,
        })
        if (attachment === undefined && operation.prewarm !== null)
          return yield* new SpaceMessageActionError({
            message: `${operation.placeId} is not attached to this Space. Nothing changed.`,
          })
        const computer = yield* Schema.decodeUnknownEffect(ComputerIdSchema)(
          attachment?.computer.computerId ?? operation.computer ?? here,
        ).pipe(
          Effect.mapError(
            () =>
              new SpaceMessageActionError({
                message: `${operation.computer ?? here} is not a computer id. Nothing changed.`,
              }),
          ),
        )
        mutation = {
          type: "folders.prewarm.set",
          folderId,
          prewarm: operation.prewarm,
          placeId: operation.placeId,
          computer,
        }
      } else {
        mutation = {
          type: "folders.prewarm.set",
          folderId,
          prewarm: operation.prewarm,
        }
      }
    } else if (operation.kind === "configure_folder_instructions") {
      mutation = {
        type: "folders.instructions.set",
        maxBytes: operation.maxBytes,
      }
    } else if (operation.kind === "configure_idle_compaction") {
      mutation = {
        type: "conversations.idle_compaction.set",
        enabled: operation.enabled,
      }
    } else {
      if (operation.kind === "configure_place") {
        const configured = attachedOn({
          attached: placesBefore?.attached,
          placeId: operation.placeId,
          computer: operation.computer,
          here: yield* attachments.localComputerId,
        })
        if (configured === undefined)
          return yield* new SpaceMessageActionError({
            message: `The ${operation.placeId} place is not attached to this Space, so it has no settings to change. Attach it first.`,
          })
        const directNetworkUnavailable =
          operation.network === "direct"
            ? (yield* directNetworkUnavailableHere(attachments))(
                (yield* placeAuthority.declarations).get(
                  placeKey(operation.placeId, configured.computer.computerId),
                ),
              )
            : undefined
        if (directNetworkUnavailable !== undefined)
          return yield* new SpaceMessageActionError({
            message: directNetworkUnavailable,
          })
        if (
          operation.jobGpu !== undefined &&
          !ownerPrincipalRefsEqual(
            persistedSpace.ownerPrincipal,
            context.actingPrincipal,
          )
        )
          return yield* new SpaceMessageActionError({
            message: "Only the Space owner can change access to a GPU.",
          })
        if (operation.vmSize !== undefined && operation.vmSize !== null) {
          const range = (yield* readPlaceVmFacts).get(
            placeKey(operation.placeId, configured.computer.computerId),
          )?.vm.sizes
          if (
            range !== undefined &&
            range !== null &&
            !placeSizeWithinRange({
              size: operation.vmSize,
              range,
            })
          )
            return yield* new SpaceMessageActionError({
              message: vmSizeRefusal({
                placeId: operation.placeId,
                size: operation.vmSize,
                range,
              }),
            })
        }
      }
      if (operation.kind === "attach_place") {
        const computer =
          operation.computer ?? (yield* attachments.localComputerId)
        const declaration = (yield* placeAuthority.declarations).get(
          placeKey(operation.placeId, computer),
        )
        if (
          declaration !== undefined &&
          !offeredInSpace(
            declaration,
            pluginsOnInSpace(runtime.plan, rulesView.rules.plugins),
          )
        )
          return yield* new SpaceMessageActionError({
            message: `The ${declaration.displayName} place comes from a plugin that is off in this Space; turn that plugin on in the Space's Plugins first.`,
          })
      }
      mutation =
        spacePlaceMutation({
          places: placesBefore,
          here: yield* attachments.localComputerId,
          listed: {
            agents: rulesView.rules.places?.agents,
            programs: rulesView.rules.places?.programs,
          },
          operation,
        }) ?? undefined
    }
    const personOnly =
      underAttemptGrant && mutation !== undefined
        ? personOnlyMutationChange(mutation, rulesView.rules)
        : undefined
    if (personOnly !== undefined)
      return yield* new SpaceMessageActionError({
        message: personOnlySettingMessage(personOnly),
      })
    if (mutation) {
      const result = BACKGROUND_DECLARATION_OPERATIONS.has(operation.kind)
        ? yield* (yield* SpaceRulesService).applyMutations({
            personId: context.actingPrincipal.contextIdentityId,
            spaceId: persistedSpace.id,
            mutations:
              context.actingAttemptId === undefined
                ? { mutations: [mutation] }
                : {
                    mutations: [mutation],
                    submittedByAttemptId: context.actingAttemptId,
                  },
            declarationsInBackground: true,
          })
        : yield* (yield* SpaceCommandService).applyModuleMutations(
            context,
            spaceSlug,
            { mutations: [mutation] },
          )
      const errors = result.diagnostics.filter(
        (item) => item.severity === "error",
      )
      if (errors.length > 0)
        return yield* new SpaceMessageActionError({
          message: `The Space could not apply these execution settings: ${errors
            .map((item) => item.message)
            .join(" ")}`,
        })
      configured = result.applied
    }
    if (
      operation.kind === "set_agent" &&
      mutation?.type === "execution.defaults.set" &&
      mutation.defaults.processorSelection.mode === "selected"
    ) {
      const loaded = new Set(
        runtime.processors.map((processor) => processor.processorId),
      )
      yield* enableAgentHarnesses({
        personId: context.actingPrincipal.contextIdentityId,
        space: spaceSlug,
        processorIds: new Set(
          mutation.defaults.processorSelection.processorIds.filter(
            (processorId) => !loaded.has(processorId),
          ),
        ),
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning(
            "A harness the Space's agent uses could not be turned on in the Space.",
            { cause },
          ),
        ),
      )
      yield* disableUnusedHarnesses({
        personId: context.actingPrincipal.contextIdentityId,
        spaceSlug,
        enabledPlugins: processorCompatibilityForSpace(runtime).flatMap(
          (processor) =>
            processor.pluginId === undefined ? [] : [processor.pluginId],
        ),
        keep: new Set(mutation.defaults.processorSelection.processorIds),
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning(
            "A harness the Space's agent no longer uses could not be turned off in the Space.",
            { cause },
          ),
        ),
      )
    }
    if (operation.kind === "set_agent" && operation.agentId !== null) {
      const agent = agents[operation.agentId]
      if (agent !== undefined)
        yield* ensureAgentHarnessModelGraphs({
          personId: context.actingPrincipal.contextIdentityId,
          processorIds: new Set(
            agent.harnesses.map((harness) => harness.processorId),
          ),
        }).pipe(
          Effect.catch((cause) =>
            Effect.logWarning(
              "The model list of a harness the Space's agent uses could not be loaded.",
              { cause },
            ),
          ),
        )
    }
    if (
      configured &&
      (operation.kind === "attach_place" ||
        operation.kind === "configure_place")
    ) {
      const here = yield* attachments.localComputerId
      const attachment = attachedOn({
        attached: (yield* placeAuthority.space(persistedSpace.id)).places
          ?.attached,
        placeId: operation.placeId,
        computer: operation.computer,
        here,
      })
      if (operation.kind === "attach_place" && attachment !== undefined)
        yield* provisionAttached({
          person: context.actingPrincipal,
          attachment,
          here,
          action: "ensure",
        })
      const vmSetup = yield* Effect.serviceOption(VmSetupService)
      if (Option.isSome(vmSetup)) {
        const launch =
          attachment?.computer.computerId === here
            ? yield* spaceVmSetupLaunch({
                placeId: operation.placeId,
                ownerPrincipal: persistedSpace.ownerPrincipal,
                personId: context.actingPrincipal.contextIdentityId,
              })
            : null
        if (launch?.kind === "launchable")
          yield* vmSetup.value.rememberLaunchContext({
            spaceId: persistedSpace.id,
            context: launch.context,
          })
        yield* vmSetup.value.inputsChanged({ spaceId: persistedSpace.id })
      }
    }
    if (configured && operation.kind === "configure_folder_prewarm") {
      const preparation = yield* Effect.serviceOption(TaskPlacePreparation)
      if (Option.isSome(preparation))
        yield* preparation.value
          .reviewVmSpares(persistedSpace.id)
          .pipe(Effect.forkDetach)
    }
    if (
      configured &&
      (operation.kind === "attach_place" ||
        operation.kind === "detach_place" ||
        (operation.kind === "configure_place" &&
          (operation.vmCount !== undefined || operation.network !== undefined)))
    )
      yield* reportAttachedVmSpaces.pipe(Effect.forkDetach)
    const currentProviders = mayChangeAgent
      ? (yield* listPersonProviderAuth()).providers
      : []
    const processorIds = new Set(
      runtime.processors
        .map((processor) => processor.processorId)
        .filter((processorId) => !unpinned.has(processorId)),
    )
    const visibleDefaults =
      configured && mutation?.type === "execution.defaults.set"
        ? mutation.defaults
        : configured && operation.kind === "set_defaults"
          ? operation.defaults
          : configured &&
              (operation.kind === "clear_defaults" ||
                mutation?.type === "execution.defaults.clear")
            ? undefined
            : declaration.policies.executionDefaults
    const savedDefault = visibleDefaults?.default
    const savedRoute =
      savedDefault === undefined
        ? undefined
        : routes.find(
            (route) =>
              route.processorId === savedDefault.processorId &&
              route.modelRouteRef.accessProviderId ===
                savedDefault.modelRouteRef.accessProviderId &&
              route.modelRouteRef.routeId ===
                savedDefault.modelRouteRef.routeId,
          )
    const chosenLists = (yield* placeAuthority.space(persistedSpace.id)).chosen
    const placeOrderOf = (executor: "agent" | "program") =>
      placeAuthority
        .pin({
          spaceId: persistedSpace.id,
          author: context.actingPrincipal,
          executor,
        })
        .pipe(
          Effect.map(taskPlaceEntries),
          Effect.catchTag("TaskPlaceRefusedError", () => Effect.succeed([])),
          Effect.map((entries) => {
            const chosen =
              chosenLists[executor === "agent" ? "agents" : "programs"]
            return {
              chosen: chosen !== null,
              places: entries.map((entry) => ({
                ...withComputer(
                  { placeId: entry.placeId },
                  entry.host?.computerId,
                ),
                chosen: (chosen ?? []).some((first) => samePlace(first, entry)),
              })),
            }
          }),
        )
    const agentOrder = yield* placeOrderOf("agent")
    const offeredDeclarations = yield* placeAuthority.declarations
    const thisComputerId = yield* placeAuthority.localComputerId
    const thisComputer = (yield* placeAuthority.computers).find(
      (computer) => computer.computerId === thisComputerId,
    ) ?? { computerId: thisComputerId, name: thisComputerId }
    const registry = yield* Effect.serviceOption(PlaceRegistry)
    const pendingPlugins = Option.isNone(registry)
      ? []
      : yield* pendingPlacePlugins({
          registry: registry.value,
          offeringPluginIds: new Set(
            [...offeredDeclarations.values()].flatMap((declaration) =>
              declaration.pluginId === undefined ||
              declaration.host.computerId !== thisComputerId
                ? []
                : [declaration.pluginId],
            ),
          ),
        })
    const accountCatalog =
      scope === "all"
        ? yield* accountProcessorModelCatalog(
            spaceOperationContextForPerson(ownerPersonId),
            spaceSlug,
          ).pipe(
            Effect.provideService(ProcessorModelDiscoveryPatience, "wait"),
            Effect.orElseSucceed(() => undefined),
          )
        : undefined
    const spaceProcessors = processorCompatibilityForSpace(runtime).filter(
      (processor) => processorIds.has(processor.processorId),
    )
    const listedProcessors =
      accountCatalog === undefined
        ? spaceProcessors
        : [
            ...new Map(
              [...spaceProcessors, ...accountCatalog.processors].map(
                (processor) => [processor.processorId, processor] as const,
              ),
            ).values(),
          ]
    const vmPlaces = yield* readPlaceVmFacts
    const images = yield* productPluginImagesFor([
      ...[...vmPlaces.values()].flatMap((fact) =>
        fact.pluginId === undefined ? [] : [fact.pluginId],
      ),
      ...listedProcessors.flatMap((processor) =>
        processor.pluginId === undefined ? [] : [processor.pluginId],
      ),
      ...[...offeredDeclarations.values()].flatMap((declaration) =>
        declaration.pluginId === undefined ? [] : [declaration.pluginId],
      ),
      ...pendingPlugins.map((plugin) => plugin.pluginId),
      ...currentProviders.flatMap((provider) =>
        provider.sourcePlugin === undefined ? [] : [provider.sourcePlugin.id],
      ),
    ])
    const visibleAgentId = visibleDefaults?.agentId
    const visibleAgent =
      visibleAgentId === undefined ? undefined : agents[visibleAgentId]
    const listedProcessorIds = new Set(
      listedProcessors.map((processor) => processor.processorId),
    )
    const allScopeRoutes =
      accountCatalog === undefined
        ? routes
        : [
            ...routes,
            ...accountCatalog.catalog.executionModels.filter(
              (route) => !processorIds.has(route.processorId),
            ),
          ]
    const unavailableForProcessors =
      accountCatalog === undefined
        ? runtime.internalModelCatalog.unavailableRoutes
        : [
            ...runtime.internalModelCatalog.unavailableRoutes,
            ...accountCatalog.catalog.unavailableRoutes.filter(
              (route) => !processorIds.has(route.processorId),
            ),
          ]
    const listedRoutes = spaceExecutionModelsInScope({
      routes: allScopeRoutes.filter((route) =>
        listedProcessorIds.has(route.processorId),
      ),
      scope,
      defaults: visibleDefaults,
      agent: visibleAgent,
    })
    const choiceRoutes =
      scope === "all"
        ? listedRoutes.filter((route) => processorIds.has(route.processorId))
        : listedRoutes
    let setup: SpaceExecutionSetup = {
      modelScope: scope,
      selectedChoiceId:
        operation.kind === "select_execution" && configured
          ? operation.choiceId
          : savedRoute
            ? choiceId(savedRoute)
            : null,
      processors: spaceExecutionSetupProcessors(
        listedProcessors,
        currentProviders,
        images,
        unavailableForProcessors,
        listedRoutes,
      ),
      providers: spaceExecutionSetupProviders(currentProviders, images),
      ...(visibleAgentId !== undefined && visibleAgent !== undefined
        ? spaceExecutionSetupChoices(
            agentRoutes(choiceRoutes, visibleAgent),
            visibleAgentId,
          )
        : spaceExecutionSetupChoices(choiceRoutes)),
      owner: owner.name,
      mayChange: { agent: mayChangeAgent },
      managed:
        managedPolicy === null
          ? undefined
          : summarizeManagedPolicy(managedPolicy),
      configured:
        configured ||
        operation.kind === "retry_vm_setup" ||
        operation.kind === "provision_place" ||
        operation.kind === "reset_place" ||
        operation.kind === "release_vm_hold",
      places: yield* withUnplacedReasons({
        spaceId: persistedSpace.id,
        author: context.actingPrincipal,
        order: agentOrder.places,
        views: yield* withStandingVms({
          spaceId: persistedSpace.id,
          owner: persistedSpace.ownerPrincipal,
          personId: context.actingPrincipal.contextIdentityId,
          places: (yield* placeAuthority.space(persistedSpace.id)).places,
          views: yield* withPlaceProvisioning({
            spaceId: persistedSpace.id,
            views: spacePlaceViews({
              places: (yield* placeAuthority.space(persistedSpace.id)).places,
              declarations: offeredDeclarations,
              pluginsOn: pluginsOnInSpace(
                runtime.plan,
                rulesView.rules.plugins,
              ),
              product: placeAuthority.product,
              viewer: context.actingPrincipal,
              vmPlaces,
              images,
              managedDenial: managedPlaceDenialOf(managedPolicy),
              directNetworkUnavailable:
                yield* directNetworkUnavailableHere(attachments),
              computers: yield* placeAuthority.computers,
            }),
            viewer: context.actingPrincipal,
          }),
        }),
      }),
      pendingPlaces:
        pendingPlugins.length === 0
          ? undefined
          : pendingPlugins.map((plugin) => {
              const image = images.get(plugin.pluginId)
              return {
                ...plugin,
                ...(image === undefined ? {} : { image }),
                computer: thisComputer,
              }
            }),
      placeOrder: {
        agents: agentOrder,
        programs: yield* placeOrderOf("program"),
      },
    }
    const currentRules = yield* (yield* SpaceRulesStore)
      .current(persistedSpace.id)
      .pipe(
        Effect.mapError(
          () =>
            new SpaceMessageActionError({
              message: "This Space is no longer available.",
            }),
        ),
      )
    const permissionRules = currentRules.file
    const canDescribeResources =
      mayChangeAgent &&
      ownerPrincipalRefsEqual(
        context.actingPrincipal,
        persistedSpace.ownerPrincipal,
      )
    if (
      canDescribeResources &&
      currentRules.file.privateNetwork?.computers.length
    ) {
      const paired = new Set(
        (yield* placeAuthority.computers).map(
          (computer) => computer.computerId,
        ),
      )
      const namedServices = currentRules.file.privateNetwork.computers.flatMap(
        (computer) =>
          paired.has(computer.computer)
            ? Object.entries(computer.names ?? {}).flatMap(([name, port]) =>
                computer.ports.includes(port)
                  ? [{ name, computerId: computer.computer }]
                  : [],
              )
            : [],
      )
      if (namedServices.length) setup = { ...setup, namedServices }
    }
    setup = {
      ...setup,
      folderInstructionsMaxBytes:
        currentRules.rules.folderInstructions?.maxBytes ?? null,
      idleCompaction: currentRules.rules.idleCompaction?.enabled ?? null,
    }
    const offeredDeclaration = (place: SpacePlaceView) =>
      [...offeredDeclarations.values()].find(
        (declaration) =>
          declaration.placeId === place.placeId &&
          declaration.host.computerId === place.computer?.computerId,
      )
    const providerAllowed = (choice: { readonly providerId: string | null }) =>
      managedPolicy === null ||
      choice.providerId === null ||
      managedProviderDenial(managedPolicy, choice.providerId) === undefined
    const places = yield* Effect.serviceOption(TaskPlaces)
    const toolServersOf = (place: SpacePlaceView) =>
      Effect.gen(function* () {
        const declaration = offeredDeclaration(place)
        if (
          !usedInSpace(place) ||
          declaration === undefined ||
          Option.isNone(places) ||
          persistedSpace.ownerPrincipal.kind !== "context_identity"
        )
          return place
        const servers = yield* places.value.toolServersIn({
          personId: persistedSpace.ownerPrincipal.contextIdentityId,
          spaceId: persistedSpace.id,
          declaration,
        })
        if (servers === undefined) return place
        const off = new Set(place.toolServersOff ?? [])
        return {
          ...place,
          toolServers: servers.map((server) => ({
            serverId: server.serverId,
            name: server.name,
            tools: server.tools,
            off: off.has(server.serverId),
            ...(server.cannot === undefined ? {} : { cannot: server.cannot }),
          })),
        }
      })
    if (setup.places !== undefined)
      setup = {
        ...setup,
        places: yield* Effect.forEach(setup.places, toolServersOf, {
          concurrency: "unbounded",
        }),
      }
    const gpuHostReady = yield* jobGpuHostCheck(thisComputerId)
    const projectPlace = (place: SpacePlaceView) =>
      Effect.gen(function* () {
        if (place.computer === undefined) return place
        const declared = offeredDeclaration(place)
        const projected: SpacePlaceViewDraft = {
          ...place,
          permissions: spacePlacePermission({
            rules: permissionRules,
            placeId: place.placeId,
            computer: place.computer.computerId,
            declared,
            cap: managedCap(managedPolicy, declared),
          }),
        }
        if (
          canDescribeResources &&
          place.attached &&
          !place.managedDenial &&
          !place.unplaced &&
          declared?.offeredDevices
        )
          projected.offeredDevices = declared.offeredDevices
        if (
          canDescribeResources &&
          place.attached &&
          !place.managedDenial &&
          !place.unplaced &&
          declared?.available &&
          declared.confinement !== "unconfined" &&
          declared.jobGpus &&
          declared.owner &&
          ownerPrincipalRefsEqual(declared.owner, context.actingPrincipal) &&
          (yield* gpuHostReady(
            place.computer.computerId,
            context.actingPrincipal.contextIdentityId,
          ))
        )
          projected.jobGpus = declared.jobGpus
        else if (!canDescribeResources || place.managedDenial || place.unplaced)
          delete projected.jobGpu
        return projected
      })
    setup = {
      ...setup,
      choices: setup.choices.filter(providerAllowed),
      ...(setup.permissionChoices === undefined
        ? {}
        : {
            permissionChoices: setup.permissionChoices.filter(providerAllowed),
          }),
      places:
        setup.places && (yield* Effect.forEach(setup.places, projectPlace)),
    }
    if (
      setup.places?.some(
        (place) => place.attached && place.vm !== undefined,
      ) === true
    ) {
      const vmSetupSections = yield* readSpaceVmSetupSections(persistedSpace.id)
      if (vmSetupSections !== undefined) setup = { ...setup, vmSetupSections }
    }
    if (visibleDefaults) setup = { ...setup, defaults: visibleDefaults }
    if (visibleAgentId !== undefined)
      setup = { ...setup, agentId: visibleAgentId }
    if (hasAgents || !mayChangeAgent)
      setup = {
        ...setup,
        agents: Object.entries(agents)
          .filter(([agentId]) => mayChangeAgent || agentId === visibleAgentId)
          .map(([agentId, agent]) => ({
            agentId,
            name: agent.name,
            processorIds: agent.harnesses.map((harness) => harness.processorId),
          }))
          .sort((left, right) => compareCanonicalText(left.name, right.name)),
      }
    if (authorization) setup = { ...setup, authorization }
    if (operation.kind !== "read")
      yield* warmSpaceAhead({
        spaceId: persistedSpace.id,
        personId: context.actingPrincipal.contextIdentityId,
      }).pipe(Effect.forkDetach)
    return setup
  })
}
