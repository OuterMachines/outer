import {
  CONFIG_DRAFT_NO_AGENT,
  type ConfigDraft,
  type ConfigDraftForm,
  type ConfigDraftOutcome,
  type ConfigDraftSource,
  type ConfigDraftValues,
  CONFIG_DRAFT_IMAGE_TYPES,
  CONFIG_DRAFT_KIND_FIELD_PREFIX,
  CONFIG_DRAFT_NETWORK_OFF,
  CONFIG_DRAFT_NETWORK_ON,
  CONFIG_DRAFT_SETTING_FIELD_PREFIX,
  configDraftEnvironmentNames,
  configDraftPlaceValue,
  configDraftForm,
  configDraftOptionNamed,
} from "@outer/gate/contracts/config-draft"
import type { SpacePlaceView } from "@outer/gate/contracts/space-messages"
import type {
  NetworkOptionSettingView,
  NetworkOptionView,
} from "@outer/gate/contracts/network-option"
import type { OuterName } from "@outer/gate/contracts/addresses"
import { useAction, useResource } from "@outer/constellation/react-dom"
import {
  accountFieldValue,
  accountKindAsksSecret,
  accountKindPastes,
  accountKindSecret,
  accountKindService,
  articled,
  ConfigDraftCard,
  type ConfigDraftCardField,
  ConfigDraftCardGuide,
  type ConfigDraftCardOption,
  ConfigDraftCardNotice,
  ConfigDraftCardPairing,
  ConfigDraftCardProgress,
  ConfigDraftCardSetupStep,
  type ConfigDraftCardState,
  PluginAccountGuide,
  type SettingsPickerGroup,
} from "@outer/ui-react"
import type { AccountAgent } from "@outer/gate/contracts/account-settings"
import { Effect } from "effect"
import { type ComponentProps, type ReactNode, useState } from "react"
import { FOLDER_UPLOAD_KIND_ID } from "@outer/gate/contracts/folder-upload"
import {
  folderPackOf,
  folderPickingSupported,
  type FolderUploadPick,
  stopFolderUpload,
  uploadSourceStateOf,
  useFolderUploadPick,
} from "#internal/folder-upload"
import { readSpaceAvatar } from "#space-message-actions"
import { takenFolderName } from "#account-folders"
import {
  AccountFolderPreparationResource,
  AccountFoldersResource,
  ChooseCreationFolderAction,
  type CreationCatalog,
  CreationCatalogResource,
  FolderUploadProgressResource,
} from "#creation-data"
import {
  AGENT_ROLE_OFF,
  type AgentModel,
  agentModelNames,
  agentModelValue,
  approvalModels,
  mergedCatalog,
  modelProvider,
  offeredModels,
  voiceModels,
  withAddedHarnessModels,
} from "#internal/agent-models"
import { useProviderConnections } from "#provider-connections"
import {
  DevicePairingProgressResource,
  OuterComputersResource,
  deviceConnectRoutes,
} from "#internal/computers"
import { OuterPluginsResource, PluginSetupAction } from "#internal/plugins"
import { OuterSetupMainResource } from "#internal/setup"
import { SpaceExecutionSettingsResource } from "#internal/space-thread"
import type { SpaceThreadAskConfig } from "#internal/space-thread-contract"
import type { DevicePairing } from "#internal/computers-contract"
import {
  AccountDraftAction,
  type AccountDraftInput,
  AccountDraftSignInResource,
  ConfigDraftApplyAction,
  type ConfigDraftApplyRequest,
  type ConfigDraftSubmission,
  ConfigDraftSubmissionResource,
  FinishedConfigDraftsResource,
  finishedConfigDrafts,
  DeviceDraftCodeAction,
  NetworkDraftAction,
  configDraftSubmission,
} from "#internal/config-draft"
import { NetworkOptionsResource } from "#network-options-data"
import { openNetworkOptionLink } from "#network-options-section"
import {
  OUTER_DEFAULT_IDENTITY_COLOR_ID,
  OUTER_IDENTITY_PALETTE,
} from "#internal/identity-palette"

type DraftOption = ConfigDraftCardOption & {
  readonly ids?: ReadonlyArray<string>
}

type Lists = Partial<Record<ConfigDraftSource, ReadonlyArray<DraftOption>>>

type PickerGroups = Partial<
  Record<ConfigDraftSource, ReadonlyArray<SettingsPickerGroup>>
>

type FolderPicker = {
  readonly computers: ReadonlySet<string>
  readonly picking: boolean
  readonly picked?: { readonly key: string; readonly path: string } | undefined
  readonly error?: string | undefined
  readonly choose: () => void
}

type DraftUpload = {
  readonly pick: FolderUploadPick
  readonly computer: string | undefined
  readonly folders: boolean
  readonly onFiles: (files: ReadonlyArray<File>) => void
  readonly onDrop: (transfer: DataTransfer) => void
}

type Loaded = {
  readonly lists: Lists
  readonly nameIssue?: ((name: string) => string | undefined) | undefined
  readonly upload?: DraftUpload | undefined
  readonly pickerGroups?: PickerGroups | undefined
  readonly kinds?: CreationCatalog["kinds"] | undefined
  readonly current?: ConfigDraftValues | undefined
  readonly folderPicker?: FolderPicker | undefined
  readonly loading: boolean
  readonly error?: string | undefined
  readonly waiting?: string | undefined
  readonly unmatched?: Readonly<Record<string, string>> | undefined
}

type DraftProps = {
  readonly space: OuterName
  readonly interactionRequestId: string
  readonly config: SpaceThreadAskConfig
  readonly form: ConfigDraftForm
  readonly draftedImages: Readonly<Record<string, string>>
}

const resourceState = <Value,>(state: {
  readonly status: string
  readonly value?: Value
}) =>
  state.status === "ready" || state.status === "refreshing"
    ? state.value
    : undefined

const failedState = (state: { readonly status: string }) =>
  state.status === "failed"

const spaceOptions = (
  catalog: CreationCatalog | undefined,
): ReadonlyArray<DraftOption> =>
  (catalog?.spaces ?? []).map((space) => ({
    value: space.slug,
    label: space.displayName || space.slug,
    ids: [space.id],
  }))

const valueOf = (
  values: ConfigDraftValues | undefined,
  id: string,
): string | ReadonlyArray<string> | undefined => values?.[id]

const draftedText = (values: ConfigDraftValues | undefined, id: string) => {
  const value = valueOf(values, id)
  return typeof value === "string" ? value : undefined
}

const draftableImage = (src: string) =>
  CONFIG_DRAFT_IMAGE_TYPES.some((type) => src.startsWith(`data:${type};`))

const draftedImagesOf = (form: ConfigDraftForm, config: SpaceThreadAskConfig) =>
  Object.fromEntries(
    form.fields.flatMap((field) => {
      const src = config.imageSources?.[field.id]
      return field.kind !== "image" || src === undefined || !draftableImage(src)
        ? []
        : [[field.id, src] as const]
    }),
  )

export function SpaceThreadConfigDraft({
  space,
  interactionRequestId,
  config,
}: {
  readonly space: OuterName
  readonly interactionRequestId: string
  readonly config: SpaceThreadAskConfig
}) {
  const form = configDraftForm(config.draft)
  if (form === undefined)
    return (
      <ConfigDraftCardNotice>
        This card is no longer available.
      </ConfigDraftCardNotice>
    )
  if (config.outcome !== undefined)
    return (
      <ConfigDraftReceipt
        form={form}
        note={config.draft.note}
        outcome={config.outcome}
        createdFolder={createdFolderOf(config.draft, config.outcome)}
      />
    )
  const props = {
    space,
    interactionRequestId,
    config,
    form,
    draftedImages: draftedImagesOf(form, config),
  }
  switch (config.draft.subject) {
    case "space":
      return config.draft.action === "create" ? (
        <SpaceCreateDraft {...props} />
      ) : config.draft.action === "delete" ? (
        <SpaceDeleteDraft {...props} />
      ) : (
        <SpaceDraft {...props} />
      )
    case "space_agents":
      return <SpaceAgentsDraft {...props} />
    case "agent":
      return <AgentDraft {...props} />
    case "folder":
      return <FolderDraft {...props} />
    case "provider":
      return <ProviderDraft {...props} />
    case "computer":
      return <ComputerDraft {...props} />
    case "device":
      return <DeviceDraft {...props} />
    case "phone":
      return (
        <ConfigDraftCardNotice>
          This card is no longer available.
        </ConfigDraftCardNotice>
      )
    case "app":
      return <AppDraft {...props} />
    case "plugin_account":
      return <PluginAccountDraft {...props} />
    case "place":
      return <PlaceDraft {...props} />
    case "network":
      return <NetworkDraft {...props} />
  }
  return config.draft.subject satisfies never
}

type ConfigDraftCardProps = ComponentProps<typeof ConfigDraftCard>

const createdFolderOf = (
  draft: ConfigDraft,
  outcome: ConfigDraftOutcome | undefined,
) =>
  draft.subject === "folder" &&
  draft.action === "create" &&
  outcome?.outcome === "applied"
    ? outcome.target
    : undefined

function ConfigDraftResultCard({
  createdFolder,
  ...card
}: ConfigDraftCardProps & { readonly createdFolder: string | undefined }) {
  return createdFolder === undefined || card.state.kind !== "applied" ? (
    <ConfigDraftCard {...card} />
  ) : (
    <CreatedFolderCard {...card} folderId={createdFolder} />
  )
}

function CreatedFolderCard({
  folderId,
  ...card
}: ConfigDraftCardProps & { readonly folderId: string }) {
  const known = resourceState(
    useResource(AccountFolderPreparationResource, { folderId }),
  )
  const state: ConfigDraftCardState =
    card.state.kind !== "applied" ||
    known === undefined ||
    known.state === "ready"
      ? card.state
      : known.state === "preparing"
        ? { ...card.state, progress: "preparing" }
        : {
            ...card.state,
            progress: "failed",
            summary:
              known.message === undefined
                ? `${card.state.summary}, but it could not be prepared`
                : `${card.state.summary}, but it could not be prepared: ${known.message}`,
          }
  return <ConfigDraftCard {...card} state={state} />
}

function ConfigDraftReceipt({
  form,
  note,
  outcome,
  createdFolder,
}: {
  readonly form: ConfigDraftForm
  readonly note: string | undefined
  readonly outcome: ConfigDraftOutcome
  readonly createdFolder: string | undefined
}) {
  return (
    <ConfigDraftResultCard
      createdFolder={createdFolder}
      title={form.title}
      note={note}
      fields={[]}
      submitLabel={form.submitLabel}
      state={
        outcome.outcome === "applied"
          ? { kind: "applied", summary: outcome.summary }
          : { kind: "discarded" }
      }
      onChange={() => undefined}
      onSubmit={() => undefined}
      onDiscard={() => undefined}
    />
  )
}

function SpaceDraft(props: DraftProps) {
  const catalog = useResource(CreationCatalogResource, {
    refreshKey: props.interactionRequestId,
  })
  const value = resourceState(catalog)
  const [chosen, setChosen] = useState<string>()
  const target =
    chosen ??
    configDraftOptionNamed(spaceOptions(value), props.config.draft.target)
      ?.value
  const current = value?.spaces.find((space) => space.slug === target)
  return (
    <ConfigDraftEditor
      {...props}
      onTargetChange={setChosen}
      loaded={{
        lists: { spaces: spaceOptions(value) },
        current: current && {
          name: current.displayName,
          avatar: current.spaceAvatar ?? "",
          color: current.spaceColor ?? "",
        },
        loading: value === undefined && !failedState(catalog),
        error: failedState(catalog)
          ? "Your Spaces could not be loaded."
          : undefined,
      }}
    />
  )
}

function SpaceDeleteDraft(props: DraftProps) {
  const catalog = useResource(CreationCatalogResource, {
    refreshKey: props.interactionRequestId,
  })
  const main = useResource(OuterSetupMainResource, {
    version: 1,
    refreshKey: "workspace",
    identityOnly: true,
  })
  const value = resourceState(catalog)
  const mainSlug = resourceState(main)?.slug
  const [chosen, setChosen] = useState<string>()
  const target = chosen ?? props.config.draft.target
  const spaces = spaceOptions(value).filter((space) => space.value !== mainSlug)
  const named = configDraftOptionNamed(spaces, target)
  const failed = failedState(catalog) || failedState(main)
  return (
    <ConfigDraftEditor
      {...props}
      onTargetChange={setChosen}
      lead={
        <ConfigDraftCardNotice>
          {named === undefined
            ? "Deleting a Space erases its conversation, its Tasks and everything Outer keeps for it. This can’t be undone."
            : `Deleting ${named.label} erases its conversation, its Tasks and everything Outer keeps for it. This can’t be undone.`}
        </ConfigDraftCardNotice>
      }
      loaded={{
        lists: { spaces },
        loading: (value === undefined || mainSlug === undefined) && !failed,
        error: failed ? "Your Spaces could not be loaded." : undefined,
      }}
    />
  )
}

function SpaceAgentsDraft(props: DraftProps) {
  const catalog = useResource(CreationCatalogResource, {
    refreshKey: props.interactionRequestId,
  })
  const spaces = spaceOptions(resourceState(catalog))
  const [chosen, setChosen] = useState<string>()
  const drafted = props.config.draft.target
  const target =
    chosen ??
    configDraftOptionNamed(spaces, drafted)?.value ??
    drafted ??
    spaces[0]?.value
  return target === undefined ? (
    <ConfigDraftEditor
      {...props}
      loaded={{
        lists: { spaces },
        loading: !failedState(catalog),
      }}
      onTargetChange={setChosen}
    />
  ) : (
    <SpaceAgentsSettings
      {...props}
      key={target}
      spaces={spaces}
      target={target}
      onTargetChange={setChosen}
    />
  )
}

function SpaceCreateDraft(props: DraftProps) {
  const settings = useResource(SpaceExecutionSettingsResource, {
    space: props.space,
  })
  const setup = resourceState(settings)
  const agents = setup?.agents ?? []
  const runnable = agents.filter((agent) => agent.processorIds.length > 0)
  const chosenAgent =
    runnable.find((agent) => agent.agentId === setup?.agentId) ?? runnable[0]
  return (
    <ConfigDraftEditor
      {...props}
      loaded={{
        lists: {
          account_agents: [
            { value: CONFIG_DRAFT_NO_AGENT, label: "No agent" },
            ...agents.map((agent) => ({
              value: agent.agentId,
              label: agent.name,
              ids: [agent.name],
            })),
          ],
        },
        current: { agent: chosenAgent?.agentId ?? CONFIG_DRAFT_NO_AGENT },
        loading: setup === undefined && !failedState(settings),
      }}
    />
  )
}

function SpaceAgentsSettings(
  props: DraftProps & {
    readonly spaces: ReadonlyArray<ConfigDraftCardOption>
    readonly target: string
    readonly onTargetChange: (target: string) => void
  },
) {
  const settings = useResource(SpaceExecutionSettingsResource, {
    space: props.target,
  })
  const setup = resourceState(settings)
  return (
    <ConfigDraftEditor
      space={props.space}
      interactionRequestId={props.interactionRequestId}
      config={props.config}
      form={props.form}
      draftedImages={props.draftedImages}
      onTargetChange={props.onTargetChange}
      loaded={{
        lists: {
          spaces: props.spaces,
          account_agents: (setup?.agents ?? [])
            .filter((agent) => agent.processorIds.length > 0)
            .map((agent) => ({
              value: agent.agentId,
              label: agent.name,
              ids: [agent.name],
            })),
        },
        current: {
          target: props.target,
          ...(setup?.agentId === undefined ? {} : { agent: setup.agentId }),
        },
        loading: setup === undefined && !failedState(settings),
        ...(failedState(settings)
          ? { error: "This Space's agent could not be loaded." }
          : {}),
      }}
    />
  )
}

function AgentDraft(props: DraftProps) {
  const connections = useProviderConnections()
  const settings = useResource(SpaceExecutionSettingsResource, {
    space: props.space,
  })
  const agents = connections.snapshot?.agents
  const [chosen, setChosen] = useState<string>()
  const drafted = props.config.draft.target
  const target =
    chosen ??
    Object.entries(agents ?? {}).find(
      ([agentId, agent]) => agentId === drafted || agent.name === drafted,
    )?.[0] ??
    drafted ??
    resourceState(settings)?.agentId
  const agent = target === undefined ? undefined : agents?.[target]
  return target === undefined || agent === undefined ? (
    <ConfigDraftEditor
      {...props}
      onTargetChange={setChosen}
      loaded={{
        lists: {
          account_agents: Object.entries(agents ?? {}).map(
            ([value, entry]) => ({
              value,
              label: entry.name,
              ids: [entry.name],
            }),
          ),
        },
        loading:
          (agents === undefined && !connections.failed) ||
          (resourceState(settings) === undefined && !failedState(settings)),
        ...(connections.failed
          ? { error: "Your agents could not be loaded." }
          : {}),
      }}
    />
  ) : (
    <AgentSettingsDraft
      {...props}
      key={target}
      agent={agent}
      agents={agents ?? {}}
      providers={connections.snapshot?.providers ?? []}
      target={target}
      onTargetChange={setChosen}
    />
  )
}

const modelOption = (
  model: AgentModel,
  providerName: (model: AgentModel) => string | undefined,
): DraftOption => {
  const detail = providerName(model)
  return {
    value: agentModelValue(model),
    label: model.label,
    groupId: model.processorId,
    ids: agentModelNames(model),
    ...(detail === undefined ? {} : { detail }),
  }
}

function AgentSettingsDraft(
  props: DraftProps & {
    readonly agent: AccountAgent
    readonly agents: Readonly<Record<string, AccountAgent>>
    readonly providers: ReadonlyArray<{
      readonly id: string
      readonly name: string
    }>
    readonly target: string
    readonly onTargetChange: (target: string) => void
  },
) {
  const { agent, providers } = props
  const main = useResource(OuterSetupMainResource, {
    version: 1,
    refreshKey: `agent-draft:${props.interactionRequestId}`,
    models: "all",
  })
  const settings = useResource(SpaceExecutionSettingsResource, {
    space: props.space,
    models: "all",
  })
  const setup = resourceState(main)?.execution
  const catalog = mergedCatalog(
    resourceState(settings)?.processors ?? [],
    setup?.processors ?? [],
  )
  const held = agent.harnesses.map((harness) => harness.processorId)
  const harnessNames = new Map(
    catalog.map((processor) => [processor.processorId, processor.label]),
  )
  const harnesses: ReadonlyArray<DraftOption> = [
    ...catalog.map((processor) => ({
      value: processor.processorId,
      label: processor.label,
    })),
    ...held
      .filter((processorId) => !harnessNames.has(processorId))
      .map((processorId) => ({ value: processorId, label: processorId })),
  ]
  const draftedHarnesses = props.config.draft.values?.harnesses
  const [harnessEdit, setHarnessEdit] = useState<ReadonlyArray<string>>()
  const selected =
    harnessEdit ??
    (Array.isArray(draftedHarnesses) ? draftedHarnesses : undefined) ??
    held
  const edited = withAddedHarnessModels(
    { ...agent, harnesses: selected.map((processorId) => ({ processorId })) },
    agent,
    catalog,
  )
  const offered = offeredModels(edited, catalog)
  const providerName = (model: AgentModel) =>
    modelProvider(providers, model)?.name
  const pickerGroups: ReadonlyArray<SettingsPickerGroup> = catalog.map(
    (processor) => ({
      id: processor.processorId,
      name: processor.label,
      monogram: processor.label.slice(0, 1).toLocaleUpperCase(),
      ...(processor.image === undefined ? {} : { image: processor.image }),
    }),
  )
  const off = { value: AGENT_ROLE_OFF, label: "Off" }
  const heldRole = (role: "permission" | "voice") => {
    const execution = agent[role]
    return execution === undefined ||
      (role === "permission" && !selected.includes(execution.processorId))
      ? AGENT_ROLE_OFF
      : agentModelValue(execution)
  }
  const currentDefault =
    agent.default !== undefined && selected.includes(agent.default.processorId)
      ? agentModelValue(agent.default)
      : offered[0] === undefined
        ? undefined
        : agentModelValue(offered[0])
  return (
    <ConfigDraftEditor
      space={props.space}
      interactionRequestId={props.interactionRequestId}
      config={props.config}
      form={props.form}
      draftedImages={props.draftedImages}
      onTargetChange={props.onTargetChange}
      onValueChange={(id, value) => {
        if (id === "harnesses" && typeof value !== "string")
          setHarnessEdit(value)
      }}
      lead={
        <ConfigDraftCardNotice>
          {`Every Space using ${agent.name} follows this change.`}
        </ConfigDraftCardNotice>
      }
      loaded={{
        lists: {
          account_agents: Object.entries(props.agents).map(
            ([value, entry]) => ({
              value,
              label: entry.name,
              ids: [entry.name],
            }),
          ),
          harnesses,
          models: offered.map((model) => modelOption(model, providerName)),
          approval_models: [
            off,
            ...approvalModels(edited, catalog).map((model) =>
              modelOption(model, providerName),
            ),
          ],
          voice_models: [
            off,
            ...voiceModels(catalog).map((model) =>
              modelOption(model, providerName),
            ),
          ],
        },
        pickerGroups: {
          models: pickerGroups,
          approval_models: pickerGroups,
          voice_models: pickerGroups,
        },
        current: {
          target: props.target,
          name: agent.name,
          harnesses: held,
          ...(currentDefault === undefined ? {} : { model: currentDefault }),
          approval: heldRole("permission"),
          voice: heldRole("voice"),
        },
        loading: setup === undefined && !failedState(main),
        ...(failedState(main)
          ? { error: "This agent's models could not be loaded." }
          : {}),
      }}
    />
  )
}

function PlaceDraft(props: DraftProps) {
  const catalog = useResource(CreationCatalogResource, {
    refreshKey: props.interactionRequestId,
  })
  const spaces = spaceOptions(resourceState(catalog))
  const [chosen, setChosen] = useState<string>()
  const drafted = props.config.draft.target
  const target =
    chosen ??
    configDraftOptionNamed(spaces, drafted)?.value ??
    drafted ??
    props.space
  return (
    <SpacePlacesDraft
      {...props}
      key={target}
      spaces={spaces}
      target={target}
      onTargetChange={setChosen}
    />
  )
}

const placeOptions = (
  places: ReadonlyArray<SpacePlaceView>,
): ReadonlyArray<DraftOption> =>
  places.map((place) => {
    const computers = new Set(
      places.map((candidate) => candidate.computer.computerId),
    )
    const shared = places.some(
      (other) => other !== place && other.displayName === place.displayName,
    )
    const uniquePlaceId = !places.some(
      (other) => other !== place && other.placeId === place.placeId,
    )
    return {
      value: configDraftPlaceValue(place),
      label: shared
        ? `${place.displayName} on ${place.computer.name}`
        : place.displayName,
      description: place.computer.name,
      ...(shared || computers.size < 2 ? {} : { detail: place.computer.name }),
      ids: uniquePlaceId
        ? [...configDraftEnvironmentNames(place), place.placeId]
        : configDraftEnvironmentNames(place),
    }
  })

function SpacePlacesDraft(
  props: DraftProps & {
    readonly spaces: ReadonlyArray<ConfigDraftCardOption>
    readonly target: string
    readonly onTargetChange: (target: string) => void
  },
) {
  const settings = useResource(SpaceExecutionSettingsResource, {
    space: props.target,
  })
  const setup = resourceState(settings)
  const places = setup?.places ?? []
  const plugins = resourceState(
    useResource(OuterPluginsResource, { version: 1 }),
  )
  const computers =
    resourceState(useResource(OuterComputersResource, { version: 1 }))
      ?.computers ?? []
  const wanted = draftedText(props.config.draft.values, "place")
  const split = wanted?.lastIndexOf("@") ?? -1
  const askedPlaceId =
    wanted === undefined || split < 0 ? undefined : wanted.slice(0, split)
  const askedName = wanted === undefined ? undefined : wanted.slice(split + 1)
  const sameName = (name: string) =>
    askedName !== undefined &&
    name.toLocaleLowerCase() === askedName.trim().toLocaleLowerCase()
  const askedComputer = computers.find(
    (computer) =>
      sameName(computer.id) ||
      sameName(computer.name) ||
      computer.names.some(sameName),
  )
  const onAskedComputer =
    askedComputer === undefined
      ? []
      : places.filter((place) => place.computer.computerId === askedComputer.id)
  const addableOnAskedComputer = onAskedComputer.filter(
    (place) => place.attachable && !place.attached,
  )
  const onlyOnAskedComputer =
    askedPlaceId === undefined && addableOnAskedComputer.length === 1
      ? addableOnAskedComputer[0]
      : undefined
  const onlyValue =
    onlyOnAskedComputer === undefined
      ? undefined
      : configDraftPlaceValue(onlyOnAskedComputer)
  const isDetach = props.config.draft.action === "detach"
  const attachablePlaces = places.filter(
    (place) => place.attachable && !place.attached,
  )
  const attachedPlaces = places.filter((place) => place.attached)
  const attachable = placeOptions(attachablePlaces).map((option) =>
    option.value === onlyValue && wanted !== undefined
      ? { ...option, ids: [...(option.ids ?? []), wanted] }
      : option,
  )
  const attached = placeOptions(attachedPlaces)
  const activePlaces = isDetach ? attachedPlaces : attachablePlaces
  const activeOptions = isDetach ? attached : attachable
  const offered =
    wanted === undefined ||
    configDraftOptionNamed(activeOptions, wanted) !== undefined
  const sameWanted = (text: string) =>
    wanted !== undefined &&
    text.trim().toLocaleLowerCase() === wanted.trim().toLocaleLowerCase()
  const matchingByPlace = offered
    ? []
    : activePlaces.filter(
        (place) => sameWanted(place.placeId) || sameWanted(place.displayName),
      )
  const alreadyAttached =
    offered || isDetach || wanted === undefined
      ? undefined
      : configDraftOptionNamed(attached, wanted)
  const named = (names: ReadonlyArray<string | undefined>) =>
    names.some((name) => {
      const known = name?.toLocaleLowerCase()
      const asked = wanted?.toLocaleLowerCase()
      return (
        known !== undefined &&
        asked !== undefined &&
        (known.includes(asked) || asked.includes(known))
      )
    })
  const pending =
    offered || isDetach
      ? undefined
      : (setup?.pendingPlaces ?? []).find((candidate) =>
          named([candidate.pluginId, candidate.displayName]),
        )
  const installed = new Set(plugins?.installed ?? [])
  const accountless =
    offered || isDetach
      ? undefined
      : (plugins?.sections ?? [])
          .flatMap((section) => section.plugins)
          .find(
            (plugin) =>
              installed.has(plugin.id) &&
              plugin.setup?.account !== undefined &&
              (plugin.accounts?.accounts.length ?? 0) === 0 &&
              named([plugin.name, plugin.pluginId]),
          )
  const computerNotOfferingYet =
    !offered &&
    !isDetach &&
    askedComputer !== undefined &&
    askedComputer.removable &&
    !onAskedComputer.some(
      (place) => askedPlaceId === undefined || place.placeId === askedPlaceId,
    )
  const severalOnAskedComputer =
    !offered &&
    !isDetach &&
    askedComputer !== undefined &&
    askedPlaceId === undefined &&
    addableOnAskedComputer.length > 1
  const waiting = computerNotOfferingYet
    ? `Waiting for ${askedComputer.name} to offer its places to this Space. This card goes on once it does.`
    : pending !== undefined
      ? `Waiting for ${pending.displayName}${pending.reason === undefined ? "" : `: ${pending.reason}`}. This card goes on once it is ready.`
      : accountless !== undefined
        ? `Waiting for your ${accountless.name} account. Add it first, and this card goes on once ${accountless.name} offers its place.`
        : undefined
  const unmatchedPlace = severalOnAskedComputer
    ? `${askedComputer.name} offers ${String(addableOnAskedComputer.length)} places; choose one of them.`
    : matchingByPlace.length > 1
      ? isDetach
        ? `${matchingByPlace[0]!.displayName} is attached on ${String(matchingByPlace.length)} computers; choose one of them.`
        : `${matchingByPlace[0]!.displayName} is offered on ${String(matchingByPlace.length)} computers; choose one of them.`
      : alreadyAttached !== undefined
        ? `${alreadyAttached.label} is already attached to this Space.`
        : undefined
  return (
    <ConfigDraftEditor
      space={props.space}
      interactionRequestId={props.interactionRequestId}
      config={props.config}
      form={props.form}
      draftedImages={props.draftedImages}
      onTargetChange={props.onTargetChange}
      loaded={{
        lists: {
          spaces: props.spaces,
          places: attachable,
          attached_places: attached,
        },
        current: { target: props.target, default: "no" },
        waiting,
        unmatched:
          unmatchedPlace === undefined ? undefined : { place: unmatchedPlace },
        loading:
          resourceState(settings) === undefined && !failedState(settings),
        error: failedState(settings)
          ? "This Space's places could not be loaded."
          : undefined,
      }}
    />
  )
}

const computerOption = (
  candidate: CreationCatalog["computers"][number],
  appHere: boolean,
): DraftOption => {
  const label =
    candidate.thisComputer && appHere
      ? "This computer"
      : candidate.name || candidate.computerId
  return candidate.thisComputer && !appHere
    ? {
        value: candidate.computerId,
        label,
        description: "Serves this page",
        ids: [candidate.name],
      }
    : { value: candidate.computerId, label, ids: [candidate.name] }
}

const folderDraftCurrent = (input: {
  readonly source: string
  readonly computer: string | undefined
  readonly name: string | undefined
}) => {
  const present = [
    ["source", input.source],
    ["sync_mode", "synced"],
    ["connection_type", "app_connection"],
    ["computer", input.computer],
    ["name", input.name],
  ] as const
  return Object.fromEntries(
    present.flatMap(([id, value]) =>
      value === undefined ? [] : [[id, value]],
    ),
  )
}

function FolderDraft(props: DraftProps) {
  const catalog = useResource(CreationCatalogResource, {
    refreshKey: props.interactionRequestId,
  })
  const account = useResource(AccountFoldersResource, { version: 1 })
  const folderPath = useAction(ChooseCreationFolderAction)
  const picks = folderPath.state.latest
  const latestPick = picks._tag === "none" ? null : picks.executionId
  const [pickAfter, setPickAfter] = useState<typeof latestPick>()
  const ownPick = pickAfter !== undefined && latestPick !== pickAfter
  const catalogValue = resourceState(catalog)
  const accountValue = resourceState(account)
  const failed = failedState(catalog) || failedState(account)
  const computers = catalogValue?.computers ?? []
  const computer =
    computers.find((candidate) => candidate.thisComputer) ?? computers[0]
  const detailsDrafted = Object.keys(props.config.draft.values ?? {}).some(
    (id) => id.startsWith(CONFIG_DRAFT_KIND_FIELD_PREFIX),
  )
  const appHere = catalogValue?.folderPicker === true
  const upload = useFolderUploadPick()
  const settings = resourceState(
    useResource(SpaceExecutionSettingsResource, { space: props.space }),
  )
  const uploadComputer =
    settings?.placeOrder?.agents.places.find(
      (place) =>
        place.computer !== undefined &&
        computers.some((candidate) => candidate.computerId === place.computer),
    )?.computer ?? computer?.computerId
  return (
    <ConfigDraftEditor
      {...props}
      loaded={{
        lists: {
          spaces: spaceOptions(catalogValue),
          folders: (accountValue?.folders ?? [])
            .filter((folder) => folder.owned)
            .map((folder) => ({
              value: folder.folderId,
              label: folder.displayName,
              description: folder.kind,
            })),
          folder_kinds: (catalogValue?.kinds ?? []).map((kind) => ({
            value: kind.id,
            label: kind.label,
            description: kind.description,
          })),
          computers: computers.map((candidate) =>
            computerOption(candidate, appHere),
          ),
        },
        nameIssue: takenFolderName(accountValue?.folders ?? []),
        upload: {
          pick: upload.pick,
          computer: uploadComputer,
          folders: folderPickingSupported(),
          onFiles: upload.onFiles,
          onDrop: upload.onDrop,
        },
        kinds: catalogValue?.kinds,
        folderPicker: {
          computers: new Set(
            catalogValue?.folderPicker === true
              ? computers
                  .filter((candidate) => candidate.thisComputer)
                  .map((candidate) => candidate.computerId)
              : [],
          ),
          picking:
            folderPath.state.active.length > 0 ||
            folderPath.state.queued.length > 0,
          picked:
            ownPick && picks._tag === "succeeded" && picks.value.path !== null
              ? { key: String(latestPick), path: picks.value.path }
              : undefined,
          error:
            ownPick && picks._tag === "expected-failure"
              ? picks.presentation.label
              : undefined,
          choose: () => {
            setPickAfter(latestPick)
            folderPath.execute({})
          },
        },
        current: folderDraftCurrent({
          source: detailsDrafted ? "details" : appHere ? "folder" : "upload",
          computer: computer?.computerId,
          name: upload.pick.selection?.rootName,
        }),
        loading:
          (catalogValue === undefined || accountValue === undefined) && !failed,
        error: failed ? "Your folders could not be loaded." : undefined,
      }}
    />
  )
}

function ProviderDraft(props: DraftProps) {
  const connections = useProviderConnections()
  const providers = connections.snapshot?.providers ?? []
  return (
    <ConfigDraftEditor
      {...props}
      loaded={{
        lists: {
          connected_providers: providers
            .filter((provider) => provider.connected)
            .map((provider) => ({ value: provider.id, label: provider.name })),
        },
        loading: connections.snapshot === undefined && !connections.failed,
        ...(connections.failed
          ? { error: "Your providers could not be loaded." }
          : {}),
      }}
    />
  )
}

function ComputerDraft(props: DraftProps) {
  const computers = useResource(OuterComputersResource, { version: 1 })
  const record = resourceState(computers)
  return (
    <ConfigDraftEditor
      {...props}
      loaded={{
        lists: {
          computers: (record?.computers ?? [])
            .filter((computer) => computer.removable)
            .map((computer) => ({
              value: computer.id,
              label: computer.label ?? computer.name,
              description: computer.detail,
            })),
        },
        loading: record === undefined && !failedState(computers),
        ...(failedState(computers)
          ? { error: "Your computers could not be loaded." }
          : {}),
      }}
    />
  )
}

const DEVICE_KINDS = [
  { value: "client", label: "Client: a phone, a browser or another app" },
  { value: "computer", label: "Computer" },
]

const DEVICE_STEPS = {
  client: [
    "On a phone, scan this with the camera and open Outer.",
    "In a browser, open the link.",
    "In another app, paste the App link.",
  ],
  computer: [
    "On the new computer, open the Outer app and choose Add this computer to my Outer.",
    "Paste the link, or enter the address and code.",
  ],
} as const

const deviceCodeIssuer = (input: {
  readonly pairing: DevicePairing
  readonly here: string
}) =>
  input.pairing.computer !== undefined
    ? `Made by ${input.pairing.computer.name}, the computer holding this conversation. The code works only there, so connect to ${input.pairing.computer.name}.`
    : (input.pairing.madeHere ??
      `Made by ${input.here}. The code works only there, so connect to ${input.here}.`)

function DeviceDraft(props: DraftProps) {
  const computers = useResource(OuterComputersResource, { version: 1 })
  const record = resourceState(computers)
  const make = useAction(DeviceDraftCodeAction)
  const apply = useAction(ConfigDraftApplyAction)
  const [kind, setKind] = useState<"client" | "computer">(
    valueOf(props.config.draft.values, "kind") === "computer"
      ? "computer"
      : "client",
  )
  const [shown, setShown] = useState(false)
  const made = make.state.latest
  const pairing =
    shown && made._tag === "succeeded" && made.value.pairing.kind === kind
      ? made.value.pairing
      : null
  const issuing = pairing?.computer
  const progress = useResource(DevicePairingProgressResource, {
    version: 1,
    pairingId: pairing?.pairingId ?? "",
    ...(issuing === undefined ? {} : { computerId: issuing.computerId }),
  })
  const current = resourceState(progress)
  const addedComputer =
    pairing !== null && current?.pairingId === pairing.pairingId
      ? current.added
      : null
  const added = addedComputer?.name ?? null
  const update = addedComputer?.update
  const submission = useSubmission(props.interactionRequestId)
  const applying =
    apply.state.active.length > 0 ||
    apply.state.queued.length > 0 ||
    (submission !== undefined && submission.result === undefined)
  const failure =
    submission?.result?._tag === "failed"
      ? submission.result.message
      : made._tag === "expected-failure"
        ? made.presentation.label
        : undefined
  const makeCode = (next: "client" | "computer") =>
    make.execute({
      space: props.space,
      interactionRequestId: props.interactionRequestId,
      fieldId: props.config.fieldId,
      kind: next,
    })
  const choose = (next: "client" | "computer") => {
    setKind(next)
    if (shown) makeCode(next)
  }
  const send = (decision: "submit" | "discard") =>
    apply.execute({
      space: props.space,
      interactionRequestId: props.interactionRequestId,
      fieldId: props.config.fieldId,
      decision,
      subject: "device",
      action: "create",
      target: undefined,
      values:
        added === null
          ? { kind }
          : { kind, added, ...(update === undefined ? {} : { update }) },
      secrets: {},
      images: {},
      labels: {},
      applied: undefined,
    })
  const state: ConfigDraftCardState = applying
    ? { kind: "pending", decision: submission?.decision ?? "submit" }
    : submission?.result?._tag === "finished"
      ? submission.result.outcome.outcome === "applied"
        ? { kind: "applied", summary: submission.result.outcome.summary }
        : { kind: "discarded" }
      : { kind: "editing" }
  return (
    <ConfigDraftCard
      title={props.form.title}
      note={props.config.draft.note}
      fields={[]}
      submitLabel={props.form.submitLabel}
      tone={props.form.tone}
      state={state}
      error={failure}
      lead={
        <ConfigDraftCardPairing
          kind={kind}
          kinds={DEVICE_KINDS}
          onKindChange={(next) =>
            choose(next === "computer" ? "computer" : "client")
          }
          shown={shown}
          onShow={() => {
            setShown(true)
            makeCode(kind)
          }}
          code={pairing?.code ?? null}
          added={added}
          routes={deviceConnectRoutes(
            (issuing === undefined
              ? record?.pairing
              : record?.computerPairings?.[issuing.computerId]) ?? {
              addresses: [],
              certificateSha256: null,
            },
            { kind, code: pairing?.code ?? "" },
          )}
          issuer={
            pairing === null
              ? null
              : deviceCodeIssuer({
                  pairing,
                  here: record?.computers[0]?.name ?? "this computer",
                })
          }
          routeLabel="Connect over"
          qrLabel={kind === "client" ? "Code to connect a client" : null}
          steps={DEVICE_STEPS[kind]}
          expiry={`The code works once, for 10 minutes. Anyone who has it can ${kind === "client" ? "connect a device to" : "add a computer to"} your account until then.`}
          unavailable={
            issuing === undefined
              ? "Outer only accepts connections from this computer right now, so there’s no address another device could use. Turn on a network option for this computer under Computers, or from the Outer icon in your menu bar, to let a phone, a browser or a computer connect."
              : `${issuing.name} made this code, and it has told this computer no address another device could use. Turn on a network option for ${issuing.name} under Computers to let a phone, a browser or a computer connect to it.`
          }
          disabled={applying}
        />
      }
      onChange={() => undefined}
      onSubmit={() => send("submit")}
      onDiscard={() => send("discard")}
    />
  )
}

type ExtraField = {
  readonly field: ConfigDraftCardField
  readonly fallback: string
}

const networkSettingField = (setting: NetworkOptionSettingView): ExtraField => {
  const id = `${CONFIG_DRAFT_SETTING_FIELD_PREFIX}${setting.key}`
  const fallback = String(setting.value)
  if (setting.type === "select")
    return {
      fallback,
      field: {
        kind: "choice",
        id,
        label: setting.label,
        value: "",
        options: (setting.options ?? []).map((option) => ({
          value: option.value,
          label: option.label,
        })),
      },
    }
  if (setting.type === "switch")
    return {
      fallback,
      field: {
        kind: "choice",
        id,
        label: setting.label,
        value: "",
        options: [
          { value: "true", label: "Yes" },
          { value: "false", label: "No" },
        ],
      },
    }
  return {
    fallback,
    field: { kind: "text", id, label: setting.label, value: "" },
  }
}

const linkHost = (link: string) =>
  URL.canParse(link) ? new URL(link).host : link

const networkLead = (option: NetworkOptionView | undefined): ReactNode => {
  if (option === undefined || !option.on) return undefined
  const { link } = option
  switch (option.state) {
    case "starting":
      return (
        <ConfigDraftCardProgress
          label={`${option.label} is starting`}
          description={option.message}
        />
      )
    case "needs_you":
      return link === null ? (
        <ConfigDraftCardNotice>
          {option.message ?? `${option.label} needs you.`}
        </ConfigDraftCardNotice>
      ) : (
        <ConfigDraftCardSetupStep
          label={`Open ${linkHost(link)}`}
          description={option.message}
          disabled={false}
          onOpen={() => openNetworkOptionLink(link)}
        />
      )
    case "failed":
      return (
        <ConfigDraftCardNotice>
          {option.message ?? `${option.label} could not start.`}
        </ConfigDraftCardNotice>
      )
    case "ready":
    case "off":
      return undefined
  }
  return option.state satisfies never
}

function NetworkDraft(props: DraftProps) {
  const catalog = useResource(CreationCatalogResource, {
    refreshKey: props.interactionRequestId,
  })
  const catalogValue = resourceState(catalog)
  const computers = catalogValue?.computers ?? []
  const appHere = catalogValue?.folderPicker === true
  const [pickedComputer, setPickedComputer] = useState(() => {
    const submitted = configDraftSubmission(props.interactionRequestId)?.values
      .computer
    return typeof submitted === "string" ? submitted : undefined
  })
  const [pickedOption, setPickedOption] = useState(
    () => configDraftSubmission(props.interactionRequestId)?.target,
  )
  const computerId =
    pickedComputer ??
    draftedText(props.config.draft.values, "computer") ??
    (computers.find((candidate) => candidate.thisComputer) ?? computers[0])
      ?.computerId ??
    ""
  const options = useResource(NetworkOptionsResource, {
    version: 1,
    computerId,
  })
  const result = resourceState(options)
  const view = result?.kind === "view" ? result.view : undefined
  const choices = (view?.options ?? []).map((option) => ({
    value: option.optionId,
    label: option.label,
    description: option.summary,
  }))
  const optionId =
    pickedOption ??
    configDraftOptionNamed(choices, props.config.draft.target)?.value
  const option = view?.options.find(
    (candidate) => candidate.optionId === optionId,
  )
  const network = useAction(NetworkDraftAction)
  const current: ConfigDraftValues =
    option === undefined
      ? { computer: computerId }
      : {
          computer: computerId,
          on: option.on ? CONFIG_DRAFT_NETWORK_ON : CONFIG_DRAFT_NETWORK_OFF,
          ...Object.fromEntries(
            option.settings.map((setting) => [
              `${CONFIG_DRAFT_SETTING_FIELD_PREFIX}${setting.key}`,
              String(setting.value),
            ]),
          ),
        }
  return (
    <ConfigDraftEditor
      {...props}
      loaded={{
        lists: {
          computers: computers.map((candidate) =>
            computerOption(candidate, appHere),
          ),
          network_options: choices,
        },
        current,
        loading:
          (catalogValue === undefined && !failedState(catalog)) ||
          (computerId !== "" && result === undefined && !failedState(options)),
        error: failedState(catalog)
          ? "Your computers could not be loaded."
          : result?.kind === "refused"
            ? result.message
            : failedState(options)
              ? "This computer's network options could not be loaded."
              : undefined,
      }}
      extraFields={(option?.settings ?? []).map(networkSettingField)}
      lead={networkLead(option)}
      execute={network.execute}
      onTargetChange={setPickedOption}
      onValueChange={(id, value) => {
        if (id === "computer" && typeof value === "string")
          setPickedComputer(value)
      }}
    />
  )
}

const ACCOUNT_FIELD = { target: "target", kind: "kind", label: "label" }
const ACCOUNT_KIND_FIELD_PREFIX = "account_field:"
const UNREADABLE_PHONE_NUMBER =
  "That isn’t a whole phone number. Check its digits and country code, such as +1 for the US or +44 for the UK."

function PluginAccountDraft(props: DraftProps) {
  const plugins = useResource(OuterPluginsResource, { version: 1 })
  const account = useAction(AccountDraftAction)
  const apply = useAction(ConfigDraftApplyAction)
  const watched = resourceState(
    useResource(AccountDraftSignInResource, {
      interactionRequestId: props.interactionRequestId,
    }),
  )
  const submission = useSubmission(props.interactionRequestId)
  const [targetEdit, setTargetEdit] = useState<string>()
  const [kindEdit, setKindEdit] = useState<string>()
  const [labelEdit, setLabelEdit] = useState<string>()
  const [secret, setSecret] = useState("")
  const [fieldEdits, setFieldEdits] = useState<
    Readonly<Record<string, string>>
  >({})
  const [replied, setReplied] = useState({ question: "", value: "" })
  const draft = props.config.draft
  const catalog = resourceState(plugins)
  const installed = new Set(catalog?.installed ?? [])
  const listings = [
    ...new Map(
      (catalog?.sections ?? [])
        .flatMap((section) => section.plugins)
        .filter(
          (plugin) =>
            installed.has(plugin.id) &&
            (plugin.accounts?.kinds.length ?? 0) > 0,
        )
        .map((plugin) => [plugin.id, plugin] as const),
    ).values(),
  ]
  const apps: ReadonlyArray<DraftOption> = listings.map((plugin) => ({
    value: plugin.id,
    label: plugin.name,
    ids: plugin.pluginId === undefined ? [] : [plugin.pluginId],
  }))
  const draftedApp = configDraftOptionNamed(apps, draft.target)?.value
  const target = targetEdit ?? draftedApp ?? ""
  const plugin = listings.find((listing) => listing.id === target)
  const kinds = plugin?.accounts?.kinds ?? []
  const kindOptions: ReadonlyArray<DraftOption> = kinds.map((kind) => ({
    value: kind.kindId,
    label: kind.label,
    description: kind.description,
  }))
  const draftedKind = configDraftOptionNamed(
    kindOptions,
    draftedText(draft.values, ACCOUNT_FIELD.kind),
  )?.value
  const kindId =
    kinds.find((kind) => kind.kindId === kindEdit)?.kindId ??
    draftedKind ??
    kinds.find((kind) => kind.kindId === plugin?.setup?.account)?.kindId ??
    kinds[0]?.kindId ??
    ""
  const kind = kinds.find((candidate) => candidate.kindId === kindId)
  const label =
    labelEdit ?? draftedText(draft.values, ACCOUNT_FIELD.label) ?? ""
  const pastes = kind !== undefined && accountKindPastes(kind)
  const kindFields = pastes ? (kind.fields ?? []) : []
  const fieldText = (key: string) =>
    fieldEdits[key] ??
    draftedText(draft.values, `${CONFIG_DRAFT_KIND_FIELD_PREFIX}${key}`) ??
    ""
  const filledFields = Object.fromEntries(
    kindFields.map((field) => [
      field.key,
      accountFieldValue(field, fieldText(field.key)),
    ]),
  )
  const signIn =
    watched !== undefined && watched !== null && watched.kindId === kindId
      ? watched
      : null
  const step = signIn?.step ?? null
  const asking =
    step?.state === "prompt" ||
    step?.state === "manual_code" ||
    step?.state === "select"
      ? step
      : null
  const question = asking === null ? "" : `${asking.state}:${asking.message}`
  const reply = replied.question === question ? replied.value : ""
  const waiting = step?.state === "authorize"
  const loginId = step !== null && "loginId" in step ? step.loginId : null
  const acting =
    account.state.active.length > 0 || account.state.queued.length > 0
  const applying =
    apply.state.active.length > 0 ||
    apply.state.queued.length > 0 ||
    (submission !== undefined && submission.result === undefined)
  const result = submission?.result
  const finished = result?._tag === "finished" ? result.outcome : undefined
  const untold = result?._tag === "failed" ? result.applied : undefined
  const latest = account.state.latest
  const unmatched =
    catalog !== undefined &&
    draft.target !== undefined &&
    draftedApp === undefined &&
    targetEdit === undefined
      ? "The suggested plugin is not one of the choices; choose one."
      : undefined
  const error =
    result?._tag === "failed"
      ? result.message
      : step?.state === "error"
        ? step.message
        : !acting && latest._tag === "expected-failure"
          ? latest.presentation.label
          : failedState(plugins)
            ? "Your plugins could not be loaded."
            : unmatched
  const state: ConfigDraftCardState =
    finished !== undefined
      ? finished.outcome === "applied"
        ? { kind: "applied", summary: finished.summary }
        : { kind: "discarded" }
      : applying
        ? { kind: "pending", decision: submission?.decision ?? "submit" }
        : acting
          ? { kind: "pending", decision: "submit" }
          : waiting
            ? { kind: "waiting" }
            : catalog === undefined && !failedState(plugins)
              ? { kind: "loading" }
              : { kind: "editing" }
  const fields: ReadonlyArray<ConfigDraftCardField> = [
    {
      kind: "choice",
      id: ACCOUNT_FIELD.target,
      label: "Plugin",
      value: target,
      options: apps,
      required: true,
      proposed: targetEdit === undefined && draftedApp !== undefined,
    },
    ...(kinds.length > 1
      ? [
          {
            kind: "choice" as const,
            id: ACCOUNT_FIELD.kind,
            label: "Kind of account",
            value: kindId,
            options: kindOptions,
            required: true,
            proposed: kindEdit === undefined && draftedKind !== undefined,
          },
        ]
      : []),
    {
      kind: "text",
      id: ACCOUNT_FIELD.label,
      label: "Name",
      value: label,
      placeholder: "The name you see it by",
      proposed: labelEdit === undefined && label !== "",
    },
    ...(pastes && accountKindAsksSecret(kind)
      ? [
          {
            kind: "secret" as const,
            id: "secret",
            label: kind.label,
            value: secret,
            required: true,
            placeholder:
              kind.type === "api_key" ? "Paste your key" : "Paste your token",
          },
        ]
      : []),
    ...kindFields.map((field) => {
      const value = fieldText(field.key)
      const unreadable = value.trim() !== "" && filledFields[field.key] === ""
      return {
        kind: "text" as const,
        id: `${ACCOUNT_KIND_FIELD_PREFIX}${field.key}`,
        label: field.label,
        value,
        required: true,
        placeholder: field.placeholder ?? undefined,
        description: unreadable
          ? UNREADABLE_PHONE_NUMBER
          : (field.description ?? undefined),
        issue: unreadable ? UNREADABLE_PHONE_NUMBER : undefined,
      }
    }),
    ...(asking !== null && asking.state !== "select"
      ? [
          {
            kind: "text" as const,
            id: "reply",
            label: asking.message,
            value: reply,
            placeholder: asking.placeholder,
            required: asking.allowEmpty !== true,
          },
        ]
      : []),
    ...(asking?.state === "select"
      ? [
          {
            kind: "choice" as const,
            id: "reply",
            label: asking.message,
            value: reply,
            options: asking.options.map((option) => ({
              value: option.id,
              label: option.label,
            })),
            required: true,
          },
        ]
      : []),
  ]
  const named = label.trim()
  const accountInput = (
    accountStep: AccountDraftInput["step"],
  ): AccountDraftInput | undefined =>
    plugin === undefined || kind === undefined
      ? undefined
      : {
          space: props.space,
          interactionRequestId: props.interactionRequestId,
          fieldId: props.config.fieldId,
          pluginId: plugin.id,
          appId: plugin.pluginId ?? plugin.id,
          pluginName: plugin.name,
          kindId: kind.kindId,
          kindLabel: kind.label,
          ...(named === "" ? {} : { label: named }),
          before: (plugin.accounts?.accounts ?? []).map((row) => row.accountId),
          step: accountStep,
        }
  const run = (accountStep: AccountDraftInput["step"]) => {
    const input = accountInput(accountStep)
    if (input !== undefined) account.execute(input)
  }
  const tell = (
    decision: "submit" | "discard",
    applied: ConfigDraftOutcome | undefined,
  ) =>
    apply.execute({
      space: props.space,
      interactionRequestId: props.interactionRequestId,
      fieldId: props.config.fieldId,
      decision,
      subject: "plugin_account",
      action: "create",
      target: applied?.target,
      values: applied?.values ?? {},
      secrets: {},
      images: {},
      labels: {},
      applied,
    })
  return (
    <ConfigDraftCard
      title={
        plugin === undefined
          ? props.form.title
          : `Add ${articled(plugin.name)} account`
      }
      note={draft.note}
      fields={fields}
      submitLabel={
        untold !== undefined
          ? "Try again"
          : pastes
            ? props.form.submitLabel
            : asking !== null
              ? "Continue"
              : waiting
                ? "Waiting for sign-in"
                : `Sign in with ${kind === undefined ? (plugin?.name ?? "the plugin") : accountKindService(kind)}`
      }
      tone={props.form.tone}
      state={state}
      error={error}
      lead={
        kind === undefined ? undefined : (
          <ConfigDraftCardGuide>
            <PluginAccountGuide kind={kind} signIn={step} />
          </ConfigDraftCardGuide>
        )
      }
      onChange={(id, value) => {
        const text = typeof value === "string" ? value : ""
        if (id === ACCOUNT_FIELD.target) setTargetEdit(text)
        else if (id === ACCOUNT_FIELD.kind) setKindEdit(text)
        else if (id === ACCOUNT_FIELD.label) setLabelEdit(text)
        else if (id === "secret") setSecret(text)
        else if (id.startsWith(ACCOUNT_KIND_FIELD_PREFIX))
          setFieldEdits((current) => ({
            ...current,
            [id.slice(ACCOUNT_KIND_FIELD_PREFIX.length)]: text,
          }))
        else setReplied({ question, value: text })
      }}
      onSubmit={() => {
        if (untold !== undefined) tell("submit", untold)
        else if (pastes)
          run({
            _tag: "paste",
            secret: accountKindSecret(kind, secret, filledFields),
            fields: filledFields,
          })
        else if (asking !== null && loginId !== null)
          run({ _tag: "answer", loginId, value: reply.trim() })
        else if (!waiting) run({ _tag: "sign_in" })
      }}
      onDiscard={() => {
        if (loginId !== null && step?.state !== "success")
          run({ _tag: "cancel", loginId })
        tell("discard", undefined)
      }}
    />
  )
}

function AppDraft(props: DraftProps) {
  const plugins = useResource(OuterPluginsResource, { version: 1 })
  const spaces = useResource(CreationCatalogResource, {
    refreshKey: props.interactionRequestId,
  })
  const setup = useAction(PluginSetupAction)
  const [target, setTarget] = useState<string>()
  const [spaceEdit, setSpaceEdit] = useState<string>()
  const [appsEdit, setAppsEdit] = useState<ReadonlyArray<string>>()
  const catalog = resourceState(plugins)
  const installed = new Set(catalog?.installed ?? [])
  const listings = [
    ...new Map(
      (catalog?.sections ?? [])
        .flatMap((section) => section.plugins)
        .map((plugin) => [plugin.pluginId ?? plugin.id, plugin] as const),
    ).values(),
  ]
  const appValue = (plugin: (typeof listings)[number]) =>
    plugin.pluginId ?? plugin.id
  const option = (plugin: (typeof listings)[number]): DraftOption => ({
    value: appValue(plugin),
    label: plugin.name,
    ...(plugin.description === "" ? {} : { description: plugin.description }),
  })
  const draftedApp = configDraftOptionNamed(
    listings.map(option),
    props.config.draft.target,
  )?.value
  const drafted = (plugin: (typeof listings)[number]) =>
    appValue(plugin) === draftedApp
  const installedListings = listings.filter((plugin) =>
    installed.has(plugin.id),
  )
  const connectable = installedListings.filter(
    (plugin) => (plugin.setup?.spaceFields ?? []).length > 0,
  )
  const chosen =
    props.config.draft.action === "connect"
      ? connectable.find(
          (plugin) =>
            appValue(plugin) === target ||
            (target === undefined && drafted(plugin)),
        )
      : undefined
  const extraFields = (chosen?.setup?.spaceFields ?? []).flatMap(
    (key): ReadonlyArray<ExtraField> => {
      const field = chosen?.settings?.find((candidate) => candidate.key === key)
      if (field === undefined) return []
      const id = `${CONFIG_DRAFT_KIND_FIELD_PREFIX}${key}`
      return [
        {
          fallback: "",
          field: {
            kind: field.sensitive ? "secret" : "text",
            id,
            label: field.label,
            value: "",
            required: true,
            placeholder: field.placeholder,
          },
        },
      ]
    },
  )
  const chosenSetup = chosen?.setup
  const spaceList = resourceState(spaces)?.spaces ?? []
  const spaceNamed = spaceEdit ?? valueOf(props.config.draft.values, "space")
  const spaceSlug = configDraftOptionNamed(
    spaceOptions(resourceState(spaces)),
    typeof spaceNamed === "string" ? spaceNamed : undefined,
  )?.value
  const chosenSpace = spaceList.find((space) => space.slug === spaceSlug)
  const switching =
    props.config.draft.action === "attach" ||
    props.config.draft.action === "detach"
  const draftedApps = valueOf(props.config.draft.values, "apps")
  const installedOptions = installedListings.map(option)
  const keptApps = new Set([
    ...(appsEdit ?? []),
    ...(typeof draftedApps === "string"
      ? [draftedApps]
      : (draftedApps ?? [])
    ).flatMap((wanted) => {
      const found = configDraftOptionNamed(installedOptions, wanted)
      return found === undefined ? [] : [found.value]
    }),
  ])
  const switchable = installedListings.filter(
    (plugin) =>
      chosenSpace === undefined ||
      keptApps.has(appValue(plugin)) ||
      (plugin.enabledIn ?? []).includes(chosenSpace.slug) !==
        (props.config.draft.action === "attach"),
  )
  const avatar =
    chosenSetup?.spaceAvatar === true ? chosenSpace?.spaceAvatar : undefined
  const lead =
    chosen === undefined || chosenSetup === undefined ? undefined : (
      <ConfigDraftCardSetupStep
        label={chosenSetup.label}
        description={chosenSetup.description}
        disabled={setup.state.active.length > 0}
        onOpen={() =>
          setup.execute({
            version: 1,
            pluginId: chosen.id,
            ...(chosenSpace === undefined ? {} : { space: chosenSpace.id }),
          })
        }
        picture={
          avatar === undefined || avatar === null || chosenSpace === undefined
            ? undefined
            : {
                src: avatar,
                label: `Download ${chosenSpace.displayName || chosenSpace.slug}'s picture`,
                fileName: `${chosenSpace.slug}.png`,
              }
        }
      />
    )
  return (
    <ConfigDraftEditor
      {...props}
      lead={lead}
      extraFields={extraFields}
      onTargetChange={setTarget}
      onValueChange={(id, value) => {
        if (id === "space" && typeof value === "string") setSpaceEdit(value)
        if (id === "apps" && typeof value !== "string") setAppsEdit(value)
      }}
      loaded={{
        lists: {
          apps: listings
            .filter((plugin) => !installed.has(plugin.id) || drafted(plugin))
            .map(option),
          installed_apps: switching ? switchable.map(option) : installedOptions,
          connectable_apps: connectable.map(option),
          linkable_apps: installedListings
            .filter((plugin) => plugin.linkAction !== undefined)
            .map(option),
          spaces: spaceOptions(resourceState(spaces)),
        },
        loading:
          (catalog === undefined && !failedState(plugins)) ||
          (resourceState(spaces) === undefined && !failedState(spaces)),
        ...(failedState(plugins)
          ? { error: "Your plugins could not be loaded." }
          : failedState(spaces)
            ? { error: "Your Spaces could not be loaded." }
            : {}),
      }}
    />
  )
}

const typedKinds: ReadonlySet<string> = new Set([
  "text",
  "secret",
  "image",
  "confirm",
])

const markersOf = (
  form: ConfigDraftForm,
  draft: ConfigDraft,
  extraFields: ReadonlyArray<ExtraField>,
) =>
  extraFields.length > 0 ||
  form.fields.some(
    (field) =>
      field.required === true &&
      typedKinds.has(field.kind) &&
      valueOf(draft.values, field.id) === undefined,
  )
    ? "steps"
    : "options"

type Edits = Readonly<Record<string, string | ReadonlyArray<string>>>

const TARGET_FIELD_ID = "target"

function kindFields(
  form: ConfigDraftForm,
  kinds: CreationCatalog["kinds"] | undefined,
  kindId: string,
): ReadonlyArray<ExtraField> {
  if (form.kindFields !== true) return []
  const kind = kinds?.find((candidate) => candidate.id === kindId)
  return (kind?.fields ?? []).map((field) => {
    const id = `${CONFIG_DRAFT_KIND_FIELD_PREFIX}${field.field}`
    const fallback =
      field.defaultValue === null ? "" : String(field.defaultValue)
    if (field.control === "boolean")
      return {
        fallback: fallback || "false",
        field: {
          kind: "choice",
          id,
          label: field.label,
          value: "",
          options: [
            { value: "true", label: "Yes" },
            { value: "false", label: "No" },
          ],
          ...(field.required ? { required: true } : {}),
        },
      }
    if (field.control === "select")
      return {
        fallback,
        field: {
          kind: "choice",
          id,
          label: field.label,
          value: "",
          options: field.options.map((option) => ({
            value: option.value,
            label: option.label,
          })),
          ...(field.required ? { required: true } : {}),
        },
      }
    return {
      fallback,
      field: {
        kind: "text",
        id,
        label: field.label,
        value: "",
        ...(field.required ? { required: true } : {}),
      },
    }
  })
}

const useSubmission = (interactionRequestId: string) => {
  const observed = resourceState(
    useResource(ConfigDraftSubmissionResource, { interactionRequestId }),
  )
  return observed === undefined
    ? configDraftSubmission(interactionRequestId)
    : (observed ?? undefined)
}

export const useFinishedConfigDrafts = () =>
  resourceState(useResource(FinishedConfigDraftsResource, {})) ??
  finishedConfigDrafts()

const submittedEdits = (submission: ConfigDraftSubmission | undefined) =>
  submission === undefined
    ? {}
    : {
        ...submission.values,
        ...(submission.target === undefined
          ? {}
          : { [TARGET_FIELD_ID]: submission.target }),
      }

function ConfigDraftEditor({
  space,
  interactionRequestId,
  config,
  form,
  draftedImages,
  loaded,
  lead,
  extraFields = [],
  execute,
  onTargetChange,
  onValueChange,
}: DraftProps & {
  readonly loaded: Loaded
  readonly lead?: ReactNode
  readonly extraFields?: ReadonlyArray<ExtraField>
  readonly execute?: (input: ConfigDraftApplyRequest) => void
  readonly onTargetChange?: (target: string) => void
  readonly onValueChange?: (
    id: string,
    value: string | ReadonlyArray<string>,
  ) => void
}) {
  const draft: ConfigDraft = config.draft
  const submission = useSubmission(interactionRequestId)
  const [edits, setEdits] = useState<Edits>(() =>
    submittedEdits(configDraftSubmission(interactionRequestId)),
  )
  const [secrets, setSecrets] = useState<Readonly<Record<string, string>>>({})
  const [images, setImages] = useState<Readonly<Record<string, string>>>({})
  const [imageError, setImageError] = useState<string>()
  const [pickedKey, setPickedKey] = useState<string>()
  const picked = loaded.folderPicker?.picked
  if (picked !== undefined && picked.key !== pickedKey) {
    setPickedKey(picked.key)
    setEdits((current) => ({ ...current, folder: picked.path }))
  }
  const action = useAction(ConfigDraftApplyAction)
  const latest = action.state.latest
  const latestExecution = latest._tag === "none" ? null : latest.executionId
  const [sentAfter, setSentAfter] = useState<{
    readonly execution: typeof latestExecution
    readonly attempt: number
  }>()
  const [sent, setSent] = useState<{
    readonly fields: ReadonlyArray<ConfigDraftCardField>
    readonly decision: "submit" | "discard"
  }>()
  const unstarted =
    sentAfter !== undefined && (submission?.attempt ?? 0) === sentAfter.attempt
  const refused =
    unstarted &&
    latestExecution !== sentAfter.execution &&
    latest._tag === "expected-failure"
      ? latest.presentation.label
      : undefined
  const result = unstarted ? undefined : submission?.result
  const finished = result?._tag === "finished" ? result.outcome : undefined
  const failure = result?._tag === "failed" ? result : undefined
  const applied = failure?.applied
  const optionsOf = (field: {
    readonly source?: ConfigDraftSource
    readonly options?: ReadonlyArray<DraftOption>
  }) =>
    field.options ??
    (field.source === undefined ? [] : (loaded.lists[field.source] ?? []))
  const choiceOptions = new Map<string, ReadonlyArray<DraftOption>>([
    ...(form.target === undefined
      ? []
      : [[TARGET_FIELD_ID, optionsOf(form.target)] as const]),
    ...form.fields.flatMap((field) =>
      field.kind === "choice" ||
      field.kind === "choices" ||
      field.kind === "color"
        ? [[field.id, optionsOf(field)] as const]
        : [],
    ),
  ])
  const drafted = (id: string) =>
    id === TARGET_FIELD_ID ? draft.target : valueOf(draft.values, id)
  const proposed = (id: string) => {
    const value = drafted(id)
    const choices = choiceOptions.get(id)
    if (value === undefined || choices === undefined) return value
    const chosen = (wanted: string) =>
      configDraftOptionNamed(choices, wanted)?.value
    if (typeof value === "string") return chosen(value)
    const found = value.flatMap((wanted) => {
      const match = chosen(wanted)
      return match === undefined ? [] : [match]
    })
    return found.length === 0 ? undefined : found
  }
  const suggested = (id: string) =>
    edits[id] === undefined && proposed(id) !== undefined
  const stillOffered = (id: string) => {
    const edit = edits[id]
    const choices = choiceOptions.get(id)
    return typeof edit === "string" &&
      choices !== undefined &&
      !loaded.loading &&
      !choices.some((choice) => choice.value === edit)
      ? undefined
      : edit
  }
  const uploadFallback = (id: string) =>
    id === "computer" && sendsUpload() ? loaded.upload?.computer : undefined
  const effective = (
    id: string,
    fallback = "",
  ): string | ReadonlyArray<string> =>
    stillOffered(id) ??
    proposed(id) ??
    uploadFallback(id) ??
    valueOf(loaded.current, id) ??
    fallback
  const text = (id: string, fallback = "") => {
    const value = effective(id, fallback)
    return typeof value === "string" ? value : ""
  }
  const list = (id: string) => {
    const value = effective(id)
    return typeof value === "string" ? (value === "" ? [] : [value]) : value
  }
  const labelOfTarget =
    form.target === undefined
      ? ""
      : (optionsOf(form.target).find(
          (option) => option.value === text(TARGET_FIELD_ID),
        )?.label ?? "")
  const kindId = text("kind")
  const kind = loaded.kinds?.find((candidate) => candidate.id === kindId)
  const credentialFields = new Set(["connection_type", "connection"])
  const folderFields = new Set(
    form.fields.some((field) => field.id === "source")
      ? ["computer", "folder", "sync_mode"]
      : [],
  )
  const uploadable =
    loaded.upload !== undefined && kind?.id === FOLDER_UPLOAD_KIND_ID
  const sourceOptions = (options: ReadonlyArray<DraftOption>) =>
    options.flatMap((option) =>
      option.value === "upload" && !uploadable
        ? []
        : option.value === "details"
          ? [{ ...option, label: kind?.fields[0]?.label ?? "Start empty" }]
          : [option],
    )
  const offeredSources = sourceOptions(
    form.fields.find((field) => field.id === "source")?.options ?? [],
  )
  const source = offeredSources.some(
    (option) => option.value === text("source"),
  )
    ? text("source")
    : (offeredSources[0]?.value ?? "")
  function sendsUpload() {
    return uploadable && source === "upload"
  }
  const fromFolder = kind?.supportsFolder === true && source === "folder"
  const fromUpload = sendsUpload()
  choiceOptions.set("source", offeredSources)
  const uploadProgress = resourceState(
    useResource(FolderUploadProgressResource, {
      uploadId: loaded.upload?.pick.uploadId ?? "",
    }),
  )
  const uploadField: ReadonlyArray<ConfigDraftCardField> =
    fromUpload && loaded.upload !== undefined
      ? [
          {
            kind: "upload",
            id: "upload",
            label: "Files",
            required: true,
            folders: loaded.upload.folders,
            state: uploadSourceStateOf({
              pick: loaded.upload.pick,
              progress: uploadProgress,
              computerName: (loaded.lists.computers ?? []).find(
                (option) => option.value === text("computer"),
              )?.label,
            }),
          },
        ]
      : []
  const formFields = form.fields.filter(
    (field) =>
      (!credentialFields.has(field.id) ||
        (kind !== undefined &&
          kind.credentialPolicy !== "forbidden" &&
          !fromFolder &&
          !fromUpload)) &&
      (field.id !== "source" || kind?.supportsFolder === true) &&
      (!folderFields.has(field.id) ||
        fromFolder ||
        (fromUpload && field.id === "computer")),
  )
  const extra = [
    ...(fromFolder || fromUpload ? [] : kindFields(form, loaded.kinds, kindId)),
    ...extraFields,
  ]
  const credentialLast = (
    field: ConfigDraftCardField,
    other: ConfigDraftCardField,
  ) =>
    Number(credentialFields.has(field.id)) -
    Number(credentialFields.has(other.id))
  for (const { field } of extra)
    if (field.kind === "choice") choiceOptions.set(field.id, field.options)
  const fields: ReadonlyArray<ConfigDraftCardField> = [
    ...(form.target === undefined
      ? []
      : [
          {
            kind: "choice" as const,
            id: TARGET_FIELD_ID,
            label: form.target.label,
            value: text(TARGET_FIELD_ID),
            options: optionsOf(form.target),
            required: true,
            proposed: suggested(TARGET_FIELD_ID),
          },
        ]),
    ...formFields.map((field): ConfigDraftCardField => {
      const common = {
        id: field.id,
        label: field.label,
        ...(field.required === true ||
        folderFields.has(field.id) ||
        (field.id === "connection" && kind?.credentialPolicy === "required")
          ? { required: true }
          : {}),
        proposed: suggested(field.id),
      }
      switch (field.kind) {
        case "secret":
          return { ...common, kind: "secret", value: secrets[field.id] ?? "" }
        case "confirm":
          return {
            ...common,
            kind: "text",
            value: text(field.id),
            placeholder: "Type it here",
            matches: labelOfTarget,
            proposed: false,
          }
        case "image": {
          const current = valueOf(loaded.current, field.id)
          return {
            ...common,
            kind: "image",
            value:
              images[field.id] ??
              draftedImages[field.id] ??
              (typeof current === "string" ? current : ""),
            name: text("name") || labelOfTarget,
            proposed:
              images[field.id] === undefined &&
              draftedImages[field.id] !== undefined,
          }
        }
        case "text": {
          const picker = loaded.folderPicker
          const browsable =
            field.id === "folder" &&
            picker !== undefined &&
            picker.computers.has(text("computer"))
          return {
            ...common,
            kind: "text",
            value: text(field.id),
            placeholder: field.placeholder,
            issue:
              field.id === "name"
                ? loaded.nameIssue?.(text("name"))
                : undefined,
            browse: browsable
              ? { label: "Choose…", busy: picker.picking }
              : undefined,
          }
        }
        case "choice":
          return {
            ...common,
            kind: "choice",
            value: field.id === "source" ? source : text(field.id),
            options: field.id === "source" ? offeredSources : optionsOf(field),
            ...(field.source === undefined ||
            loaded.pickerGroups?.[field.source] === undefined
              ? {}
              : { groups: loaded.pickerGroups[field.source] }),
          }
        case "choices":
          return {
            ...common,
            kind: "choices",
            value: list(field.id),
            options: optionsOf(field),
          }
        case "color": {
          const offered = new Set(
            optionsOf(field).map((option) => option.value),
          )
          return {
            ...common,
            kind: "color",
            value: text(field.id),
            fallback: OUTER_DEFAULT_IDENTITY_COLOR_ID,
            options: OUTER_IDENTITY_PALETTE.filter((swatch) =>
              offered.has(swatch.id),
            ),
          }
        }
      }
      return field.kind satisfies never
    }),
    ...uploadField,
    ...extra.map(({ field, fallback }): ConfigDraftCardField => {
      if (field.kind === "choices" || field.kind === "upload") return field
      if (field.kind === "secret")
        return { ...field, value: secrets[field.id] ?? "" }
      return {
        ...field,
        value: text(field.id, fallback),
        proposed: suggested(field.id),
      }
    }),
  ].toSorted(credentialLast)
  const pending =
    refused === undefined &&
    (unstarted || (submission !== undefined && result === undefined))
  const unmatched =
    loaded.loading || pending || loaded.waiting !== undefined
      ? undefined
      : fields.flatMap((field) => {
          const wanted = drafted(field.id)
          if (
            field.kind === "image" &&
            typeof wanted === "string" &&
            images[field.id] === undefined &&
            draftedImages[field.id] === undefined
          )
            return [
              `The suggested ${field.label.toLowerCase()} could not be shown here; choose an image.`,
            ]
          return (field.kind === "choice" || field.kind === "color") &&
            edits[field.id] === undefined &&
            typeof wanted === "string" &&
            proposed(field.id) === undefined
            ? [
                field.id === "source" && wanted === "upload"
                  ? `${kind?.label ?? "This type"} can't be made from files sent from this device. Choose its details or a folder on a computer.`
                  : (loaded.unmatched?.[field.id] ??
                    `The suggested ${field.label.toLowerCase()} is not one of the choices; choose one.`),
              ]
            : []
        })[0]
  const state: ConfigDraftCardState =
    finished !== undefined
      ? finished.outcome === "applied"
        ? { kind: "applied", summary: finished.summary }
        : { kind: "discarded" }
      : pending
        ? {
            kind: "pending",
            decision: sent?.decision ?? submission?.decision ?? "submit",
          }
        : loaded.loading
          ? { kind: "loading" }
          : { kind: "editing" }
  const labels = Object.fromEntries(
    fields.flatMap((field) =>
      field.kind === "choice" || field.kind === "choices"
        ? field.options.map((option) => [option.value, option.label] as const)
        : [],
    ),
  )
  const send = (decision: "submit" | "discard") => {
    const values: Record<string, string | ReadonlyArray<string>> = {}
    const chosenImages: Record<string, string> = {}
    const unusedImages: Array<string> = []
    for (const field of fields) {
      if (field.kind === "image") {
        const own = images[field.id]
        const draftedImage = draftedImages[field.id]
        const path = drafted(field.id)
        if (own !== undefined) chosenImages[field.id] = own
        else if (draftedImage !== undefined && typeof path === "string")
          values[field.id] = path
        else if (typeof path === "string") unusedImages.push(field.id)
        continue
      }
      if (
        field.kind === "secret" ||
        field.kind === "upload" ||
        field.id === TARGET_FIELD_ID
      )
        continue
      const value = field.value
      if (typeof value === "string" ? value.trim() === "" : value.length === 0)
        continue
      values[field.id] = value
    }
    const target = text(TARGET_FIELD_ID)
    setSentAfter({
      execution: latestExecution,
      attempt: submission?.attempt ?? 0,
    })
    setSent({ fields, decision })
    const input = {
      space,
      interactionRequestId,
      fieldId: config.fieldId,
      decision,
      subject: draft.subject,
      action: draft.action,
      target: target === "" ? undefined : target,
      values,
      secrets: decision === "discard" ? {} : secrets,
      images: decision === "discard" ? {} : chosenImages,
      unusedImages,
      labels,
      applied,
    }
    const picked = loaded.upload?.pick
    if (
      decision === "discard" ||
      !fromUpload ||
      applied !== undefined ||
      picked?.selection === undefined
    ) {
      const run = execute ?? action.execute
      run(input)
      return
    }
    const { uploadId, selection } = picked
    void Effect.runPromise(
      folderPackOf(selection).pipe(
        Effect.match({
          onSuccess: (pack) =>
            action.execute({ ...input, upload: { uploadId, pack } }),
          onFailure: (failure) => {
            setSentAfter(undefined)
            setSent(undefined)
            setImageError(failure.message)
          },
        }),
      ),
    )
  }
  return (
    <ConfigDraftResultCard
      createdFolder={createdFolderOf(draft, finished)}
      title={form.title}
      note={draft.note}
      markers={markersOf(form, draft, extraFields)}
      fields={
        pending && sent !== undefined
          ? sent.fields.map((field) =>
              field.kind === "upload"
                ? (fields.find((current) => current.id === field.id) ?? field)
                : field,
            )
          : fields
      }
      submitLabel={applied === undefined ? form.submitLabel : "Try again"}
      tone={form.tone}
      state={state}
      lead={
        lead ??
        (loaded.waiting === undefined ? undefined : (
          <ConfigDraftCardNotice>{loaded.waiting}</ConfigDraftCardNotice>
        ))
      }
      error={
        refused ??
        failure?.message ??
        (state.kind === "editing"
          ? loaded.nameIssue?.(text("name"))
          : undefined) ??
        imageError ??
        loaded.upload?.pick.error ??
        loaded.folderPicker?.error ??
        loaded.error ??
        unmatched
      }
      onChange={(id, value) => {
        if (fields.find((field) => field.id === id)?.kind === "secret")
          setSecrets((current) => ({
            ...current,
            [id]: typeof value === "string" ? value : "",
          }))
        else setEdits((current) => ({ ...current, [id]: value }))
        if (id === TARGET_FIELD_ID && typeof value === "string")
          onTargetChange?.(value)
        onValueChange?.(id, value)
      }}
      onImageChange={(id, file) => {
        setImageError(undefined)
        void Effect.runPromise(
          readSpaceAvatar(file).pipe(
            Effect.match({
              onSuccess: (image) =>
                setImages((current) => ({ ...current, [id]: image })),
              onFailure: setImageError,
            }),
          ),
        )
      }}
      onBrowse={() => loaded.folderPicker?.choose()}
      onUploadFiles={(_, files) => loaded.upload?.onFiles(files)}
      onUploadDrop={(_, transfer) => loaded.upload?.onDrop(transfer)}
      onUploadStop={() => {
        const uploadId = loaded.upload?.pick.uploadId
        if (uploadId !== undefined) stopFolderUpload(uploadId)
      }}
      onSubmit={() => send("submit")}
      onDiscard={() => send("discard")}
    />
  )
}
