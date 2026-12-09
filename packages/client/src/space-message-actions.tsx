import type { SpaceSettingsSection } from "#internal/space-settings-navigation"
import { Effect, Result, Schema, Types } from "effect"
import { SpaceIdentityPatchSchema } from "@outer/gate/contracts/spaces"
import type {
  ExecutionSelectionTuple,
  SpaceExecutionDefaults,
} from "@outer/gate/contracts/execution-selection"
import { setupExecution } from "#internal/setup"
import {
  modelKey,
  decodeDefaults,
  allProcessorDefaults,
  EXECUTION_ROLES,
  processorAllowed,
  sameExecution,
  roleChoices,
  routeOwners,
  ownedByAllowed,
  withSelectionsKept,
  type ExecutionRole,
  type ExecutionChoice,
} from "#internal/space-execution-roles"
import { useState } from "react"
import { useAction, useResource } from "@outer/constellation/react-dom"
import { useOuterRootViewNavigation } from "#internal/root-view-navigation"
import { useProviderConnections } from "#provider-connections"
import {
  Button,
  AvatarInput,
  ProfileName,
  ChoiceInput,
  ColorSwatchPicker,
  ModelPicker,
  type ModelPickerOption,
  CheckboxChoiceInput,
  FormLoading,
  SettingsControlSkeleton,
  SettingsGroup,
  SettingsGroupSkeleton,
  SettingsRow,
  SettingsSkeleton,
  Stack,
  Text,
  PopupMenu,
} from "@outer/ui-react"
import type { OuterName } from "@outer/gate/contracts/addresses"
import { FOLDER_INSTRUCTIONS_DEFAULT_MAX_BYTES } from "@outer/gate/contracts/folder-instructions"
import type {
  SpaceExecutionSetup,
  SpaceMessageActionOperationSchema,
} from "@outer/gate/contracts/space-messages"
import {
  spaceThreadOutgoingColor,
  type SpaceThreadTranscript,
  type SpaceThreadUsageLimit,
} from "#internal/space-thread-contract"
import { usageLimitProviderName } from "#internal/space-thread-usage-limit"
import { OUTER_IDENTITY_PALETTE } from "#internal/identity-palette"
import { processorConnectionLabel } from "#internal/space-thread-activity"
import {
  OuterSpaceThreadResource,
  SpaceThreadSettingsUpdateAction,
  SpaceExecutionSettingsResource,
  SpaceExecutionSettingsAction,
} from "#internal/space-thread"

const FOLDER_INSTRUCTIONS_CHOICES = [
  0,
  FOLDER_INSTRUCTIONS_DEFAULT_MAX_BYTES,
  65_536,
  131_072,
  262_144,
]

const optionLabel = (value: string) =>
  value.charAt(0).toUpperCase() + value.slice(1)

const listsEveryModel = (setup: SpaceExecutionSetup) =>
  setup.mayChange.agent && setup.agents === undefined

const useSpaceExecutionSettings = (space: OuterName) => {
  const connections = useProviderConnections()
  const connected = connections.snapshot?.providers
    .filter((provider) => provider.connected)
    .map((provider) => provider.id)
    .join(",")
  const input =
    connected === undefined ? { space } : { space, connections: connected }
  const listed = useResource(SpaceExecutionSettingsResource, input)
  const everyModel =
    (listed.status === "ready" || listed.status === "refreshing") &&
    listsEveryModel(listed.value)
  const state = useResource(
    SpaceExecutionSettingsResource,
    everyModel ? { ...input, models: "all" } : input,
  )
  const [shown, setShown] = useState<{
    readonly space: OuterName
    readonly setup: SpaceExecutionSetup
  }>()
  if (
    (state.status === "ready" || state.status === "refreshing") &&
    (shown?.space !== space || shown.setup !== state.value)
  )
    setShown({ space, setup: state.value })
  const initial: typeof state =
    state.status === "pending" &&
    shown?.space === space &&
    (!everyModel || shown.setup.modelScope === "all")
      ? { status: "refreshing", value: shown.setup, freshness: "stale" }
      : state
  return { connections, initial }
}

export function SpacePolicySettings({
  space,
  section,
}: {
  readonly space: OuterName
  readonly section?: SpaceSettingsSection
}) {
  const action = useAction(SpaceExecutionSettingsAction)
  const navigation = useOuterRootViewNavigation()
  const { initial } = useSpaceExecutionSettings(space)
  const latest = action.state.latest
  const setup =
    initial.status === "ready" || initial.status === "refreshing"
      ? initial.value
      : latest._tag === "succeeded" && latest.value.space === space
        ? latest.value.setup
        : undefined
  return (
    <Stack gap="normal">
      {section === undefined || section === "general" ? (
        <SpaceAccentColorSettings key={`accent:${space}`} space={space} />
      ) : null}
      <SpacePolicyFields
        key={space}
        section={section}
        setup={setup}
        pending={
          action.state.active.length > 0 || action.state.queued.length > 0
        }
        loadingFailed={initial.status === "failed"}
        error={
          latest._tag === "expected-failure"
            ? latest.presentation.label
            : undefined
        }
        onOperation={(operation) => action.execute({ space, operation })}
        onOpenAgent={(agentId) =>
          navigation.open(
            "/settings",
            `?section=agent-runtimes&itemKind=agent&itemId=${encodeURIComponent(agentId)}`,
          )
        }
      />
      {setup?.folderInstructionsMaxBytes === undefined ||
      (section !== undefined && section !== "general") ? null : (
        <SpaceFolderInstructionsSettings
          key={`folder-instructions:${space}`}
          space={space}
          saved={setup.folderInstructionsMaxBytes}
        />
      )}
      {setup?.idleCompaction === undefined ||
      (section !== undefined && section !== "general") ? null : (
        <SpaceIdleCompactionSettings
          key={`idle-compaction:${space}`}
          space={space}
          saved={setup.idleCompaction}
        />
      )}
    </Stack>
  )
}

function SpaceIdleCompactionSettings({
  space,
  saved,
}: {
  readonly space: OuterName
  readonly saved: boolean | null
}) {
  const action = useAction(SpaceExecutionSettingsAction)
  const [chosen, setChosen] = useState<boolean>()
  const stored = saved ?? true
  const pending =
    action.state.active.length > 0 || action.state.queued.length > 0
  const latest = action.state.latest
  if (chosen !== undefined && chosen === stored) setChosen(undefined)
  const failed = !pending && latest._tag === "expected-failure"
  const current = failed ? stored : (chosen ?? stored)
  return (
    <SettingsGroup label="Conversations" variant="page">
      <SettingsRow
        variant="page"
        title="Compact the conversation ahead of time"
        description="Shortens this Space's long conversation in the background before the model's cache of it runs out, so you never wait for it. Other tasks are shortened when they next run."
        control={{
          kind: "switch",
          checked: current,
          disabled: pending,
          onChange: (on) => {
            setChosen(on)
            action.execute({
              space,
              operation: {
                kind: "configure_idle_compaction",
                enabled: on ? null : false,
              },
            })
          },
        }}
      />
      {failed ? <Text tone="critical">{latest.presentation.label}</Text> : null}
    </SettingsGroup>
  )
}

const folderInstructionsLabel = (bytes: number) => {
  if (bytes === 0) return "Off"
  const size =
    bytes % 1_024 === 0 ? `${bytes / 1_024} KB` : `${bytes.toLocaleString()} B`
  return bytes === FOLDER_INSTRUCTIONS_DEFAULT_MAX_BYTES
    ? `${size} (default)`
    : size
}

function SpaceFolderInstructionsSettings({
  space,
  saved,
}: {
  readonly space: OuterName
  readonly saved: number | null
}) {
  const action = useAction(SpaceExecutionSettingsAction)
  const [chosen, setChosen] = useState<number>()
  const stored = saved ?? FOLDER_INSTRUCTIONS_DEFAULT_MAX_BYTES
  const pending =
    action.state.active.length > 0 || action.state.queued.length > 0
  const latest = action.state.latest
  if (chosen !== undefined && chosen === stored) setChosen(undefined)
  const failed = !pending && latest._tag === "expected-failure"
  const current = failed ? stored : (chosen ?? stored)
  const choices = [
    ...new Set([...FOLDER_INSTRUCTIONS_CHOICES, current]),
  ].toSorted((left, right) => left - right)
  return (
    <SettingsGroup label="Folder instructions" variant="page">
      <ChoiceInput
        presentation="settings-page"
        label="AGENTS.md limit"
        description="How much of a Folder's AGENTS.md files a Task is given at a time."
        value={String(current)}
        disabled={pending}
        choices={choices.map((bytes) => ({
          value: String(bytes),
          label: folderInstructionsLabel(bytes),
        }))}
        onValueChange={(value) => {
          const bytes = Number(value)
          setChosen(bytes)
          action.execute({
            space,
            operation: {
              kind: "configure_folder_instructions",
              maxBytes:
                bytes === FOLDER_INSTRUCTIONS_DEFAULT_MAX_BYTES ? null : bytes,
            },
          })
        }}
      />
      {failed ? <Text tone="critical">{latest.presentation.label}</Text> : null}
    </SettingsGroup>
  )
}

function SpaceAccentColorSettings({ space }: { readonly space: OuterName }) {
  const spaceThread = useResource(OuterSpaceThreadResource, {
    version: 1,
    space,
  })
  const action = useAction(SpaceThreadSettingsUpdateAction)
  const [chosen, setChosen] = useState<string>()
  const saved =
    spaceThread.status === "ready" || spaceThread.status === "refreshing"
      ? spaceThreadOutgoingColor(spaceThread.value)
      : undefined
  // The chosen swatch shows until the Space reports it, so a click reads at
  // once; a failed save falls back to the saved color.
  if (chosen !== undefined && chosen === saved) setChosen(undefined)
  const pending =
    action.state.active.length > 0 || action.state.queued.length > 0
  const failed = !pending && action.state.latest._tag === "expected-failure"
  return (
    <SettingsGroup label="Appearance" variant="page">
      <SettingsRow
        variant="page"
        title="Accent color"
        description="Messages you send in this Space use this color."
        control={{
          kind: "custom",
          node:
            spaceThread.status === "pending" ? (
              <SettingsControlSkeleton control="swatches" />
            ) : (
              <ColorSwatchPicker
                label="Accent color"
                options={OUTER_IDENTITY_PALETTE}
                value={failed ? saved : (chosen ?? saved)}
                disabled={
                  spaceThread.status !== "ready" &&
                  spaceThread.status !== "refreshing"
                }
                onChange={(color) => {
                  setChosen(color)
                  action.execute({
                    version: 1,
                    space,
                    patch: { spaceColor: color },
                  })
                }}
              />
            ),
        }}
      />
      {failed ? (
        <Text tone="critical">The accent color could not be saved.</Text>
      ) : null}
    </SettingsGroup>
  )
}

export function SpacePolicyFields({
  section,
  setup,
  pending,
  loadingFailed,
  error,
  onOperation,
  onOpenAgent = () => {},
}: {
  readonly section?: SpaceSettingsSection
  readonly setup?: SpaceExecutionSetup
  readonly pending: boolean
  readonly loadingFailed: boolean
  readonly error?: string
  readonly onOperation: (
    operation: typeof SpaceMessageActionOperationSchema.Type,
  ) => void
  readonly onOpenAgent?: (agentId: string) => void
}) {
  const [draft, setDraft] = useState<SpaceExecutionDefaults>()
  const [validationError, setValidationError] = useState<string>()
  const [observedSetup, setObservedSetup] = useState(setup)
  if (setup !== observedSetup) {
    setObservedSetup(setup)
    setDraft(undefined)
    setValidationError(undefined)
  }
  if (!setup)
    return loadingFailed ? (
      <Text tone="critical">Execution settings are unavailable.</Text>
    ) : section === undefined ? (
      <FormLoading presentation="settings" />
    ) : (
      <SpacePolicySkeleton section={section} />
    )
  if (!setup.mayChange.agent)
    return section === undefined || section === "general" ? (
      <SpaceAgentReadOnly setup={setup} />
    ) : null
  if (setup.agents !== undefined)
    return section === undefined || section === "general" ? (
      <SpaceAgentPicker
        setup={setup}
        pending={pending}
        error={error}
        onOpenAgent={onOpenAgent}
        onSelect={(agentId) => onOperation({ kind: "set_agent", agentId })}
      />
    ) : null
  const defaults = draft ?? setup.defaults ?? allProcessorDefaults
  const owners = routeOwners(setup)
  const models = new Map(
    [...owners].flatMap(([key, owner]) =>
      ownedByAllowed(defaults, owner.processorIds)
        ? [
            [
              key,
              {
                route: owner.route,
                label: `${owner.label} · ${owner.route.accessProviderId}`,
              },
            ] as const,
          ]
        : [],
    ),
  )
  if (defaults.modelSelection?.mode === "selected")
    for (const route of defaults.modelSelection.modelRouteRefs)
      if (!owners.has(modelKey(route)))
        models.set(modelKey(route), {
          route,
          label: `${route.routeId} · ${route.accessProviderId} (unavailable)`,
        })
  const selectedModels = defaults.modelSelection
  const save = (next: SpaceExecutionDefaults) => {
    const decoded = decodeDefaults(withSelectionsKept(setup, defaults, next))
    if (Result.isFailure(decoded)) {
      setValidationError("Select at least one allowed agent and model.")
      return
    }
    setValidationError(undefined)
    setDraft(decoded.success)
    onOperation({ kind: "set_defaults", defaults: decoded.success })
  }
  const selectProcessors = (processorIds: ReadonlyArray<string>) => {
    save({
      ...defaults,
      processorSelection:
        processorIds.length === setup.processors.length
          ? { mode: "all" }
          : { mode: "selected", processorIds },
    })
  }
  const selectModels = (keys: ReadonlyArray<string>) => {
    const modelRouteRefs = keys.flatMap((key) => {
      const model = models.get(key)
      return model ? [model.route] : []
    })
    save({
      ...defaults,
      modelSelection:
        keys.length === models.size
          ? { mode: "all" }
          : { mode: "selected", modelRouteRefs },
    })
  }
  const selectExecution = (
    role: ExecutionRole,
    execution: ExecutionSelectionTuple | undefined,
  ) => {
    const next = { ...defaults }
    if (execution) next[role] = execution
    else delete next[role]
    save(next)
  }
  return (
    <Stack gap="normal">
      {section === undefined || section === "general" ? (
        <SettingsGroup label="Models" variant="page">
          <ExecutionFields
            label="Default"
            description="Tasks that do not choose an agent and model use this selection."
            emptyLabel="Automatic"
            execution={defaults.default}
            choices={roleChoices(setup, defaults, "default")}
            processors={setup.processors}
            pending={pending}
            onChange={(execution) => selectExecution("default", execution)}
          />
          <ExecutionFields
            label="Permission"
            description="Use a separate model for permission decisions, or keep the Space default."
            emptyLabel="Space default"
            execution={defaults.permission}
            choices={roleChoices(setup, defaults, "permission")}
            processors={setup.processors}
            pending={pending}
            onChange={(execution) => selectExecution("permission", execution)}
          />
          <ExecutionFields
            label="Voice"
            description="Choose a model to enable voice calls in this Space."
            emptyLabel="Voice calls off"
            execution={defaults.voice}
            choices={roleChoices(setup, defaults, "voice")}
            processors={setup.processors}
            pending={pending}
            onChange={(execution) => selectExecution("voice", execution)}
          />
        </SettingsGroup>
      ) : null}
      {section === undefined || section === "agents" ? (
        <SettingsGroup label="Agents and models" variant="page">
          <CheckboxChoiceInput
            presentation="settings-page"
            label="Allowed agents"
            selectAllLabel="All agents"
            disabled={pending}
            onValuesChange={selectProcessors}
            choices={setup.processors.map((processor) => ({
              value: processor.processorId,
              label: processor.label,
              description: processorConnectionLabel(setup, processor),
              checked: processorAllowed(defaults, processor.processorId),
            }))}
          />
          <CheckboxChoiceInput
            presentation="settings-page"
            label="Allowed models"
            selectAllLabel="All models"
            disabled={pending || models.size === 0}
            onValuesChange={selectModels}
            choices={[...models].map(([key, model]) => ({
              value: key,
              label: model.label,
              checked:
                selectedModels?.mode !== "selected" ||
                selectedModels.modelRouteRefs.some(
                  (route) => modelKey(route) === key,
                ),
            }))}
          />
        </SettingsGroup>
      ) : null}
      {validationError || error ? (
        <Text tone="critical">{validationError ?? error}</Text>
      ) : null}
    </Stack>
  )
}

function SpacePolicySkeleton({
  section,
}: {
  readonly section: SpaceSettingsSection
}) {
  return (
    <SettingsSkeleton label="Loading execution settings">
      {section === "general" ? (
        <SettingsGroupSkeleton
          rows={EXECUTION_ROLES.map(() => ({ stacked: true }))}
        />
      ) : (
        <SettingsGroupSkeleton
          rows={[
            { control: "select", description: false },
            { control: "select", description: false },
          ]}
        />
      )}
    </SettingsSkeleton>
  )
}

function ExecutionFields({
  label,
  description,
  emptyLabel,
  execution,
  choices,
  processors,
  pending,
  onChange,
}: {
  readonly label: string
  readonly description: string
  readonly emptyLabel: string
  readonly execution: ExecutionSelectionTuple | undefined
  readonly choices: SpaceExecutionSetup["choices"]
  readonly processors: SpaceExecutionSetup["processors"]
  readonly pending: boolean
  readonly onChange: (execution: ExecutionSelectionTuple | undefined) => void
}) {
  const selected = choices.find(
    (choice) => execution !== undefined && sameExecution(choice, execution),
  )
  const reasoning =
    execution?.reasoning.kind === "set" ? execution.reasoning.value : undefined
  const speed =
    execution?.speed.kind === "service_tier"
      ? execution.speed.serviceTierId
      : undefined
  return (
    <>
      <ModelPicker
        presentation="settings"
        label={`${label} model`}
        description={description}
        selected={execution ? (selected?.choiceId ?? "unavailable") : "none"}
        disabled={pending}
        loading={false}
        onSelect={(value) => {
          if (value === "none") onChange(undefined)
          else {
            const choice = choices.find(
              (candidate) => candidate.choiceId === value,
            )
            if (choice) onChange(setupExecution(choice, execution))
          }
        }}
        options={[
          { id: "none", label: emptyLabel },
          ...(execution && !selected
            ? [
                {
                  id: "unavailable",
                  label: "Unavailable selection",
                  available: false,
                  signInExpired:
                    processors
                      .find(
                        (candidate) =>
                          candidate.processorId === execution.processorId,
                      )
                      ?.unavailableRoutes?.some(
                        (route) => route.reason === "sign_in_expired",
                      ) === true,
                },
              ]
            : []),
          ...choices.map((choice) => {
            const processor = processors.find(
              (candidate) => candidate.processorId === choice.processorId,
            )
            const option: Types.Mutable<ModelPickerOption> = {
              id: choice.choiceId,
              label: choice.label,
              agent: processor?.label ?? choice.processorId,
              variants: choice.variants,
            }
            if (processor?.image !== undefined)
              option.agentImage = processor.image
            return option
          }),
        ]}
        reasoning={reasoning}
        reasoningFallbackLabel="Harness default"
        onSelectReasoning={(value) => {
          if (!execution) return
          if (value === "")
            onChange({ ...execution, reasoning: { kind: "omit" } })
          else if (selected?.variants?.includes(value))
            onChange({ ...execution, reasoning: { kind: "set", value } })
        }}
      />
      {execution && (selected?.speedTiers?.length || speed) ? (
        <ChoiceInput
          presentation="settings-page"
          label={`${label} speed`}
          value={speed === undefined ? "standard" : `tier:${speed}`}
          disabled={pending || !selected}
          onValueChange={(value) => {
            if (value === "standard")
              onChange({ ...execution, speed: { kind: "standard" } })
            else {
              const tier = selected?.speedTiers?.find(
                (candidate) => `tier:${candidate}` === value,
              )
              if (tier)
                onChange({
                  ...execution,
                  speed: { kind: "service_tier", serviceTierId: tier },
                })
            }
          }}
          choices={[
            { value: "standard", label: "Standard" },
            ...(speed && !selected?.speedTiers?.includes(speed)
              ? [
                  {
                    value: `tier:${speed}`,
                    label: `${optionLabel(speed)} (unavailable)`,
                    disabled: true,
                  },
                ]
              : []),
            ...(selected?.speedTiers ?? []).map((tier) => ({
              value: `tier:${tier}`,
              label: optionLabel(tier),
            })),
          ]}
        />
      ) : null}
    </>
  )
}

export const readSpaceAvatar = (file: File) =>
  Effect.gen(function* () {
    if (
      !["image/png", "image/jpeg", "image/webp", "image/gif"].includes(
        file.type,
      ) ||
      file.size > 10 * 1024 * 1024
    ) {
      return yield* Effect.fail("Choose a PNG, JPEG, WebP, or GIF up to 10 MB.")
    }
    return yield* Effect.callback<string, string>((resume) => {
      const reader = new FileReader()
      reader.onload = () =>
        resume(
          typeof reader.result === "string"
            ? Effect.succeed(reader.result)
            : Effect.fail("The image could not be read."),
        )
      reader.onerror = () => resume(Effect.fail("The image could not be read."))
      reader.readAsDataURL(file)
      return Effect.sync(() => {
        if (reader.readyState === FileReader.LOADING) reader.abort()
      })
    })
  })

export function SpaceIdentitySettings({
  space,
  transcript,
}: {
  readonly space: OuterName
  readonly transcript: SpaceThreadTranscript
}) {
  const action = useAction(SpaceThreadSettingsUpdateAction)
  const pending =
    action.state.active.length > 0 || action.state.queued.length > 0
  return (
    <SpaceIdentityFields
      key={space}
      transcript={transcript}
      pending={pending}
      error={
        action.state.latest._tag === "expected-failure"
          ? action.state.latest.presentation.label
          : undefined
      }
      onSave={(patch) => action.execute({ version: 1, space, patch })}
    />
  )
}

type SpaceIdentityValue = {
  readonly name: string
  readonly avatar: string | null
}

export function SpaceIdentityFields({
  transcript,
  pending,
  error,
  onSave,
}: {
  readonly transcript: SpaceThreadTranscript
  readonly pending: boolean
  readonly error?: string
  readonly onSave: (patch: typeof SpaceIdentityPatchSchema.Type) => void
}) {
  const saved: SpaceIdentityValue = {
    name: transcript.space.name,
    avatar: transcript.space.avatar ?? null,
  }
  const same = (left: SpaceIdentityValue, right: SpaceIdentityValue) =>
    left.name === right.name && left.avatar === right.avatar
  const [editingName, setEditingName] = useState(false)
  const [draft, setDraft] = useState<SpaceIdentityValue>()
  const [imageError, setImageError] = useState<string>()
  const [reading, setReading] = useState(false)
  const value = draft ?? saved
  const [submitted, setSubmitted] = useState<SpaceIdentityValue>()
  const [nameError, setNameError] = useState<string>()
  if (submitted && same(submitted, saved)) setSubmitted(undefined)
  if (!pending && draft && same(draft, saved)) setDraft(undefined)
  const commit = (next: SpaceIdentityValue) => {
    const normalized = { ...next, name: next.name.trim() }
    if (normalized.name.length === 0) {
      setNameError("Enter a name.")
      return
    }
    setNameError(undefined)
    setDraft(normalized)
    const previous = !error && submitted ? submitted : saved
    if (same(normalized, previous)) return
    setSubmitted(normalized)
    onSave(
      Schema.decodeUnknownSync(SpaceIdentityPatchSchema)({
        displayName: normalized.name,
        spaceAvatar: normalized.avatar,
      }),
    )
  }
  const updateAvatar = (file: File) => {
    setReading(true)
    setImageError(undefined)
    void Effect.runPromise(
      readSpaceAvatar(file).pipe(
        Effect.match({
          onSuccess: (image) => commit({ ...value, avatar: image }),
          onFailure: setImageError,
        }),
        Effect.ensuring(Effect.sync(() => setReading(false))),
      ),
    )
  }
  const avatar = (
    <AvatarInput
      presentation="profile"
      compact
      label="Avatar"
      name={value.name || transcript.space.name}
      src={value.avatar ?? undefined}
      disabled={reading}
      onFileChange={updateAvatar}
      onEditName={() => setEditingName(true)}
    />
  )
  return (
    <Stack gap="normal">
      {avatar}
      <ProfileName
        compact
        name={value.name}
        editing={editingName}
        onEdit={() => setEditingName(true)}
        onCancel={() => setEditingName(false)}
        onSave={(name) => {
          if (name.trim().length > 0) setEditingName(false)
          commit({ ...value, name })
        }}
      />
      {imageError || nameError || error ? (
        <Text tone="critical">{imageError ?? nameError ?? error}</Text>
      ) : null}
      {error && submitted ? (
        <Button disabled={pending || reading} onPress={() => commit(submitted)}>
          Retry
        </Button>
      ) : null}
      {pending ? (
        <Text size="caption" tone="subtle">
          Saving…
        </Text>
      ) : null}
    </Stack>
  )
}

const countLabel = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`

const spaceDefaultChoice = (setup: SpaceExecutionSetup) => {
  const execution = setup.defaults?.default
  return execution === undefined
    ? undefined
    : setup.choices.find((choice) => sameExecution(choice, execution))
}

const replyModelCount = (setup: SpaceExecutionSetup) =>
  setup.choices.filter((choice) => choice.liveCall !== true).length

function SpaceAgentReadOnly({
  setup,
}: {
  readonly setup: SpaceExecutionSetup
}) {
  const chosen = setup.agents?.find((agent) => agent.agentId === setup.agentId)
  const setBy = `Set by ${setup.owner}`
  return (
    <SettingsGroup label="Agent" variant="page">
      <SettingsRow
        variant="page"
        title="Agent"
        description={setBy}
        control={{ kind: "value", value: chosen?.name ?? "None" }}
      />
      {chosen === undefined ? null : (
        <>
          <SettingsRow
            variant="page"
            title="Default model"
            description={`${countLabel(replyModelCount(setup), "model", "models")} from ${chosen.name}. ${setBy}.`}
            control={{
              kind: "value",
              value: spaceDefaultChoice(setup)?.label ?? "Automatic",
            }}
          />
          {setup.processors
            .filter((processor) =>
              chosen.processorIds.includes(processor.processorId),
            )
            .map((processor) => (
              <SettingsRow
                key={processor.processorId}
                variant="page"
                title={processor.label}
                description={`A harness of ${chosen.name}`}
                control={{
                  kind: "value",
                  value:
                    processor.signIn === "signed_in"
                      ? "Signed in"
                      : "Not signed in",
                }}
              />
            ))}
        </>
      )}
    </SettingsGroup>
  )
}

function SpaceAgentPicker({
  setup,
  pending,
  error,
  onOpenAgent,
  onSelect,
}: {
  readonly setup: SpaceExecutionSetup
  readonly pending: boolean
  readonly error: string | undefined
  readonly onOpenAgent: (agentId: string) => void
  readonly onSelect: (agentId: string | null) => void
}) {
  const agents = setup.agents ?? []
  const chosen = agents.find((agent) => agent.agentId === setup.agentId)
  const defaultChoice = spaceDefaultChoice(setup)
  return (
    <SettingsGroup label="Agent" variant="page">
      {error === undefined ? null : <Text tone="critical">{error}</Text>}
      <ChoiceInput
        presentation="settings-page"
        label="Agent"
        description="The agent this space uses: its harnesses, models, default, approval and voice models, and dictation."
        value={chosen?.agentId ?? ""}
        disabled={pending}
        choices={[
          ...(chosen === undefined
            ? [{ value: "", label: "Choose an agent", disabled: true }]
            : []),
          ...agents.map((agent) => ({
            value: agent.agentId,
            label:
              agent.processorIds.length === 0
                ? `${agent.name} (no harnesses yet)`
                : agent.name,
            disabled: agent.processorIds.length === 0,
          })),
        ]}
        onValueChange={(value) => {
          if (value !== "" && value !== setup.agentId) onSelect(value)
        }}
      />
      {chosen === undefined ? null : (
        <SettingsRow
          variant="page"
          title={`Default model: ${defaultChoice?.label ?? "Automatic"}`}
          description={`${countLabel(replyModelCount(setup), "model", "models")} from ${chosen.name}. Change them in Settings > Agents.`}
          control={{
            kind: "custom",
            node: (
              <Button
                size="settings"
                variant="native"
                onPress={() => onOpenAgent(chosen.agentId)}
              >
                Edit agent
              </Button>
            ),
          }}
        />
      )}
    </SettingsGroup>
  )
}

type UsageLimitSwitch = {
  readonly id: string
  readonly label: string
  readonly operation: typeof SpaceMessageActionOperationSchema.Type
}

const usageLimitSwitches = (
  setup: SpaceExecutionSetup,
  usageLimit: SpaceThreadUsageLimit,
): ReadonlyArray<UsageLimitSwitch> => {
  if (!setup.mayChange.agent) return []
  const signedIn = new Set(
    setup.processors
      .filter((processor) => processor.signIn === "signed_in")
      .map((processor) => processor.processorId),
  )
  const otherProvider = (choice: ExecutionChoice) =>
    choice.available &&
    choice.liveCall !== true &&
    signedIn.has(choice.processorId) &&
    choice.modelRouteRef !== undefined &&
    usageLimitProviderName({
      processorId: choice.processorId,
      modelRouteRef: choice.modelRouteRef,
    }) !== usageLimit.provider
  if (setup.agents !== undefined)
    return setup.agents
      .filter(
        (agent) =>
          agent.agentId !== setup.agentId &&
          setup.choices.some(
            (choice) =>
              agent.processorIds.includes(choice.processorId) &&
              otherProvider(choice),
          ),
      )
      .map((agent) => ({
        id: `agent:${agent.agentId}`,
        label: `Use the agent ${agent.name}`,
        operation: { kind: "set_agent", agentId: agent.agentId },
      }))
  const defaults = setup.defaults ?? allProcessorDefaults
  const labels = new Map(
    setup.processors.map((processor) => [
      processor.processorId,
      processor.label,
    ]),
  )
  return roleChoices(setup, defaults, "default")
    .filter(otherProvider)
    .flatMap((choice) => {
      const execution = setupExecution(choice)
      if (execution === undefined) return []
      const decoded = decodeDefaults(
        withSelectionsKept(setup, defaults, {
          ...defaults,
          default: execution,
        }),
      )
      if (Result.isFailure(decoded)) return []
      return [
        {
          id: choice.choiceId,
          label: `${labels.get(choice.processorId) ?? choice.processorId} · ${choice.label}`,
          operation: { kind: "set_defaults", defaults: decoded.success },
        },
      ]
    })
}

export function SpaceUsageLimitSwitch({
  space,
  usageLimit,
}: {
  readonly space: OuterName
  readonly usageLimit: SpaceThreadUsageLimit
}) {
  const action = useAction(SpaceExecutionSettingsAction)
  const listed = useResource(SpaceExecutionSettingsResource, { space })
  const [switched, setSwitched] = useState<string>()
  const setup =
    listed.status === "ready" || listed.status === "refreshing"
      ? listed.value
      : undefined
  const switches =
    setup === undefined ? [] : usageLimitSwitches(setup, usageLimit)
  const pending =
    action.state.active.length > 0 || action.state.queued.length > 0
  const latest = action.state.latest
  const chosen = switches.find((entry) => entry.id === switched)
  if (switches.length === 0 && chosen === undefined) return null
  return (
    <Stack gap="tight">
      <PopupMenu
        label="Switch model"
        triggerLabel="Switch model"
        triggerIcon="refresh"
        presentation="native"
        disabled={pending}
        triggerContent={pending ? "Switching…" : "Switch model"}
        items={switches.map((entry) => ({
          id: entry.id,
          label: entry.label,
          icon: "bolt" as const,
          onPress: () => {
            setSwitched(entry.id)
            action.execute({ space, operation: entry.operation })
          },
        }))}
      />
      {latest._tag === "expected-failure" ? (
        <Text tone="critical">{latest.presentation.label}</Text>
      ) : chosen !== undefined && latest._tag === "succeeded" ? (
        <Text size="caption" tone="subtle">
          {`Switched. Your next message goes to ${chosen.label.replace(/^Use the agent /u, "")}.`}
        </Text>
      ) : null}
    </Stack>
  )
}
